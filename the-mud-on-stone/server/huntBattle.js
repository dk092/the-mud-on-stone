// server/huntBattle.js —— 猛犸狩猎 ↔ A1 战役运行时 适配层（A3）
// ============================================================================
// 【为什么需要它】
//   A1（battleRuntime.js）给了一个与题材无关的战役生命周期引擎；A2（battleModel.js）
//   给了代差战力比。但现有猛犸狩猎（侦查→驱赶→落坑→围困→收尾→结算）**并不是一个
//   独立的"战役对象"**——它散落在 fauna.herds / traps / trapped / player.huntRole /
//   stampedeSources 这些全局状态里，由玩家指令与世界 tick 共同驱动。
//
//   本模块做的事：**不动既有玩法一行结算逻辑**，只在既有流程上挂三条钩子
//   （落坑 / 刺杀得手 / 正面猎雄），把一次围猎"映射"成一场 battleRuntime 战役，
//   并在每 tick 读既有世界状态、产出一条**叙事化战报**（铁律 1：无数值；
//   铁律 5：只写看得见的事）。结算时胜负都入 chronicle。
//
// 【五条硬约束逐条落地】
//   1. 不破坏现有玩法：本模块只读 state，钩子全部 try/catch 兜底，失败不影响原指令返回值。
//   2. 铁律 1：战报文案零阿拉伯数字（验证器 _verify_hunt_battle_report.js 断言）。
//   3. 铁律 5：战报只写"人在坑边看得见的事"（象喘不喘、群象回不回来、矛见不见血）。
//   4. tick 走 tickDispatcher：本模块不裸起 setInterval；tick(now) 由 worldTick 60s 循环驱动。
//   5. D7 伤亡规则：casualtyRule 一律传 null——本模块绝不擅自填"永久死亡+繁衍补充"。
//
// 【入侵场景复用】
//   本模块只认 kind='hunt_mammoth'；未来 raid（入侵）另起一个适配层，复用同一个
//   battleRuntime + 同一套战报事件类型（kind:'battle_report'）。本文件末尾留好注释。
// ============================================================================

'use strict';

const battleRuntime = require('./battleRuntime'); // A1 叶子模块，无环

// QQ-11：战役过程落盘用的两根原语（铁律：落盘一律走 store.js，别直写 fs；路径口径同 chronicle）
const fs = require('fs');
const path = require('path');
const { dataRoot } = require('./_dataRoot');
const { writeJsonAtomic } = require('./store');
// 与 trapped.json / carcass.json 同一个域：`<data>/world/`
const BATTLES_DIR = path.join(dataRoot(), 'world', 'battles');

// chronicle 是可选依赖（验证器沙箱里 ai.js 可能不可用）：与 fauna/worldTick 同一套惰性 require
let chronicle = null;
try { chronicle = require('./chronicle'); } catch (e) { /* 静默降级 */ }

// C2 · 统一知识层：战役结算 → 自动产生情报知识项（enemy_habit）。
//   knowledge.js 是纯模型层、不 require world，故无环；不可用时降级 null，不影响战报主流程。
let knowledgeMod = null;
try { knowledgeMod = require('./knowledge'); } catch (e) { /* 静默降级 */ }

// —— 被困个体 → 战役 映射（一头困兽 = 一场围困战役；进程内存，不落盘）——
//   进程重启后映射丢失，但被困巨兽仍在坑里（fauna.trapped.json 落盘），
//   玩家继续「刺」时会再次触发 onSpearKill → 找不到战役就静默跳过，不报错。
const battleByVictim = new Map(); // victimId -> battleId

// —— 狩猎战役的阶段序列（覆盖 A1 通用骨架 scout/contact/engage/pursue/settle）——
//   侦查 → 驱赶 → 落坑 → 围困 → 收尾 → 结算
const HUNT_STAGES = ['scout', 'drive', 'trap', 'besiege', 'finish', 'settle'];

