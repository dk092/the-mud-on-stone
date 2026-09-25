'use strict';
// behavior-correction.js — L4 知识校正层（教科书编辑室）
// ---------------------------------------------------------------------------
// 定位（见 docs/03-神经中间件/L4-校正机制详细设计-2026-09-25.md）：
//   L4 是这个系统的"教科书编辑室"。它**不改任何玩家行为，也不改任何神经元权重**；
//   只做三件事——拿证据三档的知识当基线、拿 L3 吐上来的群体共识率对照，
//   然后写一份"对齐 / 偏离"的校正日志（correction-log.json），留给离线训练
//   （T2/T3）去决定将来怎么调权重。
//
// 铁律（贯穿本文件）：
//   1. ★在线只采集、只比对、只记日志，**永不在线修改神经元权重**。
//      本文件不 import neuron 引擎的任何写权重接口；输出物只有 correction-log.json。
//   2. ★C2 偏离标记**只记录、不纠正**——不弹警告、不扣属性、不锁操作、不调神经元。
//      原始人可以集体相信错的事，那是真实进化史；代价由 L1/L2 自然给出。
//   3. ★C4 零裸数：本模块不产生任何玩家可见文案；consensusRate / 权重只活在服务端 JSON 日志里。
//
// 证据三档（与 docs/14 学科文档中的【直证】【有据】【推演】标注一一对应）：
//   · direct    —— 考古/文献/天文硬事实，校正基准硬事实；
//   · supported —— 有支撑但存疑，软参考，允许游戏内合理偏差；
//   · inferred  —— 作者自洽推演，**最高权威**（作者主权：游戏内以作者推演为准，
//                  不因考古异说而改）。
//
// 落盘：走 store.writeJsonAtomic（全项目唯一落盘入口）。文件形状
//   {version:1, updatedAt, entries:[...]}，滚动窗口 CAP 条（新的顶掉最旧的）。

const path = require('path');
const fs = require('fs');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const CONFIG = require('./config');

// ---------------------------------------------------------------------------
// 证据三档枚举与校正权重（B4 落码；权重只用于"校正信号的置信度"，绝不反向乘进神经元权重）
// ---------------------------------------------------------------------------

/** 证据三档枚举：与 docs/14 学科文档中的【直证】【有据】【推演】标注一一对应。 */
const EVIDENCE_TIERS = Object.freeze({
  DIRECT:    'direct',
  SUPPORTED: 'supported',
  INFERRED:  'inferred'
});

/**
 * 校正基准权重。
 * 【为什么 inferred 权重最高（1.2）】：作者主权——游戏内以作者推演为准，
 *   当玩家共识与推演背离时，偏离标记的"分量"最重，离线训练时优先参考。
 *   direct（1.0）是硬事实基线；supported（0.6）只是软参考，允许偏差。
 *   注意：这个权重只用于"校正信号的置信度"，**绝不**反向乘进神经元权重。
 */
const TIER_WEIGHT = Object.freeze({
  direct:    1.0,
  supported: 0.6,
  inferred:  1.2
});

const CAP = 5000;                 // 滚动窗口上限（与 workshop KNOWLEDGE_VIEW_CAP 同容量）
const FILE_PATH = path.join(dataRoot(), 'world', 'correction-log.json');

// 写盘前确保 world/ 目录存在（沙箱 / 全新部署时目录可能还没建）
try { fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true }); } catch {}

let _state = null;                // 内存中的解析态；惰性加载

/** 读盘（缺失/损坏 → 空壳）。模块加载期不读，首次写入/读取时才读。 */
function state() {
  if (_state) return _state;
  const raw = persist.readJson(FILE_PATH, '[correction-log] 校正日志');
  if (raw && Array.isArray(raw.entries)) {
    _state = { version: 1, updatedAt: raw.updatedAt || 0, entries: raw.entries };
  } else {
    _state = { version: 1, updatedAt: 0, entries: [] };
  }
  return _state;
}

/** 追加一条记录（内存 + 同步落盘），负责滚动窗口截断。 */
function append(entry) {
  const s = state();
  s.entries.push(entry);
  if (s.entries.length > CAP) s.entries = s.entries.slice(-CAP);
  s.updatedAt = entry.ts;
  persist.writeJsonAtomic(FILE_PATH, s, '[correction-log] 校正日志');
  return entry;
}

// ---------------------------------------------------------------------------
// D2 闭环扩展（2026-09-25）：校正结论按文明单元聚合 → 范式包微调 / 运营决策输入
// ---------------------------------------------------------------------------
// ★铁律不变：聚合报告**只读校正日志**，不在线改神经元权重、不写任何神经元状态；
//   它只是把"这一族人在哪些事上对齐/偏离教科书"算成一份给离线训练（T2/T3）
//   与运营后台看的账本。单位字段 `unit` 与 L0 behavior-log 的 ctx.unit 同源（缺省 'default'）。

