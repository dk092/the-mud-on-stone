'use strict';
// behavior-consensus.js — L3 统计共识引擎（神经元管线 L3 层）
// ---------------------------------------------------------------------------
// 定位：把 L0（behavior-log.js）与 workshop 知识查阅记录聚合成**群体级**信号值，
//   供上层（B3+ 神经元权重调度）做「大家此刻都在关心/在做什么」的判断。
//
// ★ 只读、无副作用：
//   · 本模块只 readJson 两个世界文件，**绝不写盘**（不修改任何神经元权重、
//     不改 world/ 下任何文件）；
//   · 共识是群体级统计，playerId 参数仅作接口保留（getConsensusSignals 签名预留），
//     本期不做玩家个性化。
//
// 共享 schema（与 B1 一致，不得更改）：
//   workshop-knowledge.json = { views: [{playerId:string, subjectId:string, at:number}] }
//   behavior-log.json       = { entries: [{ts,pid,action,ok,ctx:{season,region,...}}, ...] }

const path = require('path');
const store = require('./store');
const { dataRoot } = require('./_dataRoot');

const KNOWLEDGE_FILE = path.join(dataRoot(), 'world', 'workshop-knowledge.json');
const BEHAVIOR_FILE = path.join(dataRoot(), 'world', 'behavior-log.json');

const DEFAULT_WINDOW_MS = 7 * 24 * 3600 * 1000;   // 默认滑窗 7 天
const MIN_SAMPLE = 3;                              // 分子去重人数 < 3 → 样本不足，返回 0

// 测试注入态（_verify 用；线上永不设置，永远走磁盘读取）
let _knowledgeOverride = null;
let _behaviorOverride = null;

/** 0-100 截断（非有限数兜底 0）。 */
function clamp0100(x) {
  if (!isFinite(x)) return 0;
  return Math.max(0, Math.min(100, Math.round(x)));
}

/**
 * 从时间戳推导北半球季节（workshop-knowledge 的 view 没有 season 字段，需自行推导）。
 * 月份：3-5月=spring，6-8月=summer，9-11月=autumn，12-2月=winter。
 * @param {number} ts 毫秒时间戳
 * @returns {'spring'|'summer'|'autumn'|'winter'}
 */
function _seasonOf(ts) {
  const m = new Date(ts).getMonth();   // 0-11
  if (m >= 2 && m <= 4) return 'spring';   // 3,4,5 月
  if (m >= 5 && m <= 7) return 'summer';   // 6,7,8 月
  if (m >= 8 && m <= 10) return 'autumn';  // 9,10,11 月
  return 'winter';                          // 11,0,1 月
}

/** 读取 workshop-knowledge（缺失/损坏 → 空壳；只读不写）。 */
function _loadKnowledge() {
  if (_knowledgeOverride) return _knowledgeOverride;
  const raw = store.readJson(KNOWLEDGE_FILE, '[behavior-consensus] workshop-knowledge');
  if (raw && Array.isArray(raw.views)) return raw;
  return { views: [] };
}

/** 读取 behavior-log（缺失/损坏 → 空壳；只读不写）。 */
function _loadBehavior() {
  if (_behaviorOverride) return _behaviorOverride;
  const raw = store.readJson(BEHAVIOR_FILE, '[behavior-consensus] behavior-log');
  if (raw && Array.isArray(raw.entries)) return raw;
  return { entries: [] };
}

/** 解析 windowMs：非法/缺失 → 默认 7 天。 */
function _window(windowMs) {
  return (typeof windowMs === 'number' && isFinite(windowMs) && windowMs > 0)
    ? windowMs
    : DEFAULT_WINDOW_MS;
}

// ---------------------------------------------------------------------------
// 公共 API
// ---------------------------------------------------------------------------

/**
 * 学科查阅共识率：指定季节+时间窗内，查阅过该学科的去重玩家数 / 同期有任意查阅
 * 记录的去重玩家总数 × 100。
 * @param {string} subjectId  学科 id（如 'botany'）
 * @param {string|null} [season] 'spring'|'summer'|'autumn'|'winter'；null/undefined 不过滤季节
 * @param {number} [windowMs]    滑窗，默认 7 天
 * @returns {number} 0-100；样本不足（分子 < 3）或分母为 0 返回 0
 */
function knowledgeViewConsensus(subjectId, season, windowMs) {
  const cutoff = Date.now() - _window(windowMs);
  const views = (_loadKnowledge().views) || [];

  const hit = new Set();   // 查阅过 subjectId 的去重玩家
  const all = new Set();   // 窗内（+季节过滤后）有任意查阅记录的去重玩家
  for (const v of views) {
    if (!v || typeof v.at !== 'number' || v.at <= cutoff) continue;
    if (season != null && _seasonOf(v.at) !== season) continue;
    if (!v.playerId) continue;
    all.add(v.playerId);
    if (v.subjectId === subjectId) hit.add(v.playerId);
  }

  if (hit.size < MIN_SAMPLE) return 0;
  if (all.size === 0) return 0;
  return clamp0100(hit.size / all.size * 100);
}

/**
 * 行为共识率：按 (action, season, region) 分组，做过该动作的去重玩家数 /
 * 同季节同区域窗内所有行为记录的去重玩家总数 × 100。
 * @param {string} action    动作名（如 'gather'）
 * @param {string|null} [season]  null/undefined 不过滤季节
 * @param {string|null} [region]  null/undefined 不过滤区域
 * @param {number} [windowMs]     滑窗，默认 7 天
 * @param {{unit?:string}} [opts] D1 扩展：opts.unit 给定时只统计该文明单元（ctx.unit）的记录
 * @returns {number} 0-100；样本不足或分母为 0 返回 0
 */
