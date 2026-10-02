// smoke.js - 火塘 · 熏沟 · 熏房（大型狩猎的"后半场"）
// ============================================================================
// 【为什么需要它】
//   v0.5.2 的玩法审计（docs/02-玩法设计/大型狩猎玩法审计与待议清单.md）查出两条硬伤：
//     A1 **熏制吞吐是真实天花板**：手熏固定 6 鲜肉 → 2 肉干 / 6 小时，与投入量无关，
//        ⇒ 1 份肉干 = 3 人·小时；一冬要 60–90 人·日连轴熏，单人绝无可能。
//     冻透墙：落尸后 **12 小时**割不完 → frozenHard，剩下的肉整块作废（冻窖只装得下一头象的 56%）。
//   这两条其实是**同一件事 —— 火**：
//     有火（火塘）→ 尸体不冻透，分割窗口从"12 小时"变成"柴烧多久就多久"；
//     有熏（熏沟/熏房）→ 量产肉干，效率 ×30。
//   而且**两件都要求"人多"** ⇒ "大量和玩家合作"不是设计口号，是机制上的必需。
//
// 【三种设施（都是世界实体，不是背包物品）】
//   fire   火塘：任意地点「生火」即得。半径内**尸体不冻透**。1 根枯木 = 1 小时火。
//   trench 熏沟：须紧邻一处**点着的**火塘（借火）。现场粗制：鲜肉 → **半干肉**（更轻、能放 5 天）。
//   house  熏房：须在庇护区内。**大量合作量产**：鲜肉 / 半干肉 → 肉干。
//                在场少于 houseMinTenders(3) 人 → **根本不推进**（"烟压不住"）。
//
// 【现实依据（用于标定，不出现在玩家文案里）】
//   - 篝火保温是旧石器/极地营地的常识：火堆旁的地面不解冻，肉就不会冻透。
//   - 沟壑式熏坑（trench smoking）与半地下熏房是各地传统的批量保存法：
//     靠烟熏脱水 + 抑菌把肉保存数周到数月。熏房需要"码肉、看火、翻面"多人轮作。
//   - 半干肉是两段式保存的中间态：先脱表层水（重量↓、保质期↑、**热量不变**），
//     再运回营地把剩下的水脱掉（那一步才掉热量，≈50%）。
//     所以熏沟是 **1:1**（只脱水），熏房是 **6:2**（重度脱水）——两段合起来与"直接熏干"总产出一致。
//
// 【铁律】
//   - 无数值化（铁律 1）：**份数 / 人·小时 / 半径 / 剩余燃料一律只在服务端结算**。
//     玩家只看处境叙事（"火快灭了""烟柱升到半人高就散了"）。仓廪/熏房的存量**只说状态**
//     （"还厚得很""快见底了""梁上挂满了一排"）——落实审计 A3「身体能给量、仓库不给量」。
//   - 1:1 真实时间（2）：不加速、不落地跳过，离线按真实时长补算。
//   - 双档（3）：scout 给火势/灰层/烟柱的原始观测，member 给直白结论。
//   - 知识私有（4）：火塘与熏制点的位置**不自动共享**，靠"说"同步。
//   - 无组队面板（5）：`houseMinTenders` 只数"物理上在场的人"，不读队伍关系。
//   - 不 require world / fauna / carcass（避免循环依赖）：只 require config/life/_dataRoot。
//     （反过来 carcass.decay 会 require 本模块来问"这里暖不暖"。）
//
// 【state.points[] 结构】
//   {
//     id, type: 'fire' | 'trench' | 'house',
//     x, y, ownerId, ownerName, builtAt,
//     wood,            // 柴火存量（根）；火塘与熏房的灶膛共用此字段
//     burnLeftSec,     // 火塘当前这根柴还能烧多久（秒）；仅 fire 用
//     woodOwed,        // 熏房：已累积但还没扣掉的"欠柴"（小数）——让小批次也能按比例耗柴
//     input:  [ { kind, label, portions, storedAt, byId, byName, at } ],  // 待熏（入熏留名，见 A2）
//     output: [ { kind, label, portions, storedAt, byId, byName, at } ],  // 成品
//     progressSec,     // 已积累的人·秒
//     lit              // 仅 fire：是否曾点着（灭了的火塘仍占位，可再添柴复燃）
//   }
// ============================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const CONFIG = require('./config');
const life = require('./life');
const quant = require('./quant');   // 存量叙事口径唯一出处（叶子模块，不成环）
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const SMOKE_FILE = path.join(WORLD_DIR, 'smoke.json');