// ============================================================================
// 战报叙事库（铁律 1：零阿拉伯数字；铁律 5：只写可见之事）
// ============================================================================

const STAGE_OPEN_FLAVOR = {
  scout:   '几个人散开了，风顺着象群那边吹——先把它们的来路、风向摸清楚。',
  drive:   '众人一声接一声地喊，石头顺着坡滚下去，要把象群往陷坑那边拢。',
  trap:    '坑沿上的人屏着气——就等它们踏进来。',
  besiege: '坑沿上的人围成一圈，盯着坑里的家伙；远处象群还在打转，不肯走。',
  finish:  '矛尖递上去，一下一下，直到它不再挣扎。',
  settle:  '事情了了，该抬的抬，该记的记。'
};

// 被困阶段迁移叙事（angry → exhausted → dying）
const STAGE_CHANGE_FLAVOR = {
  'angry->exhausted': '坑里的家伙吼声低了下去，粗重的鼻息变成一阵一阵的喘——它开始脱力了。',
  'exhausted->dying': '它侧着身子滑下去，前腿撑了几回没撑住，眼皮开始往下耷。'
};

// 象群救援来回叙事（带防抖：状态变了才说一句）
const RESCUE_NARRATE = {
  back:    '象群又围了回来，在坑边打转转——它们不肯丢下坑里的同伴。',
  away:    '象群被石头和喊声赶远了，坑边又静下来。'
};

// ============================================================================
// 钩子一：落坑（world.checkHerdPitCollisions 在 trapFromHerd 之后调用）
// ============================================================================

/**
 * 一头巨兽落坑 → 开启一场围困战役。
 * @param {object} ev  world.checkHerdPitCollisions 构造的事件：
 *   { herdId, herdName, victimId, victimDescription, x, y, impact, pitOwnerName, ... }
 * @returns {string|null} battleId
 */
function onPitfall(ev) {
  if (!ev || !ev.victimId) return null;
  try {
    // 已有同体战役（理论上不该发生）⇒ 不重复开
    if (battleByVictim.has(ev.victimId)) return battleByVictim.get(ev.victimId);

    const battle = battleRuntime.start({
      kind: 'hunt_mammoth',
      participants: {
        attacker:  collectHuntersNear(ev.x, ev.y),
        defender:  [{ id: ev.herdId, name: ev.herdName || '猛犸群' }],
        third:    []
      },
      target: {
        kind: 'trapped_beast',
        entityId: ev.victimId,
        label: ev.victimDescription || '坑里的巨兽'
      },
      battlefield: {
        x: ev.x, y: ev.y,
        radiusPx: 40,
        terrain: 'rough',
        season: currentSeason()
      },
      stateMachine: { stages: HUNT_STAGES, initial: 'drive' },
      settlement: {
        hooks: { onVictory, onDefeat, onDraw, onAbort },
        casualtyRule: null // D7 待作者拍板，绝不擅自填值
      },
      onTick: siegeOnTick,
      // 被困个体最长生命周期 ≈ 愤怒六时 + 疲惫十八时 + 绝望二十四时 = 四十八时
      // （超过这个还没收尾，世界 tick 会强制 DRAW，战役不挂死）
      maxDurationMs: 48 * 3600 * 1000
    });

    battleByVictim.set(ev.victimId, battle.id);
    battle._siegeStage = 'angry';
    battle._rescueSeen = false;

    // 落坑即叙事：坑是谁挖的、怎么踏进来的（impact: direct/glancing）
    const whoDug = ev.pitOwnerName ? `是${ev.pitOwnerName}早先挑的坑位` : '是早先挖好的旧坑';
    const how = ev.impact === 'direct'
      ? '它一脚踏空，连泥带草摔进坑里——坑壁陡，它挣不出来。'
      : '它擦着坑沿踩塌了一块，半边身子陷了下去，挣扎着要上来。';
    pushLine(battle, 'trap', `${whoDug}。${how}`);
    return battle.id;
  } catch (e) {
    console.warn(`[huntBattle] onPitfall 失败：${e.message}`);
    return null;
  }
}

