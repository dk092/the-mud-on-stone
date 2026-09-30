'use strict';
// ======================================================================
// 树突键 & 规范化函数
// ----------------------------------------------------------------------
// 所有神经元的输入都必须先"归一化到 [0,100]"——这样权重才有可比性，
// 权重数值才能"调参"而不是每次改公式。
// ======================================================================

// 季节行为窗的月份表来自 config.ecosystem.windows（运营可调，不写死）。
// core.js 已 require('../config')，这里同样 require 一次（config.js 不反向依赖 neuron，无环）。
const CFG = require('../config');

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

  // ============ 生态神经元库（2026-09-25 · M0.2）· 16 键族 ============
  // 【设计口径】数值在 L1（fauna/ecology/worldTick），念头在 L2（神经元）。
  //   本组 dendrite 只负责把 L1 的原始量翻成 [0,100] 的"需求度/许可度"，不新增任何生态数值。
  //   铁律 1：本组信号**不进玩家文案**——只驱动世界的念头（叙事模板见 index.js）。
  //
  // —— A 族 · 季节行为窗（源：config.ecosystem.windows + seasonOf 口径）——
  SEASON_PHASE:         'season_phase',         // 季节连续化：春25/夏50/秋75/冬100（raw=月份1-12）
  BREED_WINDOW:          'breed_window',          // 繁殖窗内 100，否则 0（raw=当前月份）
  FATTEN_WINDOW:        'fatten_window',         // 育肥窗内 100，否则 0
  HIBERNATION_WINDOW:   'hibernation_window',     // 冬眠窗内 100，否则 0
  MIGRATION_WINDOW:     'migration_window',      // 迁徙窗内 100，否则 0
  TEMP_TREND:           'temp_trend',            // 温度走向（需求度：变冷=100/变暖=0；raw=未来N天℃变化，正=升温）
  //
  // —— B 族 · 种群与生态（源：fauna/ecology）——
  PREY_DENSITY:         'prey_density',          // 食草稀缺度（与 MAMMOTH_DENSITY 同款翻转：100=猎物几乎没了）
  HERD_FITNESS:         'herd_fitness',         // 兽群健康度 [0,100]（年龄结构+出生率合成，越大越健康）
  BIRTH_RATE_CURRENT:   'birth_rate_current',    // 当前实际出生率 [0,100]
  SCAVENGER_ATTRACT:    'scavenger_attract',     // 尸体/肉味暴露度 [0,100]（掠食者侧口径，raw={count,freshness}）
  PREDATOR_NEAR:        'predator_near',         // 附近掠食者威胁度 [0,100]（狼/鬣狗/猞猁距离×数量）
  //
  // —— C 族 · 人类影响（源：worldTick/ecology/civilization）——
  LARGE_PREY_SCARCITY:  'large_prey_scarcity',  // 大型可猎物稀缺度 = 100−密度（raw=密度比[0,1]）
  SMALL_PREY_AVAIL:     'small_prey_avail',     // 小型动物+植物可用度 [0,100]（广谱替代品）
  CORPSE_EXPOSED:       'corpse_exposed',        // 营地侧未掩埋尸体暴露度 [0,100]（与 SCAVENGER_ATTRACT 同语义、不同作用域）
  DOMESTICATION_PROGRESS: 'domestication_progress', // 驯化/广谱化进度 [0,100]（eraGate:2 后才累积，stage1 恒 0）
  SELECTIVE_HUNT_RISK:  'selective_hunt_risk',  // 近期是否猎杀带崽母兽（0/100；raw=bool 或 0/1）
  // —— D 族 · 知识校正（L3 共识联动；M0.3 补 D1 ecology_consensus 用）——
  GROUP_ECOLOGY_CONSENSUS: 'group_ecology_consensus', // L3 群体对生态行为的共识强度 [0,100]（多数族人近来在查/做什么）

  // ============ A2 · 战斗神经元族（2026-09-25 · docs/19 §3.3 复用层）============
  // 【设计口径】与生态族同纪律：数值在 L1（battleModel.js / battleRuntime.js），
  //   念头在 L2（神经元）。本组 dendrite 只把战场事实翻成 [0,100] 的"需求度/许可度"。
  // 【认知边界（铁律 8）】整族 eraGate:2——旧石器部落只会被夜袭/狩猎状态机驱动，
  //   "有组织地攻击/追击/集结另一群人"是前农耕萌芽（驯养/剩余/邻接单元）之后的念头。
  //   stage1 恒 dormant：注册、持久化、接口全在，但膜电位恒 0、永不 firing。
  // 【铁律 1】本组信号**不进玩家文案**——只驱动战场念头；对外只出叙事，不弹数值。
  //
  // —— 侦查 / 警戒 ——
  ENEMY_UNSCOUTED:   'enemy_unscouted',   // 邻接边界有未探明的陌生群体 (0/100)；侦查的门
  ENEMY_NEAR:        'enemy_near',         // 敌对群体接近度 [0,100]（距离×数量）；警戒的门+主驱动
  ENEMY_PRESENT:     'enemy_present',     // 已与敌对群体接战照面 (0/100)；攻击的门
  // —— 攻击 ——
  ENEMY_WEAKNESS:    'enemy_weakness',    // 敌相对我方劣势度 [0,100]（100=敌很弱、可打；0=敌强）
  WAR_SPOIL:         'war_spoil',         // 此战可图的战利品/收益诱惑 [0,100]；攻击的门（无利不起早）
  // —— 追击 ——
  ENEMY_ROUTED:      'enemy_routed',      // 敌已溃退/溃散 (0/100)；追击的门
  CAVALRY_PURSUIT:   'cavalry_pursuit',   // 我方有骑兵可实施追击（代差信号 0/100）
  // —— 撤退 ——
  OUR_LOSSES:        'our_losses',         // 我方伤亡/战局不利度 [0,100]（撤退的门+主驱动）
  ENEMY_OVERWHELM:   'enemy_overwhelm',   // 敌压倒性优势 [0,100]（撤退驱动）
  // —— 集结 ——
  MUSTER_SIGNAL:     'muster_signal',     // 有集结号令/烟燧信号 (0/100)；集结的门
  ALLY_SCATTERED:    'ally_scattered',    // 己方人手离散度 [0,100]（散得越开越要聚）
  BATTLE_NEARBY:     'battle_nearby',     // 近处正在交火 [0,100]（聚拢增援）
  // —— 共享调制 ——
  WAR_MORALE:        'war_morale',        // 我方临阵士气 [0,100]（越高越敢打/追）

  // ============ C3 · 知识反哺行为族（2026-09-25 · docs/19 §4.4「神经元读写知识」）============
  // 【设计口径】知识层在 knowledge.js（C1/C2）；本组 dendrite 只把"某载体是否持有某类知识"
  //   翻成 [0,100] 的"念头许可度"。raw = knowledge.have(ref, {kind}) 返回的知识项数组：
  //   空数组 = 从未被发现/本载体不知道 = 0（门不开、永不 firing —— 核心负例，同 seed_curious 无芽）。
  // 【纪律（§1.5）】本组信号同时作 weights（驱动力）与 gates（前提条件）：
  //   "知道有坑"才配"绕路念头"。空数组归 0 ⇒ gate(≥1) 关 ⇒ 目标电位回静息，不可能 firing。
  KNOWLEDGE_TRAP:    'knowledge_trap',    // 本群是否持有陷阱位置知识 (raw=have(herd,TRAP_LOCATION)[])
  KNOWLEDGE_THREAT:  'knowledge_threat',  // 本玩家是否持有威胁/敌情预警知识 (raw=have(player,THREAT_WARNING)[])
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

    // ---- 生态神经元库 A 族 · 季节行为窗（M0.2）----
    case DENDRITES.SEASON_PHASE:
      // raw = 当前月份(1-12)；按 seasonOf 口径连续化：春25/夏50/秋75/冬100
      return seasonPhaseOfMonth(raw ?? 1);
    case DENDRITES.BREED_WINDOW:
      return inWindow('breed', raw ?? 1) ? 100 : 0;
    case DENDRITES.FATTEN_WINDOW:
      return inWindow('fatten', raw ?? 1) ? 100 : 0;
    case DENDRITES.HIBERNATION_WINDOW:
      return inWindow('hibernation', raw ?? 1) ? 100 : 0;
    case DENDRITES.MIGRATION_WINDOW:
      return inWindow('migration', raw ?? 1) ? 100 : 0;
    case DENDRITES.TEMP_TREND: {
      // 需求度：变冷=100（驱动南迁/冬眠），变暖=0。raw=未来N天温度变化℃，正=升温。
      // 映射：raw=+20℃(大暖)→0；raw=-20℃(大冷)→100；raw=0→50（与 SEASONAL_SHIFT 同款夹断）。
      const v = clamp0100(((raw ?? 0) + 20) / 40 * 100);
      return 100 - v;
    }

    // ---- 生态神经元库 B 族 · 种群与生态（M0.2）----
    case DENDRITES.PREY_DENSITY: {
      // 稀缺度（与 MAMMOTH_DENSITY 同款翻转）：raw=食草密度比[0,1]，100=猎物几乎没了。
      const ratio = raw == null ? 1 : raw;   // 缺省=满密度（不制造虚假紧张）
      return clamp0100((1 - ratio) * 100);
    }
    case DENDRITES.HERD_FITNESS: {
      // 兽群健康度：raw 已归一化到 [0,1] 时乘 100；若已在 [0,100] 则夹断。
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }
    case DENDRITES.BIRTH_RATE_CURRENT: {
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }
    case DENDRITES.SCAVENGER_ATTRACT:
      return normalizeExposedCarcass(raw);
    case DENDRITES.PREDATOR_NEAR: {
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }

    // ---- 生态神经元库 C 族 · 人类影响（M0.2）----
    case DENDRITES.LARGE_PREY_SCARCITY: {
      // 大型可猎物稀缺度：raw=总密度比[0,1]，越少越缺 → (1-ratio)*100
      const ratio = raw == null ? 1 : raw;
      return clamp0100((1 - ratio) * 100);
    }
    case DENDRITES.SMALL_PREY_AVAIL: {
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }
    case DENDRITES.CORPSE_EXPOSED:
      return normalizeExposedCarcass(raw);
    case DENDRITES.DOMESTICATION_PROGRESS: {
      // 驯化进度：eraGate:2 之前世界层恒喂 0（stage1 不会累积）；这里只归一化。
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }
    case DENDRITES.SELECTIVE_HUNT_RISK:
      return raw ? 100 : 0;

    // ---- D 族 · 知识校正（M0.3）----
    case DENDRITES.GROUP_ECOLOGY_CONSENSUS: {
      // L3 群体共识强度：raw 已归一化到 [0,1] 时乘 100。stage1 未接 L3 ⇒ 恒喂 0。
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }

    // ============ A2 · 战斗神经元族归一化（2026-09-25）============
    // 纪律同生态族：口径收敛在 dendrites，调用方只报战场事实。
    // 布尔/0-1 标志键 → 100/0；比例键 → ≤1 视为 [0,1] 乘 100，否则夹断。
    case DENDRITES.ENEMY_UNSCOUTED:
    case DENDRITES.ENEMY_PRESENT:
    case DENDRITES.ENEMY_ROUTED:
    case DENDRITES.MUSTER_SIGNAL:
    case DENDRITES.CAVALRY_PURSUIT:
      // 这些是"有没有这回事"的门控信号：true/非0 → 100，否则 0。
      return raw ? 100 : 0;
    case DENDRITES.ENEMY_NEAR:
    case DENDRITES.ENEMY_WEAKNESS:
    case DENDRITES.WAR_SPOIL:
    case DENDRITES.OUR_LOSSES:
    case DENDRITES.ENEMY_OVERWHELM:
    case DENDRITES.ALLY_SCATTERED:
    case DENDRITES.BATTLE_NEARBY:
    case DENDRITES.WAR_MORALE: {
      // 连续度信号：raw 已在 [0,1] 比例 ⇒ ×100；已在 [0,100] ⇒ 夹断。
      const v = raw == null ? 0 : raw;
      return clamp0100(v <= 1 ? v * 100 : v);
    }

    // ============ C3 · 知识反哺行为族归一化（2026-09-25）============
    // raw = knowledge.have(ref, {kind}) 返回的知识项数组（publicShape 形状）。
    //   空/非数组 = 本载体不知道这回事 ⇒ 0（gate 关、永不 firing —— 同 FIRST_SEED_TRY 无芽）。
    //   知道 ⇒ 基数 60（够开门+起念头）；多记一处 +10（封顶 +30）；付出过代价（weight≥2）再 +15。
    // 【为什么 raw 是数组】与 FOOD_ROT / FIRST_SEED_TRY 同纪律：归一化口径收敛在本函数，
    //   调用方（worldTick）只报事实——"have() 查到了几条知识项"，"多少算够警惕"由这里定。
    case DENDRITES.KNOWLEDGE_TRAP:
    case DENDRITES.KNOWLEDGE_THREAT: {
      if (!Array.isArray(raw) || raw.length === 0) return 0;
      let maxW = 0;
      for (const it of raw) {
        const w = (it && it.payload && Number(it.payload.weight)) || 1;
        if (w > maxW) maxW = w;
      }
      const more = Math.min(30, (raw.length - 1) * 10);
      const heavy = maxW >= 2 ? 15 : 0;
      return clamp0100(60 + more + heavy);
    }

    default:
      return clamp0100(raw ?? 0);
  }
}

