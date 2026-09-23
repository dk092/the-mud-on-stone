// transport.js - 拖架（印第安雪橇 / travois）世界实体层
// ============================================================================
// 【为什么需要它】
//   上一版（v0.5.1）把"搬不完 ⇒ 注定浪费"当成了纯粹的惩罚，玩家只能靠个人皮囊
//   一趟趟扛。但**现代人不会这么干**——他们会先做个省力的工具。
//   现实里的答案早就有了：北美原住民的印第安雪橇（travois）。
//
// 【现实依据（用于标定，不出现在玩家文案里）】
//   - 结构：两根削直的长杆，前端捆成 A 字，横档撑住，中间垂一张网/皮兜托货；
//           肩索牵引，**在地面上拖**（不是扛）。空架自重约 9–18 kg。
//   - 载重：狗拖 20–30 kg；马拖数百 kg；**人在没有畜力时也拿它拖货**（短途）。
//   - 极地人力拖曳实测：满载 90–160 kg 属常态区间（单人 126 kg、集训负荷 160 kg）；
//           200–250 kg 是顶尖水平的极端值。
//   - 速度：拖曳行军 16–24 km/日 ≈ **2–3 km/h**，约为平地空身行走（4 km/h）的 0.6 倍。
//   ⇒ 本作因此定：**背运 50 kg，拖曳 150 kg，拖行速度 0.6×，拖行更费体力**。
//     一句话：拖架让"一个人"能干的活，从"一趟 50 kg"变成"一趟 200 kg"（背 50 + 拖 150）。
//
// 【它怎么改变大型狩猎】
//   1. 少数人（2–3 人）备好拖架 + 就地冻窖，也收得完一头象 —— 但必须先"备"。
//   2. 最优解仍是**就地挖冻窖**（货不出坑），拖架负责"窖 ↔ 营地"的冬季取用。
//   3. 拖架是**世界实体**：可以留在原地、别人也能用 → 天然形成"共用工具"的合作压力。
//
// 【铁律】
//   - 无数值化：绝不向玩家说公斤/百分比；只说"架上的肉压得杆子吱吱响""再装就拖不动了"。
//   - 1:1 真实时间：拖行耗时按真实速度结算，无加速。
//   - 双档：scout 给结构/受力观测，member 给直白叙事。
//   - 知识私有：拖架位置不自动共享，靠"说"同步。
//   - 不 require world/fauna（避免循环依赖），只 require config/_dataRoot。
//
// 【state.travois[] 结构】
//   {
//     id, x, y,                 // 世界坐标（像素）；被拖行时跟随主人
//     ownerId, ownerName,       // 谁做的（归属叙事；不影响他人使用）
//     attachedTo,               // 当前拖着它的人 playerId（null = 撂在原地）
//     load: [ { kind, label, portions, kgPerPortion, storedAt } ],  // 架上货物
//     builtAt,
//     broken                    // 预留：长途拖行的磨损（本版不触发）
//   }
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const CONFIG = require('./config');
const quant = require('./quant');   // 量感措辞（身体可说量感、不说裸数）
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const TRAVOIS_FILE = path.join(WORLD_DIR, 'travois.json');

const state = {
  travois: []
};

// ============ 容量 ============
/** 拖架载重上限（kg）——服务端结算用，不示人 */
function capacityKg() { return CONFIG.config.transport.maxKg; }

/** 架上已占多少 kg */
function loadKg(t) {
  if (!t || !Array.isArray(t.load)) return 0;
  return t.load.reduce((s, i) => s + (i.portions || 0) * (i.kgPerPortion || 0), 0);
}

/** 还能再装多少 kg */
function freeKg(t) { return Math.max(0, capacityKg() - loadKg(t)); }

/** 按 kg 折算还能装多少份 */
function freePortions(t, kgPerPortion) {
  const k = kgPerPortion || CONFIG.KG_PER_PORTION;
  if (k <= 0) return 0;
  return Math.floor(freeKg(t) / k);
}

// ============ 持久化 ============
function save() {
  try {
    if (!fs.existsSync(WORLD_DIR)) fs.mkdirSync(WORLD_DIR, { recursive: true });
    persist.writeJsonAtomic(TRAVOIS_FILE, state.travois, '[transport] 拖架');
  } catch (e) {
    console.error('[transport] 保存失败：', e.message);
  }
}

function restore() {
  try {
    if (!fs.existsSync(TRAVOIS_FILE)) { state.travois = []; return; }
    const arr = persist.readJson(TRAVOIS_FILE, '[transport] 拖架') || [];
    state.travois = Array.isArray(arr) ? arr.map(t => ({
      id: t.id,
      x: Number(t.x) || 0,
      y: Number(t.y) || 0,
      ownerId: t.ownerId || null,
      ownerName: t.ownerName || '无名者',
      attachedTo: t.attachedTo || null,
      lastTakenBy: t.lastTakenBy || null,
      lastTakenAt: t.lastTakenAt || null,
      lastTakenFrom: t.lastTakenFrom || null,
      load: Array.isArray(t.load) ? t.load : [],
      quality: t.quality || null,
      builtAt: t.builtAt || Date.now(),
      broken: !!t.broken
    })) : [];
  } catch (e) {
    console.error('[transport] 读取失败：', e.message);
    state.travois = [];
  }
}

