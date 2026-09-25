'use strict';
// ======================================================================
// 树突键 & 规范化函数
// ----------------------------------------------------------------------
// 所有神经元的输入都必须先"归一化到 [0,100]"——这样权重才有可比性，
// 权重数值才能"调参"而不是每次改公式。
// ======================================================================

const DENDRITES = {
  // —— 篝火相关（单位时间实体）
  WOOD_LEFT:        'wood_left',         // 柴堆剩余根数 [0..∞)
  BURN_SEC_LEFT:    'burn_sec_left',     // 当前燃烧剩余秒数 [0..perLog]（剩余量）
  BURN_URGENCY:     'burn_urgency',      // = 100 - BURN_SEC_LEFT%（紧张度：越紧张值越大）
  WOOD_PER_LOG:     'wood_per_log',      // 常量：每根柴燃烧秒数
  TEMP_BODY:        'temp_body',         // 玩家体温感受 [0..100]
  TEMP_ENV:         'temp_env',          // 环境温度摄氏度 [-30..40]
  TEMP_GAP:         'temp_gap',          // 冷痛强度（温差归一化）
  FIRE_WARM:        'fire_warm',         // 附近火塘暖不暖（0/1 或温度差）
  // —— 玩家状态（角色级）
  FATIGUE:          'fatigue',           // 疲劳度 [0..100]
  SLEEP:            'sleep',             // 睡眠满足度 [0..100]
  HUNGER:           'hunger',            // 需求度（=100−饱腹度，越大越饿）[0..100]
  THIRST:           'thirst',            // 需求度（=100−润泽度，越大越渴）[0..100]
  IN_SHELTER:       'in_shelter',        // 是否在洞内（0/1）
  HOSTED:           'hosted',            // 是否托管中（0/1）
  HEALTH:           'health',            // 健康 [0..100]
  // —— 事件（离散触发）
  FIRE_NEAR:        'fire_near',         // 附近有无火塘（0/1）
  NIGHT:            'night',             // 是否夜间（0/1）
  WILD_ANIMAL_NEAR: 'wild_animal_near',  // 附近是否有野兽（0/1）
  // —— 附近实体（归一化到 [0,100]：距离越近值越大）
  SPRING_DIST:      'spring_dist',       // 最近泉眼的接近程度（0=远, 100=在脚下）
  BERRY_NEARBY:     'berry_nearby',      // 300px 内是否有野果树（0/100）
  HERD_NEARBY:      'herd_nearby',       // 500px 内是否有兽群（0/100）
  CLOTHES_WARMTH:   'clothes_warmth',    // 衣物保暖度（0=无, 30=poor, 70=fair, 100=fine）
  ILLNESS:          'illness',           // 是否染病（0/100）
  WOUNDED:          'wounded',           // 是否濒死窗口（0/100）
  // —— camp_defense 用（营地防御）
  OBSTACLE_GAP:     'obstacle_gap',      // 洞口工事缺口度（0=严严实实, 100=空荡荡）
  FIRE_OUT:         'fire_out',          // 洞口火熄（0=燃着, 100=熄了）
  MEAT_ATTRACT:     'meat_attract',      // 洞口附近有肉/尸体吸引（0/100）
  RECENT_RAID:      'recent_raid',       // 刚被袭过（RAID_COOLDOWN 内=100）
  HOSTED_COUNT:     'hosted_count',      // 洞内托管族人数量（0=没人手, 100=4+人）
  // —— P1 Level A/B 新增（猛犸灭绝感知）——
  MAMMOTH_DENSITY:  'mammoth_density',   // 全局猛犸种群密度 (0=全灭, 100=巅峰)
  HUMAN_IMPACT:     'human_impact',       // 玩家狩猎累计压力 (0=没杀过, 100=杀尽)
  CLIMATE_IMPACT:   'climate_impact',     // 栖息地收缩度 (0=原始, 100=草原近乎消失)
  IRRECOVERABLE:    'irrecoverable',      // 象群是否已不可恢复 (0/100)
  // —— L1/L2 完备化（2026-09-22，架构师）——
  POPULATION_PRESSURE: 'population_pressure', // **当前**狩猎强度（衰减量，不是累计量）(0=无人猎, 100=饱和)
  SEASONAL_SHIFT:     'seasonal_shift',       // 换季突变强度 (0=季中平稳, 100=正在换季)
  FIRST_SEED_TRY:     'first_seed_try',       // 近旁有从没见过的芽 (0=没有, 100=就在脚边)
                                              //   raw 可带 consensusBotany(0..100, L3 共识引擎
                                              //   behavior-consensus.getConsensusSignals 注入的群体
                                              //   粟作关注度)作调制项；不是独立 dendrite 键。
  // —— v0.7.21 坏食管理（food_rot_guard）——
  FOOD_ROT:           'food_rot',             // 身边吃食的腐坏紧迫度 (0=都新鲜, 100=已经有坏的了)
  FOOD_SAFETY:        'food_safety',          // 认不认得出吃食坏了 (0/100) —— 作**前提条件**用
  // —— 命名系统（name_observer）——
  NAME_RECOGNIZED:      'name_recognized',       // 该玩家是否已被族群认领称呼 (0=没名字, 100=已有称呼)
  NAME_SEMANTIC_MATCH:  'name_semantic_match',   // 当前场景与该玩家称呼语义的匹配度 (0-100)
};

