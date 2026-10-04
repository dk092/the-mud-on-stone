'use strict';
// scout-view.js —— AI 侦察图层 · Phase 1 服务端实现
//   契约：docs/53-ai-phase0-契约1-侦察图层schema.md（v0.1）
//   职责：把世界状态投影成 AI 可读的结构化 JSON（**只读**），并强制三层隔离。
//   ⛔ 永不外发：精确坐标、数值型 life、permits、神经元权重、行为日志原文——
//      AI 只拿档位词与区域名（观察结果层 = 侦察兵观察指令的对外投影，同源同刻）。
//
// 【依赖注入】不 require world（会成环）。state / regionName 由 world.js 注入；
//   explore / life / fauna 是叶子模块，直接 require 无环。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const explore = require('./explore');
const life = require('./life');
const fauna = require('./fauna');
const observeDedup = require('./observe-dedup'); // 只读复用玩家"心里的名字"（peekToken，不写存档）
const itemTokens = require('./itemTokens');     // 物品显示名（私人名 > 系统名），纯只读叶子，不分配 uid

const CURRENT_SCHEMA = 'scout.v0.1';

// 兽群种类名（与 world 观察叙事同词表；侦察兜底名）
const SPECIES_NAME = { mammoth: '象群', deer: '鹿群', rhino: '犀牛', horse: '野马' };
function speciesNameOf(kind) { return SPECIES_NAME[kind] || kind || '兽群'; }

// —— 生命数值 → 档位词（枚举，AI 可消费；与玩家叙事同源不同词表）——
function healthBand(v) { return v >= 70 ? 'high' : v >= 40 ? 'medium' : v >= 20 ? 'low' : 'critical'; }
function staminaBand(fatigue) { return fatigue <= 30 ? 'high' : fatigue <= 60 ? 'medium' : fatigue <= 85 ? 'low' : 'exhausted'; }
function warmthBand(t) { return t > 30 ? 'safe' : t > 15 ? 'chilly' : t > 0 ? 'cold' : 'freezing'; }
function hungerBand(v) { return v >= 70 ? 'full' : v >= 40 ? 'normal' : v >= 15 ? 'hungry' : 'starving'; }
function thirstBand(v) { return v >= 70 ? 'hydrated' : v >= 40 ? 'ok' : v >= 15 ? 'thirsty' : 'parched'; }