// ============================================================================
// 钩子二：刺杀得手（world.spearKillCmd 在 killed=true 时调用）
// ============================================================================

/**
 * 玩家一矛放倒了坑里的巨兽 → 战役 VICTORY。
 * @param {string} victimId
 * @param {string} hunterName
 */
function onSpearKill(victimId, hunterName) {
  const bid = battleByVictim.get(victimId);
  if (!bid) return;
  const battle = battleRuntime.get(bid);
  if (!battle) return;
  try {
    battleRuntime.advance(bid, 'finish');
    pushLine(battle, 'finish',
      hunterName ? `坑边${hunterName}的石矛递到了它的心口上——它闷吼一声，塌了下去，不再动了。`
                 : `坑边的人把石矛递到了它的心口上——它闷吼一声，塌了下去，不再动了。`);
    battleRuntime.settle(bid, battleRuntime.OUTCOMES.VICTORY, { hunterName: hunterName || '族人' });
  } catch (e) {
    console.warn(`[huntBattle] onSpearKill 失败：${e.message}`);
  }
}

/** 刺杀未致死（矛扎了但还活着）→ 补一句战报，战役继续围困。 */
function onSpearHitMiss(victimId, note) {
  const bid = battleByVictim.get(victimId);
  if (!bid) return;
  const battle = battleRuntime.get(bid);
  if (!battle || !note) return;
  pushLine(battle, 'besiege', note);
}

// ============================================================================
// 钩子三：正面猎雄（world.huntBullCmd 一次性指令，无围困阶段）
// ============================================================================

/**
 * 正面拦下壮年公象：开场即收尾，开一场战役立刻结算。
 * @param {object} arg
 * @param {object} arg.player     发起指令的玩家对象
 * @param {object} arg.herd      被拦的象群
 * @param {boolean} arg.success  得手 / 失手
 * @param {string[]} [arg.lines] 指令自带的叙事行（追加进战报）
 */
function onBullHuntOutcome({ player, herd, success, lines }) {
  try {
    const battle = battleRuntime.start({
      kind: 'hunt_mammoth',
      participants: {
        attacker: collectHuntersNear(herd ? herd.x : 0, herd ? herd.y : 0),
        defender: [{ id: herd ? herd.id : 'herd', name: (herd && herd.name) || '猛犸群' }],
        third: []
      },
      target: {
        kind: 'mammoth_bull',
        entityId: herd ? herd.id : null,
        label: '一头壮年公象'
      },
      battlefield: {
        x: herd ? herd.x : 0, y: herd ? herd.y : 0,
        radiusPx: 60, terrain: 'plain', season: currentSeason()
      },
      stateMachine: { stages: HUNT_STAGES, initial: 'drive' },
      settlement: {
        hooks: { onVictory, onDefeat, onDraw, onAbort },
        casualtyRule: null
      },
      maxDurationMs: 3600 * 1000 // 正面拦是短促遭遇，不拖
    });

    battleRuntime.advance(battle.id, 'drive');
    pushLine(battle, 'drive', '一队人列开横队，把那头壮年公象从群里拦了下来。');
    battleRuntime.advance(battle.id, 'finish');
    for (const ln of (lines || [])) pushLine(battle, 'finish', ln);

    battleRuntime.settle(battle.id,
      success ? battleRuntime.OUTCOMES.VICTORY : battleRuntime.OUTCOMES.DEFEAT,
      { hunterName: player ? player.name : '族人' });
  } catch (e) {
    console.warn(`[huntBattle] onBullHuntOutcome 失败：${e.message}`);
  }
}

// ============================================================================
// 围困战役 onTick：每 tick 读被困个体状态，产出叙事 / 检测终局
// ============================================================================

