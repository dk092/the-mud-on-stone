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
  // —— N1/N2 托管照料（kind: trap_setter / meat_process，2026-09-26 补齐出口）——
  //   ⚠️ 这两个 kind 早在 v0.7 就注册、建实例、喂信号，但 KIND_TO_AXONS 里**从没登记过** ⇒
  //      pickFor 返回 null ⇒ firing 完直接被丢掉，连一声都不出（"写了没接线"第三个实例，
  //      QQ-5 弧上排查查出）。本轮只补**出口**，⛔ 不补自动动作：
  //      "自动设陷阱 / 自动选保存方式"是设计意图，但要不要真替玩家动手、替谁动手，
  //      属于玩法决策；这里先让它们把话说明白，等作者定夺再升级。
  TRAP_SET_SUGGEST:  'trap_set_suggest',    // 这一带有兽群踩点 → 可以挖坑（只提点，⛔ 不代动手）
  MEAT_PROCESS_NOW:  'meat_process_now',    // 腰间/脚边有鲜肉 → 趁鲜处理（只提点，⛔ 不代加工）

  // —— 命名系统（kind: name_observer）
  NAME_REMINDER:      'name_reminder',      // 附近有已命名的族人、场景与称呼语义吻合 → 想起他

  // ============ 生态神经元库（2026-09-25 · M0.4）============
  // —— A 族 · 生态系统级（global，世界的念头，多数只发叙事）——
  PREDATOR_WANDER:    'predator_wander',    // A1 弱档：狼/鬣狗在远处徘徊（猎物少了但还能撑）
  PREDATOR_MIGRATE:   'predator_migrate',   // A1 强档：掠食者动身南迁（叙事；reducePopulation=false 不减群）
  SCAVENGER_CIRCLE:   'scavenger_circle',   // A2 弱档：夜里嗅到尸味、远远试探
  SCAVENGER_FEAST:    'scavenger_feast',    // A2 强档：掠食者驻留分食弃尸
  CASCADE_SHIFT:      'cascade_shift',      // A3：大型稀缺→植被/小动物占比在变（写 ecology 级联标记）
  HERD_MIGRATE:       'herd_migrate',       // A4：兽群想动身迁徙
  WINTER_HARD:        'winter_hard',        // A5：严冬全生态饿肚子张力（调夜袭权重，仍走 L1）
  // —— B 族 · 动物行为级（herd，每群一个）——
  HERD_CALVE:         'herd_calve',         // B1：到繁殖季了（走 fauna 既有繁殖路径）
  HERD_ALERT:         'herd_alert',         // B2 弱档：兽群抬头警觉
  HERD_STAMPEDE:      'herd_stampede',      // B2 强档：兽群惊逃
  HIBERNATE:          'hibernate',          // B3：洞熊找洞蛰伏
  // —— C 族 · 人类-生态接口 ——
  OVERHUNT_NOTICE:    'overhunt_notice',    // C1：过度狩猎的世界叙事（全服）
  BURY_SUGGEST:       'bury_suggest',       // C2 弱档：身边弃尸，该埋了（提醒）
  HAUL_BACK:          'haul_back',          // C2 强档：托管自动把尸体拖走掩埋
  FORAGE_SMALL:       'forage_small',       // C3 弱档：大型不够，试试小动物/植物
  TRY_PLANT:          'try_plant',          // C3 强档：连小东西都紧，该琢磨别的吃食了（叙事）
  CULL_WARNING:       'cull_warning',       // C4：带崽母兽的克制念头（纯叙事，不强制）
  TEND_SPROUT:        'tend_sprout_axon',    // C5：去照看那株芽（eraGate:2）
  RETURN_TO_PATCH:    'return_to_patch',    // C6：老去那几丛专采的植物（eraGate:2）
  // —— D 族 · 知识校正 ——
  CONSENSUS_BIAS:     'consensus_bias',     // D1：群体生态共识形成校正先验（只调归一化）
  KNOWLEDGE_HINT:     'knowledge_hint',     // D2：换季/异常 → 想去查生态学科

  // ============ C3 · 知识反哺行为族（2026-09-25）============
  HERD_DETOUR:        'herd_detour',        // 象群知道那处坑 → 远远绕开（叙事；实际换道走 fauna 既有管道）
  TRIBE_VIGILANT:     'tribe_vigilant',     // 部落手里有威胁预警 → 夜里多留个心眼（叙事）

  // ============ C3 · 无出口补全（2026-09-26）============
  //  这 3 个 kind 早在 v0.7 就注册、建实例、喂信号，但 KIND_TO_AXONS 里**从没登记过**
  //    ⇒ pickFor 返回 null ⇒ firing 完直接被丢掉，连一声都不出（"写了没接线"的第三个实例）。
  //  ⚠️ 与 N1/N2 同纪律：本轮只补**出口**，⛔ 不补自动动作——
  //    "自动修墙 / 自动采药 / 想种地"是玩法决策，要不要在作者拍板后升级，先让它们把话说明白。
  SEED_CURIOUS_GO:        'seed_curious_go',        // 脚边冒出没见过的芽 → 想试试能不能种（叙事；eraGate:2 当前 dormant）
  SHELTER_REPAIR_SUGGEST: 'shelter_repair_suggest', // 洞口缺口大 → 该补了（只提点，⛔ 不代动手）
  MEDICAL_TREAT_SUGGEST:  'medical_treat_suggest',  // 洞里有伤员/病人 → 该采药敷药了（只提点，⛔ 不代治）

  // ============ A2 · 战斗神经元族（eraGate:2，stage1 恒 dormant）============
  //  ⚠️ 这些 kind 早在 v0.8.2 就注册了，但 AXONS 对象里**从没定义过**——
  //     KIND_TO_AXONS 引用的是 undefined，pickFor 也返回 undefined。
  //     当前 battle_* 六族恒 dormant（stage1 不解锁）所以不发作；
  //     一旦 eraGate 升到 stage2，firing 出来的就是 undefined ⇒ 静默失败。
  //     现在补是零风险（dormant 永不 firing），解除 dormant 再补就是线上事故。
  BATTLE_SCOUT_GO:     'battle_scout_go',      // 派人去探敌情
  BATTLE_ALERT_STAND:  'battle_alert_stand',   // 弱档：警惕起来（还没到硬刚）
  BATTLE_ALERT_HIGH:   'battle_alert_high',    // 强档：敌众/贴脸，高度戒备
  BATTLE_ATTACK_GO:    'battle_attack_go',     // 该出手了
  BATTLE_PURSUE_GO:    'battle_pursue_go',     // 追击败敌
  BATTLE_RETREAT_GO:   'battle_retreat_go',    // 撤
  BATTLE_RALLY_GO:     'battle_rally_go',      // 聚过来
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
  // N1/N2：2026-09-26 补齐出口（此前缺登记 ⇒ pickFor=null ⇒ 静默失败）
  trap_setter:    [AXONS.TRAP_SET_SUGGEST],
  meat_process:   [AXONS.MEAT_PROCESS_NOW],
  // —— 生态神经元库（M0.4）——
  predator_follow_prey: [AXONS.PREDATOR_WANDER, AXONS.PREDATOR_MIGRATE],
  scavenger_attracted:  [AXONS.SCAVENGER_CIRCLE, AXONS.SCAVENGER_FEAST],
  ecosystem_cascade:    [AXONS.CASCADE_SHIFT],
  herd_migrate_pressure:[AXONS.HERD_MIGRATE],
  winter_scarcity:      [AXONS.WINTER_HARD],
  seasonal_breeder:     [AXONS.HERD_CALVE],
  prey_flight_stress:   [AXONS.HERD_ALERT, AXONS.HERD_STAMPEDE],
  hibernation_seek:     [AXONS.HIBERNATE],
  overhunt_warn:        [AXONS.OVERHUNT_NOTICE],
  corpse_hygiene:       [AXONS.BURY_SUGGEST, AXONS.HAUL_BACK],
  forage_broaden:       [AXONS.FORAGE_SMALL, AXONS.TRY_PLANT],
  selective_hunt_hint:  [AXONS.CULL_WARNING],
  tend_sprout:          [AXONS.TEND_SPROUT],
  domestication_drift:  [AXONS.RETURN_TO_PATCH],
  ecology_consensus:    [AXONS.CONSENSUS_BIAS],
  knowledge_seek_ecology:[AXONS.KNOWLEDGE_HINT],
  // —— C3 · 知识反哺行为族 ——
  herd_trap_avoid:      [AXONS.HERD_DETOUR],
  tribe_vigilant:       [AXONS.TRIBE_VIGILANT],
  // —— C3 · 无出口补全（2026-09-26）——
  seed_curious:         [AXONS.SEED_CURIOUS_GO],
  shelter_repair:       [AXONS.SHELTER_REPAIR_SUGGEST],
  medical_treat:        [AXONS.MEDICAL_TREAT_SUGGEST],
  // —— A2 · 战斗神经元族（eraGate:2，stage1 恒 dormant）——
  battle_scout:   [AXONS.BATTLE_SCOUT_GO],
  battle_alert:    [AXONS.BATTLE_ALERT_STAND, AXONS.BATTLE_ALERT_HIGH],
  battle_attack:  [AXONS.BATTLE_ATTACK_GO],
  battle_pursue:   [AXONS.BATTLE_PURSUE_GO],
  battle_retreat:  [AXONS.BATTLE_RETREAT_GO],
  battle_rally:    [AXONS.BATTLE_RALLY_GO],
};

