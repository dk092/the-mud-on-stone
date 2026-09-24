'use strict';
// worldCraftQuery.js —— 打制查询 / 场景查询 / 兽皮状态 / 可用指令清单 / 兽迹事件 / 投放滚石 / 石球堆装卸
//   （自 world.js 第 4487-4715 行整段搬出；world.js 切分 · **第 7 刀**，2026-09-24）
//
// 【为什么切得动】这 9 个函数在 world.js 内**零内部调用者**——各只出现 2 次（定义 + 导出表）；
//   命令路由走 w.queryCraftProgress / w.viewBallsCmd 这些，**对外导出面一个字段都没变**。
//
// 【边界】下一节「战利品分配」的 _CN_TENTHS + parseTenths 留在 world.js：parseTenths 被 allocCmd 调；
//   checkHerdPitCollisions 也被本块（applyTrackingEvent 那一片）和别处调用 ⇒ 留在 world.js，注入进来。
//
// 【依赖注入】本模块**不 require world**（会成环）。
//   fs / path / life / explore / fauna / construction / ecology / smoke / quant / haul 都是叶子模块
//   （均不 require world），直接 require；其余 8 件由 world.js 注入。注入点在第 4487 行：
//   DAILY_DIR(88 const) / CRAFTS(254 const) / state(638 const) / MATERIAL_LABEL(3963 const)
//   savePlayer(914 fn) / inCave(1421 fn) / observe(1490 fn) / checkHerdPitCollisions(5056 fn，声明已提升)。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const fs = require('fs');
const path = require('path');
const life = require('./life');
const explore = require('./explore');
const fauna = require('./fauna');
const construction = require('./construction');
const ecology = require('./ecology');
const smoke = require('./smoke');
const quant = require('./quant');
const haul = require('./haul');

/**
 * @param {object} deps  { DAILY_DIR, CRAFTS, state, MATERIAL_LABEL,
 *                         savePlayer, inCave, observe, checkHerdPitCollisions }
 */
