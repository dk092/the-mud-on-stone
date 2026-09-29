'use strict';
// ======================================================================
// 神经中间件 · 核心引擎（v0.7 神经元版）
// ----------------------------------------------------------------------
// 设计意图：用神经动力学微分方程替代离散 if-else 做行为决策。
//   - 每个神经元有膜电位 E（[0..100]），被树突输入驱动、随时间回落
//   - 超过轴突阈值 θ → 触发事件 → 由约束外壳处理
//   - 纯确定性：给定初始值 + 时间推进 + 输入 = 唯一结果
//
// 【A 方案 · 率模型（2026-09-22）】原式 dE/dt = drive − E·decay 有一处致命的量纲错配：
//   drive 量级 10~150，而 decay 只有 0.002~0.008 ⇒ 稳态 drive/decay 高达数千、被夹在 100，
//   于是"是否触发"退化成"drive 是否 > 0"，阈值与 strength 双双失去意义（N3a）。
//   新式（标准率模型）：
//     E_inf = 100 · tanh(drive / driveScale)        目标膜电位：有界、光滑、单调
//     dE/dt = (E_inf − E) / τ,  τ = 1/decay         一阶趋近；decay 语义 = 时间常数
//     精确解 E(t+dt) = E_inf + (E − E_inf)·exp(−dt·decay)
//   ⇒ 一次 exp 取代 RK4 的 dt/5 秒子步循环：O(1)、无步长误差；膜电位天然落在 [0,100] 内
//     （不再是"积累到几千再夹断"），末尾夹紧只作数值安全网。
//   展开与实测见 docs/03-神经中间件/神经元引擎已知的动力学退化-2026-09-22.md。
//
// 【门控 vs 驱动（2026-09-22，A 方案标定的连带修复）】
//   标定率模型时暴露：线性 drive 把**前提条件**当成了**驱动力**。反例 ——
//   water_seeker 只喂 HOSTED=100（一个"不渴的被托管者"）也能把膜电位推到 74 → 触发找水；
//   trap_setter 只喂 HOSTED=100（"没有兽群的托管者"）推到 67 → 触发设陷阱。
//   根因：weights 是"驱动力"（越大越想），而 HOSTED / HERD_NEARBY 这类其实是"许可条件"
//   （满足才**允许**产生这个念头）。把它们相加会让"许可"本身变成"需求"。
//   ⇒ 新增独立字段 gates：{ dendriteKey: 最小门限 }。任一门未开 ⇒ 目标电位回静息（念头消退）。
//   与 weights 的算术关系：targetMembrane 先判门，门开才算 tanh 饱和驱动。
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
    // 门控（前提条件）：{ dendriteKey: 最小门限 }。任一项低于门限 ⇒ 本念头不可能 firing。
    // 与 weights 的语义分工：weights = 驱动力（越大越想）；gates = 前提条件（满足才允许）。
    // 缺省 {} ⇒ 无门控（向后兼容：老存档/老 scheme 行为不变）。
    this.gates = cfg.gates || {};
    this.threshold = cfg.threshold ?? 70;
    this.decay = cfg.decay ?? 0.01;        // = 1/时间常数（秒），E 趋近目标电位的速度
    this.restPotential = cfg.restPotential ?? 0;
    // 【率模型的标度（A 方案）】drive → 目标膜电位的映射尺度：
    //   E_inf = 100·tanh(drive / driveScale)，driveScale 就是"饱和点"（drive 等于它时到 76%）。
    // 未显式配置时按「正权重之和 × driveScaleFactor」自动标定 —— 理由见 config.neuron 的注释。
    this.driveScale = cfg.driveScale ?? Math.max(
      0.5,
      Object.values(this.weights).filter(w => w > 0).reduce((a, b) => a + b, 0)
        * (CFG.config.neuron?.driveScaleFactor ?? 35)
    );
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
    // 文明单元 id（A2 · B1 eraGate 降级）：战斗神经元绑到一个文明单元/战团。
    //   有 unitId 时，文明门禁读单元级 eraUnlockedIn(unitId, eraGate)（B1 注入）；
    //   无 unitId（旧神经元 / 裸验证器）退回全局 eraUnlocked(eraGate)，完全向后兼容。
    this.unitId = cfg.unitId;
    // 文明门禁：本念头需要文明阶段 ≥ eraGate 才可能存在（1 = 任何时代都有）。
    // 未解锁 ⇒ isDormant() = true ⇒ 不积分、不 firing、不推 notice（接口留着，门关着）。
    this.eraGate = cfg.eraGate ?? 1;
  }

  /**
   * 文明门禁：这个念头在当前文明阶段**是否已经存在于这个世界**。
   * 【判据】不是"技术上能不能做"，而是"这个时代的人会想到去做吗"。
   * 未解锁的神经元照样注册、照样持久化（接口完整），但永远不 firing。
   * 【A2 · 单元级】绑了 unitId 的念头（战斗神经元）改读单元级门禁：
   *   同服内旧石器部落（dormant）与新石器城邦（激活）可并存（B1 方案 X）。
   */
  isDormant() {
    if (this.unitId && typeof CFG.eraUnlockedIn === 'function') {
      return !CFG.eraUnlockedIn(this.unitId, this.eraGate);
    }
    return !CFG.eraUnlocked(this.eraGate);
  }

  /**
   * 检查是否应该跳过本次 step（B2 频率机制）
   * @param {number} nowMs 当前时间戳
   * @returns {boolean} true 表示应该跳过
   */
  shouldSkip(nowMs) {
    if (!this.lastStepAt) return false;
    return nowMs - this.lastStepAt < this.minIntervalMs;
  }

  /** 驱动 = Σ w_i × 信号_i（线性、未饱和）；信号已归一化到 [0,100] */
  driveOf(signals) {
    let drive = 0;
    for (const [k, w] of Object.entries(this.weights)) {
      drive += w * (signals[k] ?? 0);
    }
    return drive;
  }

  /**
   * 门控判定：本念头的**前提条件**是否成立。
   * gates = { dendriteKey: 最小门限 }；任一项 < 门限 ⇒ 返回 false。
   * 【为什么必须与 drive 分开】"许可"（托管中 / 附近有兽群 / 洞口有肉）不是"需求"。
   *   混进线性 drive 会让"许可"单独唤起行为（"一个不渴的被托管者去喝水"）。
   */
  gateOpen(signals) {
    for (const k of Object.keys(this.gates)) {
      if ((signals[k] ?? 0) < this.gates[k]) return false;
    }
    return true;
  }

  /**
   * 目标膜电位（率模型稳态）：drive 过 tanh 饱和后落到 (−100, 100)。
   * 【为什么必须饱和】不饱和时 drive 可以任意大，阈值就只是"drive 的一个零头"，
   *   真正决定"该不该触发"的变成权重之和、而不是信号强弱（N3a）。
   *   饱和之后，"只有一项非零"最多把 E_inf 推到 100·tanh(100·wᵢ/driveScale)，通常够不到阈值。
   * 【门控优先】门未开 ⇒ 目标电位 = 静息（念头没有前提，自然消退）。
   */
  targetMembrane(signals) {
    if (!this.gateOpen(signals)) return this.restPotential;
    return 100 * Math.tanh(this.driveOf(signals) / this.driveScale);
  }

  /**
   * 动力学方程：dE/dt = (E_inf − E) × decay
   * @param {object} signals { dendriteKey: number } 当前所有树突值（已归一化到 [0,100]）
   * @returns {number} 导数值（每秒）
   */
  derivative(signals) {
    return (this.targetMembrane(signals) - this.membrane) * this.decay;
  }

  /**
   * 推进一个时间步（率模型精确解，O(1)）
   *   E(t+dt) = E_inf + (E − E_inf)·exp(−dt·decay)
   * @param {number} dtSec  步长（秒）
   * @param {object} signals 当前树突值
   * @param {object} opts   { noise?: number } 随机扰动幅度（默认 0）
   */
  step(dtSec, signals, opts = {}) {
    if (dtSec <= 0) return;
    // 文明门禁：这念头本时代还不存在 ⇒ 膜电位恒为 0（不是"压低"，是"没有这个念头"）
    if (this.isDormant()) { this.membrane = 0; return; }
    const noise = opts.noise ?? 0;
    const e0 = noise > 0
      ? this.membrane + (Math.random() * noise - noise / 2)
      : this.membrane;
    const eInf = this.targetMembrane(signals);
    // 闭式解：无论 dtSec 多大（N3b 修正后会攒到 minIntervalMs 量级）都精确、无漂移，
    // 不必再切分子步 —— 这也是将来上千个 neuron 还能每 tick 推得动的前提。
    const E = eInf + (e0 - eInf) * Math.exp(-dtSec * this.decay);
    this.membrane = Math.max(0, Math.min(100, E));   // 数值安全网（率模型下 E 已在 [0,100] 内）
  }

  /** 推进后记录时间戳（B2 频率机制用） */
  markStepped(nowMs) {
    this.lastStepAt = nowMs;
  }

  /** 内部：不计扰动的纯导数（率模型；保留旧名以兼容既有调用与验证脚本） */
  _rawDeriv(E, signals) {
    return (this.targetMembrane(signals) - E) * this.decay;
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
    // strength = 超阈值的**相对**幅度（让约束外壳区分"紧急"vs"一般"）。
    // 【A 方案改动】旧式 max(0, E − θ + 10) 的上限是 110 − θ（θ=65 ⇒ 上限 45），
    //   于是"危急档要 85"这类分档永远不可达（N3a 的另一半）。改成按可用余量归一化：
    //   E = θ → 0；E = 100 → 100。⇒ 分档重新可达、且随信号强弱有区分度。
    const span = Math.max(1, 100 - this.threshold);
    const strength = Math.max(0, Math.min(100, (this.membrane - this.threshold) / span * 100));
    return { strength };
  }

  /** 持久化所需的精简字段 */
  toState() {
    return {
      id: this.id,
      kind: this.kind,
      weights: this.weights,
      gates: this.gates,
      threshold: this.threshold,
      decay: this.decay,
      driveScale: this.driveScale,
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
      unitId: this.unitId,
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
/** N5 玩家级：坏食管理（v0.7.21）。
 *  身边（腰间皮囊 + 脚下堆放点/冻窖）吃食快坏了：在线提醒处置、托管自动清掉已坏的。
 *  唯一的触发前提是"会辨食"（FOOD_SAFETY 门控，铁律 8 第一类），不会辨食的人脑子里没这个念头。 */
function makeFoodRotGuardNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('food_rot_guard', neuronId, { playerId });
}

/** 玩家级：命名观察（name_observer）。
 *  附近有已被族群认领称呼的族人、且当前场景与称呼语义吻合 → 想起他（轻量叙事提醒）。 */
function makeNameObserverNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('name_observer', neuronId, { playerId });
}

