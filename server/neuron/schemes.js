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
  // 【A 方案（率模型）下的语义】E_inf = 100·tanh(drive / driveScale)，driveScale = 正权和(0.95)×35 = 33.25。
  //   threshold 65 ⇔ 目标电位要 ≥ 65 ⇔ 单项 drive ≥ 约 25.8 才够（不再是"0.325 就触发"）。
  // 标定依据（2026-09-22 实测）：
  //   火要灭了（BURN_URGENCY=100）单项 → E_inf 78 → 触发（弱档）
  //   极冷（TEMP_GAP=100）单项        → E_inf 87 → 触发（警告档）
  //   只是托管（HOSTED=100）单项      → E_inf 42 → **静默**（"能代劳"不等于"需要火"）
  //   五项全满                        → E_inf 99 → st98 → 危急档 ✓
  fire_guard: {
    weights: {
      [DENDRITES.WOOD_LEFT]:    -0.3,    // 柴多 → 安心 → 驱动负
      [DENDRITES.BURN_URGENCY]: +0.35,   // 燃烧紧张度高 → 驱动正（"火要灭了"必须能单独触发）
      [DENDRITES.TEMP_GAP]:     +0.45,   // 冷痛感 → 需要火 → 驱动正
      [DENDRITES.FATIGUE]:      -0.2,    // 累 → 抑制（别频繁喊他）
      [DENDRITES.HOSTED]:       +0.15,   // 托管中 → 可以自动添柴（调制项，不该单独触发）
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
      [DENDRITES.HOSTED]:       +0.2,    // 托管中 → 自动去喝（**调制项**：不是需求，故另配门控）
    },
    // 前提条件：不渴就不该去找水。"被托管"本身不是需求（A 方案标定发现：
    // 只喂 HOSTED=100 会推到 E74 → 误触发）。
    gates: {
      [DENDRITES.THIRST]: 1,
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
      [DENDRITES.SLEEP]:        +0.3,    // 睡眠**需求度**=100−满足度（越大越缺）→ 正驱动（N1 同类翻正）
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

  // ============ player_warmth 保暖 ============
  // 【A 方案重标定（2026-09-22）】主驱动改为 **TEMP_GAP（冷痛强度）**。
  //   原实现的正驱动只有 FATIGUE(0.2) 与 HOSTED(0.1) —— 即"冷"要靠"累"和"托管"来表达；
  //   再加上 TEMP_ENV 信号曾被误喂 life 体感尺度（见 world.js 的注释），
  //   实测后果是"疲劳单独满标度"就能触发找火（st89），而"真冷"反而推不动。
  // 现语义：TEMP_GAP（冷痛）→ 需要保暖；洞内 / 近火 / 衣物 → 已经暖了 → 抑制；托管 → 可代劳。
  // 标定依据（2026-09-22 实测）：冷（TEMP_GAP=100）→ E_inf 98 → st95（高档）；
  //   只是累 → E_inf 37 → 静默；只是托管 → E_inf 20 → 静默；暖和（洞内+近火+厚衣）→ 深度负驱动。
  player_warmth: {
    weights: {
      [DENDRITES.TEMP_GAP]:       +0.45,  // 冷痛强度 → 需要火/进洞/加衣（主驱动）
      [DENDRITES.TEMP_ENV]:       -0.5,   // 环境越暖 → 越不需要（冷时值小、热时值大）
      [DENDRITES.IN_SHELTER]:     -0.4,   // 在洞内 = 已经保暖 → 抑制
      [DENDRITES.FIRE_NEAR]:      -0.4,   // 近火 = 已经暖 → 抑制
      [DENDRITES.CLOTHES_WARMTH]: -0.3,   // 衣物越暖 → 抑制
      [DENDRITES.FATIGUE]:        +0.08,  // 累了对温度更敏感（调制项，降权：不该单独触发）
      [DENDRITES.HOSTED]:         +0.05,  // 托管中可以自动找火/进洞（调制项）
    },
    threshold: 60,
    decay: 0.008,         // 冷感比睡眠累积快（人在冷里熬不了几小时）
    cooldownMs: 600_000,
    minIntervalMs: 600_000,   // 10 分钟（温度变化比睡眠快）
  },

  // ============ player_health 健康 ============
  // 健康是综合指标：健康需求度(低健康) + 饿 + 渴 + 病 + 伤 → 驱动正。
  // 【A 方案重标定 + N1 同类翻正（2026-09-22）】
  //   ① HEALTH 现为**需求度** = 100−life.health，配 +0.4 正权。
  //      旧式 -0.4×健康度有两个问题：负权只能抑制不能驱动；且该信号**从未被喂**
  //      （defaultPlayerSignals 漏发）⇒ 是死权重，"健康差要养伤"从未生效。
  //   ② driveScale = 正权和 1.6 × 35 = 56。
  // 场景（信号均为 0~100，HUNGER/THIRST/HEALTH 皆已翻正为需求度）：
  //   康健：health100→需求0, 饿0, 渴0, 无病无伤 → drive 0 → 静默 ✓
  //   尚可：health50→需求50, 饿60, 渴70, 在洞内100 → drive=20+12+14+10=56 → E_inf76 → 触发(弱)
  //   病重：health20→需求80, 饿80, 渴80, 病100 → drive=32+16+16+30=94 → E_inf93 → 触发(强)
  player_health: {
    weights: {
      [DENDRITES.HEALTH]:     +0.4,    // 健康**需求度**（越大越差）→ 驱动正
      [DENDRITES.HUNGER]:     +0.2,    // 饥饿（需求度）伤健康
      [DENDRITES.THIRST]:     +0.2,    // 口渴（需求度）伤健康
      [DENDRITES.ILLNESS]:    +0.3,    // 染病 → 强驱动
      [DENDRITES.WOUNDED]:    +0.3,    // 濒死窗口 → 强驱动
      [DENDRITES.IN_SHELTER]: +0.1,    // 在洞里+驱动（安全养伤）
      [DENDRITES.HOSTED]:     +0.1,    // 托管中自动养伤
    },
    threshold: 65,
    decay: 0.006,           // 健康恶化/恢复都是中等速度
    cooldownMs: 900_000,      // 15 分钟冷却
    minIntervalMs: 900_000,   // 15 分钟
  },

  // ============ camp_defense 营地防御 ============
  // 注意：C1 决策——本神经元只做**行为编排**，不做概率判定。
  // defense.js 仍负责 RAID_COOLDOWN / RAID_BASE / 洞口工事折减 → 算概率、决定"今夜来不来"
  // 本神经元负责：概率判定还没到 raid 但快到了的时候，托管族人开始主动加固
  //
  // 物理量来源：defense.fortFor(shelterId) + smoke.litFireNear + meatAttraction + explore.isNight
  // 归一化：
  //   OBSTACLE_GAP = 100 - min((fort.branches.length + fort.stones.length) * 20, 100)
  //   FIRE_OUT     = smoke.litFireNear(cx,cy,40) ? 0 : 100
  //   MEAT_ATTRACT = meatAttraction(cx,cy).stocked || .carcass ? 100 : 0
  //   NIGHT        = explore.isNight() ? 100 : 0
  //   RECENT_RAID  = (now - fort.lastRaidAt) < RAID_COOLDOWN ? 100 : 0
  //   HOSTED_COUNT = min(洞内托管族人数量 * 25, 100)
  //
  // 三场景驱动推导（权重初值，tune-neuron.js 迭代后可能调）：
  //
  // 场景 A·紧张（夜里洞口空+火熄+有肉+没冷却+托管4人）：
  //   drive = 0.4*100 + 0.3*100 + 0.25*100 + 0.4*100 + (-0.5)*0 + 0.15*100
  //         = 40 + 30 + 25 + 40 + 0 + 15 = +150 /s
  //   净驱动 = +150 - 0.006*50 ≈ +149.7 /s  → 极强正驱动（秒冲阈值）✅
  //
  // 场景 B·舒适（白天洞口实+火燃+无肉+刚被袭过）：
  //   drive = 0.4*0 + 0.3*0 + 0.25*0 + 0.4*0 + (-0.5)*100 + 0.15*50
  //         = 0 + 0 + 0 + 0 - 50 + 7.5 = -42.5 /s
  //   净驱动 ≈ -42.8 /s  → 强负驱动（膜电位快速衰减）✅
  //
  // 场景 C·极端（夜里洞口空+火熄+有肉+刚被袭过+托管4人）：
  //   drive = 0.4*100 + 0.3*100 + 0.25*100 + 0.4*100 + (-0.5)*100 + 0.15*100
  //         = 40 + 30 + 25 + 40 - 50 + 15 = +100 /s
  //   净驱动 ≈ +99.7 /s  → 正驱动（冷却期但洞还空，还是要加固）✅
  //   物理意义：刚被袭过说明这个洞已经暴露过，更需要主动加固
  camp_defense: {
    weights: {
      [DENDRITES.OBSTACLE_GAP]:   +0.4,     // 洞口最空 → 最需要补
      [DENDRITES.FIRE_OUT]:       +0.3,     // 火熄=野兽敢来
      [DENDRITES.MEAT_ATTRACT]:   +0.25,    // 有腥气=吸引野兽
      [DENDRITES.NIGHT]:          +0.4,     // 夜间才 raid（时间门控）
      [DENDRITES.RECENT_RAID]:    -0.5,     // 刚被袭过→抑制（权重最大负）
      [DENDRITES.HOSTED_COUNT]:   +0.15,    // 有人手才能自动加固（辅助）
    },
    threshold: 60,
    decay: 0.006,            // 紧张感在 raid 20h 冷却内自然衰减
    cooldownMs: 300_000,     // 5 分钟（和 minIntervalMs 同）
    minIntervalMs: 300_000,  // 5 分钟（和 defense.RAID_CHECK_MS 对齐）
  },

  // ============ hunter_pressure 猛犸灭绝感知 ============
  // **全局神经元**——不绑特定玩家，绑服务器全局状态。
  // firing → 产出 notice 给**全体玩家**："荒原上的猛犸好像越来越少了"
  // 语义统一：越大越紧张（fire_guard/camp_defense 同）。
  //   MAMMOTH_DENSITY normalize 已修正为 (1-ratio)*100 → density 越低返回越大
  //   HUMAN_IMPACT / CLIMATE_IMPACT 已经是"越大越紧张"
  // threshold: 50 — 膜电位过半就 firing（这个信号要积极推送，不是只在极端紧张时）
  hunter_pressure: {
    weights: {
      [DENDRITES.MAMMOTH_DENSITY]:  +0.4,     // 越少越紧张（dendrite 已修正语义）
      [DENDRITES.HUMAN_IMPACT]:     +0.3,     // 玩家杀得狠 → 紧张
      [DENDRITES.CLIMATE_IMPACT]:   +0.3,     // 自然收缩 → 紧张
      [DENDRITES.IRRECOVERABLE]:    +0.8,     // 不可恢复 → 强紧张（单独一个就能 firing）
    },
    threshold: 50,
    decay: 0.002,             // 慢衰减（灭绝感知是长期信号，不是突发事件）
    cooldownMs: 600_000,      // 10 分钟（给 notice 推送留冷却）
    minIntervalMs: 600_000,   // 10 分钟
    // 全局神经元，不绑 fireId/shelterId/playerId——靠 neuron.index 单独注册
    scope: 'global',
  },

  // ============ seed_curious 想试试能不能种（L1/L2 完备化 · 2026-09-22）============
  // 【为什么要有它】史诗路线图里"猛犸灭绝 = 被迫农耕倒逼"是 2-3 年史诗的核心转折。
  //   转折需要一个起点：**有人看见土里冒出了从没见过的东西，想试试能不能种**。
  //   这不是"系统开放了种植"，只是 L2 的一个**好奇驱动**——它 firing 后给的建议是叙事，不是按钮。
  // 【数据源】FIRST_SEED_TRY 由 ecology 的"籽与芽"供（config.seed），
  //   没有芽的世界里这条 neuron 永远不会 firing（不会凭空制造农耕）。
  // 场景 A（脚边有芽、春天、不饿）：drive = 0.6*100 + 0.2*70 + 0.2*30 - 0.3*20 = 60+14+6-6 = +74 → firing
  // 场景 B（没芽）：FIRST_SEED_TRY=0 → drive ≤ 0.2*100 + 0.2*100 = 40 < threshold → 不 firing
  // 【⚠️ 权重设计约束（本 neuron 特意只留一个正驱动）】
  //   本引擎 decay 极小（0.003）⇒ 膜电位会累积到 drive/decay 并夹紧 100，
  //   于是"是否会 firing"几乎等价于"**drive 是否 > 0**"，threshold 只影响快慢。
  //   ⇒ 要保证"没芽时永不 firing"，除 FIRST_SEED_TRY 外**不能有任何正权重**
  //     （负权重项依赖饱腹/疲劳状态，为零时挡不住正项）。
  //   季节与果丛的调制改在 dendrite 归一化里做（见 dendrites.FIRST_SEED_TRY）。
  // 场景 A（脚边有芽、吃饱、不累）：drive = 1.0*100 - 0.15*70 - 0.25*10 = 87 → firing
  // 场景 B（没芽）：              drive = -0.15*70 - 0.25*10 = -13 → 不 firing
  // 场景 C（没芽 + 饿 + 不累）：   drive = 0 → 膜电位停在 0 → 不 firing（**边界，特意验**）
  // 场景 D（芽在 120px 外）：      FIRST_SEED_TRY≈51 → drive ≈ 51-13 = 38 → firing（值得跑一趟）
  // 【⚠️ 文明门禁 eraGate=2（2026-09-22 修 V1：石器时代角色不许想农耕）】
  //   原实现只要有芽就 firing ⇒ 违反禁项 1.3（"农业畜牧零解锁"）：
  //   饥饿对角色有驱动力，但角色**不会**因此推导出种植——他还没学会、社会未进化、周围没有例子。
  //   ⇒ 本 neuron 在 stage 1（当前）恒 dormant：注册、持久化、接口全在，但膜电位恒 0、永不 firing、
  //     永不推 notice（不分散玩家精力）。等 config.civilization.stage 推进到 2 自动醒来。
  //   详见 docs/02-时代规则/石器时代禁项与工艺白名单.md §四。
  seed_curious: {
    eraGate: 2,                 // ← 前农耕萌芽才解锁（CFG.eraUnlocked）
    weights: {
      [DENDRITES.FIRST_SEED_TRY]: +1.0,    // 唯一的正驱动：近旁有从没见过的芽
      [DENDRITES.HUNGER]:         -0.15,   // 饱腹度（**越大越饱**）：饿得慌也顾不上琢磨
      [DENDRITES.FATIGUE]:        -0.25,   // 累 → 抑制
    },
    threshold: 55,
    decay: 0.003,             // 慢衰减（好奇心是长期信号，不是突发事件）
    cooldownMs: 3600_000,     // 1 小时冷却（别反复念叨同一株芽）
    minIntervalMs: 1800_000,  // 30 分钟
    scope: 'player',          // 绑玩家：只有**在场**的那个人会想去看看
  },

  // ============ N5 food_rot_guard 坏食管理（v0.7.21）============
  // 用户定案："肉类坏掉不能食用的问题，需要增加一个判断食物是否可吃的技能，
  //   这样托管也不怕有问题，**增加神经元对肉类和粮食坏掉的管理**"；追问定案：
  //   **提醒 + 托管自动处理**。
  //
  // 【要它干什么】身边（腰间皮囊 + 脚下的堆放点/冻窖）的吃食快坏了：
  //   在线 ⇒ 提醒他趁早处置；托管/离线 ⇒ 替他动手（先把已经馊了的清出去，
  //   "托管也不怕有问题"= 托管再久也不会误食馊肉 —— 坏的被丢掉了，不等他咽下去）。
  //   ⚠️ "把**快坏的**鲜肉送去晾干/烤干"是下一版（保存法）的活，本版不做。
  //
  // 【✅ 只有一个正驱动】FOOD_ROT 是唯一正项。理由与 seed_curious 那段完全相同：
  //   本引擎 decay 极小（0.004）⇒ 膜电位会爬到 drive/decay 再夹紧 100，
  //   "会不会 firing"几乎等价于"**drive 是否够**"。HOSTED 只能是**调制项**，
  //   否则"托管中 + 没有要坏的东西"也会把他推过阈值（water_seeker 栽过这个跟头）。
  //
  // 【⚠️ 真正的触发政策是 `gates`，不是阈值】两道门必须**同时**开着才可能 firing：
  //   ① FOOD_ROT ≥ 50 —— 还有大半个保质期就别念叨（这才是"多少算紧"的唯一出处）；
  //   ② FOOD_SAFETY ≥ 1 —— **不会辨食的人根本不会有这个念头**（铁律 8 第一类）。
  //   门任一未开 ⇒ 目标电位回静息 ⇒ 不可能 firing。
  //   门一开就已越过阈值（drive 50 > atanh(0.6)×45.5 ≈ 31.5），这是有意的：
  //   政策写在门上、强度留给复用（在线 50 / 托管更强），别指望"阈值"来卡时机。
  //
  // 【分档（strength）】driveScale = 正权和(1.0+0.3)×35 = 45.5；threshold 60：
  //   在线、肉剩半个保质期：drive 50 → E_inf 80 → st 50（弱档：只提醒）
  //   托管、同上：            drive 80 → E_inf 94 → st 85（强档：动手处置）
  //   都新鲜（soonest=1）→ FOOD_ROT 0 → **门关着** → 静息，一次都不会响
  food_rot_guard: {
    weights: {
      [DENDRITES.FOOD_ROT]:      +1.0,   // 唯一的正驱动：身边有吃食搁不住了
      [DENDRITES.HOSTED]:        +0.3,   // 托管中 → 更该动手（调制项，绝不单独触发）
    },
    gates: {
      [DENDRITES.FOOD_ROT]:        50,   // 还早着呢就别念叨
      [DENDRITES.FOOD_SAFETY]:      1,   // 看不出坏没坏 ⇒ 不会有这个念头（铁律 8）
    },
    threshold: 60,
    decay: 0.004,
    cooldownMs: 3600_000,      // 1 小时冷却（这是叮嘱，不是警报——别无休止地念）
    minIntervalMs: 1800_000,   // 30 分钟
    scope: 'player',           // 绑玩家：吃食在谁身上/谁脚下，才是谁的事
  },

  // ============ N1 trap_setter 设陷阱 ============
  // 托管角色在洞外发现附近有兽群 → 自动找地点设陷阱
  // 场景 A：托管 + 500px 有兽群 + 不累 + 不在洞内
  //   drive = 0.5*100 + 0.2*0 - 0.25*20 - 0.1*0 = 50 - 5 - 0 = +45 → 强正驱动
  // 场景 B：在线玩家 + 无兽群 + 累 + 在洞内
  //   drive = 0.5*0 + 0.2*100 - 0.25*80 - 0.1*100 = 20 - 20 - 10 = -10 → 负驱动
  trap_setter: {
    weights: {
      [DENDRITES.HERD_NEARBY]:  +0.5,    // 附近有兽群 → 强驱动
      [DENDRITES.HOSTED]:       +0.2,    // 托管中自动设
      [DENDRITES.FATIGUE]:      -0.25,   // 累了别乱跑设陷阱
      [DENDRITES.IN_SHELTER]:   -0.1,    // 在洞内先待着
    },
    // 前提条件：附近没有兽群就无从设陷阱。HOSTED 只是"托管可代劳"的调制项，
    // 不能代替兽群成为需求（A 方案标定发现：只喂 HOSTED=100 会推到 E67 → 误触发）。
    gates: {
      [DENDRITES.HERD_NEARBY]: 1,
    },
    threshold: 65,
    decay: 0.004,
    cooldownMs: 30 * 60_000,     // 30 分钟冷却（陷阱不是高频操作）
    minIntervalMs: 30 * 60_000,  // 30 分钟
  },

  // ============ N2 meat_process 肉品加工 ============
  // 洞口有新鲜尸体/肉 → 托管角色自动选最优保存方式（熏制/冻存/晒肉干）
  // 场景 A：托管 + 洞口有肉 + 有火 + 在洞内
  //   drive = 0.6*100 + 0.3*100 + 0.2*100 + 0.2*0 = 60+30+20 = +110 → 极强驱动
  // 场景 B：在线 + 无肉 + 累
  //   drive = 0.6*0 + 0.3*0 - 0.4*80 + 0.2*0 = -32 → 负驱动
  meat_process: {
    weights: {
      [DENDRITES.MEAT_ATTRACT]:  +0.6,    // 洞口附近有肉/尸体 → 强驱动
      [DENDRITES.FIRE_NEAR]:     +0.3,    // 有火可熏
      [DENDRITES.IN_SHELTER]:    +0.2,    // 在洞内方便操作
      [DENDRITES.HOSTED]:        +0.2,    // 托管自动处理
      [DENDRITES.FATIGUE]:       -0.4,    // 累了别处理（熏制需要盯）
    },
    // 前提条件：洞口没有肉/尸体就无从加工（语义显式化，虽当前权重下本就不会误触发）
    gates: {
      [DENDRITES.MEAT_ATTRACT]: 1,
    },
    threshold: 60,
    decay: 0.005,
    cooldownMs: 20 * 60_000,     // 20 分钟
    minIntervalMs: 20 * 60_000,
  },

  // ============ N3 shelter_repair 修墙补洞 ============
  // 洞口工事缺口大 + 洞内有人手 → 托管角色自动加固
  // 场景 A：托管 + 缺口满 + 3 人在 + 有火
  //   drive = 0.5*100 + 0.2*75 + 0.2*100 + 0.2*100 = 50+15+20+20 = +105 → 强驱动
  // 场景 B：在线 + 缺口小 + 没人手
  //   drive = 0.5*10 + 0.2*0 + 0.2*0 + 0.2*0 = +5 → 很弱
  shelter_repair: {
    weights: {
      [DENDRITES.OBSTACLE_GAP]:   +0.5,    // 洞口缺口越空越需要修
      [DENDRITES.HOSTED_COUNT]:   +0.2,    // 洞内托管族人多（有人手）
      [DENDRITES.FIRE_OUT]:       +0.2,    // 火熄了更要修（夜袭风险高）
      [DENDRITES.HOSTED]:         +0.2,    // 托管自动修
    },
    threshold: 60,
    decay: 0.006,
    cooldownMs: 30 * 60_000,
    minIntervalMs: 30 * 60_000,
    // camp 级神经元——跟 camp_defense 同 scope
    scope: 'camp',
  },

  // ============ N4 medical_treat 医疗救治 ============
  // 有伤员/病人 + 在洞内 + 托管 → 自动采药/敷药
  // 场景 A：托管 + 有伤员 + 健康低 + 在洞内
  //   drive = 0.5*100 + 0.4*0 + 0.3*20 + 0.2*100 + 0.25*100 = 50+6+20+25 = +101 → 强驱动
  // 场景 B：在线 + 伤员 + 健康好
  //   drive = 0.5*100 + 0.4*0 + 0.3*80 + 0.2*0 + 0.25*0 = 50+24 = +74 → 仍有驱动（伤员要救）
  medical_treat: {
    weights: {
      [DENDRITES.WOUNDED]:      +0.5,    // 有濒死窗口族人 → 强驱动
      [DENDRITES.ILLNESS]:      +0.4,    // 有染病族人 → 强驱动
      [DENDRITES.HEALTH]:       +0.3,    // 自己健康**需求度**（越大越差）→ 越需要先养伤（N1 同类翻正）
      [DENDRITES.IN_SHELTER]:   +0.2,    // 在洞内方便处理
      [DENDRITES.HOSTED]:       +0.25,   // 托管自动处理
    },
    threshold: 55,
    decay: 0.005,
    cooldownMs: 15 * 60_000,
    minIntervalMs: 15 * 60_000,
    scope: 'camp',
  },

  // ============ name_observer 命名观察（玩家级 · 轻量不打扰）============
  // 【要它干什么】附近有个**已被族群认领称呼**的族人，且当前场景与他称呼的语义吻合
  //   （叫"溪边石磨"的人此刻就在溪边磨石）→ 你心里冒出一句"想起他"。
  //   这是叙事性的轻提醒，不是行为驱动——权重轻、阈值高、冷却长，绝不抢主循环。
  //
  // 【权重 vs 门控（§1.5）】NAME_RECOGNIZED 是**前提条件**（附近得有个有名字的人），
  //   写成 gates 而不是正权——否则"没名字"也会被别的正项推过阈值。
  //   NAME_SEMANTIC_MATCH 是唯一的驱动力：场景与称呼语义越吻合越想起。
  // 场景（信号 0~100）：
  //   没名字（gate 关）           → 静息，永不 firing
  //   有名字 + 语义匹配 30         → drive=18 → E_inf≈69 < 80 → 不响
  //   有名字 + 语义匹配 60         → drive=36 → E_inf≈90 → 弱响（"想起了他"）
  //   有名字 + 语义匹配 100        → drive=60 → E_inf≈99 → 强响
  name_observer: {
    weights: {
      [DENDRITES.NAME_SEMANTIC_MATCH]: +0.6,   // 唯一正驱动：场景与称呼语义吻合度
    },
    gates: {
      [DENDRITES.NAME_RECOGNIZED]: 1,          // 附近得有个已被认领称呼的族人
    },
    threshold: 80,                              // 高阈值：别动不动就想起谁
    decay: 0.002,                               // 慢衰减（记忆是淡的，不是急的）
    cooldownMs: 1800_000,                       // 30 分钟冷却（同一场景别反复念）
    minIntervalMs: 600_000,                     // 10 分钟才看一眼
    scope: 'player',
  },
};

module.exports = { SCHEMES };