function pickFor(kind, strength) {
  const allowed = KIND_TO_AXONS[kind] || [];
  if (!allowed.length) return null;
  switch (kind) {
    case 'fire_guard':
      if (strength >= 85) return AXONS.FIRE_CRITICAL;
      if (strength >= 60)  return AXONS.FIRE_OUT_WARNING;
      return AXONS.FIRE_NEED_WOOD;
    // —— 生态库分档（strength≥75 走高档，否则弱档）——
    case 'predator_follow_prey':
      return strength >= 75 ? AXONS.PREDATOR_MIGRATE : AXONS.PREDATOR_WANDER;
    case 'scavenger_attracted':
      return strength >= 75 ? AXONS.SCAVENGER_FEAST : AXONS.SCAVENGER_CIRCLE;
    case 'prey_flight_stress':
      return strength >= 75 ? AXONS.HERD_STAMPEDE : AXONS.HERD_ALERT;
    case 'corpse_hygiene':
      return strength >= 75 ? AXONS.HAUL_BACK : AXONS.BURY_SUGGEST;
    case 'forage_broaden':
      return strength >= 75 ? AXONS.TRY_PLANT : AXONS.FORAGE_SMALL;
    // —— A2 · 战斗族分档：警戒强档（敌众/贴脸）走 HIGH，否则 STAND ——
    case 'battle_alert':
      return strength >= 70 ? AXONS.BATTLE_ALERT_HIGH : AXONS.BATTLE_ALERT_STAND;
    default:
      return allowed[0];
  }
}

module.exports = { AXONS, KIND_TO_AXONS, pickFor };
