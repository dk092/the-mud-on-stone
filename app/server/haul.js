// haul.js —— 搬运石球（学习系统 **S5** · 离合项 · 设计稿 §3.8 / §4.8）
// ============================================================================
// 【一句话】**石球打出来，得有人把它搬到该在的地方去。**
//   石球（`stone_ball`，见 `world.CRAFTS`）用于投掷驱赶、滚石陷阱配重；它本身早已能打制，
//   缺的从来是"**石球在哪、搬到哪**"——本模块补的正是这一环：**石球堆（缓存）+ 卸 / 取 / 搬运**。
//
// 【离合 · 用户 2026-09-23 定】`haul:stone_ball` 是**狩猎侧三项之一** ⇒ **在线专属**：
//   托管只在玩家在线、人在堆边时推进；人一走开 / 下线就停（见 `permit.CLUTCH`）。
//   ——"狩猎是需要玩家亲自去执行的"，而搬石球是狩猎的就位工，所以踩离合。
//
// 【v1 范围（诚实边界，别当已完成）】只做"**就近卸料**"：把背上的石球卸进你脚边的石球堆。
//   "两地往复搬运（含自动赶路）"留 v2 —— 那要接 `travel` 托管，不急，先把机制立起来。
//
// 【写法】石球按**个**计（"三个石球"），**不进** quant 的"份"口径（那是肉/料的口径）。
//   面向玩家的数目一律走 `quant.cnNum`（铁律 1：不弹阿拉伯数字）。
//
// 【持久化】世界实体（石球堆）落 `.data/world/ball_caches.json`（可再生，同 traps / carcass）。
//   玩家的 `ballHaulTask` **不落盘**：它在线专属，`leaveWorld` 必清（见 `permit.suspendUnpermitted`）。
//
// 【依赖】不 require world（避免环）——**收角色对象、不收 id**；落盘由调用方 `world.savePlayer`。
//   只 require config / quant / permit / _dataRoot。
'use strict';

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const CONFIG = require('./config');
const quant = require('./quant');
const permit = require('./permit');
const chronicle = require('./chronicle');  // T2：托管卸料入史（按石球堆 id 节流；无环）
const itemTokens = require('./itemTokens'); // M02：物品 uid 幂等赋值（叶子模块，无环）
const { dataRoot } = require('./_dataRoot');

// T2：石球归堆完工入史——托管卸料真把球卸进某一堆时调一次。
//   按石球堆 id 节流（一个游戏日窗口）：同一堆一天里反复添球不刷屏。文案铁律一：零裸数。
function noteHaulDone(cacheId) {
  try {
    chronicle.recordTrusteeEvent({
      type: 'trustee_haul',
      text: '滚石沿坡道归位——崖边的防线又厚了一分。',
      targetId: cacheId,
      meta: { cacheId },
    });
  } catch (err) { console.warn(`[haul] 卸料入史失败：${err.message}`); }
}

const WORLD_DIR = path.join(dataRoot(), 'world');
const FILE = path.join(WORLD_DIR, 'ball_caches.json');

const MERGE_PX = 12;   // 卸料时与既有堆的距离阈值：够近就并进那一堆（同 transport 的落地合并口径）
const REACH_PX = 20;   // 取料必须走到堆边（≈100m，同 carcass.nearbyWithMeat 口径）
const HAUL_PX  = 20;   // 托管卸料时"人在堆边"的判定
const VIEW_PX  = 60;   // 「查看石球堆」的视线范围

const isScout = (p) => !!(p && p.role === 'scout');
const state = { caches: [] };

function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(FILE, { savedAt: Date.now(), caches: state.caches }, '[haul] 石球堆');
  } catch (e) { console.error('[haul] 保存失败：', e.message); }
}

