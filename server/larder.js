// larder.js - 公共粮仓 / 冻窖（现代猎手"把一次猎获变成一冬的粮"的关键设施）
// ============================================================================
// 【为什么需要它】
//   一头猛犸 ≈ 数千份肉，单人皮囊只装得下个位数——没有"储藏"，狩猎产出就是
//   24 小时后作废的当下粮。现代人懂两条原理：① 低温抑菌（冻窖）② 岩洞恒温避光。
//   本模块把"储藏点"做成**共享物理设施**（像陷阱那样），不是队伍面板。
//
// 【两类储藏点】
//   - cave  岩洞公共仓：洞内恒温阴凉（≈6℃），容量大、全族共用，四季可用。
//   - cache 冻窖：背阴冻土/积雪地窖，**追随环境气温**——冬季天然冷冻（近乎不腐）。
//     （冻窖由 construction.js 的 CACHE_PIT 工序挖成后注册进来。）
//
// 【铁律】
//   - 无数值化：不给玩家"容量百分号/腐坏概率"；只说"塞得下/快满了""冻得梆硬"。
//   - 1:1 真实时间 + 气温：离线补算。
//   - 双档：scout 给原始观测（窖壁结霜/肉色/气味），member 给结论。
//   - 不 require world（避免循环依赖），只 require life/_dataRoot。
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const life = require('./life');
const quant = require('./quant');   // 存量叙事口径（仓廪只说状态，不报份数）
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const LARDER_FILE = path.join(WORLD_DIR, 'larder.json');

// 容量（份；服务端结算，不直接示人）
const CAPACITY = { cave: 6000, cache: 4000 };
// 岩洞恒温：取当地年均气温的量级（≈2℃）——比盛夏户外强得多，但**不是**冻窖：
// 放鲜肉只有几日；要过一冬，得靠冻窖（冬季零下）或肉干（熏制脱水）。
const CAVE_TEMP_C = 2;

const state = { stores: [] };

const isScout = (p) => !!(p && p.role === 'scout');
function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(LARDER_FILE, { savedAt: Date.now(), stores: state.stores }, '[larder] 粮仓/冻窖');
  } catch (e) { console.error('[larder] 保存失败：', e.message); }
}

function restore() {
  if (!fs.existsSync(LARDER_FILE)) { save(); return; }
  try {
    const data = persist.readJson(LARDER_FILE, '[larder] 粮仓/冻窖') || {};
    state.stores = Array.isArray(data.stores) ? data.stores : [];
    decay(Date.now(), true);
    console.log(`[larder] 粮仓已恢复（${state.stores.length} 处）`);
  } catch (e) { console.error('[larder] 恢复失败：', e.message); }
}

/** 某储藏点当前温度（℃）：冻窖随环境，岩洞恒温 */
function storeTempC(store, now = Date.now()) {
  if (store.kind === 'cache') return life.ambientTempC(now, store.y);
  return CAVE_TEMP_C;
}

/** 容量上限 */
function capacityOf(store) { return store.capacity || CAPACITY[store.kind] || 4000; }

/** 已用容量（份） */
function usedCapacity(store) {
  return (store.items || []).reduce((s, it) => s + (it.portions || 0), 0);
}

// ============ 注册储藏点 ============
function ensureStore(o = {}) {
  const id = o.id;
  let s = state.stores.find(x => x.id === id);
  if (s) return s;
  s = {
    id,
    name: o.name || (o.kind === 'cache' ? '冻窖' : '岩洞公共仓'),
    kind: o.kind || 'cave',
    x: Math.round(o.x || 0), y: Math.round(o.y || 0),
    capacity: o.capacity || CAPACITY[o.kind] || 4000,
    items: [],
    lastDecayAt: Date.now()
  };
  state.stores.push(s);
  save();
  return s;
}

/** 岩洞公共仓（世界启动时按岩洞坐标登记一次） */
function ensureCaveStore(x, y) {
  return ensureStore({ id: 'larder_cave', kind: 'cave', name: '岩洞公共仓', x, y });
}
/** 冻窖（CACHE_PIT 挖成后登记） */
function registerCache(id, x, y, name) {
  return ensureStore({ id, kind: 'cache', name: name || '冻窖', x, y });
}

