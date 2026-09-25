'use strict';
// ======================================================================
// 轴突输出 & 事件路由
// ----------------------------------------------------------------------
// 神经元触发后输出 AXON 事件 → 由约束外壳（handleAxon）校验
// 新增 kind 必须同步加 KIND_TO_AXONS 和 pickFor 的 case
// ======================================================================

const AXONS = {
  // —— 篝火守卫（kind: fire_guard）
  FIRE_NEED_WOOD:    'fire_need_wood',
  FIRE_OUT_WARNING:   'fire_out_warning',
  FIRE_CRITICAL:       'fire_critical',

  // —— 找水（kind: water_seeker）
  WATER_SEEK_GO:      'water_seek_go',     // 应该去找水了（strength 分级：一般→必须）

  // —— 觅食（kind: food_gather）
  FOOD_GATHER_GO:     'food_gather_go',     // 应该去采果/惊鹿了

  // —— 睡眠（kind: player_sleep）
  SLEEP_GO:           'sleep_go',           // 应该进洞睡了

  // —— 保暖（kind: player_warmth）
  WARMTH_SEEK_GO:     'warmth_seek_go',     // 冷了，该找火/进洞/穿衣服

  // —— 健康（kind: player_health）
  HEALTH_SEEK_GO:     'health_seek_go',     // 伤了/病了，该养了

  // —— 营地防御（kind: camp_defense）
  CAMP_BARRICATE:     'camp_barricate',     // 洞口危险，该加固了（搬枯枝/石头）

  // —— 坏食管理（kind: food_rot_guard，v0.7.21）
  FOOD_ROT_GUARD:     'food_rot_guard',     // 身边吃食要坏了：在线提醒处置 / 托管自动清掉坏食

  // —— 命名系统（kind: name_observer）
  NAME_REMINDER:      'name_reminder',      // 附近有已命名的族人、场景与称呼语义吻合 → 想起他
};

const KIND_TO_AXONS = {
  fire_guard:     [AXONS.FIRE_NEED_WOOD, AXONS.FIRE_OUT_WARNING, AXONS.FIRE_CRITICAL],
  water_seeker:   [AXONS.WATER_SEEK_GO],
  food_gather:    [AXONS.FOOD_GATHER_GO],
  player_sleep:   [AXONS.SLEEP_GO],
  player_warmth:  [AXONS.WARMTH_SEEK_GO],
  player_health:  [AXONS.HEALTH_SEEK_GO],
  camp_defense:   [AXONS.CAMP_BARRICATE],
  food_rot_guard: [AXONS.FOOD_ROT_GUARD],
  name_observer:  [AXONS.NAME_REMINDER],
};

function pickFor(kind, strength) {
  const allowed = KIND_TO_AXONS[kind] || [];
  if (!allowed.length) return null;
  switch (kind) {
    case 'fire_guard':
      if (strength >= 85) return AXONS.FIRE_CRITICAL;
      if (strength >= 60)  return AXONS.FIRE_OUT_WARNING;
      return AXONS.FIRE_NEED_WOOD;
    default:
      return allowed[0];
  }
}

module.exports = { AXONS, KIND_TO_AXONS, pickFor };