function siegeOnTick(battle, now, dtMs) {
  const lines = [];
  let fauna = null;
  try { fauna = require('./fauna'); } catch (e) { return lines; }

  const victimId = battle.target.entityId;
  const victim = fauna.trapped.find(t => t.id === victimId);

  // —— 终局一：受害者已从全局数组消失（被清理 / 极旧记录）⇒ 视为脱逃 ——
  if (!victim) {
    try { battleRuntime.settle(battle.id, battleRuntime.OUTCOMES.DEFEAT, { reason: 'victim_vanished' }); } catch (e) {}
    return lines;
  }

  // —— 终局二：脱逃（象群救走 / 愤怒期挣脱）——
  if (victim.escaped) {
    lines.push(victim.escapedBy === 'herd_rescue'
      ? '象群填平了坑边的土坎，坑里的家伙踩着土坎爬了上来——它们跟着群跑远了。'
      : '坑里的家伙趁着人不注意，一纵身上了坑沿，头也不回地跑了。');
    try { battleRuntime.settle(battle.id, battleRuntime.OUTCOMES.DEFEAT, { reason: victim.escapedBy || 'escaped' }); } catch (e) {}
    return lines;
  }

  // —— 终局三：自然困死（绝望期满，无人收尾）——
  //   onSpearKill 钩子会先一步 settle；这里是兜底（玩家忘了收尾 / 离线）。
  if (victim.dead && !victim.killedBy) {
    try { battleRuntime.settle(battle.id, battleRuntime.OUTCOMES.DEFEAT, { reason: 'wasted_in_pit' }); } catch (e) {}
    return lines;
  }

  // —— 阶段迁移叙事（angry → exhausted → dying）——
  const prevStage = battle._siegeStage || 'angry';
  if (victim.stage !== prevStage) {
    const key = `${prevStage}->${victim.stage}`;
    if (STAGE_CHANGE_FLAVOR[key]) lines.push(STAGE_CHANGE_FLAVOR[key]);
    battle._siegeStage = victim.stage;
    // 推进到 finish 阶段的视觉标志
    if (victim.stage === 'dying') {
      try { battleRuntime.advance(battle.id, 'finish'); } catch (e) {}
    }
  }

  // —— 象群救援来回（防抖：状态翻转才说一句）——
  let threat = { dangerous: false };
  try { threat = fauna.herdThreatAt(battle.battlefield.x, battle.battlefield.y, 25); } catch (e) {}
  if (threat.dangerous && !battle._rescueSeen) {
    lines.push(RESCUE_NARRATE.back);
    battle._rescueSeen = true;
  } else if (!threat.dangerous && battle._rescueSeen) {
    lines.push(RESCUE_NARRATE.away);
    battle._rescueSeen = false;
  }

  return lines;
}

// ============================================================================
// 结算钩子：胜负都入 chronicle（成功/失败都留痕）
// ============================================================================

function onVictory(battle, result, _casualties) {
  const hunter = (result && result.hunterName) || '族人';
  const text = `一场围猎收了尾——${battle.target.label}倒在坑里，${hunter}带着族人围上来分割抬运。`;
  writeChronicle('hunt_mammoth_victory', text, battle, result);
}

function onDefeat(battle, result, _casualties) {
  const reason = (result && result.reason) || '';
  let text;
  if (reason === 'herd_rescue') {
    text = '坑里的巨兽被象群救了上去，跟着群跑远了——这一趟白守。';
  } else if (reason === 'wasted_in_pit') {
    text = '坑里的巨兽没能等到矛尖，自己耗死在了坑里——天寒地冻，肉也割不下来，这一趟白忙。';
  } else {
    text = '坑里的巨兽跑了——这一趟围猎没个结果。';
  }
  writeChronicle('hunt_mammoth_defeat', text, battle, result);
}

function onDraw(battle, _result, _casualties) {
  writeChronicle('hunt_mammoth_draw', '日头偏西，围猎的人散了——这一仗没个结果。', battle, null);
}

