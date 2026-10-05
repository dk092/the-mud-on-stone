'use strict';
// worldScout.js —— 高阶勘探指令的实现
//   从观测里提取「哪片缓坡黏地能挖阱、旁边有什么料」（双档 member / scout）
//   （自 world.js 第 3317–3589 行整段搬出；world.js 切分 · **第 2 刀**，2026-09-24）
//
// 【为什么切得动】这 6 个函数在 world.js 内**只出现 2 处**（定义 + 导出），零内部调用者；
//   命令路由在 commands/scout.js（通过 w.scoutXxx(pid) 调回）⇒ 搬走不牵动别的逻辑。
//   ⚠️ 同区的 scoutLook / scoutWater / taskView 被 chat / cancelTask / tickTasks 夹住（有内部调用者），
//      本刀**刻意不碰**它们——留在 world.js，等周围理清了再单独切。
//
// 【依赖注入】本模块**不 require world**（会成环）。world.js 侧的 8 件注入进来：
//   state / observe / savePlayer / isVeteranScout / surveyTrapLines / detRand / regionName / postureLines。
//   ⚠️ postureLines 定义在注入点**之后**（第 3593 行），但它是函数声明（已提升）⇒ 可以注入。
//   explore / life / fauna / traps 是叶子模块，直接 require 无环。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const explore = require('./explore');
const life = require('./life');
const fauna = require('./fauna');
const traps = require('./traps');
const siteRules = require('./siteRules'); // 选址映射层：真实坡度，与 construction 同源（惰性 require world 无环）

/**
 * @param {object} deps  { state, observe, savePlayer, isVeteranScout,
 *                         surveyTrapLines, detRand, regionName, postureLines }
 */
