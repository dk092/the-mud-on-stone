// carcass.js - 尸体实体（现代猎手"杀完之后"的整条链的起点）
// ============================================================================
// 【为什么需要它】
//   现代人杀了巨兽，得到的是"一具躺在坑里的尸体"，不是凭空出现的几份肉。
//   出肉量按真实体重折算（成年猛犸 ≈2.7t 可食 ≈ 数千份），一次拿不走——
//   必须有人就地分割、分次搬运、或就地储藏（冻窖）。这正是"过冬"的物理起点。
//
// 【铁律】
//   - 无数值化：面向玩家**不出现公斤/概率**；份数仅在"割了多少份"这类既有口径内出现
//     （与 world 刺杀结算、行囊清点一致），但绝不出现"剩余百分比/腐坏概率"。
//   - 1:1 真实时间：变质按真实毫秒 + 环境气温推进，离线补算。
//   - 双档：scout 给原始观测（切口/血/蝇/霜），member 给结论（"肉还多着呢"）。
//   - 知识私有：尸体位置不共享；靠"说"同步。
//   - 不 require world/fauna（避免循环依赖），只 require life/_dataRoot。
//
// 【state.carcasses[] 结构】
//   {
//     id, kind,               // 'mammoth' | 'deer'
//     x, y,                   // 世界坐标（像素）
//     totalPortions,          // 这具尸体的总肉量（份）
//     remaining,              // 尚可取走的肉量（份）
//     killedAt,               // 倒毙时刻
//     lastDecayAt,            // 上次变质结算时刻（离线补算用）
//     desc,                   // '一头壮实的青年公象'
//     herdId, byName,         // 出自哪个兽群 / 谁放倒的（叙事用）
//     rotten,                 // 肉已烂尽（只剩骨架）
//     bonesLeft               // 骨架是否还在（可供取髓/取料，后续批次）
//   }
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const life = require('./life');
const CONFIG = require('./config');
const smoke = require('./smoke');   // 火塘：半径内尸体不冻透（"守火的人"换"分割时间"）
const quant = require('./quant');   // 量感措辞（割下多少只说量感，不给裸数）
const chronicle = require('./chronicle');  // T2：分肉完工入史（按尸体 id 节流；无环）
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const CARCASS_FILE = path.join(WORLD_DIR, 'carcass.json');

// —— 出肉量（现实基线折算）——
// 1 份 ≈ 0.375 kg 肉（≈ 一顿正餐的肉量，PER_PORTION_KG）。
// 按物种成体体重 × 可食率（≈45–50%）折算：
//   猛犸 6t → 可食 ~2.7t → ≈7200 份；披毛犀 ~2t → ≈2800 份（千份级）；
//   原牛/野牛 ~数百份；鹿/马/驴/羚 ~百余份；小猎物（兔/獾/狐等皮骨为主）→ 40 份默认。
// 数值只用于服务端结算，绝不直接给玩家看（玩家只见"够吃一冬/大半月"的量感叙事）。
// 【热量自洽】一份 ≈ 0.375kg 瘦肉 ≈ 700–800 kcal；一头猛犸 ≈ 7200×0.375×1900 ≈ 513 万 kcal，
//   按 5 人一冬 ≈ 270 万 kcal 计，一头猛犸即富余近一倍——这正是"围猎一头巨兽过一冬"的物理依据。
const EDIBLE_PORTIONS = {
  mammoth: 7200,     // 猛犸（6t 级）→ 数千份
  rhino: 2800,       // 披毛犀（~2t）→ 千份级
  aurochs: 420,      // 原牛/野牛（~数百份）
  deer: 140,         // 鹿（~百余份）
  wild_horse: 130,   // 野马（~百余份）
  wild_ass: 120,     // 野驴（~百余份）
  antelope: 110      // 羚羊（~百余份）
};
// 副产品产量：每种野兽一张皮、若干脂和筋。只取一次——剥完就没了。
const BYPRODUCT_YIELDS = {
  mammoth: { hide: 1, fat: 4, sinew: 3 },
  deer:    { hide: 1, fat: 1, sinew: 1 },
  rabbit:  { hide: 1, fat: 0, sinew: 0 },
  badger:  { hide: 1, fat: 1, sinew: 0 },
  default: { hide: 1, fat: 1, sinew: 1 }
};
const PER_PORTION_KG = 0.375;

