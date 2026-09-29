// knowledge.js — 统一知识层（C1 · 知识项与载体集合模型）
// ============================================================================
// 【定位】把「猛犸象群的陷阱记忆 / 部落 L4 知识库 / 文明对抗情报」收敛为**同一机制**：
//   知识的 产生 → 存储 → 传播 → 灭失。设计源：docs/19 §四（四阶段 + 两大灭失条件）；
//   任务依据：docs/29 C1。本模块是**纯模型层**——不知道世界长什么样、不知道载体是谁，
//   只认弱引用 { kind, id }；谁来产生/传播/宣告载体死亡，由 C2（象群/部落/情报）注入调用。
//
// ---------------------------------------------------------------------------
// 【铁律 4 · 知识私有，死亡即失】
//   carriers 只是**弱引用集合**：本模块不拥有载体、不替任何载体"继承"知识。
//   载体死亡 ⇒ 调用方调 onCarrierDead(ref) 摘挂；最后一个载体没了 ⇒ 知识灭失。
//   ⛔ 本模块**永不**因为"同一 topic"把知识复制给新载体——那是传播，必须由事件驱动。
//
// 【两大灭失条件（docs/19 §4.2）】
//   ① 载体全灭：onCarrierDead 把 carriers 摘空 ⇒ 该知识项标记 extinct（从此 have/query 不可见）。
//      墓碑留在文件里可审计（listExtinct），但**任何读接口都看不到它**——不是"存档里还有一份"。
//   ② 从未被发现：emit 时 carriers 为空（或根本没人调过 emit）⇒ **知识项根本不存在**。
//      这就是负例：一处没人见过的陷阱，query 它的 topic 永远是 null。
//
// 【§1.8 布景不是角色】
//   本模块不 require world（防成环；依赖由调用方注入）； carriers 只是字符串键，
//   从不当作活角色推进生命周期——不进 state.players、不会饿、不会被打、不落角色档。
//
// 【落盘纪律（docs/27 §3.4）】只走 persist（store.js 别名）；文件 .data/world/knowledge.json；
//   导出 save() ⇒ 已加进 index.js 的 flushAllState()。
//
// 【定时器纪律（docs/27 §3.5）】本模块**不裸起任何周期定时器**：传播到期（latencyMs）
//   由公开入口惰性结算（settle(nowMs)），C2 接入后由其 tick 顺手推一下即可。
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const FILE = path.join(WORLD_DIR, 'knowledge.json');

// ---------------------------------------------------------------------------
// 知识项类别（docs/19 §4.4 四类；C2 可继续扩展，payload 是黑盒）
// ---------------------------------------------------------------------------
const KIND = Object.freeze({
  TRAP_LOCATION: 'trap_location',   // 陷阱位置（象群 danger 记忆 / 人类猎点）
  THREAT_WARNING: 'threat_warning', // 威胁预警（人类/敌部活动暴露）
  PREY_ROUTE: 'prey_route',         // 猎物迁徙路线
  ENEMY_HABIT: 'enemy_habit',       // 敌人/猎物习性（文明对抗情报条目；A3 战役结算自动产生）
  LORE_SUBJECT: 'lore_subject'      // L4 显式学问条目（部落知识库十一门学科；C2 接入 workshop）
});

// 传播方式（范围，参数化；本模块记录并上报，具体"谁在邻域"由调用方给出候选名单）
//   within_group = 群内警告（象群：短距离、事件触发）
//   contact       = 当面口耳（部落：在场教学）
//   cultural      = 文化级共享（代际教学/情报网络，C2/C3 用）
const SCOPE = Object.freeze({
  WITHIN_GROUP: 'within_group',
  CONTACT: 'contact',
  CULTURAL: 'cultural'
});

// 触发条件（记录在 item 上，供 C2/A3 决定"什么时候该调 transmit"；本模块不替世界做决定）
const TRIGGER = Object.freeze({
  EVENT_SEEN: 'event_seen',   // 目睹事件即传（象群警告）
  TIME_PASSES: 'time_passes', // 共处一段时间自然学会
  TEACHING: 'teaching'        // 被教（代际/长者）
});

const DEFAULT_PROPAGATION = Object.freeze({
  scope: SCOPE.WITHIN_GROUP,
  latencyMs: 0,      // 速度：从"开始传"到"学会"的真实时长（测试用大 dt 快进）
  trigger: TRIGGER.EVENT_SEEN
});