// ============ 查询 ============
function get(id) { return state.travois.find(t => t.id === id) || null; }
function byOwner(playerId) { return state.travois.find(t => t.ownerId === playerId) || null; }

/** 此人当前拖着的拖架（可能没有） */
function attachedOf(playerId) {
  if (!playerId) return null;
  return state.travois.find(t => t.attachedTo === playerId) || null;
}

/** 附近范围内、**没被人拖着**的拖架（= 谁都能用的公共工具） */
function nearbyIdle(x, y, rangePx = 20) {
  const r2 = rangePx * rangePx;
  return state.travois.filter(t =>
    !t.attachedTo &&
    ((t.x - x) ** 2 + (t.y - y) ** 2) <= r2
  ).sort((a, b) => ((a.x - x) ** 2 + (a.y - y) ** 2) - ((b.x - x) ** 2 + (b.y - y) ** 2))[0] || null;
}

// ============ 制造 / 装配 ============
/** 打成一架新拖架，落在主人脚下并立刻挂上肩索 */
function craft(player, now = Date.now(), quality = null) {
  // 一人同时只拖一架：若身上已有，先解下（防止幽灵拖架）
  const holding = attachedOf(player.id);
  if (holding) holding.attachedTo = null;
  const t = {
    id: `tv_${player.id}_${now}`,
    x: Math.round(player.x),
    y: Math.round(player.y),
    ownerId: player.id,
    ownerName: player.name,
    attachedTo: player.id,
    load: [],
    quality: quality || null,   // 工艺成色（fine/fair/rough）：只影响叙事，本版不影响载重
    builtAt: now,
    broken: false
  };
  state.travois.push(t);
  save();
  return t;
}

/** 挂上肩索（拖起来）。已在拖别的 → 先解下那个。 */
function attach(player, t) {
  if (!t) return { ok: false, error: '你脚边没有能拖的架子。' };
  const holding = attachedOf(player.id);
  if (holding && holding.id !== t.id) holding.attachedTo = null;
  // 叙事：主人留下的架子被别人拖走 —— 只记"谁拖走 + 何时 + 从哪儿"，不锁、不给真名（AGENTS.md 第7条：无归属锁）
  if (t.ownerId && t.ownerId !== player.id) {
    t.lastTakenBy = player.id;
    t.lastTakenAt = Date.now();
    t.lastTakenFrom = { x: t.x, y: t.y };   // 拖走前的位置 = 拖痕起点
  }
  t.attachedTo = player.id;
  t.x = Math.round(player.x);
  t.y = Math.round(player.y);
  save();
  return { ok: true, travois: t };
}

/**
 * 被别人拖走后的叙事（只主人查看时返回）。无真名、无数字、不暗示任何锁。
 * @param {object} t 拖架
 * @param {object} viewer 查看者
 */
function describeTaken(t, viewer) {
  if (!t || !viewer) return [];
  if (t.ownerId !== viewer.id) return [];                 // 只有主人才看见
  if (!t.lastTakenBy || t.lastTakenBy === t.ownerId) return [];
  const from = t.lastTakenFrom || { x: t.x, y: t.y };
  const moved = Math.hypot(t.x - from.x, t.y - from.y) > 4;
  const dir = bearing(from.x, from.y, t);                 // 拖走的方向（相对拖痕起点）
  const trail = moved ? `往${dir}去了` : '就在近旁散开';
  return [`你记得这架拖架撂在这儿——如今只剩下两道拖痕${trail}，架子已经不在了。`];
}

/** 解下肩索，撂在原地 */
function detach(player) {
  const t = attachedOf(player.id);
  if (!t) return null;
  t.attachedTo = null;
  t.x = Math.round(player.x);
  t.y = Math.round(player.y);
  save();
  return t;
}

/** 拖行中同步坐标（抵达或每 tick 调用） */
function syncPos(player) {
  const t = attachedOf(player.id);
  if (!t) return null;
  t.x = Math.round(player.x);
  t.y = Math.round(player.y);
  return t;
}

// ============ 装卸 ============
/**
 * 往架上装货。超载只装得下"装得下的那部分"（返回实际装入量）。
 * @returns {{ok:boolean, loaded:number, full:boolean, kg:number}}
 */
function addLoad(t, kind, label, portions, kgPerPortion, storedAt = Date.now()) {
  if (!t) return { ok: false, loaded: 0, full: true, kg: 0 };
  const kpp = kgPerPortion || CONFIG.KG_PER_PORTION;
  const room = freePortions(t, kpp);
  const n = Math.max(0, Math.min(Number(portions) || 0, room));
  if (n <= 0) return { ok: false, loaded: 0, full: true, kg: loadKg(t) };
  const fresh = t.load.find(i => i.kind === kind && i.kgPerPortion === kpp);
  if (fresh) fresh.portions += n;
  else t.load.push({ kind, label: label || kind, portions: n, kgPerPortion: kpp, storedAt });
  save();
  return { ok: true, loaded: n, full: freePortions(t, kpp) <= 0, kg: loadKg(t) };
}

