'use strict';
// ======================================================================
// server/eraAdvance.js —— 纪元推进机制与老服生命周期（B3）
// ----------------------------------------------------------------------
// 【为什么要有它】docs/19 §2.3 / §2.4：
//   · 新服 = 原始纪元、老服 = 农耕/春秋纪元，不能靠"开服时手填"，要有一套
//     **可评估、可追溯、但默认不自动翻档**的推进机制（D1 开放决策点）；
//   · 老服文明到顶（stage=maxStage）之后怎么办（合服 / 轮回 / 扩新大陆）
//     是 D3 开放决策点——本模块只产出"轮回计划对象"，⛔ 绝不执行任何重置。
//
// 【两条铁律，先记死】
//   1. 铁律 2（docs/26）：1:1 真实时间，**禁止系统快进**。时间进度只按真实流逝算；
//      "加速"只能来自"经验 × 需求"——这里把它参数化为：
//        progress = timeProgress × (1 + activity × activityBoostMax)
//      · timeProgress：从进入本阶段起真实流逝 / timeBaselineDays（时间打底）；
//      · activity：窗口内玩家活跃当量归一化（活跃度加速），系数 activityBoostMax 封顶放大。
//      ⛔ 这不是"游戏时间跑快"，而是"人多事多，文明自然逼得快"——世界时钟仍是 1:1。
//   2. autoAdvance=false 基调（B1 延续）：本模块**只评估、只记录**，ready=true 也不翻档。
//      翻档仍由运营调 civilization.setUnitStage()。作者拍板 D1 后，再决定是否把
//      "ready ⇒ 自动翻档"打开（届时也是加一个开关，不是改这里的默认）。
//
// 【范式包按文明单元下发】getParadigmPack(unitId)：
//   给定一个文明单元，返回它当前阶段该激活 / 该休眠的 eraGate 与神经元 kind 清单——
//   这就是 docs/19 §1.3"神经元基座统一、范式包按文明单元下发"的下发接口。
//   它是**只读纯函数**：读 civilization 的阶段 + neuron/registry 的 kind→eraGate 目录，
//   不改任何神经元实例状态（实例级 dormant 是 core.isDormant 在读门禁时现算的）。
//
// 【持久化 / 定时器边界（docs/27 §3.4/§3.5）】
//   · 评估记录落 world/era-advance.json，一律走 store.js（persist）；
//   · 本模块不裸起 setInterval：由 index.js 既有 60s tick（tickDispatcher 注册）守卫调用；
//   · enabled=false（默认）时 tick() 直接返回，零副作用——与本模块不存在时行为一致。
// ======================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const CFG = require('./config');
const civ = require('./civilization');
const registry = require('./neuron/registry');

const WORLD_DIR = path.join(dataRoot(), 'world');
const FILE = path.join(WORLD_DIR, 'era-advance.json');

/** 评估记录：{ [unitId]: { unitId, stage, targetStage, timeProgress, activity,
 *                          progress, ecologicalMet, ready, atCeiling, evaluatedAt } } */
const state = {
  schemaVersion: 1,
  records: Object.create(null)
};

// ======================================================================
// 配置读取（全部可配；默认值见 config.js 的 eraAdvance 块）
// ======================================================================
function cfg() { return CFG.config.eraAdvance || {}; }

/** 总开关：false（默认）= 连评估都不跑，一切照旧。 */
function isEnabled() { return !!cfg().enabled; }

function num(v, dflt = 0) { const n = Number(v); return Number.isFinite(n) ? n : dflt; }
function clamp01(n) { return Math.max(0, Math.min(1, Number(n) || 0)); }

// ======================================================================
// 评估：时间打底 + 活跃度加速（⛔ 只评估，不翻档）
// ======================================================================
/**
 * 评估某文明单元距离下一纪元还有多远。
 * @param {string} unitId 文明单元 id（空 = 默认单元）
 * @param {object} signals 世界侧信号（缺失项按"中性/零"处理，保守不达标）
 * @param {number} [signals.onlinePlayers] 当前在线人数
 * @param {number} [signals.activityPerDay] 窗口内活跃当量/天（[0,∞)）
 * @param {number} [signals.populationPressure] [0,1] 狩猎/人口压力
 * @param {number} [signals.mammothDensity] [0,1] 兽群密度（1=满）
 * @param {boolean}[signals.herdsGone] 兽群是否已不可恢复
 * @param {number} nowMs
 * @returns {object} 评估快照（含 ready；⛔ 不调用 setUnitStage）
 */