module.exports = function createWorldScout(deps) {
  const { state, observe, savePlayer, isVeteranScout,
          surveyTrapLines, detRand, regionName, postureLines } = deps;

// ============ 高阶勘探：从观测里提取"哪片缓坡黏地能挖阱、旁边有什么料"（双档） ============
function scoutEcology(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你累得直不起腰，蹲下来捏土都眼花，先歇着。' };
  life.addFatigue(player.life, 3);
  const pxPerM = explore.PX_PER_METER;
  const RANGE_M = 500;
  const near = (x, y) => explore.distancePx(player.x, player.y, x, y);
  const dirOf = (x, y) => explore.angleToDirection(Math.atan2(y - player.y, x - player.x) * 180 / Math.PI);

  // 附近缓坡黏地（按距离排序，取最近 3 处）
  const clays = state.resources
    .filter(r => r.subtype === 'clay_slope')
    .map(r => ({ r, d: near(r.x, r.y) }))
    .filter(o => o.d * pxPerM <= RANGE_M)
    .sort((a, b) => a.d - b.d).slice(0, 3);
  const nearestOf = (subs, rangeM, pxM) => {
    let best = null, bd = Infinity;
    for (const r of state.resources) {
      if (!subs.includes(r.subtype)) continue;
      const d = near(r.x, r.y);
      if (d * pxM > rangeM) continue;
      if (d < bd) { bd = d; best = r; }
    }
    return best ? { r: best, d: bd } : null;
  };
  const nearFlint = nearestOf(['flint'], RANGE_M, pxPerM);
  const nearWood = nearestOf(['wood'], RANGE_M, pxPerM);
  const nearWater = nearestOf(['spring'], RANGE_M, pxPerM);
  let herd = null;
  for (const h of fauna.state.herds) {
    const d = near(h.x, h.y);
    if (!herd || d < herd.d) herd = { h, d };
  }
  const fmt = (r, d) => ({ m: Math.round(d * pxPerM), dir: dirOf(r.x, r.y), x: Math.round(r.x), y: Math.round(r.y) });

  // 普通族人：直白结论
  if (!isVeteranScout(player)) {
    const lines = [];
    if (clays.length) {
      const c = fmt(clays[0].r, clays[0].d);
      lines.push(`你四下刨了刨，辨出一处适合挖坑的缓坡黏地——在${c.dir}，约 ${c.m} 步外，土软、离水近。`);
    } else {
      lines.push('你四下刨了刨：近处的地不是太硬就是离水远，没见着顺手的黏土缓坡。');
    }
    const tips = [];
    for (const [label, o] of [['燧石', nearFlint], ['水', nearWater], ['枯木', nearWood]]) {
      if (o) { const q = fmt(o.r, o.d); tips.push(`${label}在${q.dir}约${q.m}步`); }
    }
    if (tips.length) lines.push('就近：' + tips.join('，') + '。');
    if (herd) { const q = fmt(herd.h, herd.d); lines.push(`${herd.h.name}在${q.dir}约${q.m}步外活动，挖阱的事可以再掂量。`); }
    return { ok: true, action: 'scout', title: '【勘探】', lines, ...observe(playerId) };
  }

  // 追踪者：原始测绘——坐标/距离/方向，自己判断
  const lines = ['【地势料点测绘】', `观测点 X${Math.round(player.x)} Y${Math.round(player.y)}｜半径 ${RANGE_M}m`];
  lines.push(clays.length
    ? `— 缓坡黏地（可挖陷坑）${clays.length} 处 —`
    : '半径内未见缓坡黏土地。');
  for (const c of clays) {
    const q = fmt(c.r, c.d);
    lines.push(`  · X${q.x} Y${q.y}｜${q.dir}｜约 ${q.m}m｜土色发暗、胶脚，离河一步之遥`);
  }
  lines.push('— 就近料点 —');
  for (const [label, o] of [['燧石', nearFlint], ['枯木', nearWood], ['水源', nearWater]]) {
    if (!o) { lines.push(`  · ${label}：${RANGE_M}m 内未见`); continue; }
    const q = fmt(o.r, o.d);
    lines.push(`  · ${label}：X${q.x} Y${q.y}｜${q.dir}｜约 ${q.m}m`);
  }
  if (herd) { const q = fmt(herd.h, herd.d); lines.push(`  · 兽群「${herd.h.name}」：X${q.x} Y${q.y}｜${q.dir}｜约 ${q.m}m`); }
  lines.push('— 风从哪边来、土往哪边软，都在上头了——挖不挖、往哪儿取料，你自己掂量 —');
  return { ok: true, action: 'scout', title: '【地势料点测绘】', lines, ...observe(playerId) };
}

function scoutSurvey(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) {
    return { ok: false, error: '你已经疲惫不堪，无法继续踏勘，需要先休息。' };
  }
  life.addFatigue(player.life, 2);

  // 真实地形数据：区域 + 海拔(y) + 土层(按区域) + 附近水源距离
  const h = new Date().getHours();
  const region = regionName(player.y);
  const pxPerM = explore.PX_PER_METER;
  // 土层由真实区域决定
  const soil = player.y < 165 ? '冻硬黏重，开挖偏难'
    : player.y < 330 ? '黄土夹碎石，开挖难度中等'
    : '河谷松软沃土，易开挖';
  const softScore = player.y >= 330 ? 2 : player.y >= 165 ? 1 : 0; // 0硬 1中 2软
  // 附近有没有 spring（判断是否低洼近水，真实资源）
  let nearSpringM = 9999;
  for (const res of state.resources) {
    if (res.subtype !== 'spring') continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8) * pxPerM;
    if (d < nearSpringM) nearSpringM = Math.round(d);
  }
  const nearWater = nearSpringM < 250;
  const slope = siteRules.slopeAt(player.x, player.y);
  const valley = nearWater && slope < 16; // 近水且坡缓 = 低洼谷地

  // 普通玩家：系统直接给结论
  if (!isVeteranScout(player)) {
    const ok = softScore >= 1 && valley;
    const lines = [ok
      ? `你四下查看：这里低洼背风、土层松软，像是个适合挖陷阱的地方。`
      : `你四下查看：这里${softScore >= 1 ? '地势偏陡或离水远' : '地太硬'}，挖陷阱不太合适。`];
    // 共享物理层：60m 内只报"地面异常"，用途/归属私有
    const visPx = 60 / pxPerM;
    for (const t of traps.nearby(player.x, player.y, visPx)) {
      lines.push(...surveyTrapLines(player, t));
    }
    return { ok: true, action: 'scout', title: '【踏勘】', lines, ...observe(playerId) };
  }

  // 高阶：原始地形观测，不直接说"适合挖陷阱"
  const lines = [
    `坐标：X${Math.round(player.x)} Y${Math.round(player.y)}`,
    `所在：${region}（海拔按地势约 ${Math.round(420 - player.y * 0.5)}m）`,
    `坡度：${slope}°`,
    `土层：${soil}`,
    `最近水源：${nearWater ? `约 ${nearSpringM}m` : '300m 内未见水源'}`, // digit-ok: scout 双档原始观测（铁律 3：给读数、结论自拼）
    `地势：${valley ? '低洼谷地，易汇水' : '坡上或高台，不易存水'}`,
    `背风：北侧地势较高，冬季北风可挡`,
    '— 坡怎么斜、土怎么软、水在哪儿，都在上头了——设不设阱，你自己掂量 —'
  ];
  // 共享物理层：60m 内报地面异常；有象群知识者可推断用途（仍不知 owner）
  const visPx = 60 / pxPerM;
  for (const t of traps.nearby(player.x, player.y, visPx)) {
    lines.push(...surveyTrapLines(player, t));
  }
  return { ok: true, action: 'scout', title: '【地形踏勘观测报告】', lines, ...observe(playerId) };
}

