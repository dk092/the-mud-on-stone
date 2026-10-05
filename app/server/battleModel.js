// server/battleModel.js —— 代差战斗模型（A2 · docs/19 §3.3/3.4）
// ============================================================================
// 【⛔ DORMANT · 当前未接线（dormant）—— 勿误判为"已接线"】
//   本模块的 compare() / computeSidePower() 目前**没有任何生产调用方**（零活调用）。
//   唯一 require 出现在测试脚本 _verify/_verify_battle_model.js，不构成接线。
//   其他文件（neuron/dendrites.js、neuron/schemes.js、huntBattle.js）只在**注释**里
//   引用"数值在 battleModel.js"，并非真实调用。
//
//   【为什么冻结】D7 伤亡规则未接（casualtyRule 仍为 null，伤亡记账待作者拍板后接
//   battleRuntime 钩子）；D6 指挥模式仅有 COMMAND_MODE_STUB 占位。故整模块有意
//   冻结，不参与线上对局—— 写了不等于接了。
//
//   【与 neuron 台账的关系】对抗层 battle_* 六族在 neuron/registry（schemes.js）已标
//   dormant，本模块与之呼应。dormant 占比哨兵见 _verify/_verify_neuron_registered.js
//   （须 ≤ 20%）。
//
//   【将来接线时】① 先由作者拍板 D6/D7，② 接入 battleRuntime 的 casualtyRule 钩子，
//   ③ 再把 neuron/registry 里对应 battle_* 的 dormant 标记摘掉（双向契约：接了线就
//   回来改台账），④ 跑 _verify_neuron_registered.js 确认台账与调用点一致。
// ============================================================================
// 【为什么需要它】
//   docs/19 §3.1 的核心洞察：小规模高生产力入侵低生产力，与狩猎猛犸是同一类事件。
//   复用层要承载"高生产力 vs 低生产力"的胜负手——骑兵 vs 步兵、地形修正、季节限制、士气。
//   本模块是**纯数值/纯函数**层：给定两方战力 + 战场 + 季节 + 士气，算出一个
//   **战力比**与**战局倾向档位**。它是 L1 的"胜负手计算"，绝不把数字弹给玩家（铁律 1）。
//
// 【铁律 1 · 无数值化】本模块对外只产出"档位"（overwhelm/edge/even/...）与内部 ratio；
//   战报由 battleRuntime/onTick 翻译成叙事。玩家永远看不到"3.0 vs 1.0"这种数。
//
// 【D6 指挥模式 · 开放决策点（待作者拍板）】
//   讨论倾向：玩家下大方向 + AI 执行细节。本模块**不内置任何指挥细节**，
//   只算"哪边占优"。指挥如何落地（谁点攻击、AI 怎么跑位）留给作者拍板后接。
//   导出 COMMAND_MODE_STUB 常量标注"待拍板"，不得在别处当成已定案读。
//
// 【D7 伤亡规则 · 开放决策点（不得擅自设默认值）】
//   本模块**不算伤亡**。A1 已把 settlement.casualtyRule 参数化为 null；
//   本模型只给战力比/倾向，伤亡如何记账（永久死亡？可补充？）由作者拍板后接
//   battleRuntime 的 casualtyRule 钩子。这里绝不套"永久死亡+繁衍补充"。
//
// 【四个分歧点（docs/19 §3.4）必须参数化】本模块 compare() 的 ctx 接受：
//   ① defenderIntelligence: 'instinct' | 'tactical'  防御方智能层次
//   ② consequenceDepth:     'event' | 'lasting'      后果深度（回传，由结算/史官消费）
//   ③ targetKillable:       boolean                  目标可灭性（猛犸可杀 / 部落只能击退掠夺）
//   ④ thirdParty:           array                   第三方参与方（透传给运行时）
// ============================================================================

'use strict';

// —— 兵种基础战力（内部常数，绝不进玩家文案）——
// 代差的来源：高生产力（驯养马匹/金属/组织）折算成"人均战力系数"。
// 这是整个模型里最需要运营后续压测校准的一组数——先给可复算的初值。
const UNIT_TYPE_BASE = Object.freeze({
  cavalry:               3.0,   // 新石器骑兵：驯养马匹 + 冲击/机动（高生产力入侵方典型）
  infantry_neolithic:    1.8,   // 新石器耕战步兵：定居、有剩余、有组织
  infantry_paleolithic:  1.0,   // 旧石器部落：矛/投石/陷阱（基准 1.0）
  mammoth:               2.5,   // PVE 巨兽基准（供 A3 狩猎对照，不是兵种）
});