function onAbort(battle, _result, _casualties) {
  writeChronicle('hunt_mammoth_abort', '围猎的人撤了——这事搁下，下回再说。', battle, null);
}

/**
 * 战役过程落盘（QQ-11，2026-09-26）。
 *   【它补的是什么】此前一场围猎的**过程**只活在 `battle.reports` 这个**进程内存数组**里 ——
 *     `battleByVictim` 与 `battle.reports` 都随进程重启蒸发 ⇒ 重启后只知道"猎到了"，
 *     不知道"怎么打的"（哪一句是落坑时说的、哪一句是它脱力时说的、谁下的手）。
 *     现在结算时把整场连人带话落到 `world/battles/<battleId>.json`，**离线可回放**。
 *   ⛔ 只记录、不干预：outcome / stage / reports 全是读出来的原值，一个字不改。
 *   ⛔ 也不在这里给玩家播报（QQ-8 定案）——落盘 ≠ 推送。
 */
function persistBattle(battle, result) {
  if (!battle || !battle.id) return;
  try {
    if (!fs.existsSync(BATTLES_DIR)) fs.mkdirSync(BATTLES_DIR, { recursive: true });
    writeJsonAtomic(path.join(BATTLES_DIR, `${battle.id}.json`), {
      battleId: battle.id,
      kind: battle.kind,
      outcome: battle.outcome || (result && result.outcome) || null,
      reason: (result && result.reason) || null,
      target: battle.target || null,
      battlefield: battle.battlefield || null,
      participants: battle.participants || null,
      // B1 修复：阶段序列在 battle.stateMachine.stages（battleRuntime 创建的 battle 没有顶层 stages 字段），
      // 原先错取 battle.stages ⇒ 永远 undefined ⇒ 落盘 stages 恒为 []。
      stages: Array.isArray(battle.stateMachine && battle.stateMachine.stages)
        ? battle.stateMachine.stages.slice() : [],
      startedAt: battle.startedAt || null,
      endedAt: battle.endedAt || null,
      // ★ 本轮要留的东西：整场战役的逐句战报
      reports: Array.isArray(battle.reports) ? battle.reports.slice() : []
    }, `[huntBattle] 战役过程 ${battle.id}`);
  } catch (e) {
    console.warn(`[huntBattle] 战役落盘失败：${e.message}`);
  }
}

function writeChronicle(type, text, battle, result) {
  // 入史与落盘是**一对**：只入史不落盘，重启后就只剩一个结论、没有过程（本轮之前就是这个样子）。
  // 四个终局钩子（胜/败/平/撤）都会走到这里 ⇒ 落盘只有这一处写入点，⛔ 别在别处再写一份。
  persistBattle(battle, result);
  // C2 · 战役结算自动产情报：这一仗打完，参战的人把"这猎物/这地方怎么对付"记成一条情报。
  //   ⛔ 铁律 8：payload 只放结构标识（battleId/outcome/猎物标签），不弹现代词、不下发玩家；
  //   载体 = 参战猎人（attacker），无人参战 ⇒ emit 返回 null（从未被发现=情报不存在）。
  emitIntelligence(battle, result);
  if (!chronicle || typeof chronicle.recordWorldEvent !== 'function') return;
  try {
    chronicle.recordWorldEvent({
      type,
      text,
      ts: Date.now(),
      meta: {
        battleId: battle.id,
        kind: battle.kind,
        targetLabel: battle.target.label,
        victimId: battle.target.entityId || null,
        hunter: (result && result.hunterName) || null,
        reason: (result && result.reason) || null
      }
    });
  } catch (e) {
    console.warn(`[huntBattle] 入史失败：${e.message}`);
  }
}

/**
 * C2 · 把一场狩猎战役的结算登记成一条情报知识项（enemy_habit）。
 *   - topic：'hunt:' + 猎物实体id（同一片猎场反复打 ⇒ 幂并到同一条，载体累加）。
 *   - carriers：参战猎人（attacker participants）；B1 部落单元落地后可升级为 {kind:'unit'}。
 *   - 传播：cultural（狩猎经验在部落内代际/口耳相传），latencyMs=0（当场就懂）。
 *   ⛔ 全程 try/catch：情报登记失败绝不影响战报入史与结算主流程。
 */