// —— H6 · 自然死亡出肉折扣（待用户拍板确认，可调整）——
// 【docs/03 §四】5 人小队的真实主玩法是"捡食"自然倒毙的野兽，而非正面围猎。
//   但老死/绝群的个体瘦、且往往已被食腐兽（鬣狗/狼/鸟）啄过一轮——人能取走的肉
//   比当场放倒的同体型猎物少。这里在 spawn 时对 source:'natural' 的尸体打个折扣：
//   总肉量 = EDIBLE_PORTIONS[kind] × NATURAL_YIELD_MUL。
// 【口径】折扣只作用于"人能取走的份额"，不碰 H1 的 EDIBLE_PORTIONS 体重折算基准；
//   玩家可见文案仍零裸数（量感措辞见 quant.carveWord）。
const NATURAL_YIELD_MUL = 0.6;

// —— 变质：食腐动物啄食速率（每分钟占残余比例），随气温变化 ——
function scavLossPerMin(tempC) {
  if (tempC <= -10) return 0.0000002;  // 深冻：食腐兽也很少来（≈0.03%/天）
  if (tempC <= 0) return 0.000002;     // 初冻：很少（≈0.29%/天）
  if (tempC <= 10) return 0.00002;     // ≈2.9%/天
  if (tempC <= 25) return 0.00005;     // ≈7.2%/天
  return 0.00008;                      // ≈11.5%/天
}

const state = { carcasses: [], notices: [] };

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
const isScout = (p) => !!(p && p.role === 'scout');

function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(CARCASS_FILE, { savedAt: Date.now(), carcasses: state.carcasses }, '[carcass] 尸体');
  } catch (e) {
    console.error('[carcass] 保存失败：', e.message);
  }
}

function restore() {
  if (!fs.existsSync(CARCASS_FILE)) { save(); return; }
  try {
    const data = persist.readJson(CARCASS_FILE, '[carcass] 尸体') || {};
    state.carcasses = Array.isArray(data.carcasses) ? data.carcasses : [];
    // 离线补算：补上停机期间尸体与气温造成的变质
    decay(Date.now(), true);
    console.log(`[carcass] 尸体已恢复（${state.carcasses.filter(c => c.remaining > 0).length} 具有肉）`);
  } catch (e) {
    console.error('[carcass] 恢复失败：', e.message);
  }
}

/** 一具尸体能出多少份肉（按体重，服务端结算用） */
function yieldFor(kind) { return EDIBLE_PORTIONS[kind] || 40; }
function yieldByproduct(kind) { return BYPRODUCT_YIELDS[kind] || BYPRODUCT_YIELDS.default; }

// ============ 落尸 ============
/**
 * 在某处留下一具尸体（杀死 / 自然死 / 被别的猎食者放倒，都走这里）。
 * @param {object} o { kind, x, y, desc, herdId, byName, source?, portions? }
 *   source: 'hunt'(围猎/放倒) | 'trap'(落坑困死) | 'natural'(老死/绝群)——叙事与拾荒判据用
 * @returns {object} 尸体实体
 */