function evaluateUnit(unitId, signals = {}, nowMs = Date.now()) {
  const c = cfg();
  const stage = civ.unitStage(unitId);
  const maxStage = num(c.maxStage, 3);
  const targetStage = stage + 1;

  // —— 终态：已到顶（老服）。不再推进，标记"待轮回"，等 D3 拍板。——
  const atCeiling = stage >= maxStage;

  // —— 时间打底：真实流逝 / 基准天数（铁律 2：1:1，不加速）——
  const since = civ.unitSince(unitId);
  const elapsedDays = since ? Math.max(0, (nowMs - since) / 86400000) : 0;
  const baselineDays = Math.max(1, num(c.timeBaselineDays, 365));
  const timeProgress = clamp01(elapsedDays / baselineDays);

  // —— 活跃度加速：窗口活跃归一化，系数封顶放大 ——
  const satPerDay = Math.max(0.0001, num(c.activitySatPerDay, 16));
  const activity = clamp01(num(signals.activityPerDay, signals.onlinePlayers || 0) / satPerDay);
  const boostMax = Math.max(0, num(c.activityBoostMax, 1.0));
  const progress = clamp01(timeProgress * (1 + activity * boostMax));

  // —— 生态压力门：农耕是被逼出来的（文明进化与时代更迭.md）——
  let ecologicalMet = true;
  let rule = null;
  if (c.requireEcologicalPressure !== false && !atCeiling) {
    const th = (CFG.config.civilization.thresholds) || {};
    rule = targetStage === 2 ? th.toStage2 : targetStage === 3 ? th.toStage3 : null;
    if (rule) {
      const pop = num(signals.populationPressure);
      const den = num(signals.mammothDensity, 1);
      ecologicalMet =
        pop >= (rule.populationPressure ?? 1) &&
        den <= (rule.mammothDensityMax ?? 0) &&
        (!rule.requireHerdsGone || !!signals.herdsGone);
    }
  }

  const ready = !atCeiling && progress >= 1 && ecologicalMet;

  const rec = {
    unitId: String(unitId || civ.DEFAULT_ID),
    stage,
    targetStage: atCeiling ? null : targetStage,
    timeProgress: Math.round(timeProgress * 1000) / 1000,
    activity: Math.round(activity * 1000) / 1000,
    progress: Math.round(progress * 1000) / 1000,
    ecologicalMet,
    ready,
    atCeiling,
    evaluatedAt: nowMs
  };
  state.records[rec.unitId] = rec;
  return rec;
}

/**
 * 评估全部文明单元（同一组信号套用；单元专属信号后续再扩）。
 * @returns {object[]}
 */
function evaluateAll(signals = {}, nowMs = Date.now()) {
  return civ.listUnits().map(id => evaluateUnit(id, signals, nowMs));
}

/**
 * 由 index.js 60s tick 守卫调用。enabled=false 时直接返回，零副作用。
 * @returns {object[]|null} 评估结果（关闭态 = null）
 */
function tick(nowMs = Date.now(), signals = {}) {
  if (!isEnabled()) return null;
  const out = evaluateAll(signals, nowMs);
  save();
  return out;
}

// ======================================================================
// 范式包下发：按文明单元返回"该激活 / 该休眠"的 eraGate 与 kind
// ======================================================================
/**
 * 某文明单元当前阶段的范式包（只读）。
 * 用途：运营/调度侧据此知道"这个部落该上哪些念头、哪些念头还睡着"。
 * @param {string} unitId
 */
function getParadigmPack(unitId) {
  const stage = civ.unitStage(unitId);
  const maxStage = Math.max(stage, num((cfg().maxStage), 3));
  const catalog = registry.catalog(); // [{ kind, eraGate, ... }]

  const activeGates = [];
  const dormantGates = [];
  for (let g = 1; g <= maxStage; g++) (g <= stage ? activeGates : dormantGates).push(g);

  const activeKinds = catalog.filter(k => (k.eraGate || 1) <= stage).map(k => k.kind).sort();
  const dormantKinds = catalog.filter(k => (k.eraGate || 1) > stage).map(k => k.kind).sort();

  return {
    unitId: String(unitId || civ.DEFAULT_ID),
    stage,
    maxStage,
    activeGates,
    dormantGates,
    activeKinds,
    dormantKinds,
    atCeiling: stage >= maxStage,
    dispatchedAt: Date.now()
  };
}

