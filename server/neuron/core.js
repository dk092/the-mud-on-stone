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

const DENDRITES = require('./dendrites');
const AXONS = require('./axons');
const arbiter = require('./arbiter');
const { SCHEMES } = require('./schemes');
// 文明门禁：某些念头（如"想试着种点什么"）在石器时代**根本不存在于任何人的脑子里**。
// 引擎层必须认这个门，否则膜电位会照常积分、照常 firing（详见 docs/02-时代规则 §四 认知边界）。
const CFG = require('../config');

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
    // B2 频率机制：每个 neuron 声明自己的最小 tick 间隔
    // tickDecay 每 60s 调一次 NeuronGraph.tick()，interval 不够就跳过
    this.minIntervalMs = cfg.minIntervalMs ?? 60_000;  // 默认 1 分钟
    this.lastStepAt = cfg.lastStepAt ?? null;
    // N3b 修正（2026-09-22）：被频率机制跳过的 tick，时间不能凭空丢掉。
    //   每跳过一次就把本轮的 dtSec 攒进这里，下次真正 step 时一起积分。
    //   不修的话实际积分时间 = 墙钟 × (dtSec / minIntervalMs)：fire_guard 只有 1/5、
    //   15 分钟级的 neuron 只有 1/15 ⇒ 等效驱动阈随 minIntervalMs 浮动，
    //   同一份权重配在不同频率上表现完全不同（假 bug 温床）。
    this.pendingDtSec = cfg.pendingDtSec ?? 0;
    this.hibernated = cfg.hibernated ?? false;     // 休眠状态：膜电位低+信号低→进入
    this.lastHibernateAt = cfg.lastHibernateAt ?? null;
    // 状态
    this.membrane = cfg.membrane ?? this.restPotential;
    this.lastFireAt = cfg.lastFireAt ?? null;
    this.totalFired = cfg.totalFired ?? 0;
    // 绑定实体（fire_guard.fireId / camp_defense.shelterId / player_care.playerId）
    // 这些字段由 make*Neuron 工厂传入，约束外壳 handle() 里用到
    this.fireId = cfg.fireId;
    this.shelterId = cfg.shelterId;
    this.playerId = cfg.playerId;
    // 文明门禁：本念头需要文明阶段 ≥ eraGate 才可能存在（1 = 任何时代都有）。
    // 未解锁 ⇒ isDormant() = true ⇒ 不积分、不 firing、不推 notice（接口留着，门关着）。
    this.eraGate = cfg.eraGate ?? 1;
  }

  /**
   * 文明门禁：这个念头在当前文明阶段**是否已经存在于这个世界**。
   * 【判据】不是"技术上能不能做"，而是"这个时代的人会想到去做吗"。
   * 未解锁的神经元照样注册、照样持久化（接口完整），但永远不 firing。
   */
  isDormant() { return !CFG.eraUnlocked(this.eraGate); }

  /**
   * 检查是否应该跳过本次 step（B2 频率机制）
   * @param {number} nowMs 当前时间戳
   * @returns {boolean} true 表示应该跳过
   */
  shouldSkip(nowMs) {
    if (!this.lastStepAt) return false;
    return nowMs - this.lastStepAt < this.minIntervalMs;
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
    // 文明门禁：这念头本时代还不存在 ⇒ 膜电位恒为 0（不是"压低"，是"没有这个念头"）
    if (this.isDormant()) { this.membrane = 0; return; }
    const noise = opts.noise ?? 0;
    const e0 = this.membrane;

    // dtSec 可能不小：N3b 修正后，攒过几次的 neuron 会一次补上整段间隔（量级 = minIntervalMs）。
    // signals 在步长内视为不变，靠下面 5 秒子步分段积分保证精度。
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

  /** 推进后记录时间戳（B2 频率机制用） */
  markStepped(nowMs) {
    this.lastStepAt = nowMs;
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
    if (this.isDormant()) return null;   // 文明门禁：本时代没有这个念头 ⇒ 不可能 firing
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
      minIntervalMs: this.minIntervalMs,
      pendingDtSec: this.pendingDtSec,
      membrane: this.membrane,
      lastFireAt: this.lastFireAt,
      lastStepAt: this.lastStepAt,
      hibernated: this.hibernated,
      lastHibernateAt: this.lastHibernateAt,
      totalFired: this.totalFired,
      eraGate: this.eraGate,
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
   * @param {object} opts   { noise?: number, onFire?: (neuron, event) => void, worldSignals?: object }
   *                        worldSignals 传给 G1 仲裁层（night / herdNear / larderEmpty 等场景信号）
   * @returns {Array<object>} 本轮触发的事件（G1 仲裁后，只有 winner 的 event 进来）
   */
  tick(dtSec, nowMs, opts = {}) {
    // firingPairs: step 完、firing 了的 neuron + event 对，收集后统一仲裁
    const firingPairs = [];

    for (const neuron of this.neurons.values()) {
      // B2 频率机制：每个 neuron 声明自己的最小 tick 间隔
      // 频率不够就跳过本轮 step —— 但**时间要攒起来**（N3b 修正 2026-09-22）：
      // 白白丢掉 dtSec 会让积分时间缩水成墙钟的 dtSec/minIntervalMs，
      // 于是"阈值"实际含义随频率浮动。
      if (neuron.shouldSkip(nowMs)) {
        neuron.pendingDtSec = (neuron.pendingDtSec || 0) + dtSec;
        continue;
      }
      // 文明门禁：这个念头在当前文明阶段**还不存在于任何人的脑子里** ⇒ 膜电位归零、完全不推进。
      //   （与"休眠"不同：休眠是省 CPU、信号来了会醒；门禁是语义上不存在，只有文明阶段推进才会醒）
      if (neuron.isDormant()) { neuron.membrane = 0; continue; }
      const signals = this._signals[neuron.id] || {};

      // ⚡ 休眠优化（v0.7 P1）：膜电位低 + 所有信号低 → 进入休眠
      // 休眠后跳过 step，仅让膜电位轻微衰减（0.98×），省 CPU
      // 有信号 > 30 则唤醒（模拟"有人来了就醒"）
      const vals = Object.values(signals);
      const maxSignal = vals.length ? Math.max(...vals) : 0;
      if (neuron.hibernated) {
        if (maxSignal > 30) {
          neuron.hibernated = false;     // 唤醒
          neuron.markStepped(nowMs);
        } else {
          neuron.membrane *= 0.98;       // 休眠期轻微衰减
          // 注意：休眠期**不**累积 pendingDtSec（与上面的 B2 频率跳过不同）——
          // 能休眠就说明信号近乎静止（全 < 10），这段死时间没有值得补算的物理量，
          // 补了反而会让它醒来时用当前信号去回溯积分一大段，语义更错。
          continue;                       // 跳过 step
        }
      } else if (neuron.membrane < 10 && maxSignal < 10) {
        neuron.hibernated = true;        // 进入休眠
        neuron.lastHibernateAt = nowMs;
        // 继续下面 step 一次（把最后的物理量跑完）
      }

      neuron.markStepped(nowMs);
      // N3b：把这段被跳过的 tick 时间一并补上（攒够了才 step 一次）
      const effDtSec = dtSec + (neuron.pendingDtSec || 0);
      neuron.pendingDtSec = 0;
      neuron.step(effDtSec, signals, opts);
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
          // 绑定实体字段（fire_guard.fireId / camp_defense.shelterId / player_care.playerId）
          fireId: neuron.fireId,
          shelterId: neuron.shelterId,
          playerId: neuron.playerId,
        };
        firingPairs.push({ neuron, event });
      }
    }

    // G1 需求仲裁层：多个 firing neuron 时，选 TOP 1 执行
    // 规则：score = membrane × priorityBias(kind, worldSignals)；被抑制的 → cooldown += 5min + membrane × 0.8
    const worldSignals = opts.worldSignals || {};
    const { winner, suppressed } = arbiter.prioritize(firingPairs, worldSignals, nowMs);

    // 只有 winner 的 event 进入返回数组
    const events = [];
    if (winner) {
      events.push(winner.event);
      if (opts.onFire) opts.onFire(winner.neuron, winner.event);
    }

    // 清信号缓存（每个 tick 重新填）
    this._signals = {};

    // suppressed 抑制期是 arbiter.prioritize 里直接改 neuron.cooldownMs / membrane 的
    // 这里只做记录（console 级），不做额外动作
    if (suppressed.length > 0) {
      // 可加 debug：console.log(`[neuron arbiter] suppressed ${suppressed.length} neurons`);
    }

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
 * 通用工厂：从 SCHEMES 配置创建神经元（避免每个 kind 写一遍硬编码权重）
 * @param {string} kind      'fire_guard' | 'water_seeker' | 'food_gather' | 'player_sleep'
 * @param {string} neuronId  唯一 ID
 * @param {object} [context]  可选：绑定实体（fireId / playerId），注入 neuron 对象用于约束外壳路由
 */
function makeNeuronFromScheme(kind, neuronId, context = {}) {
  const scheme = SCHEMES[kind];
  if (!scheme) throw new Error(`神经元 kind=${kind} 未在 schemes.js 注册`);
  return new Neuron({
    id: neuronId,
    kind,
    ...scheme,       // weights / threshold / decay / cooldownMs / minIntervalMs
    ...context,      // 额外字段（fireId / playerId）——约束外壳 handle 里用到
  });
}

/** 篝火守卫神经元：绑定一个 fire 实体 */
function makeFireGuardNeuron(neuronId, fireId) {
  return makeNeuronFromScheme('fire_guard', neuronId, { fireId });
}

/** 找水神经元：绑定一个 player 实体 */
function makeWaterSeekerNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('water_seeker', neuronId, { playerId });
}