// —— 白昼档位（18:00-06:00 为夜，explore.isNight 同语义）——
function dayPhase(now) {
  const h = new Date(now).getHours();
  if (h >= 6 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'noon';
  if (h >= 17 && h < 19) return 'dusk';
  return 'night';
}

// —— 库存聚合：按 type 汇总（不吐条目明细/磨损/品质）——
//   【M02 物品命名】每条带 name = 该 type 代表物品的对外显示名（私人名 > 系统默认名）。
//   代表条目：该 type 下第一条"有私人名"的物品优先，否则该 type 第一条物品。
//   ⛔ 纯只读：itemDisplayName 不分配 uid、不写 observation（侦察无副作用铁律）。
function inventorySummary(player, inv) {
  const m = new Map(); // type -> { count, rep, repHasPriv }
  for (const i of (inv || [])) {
    if (!i || !i.type) continue;
    const cur = m.get(i.type) || { count: 0, rep: null, repHasPriv: false };
    cur.count += 1;
    const hasPriv = !!(i.uid && observeDedup.privateName(player, 'item:' + i.uid));
    // 一旦锁定"有私人名"的代表就不再让位；尚无代表时收下第一条。
    if (!cur.rep || (hasPriv && !cur.repHasPriv)) { cur.rep = i; cur.repHasPriv = hasPriv; }
    m.set(i.type, cur);
  }
  return [...m.entries()].map(([kind, v]) => ({
    kind,
    count: v.count,
    name: itemTokens.itemDisplayName(player, v.rep)
  }));
}

// —— 近旁实体：距离档位 / 数量档位 / 威胁档位 ——
function distanceBand(d) { return d <= 60 ? 'near' : d <= 200 ? 'medium' : 'far'; }
function countBand(c) { return c < 5 ? 'few' : c < 15 ? 'some' : 'many'; }
function threatOf(herd) {
  const mode = herd.mode || 'grazing';
  if (mode === 'rescuing') return 'rescuing';
  if (mode === 'fleeing') return 'fleeing';
  if (mode === 'migrating') return 'alert';
  return 'safe';
}

/**
 * 生成侦察图层（纯投影，无副作用）
 * @param {object} opts { player, players, regionName, now }
 * @param {object} vopts { acceptSchema }
 * @returns {object} 侦察 JSON 或 { ok:false, error:'schema_mismatch', current }
 */
function buildScout({ player, players, regionName, now = Date.now() }, vopts = {}) {
  const accept = vopts.acceptSchema;
  if (accept && accept !== CURRENT_SCHEMA) {
    return { ok: false, error: 'schema_mismatch', current: CURRENT_SCHEMA };
  }
  const lf = player.life || {};
  const zone = regionName(player.y);
  // 族群近似：同区域在线玩家数（谱系/部落系统落地前）
  let memberCount = 1;
  if (Array.isArray(players)) {
    memberCount = players.filter(p => p.id !== player.id && p.online && p.x != null && regionName(p.y) === zone).length + 1;
  }
  // 近旁：兽群（含落坑救援） + 水源
  const nearby = [];
  for (const h of (fauna.state.herds || [])) {
    if (h.status === 'gone') continue;   // 已灭绝兽群不进侦察（token 生命周期）
    const d = explore.distancePx(player.x, player.y, h.x, h.y);
    if (d > 400) continue;
    // 【命名打通】玩家观察过该兽群 → 复用他心里起的名字（如"北边的象群"）；
    //   未观察 → 物种名兜底。peekToken 只读，不替 AI 记名。
    const herdName = observeDedup.peekToken(player, 'herd:' + h.id) || speciesNameOf(h.kind);
    nearby.push({
      kind: (h.kind === 'mammoth' ? 'mammoth_herd' : h.kind + '_herd'),
      name: herdName,
      zone,
      distanceBand: distanceBand(d),
      countBand: countBand(h.count || 0),
      threat: threatOf(h)
    });
  }
  for (const s of (fauna.state.springs || [])) {
    const d = explore.distancePx(player.x, player.y, s.x, s.y);
    if (d <= 200) nearby.push({ kind: 'spring', name: '泉眼', zone, distanceBand: distanceBand(d), threat: 'safe' });
  }

  const skills = [
    ...Object.keys(player.skills || {}),
    // learnedCrafts 是 {name: bool} 映射（已学工艺表），取键即可
    ...Object.keys(player.learnedCrafts || {})
  ].filter(Boolean);

  return {
    schema: CURRENT_SCHEMA,
    ts: now,
    world: {
      stage: 'stone_age',
      tick: now,
      season: life.seasonOf(now),
      dayPhase: dayPhase(now)
      // weather：生态天气系统落地后补（契约 v0.1 最小集不包含）
    },
    self: {
      zone,
      healthBand: healthBand(lf.health ?? 100),
      staminaBand: staminaBand(lf.fatigue ?? 0),
      warmthBand: warmthBand(lf.temperature ?? 25),
      hungerBand: hungerBand(lf.hunger ?? 100),
      thirstBand: thirstBand(lf.thirst ?? 100),
      inventory: inventorySummary(player, player.inventory),
      task: player.task && player.task.status === 'moving'
        ? { status: 'moving', purpose: player.task.purpose || null }
        : null,
      skills
    },
    group: {
      memberCount,
      mood: 'stable',
      storageSummary: []
    },
    nearby,
    observations: []
  };
}

module.exports = { buildScout, CURRENT_SCHEMA, _internals: { healthBand, staminaBand, warmthBand, hungerBand, dayPhase } };
