'use strict';
// ======================================================================
// server/sharding.js —— 同服区域分片注册表与片间事件路由（B2 · 方案 X 工程底座）
// ----------------------------------------------------------------------
// 【为什么要有它】docs/19 §五的并行策略结论：
//   · 运营服务器单进程即可承载；
//   · 分片前提是"世界可分区、片间交互少"；
//   · 跨片交互最密集的场景（大型狩猎 / 军事冲突）不做静态硬切，
//     而是**按战役临时合并相关片**，结束后还原。
//   本模块就是这个底座：世界按区域登记成若干"片"，片间事件默认不出片；
//   战役运行时（battleRuntime · A1）启动时调 prepareBattleMerge() 拿到
//   spec.shards 钩子，把相关片临时并成一个运行单元，结算后自动拆回。
//
// 【铁律 2/4：分片是性能手段，不是世界分裂】
//   ⛔ 本模块**不搬移任何世界状态**——玩家、兽群、资源、尸体仍各归其模块、
//   仍在同一份共享世界里。注册表只回答三件事：
//     1. 某坐标落在哪片（shardAt / shardsNear）；
//     2. 某事件该投递给谁（on / emit，片间默认不互通）；
//     3. 某片此刻是否被一场战役临时并走了（mergeOf / listMerges）。
//   未来要做"按片错峰 tick"时，消费方读这份注册表来圈定范围；
//   在那之前，它是一具接口齐全、行为零副作用的骨架。
//
// 【开关】config.sharding.enabled（默认 false）：
//   · false（现状）：世界 = 单片 'world'。shardAt 恒返 'world'；
//     prepareBattleMerge 返回空钩子（onMerge/onRestore 为 null）——
//     与 battleRuntime 今天"没有 spec.shards"时的行为**完全一致**。
//   · true：按 config.sharding.regions 划分（缺省 2×2 网格），事件按片路由。
//
// 【持久化边界】本模块**不落盘、不导出 save()**：
//   · 分片布局来自 config（静态配置）；
//   · 合并态是战役的内存态——与 battleRuntime 同一取舍：进程重启后
//     未结算战役的"句柄"消失，但被困巨兽、兽群等实体仍在各自模块的
//     存档里，玩家可经既有指令继续收尾。因此不需要进 flushAllState。
//
// 【定时器/审计边界（docs/27 §3.5）】
//   ⛔ 本模块不裸起 setInterval；审计入口仍唯一挂在 index.js 的
//   world.command 上——本模块的事件路由是**世界内部的投递管道**，
//   不是玩家指令入口，不产生审计记录。
// ======================================================================

const CFG = require('./config');

// —— 片：{ id, label, bounds:{x0,y0,x1,y1} }；bounds=null 表示全包（关闭态）——
// —— 监听：{ type, shard|null(全局), handler } ——
// —— 合并：{ battleId, shards:[id], mergedAt, events:[...] } ——
const listeners = new Map(); // type -> Set(listener)
const merges = new Map();    // battleId -> merge
const shardMerge = new Map(); // shardId -> battleId（反查表）

// ======================================================================
// 开关与布局
// ======================================================================
/** 分片是否开启（读 config，运行期可被验证器切换）。 */
function isEnabled() {
  return !!(CFG.config.sharding && CFG.config.sharding.enabled);
}

/** 配置的世界范围（默认值照 world.js 的 map.json 加载口径 800×496）。 */
function worldExtent() {
  const ext = (CFG.config.sharding && CFG.config.sharding.worldExtent) || {};
  return { w: Number(ext.w) || 800, h: Number(ext.h) || 496 };
}

/**
 * 当前片注册表。
 * 关闭态：单片 'world'，bounds=null（全包）。
 * 开启态：config.sharding.regions 显式布局优先；缺省 2×2 网格。
 */