// ======================================================================
// 老服轮回计划（D3 · 开放决策点）——⛔ 只产计划，不执行
// ======================================================================
/**
 * 产出"老服到顶后轮回"的计划对象（保留清单 / 重置清单 / 待拍板项）。
 * ⛔ 本函数**不删任何状态、不改任何阶段**；作者拍板 D3 前 executable 恒为 false。
 *   完整论证与玩家积累保留清单见 docs/37（D1/D3 待拍板方案）。
 * @param {string} unitId
 */
function planReincarnation(unitId) {
  const u = civ.getUnit(unitId);
  return {
    unitId: String(unitId || civ.DEFAULT_ID),
    fromStage: u ? u.stage : null,
    targetStage: 1,               // 新文明轮回 = 回到原始纪元（docs/19 §2.4 倾向）
    executable: false,            // ⛔ D3 未拍板前不可执行
    kept: [
      '身份层 identities.json（账号/身份关系——账号不随文明轮回消失）',
      'learnedCrafts 被教过的工艺知识（知识私有、只增不减，铁律 4）',
      'madeCount 熟练状态机（只增不减、不遗忘）',
      'notebook 玩家私人记事簿（文本机器永不读）',
      'chronicle 编年史记录（封存为"上一代文明的传说"，历史沉积）'
    ],
    reset: [
      '文明单元阶段 → 1（新部落从零）',
      '神经元膜电位 / 激活态重算（基座统一，按新范式包下发）',
      '世界生态（兽群/资源）恢复基线（新荒原）'
    ],
    openDecisions: [
      '玩家角色是"轮回重生为新生儿"还是"保留角色在新世界重开"',
      '随身物资/工具是否保留（建议：不随轮回保留，知识保留即可）',
      '编年史封存后的玩家可见形态（传说石碑？）'
    ]
  };
}

// ======================================================================
// 持久化（走 store.js / persist）
// ======================================================================
function save() {
  try {
    if (!fs.existsSync(WORLD_DIR)) fs.mkdirSync(WORLD_DIR, { recursive: true });
    persist.writeJsonAtomic(FILE, {
      schemaVersion: 1,
      records: state.records
    }, '[eraAdvance] 纪元推进评估');
  } catch (e) {
    console.error('[eraAdvance] 保存失败：', e.message);
  }
}

function restore() {
  try {
    const raw = persist.readJson(FILE, '[eraAdvance] 纪元推进评估') || {};
    if (raw && raw.records && typeof raw.records === 'object') {
      state.records = Object.create(null);
      for (const [id, r] of Object.entries(raw.records)) state.records[id] = r;
    }
  } catch (e) {
    console.error('[eraAdvance] 读取失败，空记录起步：', e.message);
    state.records = Object.create(null);
  }
}

/** 读某单元最近一次评估快照（无 = null）。 */
function getRecord(unitId) {
  const r = state.records[String(unitId || civ.DEFAULT_ID)];
  return r ? { ...r } : null;
}

/** 全部评估快照（观测用）。 */
function listRecords() {
  return Object.values(state.records).map(r => ({ ...r }));
}

// ======================================================================
// 运维自述（console/admin 用，不推玩家；铁律 1 不弹玩家）
// ======================================================================
function describe() {
  const c = cfg();
  return [
    `纪元推进 eraAdvance：${isEnabled() ? '**评估开启**（仍不自动翻档）' : '已关闭（enabled=false，零副作用）'}`,
    `时间打底 timeBaselineDays=${c.timeBaselineDays}（1:1 真实时间，不快进）`,
    `活跃度加速 activityBoostMax=${c.activityBoostMax}（窗口 ${c.activityWindowDays} 天，饱和 ${c.activitySatPerDay} 当量/天）`,
    `生态压力门 requireEcologicalPressure=${c.requireEcologicalPressure}；到顶 maxStage=${c.maxStage}（老服待轮回，D3 待拍板）`,
    ...listRecords().map(r =>
      `  · ${r.unitId}：stage=${r.stage} → ${r.targetStage ?? '已到顶'} ` +
      `进度 ${(r.progress * 100).toFixed(0)}%（时间 ${(r.timeProgress * 100).toFixed(0)}% × 活跃加成 ${(r.activity * 100).toFixed(0)}%）` +
      `${r.ready ? ' · **READY（等运营翻档）**' : ''}${r.atCeiling ? ' · **已到顶，待轮回**' : ''}`)
  ].join('\n');
}

// 模块加载即恢复记录（与 civilization.js 同口径；restore 失败不影响世界）
restore();

module.exports = {
  FILE,
  isEnabled,
  evaluateUnit, evaluateAll, tick,
  getParadigmPack, planReincarnation,
  getRecord, listRecords,
  save, restore, describe
};
