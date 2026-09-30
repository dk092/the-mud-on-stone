'use strict';
// ======================================================================
// arc.js · 玩法纵切线（QQ 弧）在神经元维度的投影 —— 管理面的「这条弧」视角
// ----------------------------------------------------------------------
// 【它解决什么问题】
//   运营后台「神经元」面板原先能回答两个问题：
//     ① 全服 39 条 kind 分别是什么（注册目录表 + blurb）；
//     ② 全服所有神经元实例的膜电位 / 累计触发 / 休眠态是多少（运行实例表）。
//   ……但答不了第三个，而那正是 QQ-10 的验收口径：
//     **「第一次狩猎这条弧涉及的 kind，此刻在响吗？」**
//
//   取证结论（`server/admin.js` / `client/admin.js` / `server/neuron/registry.js` 三处 grep）：
//   弧的 kind 清单原先只活在 `tools/qq_neuron_wiring_audit.js:166` 的 `ARC_KINDS` 常量里，
//   **`server/neuron/`、`server/admin.js`、`client/admin.js` 零引用** ——
//   面板看得见全量，看不见这条弧。
//
// 【本文件的定位（三条，别越界）】
//   · **纯数据与纯函数**：不 require 任何模块 —— `registry.js` 单向 require 它，
//     所以这里若反向 require registry 会成环。
//   · 交叉核对（弧清单 ↔ KIND_REGISTRY）以**参数**传入，不自己读 registry。
//   · ⛔ 本文件**不定义任何动力学参数**（不动 threshold / weights / gates）。
//     「弧」只是运营的关注面，不是新神经元；调参不走这里。
//
// 【纪律】
//   · 弧段与 kind 的归属，按**运营看面板时的心智模型**（这段代码在玩什么）
//     而不是按 doc 章节编号 —— 面板上得能一眼答出"现在卡在哪一段"。
//   · 新增弧上 kind：改本文件的 KINDS 一处即可；`_verify_neuron_arc.js` 会接管核对。
// ======================================================================

const ARC_ID = 'qq-first-hunt';
const ARC_TITLE = '第一次狩猎猛犸象';

// —— 弧段（有序；面板按这个顺序铺开）——
const SEGMENTS = [
  { id: 'care',   name: '登录 / 照料' },
  { id: 'forage', name: '采集 / 觅食' },
  { id: 'learn',  name: '学习 / 知识' },
  { id: 'watch',  name: '盯上猛犸' },
  { id: 'hunt',   name: '围猎 / 生态' },
  { id: 'pit',    name: '落坑 / 存肉' },
  { id: 'social', name: '命名 / 社交' },
];

/**
 * 弧上 kind → 弧段。
 * 原 `tools/qq_neuron_wiring_audit.js:166` 的 22 条一个不删地搬过来（22 + 5 = 27），
 * 再补取证时确认"有实例但漏在弧外"的 5 条：
 *   · `fire_guard` —— 原清单漏掉；且 `neuron/index.js` 是**按 `kind === 'fire_guard'` 硬分支**喂线的，
 *     漏了它弧上"点火"这一段就整段空白（这条还连带修了取证脚本的假红，见 ENGINEERING-NOTES §九 8）；
 *   · `water_seeker` / `player_warmth` / `player_health` / `player_sleep` —— 取证表 4.2 记为"有实例"。
 */
const KIND_SEGMENTS = {
  // 登录 / 照料
  water_seeker:      'care',
  fire_guard:        'care',
  player_warmth:     'care',
  player_health:     'care',
  player_sleep:      'care',
  // 采集 / 觅食
  food_gather:       'forage',
  // 学习 / 知识
  knowledge_seek_ecology: 'learn',
  tribe_vigilant:    'learn',
  // 盯上猛犸
  hunter_pressure:   'watch',
  forage_broaden:    'watch',
  selective_hunt_hint: 'watch',
  // 围猎 / 生态
  ecology_consensus: 'hunt',
  herd_migrate_pressure: 'hunt',
  winter_scarcity:   'hunt',
  predator_follow_prey: 'hunt',
  scavenger_attracted: 'hunt',
  ecosystem_cascade: 'hunt',
  prey_flight_stress: 'hunt',
  seasonal_breeder:  'hunt',
  hibernation_seek:  'hunt',
  // 落坑 / 存肉
  trap_setter:       'pit',
  meat_process:      'pit',
  food_rot_guard:    'pit',
  overhunt_warn:     'pit',
  herd_trap_avoid:   'pit',
  corpse_hygiene:    'pit',
  // 命名 / 社交
  name_observer:     'social',
};