// ---------------------------------------------------------------------------
// 内存态：kid -> item
// ---------------------------------------------------------------------------
let items = {};
let seq = 0;

// 时钟：所有公开入口收到 nowMs 就把"模块当前时刻"推进到它；
// 未传 nowMs 的惰性 settle（have/query）就拿这个时刻——
// ⭐ 这样测试用固定 T0 快进时，pending 不会被墙钟（Date.now ≈ 2026）一口气结清。
let clockNow = 0;

function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

/** 载体引用归一化：{ kind, id } -> 'herd:mammoth-1'。非法入参 -> null。 */
function carrierKey(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const kind = String(ref.kind || '').trim();
  const id = String(ref.id || '').trim();
  if (!kind || !id) return null;
  return kind + ':' + id;
}

/** 反向解 key -> { kind, id } */
function splitKey(key) {
  const i = String(key).indexOf(':');
  if (i <= 0) return null;
  return { kind: key.slice(0, i), id: key.slice(i + 1) };
}

function nowOf(nowMs) {
  const n = Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now();
  if (n > clockNow) clockNow = n;
  return n;
}

/** 惰性结算用的"当前时刻"：测试注入过 ⇒ 跟着注入时钟走；否则墙钟。 */
function settleNow() {
  return clockNow > 0 ? clockNow : Date.now();
}

function makeKid(nowMs) {
  seq += 1;
  return 'ki_' + nowOf(nowMs).toString(36) + '_' + seq.toString(36);
}

// ---------------------------------------------------------------------------
// 传播到期结算（惰性：任何公开入口都会顺手调一次）
// ---------------------------------------------------------------------------

/**
 * 把到期的 pending 传播者转成正式 carrier。
 * @returns {Array<{kid:string, ref:{kind:string,id:string}}>} 本轮"学会"的清单
 */
function settle(nowMs) {
  const now = Number.isFinite(nowMs) && nowMs > 0 ? nowOf(nowMs) : settleNow();
  const learned = [];
  for (const kid of Object.keys(items)) {
    const it = items[kid];
    if (it.extinct || !Array.isArray(it.pending) || !it.pending.length) continue;
    const stillPending = [];
    for (const p of it.pending) {
      if (p.dueAt <= now) {
        if (!it.carriers[p.refKey]) {
          it.carriers[p.refKey] = { knownAt: now, via: p.via || 'propagation' };
          learned.push({ kid, ref: splitKey(p.refKey) });
        }
      } else {
        stillPending.push(p);
      }
    }
    it.pending = stillPending;
    it.lastTouchedAt = now;
  }
  return learned;
}

// ---------------------------------------------------------------------------
// ① 产生：事件被观察（至少一个载体才算"被发现"）
// ---------------------------------------------------------------------------

/**
 * 产生一个知识项。
 * @param {object} opts
 * @param {string} opts.kind          KIND 之一
 * @param {string} opts.topic          语义键（如 'trap:1200,800'），同 kind+topic 幂等合并
 * @param {object} [opts.payload]      黑盒（坐标/描述…），C2 自由放
 * @param {Array<{kind:string,id:string}>} [opts.carriers]  首批载体；**空/缺省 ⇒ 返回 null（从未被发现）**
 * @param {object} [opts.propagation]  传播参数（scope/latencyMs/trigger），缺省 within_group
 * @param {number} [opts.nowMs]
 * @returns {object|null} 知识项；无载体 ⇒ null
 */
function emit({ kind, topic, payload, carriers, propagation, nowMs } = {}) {
  const now = nowOf(nowMs);
  settle(now);
  const k = String(kind || '').trim();
  const t = String(topic || '').trim();
  if (!k || !t) return null;

  // 归一化首批载体；**一个都没有 = 从未被发现 = 不创建**（docs/19 §4.2 条件②）
  const keys = [];
  const seen = new Set();
  for (const ref of (carriers || [])) {
    const key = carrierKey(ref);
    if (key && !seen.has(key)) { seen.add(key); keys.push(key); }
  }
  if (!keys.length) return null;

  // 同 kind+topic 已有活跃项 ⇒ 幂等合并（另一群也发现了同一处坑），传播参数沿用先立者
  const existing = findActive(k, t);
  if (existing) {
    for (const key of keys) {
      if (!existing.carriers[key]) existing.carriers[key] = { knownAt: now, via: 'rediscovery' };
    }
    existing.lastTouchedAt = now;
    return publicShape(existing);
  }

  const kid = makeKid(now);
  const carriersMap = {};
  for (const key of keys) carriersMap[key] = { knownAt: now, via: 'discovery' };
  items[kid] = {
    kid, kind: k, topic: t,
    payload: payload && typeof payload === 'object' ? payload : {},
    createdAt: now, lastTouchedAt: now,
    carriers: carriersMap,
    pending: [],
    propagation: Object.assign({}, DEFAULT_PROPAGATION, propagation || {}),
    extinct: false, extinctReason: null, extinctAt: null
  };
  return publicShape(items[kid]);
}