// ======================================================================
// 生态神经元库工厂（2026-09-25 · M0.4）
// ----------------------------------------------------------------------
// 全局/兽群级 = "世界的念头"，不绑玩家；玩家级绑 playerId。
// herd 级每群一个实例，neuronId 含 herdId，context 带 herdId 供信号路由。
// ======================================================================

// —— A 族 · 生态系统级（global，单例）——
function makePredatorFollowPreyNeuron(neuronId = 'predator_follow_prey_global') {
  return makeNeuronFromScheme('predator_follow_prey', neuronId, { scope: 'global' });
}
function makeScavengerAttractedNeuron(neuronId = 'scavenger_attracted_global') {
  return makeNeuronFromScheme('scavenger_attracted', neuronId, { scope: 'global' });
}
function makeEcosystemCascadeNeuron(neuronId = 'ecosystem_cascade_global') {
  return makeNeuronFromScheme('ecosystem_cascade', neuronId, { scope: 'global' });
}
function makeHerdMigratePressureNeuron(neuronId = 'herd_migrate_pressure_global') {
  return makeNeuronFromScheme('herd_migrate_pressure', neuronId, { scope: 'global' });
}
function makeWinterScarcityNeuron(neuronId = 'winter_scarcity_global') {
  return makeNeuronFromScheme('winter_scarcity', neuronId, { scope: 'global' });
}