// —— 供老代码复用（tools/ 与 _verify/ 原本直接吃这个数组）——
const KINDS = Object.keys(KIND_SEGMENTS);

function segOf(kind) { return KIND_SEGMENTS[kind] || null; }
function isArcKind(kind) { return Object.prototype.hasOwnProperty.call(KIND_SEGMENTS, kind); }
function segName(segId) { const s = SEGMENTS.find(x => x.id === segId); return s ? s.name : segId; }

// ----------------------------------------------------------------------
// 运行时：由实例行（registry.instanceRow 的产物）算出弧视角
// ----------------------------------------------------------------------

/**
 * 单个实例的「激活态」判词。
 * ⚠️ 只读、不做任何动力学计算 —— 面板只是把 core.js 已有的数说人话，
 *   ⛔ 这里若引入"该不该响"的新判据，就会和 core.checkFire 分叉成两套口径。
 */
function stateOf(row) {
  if (row.dormant) return { key: 'dormant', label: '门禁休眠' };   // 铁律 8：dormant 永不 firing
  if (row.hibernated) return { key: 'hibernated', label: 'CPU 休眠' };
  if (row.membrane >= row.threshold) return { key: 'hot', label: '临界' };
  if (row.membrane > 0) return { key: 'primed', label: '蓄势' };
  return { key: 'idle', label: '静息' };
}

/**
 * 弧视角快照（喂运营面板）。
 * @param {Array} rows  registry.instanceRow() 产出的实例行数组（只取 kind / membrane / threshold 等只读字段）
 * @returns {object} { id, title, totalKinds, segments:[...], fired, silent:[...] }
 *   · segments[].kinds[].instances = 该 kind 现在的实例行数
 *   · silent  = 弧上 kind **有实例却从没 firing 过**（恒静息告警；运营一眼看见）
 */
function arcSnapshot(rows) {
  const list = rows || [];
  const byKind = new Map();
  for (const r of list) {
    if (!isArcKind(r.kind)) continue;
    if (!byKind.has(r.kind)) byKind.set(r.kind, []);
    byKind.get(r.kind).push(r);
  }

  const segments = [];
  let fired = 0;
  const silentRows = [];

  for (const seg of SEGMENTS) {
    const kinds = KINDS.filter(k => KIND_SEGMENTS[k] === seg.id).map(kind => {
      const insts = byKind.get(kind) || [];
      const totalFired = insts.reduce((s, r) => s + (r.totalFired || 0), 0);
      // 这个 kind「此刻算不算在响」：有实例越过了阈值，或历史上响过。
      // ⚠️ 用 totalFired>0 兜底是因为"刚建实例还没 tick"不算响，但运营要看见"它响过"。
      const hot = insts.some(r => stateOf(r).key === 'hot') || totalFired > 0;
      if (hot) fired++;
      if (insts.length > 0 && totalFired === 0) {
        silentRows.push({ kind, seg: seg.id, segName: seg.name, instances: insts.length,
          dormant: insts.some(r => r.dormant) });
      }
      return { kind, blurb: insts.length ? (insts[0].blurb || '') : '', instances: insts.length,
        totalFired, hot, dormant: insts.some(r => r.dormant), hibernated: insts.some(r => r.hibernated) };
    });
    if (kinds.length) segments.push({ id: seg.id, name: seg.name, kinds });
  }

  return {
    id: ARC_ID,
    title: ARC_TITLE,
    totalKinds: KINDS.length,
    totalInstances: list.filter(r => isArcKind(r.kind)).length,
    segments,
    fired,                                   // 弧上此刻"响过/正在响"的 kind 数
    silent: silentRows,                      // 有实例却从未 firing（恒静息）
  };
}

/**
 * 弧清单 ↔ KIND_REGISTRY 交叉核对（**不读 registry**，由调用方把键集合传进来）。
 * @param {Set|Array} registeredKinds  KIND_REGISTRY 的键（= SCHEMES 的键）
 * @returns {{ok:boolean, ghosts:string[], missing:string[]}}
 *   · ghosts  = 弧里写了、但注册表里没有 ⇒ 面板会列幽灵 kind
 *   · missing = 注册表里有、但弧里没列 ⇒ **不红**（有些 kind 就不属于这条弧，别乱报警）
 */
function crossCheck(registeredKinds) {
  const reg = new Set(registeredKinds);
  const ghosts = KINDS.filter(k => !reg.has(k));
  return { ok: ghosts.length === 0, ghosts };
}

module.exports = {
  ARC_ID, ARC_TITLE, SEGMENTS, KIND_SEGMENTS, KINDS,
  segOf, isArcKind, segName, stateOf, arcSnapshot, crossCheck,
};