const state = { points: [] };

const isScout = (p) => !!(p && p.role === 'scout');
const S = () => CONFIG.config.smoke;

function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(SMOKE_FILE, { savedAt: Date.now(), points: state.points }, '[smoke] 火塘/熏沟');
  } catch (e) { console.error('[smoke] 保存失败：', e.message); }
}

function restore() {
  if (!fs.existsSync(SMOKE_FILE)) {
    // 首次启动：把 tick 基准钉在"现在"。否则 state.lastTick 为空，
    // 第一次 tick 会把 now 当作 lastTick → dtSec=0 → 这一拍静默失效（火白等一拍）。
    state.lastTick = Date.now();
    save();
    return;
  }
  try {
    const data = persist.readJson(SMOKE_FILE, '[smoke] 火塘/熏沟') || {};
    const arr = Array.isArray(data.points) ? data.points : [];
    state.points = arr.map(normalize);
    // 世界不会因为服务端停了就暂停：以存档时刻为起点补算火塘烧柴。
    // （离线无人守火 → 火自己烧尽；熏制点无人到场 → 自然停摆。这正是"守火"的玩法压力。）
    state.lastTick = Number(data.savedAt) || Date.now();
    tick(Date.now(), { silent: false });
    console.log(`[smoke] 火与熏制已恢复（${state.points.length} 处）`);
  } catch (e) {
    console.error('[smoke] 恢复失败：', e.message);
    state.points = [];
  }
}

function normalize(p = {}) {
  return {
    id: p.id,
    type: p.type || 'fire',
    x: Number(p.x) || 0,
    y: Number(p.y) || 0,
    ownerId: p.ownerId || null,
    ownerName: p.ownerName || '无名者',
    builtAt: p.builtAt || Date.now(),
    wood: Math.max(0, Number(p.wood) || 0),
    burnLeftSec: Math.max(0, Number(p.burnLeftSec) || 0),
    woodOwed: Math.max(0, Number(p.woodOwed) || 0),
    input: Array.isArray(p.input) ? p.input : [],
    output: Array.isArray(p.output) ? p.output : [],
    progressSec: Math.max(0, Number(p.progressSec) || 0),
    lit: !!p.lit,
    lastTenders: 0,
    lastStall: p.lastStall || null      // 上次停摆原因（叙事用）
  };
}

// ============ 查询 ============
function get(id) { return state.points.find(p => p.id === id) || null; }
function all() { return state.points; }
function fires() { return state.points.filter(p => p.type === 'fire'); }

function dist2(a, b) { return (a.x - b.x) ** 2 + (a.y - b.y) ** 2; }

/** 范围内最近的某类设施（types 省略 = 任意） */
function nearby(x, y, rangePx = 20, types = null) {
  const r2 = rangePx * rangePx;
  const pool = state.points.filter(p =>
    ((p.x - x) ** 2 + (p.y - y) ** 2) <= r2 && (!types || types.includes(p.type)));
  return pool.sort((a, b) => dist2(a, { x, y }) - dist2(b, { x, y }))[0] || null;
}

/** 范围内所有某类设施 */
function nearbyAll(x, y, rangePx = 20, types = null) {
  const r2 = rangePx * rangePx;
  return state.points.filter(p =>
    ((p.x - x) ** 2 + (p.y - y) ** 2) <= r2 && (!types || types.includes(p.type)))
    .sort((a, b) => dist2(a, { x, y }) - dist2(b, { x, y }));
}

/** 这堆火现在烧着吗（有明火） */
function isLit(p) { return !!p && p.type === 'fire' && (p.burnLeftSec > 0 || p.wood > 0); }

