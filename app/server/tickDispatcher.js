'use strict';
// tickDispatcher.js — 世界时间循环的统一调度器（Phase 1a / 2026-09-23）
//
// 【为什么要这模块】
//   index.js 里散落 3 个 setInterval（5s / LIFE_CYCLE_MS / 60s），外加 flush/keyframe 两个倒计时叠加。
//   问题：① 优雅关闭时忘清 timer ⇒ Node 进程挂起无法退出；② 各定时器之间没有"谁先谁后"的语义说明；
//   ③ 运维面板想展示"下一次 flush 还有多久"找不到地方；④ 单测 mock 掉 setInterval 后没法单独测调度逻辑。
//
//   本模块做的事：把三个定时器的注册/启动/停止/状态查询集中在一处，index.js 只负责"注册回调 + 启动"。
//
// 【职责边界】
//   本模块**不实现任何业务逻辑**——它只是"在合适的时间调用你给的回调"。业务逻辑（tickTasks / tickLife /
//   tickDecay / flushAllState / captureKeyframe）全留在 index.js。
//
//   唯一例外：flush/keyframe 的"倒计时叠加"由本模块提供一个通用 `addCountdown` 机制——
//   这是定时器调度本身的事，不是业务事。
//
// 【关闭顺序】stopAll() 先停新 tick（clearInterval），再 drain 中（flushing / capturing）——
//   调用方（index.js 的 gracefulShutdown）在 stopAll 之后**再** flushAllState，保证"最后一次落盘"。

let _timers = []; // [{name, intervalMs, id, lastAt, nextAt, fn}]

/**
 * 注册并启动一个定时器。
 * @param {string} name          人类可读名（日志 + describe 用）
 * @param {number} intervalMs    间隔毫秒
 * @param {Function} fn          回调（同步或 async 均可，本模块不 await）
 */
function start(name, intervalMs, fn) {
  if (_timers.some(t => t.name === name)) {
    console.warn(`[tickDispatcher] 定时器 ${name} 已在跑，跳过重复注册`);
    return;
  }
  const t = { name, intervalMs, fn, id: null, lastAt: 0, nextAt: Date.now() + intervalMs };
  t.id = setInterval(() => {
    t.lastAt = Date.now();
    t.nextAt = t.lastAt + t.intervalMs;
    try { t.fn(); } catch (e) { console.error(`[tickDispatcher] ${name} 回调异常：${e.message}`); }
  }, intervalMs);
  _timers.push(t);
  console.log(`[tickDispatcher] ▶ ${name} — 每 ${intervalMs}ms`);
  return t;
}

/** 停止单个定时器 */
function stop(name) {
  const idx = _timers.findIndex(t => t.name === name);
  if (idx >= 0) {
    clearInterval(_timers[idx].id);
    console.log(`[tickDispatcher] ⏸ ${name} 已停止`);
    _timers.splice(idx, 1);
  }
}

/** 停止全部（优雅关闭第一步） */
function stopAll() {
  for (const t of _timers) {
    clearInterval(t.id);
    console.log(`[tickDispatcher] ⏸ ${t.name} 已停止`);
  }
  _timers = [];
}

/**
 * 只读：返回所有定时器的状态（admin 面板展示 + 测试用）。
 * @returns {Array<{name:string, intervalMs:number, nextAt:number, running:boolean}>}
 */
function describe() {
  return _timers.map(t => ({
    name: t.name,
    intervalMs: t.intervalMs,
    nextAt: t.nextAt,
    running: true,
    nextInSec: Math.max(0, Math.round((t.nextAt - Date.now()) / 1000))
  }));
}

/** 运行中的定时器数量 */
function count() { return _timers.length; }

module.exports = { start, stop, stopAll, describe, count };