const DEFAULT_UNIT = 'default';

/** 把文明单元 id 归一化成字符串键；空/缺省 → 'default'（与 L0 ctx.unit 同尺）。 */
function normalizeUnit(unit) {
  if (typeof unit === 'string' && unit.trim()) return unit.trim();
  return DEFAULT_UNIT;
}

// ---------------------------------------------------------------------------
// C1 认知对齐（正反馈信号）—— 只写日志，不改权重
// ---------------------------------------------------------------------------

/**
 * C1 认知对齐：记录一条"玩家认知与教科书/作者推演对齐"的正反馈信号。
 * ★铁律：这里不调用任何 neuron 权重写入接口，不调 dendrites 加权；只写校正日志，
 *   供离线 T2/T3 训练使用。
 *
 * @param {string} playerId     玩家 id
 * @param {string} subjectId    学科 id（physics/math/.../medicine，与 KNOWLEDGE_SUBJECTS 同源）
 * @param {string} action       对齐行为键（如 'knowledge_view'）
 * @param {string} [evidenceTier] 证据档（direct/supported/inferred），默认 'inferred'
 * @param {{unit?:string}} [opts]  D2：可选 { unit } 文明单元 id（缺省 'default'）
 * @returns {{ok:true}}
 */
function markAligned(playerId, subjectId, action, evidenceTier, opts) {
  const entry = {
    ts: Date.now(),
    type: 'aligned',
    playerId: playerId == null ? null : String(playerId),
    subjectId: subjectId == null ? null : String(subjectId),
    action: String(action || 'unknown'),
    evidenceTier: evidenceTier || EVIDENCE_TIERS.INFERRED
  };
  const unit = (opts && typeof opts.unit === 'string') ? opts.unit : null;
  if (unit != null) entry.unit = normalizeUnit(unit);
  append(entry);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// C2 偏离标记（只记录，不纠正）—— 本模块最核心的设计立场
// ---------------------------------------------------------------------------

/**
 * C2 偏离标记：记录"玩家群体在某件事上长期与教科书说的不一样"。
 * ★铁律：只记录、不纠正——不弹警告、不扣属性、不锁操作、不调神经元。
 *   错误共识本身就是进化素材；系统抢在玩家前面"纠正"，等于剥夺了
 *   "集体犯错 → 集体承担后果 → 集体学会"这条最真实的演化链。
 *
 * @param {string} action            偏离行为键（即 actionKey）
 * @param {object} [context]         情境指纹（如 {season, terrain}）
 * @param {number} consensusRate     群体实际共识（0–1，裸数，仅服务端日志可见）
 * @param {number} knowledgeBaseline 教科书/作者推演基线（0–1）
 * @param {string} evidenceTier      证据档（direct/supported/inferred）
 * @param {'above'|'below'} deviationDirection  偏离方向：above=共识高于基线 / below=低于基线
 * @param {{unit?:string}} [opts]    D2：可选 { unit } 文明单元 id（缺省 'default'）
 * @returns {{ok:true}}
 */
function markDeviation(action, context, consensusRate, knowledgeBaseline, evidenceTier, deviationDirection, opts) {
  const entry = {
    ts: Date.now(),
    type: 'deviation',
    action: String(action || 'unknown'),
    context: (context && typeof context === 'object') ? context : null,
    consensusRate: (typeof consensusRate === 'number') ? consensusRate : null,
    knowledgeBaseline: (typeof knowledgeBaseline === 'number') ? knowledgeBaseline : null,
    evidenceTier: evidenceTier || EVIDENCE_TIERS.INFERRED,
    deviationDirection: (deviationDirection === 'above' || deviationDirection === 'below')
      ? deviationDirection : 'below'
  };
  const unit = (opts && typeof opts.unit === 'string') ? opts.unit : null;
  if (unit != null) entry.unit = normalizeUnit(unit);
  append(entry);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// C3 时代门禁（eraGate，零新代码——复用既有 CONFIG.eraUnlocked）
// ---------------------------------------------------------------------------

/**
 * C3 时代门禁：某条知识/行为在当前文明阶段是否"存在于这个时代"。
 * ★本函数**只包装** CONFIG.eraUnlocked 的调用，不重新实现门禁逻辑——
 *   eraGate 的关门判据在 server/neuron/core.js（dormant 判据）统一维护。
 *   eraGate 为 null/undefined 时视为无门禁（恒解锁）。
 *
 * @param {number|null|undefined} eraGate 该事实所需的文明阶段
 * @returns {boolean} true=该时代已有此念头；false=时代未到，念头不存在
 */
function checkEraGate(eraGate) {
  if (eraGate == null) return true;     // 无门禁
  try {
    return !!CONFIG.eraUnlocked(eraGate);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 读取
// ---------------------------------------------------------------------------

/** 返回校正日志全部内容（内存态引用；调用方请只读）。 */
function readCorrectionLog() {
  return state();
}

// ---------------------------------------------------------------------------
// D2 闭环：按文明单元聚合校正结论（范式包微调 / 运营决策输入；只读日志）
// ---------------------------------------------------------------------------

/**
 * 把单条校正记录归到所属文明单元。
 * 带了显式 entry.unit 就用它；历史/无单位记录一律归 'default'（与 L0 ctx.unit 同尺）。
 */
function unitOfEntry(e) {
  return normalizeUnit(e && e.unit);
}

/**
 * D2 · 单文明单元校正报告：把 correction-log 里属于该单元的记录聚合成一份账本。
 * 这是"闭环反馈"的在线出口——离线训练（T2/T3）与运营后台据此判断
 * "这一族人在哪些学科/行为上对齐教科书、在哪些事上长期偏离"，
 * 进而决定范式包微调方向与运营动作；★全程不回写神经元权重。
 *
 * @param {string} unitId 文明单元 id（缺省 'default'）
 * @param {number} [recentLimit=10] 报告尾部保留的最近偏离条数
 * @returns {{
 *   unit:string, total:number, aligned:number, deviation:number,
 *   byAction:Object<string,{aligned:number,deviation:number}>,
 *   byTier:{direct:number,supported:number,inferred:number},
 *   deviationDir:{above:number,below:number},
 *   recent:Array<object>, updatedAt:number
 * }}
 */
function unitReport(unitId, recentLimit) {
  const u = normalizeUnit(unitId);
  const limit = (typeof recentLimit === 'number' && recentLimit > 0)
    ? Math.min(200, Math.floor(recentLimit)) : 10;
  const s = state();
  const rep = {
    unit: u,
    total: 0, aligned: 0, deviation: 0,
    byAction: {},
    byTier: { direct: 0, supported: 0, inferred: 0 },
    deviationDir: { above: 0, below: 0 },
    recent: [],
    updatedAt: s.updatedAt || 0
  };
  for (const e of s.entries) {
    if (!e || unitOfEntry(e) !== u) continue;
    rep.total += 1;
    const action = String(e.action || 'unknown');
    if (!rep.byAction[action]) rep.byAction[action] = { aligned: 0, deviation: 0 };
    const tier = (e.evidenceTier && rep.byTier[e.evidenceTier] !== undefined)
      ? e.evidenceTier : EVIDENCE_TIERS.INFERRED;
    if (e.type === 'aligned') {
      rep.aligned += 1;
      rep.byAction[action].aligned += 1;
      rep.byTier[tier] += 1;
    } else if (e.type === 'deviation') {
      rep.deviation += 1;
      rep.byAction[action].deviation += 1;
      rep.byTier[tier] += 1;
      if (e.deviationDirection === 'above' || e.deviationDirection === 'below') {
        rep.deviationDir[e.deviationDirection] += 1;
      }
    }
  }
  // 最近偏离（只取 deviation，时间倒序——日志本身是时间正序，从尾往前挑）
  const dev = [];
  for (let i = s.entries.length - 1; i >= 0 && dev.length < limit; i--) {
    const e = s.entries[i];
    if (e && e.type === 'deviation' && unitOfEntry(e) === u) dev.push(e);
  }
  rep.recent = dev;
  return rep;
}

/**
 * D2 · 全文明单元校正报告：把日志里出现过的每个 unit 各算一份 unitReport。
 * 供运营后台"校正"面板一次性铺开所有单元。
 * @returns {Object<string, ReturnType<unitReport>>}
 */
function unitReports() {
  const s = state();
  const units = new Set([DEFAULT_UNIT]);
  for (const e of s.entries) units.add(unitOfEntry(e));
  const out = {};
  for (const u of units) out[u] = unitReport(u);
  return out;
}

// ---------------------------------------------------------------------------
// 测试钩子
// ---------------------------------------------------------------------------
function _reset() {
  _state = null;
  try { fs.unlinkSync(FILE_PATH); } catch {}
}

module.exports = {
  EVIDENCE_TIERS,
  TIER_WEIGHT,
  markAligned,
  markDeviation,
  checkEraGate,
  readCorrectionLog,
  unitReport,
  unitReports,
  CAP,
  DEFAULT_UNIT,
  _internals: { _reset, _filePath: FILE_PATH, normalizeUnit, unitOfEntry }
};