/** (x,y) 处暖不暖——有明火的火塘半径内即暖。**carcass.decay 靠这个决定冻不冻透** */
function isWarmAt(x, y, rangePx = null) {
  const r = rangePx == null ? S().fireWarmRadiusPx : rangePx;
  const r2 = r * r;
  return state.points.some(p =>
    p.type === 'fire' && p.burnLeftSec > 0 && ((p.x - x) ** 2 + (p.y - y) ** 2) <= r2);
}

/** 离 (x,y) 最近的一处**点着的**火塘（熏沟借火用） */
function litFireNear(x, y, rangePx = null) {
  const r = rangePx == null ? S().trenchNeedsFirePx : rangePx;
  const r2 = r * r;
  const pool = state.points.filter(p =>
    p.type === 'fire' && p.burnLeftSec > 0 && ((p.x - x) ** 2 + (p.y - y) ** 2) <= r2);
  return pool.sort((a, b) => dist2(a, { x, y }) - dist2(b, { x, y }))[0] || null;
}

/** 全服范围内离 (x,y) 最近的一处**正在燃烧**的火塘（添柴/回去找火用，无限 range） */
function nearestBurningFire(x, y) {
  const pool = state.points.filter(p => p.type === 'fire' && (p.burnLeftSec > 0 || p.wood > 0));
  if (!pool.length) return null;
  return pool.sort((a, b) => dist2(a, { x, y }) - dist2(b, { x, y }))[0];
}

/** 全服范围内离 (x,y) 最近的一处火塘或熏沟灶膛（不管着没着，添柴都能用） */
function nearestFireOrTrough(x, y) {
  const pool = state.points.filter(p => p.type === 'fire' || p.type === 'trench' || p.type === 'house');
  if (!pool.length) return null;
  return pool.sort((a, b) => dist2(a, { x, y }) - dist2(b, { x, y }))[0];
}

/** 火塘里还能烧多久（秒，含未点的柴） */
function fireSecLeft(p) {
  if (!p || p.type !== 'fire') return 0;
  return p.burnLeftSec + p.wood * S().fireSecPerWood;
}

// ============ 生火 / 添柴 ============
/**
 * 在脚下生一堆火塘。消耗 1 根枯木（由调用方扣材料）。
 * @returns {object} 新建的火塘
 */
function ignite(player, now = Date.now()) {
  // 脚下已有火塘 → 不重复生，改为添柴（调用方会处理叙事）
  const existing = nearby(player.x, player.y, 12, ['fire']);
  if (existing) return existing;
  const p = normalize({
    id: `fire_${player.id}_${now}`,
    type: 'fire',
    x: Math.round(player.x),
    y: Math.round(player.y),
    ownerId: player.id,
    ownerName: player.name,
    builtAt: now,
    wood: 0,
    burnLeftSec: S().fireSecPerWood,   // 点着就先烧一根；材料在调用方扣
    lit: true
  });
  state.points.push(p);
  save();
  return p;
}

/** 往火塘/熏房灶膛添柴。返回实际添入根数（受 maxFireWood 上限约束） */
function feed(p, n = 1) {
  if (!p) return 0;
  const want = Math.max(0, Math.floor(Number(n) || 0));
  if (want <= 0) return 0;
  const max = S().maxFireWood;
  const room = Math.max(0, max - p.wood);
  const add = Math.min(want, room);
  if (add <= 0) return 0;
  p.wood += add;
  if (p.type === 'fire') {
    p.lit = true;
    // 添柴即刻引着：把一根从柴堆挪进"正烧着的那根"，于是"添了柴"当天就暖，不必等下一 tick。
    if (p.burnLeftSec <= 0) { p.wood -= 1; p.burnLeftSec = S().fireSecPerWood; }
  }
  save();
  return add;
}

// ============ 注册熏制点（由 construction.js 完工时调用）============
function registerTrench(o = {}) {
  return ensureSmokePoint('trench', o);
}
function registerHouse(o = {}) {
  return ensureSmokePoint('house', o);
}
function ensureSmokePoint(type, o = {}) {
  // 文明门禁（#28）：熏沟/熏房也是"存肉"设施，须文明阶段到才建得起来
  if (!CONFIG.eraUnlocked(2)) return null;
  const id = o.id || `${type}_${Date.now()}`;
  let p = get(id);
  if (!p) {
    p = normalize({
      id, type,
      x: Math.round(o.x || 0), y: Math.round(o.y || 0),
      ownerId: o.ownerId || null, ownerName: o.ownerName || '无名者',
      builtAt: Date.now()
    });
    state.points.push(p);
  } else {
    p.type = type;
    p.x = Math.round(o.x != null ? o.x : p.x);
    p.y = Math.round(o.y != null ? o.y : p.y);
  }
  save();
  return p;
}

