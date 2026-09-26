// server/battleRuntime.js —— 通用战役运行时（五要素引擎 · A1 骨架）
// ============================================================================
// 【为什么需要它】
//   docs/19 §3.1 的核心洞察：小规模高生产力入侵低生产力，与狩猎猛犸是同一类事件——
//   一个群体对另一个目标发起的、有目的、有风险、有时空边界的行动。
//   本模块把"猛犸狩猎流程"里散落的生命周期（启动 → 推进 → 结算 → 收尾）抽象成
//   **与具体题材无关**的战役运行时：PVE（狩猎）与文明冲突（入侵）共用一套生命周期。
//
// 【五要素（docs/19 §3.2）】
//   1. 参与方 participants —— 攻击方 / 防御方 / 第三方（多参与方，参数化）
//   2. 目标/战利品 target —— 被围的兽群 / 被劫的部落；战利品钩子由题材侧挂
//   3. 战场 battlefield —— 坐标 / 半径 / 地形修正 / 季节修正
//   4. 状态机 stateMachine —— 阶段序列（侦查→接触→交战→追击→结算），可配置
//   5. 结算 settlement —— 胜负钩子 + 伤亡规则（D7 待拍板，参数化不设默认值）
//
// 【战役期间临时合并相关片（docs/19 §五）】
//   大型狩猎 / 军事冲突是"跨片交互最密集"的场景。本模块在 start() 时调用
//   spec.shards.onMerge（题材侧把相关片临时并到一个运行单元），在 teardown() 时
//   调用 spec.shards.onRestore 还原。引擎本身不假设片长什么样——它只保证
//   "合并一定发生、还原一定发生、异常路径也还原"（try/finally 兜底）。
//
// 【tick 战报制（D5 已定案）】
//   每个 tick 产生一条叙事战报（{ ts, stage, text }），玩家看到的是叙事流，
//   不是数字（铁律 1）。战报存在 battle.reports 里，由题材侧决定怎么广播/入史。
//
// 【tick 走哪里】
//   ⛔ 本模块**不裸起 setInterval**（docs/27 §3.5）。它只暴露 `tick(now)` 纯函数，
//   由 index.js 现有的 `60s:world+flush` 定时器（已在 tickDispatcher 注册）驱动。
//   战役节奏与世界 tick 同构——这正是 D5"与神经元 tick 同构"的工程落点。
//
// 【持久化边界】
//   本模块是**运行时编排器**，不是事实源：战役 underlying 的实体（被困巨兽 / 兽群 /
//   尸体 / 拖架）由各自模块（fauna / carcass / transport）落盘。战役本身在内存里
//   存活——进程重启后，未结算的战役"句柄"消失，但被困巨兽仍在坑里、玩家仍可通过
//   既有指令继续收尾。这是 A1 骨架的刻意取舍（A3 迁移狩猎时再决定是否要把战役句柄
//   也落盘）。
//
// 【D7 伤亡规则（开放决策点 · 不得擅自定默认值）】
//   spec.settlement.casualtyRule 必须由调用方显式传入。若为 null（默认），
//   settle() 会跳过伤亡应用、在战报里记一条"D7 待作者拍板"，绝不擅自套用
//   "永久死亡 + 繁衍补充"或任何其他倾向。
// ============================================================================

'use strict';

const persist = require('./store'); // 落盘原语（本模块 A1 骨架暂不落盘，保留 require 以备 A3）

// —— 战役阶段名（通用状态机骨架；题材侧可在 spec.stateMachine.stages 里覆盖顺序）——
//   狩猎：侦查→驱赶→落坑→围困→收尾→结算
//   入侵：侦查→接触→劫掠→追击→结算
//   共用骨架：scout → contact → engage → pursue → settle
const DEFAULT_STAGES = ['scout', 'contact', 'engage', 'pursue', 'settle'];

// —— 战役结果枚举（结算钩子用）——
const OUTCOMES = Object.freeze({
  VICTORY: 'victory',   // 攻击方达成目标
  DEFEAT: 'defeat',     // 攻击方被击退 / 目标逃脱
  DRAW: 'draw',         // 双方都没达成（时间到 / 主动撤离）
  ABORT: 'abort'        // 人为中止（玩家撤离 / 全员离线）
});