function findActive(kind, topic) {
  for (const kid of Object.keys(items)) {
    const it = items[kid];
    if (!it.extinct && it.kind === kind && it.topic === topic) return it;
  }
  return null;
}

// ---------------------------------------------------------------------------
// ② 存储 / ③ 传播
// ---------------------------------------------------------------------------

/**
 * 单个载体直接"学会"（亲自发现 / 被教）。重复学习幂等。
 * @returns {boolean} 是否真的新挂上
 */
function learn(kid, ref, { nowMs, via } = {}) {
  const now = nowOf(nowMs);
  settle(now);
  const it = items[kid];
  const key = carrierKey(ref);
  if (!it || it.extinct || !key) return false;
  if (it.carriers[key]) return false;
  it.carriers[key] = { knownAt: now, via: via || 'learn' };
  // 顺带把可能存在的同 key 待传播项摘掉（已经学会了）
  it.pending = it.pending.filter(p => p.refKey !== key);
  it.lastTouchedAt = now;
  return true;
}

/**
 * 传播：fromRef 把知识带给候选载体们。候选名单由调用方按 scope 自行圈定
 * （本模块不知道世界几何——"谁在附近"是 C2 的事）。
 * @param {string} kid
 * @param {{kind:string,id:string}} fromRef
 * @param {Array<{kind:string,id:string}>} candidates
 * @param {object} [opts] { nowMs }
 * @returns {{scheduled:number, immediate:number}} 排进 pending 的 / latencyMs=0 当场学会的
 */
function transmit(kid, fromRef, candidates, { nowMs } = {}) {
  const now = nowOf(nowMs);
  settle(now);
  const it = items[kid];
  const out = { scheduled: 0, immediate: 0 };
  if (!it || it.extinct) return out;
  const fromKey = carrierKey(fromRef);
  if (fromKey && !it.carriers[fromKey]) return out; // 自己都不会，教不了人

  const latency = Math.max(0, Number(it.propagation.latencyMs) || 0);
  for (const ref of (candidates || [])) {
    const key = carrierKey(ref);
    if (!key || key === fromKey) continue;
    if (it.carriers[key]) continue;                       // 早会了
    if (it.pending.some(p => p.refKey === key)) continue; // 已经在传
    if (latency <= 0) {
      it.carriers[key] = { knownAt: now, via: fromKey ? 'taught_by:' + fromKey : 'propagation' };
      out.immediate += 1;
    } else {
      it.pending.push({ refKey: key, dueAt: now + latency, via: fromKey ? 'taught_by:' + fromKey : 'propagation' });
      out.scheduled += 1;
    }
  }
  it.lastTouchedAt = now;
  return out;
}

// ---------------------------------------------------------------------------
// ④ 灭失
// ---------------------------------------------------------------------------

/**
 * 宣告一个载体死亡（兽群全灭 / 角色死 / 单元覆灭）。
 * 摘掉它在所有知识项上的挂记（含 pending）；某载体集合因此摘空 ⇒ 该知识项灭失。
 * @returns {{extinct: string[]}} 本轮因"载体全灭"而灭失的 kid 清单
 */
function onCarrierDead(ref) {
  const key = carrierKey(ref);
  const extinctKids = [];
  if (!key) return { extinct: extinctKids };
  for (const kid of Object.keys(items)) {
    const it = items[kid];
    if (it.extinct) continue;
    let touched = false;
    if (it.carriers[key]) { delete it.carriers[key]; touched = true; }
    if (Array.isArray(it.pending) && it.pending.some(p => p.refKey === key)) {
      it.pending = it.pending.filter(p => p.refKey !== key);
      touched = true;
    }
    if (!touched) continue;
    it.lastTouchedAt = Date.now();
    // ★ 载体全灭 = 知识消失（铁律 4：死亡即失，不继承给任何新载体）
    if (Object.keys(it.carriers).length === 0) {
      it.extinct = true;
      it.extinctReason = 'all_carriers_dead';
      it.extinctAt = it.lastTouchedAt;
      extinctKids.push(kid);
    }
  }
  return { extinct: extinctKids };
}