// ============ 容量 / 存量 ============
function capacityOf(p) {
  if (!p) return 0;
  return p.type === 'trench' ? S().trenchCapacity : (p.type === 'house' ? S().houseCapacity : 0);
}
function inputTotal(p) { return (p && p.input || []).reduce((s, i) => s + (i.portions || 0), 0); }
function outputTotal(p) { return (p && p.output || []).reduce((s, i) => s + (i.portions || 0), 0); }
function freeCapacity(p) { return Math.max(0, capacityOf(p) - inputTotal(p)); }

/** 按 kind 汇总（供 _verify 与叙事用） */
function inputSummary(p) {
  const out = {};
  for (const i of (p && p.input || [])) out[i.kind] = (out[i.kind] || 0) + (i.portions || 0);
  return out;
}
function outputSummary(p) {
  const out = {};
  for (const i of (p && p.output || [])) out[i.kind] = (out[i.kind] || 0) + (i.portions || 0);
  return out;
}

// ============ 入熏 / 取熏 ============
/** 可入熏的食物类别：鲜肉（各类兽肉）与半干肉 */
const SMOKEABLE = new Set(['meat', 'rabbit', 'badger', 'fish', 'half_dried', 'dried_meat']);
function canSmoke(kind) { return SMOKEABLE.has(kind); }

/**
 * 把一批食物码进熏制点（先进先出不动，只追加）。
 * @returns {{ok:boolean, took:number, full:boolean, error?:string}}
 */
function deposit(p, kind, label, portions, storedAt, player, now = Date.now()) {
  if (!p) return { ok: false, took: 0, full: true, error: '这里没有熏制的地方。' };
  // 文明门禁（#28）：熏制也是"存肉"的一种，须文明阶段到才出现（认知边界：这个年月还没想到）
  if (!CONFIG.eraUnlocked(2)) return { ok: false, took: 0, full: false, error: '这个年代还没有人想到把肉存起来——长者自己也还没想到。' };
  if (!canSmoke(kind)) return { ok: false, took: 0, full: false, error: '这东西熏不了。' };
  const room = freeCapacity(p);
  if (room <= 0) return { ok: false, took: 0, full: true, error: '塞满了，先出一批再说。' };
  const n = Math.max(0, Math.min(Number(portions) || 0, room));
  if (n <= 0) return { ok: false, took: 0, full: false, error: '没什么可码进去的。' };
  const fresh = p.input.find(i => i.kind === kind && Math.abs((i.storedAt || 0) - (storedAt || 0)) < 1000);
  if (fresh) fresh.portions += n;
  else p.input.push({
    kind, label: label || kind, portions: n,
    storedAt: typeof storedAt === 'number' ? storedAt : now,
    byId: player ? player.id : null, byName: player ? player.name : '无名者',
    at: now
  });
  save();
  return { ok: true, took: n, full: freeCapacity(p) <= 0 };
}

/**
 * 取走成品——**先进先出**（先取早先熏好的）。
 * @returns {{kind,label,portions,storedAt}|null}
 */
function take(p, portions = Infinity, now = Date.now()) {
  if (!p || !p.output.length) return null;
  if (p.output.some(i => life.isFoodSpoiled(i.kind, i.storedAt, now, { tempC: life.ambientTempC(now, p.y) }))) {
    // 先清掉已馊的成品（不能让它们占着位置挡住后面的）
    p.output = p.output.filter(i => !life.isFoodSpoiled(i.kind, i.storedAt, now, { tempC: life.ambientTempC(now, p.y) }));
    save();
    if (!p.output.length) return null;
  }
  const sorted = [...p.output].sort((a, b) => (a.storedAt || 0) - (b.storedAt || 0));
  const src = sorted[0];
  const n = Math.max(1, Math.min(src.portions, Number(portions) || src.portions));
  src.portions -= n;
  if (src.portions <= 0) p.output = p.output.filter(i => i !== src);
  save();
  return { kind: src.kind, label: src.label, portions: n, storedAt: src.storedAt };
}