// ======================================================================
// 归一化：把任意原始数值映射到 [0, 100]
// 原则：**越大越"需要/应该"是 100；越小越"没有/不需要"是 0**
// ======================================================================

/**
 * @param {string} key    DENDRITES 里的键
 * @param {*}      raw    原始值
 * @param {object} [ctx]  可选上下文（需要额外参数时用）
 */
function normalize(key, raw, ctx = {}) {
  switch (key) {
    // ---- 篝火 ----
    case DENDRITES.WOOD_LEFT: {
      // 柴堆 0~10 根 → 0~100，封顶 20 根全满
      const perLog = ctx.perLog ?? 3600;
      const max = ctx.maxWood ?? 20;
      return clamp0100((raw ?? 0) / max * 100);
    }
    case DENDRITES.BURN_SEC_LEFT: {
      // 剩余量 %（越大越安心）
      const perLog = ctx.perLog ?? 3600;
      return clamp0100((raw ?? 0) / perLog * 100);
    }
    case DENDRITES.BURN_URGENCY: {
      // 紧张度 %（越大越紧张）= 100 - 剩余量%
      const perLog = ctx.perLog ?? 3600;
      return clamp0100(100 - (raw ?? 0) / perLog * 100);
    }
    case DENDRITES.WOOD_PER_LOG:
      return 50;  // 常量，固定值不参与权重讨论
    case DENDRITES.TEMP_BODY:
      return clamp0100(raw ?? 0);  // 本身已在 [0,100]
    case DENDRITES.TEMP_ENV: {
      // 环境温度 ℃ [-30..40] 映射到 [0..100]；冷=0，热=100
      return clamp0100(((raw ?? 0) + 30) / 70 * 100);
    }
    case DENDRITES.TEMP_GAP: {
      // 冷痛强度：环境**摄氏**温度越低越强。26℃ 起感、−16℃ 满标度（≈ 1 点 / 0.42℃）。
      // 【2026-09-22 修】旧式 gap = body/2.5 − (env+30)：量程窄（−15℃ 以下才非零）、
      //   且依赖调用方传 ctx.body —— 而 world.js 从未给 fire_guard 传 tempGap，
      //   ⇒ 该权重在生产里**恒为 0（空转）**，"冷才要火"这一条从来没生效过。
      //   现改为只吃"环境摄氏温度"一个输入，量程覆盖真实严冬（北境 −24℃）。
      const envC = raw ?? 26;
      return clamp0100((26 - envC) / 42 * 100);
    }
    case DENDRITES.FIRE_WARM:
      return raw ? 80 : 0;
    // ---- 玩家 ----
    case DENDRITES.FATIGUE:
      return clamp0100(raw ?? 0);  // 疲劳度本身就"越累越大"，无需翻正
    case DENDRITES.SLEEP:
    case DENDRITES.HEALTH:
      // 【语义翻正（N1 同类，2026-09-22 A 方案标定发现）】输出"需求度" = 100 − 满足度/健康度。
      //   旧式是"满足度 + **负权**"：负权只能抑制、**不能驱动** ⇒
      //   "睡得少"与"健康差"最多把驱动压回 0，永远不会变正；
      //   真正的驱动力只好靠 NIGHT / FATIGUE / ILLNESS 等伴随信号代为表达。
      //   翻正后配正权，"缺"本身就有驱动力（与 HUNGER / THIRST 完全同一修法）。
      return clamp0100(100 - (raw ?? 0));
    case DENDRITES.HUNGER:
    case DENDRITES.THIRST:
      // 语义翻正：dendrite 输出"需求度" = 100 − 饱腹度/润泽度（越大越饿/越渴）。
      // 此前喂的是 life.hunger（饱腹度），导致 food_gather/water_seeker 配 +0.4 正权后
      // "越饱越想去觅食"（N1）。翻正后 +0.4 正权才表示"越饿越该去"。
      return clamp0100(100 - (raw ?? 0));
    case DENDRITES.IN_SHELTER:
    case DENDRITES.HOSTED:
    case DENDRITES.FIRE_NEAR:
    case DENDRITES.NIGHT:
    case DENDRITES.WILD_ANIMAL_NEAR:
    case DENDRITES.BERRY_NEARBY:
    case DENDRITES.HERD_NEARBY:
    case DENDRITES.ILLNESS:
    case DENDRITES.WOUNDED:
    case DENDRITES.FIRE_OUT:
    case DENDRITES.MEAT_ATTRACT:
    case DENDRITES.RECENT_RAID:
    // FOOD_SAFETY 也是 0/100：**认不认得出吃食坏了**（技能 `food_safety`「辨食」）。
    //   它不作权重（不驱动任何行为），只当**前提条件**（`gates`）——铁律 8 第一类：
    //   看不出坏没坏的人，脑子里**没有"这肉要坏了"这回事**，那就不该起这个念头。
    case DENDRITES.FOOD_SAFETY:
    // NAME_RECOGNIZED：该玩家是否已被族群认领称呼（0/100）。作门控——没名字的人不会被"想起"。
    case DENDRITES.NAME_RECOGNIZED:
      return raw ? 100 : 0;
    case DENDRITES.HOSTED_COUNT: {
      // 托管族人数量 → 0=没人手, 4人=100
      const n = raw ?? 0;
      return clamp0100(n * 25);
    }
    case DENDRITES.OBSTACLE_GAP: {
      // 工事缺口度：总工事数（枝+石） → 5块=严严实实=0，0块=空荡荡=100
      const count = raw ?? 0;
      return clamp0100(Math.max(0, 100 - count * 20));
    }
    case DENDRITES.SPRING_DIST: {
      // 距离越近值越大。dist = 500 → 0, dist = 0 → 100
      const dist = raw ?? 1000;
      return clamp0100(Math.max(0, 100 - dist / 5));
    }
    // ---- P1 Level A/B: 猛犸灭绝感知 ----
    case DENDRITES.MAMMOTH_DENSITY: {
      // 语义统一：**越大越紧张**（fire_guard/camp_defense 同）
      // raw = popDensity [0,1]（实际种群密度，1=满载，0=全灭）
      // → 反转为 (1-ratio)*100，这样 density 越低返回越大（越紧张）
      const ratio = raw ?? 1;  // 默认满密度（没数据时假设正常，不制造虚假紧张）
      return clamp0100((1 - ratio) * 100);
    }
    case DENDRITES.HUMAN_IMPACT: {
      // 越大越紧张：玩家狩猎累计压力 normalised [0,1]
      const ratio = raw ?? 0;
      return clamp0100(ratio * 100);
    }
    case DENDRITES.CLIMATE_IMPACT: {
      // 越大越紧张：栖息地收缩度 = 1 - grasslandRatio
      const ratio = raw ?? 0;
      return clamp0100(ratio * 100);
    }
    case DENDRITES.IRRECOVERABLE: {
      return raw ? 100 : 0;
    }

    // ---- L1/L2 完备化（2026-09-22，架构师）----
    case DENDRITES.POPULATION_PRESSURE: {
      // 【与 HUMAN_IMPACT 的区别】HUMAN_IMPACT 吃的是**累计量**（只增不减，编年史用）；
      // 这一条吃的是**衰减的近期强度**（fauna.recentHuntingPressure / lv.saturation）。
      // ⇒ 停猎会回落，符合 D1（灭绝速度由**当前**强度决定）/ D2（停猎可恢复）。
      // raw 已由调用方归一化到 [0,1]（world.js 除 saturation），这里只夹一次。
      const ratio = raw ?? 0;
      return clamp0100(ratio * 100);
    }
    case DENDRITES.SEASONAL_SHIFT: {
      // 换季突变强度：raw 已由调用方归一化到 [0,1]
      // （world.js 用"未来 30 天的气温变化 / 最大季节摆幅"算，换季时大、季中平稳）
      const ratio = raw ?? 0;
      return clamp0100(ratio * 100);
    }
    case DENDRITES.FIRST_SEED_TRY: {
      // 近旁有芽 → 值得去看看。raw = { nearestDist, count, berryNear?, seasonalShift?, consensusBotany? }
      // 【为什么把季节/果丛放在这里而不是 weights】本引擎 decay 极小 ⇒ 除主驱动外不能有
      //   第二个正权重（否则"没芽"时也可能被别的正项推过阈值）。所以它们做成**调制**：
      //   只在**已有芽**的前提下把值往上抬，没有芽时恒为 0。
      // consensusBotany（L3 试点，2026-09-25）：来自 L3-统计共识引擎
      //   （behavior-consensus.getConsensusSignals），取值 0..100——多数族人近来在查粟作/
      //   botany 知识 ⇒ 群体共识把"想去试试"的念头再往上抬一档。走 raw 对象调制而非独立
      //   dendrite：不新增 DENDRITES 键、不改 schemes.js 权重、不破坏 seed_curious 唯一正驱动。
      //   系数 0.1 ⇒ 满值 100 最多 +10（A4 定案：最大 +10）。
      if (!raw || typeof raw !== 'object') return 0;
      const count = raw.count || 0;
      if (count <= 0) return 0;
      const dist = Math.max(0, raw.nearestDist ?? 0);
      const near = clamp0100(100 - dist / 3);              // 300px 外≈0，脚边=100
      const many = Math.min(100, 40 + count * 20);          // 株数越多越惹眼
      let v = Math.max(near, many) * 0.6 + near * 0.4;
      if (raw.seasonalShift) v += raw.seasonalShift * 0.15; // 正在换季 → 更想试试
      if (raw.berryNear) v += 15;                           // 附近有野果丛 → 知道这地能长东西
      if (raw.consensusBotany) v += raw.consensusBotany * 0.1; // 群体共识：多数族人在看粟作知识 → 更想试试
      return clamp0100(v);
    }
    case DENDRITES.FOOD_ROT: {
      // 身边吃食的腐坏紧迫度。
      // 【为什么 raw 是一个对象】与 FIRST_SEED_TRY 同一条理由：**归一化的口径属于这里**。
      //   调用方（world.foodRotRaw）只报事实——"最紧急那批还剩多少保质期""已经坏了几份"，
      //   "多少算紧"由本函数定。⇒ 判据只有一处，验证器可以直接测 `normalize()`。
      //   raw = { soonest: 0..1, spoiled: 份数 }；缺省 / 非对象 ⇒ 0（"没什么可担心的"）。
      // ⚠️ 本项必须能**单独**把 drive 推过阈值：它是 `food_rot_guard` 唯一的正驱动
      //   （见 schemes.js 那段"只留一个正驱动"的说明）。
      if (!raw || typeof raw !== 'object') return 0;
      if ((raw.spoiled || 0) > 0) return 100;              // 已经坏了：一票到底
      const soonest = clamp01(raw.soonest == null ? 1 : raw.soonest);
      // 还剩半个保质期 → 50；快到头 → 逼近 100。**新拿到的**（soonest=1）恒为 0。
      return clamp0100((1 - soonest) * 100);
    }
    default:
      return clamp0100(raw ?? 0);
  }
}

function clamp0100(v) {
  if (v < 0) return 0;
  if (v > 100) return 100;
  return v;
}

function clamp01(v) {
  if (!(v > 0)) return 0;      // 也挡住 NaN
  if (v > 1) return 1;
  return v;
}

module.exports = {
  DENDRITES,
  normalize,
};