function spawn(o = {}) {
  const kind = o.kind || 'deer';
  // 自然死亡（老死/绝群）：瘦、且已被食腐兽啄过一轮 → 人能取走的肉 ×NATURAL_YIELD_MUL。
  //   显式传 portions 的调用方（测试/落坑刺杀）不受折扣影响。
  let total = typeof o.portions === 'number' ? o.portions : yieldFor(kind);
  if ((o.source || 'hunt') === 'natural' && typeof o.portions !== 'number') {
    total = Math.max(1, Math.floor(total * NATURAL_YIELD_MUL));
  }
  const now = Date.now();
  const c = {
    id: `carcass_${now}_${Math.random().toString(36).slice(2, 6)}`,
    kind,
    x: Math.round(o.x || 0),
    y: Math.round(o.y || 0),
    source: o.source || 'hunt',   // hunt | trap | natural
    totalPortions: total,
    remaining: total,
    killedAt: now,
    lastDecayAt: now,
    desc: o.desc || (kind === 'mammoth' ? '一头倒毙的巨象' : '一具兽尸'),
    herdId: o.herdId || null,
    byName: o.byName || null,
    rotten: false,
    bonesLeft: true,
    // —— 冷冻与"石器切不动"（v0.5.1）——
    // 刚冻上还切得动；气温持续 ≤0 超过宽限期就**冻透**，石刀再也砍不进去，
    // 剩下的肉只能整块烂在原地——这就是"处理不及时 = 资源被浪费"的机制化。
    frozenSince: 0,     // 低于冰点的起算时刻（回零上则清零）
    frozenHard: false,   // 已冻透：不可再分割
    // —— 副产品一次性剥取标记（v0.7.0：兽皮/兽脂/兽筋）——
    flayed: false,        // 已剥皮
    fatScraped: false,    // 已刮脂
    sinewStripped: false  // 已剥筋
  };
  state.carcasses.push(c);
  save();
  return c;
}

/** 由"被困个体"落尸（刺杀成功后调用） */
function spawnFromVictim(victim, extra = {}) {
  return spawn({
    kind: victim.kind || 'deer',
    x: victim.x, y: victim.y,
    desc: victim.description || null,
    herdId: victim.herdId || null,
    ...extra
  });
}

function list() { return state.carcasses; }

/** 找某个坐标附近还能取肉的尸体（默认 20px ≈ 100m） */
function nearbyWithMeat(x, y, rangePx = 20) {
  return state.carcasses.filter(c => c.remaining > 0 && Math.hypot(c.x - x, c.y - y) <= rangePx);
}
/** 附近任何尸体（含只剩骨架的——供拾荒/查看） */
function nearbyAny(x, y, rangePx = 20) {
  return state.carcasses.filter(c => Math.hypot(c.x - x, c.y - y) <= rangePx);
}
function get(id) { return state.carcasses.find(c => c.id === id) || null; }

// ============ 分割取肉 ============
/**
 * 从尸体上割肉。
 * @param {string} id      尸体 id
 * @param {number} want    想取多少份（会被 remaining 与"能拿多少"截断，由调用方决定上限）
 * @returns {{ok:boolean, portions?:number, remaining?:number, rotten?:boolean, error?:string}}
 */
/**
 * 现在还能从这具尸体上割肉吗？
 * @returns {{ok:boolean, frozenHard?:boolean, empty?:boolean, reason?:string}}
 */
function canCarve(c, now = Date.now()) {
  if (!c) return { ok: false, empty: true, reason: '这里没有你说的那具尸体。' };
  if (c.frozenHard) {
    return { ok: false, frozenHard: true, reason: '整具肉冻得铁硬，石刀砍上去只崩口——切不动了。' };
  }
  if (c.remaining <= 0) {
    return { ok: false, empty: true, reason: '这具尸体已经没什么可割的了，只剩一副骨架。' };
  }
  return { ok: true };
}

function carve(id, want) {
  const c = get(id);
  if (!c) return { ok: false, error: '这里没有你说的那具尸体。' };
  const chk = canCarve(c);
  if (!chk.ok) return { ok: false, error: chk.reason, frozenHard: !!chk.frozenHard, rotten: !!chk.empty };
  const n = Math.max(1, Math.min(c.remaining, Math.floor(want || 1)));
  c.remaining -= n;
  c.bonesLeft = true;
  save();
  return { ok: true, portions: n, remaining: c.remaining };
}

// ============ 变质（1:1 真实时间 + 气温） ============
/**
 * 推进所有尸体的变质。离线补算时传 silent=true（不产出公告）。
 * @param {number} [now]
 * @param {boolean} [silent]
 * @returns {Array} 事件（腐坏/被食腐兽光顾）——供世界广播
 */