// ============ 推进（主循环每 tick 调用）============
/**
 * 推进一步：火塘烧柴；熏制点按【物理在场人数】推进。
 * @param {number} now
 * @param {object} [opts]
 *   - countNear(x, y, radiusPx) → Array<{id,name}>  **物理在场**的人（由 world 提供，本模块不读玩家表）
 *   - offlineCatchup  离线补算模式：视为无人在场（火照烧、熏停摆）
 * @returns {Array<object>} 事件（火灭 / 出批 / 停摆），供 index.js 广播
 */
function tick(now = Date.now(), opts = {}) {
  const events = [];
  const dtLast = state.lastTick || now;
  const dtSec = Math.max(0, Math.min((now - dtLast) / 1000, 24 * 3600));   // 单次最多补一天，防火塘一睡不醒
  state.lastTick = now;
  if (dtSec <= 0 && !opts.force) return events;

  const countNear = typeof opts.countNear === 'function' ? opts.countNear : (() => []);
  const tendR = S().tendRadiusPx || S().fireWarmRadiusPx;

  for (const p of state.points) {
    // —— 火塘：烧柴 ——
    // 口径：燃料总量 = 当前这根剩下的（burnLeftSec）+ 柴堆（wood × 每根时长）。
    // 燃烧只从总量里扣，扣完再"重新装填"回 (burnLeftSec, wood) 两个字段。
    // 这样**离线补齐、久置复燃、连续烧尽三种情形用的是同一套算术**，不会各差一根柴。
    if (p.type === 'fire') {
      const wasLit = p.burnLeftSec > 0;
      const perLog = S().fireSecPerWood;
      const after = Math.max(0, p.burnLeftSec + p.wood * perLog - dtSec);
      p.wood = Math.floor(after / perLog);
      p.burnLeftSec = after - p.wood * perLog;
      // 不变式：只要还有柴，当前这根就一定烧着（否则会出现 left=0 与 wood>0 并存的歧义态，
      // 而 isWarmAt 只看 burnLeftSec —— 火就会"有柴却不暖"）
      if (p.burnLeftSec <= 0 && p.wood > 0) { p.wood -= 1; p.burnLeftSec = perLog; }
      if (p.burnLeftSec <= 0) p.lit = false;
      if (wasLit && p.burnLeftSec <= 0 && !opts.silent) {
        events.push({ type: 'fire_out', id: p.id, x: p.x, y: p.y, desc: '火塘' });
      }
      continue;
    }

    // —— 熏制点：只有"物理在场"的人才推进 ——
    if (p.type === 'trench' || p.type === 'house') {
      const total = inputTotal(p);
      const tenders = countNear(p.x, p.y, tendR);
      p.lastTenders = tenders.length;

      if (total <= 0) { p.lastStall = null; continue; }

      const need = CONFIG.smokeLaborSec(total, p.type);

      // 门槛：熏房少于 houseMinTenders 人 → 根本不转（"烟压不住"）
      if (p.type === 'house' && tenders.length < S().houseMinTenders) {
        p.lastStall = 'tenders';
        continue;
      }
      // 熏沟须紧邻一处点着的火塘（借火）
      if (p.type === 'trench' && !litFireNear(p.x, p.y)) {
        p.lastStall = 'fire';
        continue;
      }
      // 熏房须灶膛有柴：按"人·秒"比例耗柴，欠满 1 根才扣（于是小批次也按比例耗柴）
      if (p.type === 'house') {
        const perPersonSec = CONFIG.smokeWoodNeeded(total, 'house') / Math.max(1, need);
        p.woodOwed += dtSec * tenders.length * perPersonSec;
        let starved = false;
        while (p.woodOwed >= 1) {
          if (p.wood >= 1) { p.wood -= 1; p.woodOwed -= 1; }
          else { starved = true; p.woodOwed = Math.min(p.woodOwed, 1); break; }
        }
        if (starved) { p.lastStall = 'wood'; continue; }
      }
      p.lastStall = null;

      // 推进
      p.progressSec += dtSec * tenders.length;

      // 够了就出一批（把当前所有投入一次转完）
      if (p.progressSec >= need) {
        const batch = convert(p, now);
        if (batch) {
          p.progressSec = 0;
          if (!opts.silent) events.push({
            type: p.type === 'trench' ? 'smoke_trench_batch' : 'smoke_house_batch',
            id: p.id, x: p.x, y: p.y, out: batch
          });
        }
      }
    }
  }
  save();
  return events;
}