// —— 活动战役注册表（进程内存单例；不落盘，见文件头"持久化边界"）——
const active = new Map(); // battleId -> battle 对象

let _nextId = 1;

// ============================================================================
// 启动战役
// ============================================================================

/**
 * 启动一场战役。
 *
 * @param {object} spec 战役规格（五要素 + 钩子）：
 * @param {string} spec.kind                  题材标识（'hunt_mammoth' | 'raid' | ...）
 * @param {object} spec.participants         参与方：{ attacker:[ref], defender:[ref], third:[ref] }
 * @param {object} spec.target                目标/战利品：{ kind, entityId, label, spoilHooks }
 * @param {object} spec.battlefield           战场：{ x, y, radiusPx, terrain, season }
 * @param {object} [spec.stateMachine]        状态机：{ stages:[...], initial }
 * @param {object} spec.settlement           结算：{ hooks:{onVictory,onDefeat,onDraw,onAbort},
 *                                              casualtyRule:null /* D7 待拍板 *\/ }
 * @param {object} [spec.shards]              临时合并片：{ merged:[shardId], onMerge(), onRestore() }
 * @param {number} [spec.maxDurationMs]       战役最长时长（到点强制 DRAW，防挂死）
 * @param {Function} [spec.onTick]            每 tick 题材侧回调 (battle, now) => [reportLine]
 * @returns {object} battle 对象
 */
function start(spec) {
  if (!spec || typeof spec !== 'object') {
    throw new Error('[battleRuntime] start(spec) 需要规格对象');
  }
  if (!spec.kind) throw new Error('[battleRuntime] spec.kind 必填（题材标识）');
  if (!spec.participants) throw new Error('[battleRuntime] spec.participants 必填（参与方）');
  if (!spec.target) throw new Error('[battleRuntime] spec.target 必填（目标/战利品）');
  if (!spec.battlefield) throw new Error('[battleRuntime] spec.battlefield 必填（战场）');
  if (!spec.settlement) throw new Error('[battleRuntime] spec.settlement 必填（结算钩子）');

  const now = Date.now();
  const stages = (spec.stateMachine && spec.stateMachine.stages) || DEFAULT_STAGES.slice();
  const initial = (spec.stateMachine && spec.stateMachine.initial) || stages[0];
  if (!stages.includes(initial)) {
    throw new Error(`[battleRuntime] initial stage "${initial}" 不在 stages 里`);
  }

  const battle = {
    id: `btl_${now}_${_nextId++}`,
    kind: spec.kind,
    startedAt: now,
    lastTickAt: now,
    endedAt: null,
    outcome: null,

    // —— 五要素 ——
    participants: {
      attacker:  (spec.participants.attacker  || []).slice(),
      defender:  (spec.participants.defender  || []).slice(),
      third:     (spec.participants.third     || []).slice()
    },
    target: {
      kind: spec.target.kind,
      entityId: spec.target.entityId || null,
      label: spec.target.label || '目标',
      spoilHooks: spec.target.spoilHooks || {}
    },
    battlefield: {
      x: spec.battlefield.x,
      y: spec.battlefield.y,
      radiusPx: spec.battlefield.radiusPx || 40,
      terrain: spec.battlefield.terrain || 'unknown',
      season: spec.battlefield.season || null
    },
    stateMachine: {
      stages,
      current: initial,
      stageStartedAt: now,
      transitions: [] // 阶段迁移记录 [{ from, to, at }]
    },
    settlement: {
      hooks: spec.settlement.hooks || {},
      // D7：默认 null = 待作者拍板；绝不擅自填值
      casualtyRule: spec.settlement.casualtyRule == null ? null : spec.settlement.casualtyRule
    },

    // —— 临时合并片 ——
    shards: {
      merged: (spec.shards && spec.shards.merged) ? spec.shards.merged.slice() : [],
      onMerge:  (spec.shards && spec.shards.onMerge)  || null,
      onRestore: (spec.shards && spec.shards.onRestore) || null,
      mergedAt: null
    },

    // —— tick 战报（叙事流，无数字）——
    reports: [],

    // —— 题材侧每 tick 回调 ——
    onTick: spec.onTick || null,

    // —— 时长上限 ——
    maxDurationMs: spec.maxDurationMs || (3 * 3600 * 1000) // 默认 3 小时（围猎典型时长）
  };

  // —— 合并相关片（失败也要把战役建起来，合并失败记一条报告）——
  if (battle.shards.onMerge) {
    try {
      battle.shards.onMerge(battle);
      battle.shards.mergedAt = now;
      pushReport(battle, 'scout', `相关的几处地界临时并到一处，人兽都聚在这片猎场里。`);
    } catch (e) {
      pushReport(battle, 'scout', `（地界并合时出了岔子：${e.message}——仍按散地各自为战。）`);
    }
  }

  active.set(battle.id, battle);
  return battle;
}