// ---------------------------------------------------------------------------
// 读（C3 神经元 / C2 接入点）
// ---------------------------------------------------------------------------

function publicShape(it) {
  // 给上层（C3 神经元/后台）的形状：黑盒 payload + 传播参数；不暴露 pending 内部结构
  return {
    kid: it.kid, kind: it.kind, topic: it.topic, payload: it.payload,
    propagation: it.propagation,
    carriers: Object.keys(it.carriers).map(splitKey),
    pendingCount: Array.isArray(it.pending) ? it.pending.length : 0,
    carrierCount: Object.keys(it.carriers).length
  };
}

/**
 * 某载体**知道**的活跃知识（C3 反哺行为的入口：有陷阱知识 → 绕行念头）。
 * extinct 项一律不返回。
 * @param {{kind:string,id:string}} ref
 * @param {{kind?:string}} [filter]
 */
function have(ref, filter) {
  const key = carrierKey(ref);
  if (!key) return [];
  settle();
  const out = [];
  for (const kid of Object.keys(items)) {
    const it = items[kid];
    if (it.extinct) continue;
    if (!it.carriers[key]) continue;
    if (filter && filter.kind && it.kind !== filter.kind) continue;
    out.push(publicShape(it));
  }
  return out;
}

/** 按 kind+topic 查活跃知识项（未暴露 ⇒ 永远查不到 = "从未被发现"负例）。返回只读视图。 */
function query({ kind, topic } = {}) {
  settle();
  const it = findActive(String(kind || ''), String(topic || ''));
  return it ? publicShape(it) : null;
}

/** 某知识项现存的活跃载体列表（调试/审计用）。 */
function carriersOf(kid) {
  const it = items[kid];
  if (!it) return [];
  return Object.keys(it.carriers).map(splitKey);
}

function isExtinct(kid) { return !!(items[kid] && items[kid].extinct); }

/** 灭失墓碑清单（仅审计/运维可见；任何玩法读接口都不走这里）。 */
function listExtinct() {
  return Object.keys(items)
    .filter(k => items[k].extinct)
    .map(k => ({ kid: k, kind: items[k].kind, topic: items[k].topic,
      extinctReason: items[k].extinctReason, extinctAt: items[k].extinctAt }));
}

/** 活跃知识项数量（健康检查/后台用；⚪ 不下发给玩家）。 */
function activeCount() {
  let n = 0;
  for (const k of Object.keys(items)) if (!items[k].extinct) n++;
  return n;
}

// ---------------------------------------------------------------------------
// 落盘（走 persist；加进 index.js 的 flushAllState）
// ---------------------------------------------------------------------------

function load() {
  items = {};
  if (!fs.existsSync(FILE)) return;
  try {
    const data = persist.readJson(FILE, '[knowledge] 统一知识层');
    if (data && data.items && typeof data.items === 'object') {
      for (const kid of Object.keys(data.items)) {
        const it = data.items[kid];
        if (!it || typeof it !== 'object' || !it.kid) continue;
        if (!it.carriers || typeof it.carriers !== 'object') it.carriers = {};
        if (!Array.isArray(it.pending)) it.pending = [];
        if (!it.propagation || typeof it.propagation !== 'object') it.propagation = Object.assign({}, DEFAULT_PROPAGATION);
        items[kid] = it;
      }
    }
  } catch (e) {
    console.error('[knowledge] 统一知识层加载失败：', e.message);
  }
}

function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(FILE, { savedAt: Date.now(), items }, '[knowledge] 统一知识层');
  } catch (e) {
    console.error('[knowledge] 统一知识层落盘失败：', e.message);
  }
}

module.exports = {
  KIND, SCOPE, TRIGGER, DEFAULT_PROPAGATION,
  FILE,
  // 四阶段
  emit, learn, transmit, settle, onCarrierDead,
  // 读（C2/C3 接入点）
  have, query, carriersOf, isExtinct, listExtinct, activeCount,
  // 落盘
  load, save
};
