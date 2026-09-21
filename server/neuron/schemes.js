'use strict';
// ======================================================================
// schemes.js · 神经元配置表（权重/阈值/decay/频率/冷却 全部集中）
// ----------------------------------------------------------------------
// 为什么要这个？因为每个神经元的权重都需要调试（fire_guard 权重配平花了 1 小时）。
// 把配置从代码搬到这里，以后调参不用改代码、不用重新部署，
// 改 schemes.js 重启即可生效。AGENTS.md 收工自检 §5 有"改了权重要记录"。
// ======================================================================

const { DENDRITES } = require('./dendrites');

/**
 * 每个 kind 的完整配置。字段和 Neuron constructor 对齐。
 * minIntervalMs = 这个神经元的最小 tick 间隔（B2 灵活频率机制）
 *   接在 tickDecay（1 分钟循环）上，但频率不够的 neuron 会被跳过
 *   例如 player_sleep 要 15 分钟一次，minIntervalMs=900_000 → 每 15 分钟才真正跑一次
 */
const SCHEMES = {

  // ============ fire_guard 篝火守卫 ============
  // 场景 A（紧张）: drive = -0.3*15 + 0.25*92 + 0.5*12 - 0.2*80 + 0.2*0 = 8.5 → 正驱动
  // 场景 B（舒适）: drive = -0.3*80 + 0.25*30 + 0.5*10 - 0.2*20 + 0.2*0 = -15.5 → 负驱动
  // 场景 C（托管+紧张）: drive = -0.3*15 + 0.25*92 + 0.5*20 - 0.2*90 + 0.2*100 = 46 → 强正驱动
  fire_guard: {
    weights: {
      [DENDRITES.WOOD_LEFT]:    -0.3,    // 柴多 → 安心 → 驱动负
      [DENDRITES.BURN_URGENCY]: +0.25,   // 燃烧紧张度高 → 驱动正
      [DENDRITES.TEMP_GAP]:     +0.5,    // 冷痛感 → 需要火 → 驱动正
      [DENDRITES.FATIGUE]:      -0.2,    // 累 → 抑制（别频繁喊他）
      [DENDRITES.HOSTED]:       +0.2,    // 托管中 → 可以自动添柴
    },
    threshold: 65,
    decay: 0.005,         // ⚠️ 关键调整：原 0.02 太大 → 紧张感一次 tick 就冲 100
                          // 0.005 = 200 秒衰减一半，给 5 分钟频率下的紧张感留积累空间
    cooldownMs: 180_000,
    minIntervalMs: 300_000,  // 5 分钟（原 1 分钟太快）
  },

  // ============ water_seeker 找水 ============
  // 口渴度高 + 附近有泉眼 → 驱动正；在洞内有近水源 → 驱动负
  water_seeker: {
    weights: {
      [DENDRITES.THIRST]:       +0.4,    // 口渴 → 强驱动
      [DENDRITES.SPRING_DIST]:  -0.3,    // 距泉眼远 → 弱驱动（知道得跑一趟）
      [DENDRITES.IN_SHELTER]:   -0.5,    // 在洞内（洞里通常有近水源）→ 抑制
      [DENDRITES.HOSTED]:       +0.2,    // 托管中 → 自动去喝
    },
    threshold: 70,
    decay: 0.004,           // 15 分钟 tick 一次，0.004 → 紧张感积累慢但持久
    cooldownMs: 600_000,      // 10 分钟冷却（别频繁去喝水）
    minIntervalMs: 900_000,   // 15 分钟（水是 2 小时周期，但找水决策不需要每 1 分钟）
  },

  // ============ food_gather 觅食 ============
  // 饥饿度高 + 附近有野果 → 驱动正；附近有兽群（有猎杀潜力）→ 更高
  food_gather: {
    weights: {
      [DENDRITES.HUNGER]:       +0.4,
      [DENDRITES.BERRY_NEARBY]: +0.3,    // 野果在 300px 内 → 可以去采
      [DENDRITES.HERD_NEARBY]:  +0.2,    // 兽群在 500px 内 → 可以尝试惊鹿
      [DENDRITES.IN_SHELTER]:   -0.1,
      [DENDRITES.HOSTED]:       +0.2,
      [DENDRITES.FATIGUE]:      -0.25,   // 累了别乱跑
    },
    threshold: 68,
    decay: 0.004,
    cooldownMs: 600_000,
    minIntervalMs: 900_000,   // 15 分钟
  },

  // ============ player_sleep 睡眠 ============
  // 睡眠满足度低 + 夜间 + 在洞内 → 驱动正；白天 → 驱动负
  player_sleep: {
    weights: {
      [DENDRITES.SLEEP]:        -0.3,    // 睡眠满足度越低 → 越需要睡（反向权重）
      [DENDRITES.NIGHT]:        +0.4,    // 夜间 → 驱动正（是睡觉时间）
      [DENDRITES.IN_SHELTER]:   +0.4,    // 在洞内 → 安全可以睡
      [DENDRITES.FATIGUE]:      +0.3,    // 累 → 驱动正
      [DENDRITES.HOSTED]:       +0.15,
    },
    threshold: 65,
    decay: 0.003,           // 睡眠是缓慢积累的过程，衰减慢
    cooldownMs: 900_000,      // 15 分钟冷却
    minIntervalMs: 900_000,   // 15 分钟
  },
};

module.exports = { SCHEMES };