function shards() {
  if (!isEnabled()) {
    return [{ id: 'world', label: '整个荒原（未分片）', bounds: null }];
  }
  const reg = (CFG.config.sharding && CFG.config.sharding.regions);
  if (Array.isArray(reg) && reg.length) {
    return reg.map(r => ({
      id: String(r.id),
      label: r.label || String(r.id),
      bounds: { x0: r.bounds.x0, y0: r.bounds.y0, x1: r.bounds.x1, y1: r.bounds.y1 }
    }));
  }
  // 缺省网格：按世界范围 2×2 四片（骨架默认；运营可在 config 里改）
  const { w, h } = worldExtent();
  return [
    { id: 'nw', label: '西北塬', bounds: { x0: 0, y0: 0, x1: w / 2, y1: h / 2 } },
    { id: 'ne', label: '东北塬', bounds: { x0: w / 2, y0: 0, x1: w, y1: h / 2 } },
    { id: 'sw', label: '西南塬', bounds: { x0: 0, y0: h / 2, x1: w / 2, y1: h } },
    { id: 'se', label: '东南塬', bounds: { x0: w / 2, y0: h / 2, x1: w, y1: h } }
  ];
}

function shardById(id) { return shards().find(s => s.id === id) || null; }

/** 坐标落在哪片。关闭态恒 'world'。 */
function shardAt(x, y) {
  if (!isEnabled()) return 'world';
  const sx = Number(x) || 0;
  const sy = Number(y) || 0;
  for (const s of shards()) {
    const b = s.bounds;
    if (!b) return s.id;
    if (sx >= b.x0 && sx < b.x1 && sy >= b.y0 && sy < b.y1) return s.id;
  }
  // 边界外（浮点数误差 / 旧存档坐标）：落最后一片，不抛
  const all = shards();
  return all.length ? all[all.length - 1].id : 'world';
}

/** 一个圆形范围（战场）碰到了哪几片——战役圈定合并候选片用。 */
function shardsNear(x, y, radiusPx = 0) {
  if (!isEnabled()) return ['world'];
  const cx = Number(x) || 0;
  const cy = Number(y) || 0;
  const r = Math.max(0, Number(radiusPx) || 0);
  const hit = [];
  for (const s of shards()) {
    const b = s.bounds;
    if (!b) { hit.push(s.id); continue; }
    // 矩形与圆相交：圆心到矩形最近点 ≤ r
    const nx = Math.max(b.x0, Math.min(cx, b.x1));
    const ny = Math.max(b.y0, Math.min(cy, b.y1));
    const dx = cx - nx, dy = cy - ny;
    if (dx * dx + dy * dy <= r * r) hit.push(s.id);
  }
  return hit.length ? hit : [shardAt(cx, cy)];
}

// ======================================================================
// 片间事件路由
// ======================================================================
/**
 * 订阅片间事件。
 * @param {string} type    事件类型
 * @param {Function} handler (ev) => void
 * @param {object} [opts]
 * @param {string} [opts.shard] 只收该片的事件；省略 = 全局监听
 */
function on(type, handler, opts = {}) {
  if (typeof handler !== 'function') throw new Error('[sharding] on(type, handler) 需要函数');
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add({ type, shard: opts.shard || null, handler });
}

function off(type, handler) {
  const set = listeners.get(type);
  if (!set) return;
  for (const L of set) if (L.handler === handler) set.delete(L);
}

/**
 * 投递一个片间事件。
 * @param {object} ev { type, x?, y?, shard?, payload? }
 *   · 目标片 = ev.shard || shardAt(x,y)
 *   · 命中：该片的订阅者 + 全局订阅者
 *   · 目标片正被某战役合并 ⇒ 同时记进战役合并上下文（events 流水）
 * @returns {number} 本次投递到的订阅者数量
 */