module.exports = function createWorldCraftQuery(deps) {
  const { DAILY_DIR, CRAFTS, state, MATERIAL_LABEL,
          savePlayer, inCave, observe, checkHerdPitCollisions } = deps;

function queryCraftProgress(playerId) {
  const player = state.players.get(playerId);
  const lines = [];
  if (player.craft) {
    const cfg = CRAFTS[player.craft.type];
    const progress = Math.min(1, (Date.now() - player.craft.startedAt) / player.craft.durationMs);
    const stageIdx = Math.min(player.craft.stage, cfg.stages.length);
    const stageName = (cfg.stages.slice(0, stageIdx).map(s=>s.name).join(' → ') || '刚开始') + (stageIdx < cfg.stages.length ? ` → ${cfg.stages[stageIdx].name}（进行中）` : ' → 即将完工');
    // 【N6】不报「已走 37%」/「崩过 3 次」/「还需 1.2 小时」——进度、成败计数、剩余估算
    //   三者都在替玩家判断，一律走 quant 的处境词（世界里的量才允许留数字）。
    lines.push(`托管打制${cfg.label}，${quant.progressWord(progress)}`);
    lines.push(`当前工序：${stageName}`);
    lines.push(`这些日子里${quant.timesWord(player.craft.failures)}。`);
    const remainMs = Math.max(0, player.craft.durationMs - (Date.now() - player.craft.startedAt));
    lines.push(`${quant.remainWord(remainMs)}（按真实时辰走，离线也在走）。`);
  } else if (player.manualCraft) {
    const cfg = CRAFTS[player.manualCraft.craftType];
    const mc = player.manualCraft;
    const done = mc.doneSteps;
    const stepNames = cfg.manualSteps.map(s => done.indexOf(s.cmd) >= 0 ? `✔${s.cmd}` : `·${s.cmd}`);
    const last = done[done.length - 1];
    lines.push(`分步打制${cfg.label}${last ? `，做到「${last}」了` : '，还没下第一步'}。`);
    lines.push(stepNames.join(' → '));
    if (mc.failures) lines.push(`${quant.timesWord(mc.failures)}（影响成色）。`);
  } else {
    lines.push('你手头正闲着，没在打什么东西。');
  }
  return { ok: true, action: 'scout', title: '【打制进度】', lines, ...observe(playerId) };
}

/** 查询当前场景环境：是否在洞中 / 露天 / 背风 / 近火 —— 影响打制失败率 */
function querySceneEnv(playerId) {
  const player = state.players.get(playerId);
  const inCave_ = inCave(player.x, player.y);
  const nearFire = smoke.nearbyAll(player.x, player.y, 50, ['fire']).some(f => f.lit);
  const night = explore.isNight();
  const env = [];
  env.push(inCave_ ? '✅ 在洞中风干处（打制失败率正常）' : (night ? '⚠️ 夜间露天（夜风易吹落石片，失败率略升）' : '🌿 露天（天气好，失败率正常）'));
  if (nearFire) env.push('🔥 附近有火塘（指尖暖和，不容易冻僵）');
  else env.push('❄️ 离火塘远（露天或远处洞角，手指容易发麻）');
  // 【N6】不报「疲劳 78」也不报阈值「>70」——那等于把判定线直接告诉玩家（铁律 1）。
  //   档位词走 `life` 的分段描述（同一套词，别再在 world 里自建；旧代码的饥饿档位是反的）。
  const fatigueW = life.describeFatigue(player.life.fatigue);
  const hungerW = life.describeHunger(player.life.hunger);
  env.push(`💪 疲劳：${fatigueW}${player.life.fatigue >= 70 ? '（手在抖，这会儿打制容易失手，先歇歇）' : ''}`);
  env.push(`🍖 饱腹：${hungerW}${player.life.hunger <= 40 ? '（肚子空着打不动，先垫垫）' : ''}`);
  return { ok: true, action: 'scout', title: '【打制环境】', lines: env, ...observe(playerId) };
}

/** 查询兽皮状态（为后续鞣制/穿兽皮预留的轻量查询） */
function queryHideStatus(playerId) {
  const player = state.players.get(playerId);
  const inv = player.inventory || [];
  const now = Date.now();
  const isScout = player.role === 'scout';
  const lines = [];

  // —— 生兽皮 / 鞣制软皮（type='hide'）——
  const hides = inv.filter(i => i.type === 'hide');
  if (hides.length > 0) {
    lines.push(isScout ? '【兽皮观测】' : '你翻了翻身上的皮张：');
    for (const h of hides) {
      const kind = h.kind || '?';
      const label = h.label || kind;
      if (kind === 'raw_hide') {
        // 生皮：显示剩余腐败时间
        const remainMs = h.spoilAt ? Math.max(0, h.spoilAt - now) : 0;
        const remainH = Math.round(remainMs / 3600000 * 10) / 10;
        const spoiled = remainMs <= 0;
        const status = spoiled ? '已经发馊发黑，快丢'
          : remainH <= 6 ? `快坏了——只剩 ${remainH} 小时，赶紧鞣`
          : remainH <= 24 ? `还行——剩约 ${remainH} 小时`
          : `新鲜得很——还剩 ${remainH} 小时（岩洞存的）`;
        lines.push(isScout
          ? `· 生皮（${label}）：${status}。${h.size === 'full' ? '整张' : h.size || ''}。`
          : `· 生皮：${status}。`);
      } else if (kind === 'tanned_hide') {
        const edge = h.edge || '';
        lines.push(isScout
          ? `· 鞣软皮（${label}）：${edge}`
          : `· 鞣软皮：${h.quality === 'fine' ? '揉得软而润' : h.quality === 'fair' ? '大部分吃脂了' : '硬邦邦的，小心裂'}。${edge}`);
      } else {
        lines.push(`· 皮（${kind}）`);
      }
    }
  }

  // —— 衣物（type='gear'）——
  const gears = inv.filter(i => i.type === 'gear');
  if (gears.length > 0) {
    if (lines.length) lines.push('');
    lines.push(isScout ? '【衣物观测】' : '你摸了摸身上的穿戴：');
    for (const g of gears) {
      const kind = g.kind || '?';
      const label = g.label || kind;
      const warmth = g.quality === 'fine' ? '严实挡风' : g.quality === 'fair' ? '大体挡得住' : '漏风漏得厉害';
      lines.push(isScout
        ? `· ${label}：${warmth}。${g.edge || ''}`
        : `· ${label}：${warmth}。`);
    }
  }

  if (lines.length === 0) {
    lines.push('你行囊里没有兽皮，也没有缝制的衣物。');
  }
  return { ok: true, action: 'scout', title: '【兽皮与衣物】', lines, ...observe(playerId) };
}

/** 列出当前可用的打制分步指令（帮助玩家按顺序敲） */
function listCraftCommands(playerId) {
  const player = state.players.get(playerId);
  const mc = player.manualCraft;
  const lines = [];
  if (mc) {
    const cfg = CRAFTS[mc.craftType];
    const done = mc.doneSteps;
    lines.push(`== 当前打制：${cfg.label}（分步模式）==`);
    cfg.manualSteps.forEach((s, i) => {
      const marker = done.indexOf(s.cmd) >= 0 ? '✔' : '·';
      const extra = (s.finalStep || s.finalStage) ? '  ← 完工' : (s.redo ? `（崩了重敲耗 ${Object.entries(s.redo).map(([k,v])=>`${quant.cnNum(v)} ${MATERIAL_LABEL[k] || k}`).join('、')}）` : '');
      lines.push(`${marker} ${s.cmd}${extra}`);
    });
  } else {
    lines.push('== 可用分步打制指令 ==');
    lines.push('（挑一个想做的，先敲第一步；或用「制作XX」一键托管）');
    for (const [ct, cfg] of Object.entries(CRAFTS)) {
      if (!cfg || !cfg.manualSteps) continue;
      if (ct === 'stone_whistle') continue;
      lines.push(`· ${cfg.label}：${cfg.manualSteps.map(s=>s.cmd).join(' → ')}`);
    }
  }
  return { ok: true, action: 'scout', title: '【打制指令】', lines, ...observe(playerId) };
}

function applyTrackingEvent(ev) {
  const p = ev.player;
  if (ev.mark && !p.marks.confirmed.some(m => m.id === ev.mark.id)) {
    p.marks.confirmed.push(ev.mark);
    savePlayer(p);
  }
  try {
    fs.mkdirSync(DAILY_DIR, { recursive: true });
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const file = path.join(DAILY_DIR, `${day}.md`);
    const stamp = d.toTimeString().slice(0, 8);
    fs.appendFileSync(file, `\n## [${stamp}] ${p.name}（${p.role}）· 象群跟踪\n${ev.text}\n`, 'utf8');
  } catch (e) { /* 落盘失败不影响游戏 */ }
}

// ============ 投放滚石（驱赶道具）============
// 释放已备妥的滚石：广播世界事件（巨大轰鸣）+ 增加生态狩猎压力
// 后续驱赶系统（A5）将以此为核心道具之一，配合火把/呐喊把象群赶向陷坑
function releaseBoulderCmd(playerId) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再拉绳子。' };
  }
  const r = construction.releaseBoulder(player, { resources: state.resources, shelter: state.shelter });
  if (!r.ok) return { ok: false, error: r.error };
  // 生态加压：滚石是强驱赶手段，加 0.3 压力
  try { ecology.onStampede('boulder'); } catch (e) { /* 生态失败不影响投放 */ }
  // 兽群惊逃：惊扰强度由 H8 物理量决定（动能→strength；不再硬编码 1.0/1.15）
  // 滚石组加成保留：早把支台垫稳、绳子理顺了，石头出坡更急（强度 ×1.15，钳到上限 1.2）
  const boulderBoost = player.huntRole === 'boulder';
  const scareStrength = (r.physics && r.physics.scareStrength) ? r.physics.scareStrength : 0.8;
  let stampedeResult = null;
  try {
    stampedeResult = fauna.triggerStampede({
      x: r.released.x, y: r.released.y,
      strength: boulderBoost ? Math.min(1.2, scareStrength * 1.15) : scareStrength, type: 'boulder',
      sourceName: player.name
    });
  } catch (e) { /* 兽群驱赶失败不影响投放 */ }
  // 检查落坑：兽群被惊逃后可能踩进陷坑
  let pitEvents = [];
  try { pitEvents = checkHerdPitCollisions(); } catch (e) {}
  // 保存玩家（marks 已被 construction 改掉）
  savePlayer(player);
  // P2-2/P2-4：释放事件广播给全体族人（不再仅建造者可见）；滚石路径下方若有人，
  //   二级示警「躲开」也随公告传开——落石路径上的人能听到这声提醒。
  const noticeText = `【荒原轰鸣】远处传来轰隆隆的巨响，像天雷滚过地面——有人在坡上放了滚石，大地震得脚底下发麻。${r.warnedPath ? '坡边隐约有人扬声大喊「躲开——！」。' : ''}`;
  const isScout = player.role === 'scout';
  const lines = [...(isScout ? r.scout : [r.member])];
  // 滚石组的合力加成给一句体感反馈（不暴露任何数值）
  if (boulderBoost) lines.push('你早把支台垫稳、绳子理顺了，石头出坡又顺又急，轰声比平日更沉。');
  return {
    ok: true,
    action: 'scout',
    title: '【投放滚石】',
    lines,
    worldNotice: { type: 'boulder', text: noticeText, ts: Date.now() },
    released: r.released,
    stampede: stampedeResult,
    pitEvents: pitEvents.length ? pitEvents : undefined,
    ...observe(playerId)
  };
}