/** 觅食神经元：绑定一个 player 实体 */
function makeFoodGatherNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('food_gather', neuronId, { playerId });
}

/** 睡眠神经元：绑定一个 player 实体 */
function makePlayerSleepNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('player_sleep', neuronId, { playerId });
}

/** 保暖神经元：绑定一个 player 实体 */
function makePlayerWarmthNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('player_warmth', neuronId, { playerId });
}

/** 健康神经元：绑定一个 player 实体 */
function makePlayerHealthNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('player_health', neuronId, { playerId });
}

/** 营地防御神经元：绑定一个完整洞实体 */
function makeCampDefenseNeuron(neuronId, shelterId) {
  return makeNeuronFromScheme('camp_defense', neuronId, { shelterId });
}

/** 全局神经元——不绑特定玩家/火塘/营地，绑服务器全局状态
 *  firing → notice 给全体玩家："荒原上的猛犸好像越来越少了" */
function makeHunterPressureNeuron(neuronId = 'hunter_pressure_global') {
  return makeNeuronFromScheme('hunter_pressure', neuronId, { scope: 'global' });
}

/** N1 玩家级：设陷阱 */
function makeTrapSetterNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('trap_setter', neuronId, { playerId });
}
/** N2 玩家级：肉品加工（熏制/冻存/晒肉干） */
function makeMeatProcessNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('meat_process', neuronId, { playerId });
}
/** N3 camp 级：修墙补洞 */
function makeShelterRepairNeuron(neuronId, shelterId) {
  return makeNeuronFromScheme('shelter_repair', neuronId, { shelterId });
}
/** N4 camp 级：医疗救治 */
function makeMedicalTreatNeuron(neuronId, shelterId) {
  return makeNeuronFromScheme('medical_treat', neuronId, { shelterId });
}
/** L1/L2 完备化（2026-09-22）玩家级：想试试能不能种（农耕起源的好奇心）。
 *  只在"世界里有芽"时才可能 firing（FIRST_SEED_TRY）——没有芽的世界里它永远沉默。 */
function makeSeedCuriousNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('seed_curious', neuronId, { playerId });
}

// ======================================================================
// 导出
// ======================================================================

module.exports = {
  Neuron,
  NeuronGraph,
  makeFireGuardNeuron,
  makeWaterSeekerNeuron,
  makeFoodGatherNeuron,
  makePlayerSleepNeuron,
  makePlayerWarmthNeuron,
  makePlayerHealthNeuron,
  makeCampDefenseNeuron,
  makeHunterPressureNeuron,
  // —— N1-N4 新神经元 ——
  makeTrapSetterNeuron,
  makeMeatProcessNeuron,
  makeShelterRepairNeuron,
  makeMedicalTreatNeuron,
  // —— L1/L2 完备化 ——
  makeSeedCuriousNeuron,
  makeNeuronFromScheme,
};
