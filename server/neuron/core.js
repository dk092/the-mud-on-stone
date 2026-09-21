'use strict';
// ======================================================================
// 神经中间件 · 核心引擎（v0.7 神经元版）
// ----------------------------------------------------------------------
// 设计意图：用神经动力学微分方程替代离散 if-else 做行为决策。
//   - 每个神经元有膜电位 E（[0..100]），随时间衰减、被树突输入驱动上升
//   - 超过轴突阈值 θ → 触发事件 → 由约束外壳处理
//   - 用 RK4 四阶龙格-库塔积分，保证数值稳定（避免欧拉法在长时间差下漂移）
//   - 纯确定性：给定初始值 + 时间推进 + 输入 = 唯一结果
// ======================================================================

const { DENDRITES } = require('./dendrites');
const AXONS = require('./axons');

// ======================================================================
// 神经元
// ======================================================================

/**
 * 一个神经动力学单元。
 * @param {object} cfg
 *   id           {string}  唯一标识，如 'fire_watch_001'
 *   kind         {string}  神经元种类，如 'fire_guard'
 *   weights      {object}  { dendriteKey: number } 树突权重（可负=抑制）
 *   threshold    {number}  轴突触发阈值（默认 70）
 *   decay        {number}  膜电位衰减系数（每秒，默认 0.01）
 *   restPotential{number}  静息电位（默认 0）
 *   cooldownMs   {number}  触发冷却毫秒数（默认 300_000 = 5 分钟）
 */
class Neuron {
  constructor(cfg) {
    this.id = cfg.id;
    this.kind = cfg.kind;
    this.weights = cfg.weights || {};
    this.threshold = cfg.threshold ?? 70;
    this.decay = cfg.decay ?? 0.01;
    this.restPotential = cfg.restPotential ?? 0;
    this.cooldownMs = cfg.cooldownMs ?? 300_000;
    // 状态
    this.membrane = cfg.membrane ?? this.restPotential;
    this.lastFireAt = cfg.lastFireAt ?? null;
    this.totalFired = cfg.totalFired ?? 0;
  }

  /**
   * 动力学方程：dE/dt = Σ w_i × d_i - E × decay
   * @param {object} signals { dendriteKey: number } 当前所有树突值（已归一化到 [0,100]）
   * @returns {number} 导数值（每秒）
   */
  derivative(signals) {
    let drive = 0;
    for (const [k, w] of Object.entries(this.weights)) {
      const v = signals[k] ?? 0;
      drive += w * v;
    }
    return drive - this.membrane * this.decay;
  }

  /**
   * 用 RK4 推进一个时间步。
   * @param {number} dtSec  步长（秒）
   * @param {object} signals 当前树突值
   * @param {object} opts   { noise?: number } 随机扰动幅度（默认 0）
   */
  step(dtSec, signals, opts = {}) {
    if (dtSec <= 0) return;
    const noise = opts.noise ?? 0;
    const e0 = this.membrane;

    // 为了 RK4 简单，我们假设 dtSec 很小（<60s），signals 在步长内不变。
    // 若信号变化剧烈，可以每 10s 分一小段积分（下面做了分段）
    const subStepMs = 5_000; // 5 秒一个子步，保证精度
    const steps = Math.max(1, Math.ceil((dtSec * 1000) / subStepMs));
    const sub = (dtSec * 1000) / steps / 1000;

    let E = e0;
    for (let i = 0; i < steps; i++) {
      // 微小扰动（可选）
      const perturb = noise > 0 ? (Math.random() * noise - noise / 2) : 0;

      // RK4 四阶
      const k1 = this._rawDeriv(E + perturb, signals);
      const k2 = this._rawDeriv(E + sub / 2 * k1 + perturb, signals);
      const k3 = this._rawDeriv(E + sub / 2 * k2 + perturb, signals);
      const k4 = this._rawDeriv(E + sub * k3 + perturb, signals);
      E = E + (sub / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
    }

    // 夹紧 [0, 100]
    this.membrane = Math.max(0, Math.min(100, E));
  }

  /** 内部：不计扰动的纯导数 */
  _rawDeriv(E, signals) {
    let drive = 0;
    for (const [k, w] of Object.entries(this.weights)) {
      drive += w * (signals[k] ?? 0);
    }
    return drive - E * this.decay;
  }

  /**
   * 检查是否触发。冷却期内返回 null。
   * @param {number} nowMs 当前时间戳
   * @returns {object|null} { axon: string, strength: number } 或 null
   */
  checkFire(nowMs) {
    if (this.membrane < this.threshold) return null;
    if (this.lastFireAt && nowMs - this.lastFireAt < this.cooldownMs) return null;
    this.lastFireAt = nowMs;
    this.totalFired++;
    // strength = 超阈值的幅度（让约束外壳可以区分"紧急"vs"一般"）
    const strength = Math.min(100, this.membrane - this.threshold + 10);
    return { strength };
  }

  /** 持久化所需的精简字段 */
  toState() {
    return {
      id: this.id,
      kind: this.kind,
      weights: this.weights,
      threshold: this.threshold,
      decay: this.decay,
      restPotential: this.restPotential,
      cooldownMs: this.cooldownMs,
      membrane: this.membrane,
      lastFireAt: this.lastFireAt,
      totalFired: this.totalFired,
    };
  }

  static fromState(s) {
    return new Neuron(s);
  }
}

// ======================================================================
// 神经网络（当前版本 = 神经元集合，突触在 P2 才做）
// ======================================================================

class NeuronGraph {
  constructor() {
    this.neurons = new Map();  // id → Neuron
    this._signals = {};        // { neuronId: { dendriteKey: value } } 缓存
  }