/** 把当前投入整批转成产出 */
function convert(p, now = Date.now()) {
  const freshKinds = new Set(['meat', 'rabbit', 'badger', 'fish']);
  let fresh = 0, half = 0, driedIn = 0;
  for (const i of p.input) {
    if (freshKinds.has(i.kind)) fresh += i.portions || 0;
    else if (i.kind === 'half_dried') half += i.portions || 0;
    else if (i.kind === 'dried_meat') driedIn += i.portions || 0;   // 已成品：原样退回
  }
  if (fresh <= 0 && half <= 0 && driedIn <= 0) return 0;

  let out = 0, kind = 'half_dried', label = '半干肉';
  if (p.type === 'trench') {
    out = CONFIG.smokeYield(fresh + half + driedIn, 'trench');
  } else {
    out = CONFIG.smokeYield(fresh, 'house', half) + driedIn;
    kind = 'dried_meat'; label = '肉干';
  }
  p.input = [];
  if (out > 0) {
    const item = { kind, label, portions: out, storedAt: now, byId: null, byName: p.ownerName, at: now };
    const same = p.output.find(i => i.kind === kind && Math.abs((i.storedAt || 0) - now) < 1000);
    if (same) same.portions += out;
    else p.output.push(item);
  }
  save();
  return out;
}

/** 手动催一把（测试/运维用）：无视在场人数直接结算（供 _verify 驱动确定性） */
function forceProgress(p, personSec) {
  const total = inputTotal(p);
  if (total <= 0) return 0;
  p.progressSec += Math.max(0, Number(personSec) || 0);
  const need = CONFIG.smokeLaborSec(total, p.type);
  if (p.progressSec >= need) { p.progressSec = 0; return convert(p); }
  save();
  return 0;
}

// ============ 叙事（双档；不出现数字）============
const KIND_LABEL = { meat: '兽肉', rabbit: '雪兔肉', badger: '獾肉', fish: '鱼', half_dried: '半干肉', dried_meat: '肉干' };

/** 存量→状态词（**只说状态，不说份数**：落实审计 A3；口径统一在 quant.js） */
function stockWord(p) {
  return quant.fillWord(inputTotal(p), capacityOf(p));
}

/** 火势→状态词（口径统一在 quant.js） */
function fireWord(p) {
  return quant.fireWord(p.burnLeftSec);
}