function actionConsensus(action, season, region, windowMs, opts) {
  const cutoff = Date.now() - _window(windowMs);
  const entries = (_loadBehavior().entries) || [];
  const unit = (opts && typeof opts.unit === 'string') ? opts.unit : null;

  const hit = new Set();   // 做过该 action 的去重玩家
  const all = new Set();   // 窗内（+季节/区域/单元过滤后）有任意行为记录的去重玩家
  for (const e of entries) {
    if (!e || typeof e.ts !== 'number' || e.ts <= cutoff) continue;
    const ctx = e.ctx || {};
    if (season != null && ctx.season !== season) continue;
    if (region != null && ctx.region !== region) continue;
    if (unit != null && ctx.unit !== unit) continue;
    if (!e.pid) continue;
    all.add(e.pid);
    if (e.action === action) hit.add(e.pid);
  }

  if (hit.size < MIN_SAMPLE) return 0;
  if (all.size === 0) return 0;
  return clamp0100(hit.size / all.size * 100);
}

/**
 * D1 · 文明单元级行为共识：只统计指定文明单元（ctx.unit）内的记录。
 * 与 actionConsensus 同算法，只是分组键钉在 unit 上（区域不过滤——单元本身就是群体边界）。
 * @param {string} unitId   文明单元 id（对应 L0 ctx.unit；缺省 'default'）
 * @param {string} action   规范动作名
 * @param {string|null} [season]
 * @param {number} [windowMs]
 * @returns {number} 0-100
 */
function unitActionConsensus(unitId, action, season, windowMs) {
  const u = (typeof unitId === 'string' && unitId.trim()) ? unitId.trim() : 'default';
  return actionConsensus(action, season, null, windowMs, { unit: u });
}

/**
 * D1 · 文明单元群体信号汇总：返回该单元窗内每个规范动作的共识率 map。
 *   { [action]: 0-100 } —— 样本不足的动作不出现在 map 里（≈0）。
 * 这是"某文明单元此刻大家都在做什么"的群体信号输出，供 B3+ 神经元调度按单元读取。
 * @param {string} unitId
 * @param {string|null} [season]
 * @param {number} [windowMs]
 * @returns {Object<string, number>}
 */
function unitGroupConsensus(unitId, season, windowMs) {
  const u = (typeof unitId === 'string' && unitId.trim()) ? unitId.trim() : 'default';
  const cutoff = Date.now() - _window(windowMs);
  const entries = (_loadBehavior().entries) || [];

  const byActionHit = new Map();  // action -> Set(pid)
  const all = new Set();          // 该单元窗内有任意行为的去重玩家
  for (const e of entries) {
    if (!e || typeof e.ts !== 'number' || e.ts <= cutoff) continue;
    const ctx = e.ctx || {};
    if (ctx.unit !== u) continue;
    if (season != null && ctx.season !== season) continue;
    if (!e.pid) continue;
    all.add(e.pid);
    if (!byActionHit.has(e.action)) byActionHit.set(e.action, new Set());
    byActionHit.get(e.action).add(e.pid);
  }

  const out = {};
  if (all.size === 0) return out;
  for (const [action, hit] of byActionHit) {
    if (hit.size < MIN_SAMPLE) continue;   // 样本不足不产出信号
    out[action] = clamp0100(hit.size / all.size * 100);
  }
  return out;
}

/**
 * 生态知识查阅群体共识（D1 ecology_consensus 神经元数据源 GROUP_ECOLOGY_CONSENSUS）。
 * 复用通用 actionConsensus：窗内做过 'knowledge_seek_ecology' 的去重玩家 / 窗内有任意
 * 行为记录的去重玩家 × 100。样本不足（分子 < MIN_SAMPLE）或分母为 0 → 0。
 * @param {string|null} [season]  null/undefined 不过滤季节
 * @param {number} [windowMs]    滑窗，默认 7 天
 * @returns {number} 0-100
 */
function ecologySeekConsensus(season, windowMs) {
  return actionConsensus('knowledge_seek_ecology', season, null, windowMs);
}

/**
 * 聚合信号接口（供 B3 神经元调度消费）。
 *   consensusBotany    —— botany 学科查阅共识（既有试点）；
 *   consensusEcology   —— 生态知识查阅群体共识（D1 ecology_consensus 的 GROUP_ECOLOGY_CONSENSUS）；
 *   unitGroup          —— D1：传入 ctx.unit 时附带该文明单元的群体动作信号 map（{action:0-100}）。
 * @param {string} playerId  本期保留但不使用（共识是群体级，不做个性化）
 * @param {{season?: string, unit?: string}} ctx  至少可含 {season}；D1 可含 {unit}
 */
function getConsensusSignals(playerId, ctx) {
  const c = ctx || {};
  const out = {
    consensusBotany: knowledgeViewConsensus('botany', c.season),
    consensusEcology: ecologySeekConsensus(c.season)
  };
  // D1 单元级群体信号：仅在显式给出 unit 时附带（不给则与旧版返回形状完全一致）
  if (typeof c.unit === 'string' && c.unit.trim()) {
    out.unitGroup = unitGroupConsensus(c.unit.trim(), c.season);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 测试钩子（_verify 专用；线上不会被调用）
// ---------------------------------------------------------------------------
function _setKnowledgeData(obj) { _knowledgeOverride = obj; }
function _setBehaviorData(obj) { _behaviorOverride = obj; }
function _reset() {
  _knowledgeOverride = null;
  _behaviorOverride = null;
}

module.exports = {
  knowledgeViewConsensus,
  actionConsensus,
  ecologySeekConsensus,
  unitActionConsensus,
  unitGroupConsensus,
  getConsensusSignals,
  DEFAULT_WINDOW_MS,
  _internals: { _reset, _setKnowledgeData, _setBehaviorData, _seasonOf }
};