function emitIntelligence(battle, result) {
  if (!knowledgeMod || !battle) return;
  try {
    const hunters = (battle.participants && battle.participants.attacker) || [];
    const carriers = [];
    const seen = new Set();
    for (const p of hunters) {
      if (!p || !p.id || seen.has(p.id)) continue;
      seen.add(p.id);
      carriers.push({ kind: 'player', id: String(p.id) });
    }
    // 无人参战（纯离线/沙箱空跑）⇒ 从未被发现，不创建知识项（C1 灭失条件②）
    if (!carriers.length) return;
    const topic = 'hunt:' + (battle.target.entityId || battle.id);
    knowledgeMod.emit({
      kind: knowledgeMod.KIND.ENEMY_HABIT,
      topic,
      payload: {
        battleId: battle.id,
        outcome: (result && result.outcome) || null,
        targetLabel: battle.target.label,
        herdId: (battle.participants && battle.participants.defender && battle.participants.defender[0] && battle.participants.defender[0].id) || null
      },
      carriers,
      propagation: { scope: knowledgeMod.SCOPE.CULTURAL, latencyMs: 0, trigger: knowledgeMod.TRIGGER.TEACHING },
      nowMs: Date.now()
    });
  } catch (e) {
    console.warn(`[huntBattle] 情报登记失败：${e.message}`);
  }
}

// ============================================================================
// tick 驱动（由 worldTick 60s 循环调用）：推 battleRuntime.tick，把新战报转成事件
// ============================================================================

/**
 * 推进所有狩猎战役，并把本 tick 新增的战报转成世界事件（供 index.js 广播）。
 * @param {number} now
 * @returns {Array<{kind:'battle_report', battleId:string, text:string, ts:number}>}
 */
function tick(now = Date.now()) {
  const out = [];
  let results = [];
  try { results = battleRuntime.tick(now) || []; } catch (e) {
    console.warn(`[huntBattle] battleRuntime.tick 失败：${e.message}`);
    return out;
  }
  for (const r of results) {
    for (const text of r.reports) {
      out.push({ kind: 'battle_report', battleId: r.battleId, text, ts: now });
    }
  }
  return out;
}

// ============================================================================
// 内部小工具
// ============================================================================

function pushLine(battle, stage, text) {
  // 直接走 battleRuntime 不导出 pushReport 的口子——用 advance 不了，
  // 这里借 onTick 返回值之外的途径：battle.reports 是公开数组，append 一条即可。
  battle.reports.push({ ts: Date.now(), stage, text });
}

/** 收集战场附近的在线玩家名（参与方attacker；纯叙事用，不参与结算）。 */
function collectHuntersNear(x, y) {
  try {
    const world = require('./world');
    const out = [];
    for (const p of world.state.players.values()) {
      if (!p.online) continue;
      const d = Math.hypot((p.x || 0) - x, (p.y || 0) - y);
      if (d <= 60) out.push({ id: p.id, name: p.name });
    }
    return out;
  } catch (e) {
    return [];
  }
}

/** 读当前季节（fallback 'unknown'，不影响叙事）。 */
function currentSeason() {
  try {
    const fauna = require('./fauna');
    return fauna.seasonOf ? fauna.seasonOf(Date.now()) : null;
  } catch (e) { return null; }
}

// ============================================================================
// 测试 / 沙箱辅助
// ============================================================================

function _reset() {
  battleByVictim.clear();
  battleRuntime._reset();
}

module.exports = {
  HUNT_STAGES,
  onPitfall,
  onSpearKill,
  onSpearHitMiss,
  onBullHuntOutcome,
  tick,
  _reset,
  // 暴露给验证器看内部映射
  _map: battleByVictim
};