// —— 地形修正（按角色 + 兵种交互）——
//  defender：据守方在该地形的加成；attacker：进攻方在该地形的折减；
//  cavalryMul：骑兵在该地形的机动/冲击修正（旷野冲锋 ×1.5，林道山地几乎废掉）。
//  设计意图（docs/19 §3.6）：旧石器的防御抓手 = 洞窟/山地/密林/陷阱——
//  代差虽大，但弱方靠地形能把"碾压"拉回"相持"。
const TERRAIN_MODS = Object.freeze({
  open:      { attacker: 1.0, defender: 1.0, cavalryMul: 1.5 },  // 旷野：骑兵冲锋场
  plain:     { attacker: 1.0, defender: 1.0, cavalryMul: 1.4 },  // 平原：骑兵仍占优
  forest:    { attacker: 0.8, defender: 1.3, cavalryMul: 0.6 },  // 密林：骑兵废、步兵据险
  mountain:  { attacker: 0.7, defender: 1.4, cavalryMul: 0.5 },  // 山地：骑兵难行
  rough:     { attacker: 0.9, defender: 1.1, cavalryMul: 0.7 },  // 破碎地形
  cave:      { attacker: 0.5, defender: 1.6, cavalryMul: 0.8 },  // 洞窟据守：强攻折半
  fortified: { attacker: 0.6, defender: 1.5, cavalryMul: 0.8 },  // 工事：强攻折减
});

// —— 季节限制（只作用于"出门远征"的进攻方；守方在自家不受影响）——
// 深冬远征 = 人马困顿、补给线长 → 代差被季节削掉一截。这是"季节限制"的落点。
const SEASON_MODS = Object.freeze({
  spring:    1.0,
  summer:    1.1,   // 夏草丰、马壮：远征最顺
  autumn:    1.0,
  winter:    0.7,
  deepwinter:0.5,   // 深冬：远征几近不可行
});

// —— 战局倾向档位（ratio = 攻/守 战力比）——
const TIERS = Object.freeze({
  OVERWHELM:    'overwhelm',     // ratio ≥ 2.5：代差碾压
  EDGE:         'edge',          // 1.5 ≤ ratio < 2.5：优势在我
  EVEN:         'even',          // 0.67 ≤ ratio < 1.5：相持 / 同文明对拼
  DISADVANTAGE: 'disadvantage',  // 0.4 ≤ ratio < 0.67：我处下风
  ROUT:         'rout',          // ratio < 0.4：反被击溃
});

// D6 指挥模式——开放决策点，绝不擅自当默认值读。
const COMMAND_MODE_STUB = Object.freeze({
  decision: null,   // null = 待作者拍板；候选 'player_direction_ai_detail'（讨论倾向）
  note: '指挥模式（开放决策点）待作者拍板：讨论倾向"玩家下大方向 + AI 执行细节"，未定案',
});

/** 士气 → 战力乘子：[0,100] 映射到 [0.7, 1.3]，中点(50)=1.0。 */
function moraleMul(morale) {
  const m = morale == null ? 50 : Math.max(0, Math.min(100, morale));
  return 0.7 + (m / 100) * 0.6;
}

/** 查地形修正（未知地形退回 open，避免 NaN）。 */
function terrainMod(terrain) {
  return TERRAIN_MODS[terrain] || TERRAIN_MODS.open;
}

/** 查季节修正（未知季节退回 1.0）。 */
function seasonMul(season) {
  return SEASON_MODS[season] == null ? 1.0 : SEASON_MODS[season];
}

/** 是否为骑兵类单位（吃 cavalryMul）。 */
function isCavalryType(type) {
  return type === 'cavalry';
}

