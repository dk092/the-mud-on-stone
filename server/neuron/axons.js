'use strict';
// ======================================================================
// 轴突输出 & 事件路由
// ----------------------------------------------------------------------
// 神经元触发后输出 AXON 事件 → 由约束外壳（handleAxon）校验
// ======================================================================

const AXONS = {
  // —— 篝火守卫（kind: fire_guard）
  FIRE_NEED_WOOD:    'fire_need_wood',     // 篝火需要添柴
  FIRE_OUT_WARNING:   'fire_out_warning',  // 篝火即将熄灭
  FIRE_CRITICAL:       'fire_critical',     // 篝火危急（strength > 85）

  // —— 玩家行为（kind: player_care，P1 开发）
  PLAYER_SLEEP_NEAR:  'player_sleep_near', // 建议睡觉
  PLAYER_COLD:        'player_cold',       // 玩家冷
  PLAYER_FATIGUED:    'player_fatigued',   // 玩家累
};

// 神经元 kind → 可触发的 axon 映射
// 神经元只输出它"有能力"输出的轴突（防止意外）
const KIND_TO_AXONS = {
  fire_guard: [AXONS.FIRE_NEED_WOOD, AXONS.FIRE_OUT_WARNING, AXONS.FIRE_CRITICAL],
  player_care: [AXONS.PLAYER_SLEEP_NEAR, AXONS.PLAYER_COLD, AXONS.PLAYER_FATIGUED],
};

/**
 * 根据神经元 kind 和触发强度选一个合适的 axon。
 * 同一神经元 kind 可能有多个级别的输出（一般 → 紧急）。
 */
function pickFor(kind, strength) {
  const allowed = KIND_TO_AXONS[kind] || [];
  if (!allowed.length) return null;

  switch (kind) {
    case 'fire_guard':
      if (strength >= 85) return AXONS.FIRE_CRITICAL;
      if (strength >= 60)  return AXONS.FIRE_OUT_WARNING;
      return AXONS.FIRE_NEED_WOOD;
    default:
      return allowed[0];  // 第一级输出
  }
}

module.exports = {
  AXONS,
  KIND_TO_AXONS,
  pickFor,
};