// ============================================================================
// tick 推进（由 index.js 的 60s:world+flush 定时器调用；不裸起 setInterval）
// ============================================================================

/**
 * 推进所有活动战役。
 * @param {number} [now]
 * @returns {Array<{battleId:string, reports:string[]}>} 本 tick 各战役产生的新战报
 */
function tick(now = Date.now()) {
  const out = [];
  for (const battle of active.values()) {
    if (battle.endedAt) continue;
    const dtMs = now - battle.lastTickAt;
    battle.lastTickAt = now;

    // —— 时长上限：到点强制 DRAW ——
    if (now - battle.startedAt >= battle.maxDurationMs) {
      pushReport(battle, battle.stateMachine.current, `日头偏西，人困兽散——这一仗再拖下去也没个结果，各自收了。`);
      settle(battle.id, OUTCOMES.DRAW);
      out.push({ battleId: battle.id, reports: drainNewReports(battle) });
      continue;
    }

    // —— 题材侧每 tick 回调（可追加战报、可要求推进阶段）——
    try {
      if (typeof battle.onTick === 'function') {
        const lines = battle.onTick(battle, now, dtMs) || [];
        for (const ln of lines) pushReport(battle, battle.stateMachine.current, ln);
      }
    } catch (e) {
      // 题材侧 tick 炸了不拖垮整个世界 tick（与 worldTick.js 热路径 try/catch 同纪律）
      console.warn(`[battleRuntime] ${battle.id} onTick 异常：${e.message}`);
    }

    out.push({ battleId: battle.id, reports: drainNewReports(battle) });
  }
  return out;
}

// ============================================================================
// 阶段迁移（题材侧 / 玩家指令驱动）
// ============================================================================

/**
 * 推进到下一阶段（或指定阶段）。
 * @param {string} battleId
 * @param {string} [toStage]  省略则按 stages 顺序推下一个
 * @returns {boolean} 是否迁移成功
 */
function advance(battleId, toStage) {
  const battle = active.get(battleId);
  if (!battle || battle.endedAt) return false;
  const sm = battle.stateMachine;
  const fromIdx = sm.stages.indexOf(sm.current);
  const to = toStage || sm.stages[fromIdx + 1];
  if (!to || !sm.stages.includes(to)) return false;
  if (to === sm.current) return false;
  sm.transitions.push({ from: sm.current, to, at: Date.now() });
  sm.current = to;
  sm.stageStartedAt = Date.now();
  pushReport(battle, to, stageFlavor(to));
  return true;
}

/** 阶段叙事（通用骨架；题材侧可在 onTick 里覆盖） */
function stageFlavor(stage) {
  switch (stage) {
    case 'scout':   return '探子散开，先摸清兽群的来路与风向。';
    case 'contact': return '两边照了面，空气绷紧了。';
    case 'engage':  return '动起手来——喊声、蹄声、矛尖的风声搅成一团。';
    case 'pursue':  return '得手的 / 脱逃的，都在往远处跑。';
    case 'settle':  return '仗打完了，该清点的清点，该抬走的抬走。';
    default:        return '';
  }
}

// ============================================================================
// 结算
// ============================================================================

/**
 * 结算一场战役。
 * @param {string} battleId
 * @param {string} outcome  OUTCOMES 之一
 * @param {object} [result] 题材侧结算结果（战利品清单 / 伤亡名单等，由钩子消费）
 * @returns {object|null}
 */
