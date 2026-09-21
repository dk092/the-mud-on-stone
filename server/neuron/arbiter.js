// server/neuron/arbiter.js — G1 需求仲裁层
//
// 解决什么问题：多个神经元同时 firing（膜电位都 ≥ threshold）时，谁先执行？
// 典型场景：夜里 + 火灭 + 饿 + 渴 + 兽群 200px 内 → fire_guard / food_gather / water_seeker / warmth_seek 都 firing
//
// 仲裁算法：
//   score = membrane * priorityBias(kind, worldSignals)
//   TOP 1 → winner，进入 events
//   其他 firing neuron → 进入抑制期（cooldown += SUPPRESS_PERIOD_MS，膜电位衰减 20%）
//
// 约束：无数值化——priorityBias 表是内部参数，绝不向玩家显示。玩家只看到约束外壳产出的叙事。

const SUPPRESS_PERIOD_MS = 5 * 60 * 1000;  // 被抑制的神经元冷却 +5min

/**
 * 场景信号表——从 world.js tickDecay 里聚合出来传给仲裁层
 * （全部是"世界状态"，不是玩家状态；玩家状态已经反映在 dendrite 里了）
 */
const SCENE_SIGNALS = [
  'night',          // boolean
  'herdNear',       // boolean：500px 内有兽群
  'larderEmpty',    // boolean：粮仓 = 0
  'seasonWinter',   // boolean
  'hasFire',        // boolean：附近有火
];

/**
 * kind × 场景的优先级系数表
 * 基础值 1.0；夜间×2、受伤×3、粮仓空×2.5 等
 * 规则：同一时刻只有 1 个行为意图执行（arbiter 选 winner）
 */
function priorityBias(kind, signals) {
  const bias = {
    // --- 保命类 ---
    player_health:  signals.wounded || signals.illness ? 3.0 : 1.5,
    player_warmth:  signals.night ? 2.0 : 1.0,
    player_sleep:   signals.fatigue > 60 ? 1.5 : 0.8,

    // --- 补充类 ---
    player_water:   1.0,
    player_food:    signals.larderEmpty ? 2.5 : 1.0,

    // --- 营地防御 ---
    camp_defense:   signals.night ? 2.5 : 1.0,
    fire_guard:     signals.night ? 2.0 : 1.0,

    // --- L2 新增：猛犸灭绝感知（全局 neuron 不参与仲裁，直接 firing 发 notice）---
    // hunter_pressure: 不进仲裁，跳过（它 firing 时 world.js 直接 notice 全体）
  };

  // **G1 TRIBE_ORDER_BIAS 接口预留（等 L3 社会层）**
  // L3 部落决策引擎未来会往 worldSignals 里推 tribeOrder = { player_food: 2.0, fire_guard: 0.5 }
  // 部落集体行为约定："今年不猎猛犸，多采 berry" → player_food 加权，fire_guard 降权
  // 这里先留接口，L3 上线后自动生效（tribeOrder 不存在时乘 1.0，不影响任何现有行为）
  const base = bias[kind] ?? 1.0;
  const tribeBias = signals && signals.tribeOrder && signals.tribeOrder[kind] != null
    ? signals.tribeOrder[kind]
    : 1.0;

  return base * tribeBias;
}

/**
 * 对 firing neurons 做仲裁
 * @param {Array<{neuron, event}>} firingPairs  step 完、firing 了的 neuron + event 对
 * @param {object}                 signals      世界场景信号 { night, herdNear, larderEmpty, ... }
 * @param {number}                 nowMs        当前时间戳
 * @returns {{ winner: object|null, suppressed: object[] }}  winner = {neuron, event}；suppressed = 被抑制的 neuron
 */
function prioritize(firingPairs, signals, nowMs) {
  if (!firingPairs.length) return { winner: null, suppressed: [] };
  if (firingPairs.length === 1) return { winner: firingPairs[0], suppressed: [] };

  // 1. 每个 firing neuron 算 score
  const scored = firingPairs.map(pair => {
    const bias = priorityBias(pair.neuron.kind, signals || {});
    const score = pair.neuron.membrane * bias;
    return { ...pair, score, bias };
  });

  // 2. 取 TOP 1（score 高的赢；score 相同则 membrane 高的赢）
  scored.sort((a, b) => b.score - a.score || b.membrane - a.membrane);
  const winner = scored[0];
  const suppressed = scored.slice(1);

  // 3. 给被抑制的 neuron 加抑制期
  for (const { neuron } of suppressed) {
    neuron.cooldownMs = Math.max(
      neuron.cooldownMs || 300_000,
      (nowMs - (neuron.lastFireAt || 0)) + SUPPRESS_PERIOD_MS
    );
    // 膜电位衰减 20%——让它"冷静下来"，下次 tick 自然可能不再 firing
    neuron.membrane = Math.max(0, neuron.membrane * 0.8);
  }

  // 4. 返回 winner（只保留原始字段）
  return {
    winner: { neuron: winner.neuron, event: winner.event },
    suppressed: suppressed.map(s => s.neuron),
  };
}

module.exports = {
  SUPPRESS_PERIOD_MS,
  SCENE_SIGNALS,
  priorityBias,
  prioritize,
};