function decay(now = Date.now(), silent = false) {
  const events = [];
  const butcherCfg = CONFIG.config.butcher;
  for (const c of state.carcasses) {
    if (c.remaining <= 0 && (c.rotten || c.frozenHard)) continue;
    const since = c.lastDecayAt || c.killedAt;
    const dtMin = (now - since) / 60000;
    if (dtMin <= 0) continue;
    const temp = life.ambientTempC(now, c.y);
    const spoilFor = life.spoilDurationMs('meat', temp);
    const age = now - c.killedAt;

    // —— 冷冻计时（与腐坏并行，不互斥）——
    // **火塘优先**（v0.6.0）：半径 45px 内有明火 → 这具尸体不冻（frozenSince 清零、不累积）。
    // 于是"想在坑边慢慢割，就得留下人守火、不断添柴"——冻透倒计时变成柴火与人力的开销，
    // 而不是一个到点即死的硬墙。这是 v0.5.2 审计里"冻透墙"的正解。
    const warm = smoke.isWarmAt(c.x, c.y);
    if (!warm && temp <= 0) {
      if (!c.frozenSince) c.frozenSince = since;   // 用上次结算点起算，离线补算更准
    } else if (c.frozenSince) {
      c.frozenSince = 0;                           // 回到零上（或有火）：解冻，又能下刀了
    }

    // —— 冻透 → 石器切不动，剩下的肉只能整块浪费掉 ——
    // 这是"处理不及时 = 资源被浪费"的机制化，也是防止它发生的唯一理由：
    // 想在冻透前分割搬运完，就得有足够的人手——少数人围猎必然浪费，故提前掐掉成功率。
    if (butcherCfg.frozenBlocks && !c.frozenHard && c.frozenSince &&
        (now - c.frozenSince) >= butcherCfg.freezeGraceMs && c.remaining > 0) {
      c.frozenHard = true;
      const lost = Math.floor(c.remaining);
      c.remaining = 0;
      if (!silent) events.push({ type: 'frozen_waste', id: c.id, desc: c.desc, x: c.x, y: c.y, lost });
    }

    if (!c.frozenHard && age >= spoilFor) {
      // 肉已过保质窗口 → 烂尽，只剩骨架
      if (!c.rotten) {
        c.rotten = true;
        c.remaining = 0;
        if (!silent) events.push({ type: 'rot', id: c.id, desc: c.desc, x: c.x, y: c.y });
      }
    } else if (c.remaining > 0) {
      // 食腐动物啄食（冻透时近乎为零）
      const loss = c.remaining * scavLossPerMin(temp) * dtMin;
      const before = c.remaining;
      c.remaining = Math.max(0, c.remaining - loss);
      // 损失显著时才提示（避免刷屏）
      if (!silent && before - c.remaining >= 1) {
        events.push({ type: 'scavenge', id: c.id, desc: c.desc, x: c.x, y: c.y, lost: Math.floor(before - c.remaining) });
      }
    }
    c.lastDecayAt = now;
  }
  if (events.length) save();
  else save();
  return events;
}

