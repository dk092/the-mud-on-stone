'use strict';
// ======================================================================
// 神经中间件 · 模块入口
// ----------------------------------------------------------------------
// 单例模式（和 smoke.js 同级）：
//   init() / restore()   → 从 .data/neurons.json 恢复状态
//   tick(now, ctxBuilder) → 推进神经元 + 触发约束外壳
//   save()               → 持久化
// ctxBuilder 是回调，由 world.js 注入"信号填充逻辑"和"约束外壳依赖"
// ======================================================================

const fs = require('fs');
const path = require('path');
const { dataRoot } = require('../_dataRoot');
const { NeuronGraph, makeFireGuardNeuron } = require('./core');
const { DENDRITES, normalize } = require('./dendrites');
const constraints = require('./constraints');

const NEURON_FILE = path.join(dataRoot(), 'neurons.json');

/** 模块级单例：神经元图 */
const graph = new NeuronGraph();
let initialized = false;
let lastTick = null;

// ======================================================================
// 生命周期
// ======================================================================

function save() {
  try {
    fs.writeFileSync(NEURON_FILE, JSON.stringify({
      savedAt: Date.now(),
      neurons: graph.toState(),
    }, null, 2));
  } catch (e) { /* .data 目录可能不存在，第一次启动正常忽略 */ }
}

function restore() {
  try {
    if (fs.existsSync(NEURON_FILE)) {
      const data = JSON.parse(fs.readFileSync(NEURON_FILE, 'utf8'));
      graph.restore(data.neurons || []);
      console.log(`[neuron] 神经元已恢复（${graph.size()} 个）`);
    }
    initialized = true;
  } catch (e) {
    console.warn('[neuron] 恢复失败，从零启动：', e.message);
    initialized = true;
  }
}

function init() {
  if (initialized) return;
  restore();
}

// ======================================================================
// 注册 & tick
// ======================================================================

/** 给一个 fire 实体注册守卫神经元（如果还没有） */
function ensureFireGuard(fireId) {
  if (graph.get(`fire_g_${fireId}`)) return;
  graph.add(makeFireGuardNeuron(`fire_g_${fireId}`, fireId));
}

/**
 * 主推进函数（world.js 在 tickDecay 里调用，smoke.tick 之后）
 * @param {number} nowMs 当前时间戳
 * @param {number} dtSec  距上次 tick 的秒数
 * @param {object} deps   { world, smoke, hostingPolicy } — 给约束外壳用
 * @param {function} getPlayerSignals(player) → { dendriteKey: value }
 * @param {function} getFireSignals(fire, playersNear) → { dendriteKey: value }
 * @returns {Array} 需要广播的 notice 文案
 */
function tick(nowMs, deps, getFireSignals) {
  if (!initialized) init();
  // 自维护 dtSec（和 smoke.js 同模式：首次 tick 钉住基准）
  if (lastTick == null) lastTick = nowMs;
  const dtSec = Math.max(0, Math.min(24 * 3600, (nowMs - lastTick) / 1000));
  lastTick = nowMs;
  const notices = [];

  // 1. 确保所有活动火塘都有守卫神经元
  for (const fire of deps.smoke.fires()) {
    ensureFireGuard(fire.id);
  }

  // 2. 填充信号：对每个 fire_guard 神经元喂物理状态
  for (const neuron of graph.neurons.values()) {
    if (neuron.kind !== 'fire_guard') continue;
    const fire = deps.smoke.get(neuron.fireId || neuron.id.replace('fire_g_', ''));
    if (!fire || !fire.burnLeftSec) {
      // 火不存在或已灭 → 清空信号（神经元自然衰减到静息）
      graph.setSignal(neuron.id, DENDRITES.WOOD_LEFT, 0);
      graph.setSignal(neuron.id, DENDRITES.BURN_URGENCY, 0);
      continue;
    }
    const signals = getFireSignals(fire);
    for (const [k, v] of Object.entries(signals)) {
      graph.setSignal(neuron.id, k, v);
    }
  }

  // 3. 推进神经元
  const events = graph.tick(dtSec, nowMs);

  // 4. 约束外壳处理
  for (const e of events) {
    // 给事件注入 fireId（从 neuron.id 解析）
    const fireId = e.neuronId.replace('fire_g_', '');
    const result = constraints.handle(e.axon, { ...e, fireId }, deps);
    if (result.ok && result.action) {
      try { result.action(); } catch (err) {
        console.error('[neuron] action 执行失败：', err.message);
      }
    }
    if (result.ok && result.notice) {
      notices.push({
        fireId,
        axon: e.axon,
        level: result.level,
        text: result.notice,
        ts: nowMs,
      });
    }
  }

  // 5. 持久化
  save();

  return notices;
}

// ======================================================================
// 给 world.js 用的默认信号构造器
// ======================================================================

/** 默认信号构造：从 fire 实体读归一化后的物理值 */
function defaultFireSignals(fire, opts = {}) {
  const ctx = opts.perLog ? { perLog: opts.perLog } : undefined;
  const signals = {
    [DENDRITES.WOOD_LEFT]:     normalize(DENDRITES.WOOD_LEFT, fire.wood ?? 0),
    [DENDRITES.BURN_URGENCY]:  normalize(DENDRITES.BURN_URGENCY, fire.burnLeftSec ?? 0, ctx),
    // TEMP_GAP / FATIGUE / HOSTED 需要玩家上下文 → 留空，world.js 调用时补
    [DENDRITES.TEMP_GAP]:      opts.tempGap ?? 0,
    [DENDRITES.FATIGUE]:       opts.fatigue ?? 0,
    [DENDRITES.HOSTED]:        opts.hosted ?? 0,
  };
  return signals;
}

// ======================================================================
// 导出
// ======================================================================

module.exports = {
  init, restore, save, tick,
  graph, defaultFireSignals,
  // 给验证脚本用
  _internals: { NeuronGraph: graph, ensureFireGuard },
};