function list() { return state.stores; }
function get(id) { return state.stores.find(s => s.id === id) || null; }
function nearby(x, y, rangePx = 20) {
  return state.stores.filter(s => Math.hypot(s.x - x, s.y - y) <= rangePx);
}

// ============ 存入 / 取出 ============
/**
 * 存入（同类优先并入仍新鲜的批次；已馊批次独立）。
 * @returns {{ok:boolean, stored?:number, full?:boolean, error?:string}}
 */
function deposit(storeId, kind, portions, now = Date.now()) {
  const s = get(storeId);
  if (!s) return { ok: false, error: '这里没有你说的储藏点。' };
  const free = capacityOf(s) - usedCapacity(s);
  if (free <= 0) return { ok: false, full: true, error: '这处仓已经塞得满满当当，再放不下了。' };
  const n = Math.max(0, Math.min(portions, free));
  if (n <= 0) return { ok: false, error: '没什么可存进去的。' };
  const temp = storeTempC(s, now);
  const fresh = (s.items || []).find(i => i.kind === kind && !life.isFoodSpoiled(i.kind, i.storedAt, now, { tempC: temp }));
  if (fresh) fresh.portions += n;
  else s.items.push({ kind, portions: n, storedAt: now });
  save();
  return { ok: true, stored: n, full: usedCapacity(s) >= capacityOf(s) };
}

/**
 * 取出：先进先出（先取最老的批次），避免老肉烂在底下。
 * @returns {{ok:boolean, kind?:string, portions?:number, error?:string}}
 */
function withdraw(storeId, kind, portions = 1, now = Date.now()) {
  const s = get(storeId);
  if (!s) return { ok: false, error: '这里没有你说的储藏点。' };
  const temp = storeTempC(s, now);
  let want = portions;
  let got = 0, lastKind = kind || null;
  // 按 storedAt 升序（最老的先出）
  const items = (s.items || []).filter(i => (!kind || i.kind === kind) && i.portions > 0)
    .sort((a, b) => a.storedAt - b.storedAt);
  const out = [];
  for (const it of items) {
    if (want <= 0) break;
    const take = Math.min(want, it.portions);
    it.portions -= take; got += take; want -= take;
    out.push({ kind: it.kind, portions: take, storedAt: it.storedAt,
               spoiled: life.isFoodSpoiled(it.kind, it.storedAt, now, { tempC: temp }) });
    lastKind = it.kind;
  }
  // 清空零头批次
  s.items = (s.items || []).filter(i => i.portions > 0);
  if (got <= 0) return { ok: false, error: kind ? '仓里没有你说的那样吃食。' : '仓里空空的，什么也没有。' };
  save();
  return { ok: true, kind: lastKind, portions: got, batches: out };
}

/**
 * 就近取食（供**离线托管 sustain 策略**自动代劳，不面向玩家指令）。
 * 语义：角色下线后，族人替他/她张罗吃的——从最近的储藏点取一份能吃的。
 * **取不到就只能饿着**：这正是"sustain 策略下离线不再免费"的机制来源。
 * @param {number} x @param {number} y 角色离线时所在坐标
 * @returns {{ok:boolean, kind?:string, portions?:number, storeName?:string, error?:string}}
 */
function takeForNearest(x, y, now = Date.now()) {
  // 先吃"最先要坏的"：鲜肉/熟肉优先于肉干，野果垫底——避免囤着的熟肉白白烂掉
  const ORDER = ['fish', 'rabbit', 'badger', 'meat', 'dried_meat', 'berry'];
  const cands = state.stores.slice()
    .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
  for (const s of cands) {
    const temp = storeTempC(s, now);
    for (const kind of ORDER) {
      const it = (s.items || []).find(i =>
        i.kind === kind && i.portions > 0 && !life.isFoodSpoiled(i.kind, i.storedAt, now, { tempC: temp }));
      if (!it) continue;
      const r = withdraw(s.id, kind, 1, now);
      if (r.ok) return { ok: true, kind, portions: r.portions, storeName: s.name };
    }
  }
  return { ok: false, error: '仓里没吃的了。' };
}