// —— B 族 · 动物行为级（herd，每群一个；当前 map 无 cave_bear ⇒ B3 无实例）——
function makeSeasonalBreederNeuron(neuronId, herdId) {
  return makeNeuronFromScheme('seasonal_breeder', neuronId, { herdId });
}
function makePreyFlightStressNeuron(neuronId, herdId) {
  return makeNeuronFromScheme('prey_flight_stress', neuronId, { herdId });
}
function makeHibernationSeekNeuron(neuronId, herdId) {
  return makeNeuronFromScheme('hibernation_seek', neuronId, { herdId });
}

// —— C 族 · 人类-生态接口 ——
function makeOverhuntWarnNeuron(neuronId = 'overhunt_warn_global') {
  return makeNeuronFromScheme('overhunt_warn', neuronId, { scope: 'global' });
}
function makeCorpseHygieneNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('corpse_hygiene', neuronId, { playerId });
}
function makeForageBroadenNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('forage_broaden', neuronId, { playerId });
}
function makeSelectiveHuntHintNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('selective_hunt_hint', neuronId, { playerId });
}
function makeTendSproutNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('tend_sprout', neuronId, { playerId });
}
function makeDomesticationDriftNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('domestication_drift', neuronId, { playerId });
}

// —— D 族 · 知识校正 ——
function makeEcologyConsensusNeuron(neuronId = 'ecology_consensus_global') {
  return makeNeuronFromScheme('ecology_consensus', neuronId, { scope: 'global' });
}
function makeKnowledgeSeekEcologyNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('knowledge_seek_ecology', neuronId, { playerId });
}