// ============ 双档叙事 ============
/** 尸体的双档描述 */
function describe(c, player) {
  const scout = isScout(player);
  const temp = life.ambientTempC(Date.now(), c.y);
  const warm = smoke.isWarmAt(c.x, c.y);   // 火塘边上：冻不住（但也不是冷藏，见下）
  const frozen = !warm && temp <= 0;
  // 冻透：石刀再也切不动，剩下的肉成了废物
  if (c.frozenHard) {
    return scout
      ? ['【尸骸观测】整具皮肉冻成一整块，表层结满厚霜，敲上去发闷；',
         '石刀试过——刃口崩卷，只在冰壳上留下几道白痕。再分割不能，所余尽废。']
      : ['那具尸体冻得铁硬，石刀砍不进去——剩下的肉全废了，只能撂在那儿。'];
  }
  if (c.remaining <= 0) {
    return scout
      ? ['【尸骸观测】皮肉已被啃噬、腐烂殆尽，只剩一副骨架和零星的筋腱；', '骨上留有细小齿痕，食腐兽来过不止一回。']
      : ['那具尸体已经烂光了，只剩一副骨架撂在那儿。'];
  }
  const ageH = (Date.now() - c.killedAt) / 3600000;
  if (scout) {
    const lines = ['【尸体观测】'];
    lines.push(`倒毙${ageH < 1 ? '还不到一个时辰' : `已约 ${Math.round(ageH)} 小时`}，创口处的血已凝成暗色。`);
    if (warm) {
      // 火塘保温：冻不住 —— 但**火只解冻，不解腐**（热了反而坏得快），所以仍要赶时间
      lines.push('火塘的热浪扫过尸身，表层化开、渗着水光——一点没冻；但也别拖，热气一走，皮肉就馊得快。');
    } else if (frozen) {
      const frozenH = c.frozenSince ? (Date.now() - c.frozenSince) / 3600000 : 0;
      lines.push(`表层已结霜，冻了约 ${Math.round(frozenH)} 个时辰——眼下还下得去刀，冻透了就再切不动了，得分秒必争。`);
    } else {
      lines.push('皮肉下已有热气散出的异味，附近泥土上落着苍蝇，远处似有食腐的飞鸟盘旋——得赶紧处理。');
    }
    lines.push('肉在皮囊里、腿里、背上，厚薄不一；割开来，出肉有多少，一眼还估不准。');
    return lines;
  }
  const lines = [`${c.desc}还撂在地上。`];
  if (warm) lines.push('火塘烧着，尸身没冻上，石刀下去顺当——可这火得有人守着。');
  else if (frozen) lines.push('天寒地冻，尸体冻得硬邦邦的——肉能放住，可石刀也快切不动了，得赶紧分割。');
  else lines.push('天不冷，肉搁不住，腐味一天重过一天，得尽快分割。');
  lines.push('肉还多着呢，凭一个人一次是搬不完的。');
  return lines;
}

/** 取走一批肉之后的一句反馈（双档） */
function carveFeedback(c, n, player) {
  const scout = isScout(player);
  const left = c.remaining;
  if (scout) {
    return [
      `你沿着肌理下刀，割下${quant.carveWord(n)}肉。`,
      left > n * 3 ? '皮下的肉还厚得很，这一刀不过开了个头。' : left > 0 ? '剩下些边角与筋膜。' : '尸体只剩骨架了。'
    ];
  }
  return [
    `你割下${quant.carveWord(n)}肉塞进皮囊。`,
    left > 0 ? '那具尸体还躺在原地，剩的肉比拿走的多得多。' : '这具尸体算是清空了，只剩骨架。'
  ];
}