function settle(battleId, outcome, result = {}) {
  const battle = active.get(battleId);
  if (!battle) return null;
  if (battle.endedAt) return battle; // 幂等

  battle.endedAt = Date.now();
  battle.outcome = outcome;
  battle.stateMachine.current = 'settle';

  // —— D7 伤亡规则：未拍板则跳过、记一条待办 ——
  let casualties = null;
  if (battle.settlement.casualtyRule == null) {
    pushReport(battle, 'settle', '（伤亡如何处置——还没个定法，这一遭先不记账。）');
    console.warn(`[battleRuntime] ${battle.id} 伤亡规则（开放决策点）待作者拍板：casualtyRule=null，跳过伤亡应用`);
  } else {
    try {
      casualties = battle.settlement.casualtyRule(battle, outcome, result);
    } catch (e) {
      console.warn(`[battleRuntime] ${battle.id} casualtyRule 异常：${e.message}`);
    }
  }

  // —— 胜负钩子（题材侧写战利品 / 仇恨 / 知识回写）——
  const hooks = battle.settlement.hooks || {};
  const hookName = ({
    [OUTCOMES.VICTORY]: 'onVictory',
    [OUTCOMES.DEFEAT]:  'onDefeat',
    [OUTCOMES.DRAW]:    'onDraw',
    [OUTCOMES.ABORT]:   'onAbort'
  })[outcome];
  if (hookName && typeof hooks[hookName] === 'function') {
    try { hooks[hookName](battle, result, casualties); }
    catch (e) { console.warn(`[battleRuntime] ${battle.id} 结算钩子 ${hookName} 异常：${e.message}`); }
  }

  pushReport(battle, 'settle', `这一仗收场了。`);

  // —— 还原临时合并的片（无论结算成功失败都要还原）——
  teardown(battle);
  return battle;
}

// ============================================================================
// 收尾还原（状态无残留）
// ============================================================================

/**
 * 从活动注册表移除战役，并还原临时合并的片。
 * ⚠️ 幂等；异常路径也调用（settle 末尾）。
 */
function teardown(battleOrId) {
  const battle = typeof battleOrId === 'string' ? active.get(battleOrId) : battleOrId;
  if (!battle) return;

  // —— 还原合并片 ——
  if (battle.shards.onRestore && battle.shards.mergedAt) {
    try { battle.shards.onRestore(battle); }
    catch (e) { console.warn(`[battleRuntime] ${battle.id} onRestore 异常：${e.message}`); }
  }
  battle.shards.merged = [];
  battle.shards.mergedAt = null;

  active.delete(battle.id);
}

// ============================================================================
// 查询
// ============================================================================

function get(battleId) { return active.get(battleId) || null; }
function list() { return Array.from(active.values()); }
function count() { return active.size; }

/** 某坐标附近进行中的战役（战场半径内） */
function near(x, y, rangePx = null) {
  const out = [];
  for (const b of active.values()) {
    const r = rangePx != null ? rangePx : b.battlefield.radiusPx;
    if (((b.battlefield.x - x) ** 2 + (b.battlefield.y - y) ** 2) <= r * r) out.push(b);
  }
  return out;
}

// ============================================================================
// 内部：战报
// ============================================================================

function pushReport(battle, stage, text) {
  battle.reports.push({ ts: Date.now(), stage, text });
}

/** 取出自上次 drain 以来的新战报（每 tick 调用方拿一次） */
function drainNewReports(battle) {
  // 简单实现：battle._drainedIdx 记录已交付到哪条
  if (battle._drainedIdx == null) battle._drainedIdx = 0;
  const fresh = battle.reports.slice(battle._drainedIdx).map(r => r.text);
  battle._drainedIdx = battle.reports.length;
  return fresh;
}

// ============================================================================
// 测试 / 沙箱辅助
// ============================================================================

/** 清空所有活动战役（验证器用；生产路径不调用） */
function _reset() {
  for (const b of active.values()) teardown(b);
  active.clear();
}

module.exports = {
  OUTCOMES,
  DEFAULT_STAGES,
  start, tick, advance, settle, teardown,
  get, list, count, near,
  _reset
};