/**
 * 算一侧的战力（内部量，绝不直接展示）。
 * @param {object} side  { type, count, quality, morale }
 *   type:    UNIT_TYPE_BASE 的键
 *   count:   人数 / 头数
 *   quality: 装备/训练系数（0.8~1.2，默认 1.0）
 *   morale:  士气 [0,100]，默认 50
 * @param {string} role  'attacker' | 'defender'
 * @param {object} ctx   { terrain, season, defenderIntelligence }
 */
function computeSidePower(side, role, ctx = {}) {
  const type = side.type || 'infantry_paleolithic';
  const base = UNIT_TYPE_BASE[type] == null ? 1.0 : UNIT_TYPE_BASE[type];
  const count = Math.max(0, side.count || 0);
  const quality = side.quality == null ? 1.0 : side.quality;

  let power = base * count * quality;

  const tmod = terrainMod(ctx.terrain);
  // 地形：按角色给据守/进攻修正
  power *= (role === 'defender' ? tmod.defender : tmod.attacker);
  // 骑兵：再吃一层地形机动修正（旷野冲、林道废）
  if (isCavalryType(type)) power *= tmod.cavalryMul;
  // 季节：只削远征的进攻方（守方在自家不受季节远征惩罚）
  if (role === 'attacker') power *= seasonMul(ctx.season);
  // 士气
  power *= moraleMul(side.morale);
  // 分歧点①：防御方智能层次——战术性防御（部落）吃地形/伏击加成；本能（兽群）不吃
  if (role === 'defender' && ctx.defenderIntelligence === 'tactical') power *= 1.25;

  return power;
}

/**
 * 对比两方，给出战力比与战局倾向档位。
 * @param {object} attacker  { type, count, quality, morale }
 * @param {object} defender  { type, count, quality, morale }
 * @param {object} ctx
 *   @param {string} ctx.terrain               地形键
 *   @param {string} ctx.season               季节键
 *   @param {string} [ctx.defenderIntelligence] 'instinct'|'tactical'（分歧点①）
 *   @param {string} [ctx.consequenceDepth]     'event'|'lasting'（分歧点②，透传）
 *   @param {boolean}[ctx.targetKillable]       分歧点③（透传；猛犸 true / 部落 false）
 *   @param {array}  [ctx.thirdParty]           分歧点④第三方（透传）
 * @returns {{
 *   attackerPower:number, defenderPower:number, ratio:number,
 *   tier:string, playerFacing:object
 * }}
 *   playerFacing 只放"档位叙事所需的定性结论"，不放原始比率/战力（铁律 1）。
 */
function compare(attacker, defender, ctx = {}) {
  const attackerPower = computeSidePower(attacker, 'attacker', ctx);
  const defenderPower = computeSidePower(defender, 'defender', ctx);

  // 防除零：没人 ⇒ 0 战力。守方为 0 而攻方 >0 ⇒ 攻方碾压（无可守）。
  const ratio = defenderPower <= 0
    ? (attackerPower > 0 ? 99 : 1)
    : attackerPower / defenderPower;

  let tier;
  if (ratio >= 2.5) tier = TIERS.OVERWHELM;
  else if (ratio >= 1.5) tier = TIERS.EDGE;
  else if (ratio >= 0.67) tier = TIERS.EVEN;
  else if (ratio >= 0.4) tier = TIERS.DISADVANTAGE;
  else tier = TIERS.ROUT;

  return {
    attackerPower,
    defenderPower,
    ratio,
    tier,
    // 分歧点透传：运行时/史官据此决定后果深度、是否可灭、第三方介入
    divergence: {
      defenderIntelligence: ctx.defenderIntelligence || 'instinct',
      consequenceDepth: ctx.consequenceDepth || 'event',
      targetKillable: ctx.targetKillable == null ? true : !!ctx.targetKillable,
      thirdParty: Array.isArray(ctx.thirdParty) ? ctx.thirdParty.slice() : [],
    },
    // 给战报层的定性方向（无数值）：这仗谁占优 / 占优到什么程度
    playerFacing: {
      lean: tier,   // 叙事模板按这个档位选措辞，不读 ratio
    },
  };
}

module.exports = {
  UNIT_TYPE_BASE,
  TERRAIN_MODS,
  SEASON_MODS,
  TIERS,
  COMMAND_MODE_STUB,
  moraleMul,
  computeSidePower,
  compare,
};