function scoutTrack(playerId) {
  const player = state.players.get(playerId);
  const h = new Date().getHours();
  // 找最近的兽群（真实位置）：100m 内蹄印/兽道可辨
  const pxPerM = explore.PX_PER_METER || 0.2;
  let nearest = null, nearestD = Infinity;
  for (const herd of fauna.state.herds) {
    const d = explore.distancePx(player.x, player.y, herd.x, herd.y);
    if (d < nearestD) { nearestD = d; nearest = herd; }
  }
  const nearestM = nearestD / pxPerM;
  const signRangeM = 100;
  if (!nearest || nearestM > signRangeM) {
    return { ok: true, action: 'scout', title: '【兽迹】', lines: ['这一带没有新鲜兽迹，冻土上只有风刮过的痕迹。'], ...observe(playerId) };
  }
  const dx = nearest.x - player.x, dy = nearest.y - player.y;
  const dirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '向东' : '向西') : (dy > 0 ? '向南' : '向北');
  const isMammoth = nearest.kind === 'mammoth';
  const hoursAgo = Math.round(2 + detRand(nearest.x * 0.13 + nearest.y * 0.31 + h) * 14);
  const lines = isVeteranScout(player) ? [
    `蹄印宽度：${isMammoth ? '约 36cm' : '约 8cm'}`, // digit-ok: scout 双档原始观测（铁律 3：蹄印实测尺寸）
    isMammoth ? '蹄印宽大深陷，步幅宽，伴数头大小不一的蹄印' : '蹄印窄小，成群浅痕',
    `痕迹时间：约 ${hoursAgo} 小时前`,
    `方向：${dirName}，直线约 ${Math.round(nearestM)}m；地面保存良好`
  ] : [isMammoth
    ? `冻土上是宽大的蹄印——猛犸象群，大约 ${hoursAgo} 小时前经过，正${dirName}，约 ${Math.round(nearestM)}m 外。`
    : `地上有鹿的蹄印，大约 ${hoursAgo} 小时前经过，正${dirName}。`];
  return { ok: true, action: 'scout', title: isVeteranScout(player) ? '【兽迹观测报告】' : '【兽迹】', lines, ...observe(playerId) };
}