  add(neuron) {
    this.neurons.set(neuron.id, neuron);
    this._signals[neuron.id] = {};
    return neuron;
  }

  get(id) { return this.neurons.get(id); }

  /**
   * 设置某个神经元的某个树突值（tick 前调用）
   */
  setSignal(neuronId, dendriteKey, value) {
    if (!this._signals[neuronId]) this._signals[neuronId] = {};
    this._signals[neuronId][dendriteKey] = value;
  }

  /**
   * 统一推进一个时间步。
   * @param {number} dtSec  步长（秒）
   * @param {number} nowMs  当前时间戳
   * @param {object} opts   { noise?: number, onFire?: (neuron, event) => void }
   * @returns {Array<object>} 本轮触发的所有事件
   */
  tick(dtSec, nowMs, opts = {}) {
    const events = [];
    for (const neuron of this.neurons.values()) {
      const signals = this._signals[neuron.id] || {};
      neuron.step(dtSec, signals, opts);
      const fired = neuron.checkFire(nowMs);
      if (fired) {
        const axon = AXONS.pickFor(neuron.kind, fired.strength);
        const event = {
          neuronId: neuron.id,
          neuronKind: neuron.kind,
          axon,
          strength: fired.strength,
          membrane: neuron.membrane,
          ts: nowMs,
        };
        events.push(event);
        if (opts.onFire) opts.onFire(neuron, event);
      }
    }
    // 清信号缓存（每个 tick 重新填）
    this._signals = {};
    return events;
  }

  /** 导出状态（持久化用） */
  toState() {
    return Array.from(this.neurons.values()).map(n => n.toState());
  }

  /** 从状态恢复 */
  restore(stateList) {
    this.neurons.clear();
    this._signals = {};
    for (const s of stateList) {
      this.add(Neuron.fromState(s));
    }
  }

  size() { return this.neurons.size; }
}

// ======================================================================
// 内置神经元工厂：篝火守卫（v0.7 实战神经元）
// ======================================================================

/**
 * 创建一个"篝火警觉度"神经元。
 * 一个火塘配一个。
 * @param {string} neuronId  如 'fire_watch_001'
 * @param {string} fireId    对应火塘实体 id
 */
function makeFireGuardNeuron(neuronId, fireId) {
  // 权重配平（典型值：WOOD_LEFT≈15, BURN_URGENCY≈92/30, TEMP_GAP≈12, FATIGUE≈80/20, HOSTED=0/100）
  // 场景A(紧张): drive = -0.3*15 + 0.25*92 + 0.5*12 - 0.2*80 + 0.2*0 = 8.5  (正→E上升)
  // 场景B(舒适): drive = -0.3*80 + 0.25*30 + 0.5*10 - 0.2*20 + 0.2*0 = -15.5 (负→E衰减)
  return new Neuron({
    id: neuronId,
    kind: 'fire_guard',
    weights: {
      [DENDRITES.WOOD_LEFT]:     -0.3,   // 柴多 → 安心 → 驱动负
      [DENDRITES.BURN_URGENCY]:  +0.25,  // 燃烧紧张度高（快灭）→ 驱动正
      [DENDRITES.TEMP_GAP]:      +0.5,   // 冷痛感 → 需要火 → 驱动正
      [DENDRITES.FATIGUE]:       -0.2,   // 累 → 抑制警觉 → 驱动负
      [DENDRITES.HOSTED]:        +0.2,   // 托管中 → 可以自动添柴 → 驱动正
    },
    threshold: 65,
    decay: 0.02,
    restPotential: 0,
    cooldownMs: 180_000,  // 3 分钟内同一神经元只触发一次
  });
}

// ======================================================================
// 导出
// ======================================================================

module.exports = {
  Neuron,
  NeuronGraph,
  makeFireGuardNeuron,
};