/** 现有各类存量（份）——服务端用，作叙事汇总 */
function stockSummary(store, now = Date.now()) {
  const temp = storeTempC(store, now);
  const m = {};
  for (const it of (store.items || [])) {
    const spoiled = life.isFoodSpoiled(it.kind, it.storedAt, now, { tempC: temp });
    const k = it.kind + (spoiled ? ':spoiled' : '');
    m[k] = (m[k] || 0) + it.portions;
  }
  return m;
}

// ============ 腐坏（1:1 真实时间 + 气温） ============
/**
 * 推进所有储藏点的腐坏：按各自温度算保质期，过期的批次整批作废。
 * @returns {Array} 事件（哪处仓坏了东西）
 */
function decay(now = Date.now(), silent = false) {
  const events = [];
  for (const s of state.stores) {
    const temp = storeTempC(s, now);
    const before = usedCapacity(s);
    const kept = [];
    let lost = 0;
    for (const it of (s.items || [])) {
      if (life.isFoodSpoiled(it.kind, it.storedAt, now, { tempC: temp })) lost += it.portions;
      else kept.push(it);
    }
    s.items = kept;
    if (lost > 0 && !silent) events.push({ type: 'larder_rot', id: s.id, name: s.name, lost });
    if (lost > 0) s.lastRotAt = now;
    s.lastDecayAt = now;
    if (before !== usedCapacity(s)) { /* 已落 */ }
  }
  save();
  return events;
}

// ============ 双档叙事 ============
const KIND_LABEL = { meat: '兽肉', rabbit: '兔肉', badger: '獾肉', fish: '鱼', berry: '野果', dried_meat: '肉干', half_dried: '半干肉' };

function describe(store, player) {
  const scout = isScout(player);
  const now = Date.now();
  const temp = storeTempC(store, now);
  const frozen = temp <= 0;
  const used = usedCapacity(store);
  const cap = capacityOf(store);
  const ratio = cap > 0 ? used / cap : 0;
  const sum = stockSummary(store, now);
  // 存量**只说状态、不报份数**（审计 A3：身体能给量、仓库不给量）
  const kinds = [...new Set(Object.keys(sum).map(k => k.split(':')[0]))];
  const anySpoiled = Object.keys(sum).some(k => k.endsWith(':spoiled'));
  const contents = kinds.length
    ? kinds.map(k => KIND_LABEL[k] || k).join('、')
    : '';

  if (scout) {
    const lines = ['【仓廪观测】'];
    lines.push(store.kind === 'cache'
      ? (frozen ? '窖口覆着浮土与枯枝，掀开一角，冷气扑面，窖壁结着一层白霜。' : '窖里没有结霜，反倒有些潮气——这样的天，窖藏不住东西。')
      : '洞壁渗水，阴凉避光，比外头凉出一截，搁得住些时日。');
    if (!kinds.length) lines.push('仓内空无一物，落着薄薄一层灰。');
    else {
      lines.push(`存着${contents}，${quant.fillWord(used, cap)}。`);
      if (anySpoiled) lines.push('里头混着些已经馊掉的——底下那几层翻上来一闻就知道，该清出去了。');
    }
    lines.push(ratio > 0.9 ? '差不多满了，再存就得先腾地方。' : ratio > 0.5 ? '还空着小半。' : '还空得很。');
    return lines;
  }
  const lines = [];
  if (!kinds.length) lines.push(`${store.name}里空空的，什么也没有。`);
  else lines.push(`${store.name}里存着${contents}，${quant.fillWord(used, cap)}。`);
  if (anySpoiled) lines.push('有几样闻着不对了——这样的天，还是尽快吃掉吧。');
  lines.push(store.kind === 'cache' && frozen ? '窖里冻得梆硬，放一冬不碍事。' : '到底不是冻窖，存久了要坏，得盯着点。');
  return lines;
}

// ============ 初始化 ============
function init() { restore(); }

module.exports = {
  state, init, save, restore,
  ensureStore, ensureCaveStore, registerCache,
  list, get, nearby,
  deposit, withdraw, takeForNearest, stockSummary,
  storeTempC, capacityOf, usedCapacity,
  decay, describe,
  CAPACITY, CAVE_TEMP_C, KIND_LABEL
};