// ============ 战利品分配（S5 · 离合项 `butcher:allocate`）============
// 【一句话】"你三我七"——原始人不在乎比例，**玩家必须在乎**（§3.5：协作约定要给数值）。
//   计划落在**尸体**上（世界实体，随 carcass.json 持久化）：`c.share = { 名字: 成数(1..10) }`；
//   已割取的量记 `c.allocTaken = { 名字: 份数 }`。参与人各自「托管 分肉」把自己那份割走。
// ⚠️ **离合项**（`permit.CLUTCH`）：托管「分肉」在线专属，人一走开就停（见 world.tickAllocate）。
// ⚠️ 比例用**成**（数值）承载 —— 这是 §1.6 第 4 条点名的"玩家之间要给数值"，
//    但**不出现裸"份"**（`_verify_quant_leak.js` 判据），故文案说"三成 / 你几个我几个的约定"。
function setShare(c, name, tenths) {
  if (!c.share || typeof c.share !== 'object') c.share = {};
  c.share[name] = Math.max(1, Math.min(10, Math.floor(tenths)));
  save();
  return c.share[name];
}
function getShare(c, name) { return (c.share && c.share[name]) || 0; }
/** 这一份**应得**多少（按该尸体的总肉量折成；冻透/腐坏后 remaining 会变小，这里是"约定上限"） */
function shareTarget(c, name) {
  const t = getShare(c, name);
  return t ? Math.floor(c.totalPortions * t / 10) : 0;
}
function takenBy(c, name) { return (c.allocTaken && c.allocTaken[name]) || 0; }
function addTaken(c, name, n) {
  if (!c.allocTaken || typeof c.allocTaken !== 'object') c.allocTaken = {};
  const before = c.allocTaken[name] || 0;
  c.allocTaken[name] = before + n;
  save();
  // —— T2：托管分肉「完工」入史 ——
  //   完工 = 某人这一刀割完，累计 taken 首次达到/越过他议定的成数上限（before < target ≤ now）。
  //   addTaken 仅由 world.tickAllocate 在托管割肉时调用，故这一刀即"分肉完工"那一刀。
  //   按尸体 id 节流（chronicle 内部一个游戏日窗口）：同一具尸体几人轮分不刷屏。
  const target = shareTarget(c, name);
  if (target > 0 && before < target && c.allocTaken[name] >= target) {
    try {
      chronicle.recordTrusteeEvent({
        type: 'trustee_butcher',
        text: '兽肉按份分妥——火塘边的皮囊都鼓了起来。',
        targetId: c.id,
        meta: { carcassId: c.id, byName: name },
      });
    } catch (err) { console.warn(`[carcass] 分肉完工入史失败：${err.message}`); }
  }
  return c.allocTaken[name];
}
function clearShare(c) { c.share = null; c.allocTaken = null; save(); }

/** 分配计划的陈述（"分了几成、各自取足了没有"）—— 双档，且**不说内部键名、不出现裸"份"** */
function describeAlloc(c, player) {
  const scout = isScout(player);
  const plan = c.share || {};
  const names = Object.keys(plan);
  if (!names.length) {
    return scout
      ? ['> 这具尸首还没议过怎么分。要立个约，敲「分肉 三成 给 某人」。']
      : ['这具尸首还没说好怎么分——要立个数，敲「分肉 三成 给 某人」。'];
  }
  const lines = scout ? ['【分配约定】'] : ['你们先前是这么说的：'];
  for (const n of names) {
    const t = plan[n];
    const target = shareTarget(c, n);
    const got = takenBy(c, n);
    const done = target > 0 && got >= target;
    // 【铁律 1】成数是 §3.5 点名允许的协作数值，但**必须用汉字**（三成），不许露阿拉伯数字（3 成）
    lines.push(scout
      ? `> ${n}：议定 ${quant.cnNum(t)} 成（其中可取的，${done ? '已取足' : '尚有余'}）。`
      : `${n} 说好了 ${quant.cnNum(t)} 成，${done ? '已经取够了自己那份。' : '还没取够。'}`);
  }
  const sum = names.reduce((s, n) => s + plan[n], 0);
  lines.push(scout
    ? `> 合计 ${quant.cnNum(sum)} 成（满十成为整头）。`
    : (sum >= 10 ? '十成凑满，正好一整头。' : `眼下议定的还不到一整头（合计 ${quant.cnNum(sum)} 成）。`));
  return lines;
}

/** 供世界广播的公告队列 */
function drainNotices() {
  const out = state.notices.slice();
  state.notices.length = 0;
  return out;
}

module.exports = {
  state, save, restore,
  yieldFor, yieldByproduct, spawn, spawnFromVictim, list, get,
  nearbyWithMeat, nearbyAny, carve, canCarve, decay,
  describe, carveFeedback,
  // 战利品分配（S5 · butcher:allocate）
  setShare, getShare, shareTarget, takenBy, addTaken, clearShare, describeAlloc,
  drainNotices,
  EDIBLE_PORTIONS, BYPRODUCT_YIELDS, PER_PORTION_KG, scavLossPerMin,
  NATURAL_YIELD_MUL
};