function emit(ev) {
  if (!ev || !ev.type) return 0;
  const target = ev.shard || (Number.isFinite(Number(ev.x)) ? shardAt(ev.x, ev.y) : (isEnabled() ? null : 'world'));

  let delivered = 0;
  const set = listeners.get(ev.type);
  if (set) {
    for (const L of set) {
      if (L.shard && target && L.shard !== target) continue; // 片间默认不互通
      try { L.handler(ev); delivered++; }
      catch (e) { console.warn(`[sharding] 事件 ${ev.type} 投递异常：${e.message}`); }
    }
  }

  // —— 战役合并上下文：该片此刻被并走 ⇒ 事件流水进合并单元（A1 的"临时合并运行单元"语义）——
  const mid = shardMerge.get(target);
  if (mid) {
    const rec = merges.get(mid);
    if (rec) rec.events.push({ type: ev.type, at: Date.now(), shard: target, payload: ev.payload });
  }
  return delivered;
}

// ======================================================================
// 战役临时合并（对接 battleRuntime · A1 的 spec.shards 契约）
// ======================================================================
/**
 * 为一场战役准备片合并钩子。返回值形状严格匹配 battleRuntime.start 的
 * spec.shards：{ merged, onMerge, onRestore }。
 *
 * 关闭态：返回空钩子（onMerge/onRestore = null）——battleRuntime 收到
 *   空钩子就不做任何并片动作，与"今天狩猎不带 shards"完全一致。
 *
 * @param {string[]} shardIds 要并的片
 * @param {string} battleId   战役 id（由 battleRuntime 生成；这里仅做登记）
 * @returns {{merged:string[], onMerge:(battle:object)=>void, onRestore:(battle:object)=>void}}
 */
function prepareBattleMerge(shardIds, battleId) {
  // battleId 可省略：battleRuntime 在 onMerge(battle) 回调里会传入真实战役 id
  const ids = (shardIds || []).slice();
  if (!isEnabled()) return { merged: ids, onMerge: null, onRestore: null };

  return {
    merged: ids,
    onMerge: (battle) => {
      // battleRuntime 在战役对象建好后回调 onMerge(battle)——以 battle.id 为准
      const bid = (battle && battle.id) || battleId;
      // —— 先全部校验，再落地：冲突时不留下半并状态 ——
      for (const id of ids) {
        if (!shardById(id)) throw new Error(`未知分片 ${id}`);
        const cur = shardMerge.get(id);
        if (cur && cur !== bid) throw new Error(`分片 ${id} 已并入战役 ${cur}，不能重复并片`);
      }
      for (const id of ids) shardMerge.set(id, bid);
      merges.set(bid, { battleId: bid, shards: ids.slice(), mergedAt: Date.now(), events: [] });
    },
    onRestore: (battle) => {
      // —— 幂等：battleRuntime 在 settle 末尾必调一次；teardown 再调也安全 ——
      const bid = (battle && battle.id) || battleId;
      const rec = merges.get(bid);
      if (!rec) return;
      for (const id of rec.shards) {
        // 只拆自己并走的；若该片已被别的战役接管（异常重叠），不越权
        if (shardMerge.get(id) === bid) shardMerge.delete(id);
      }
      merges.delete(bid);
    }
  };
}

/** 该片此刻并入哪场战役（未合并 = null）。 */
function mergeOf(shardId) { return shardMerge.get(shardId) || null; }

/** 活动合并列表（运维观测 / 验证用；events 条数反映合并窗口内片间事件密度）。 */
function listMerges() {
  return Array.from(merges.values()).map(r => ({
    battleId: r.battleId,
    shards: r.shards.slice(),
    mergedAt: r.mergedAt,
    eventCount: r.events.length
  }));
}

/** 取某场战役合并上下文里记录的事件流水（验证器 / 战报对接用）。 */
function mergeEvents(battleId) {
  const rec = merges.get(battleId);
  return rec ? rec.events.slice() : [];
}

// ======================================================================
// 测试 / 沙箱辅助（生产路径不调用）
// ======================================================================
/** 清空注册表状态（验证器用）。 */
function _reset() {
  listeners.clear();
  merges.clear();
  shardMerge.clear();
}

module.exports = {
  isEnabled, shards, shardAt, shardsNear,
  on, off, emit,
  prepareBattleMerge, mergeOf, listMerges, mergeEvents,
  _reset
};