/** 从架上取走 "最旧的一批"（先进先出，先吃掉快坏的） */
function takeOldest(t, portions) {
  if (!t || !t.load.length) return null;
  const sorted = [...t.load].sort((a, b) => (a.storedAt || 0) - (b.storedAt || 0));
  const src = sorted[0];
  const n = Math.max(1, Math.min(src.portions, Number(portions) || src.portions));
  src.portions -= n;
  if (src.portions <= 0) t.load = t.load.filter(i => i !== src);
  save();
  return { kind: src.kind, label: src.label, portions: n, kgPerPortion: src.kgPerPortion, storedAt: src.storedAt };
}

/** 卸空（返回全部批次，供卸货到粮仓/皮囊） */
function takeAll(t) {
  if (!t || !t.load.length) return [];
  const out = t.load.map(i => ({ ...i }));
  t.load = [];
  save();
  return out;
}

/** 架上食物的按类汇总（服务端结算用） */
function loadSummary(t) {
  const sum = {};
  for (const i of (t.load || [])) sum[i.kind] = (sum[i.kind] || 0) + i.portions;
  return sum;
}

// ============ 双档观测 ============
/** 相对方位（给叙事用，不参与结算） */
function bearing(fromX, fromY, t) {
  const dx = t.x - fromX, dy = t.y - fromY;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return '脚边';
  const ew = dx > 4 ? '东' : dx < -4 ? '西' : '';
  const ns = dy > 4 ? '南' : dy < -4 ? '北' : '';
  return (ns + ew) || '近旁';
}

/**
 * 查看拖架（双档）
 * @param {object} t 拖架
 * @param {object} player 观察者（按 role 决定档位）
 * @param {object} [opts] { attached:boolean } 是否正被此人拖着
 */
function describe(t, player, opts = {}) {
  const scout = player && player.role === 'scout';
  if (!t) {
    return scout
      ? ['【器械观测】附近没有拖架——雪地上只有零散脚印。']
      : ['你脚边没有拖架。'];
  }
  const kg = loadKg(t);
  const cap = capacityKg();
  const filled = kg / cap;
  const kinds = loadSummary(t);
  const labelOf = { meat: '生肉', dried_meat: '肉干', half_dried: '半干肉', rabbit: '兔肉', badger: '獾肉', fish: '鱼', berry: '野果' };
  // 架上货物：只说"码着什么、装了几成"，不报份数（审计 A3：几成/量感，不给裸数）
  const kindNames = Object.keys(kinds).map(k => labelOf[k] || k);
  const cargo = kindNames.join('、');
  const pos = opts.attached ? '' : `（在${bearing(player ? player.x : t.x, player ? player.y : t.y, t)}）`;

  if (scout) {
    const lines = [`【器械观测·拖架】${pos}`];
    lines.push('两根削直的长杆前端以皮绳捆成 A 字，中段横档三根撑持，防止受力时杆体打弯；');
    lines.push('杆尾贴地磨得发亮，前段系一副肩索——力由肩背沿长杆传到杆尾，靠拖不靠抬。');
    if (!t.load.length) {
      lines.push('架上空着。空架自重不大，一人拖着走毫不费力。');
    } else {
      lines.push(`架上货物：${cargo}。`);
      if (filled > 0.85) lines.push('杆身受力明显，横档处皮绳绷紧、发出细响；再续装，长杆怕要吃不住。');
      else if (filled > 0.5) lines.push('长杆略有下弯，肩索吃上力了——尚可续装。');
      else lines.push('载重尚轻，长杆平直，拖起来仍轻松。');
    }
    lines.push(opts.attached ? '肩索正搭在你肩上。' : '肩索垂着，谁都能拖走。');
    return lines;
  }

  const lines = [`一架拖架撂在那儿${pos}——两根长杆前头捆成 A 字，横档撑着，中间垂一块皮兜。`];
  if (!t.load.length) {
    lines.push('皮兜是空的，架身轻巧，一个人拖着走一点不费劲。');
  } else {
    lines.push(`皮兜里码着：${cargo}。`);
    if (filled > 0.85) lines.push('杆子被压得吱吱作响，皮兜坠得几乎蹭地——再装就拖不动了。');
    else lines.push('杆子微微弯着，拖起来比扛在肩上省力得多。');
  }
  lines.push(opts.attached ? '你正拖着它。' : '撂在这儿，谁要拖都行。');
  return lines;
}

/** 装货时的一句反馈（含"装满/装不下"的叙事，无数字概率） */
function loadFeedback(t, loaded, full) {
  const out = [`你把${quant.bagWord(loaded)}的肉码上皮兜，绳子勒紧。`];
  if (full) out.push('杆子沉甸甸地压下去——再放，这副架子怕是要散架。');
  return out;
}

module.exports = {
  state, save, restore,
  capacityKg, loadKg, freeKg, freePortions,
  get, byOwner, attachedOf, nearbyIdle,
  craft, attach, detach, syncPos,
  addLoad, takeOldest, takeAll, loadSummary,
  describe, describeTaken, loadFeedback, bearing
};