function restore() {
  if (!fs.existsSync(FILE)) return;
  try {
    const d = persist.readJson(FILE, '[haul] 石球堆') || {};
    state.caches = Array.isArray(d.caches) ? d.caches : [];
    const n = state.caches.reduce((s, c) => s + countOf(c), 0);
    if (n) console.log(`[haul] 石球堆已恢复（${state.caches.length} 堆 / 共 ${n} 个石球）`);
  } catch (e) { console.error('[haul] 恢复失败：', e.message); }
}

// —— 查询 ——
function all() { return state.caches; }
function countOf(c) { return c && c.items ? c.items.length : 0; }
function nearest(x, y, rangePx) {
  let best = null, bd = Infinity;
  for (const c of state.caches) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (d <= rangePx && d < bd) { bd = d; best = c; }
  }
  return best;
}

/** 从背包里摘出全部石球（就地改动 player.inventory，落盘由调用方负责） */
function extractBalls(player) {
  const inv = player.inventory || (player.inventory = []);
  const taken = [];
  for (let i = inv.length - 1; i >= 0; i--) {
    if (inv[i] && inv[i].type === 'stone_ball') { taken.push(inv[i]); inv.splice(i, 1); }
  }
  return taken.reverse();   // 保序
}

/** 就地码一堆 / 并进既有的那一堆，把 taken 放进去。返回该堆 */
function deposit(player, taken) {
  let c = nearest(player.x, player.y, MERGE_PX);
  if (!c) {
    c = { id: `ballcache_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          x: Math.round(player.x), y: Math.round(player.y), items: [] };
    state.caches.push(c);
  }
  for (const b of taken) c.items.push(b);
  return c;
}

// ============================================================================
// 一、动作（收玩家对象；返回 { ok, ... } ；落盘由调用方 world.savePlayer）
// ============================================================================
/** 堆石球 / 卸石球：把背上的石球卸在脚下 */
function dump(player) {
  if (!player) return { ok: false, error: '你不在世界里。' };
  const balls = extractBalls(player);
  if (!balls.length) return { ok: false, error: '你背上没有石球——先「制作石球」打几个出来。' };
  const c = deposit(player, balls);
  save();
  const n = balls.length;
  return {
    ok: true, moved: n, left: countOf(c),
    lines: isScout(player)
      ? [`> 把 ${quant.cnNum(n)} 个石球卸下码好——这堆里现在有 ${quant.cnNum(countOf(c))} 个。`,
         '> 石球重在圆整、取用顺手；投掷驱赶与滚石配重都靠它。']
      : [`你把 ${quant.cnNum(n)} 个石球卸在地上码成一堆，一共 ${quant.cnNum(countOf(c))} 个。`]
  };
}

/** 取石球 [个数]：从近旁石球堆取进球囊 */
function take(player, want) {
  if (!player) return { ok: false, error: '你不在世界里。' };
  const c = nearest(player.x, player.y, REACH_PX);
  if (!c) return { ok: false, error: '脚边没有石球堆——先走到堆边。' };
  const have = countOf(c);
  if (have <= 0) return { ok: false, error: '这堆石球已经空了。' };
  const n = Math.max(1, Math.min(have, want > 0 ? Math.floor(want) : have));
  const got = c.items.splice(c.items.length - n, n);
  player.inventory = player.inventory || [];
  for (const b of got) {
    itemTokens.ensureItemUid(b);   // M02：石球从堆里取回入袋（转移既有条目，幂等保留原 uid）
    player.inventory.push(b);
  }
  const left = countOf(c);
  if (left <= 0) { state.caches.splice(state.caches.indexOf(c), 1); save(); }   // 空堆不占地方
  else save();
  return {
    ok: true, got: n, left,
    lines: isScout(player)
      ? [`> 从堆里取走 ${quant.cnNum(n)} 个；这堆还剩 ${quant.cnNum(left)} 个。`]
      : [`你从石球堆里取了 ${quant.cnNum(n)} 个揣上。`]
  };
}

/** 查看石球堆：近旁有几堆、各多少个（双档） */
function view(player) {
  if (!player) return { ok: false, error: '你不在世界里。' };
  const near = state.caches
    .map(c => ({ c, d: Math.hypot(c.x - player.x, c.y - player.y) }))
    .filter(o => o.d <= VIEW_PX)
    .sort((a, b) => a.d - b.d).slice(0, 3);
  if (!near.length) {
    return { ok: true, lines: isScout(player)
      ? ['> 视线内没有石球堆。要就地码一堆，先「堆石球」。']
      : ['四下望了望，没有码好的石球堆——你手上若有石球，可以就地「堆石球」。'] };
  }
  const lines = isScout(player)
    ? ['【石球堆观测】', `视线内 ${quant.cnNum(near.length)} 处：`,
       ...near.map((o, i) => `> ${quant.cnNum(i + 1)}）约 ${Math.round(o.d * 5)}m：${quant.cnNum(countOf(o.c))} 个，` +
         (countOf(o.c) >= 6 ? '码放成堆，取用顺手。' : '零散散在，可取。'))]
    : near.map(o => `附近码着一堆石球，大约 ${quant.cnNum(countOf(o.c))} 个。`);
  return { ok: true, lines };
}

// ============================================================================
// 二、托管（离合项）：在线 + 人在堆边 ⇒ 把背上的石球卸进堆
// ============================================================================
/** 起托管：落 `player.ballHaulTask`（唯一写入点） */
function hostHaul(player) {
  if (!player) return { ok: false, error: '你不在世界里。' };
  if (!nearest(player.x, player.y, HAUL_PX)) {
    return { ok: false, error: '你脚边没有石球堆——先站到堆边，或就地「堆石球」码一堆。' };
  }
  player.ballHaulTask = { startedAt: Date.now() };
  return {
    ok: true,
    lines: isScout(player)
      ? ['> 你守在这堆石球边上：背上一有石球，就顺手卸进去码好。', '（走开或下线，这活就停。）']
      : ['你蹲在石球堆边——背上只要还有石球，就一个个卸下来码好。人一走开，这活就停。']
  };
}
/** 停托管：清标记（返回是否有东西可停） */
function stopHaul(player) {
  if (!player || !player.ballHaulTask) return false;
  player.ballHaulTask = null;
  return true;
}

/**
 * 主循环 tick（5s）：在线 + 有 `ballHaulTask` ⇒ 就近卸料。
 * 返回 [{ player, title, lines }] —— index 只发给本人 socket。
 */
function haulTick(players) {
  const out = [];
  for (const p of (players || [])) {
    if (!p || !p.ballHaulTask) continue;
    // 离合门：离线一律不推进（狩猎侧三件在线专属，见 permit.CLUTCH）
    if (!permit.hasPermit(p, permit.HAUL_STONE_BALL)) { p.ballHaulTask = null; continue; }
    const c = nearest(p.x, p.y, HAUL_PX);
    if (!c) {
      p.ballHaulTask = null;
      out.push({ player: p, title: '【搬运石球 · 停了】',
        lines: ['你走开了，脚边没有石球堆——搬石球的活计自己停了下来。'] });
      continue;
    }
    const has = (p.inventory || []).some(i => i && i.type === 'stone_ball');
    if (!has) continue;                       // 背上没石球 ⇒ 等（人去打料，回来接着卸）
    const got = extractBalls(p);
    for (const b of got) c.items.push(b);
    save();
    noteHaulDone(c.id);   // T2：托管卸料归堆入史（按堆 id 节流）
    out.push({ player: p, title: '【搬运石球】',
      lines: [`你把背上的 ${quant.cnNum(got.length)} 个石球卸进堆里——堆里现在有 ${quant.cnNum(countOf(c))} 个。`] });
  }
  return out;
}

module.exports = {
  state, save, restore,
  all, countOf, nearest, extractBalls, deposit,
  dump, take, view,
  hostHaul, stopHaul, haulTick,
  MERGE_PX, REACH_PX, HAUL_PX, VIEW_PX
};