// ======================================================================
// A2 · 战斗神经元族工厂（2026-09-25 · docs/19 §3.3）· 绑文明单元 unitId
// ----------------------------------------------------------------------
// 整族 eraGate:2：stage1 恒 dormant（isDormant 读单元级 eraUnlockedIn）。
// unitId = 所属文明单元/战团 id；B1 落地后由 civilization.js 注入单元级门禁。
//   没传 unitId 时退回全局门禁（向后兼容，便于验证器直测）。
// neuronId 约定：`btl_<kind>_<unitId>`。
// ======================================================================
function makeBattleScoutNeuron(unitId, neuronId = `btl_scout_${unitId}`) {
  return makeNeuronFromScheme('battle_scout', neuronId, { unitId, scope: 'camp' });
}
function makeBattleAlertNeuron(unitId, neuronId = `btl_alert_${unitId}`) {
  return makeNeuronFromScheme('battle_alert', neuronId, { unitId, scope: 'camp' });
}
function makeBattleAttackNeuron(unitId, neuronId = `btl_attack_${unitId}`) {
  return makeNeuronFromScheme('battle_attack', neuronId, { unitId, scope: 'camp' });
}
function makeBattlePursueNeuron(unitId, neuronId = `btl_pursue_${unitId}`) {
  return makeNeuronFromScheme('battle_pursue', neuronId, { unitId, scope: 'camp' });
}
function makeBattleRetreatNeuron(unitId, neuronId = `btl_retreat_${unitId}`) {
  return makeNeuronFromScheme('battle_retreat', neuronId, { unitId, scope: 'camp' });
}
function makeBattleRallyNeuron(unitId, neuronId = `btl_rally_${unitId}`) {
  return makeNeuronFromScheme('battle_rally', neuronId, { unitId, scope: 'camp' });
}

// ======================================================================
// C3 · 知识反哺行为族工厂（2026-09-25 · docs/19 §4.4）
// ----------------------------------------------------------------------
// 象群绕行念头绑 herdId（每群一个）；部落戒备念头绑 playerId。
// 二者都靠知识层（knowledge.js）喂信号：没知识项 ⇒ 对应 dendrite=0 ⇒ gates 关 ⇒ 永不 firing。
// ======================================================================
/** per-herd：本群持有陷阱位置知识 → 绕开险地的念头。 */
function makeHerdTrapAvoidNeuron(neuronId, herdId) {
  return makeNeuronFromScheme('herd_trap_avoid', neuronId, { herdId });
}
/** per-player：手里攥着威胁/敌情预警知识 → 夜里多留个心眼的念头。 */
function makeTribeVigilantNeuron(neuronId, playerId) {
  return makeNeuronFromScheme('tribe_vigilant', neuronId, { playerId });
}

/** 一次性给一个文明单元注册全套六个战斗神经元（已存在则跳过）。
 *  由 A3/B1 在文明单元落地时调用；stage1 下它们全 dormant，注册了也不 firing。 */
function ensureBattleUnitNeurons(graph, unitId) {
  const factories = [
    makeBattleScoutNeuron, makeBattleAlertNeuron, makeBattleAttackNeuron,
    makeBattlePursueNeuron, makeBattleRetreatNeuron, makeBattleRallyNeuron,
  ];
  const made = [];
  for (const f of factories) {
    const n = f(unitId);
    if (!graph.get(n.id)) { graph.add(n); made.push(n); }
  }
  return made;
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
  // —— N5 坏食管理（v0.7.21）——
  makeFoodRotGuardNeuron,
  // —— 命名观察（name_observer）——
  makeNameObserverNeuron,
  // —— 生态神经元库（M0.4）——
  makePredatorFollowPreyNeuron,
  makeScavengerAttractedNeuron,
  makeEcosystemCascadeNeuron,
  makeHerdMigratePressureNeuron,
  makeWinterScarcityNeuron,
  makeSeasonalBreederNeuron,
  makePreyFlightStressNeuron,
  makeHibernationSeekNeuron,
  makeOverhuntWarnNeuron,
  makeCorpseHygieneNeuron,
  makeForageBroadenNeuron,
  makeSelectiveHuntHintNeuron,
  makeTendSproutNeuron,
  makeDomesticationDriftNeuron,
  makeEcologyConsensusNeuron,
  makeKnowledgeSeekEcologyNeuron,
  // —— A2 · 战斗神经元族（eraGate:2，绑文明单元 unitId）——
  makeBattleScoutNeuron,
  makeBattleAlertNeuron,
  makeBattleAttackNeuron,
  makeBattlePursueNeuron,
  makeBattleRetreatNeuron,
  makeBattleRallyNeuron,
  ensureBattleUnitNeurons,
  // —— C3 · 知识反哺行为族 ——
  makeHerdTrapAvoidNeuron,
  makeTribeVigilantNeuron,
  makeNeuronFromScheme,
};