/** 单个设施的处境叙事（双档） */
function describe(p, player, now = Date.now()) {
  const scout = isScout(player);
  if (!p) return [];
  if (p.type === 'fire') {
    const lit = p.burnLeftSec > 0;
    const woodLeft = p.wood;
    if (scout) {
      const lines = ['【火塘观测】'];
      if (lit) {
        lines.push(`火舌舔着坑沿，热浪逼人；尸首表层渗着水光——一点没冻。`);
        lines.push(`炭层${p.burnLeftSec < 1800 ? '积了厚厚一层白灰，火头开始收' : '还很薄，火正够劲'}。`);
      } else {
        lines.push('炭层已白，灰里只剩几点暗红，热气已经很薄了。');
      }
      lines.push(woodLeft >= 6 ? '柴堆还堆得整齐，够守一阵子。'
        : woodLeft > 0 ? '柴堆见了底，剩那几根得省着烧。'
          : '一根柴都没了——再添不上，这堆火就完了。');
      return lines;
    }
    const lines = [];
    if (lit) {
      lines.push(woodLeft < 2 ? '火快灭了，得赶紧添柴。' : '火旺着，肉没冻住，慢慢割不碍事。');
    } else {
      lines.push('火已经灭了，只剩一堆冷灰。');
    }
    return lines;
  }

  // 熏沟 / 熏房
  const isHouse = p.type === 'house';
  const name = isHouse ? '熏房' : '熏沟';
  const inSum = inputSummary(p);
  const outSum = outputSummary(p);
  const inDesc = Object.keys(inSum).map(k => `${KIND_LABEL[k] || k}`).join('、');
  const outDesc = Object.keys(outSum).map(k => `${KIND_LABEL[k] || k}`).join('、');
  const oldest = (p.input || []).slice().sort((a, b) => (a.at || 0) - (b.at || 0))[0];

  if (scout) {
    const lines = [`【${name}观测】`];
    lines.push(inputTotal(p) > 0
      ? `膛里码着${inDesc || '肉'}，${stockWord(p)}。`
      : `膛里空着，只有上一层熏黑的石头。`);
    if (oldest && oldest.byName) {
      lines.push(`最早那一批是${oldest.byName}${quant.ageWord(oldest.at, now)}码进去的。`);
    }
    if (outputTotal(p) > 0) lines.push(`梁上挂着${outDesc || '成品'}，${outputTotal(p) > 0 ? '成色收得不错' : ''}。`);
    if (isHouse) {
      const n = p.lastTenders || 0;
      if (p.lastStall === 'tenders') lines.push(`烟柱升到半人高就散了，没在梁下压成层；三个人以下，码不动这一批。`);
      else if (p.lastStall === 'wood') lines.push('灶膛里的柴续不上了，火头一软，烟也乱了。');
      else if (inputTotal(p) > 0) lines.push(n >= S().houseMinTenders ? '烟在梁下压成一层，慢慢往肉里走。' : '烟还没压住，得再多几个人手。');
    } else {
      if (p.lastStall === 'fire') lines.push('旁边那堆火没续上，沟里凉了半截，烟也淡了。');
      else if (inputTotal(p) > 0) lines.push('沟底的火炭烧得匀，烟顺着沟壁往上爬。');
    }
    return lines;
  }

  const lines = [];
  if (inputTotal(p) > 0) lines.push(`${name}里码着些肉，${stockWord(p)}。`);
  else lines.push(`${name}还空着。`);
  if (isHouse && p.lastStall === 'tenders' && inputTotal(p) > 0) {
    lines.push('烟压不住，火只留了余温——就你们俩，熏不出来。');
  } else if (outputTotal(p) > 0) {
    lines.push(`出了一批肉干，够吃一阵子。`);
  }
  return lines;
}

/** 一次出批的叙事（双档） */
function batchFeedback(p, player) {
  const scout = isScout(player);
  if (p.type === 'trench') {
    return scout
      ? ['肉条收得半干，表面结了层油亮的膜，捏着还有韧性——能多搁几日了。',
         '这一批轻了不少，扛回营地比鲜肉省劲。']
      : ['肉熏了个半干，比先前轻，也没那么快坏了。'];
  }
  return scout
    ? ['条子收得干硬，捏着起沙，掰开断面泛白——成了。']
    : ['出了一批肉干，够吃一阵子。'];
}

// ============ 火灭 / 出批的通知文案（index.js 广播用）============
function noticeFor(ev) {
  if (ev.type === 'fire_out') return { type: 'fire_out', ts: Date.now(), text: '【火】野地里那堆火没人管，烧尽了柴，灭了。' };
  if (ev.type === 'smoke_trench_batch') return { type: 'smoke_batch', ts: Date.now(), text: '【熏沟】沟里那一批熏得了，肉条收成了半干。' };
  if (ev.type === 'smoke_house_batch') return { type: 'smoke_batch', ts: Date.now(), text: '【熏房】梁下出了新的一批肉干。' };
  return null;
}

module.exports = {
  state, save, restore,
  all, get, fires, nearby, nearbyAll,
  isLit, isWarmAt, litFireNear, nearestBurningFire, nearestFireOrTrough, fireSecLeft,
  ignite, feed,
  registerTrench, registerHouse, ensureSmokePoint,
  capacityOf, inputTotal, outputTotal, freeCapacity, inputSummary, outputSummary,
  canSmoke, deposit, take,
  tick, convert, forceProgress,
  describe, batchFeedback, stockWord, fireWord,
  noticeFor
};