function scoutTrail(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你已经疲惫不堪，看不清兽道，先歇够了再来。' };
  life.addFatigue(player.life, 2);

  // 须在最近的猛犸兽道痕迹 300m 内才看得清
  const pxPerM = explore.PX_PER_METER;
  let nearest = null, bestD = Infinity;
  for (const h of fauna.state.herds) {
    if (h.kind !== 'mammoth') continue;
    const d = explore.distancePx(player.x, player.y, h.x, h.y);
    if (d < bestD) { bestD = d; nearest = h; }
  }
  if (!nearest || bestD / pxPerM > 300) {
    return { ok: true, action: 'scout', title: '【兽道】', lines: ['这一带没有新鲜的兽道痕迹，冻土上只有风刮过的旧印。'], ...observe(playerId) };
  }

  // 记一次观测样本（同天同点不重复刷，避免刷次数）
  const bt = player.beastTrail || (player.beastTrail = { samples: [], confirmed: false, bends: [], trail: [], herdId: null });
  const dayKey = new Date().toISOString().slice(0, 10);
  const last = bt.samples[bt.samples.length - 1];
  if (!last || last.day !== dayKey || explore.distancePx(player.x, player.y, last.x, last.y) > 60) {
    bt.samples.push({ day: dayKey, x: Math.round(player.x), y: Math.round(player.y), ts: Date.now() });
    if (bt.samples.length > 40) bt.samples.shift();
  }

  // 确认门控：跨至少两个昼夜、累计足够多次 → 把真实拐点点写进私有经验地图
  const days = new Set(bt.samples.map(s => s.day));
  if (days.size >= 2 && bt.samples.length >= 6 && !bt.confirmed) {
    const c = fauna.circuitInfo(nearest.id);
    if (c) {
      bt.bends = c.bends.map(p => ({ x: p.x, y: p.y }));
      bt.trail = c.trail.map(p => ({ x: p.x, y: p.y }));
      bt.herdId = nearest.id;
      bt.confirmed = true;
      savePlayer(player);
    }
  }

  const isScout = isVeteranScout(player);
  let lines;
  if (bt.confirmed) {
    const c = fauna.circuitInfo(nearest.id) || { roost: { x: 0, y: 0 }, water: { x: 0, y: 0 }, bends: [] };
    const b0 = bt.bends[0] || c.bends[0] || { x: 0, y: 0 };
    if (isScout) {
      lines = [
        '兽道走向已确认：',
        `夜宿地（${c.roost.x}, ${c.roost.y}）→ 水源（${c.water.x}, ${c.water.y}）`,
        `转折处（${b0.x}, ${b0.y}）最急，巨兽到此须减速拐弯`,
        '—— 把猎象陷坑卡在转折处，它们转弯时最易失足 ——'
      ];
    } else {
      lines = [
        '你总算认全了这条兽道：象群每天黎明顺着它去水边，中途有一处绕不开的拐弯。',
        '把坑卡在拐弯处，它们转弯时最容易失足落坑。'
      ];
    }
  } else {
    const dx = nearest.x - player.x, dy = nearest.y - player.y;
    const dirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '向东' : '向西') : (dy > 0 ? '向南' : '向北');
    if (isScout) {
      lines = [
        `兽道观测 #${bt.samples.length}（累计 ${bt.samples.length} 次，跨 ${days.size} 天）`,
        `此段蹄印宽深一致，朝${dirName}去，方向稳定`,
        '尚须连续察看多个昼夜，才能定下转折究竟在哪儿'
      ];
    } else {
      lines = [
        `你又记下一段兽道（已看 ${bt.samples.length} 次，跨 ${days.size} 天），可还看不全它的全貌。`,
        '得多跟几个昼夜，才能定下拐弯在哪儿——陷阱不能拍脑袋选。'
      ];
    }
  }
  return { ok: true, action: 'scout', title: '【兽道】', lines, ...observe(playerId) };
}

function scoutWind(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你已经疲惫不堪，辨不清风向，需要先休息。' };
  life.addFatigue(player.life, 1);
  const dirs = ['北风', '西北风', '西风', '南风'];
  const h = new Date().getHours();
  const n = detRand(player.x * 0.53 + player.y * 0.47 + h);
  const wind = dirs[Math.floor(n * dirs.length)];
  const smellTo = wind === '北风' ? '向南' : wind === '西北风' ? '向东南' : wind === '西风' ? '向东' : '向北';
  const lines = isVeteranScout(player) ? [
    `风向：${wind}，弱风`,
    `你的气息${smellTo}飘散，最大传播约 300 米`, // digit-ok: scout 双档原始观测（铁律 3：气味传播半径）
    `若目标在${smellTo}方向，350m 内会嗅到你；逆风靠近则安全` // digit-ok: scout 双档原始观测（铁律 3）
  ] : [`现在刮${wind}。如果你朝${smellTo}方向靠近猎物，气味容易被察觉。`];
  return { ok: true, action: 'scout', title: isVeteranScout(player) ? '【风向 · 四下里的气息】' : '【风向】', lines, ...observe(playerId) };
}

function scoutStealth(playerId, arg) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你已经疲惫不堪，连弯腰放轻脚步都做不到，需要先休息。' };
  life.addFatigue(player.life, 3);
  player.stealthed = true;
  const lines = isVeteranScout(player) ? [
    '状态：已压低身形，缓慢移动',
    `地形遮蔽：${detRand(player.x) > 0.5 ? '有灌丛，遮蔽中等' : '开阔地，遮蔽弱'}`,
    '自身暴露半径约 28 米；奔跑会骤升至 110 米', // digit-ok: scout 双档原始观测（铁律 3：暴露半径）
    '体力持续消耗，不宜久行'
  ] : ['你压低身体，放轻脚步，小心地移动。'];
  // 顺带观测附近象群如何评估你（姿态层是双档的，这里只补一段）
  lines.push(...postureLines(player, isVeteranScout(player)));
  return { ok: true, action: 'scout', title: '【潜行】', lines, ...observe(playerId) };
}


  return {
    scoutEcology, scoutSurvey, scoutTrack,
    scoutTrail, scoutWind, scoutStealth
  };
};