// ============ 搬运石球（S5 · 离合项：石球堆缓存 + 装卸）============
// 石球（`stone_ball`）早已能打制，缺的是"石球在哪、搬到哪"。这里补上世界实体"石球堆"。
// ⚠️ 离合项（`permit.CLUTCH`）：托管「搬运石球」在线专属，人一走开就停。
function dumpBallsCmd(playerId) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再卸石球。' };
  }
  const r = haul.dump(player);
  if (!r.ok) return { ok: false, error: r.error };
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【石球堆】', lines: r.lines, ...observe(playerId) };
}

function takeBallsCmd(playerId, raw) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再取石球。' };
  }
  const m = /(\d+)/.exec(raw || '');
  const r = haul.take(player, m ? parseInt(m[1], 10) : 0);
  if (!r.ok) return { ok: false, error: r.error };
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【取石球】', lines: r.lines, ...observe(playerId) };
}

function viewBallsCmd(playerId) {
  const player = state.players.get(playerId);
  const r = haul.view(player);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, action: 'scout', title: '【石球堆】', lines: r.lines, ...observe(playerId) };
}
  return {
    queryCraftProgress, querySceneEnv, queryHideStatus, listCraftCommands, applyTrackingEvent,
    releaseBoulderCmd, dumpBallsCmd, takeBallsCmd, viewBallsCmd
  };
};