// ======================================================================
// 生态神经元库 · 生态键 normalize（M0.2，2026-09-25）
// ----------------------------------------------------------------------
// 【为什么单独抽出】这些 case 读 config.ecosystem.windows，且有对象归一化
//   （SCAVENGER_ATTRACT / CORPSE_EXPOSED 参考 FOOD_ROT 风格），放在主 switch
//   末尾以保持既有 case 顺序不动。
// ======================================================================

/** 月份 → 季节连续化相位（春25/夏50/秋75/冬100）。沿用 seasonOf 口径：
 *  春 3-5 / 夏 6-8 / 秋 9-10 / 冬 11-2（冬跨年度）。raw 非法月 → 0。 */
function seasonPhaseOfMonth(month) {
  const m = Math.round(month);
  if (m >= 3 && m <= 5) return 25;
  if (m >= 6 && m <= 8) return 50;
  if (m >= 9 && m <= 10) return 75;
  if (m === 11 || m === 12 || m === 1 || m === 2) return 100;
  return 0;
}

/** 查 config.ecosystem.windows 里某行为窗在不在指定月份。 */
function inWindow(winName, month) {
  const months = CFG.config.ecosystem?.windows?.[winName]?.months;
  if (!Array.isArray(months)) return false;
  return months.includes(Math.round(month));
}

/** 对象归一化：未掩埋尸体/腐肉味暴露度。raw = { count, freshness }；
 *  count=0 → 0；count 份 × 新鲜度（0..1）×25 ⇒ 4 份新鲜尸体即满标度 100。
 *  与 FOOD_ROT 同一纪律：口径收敛在 dendrite，调用方只报事实。 */
function normalizeExposedCarcass(raw) {
  if (raw == null) return 0;
  if (typeof raw === 'object') {
    const count = raw.count || 0;
    if (count <= 0) return 0;
    const fresh = raw.freshness == null ? 1 : clamp01(raw.freshness);
    return clamp0100(count * fresh * 25);
  }
  // 调用方已喂数值：<=1 视为 [0,1] 比例（与 HERD_FITNESS 同口径），否则视为已在 [0,100]。
  return clamp0100(raw <= 1 ? raw * 100 : raw);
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
