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

  // ======================================================================
  // 生态神经元库（2026-09-25 · M0.3）· 新增 16 kind
  // ----------------------------------------------------------------------
  // 纪律（AGENTS.md §1.5）：gates 管许可 / weights 管驱动力；需求度用正权；
  //   每个 kind 标注 driveScale=正权和×35、单主项满标度 E_inf、全满最高档 E_inf、gate 关时静息。
  // 【用户定案】生态是千年尺度，服务玩家为主；predator.reducePopulation=false 时
  //   A1/A2 只发叙事、不真减种群；不新增任何玩家可见生态数值。
  // ======================================================================

  // ============ A1 predator_follow_prey · 掠食者跟随猎物（生态级 global）============
  // 读：PREY_DENSITY（猎物稀缺度，100=几乎没了）· HERD_FITNESS（兽群健康，100=健康）· SCAVENGER_ATTRACT（腐肉味）
  // 想：猎物没了 → 狼/鬣狗不想待了。门：PREY_DENSITY ≥ 25（猎物还够 → 念头关着）。
  // 标定（driveScale = 正权和(0.5+0.3)×35 = 28）：
  //   猎物彻底空（稀缺100）+ 群瘦(FITNESS=0) + 无腐肉 → drive=0.5*100=50 → 50/28=1.79 → E_inf≈95 → 强档（迁徙叙事）
  //   猎物少一半（稀缺50）+ 群瘦 + 无腐肉     → drive=25 → 25/28=0.89 → E_inf≈71 → 弱档（徘徊叙事）
  //   猎物充足（稀缺<25）                     → gates 关 → 静息
  //   ⚠️ reducePopulation=false 时只发"狼群在远处徘徊/动身南迁"叙事，**不真减种群**（保住夜袭玩法）。
  predator_follow_prey: {
    weights: {
      [DENDRITES.PREY_DENSITY]:      +0.5,   // 猎物稀缺度（dendrite 已翻转）→ 正权
      [DENDRITES.HERD_FITNESS]:     -0.4,   // 兽群健康 → 抑制迁徙念头（负权抑制）
      [DENDRITES.SCAVENGER_ATTRACT]: +0.3,   // 有腐肉味 → 还想再留一会（调制项）
    },
    gates: { [DENDRITES.PREY_DENSITY]: 25 },
    threshold: 55, decay: 0.002, cooldownMs: 3600_000, minIntervalMs: 1800_000,
    scope: 'global',
  },

  // ============ A2 scavenger_attracted · 腐食驻留（生态级 global）============
  // 读：CORPSE_EXPOSED（弃尸暴露度）· NIGHT · SEASON_PHASE。
  // 门：CORPSE_EXPOSED ≥ 30（有可闻尸味才起念头）；NIGHT ≥ 1（夜里才聚——鬣狗/狼夜行）。
  // 标定（driveScale = 正权和(1.0+0.2+0.2)×35 = 49）：
  //   夜+弃尸高(100)+冬(phase=100) → drive=100+20+20=140 → 140/49=2.86 → E_inf≈99 → 强档（驻留分食）
  //   夜+弃尸中(50)+冬             → drive=50+20+20=90 → 90/49=1.84 → E_inf≈95 → 中档（试探靠近）
  //   白天(NIGHT=0)                 → gates 关 → 静息
  scavenger_attracted: {
    weights: {
      [DENDRITES.CORPSE_EXPOSED]: +1.0,   // 唯一强主项
      [DENDRITES.NIGHT]:          +0.2,   // 夜行性调制
      [DENDRITES.SEASON_PHASE]:   +0.2,   // 冬天更饥（腐食依赖更重）
    },
    gates: { [DENDRITES.CORPSE_EXPOSED]: 30, [DENDRITES.NIGHT]: 1 },
    threshold: 55, decay: 0.004, cooldownMs: 1800_000, minIntervalMs: 900_000,
    scope: 'global',
  },

  // ============ A3 ecosystem_cascade · 生态级联（生态级 global）============
  // 读：LARGE_PREY_SCARCITY（大型稀缺）· CLIMATE_IMPACT（栖息地收缩）· SMALL_PREY_AVAIL（小东西可得）。
  // 想：大型兽枯竭 + 气候变 → 植被/小动物占比在悄悄变（广谱革命的世界侧信号）。
  // 门：LARGE_PREY_SCARCITY ≥ 50（大型兽还多 → 无所谓级联）。
  // 标定（driveScale = 正权和(0.6+0.3+0.2)×35 = 38.5）：
  //   稀缺100 单主项 → drive=60 → 60/38.5=1.56 → E_inf≈91 → 强档（"草甸在变样"叙事）
  //   稀缺100+气候100+小东西100 → drive=60+30+20=110 → 110/38.5=2.86 → E_inf≈99 → 最高档
  //   稀缺<50 → gates 关 → 静息。⚠️ 只发叙事/写 ecology 级联标记，**不直接动 fauna 数值**。
  ecosystem_cascade: {
    weights: {
      [DENDRITES.LARGE_PREY_SCARCITY]: +0.6,   // 大型稀缺 → 主驱动
      [DENDRITES.CLIMATE_IMPACT]:      +0.3,   // 气候收缩叠加
      [DENDRITES.SMALL_PREY_AVAIL]:    +0.2,   // 小东西起来了（调制）
    },
    gates: { [DENDRITES.LARGE_PREY_SCARCITY]: 50 },
    threshold: 55, decay: 0.001, cooldownMs: 86400_000, minIntervalMs: 3600_000,
    scope: 'global',
  },

  // ============ A4 herd_migrate_pressure · 兽群迁徙压力（生态级 global）============
  // 读：MIGRATION_WINDOW · PREY_DENSITY（稀缺）· TEMP_TREND（冷暖走向）· POPULATION_PRESSURE（猎压力）。
  // 门：MIGRATION_WINDOW ≥ 50（不在迁徙窗 → 不会有这念头——铁律8：念头分季节）。
  // 标定（driveScale = 正权和(0.5+0.4+0.3+0.3)×35 = 52.5）：
  //   单门满标度（迁徙窗=100，其余0） → drive=50 → 50/52.5=0.95 → E_inf≈74 → 中档（开始动身）
  //   迁徙窗+猎物稀缺+变冷+高猎压    → drive=50+40+30+30=150 → 150/52.5=2.86 → E_inf≈99 → 强档（整群动身）
  //   非迁徙窗                        → gates 关 → 静息（哪怕猎物再稀缺，也不在错的季节走）
  herd_migrate_pressure: {
    weights: {
      [DENDRITES.MIGRATION_WINDOW]:    +0.5,
      [DENDRITES.PREY_DENSITY]:        +0.4,   // 猎物稀缺（dendrite 翻转）→ 想走
      [DENDRITES.TEMP_TREND]:          +0.3,   // 变冷 → 想南迁（需求度：降温=100）
      [DENDRITES.POPULATION_PRESSURE]: +0.3,   // 被猎狠 → 想走
    },
    gates: { [DENDRITES.MIGRATION_WINDOW]: 50 },
    threshold: 55, decay: 0.002, cooldownMs: 3600_000, minIntervalMs: 1800_000,
    scope: 'global',
  },

  // ============ A5 winter_scarcity · 严冬生态紧（生态级 global）============
  // 读：SEASON_PHASE（冬=100）· PREY_DENSITY（猎物稀缺）· BIRTH_RATE_CURRENT（出生率，负）。
  // 门：SEASON_PHASE ≥ 90（只有深冬才起这念头——春/夏/秋 gate 关）。
  // 标定（driveScale = 正权和(0.5+0.4)×35 = 31.5）：
  //   深冬(100)+猎物稀缺(100) → drive=50+40=90 → 90/31.5=2.86 → E_inf≈99 → 强档（全生态饿肚子张力）
  //   仅深冬(猎物尚可)         → drive=50 → 50/31.5=1.59 → E_inf≈92 → 中档（严冬叙事）
  //   非深冬                    → gates 关 → 静息。⚠️ 只调制叙事/夜袭权重，数值仍走 L1。
  winter_scarcity: {
    weights: {
      [DENDRITES.SEASON_PHASE]:      +0.5,   // 越近深冬越紧
      [DENDRITES.PREY_DENSITY]:      +0.4,   // 猎物稀缺叠加
      [DENDRITES.BIRTH_RATE_CURRENT]: -0.3,   // 有新生 → 生态尚有生机（抑制）
    },
    gates: { [DENDRITES.SEASON_PHASE]: 90 },
    threshold: 55, decay: 0.002, cooldownMs: 7200_000, minIntervalMs: 3600_000,
    scope: 'global',
  },

  // ============ B1 seasonal_breeder · 季节繁殖（per-herd）============
  // 读：BREED_WINDOW · BIRTH_RATE_CURRENT · POPULATION_PRESSURE（负）。
  // 门：BREED_WINDOW ≥ 50（非繁殖季 → 不生——承接 HERD_BIRTH_RATE.spring 基准）。
  // 标定（driveScale = 正权和(0.6+0.3)×35 = 31.5）：
  //   繁殖窗+出生率0+无猎压       → drive=0.6*100=60 → 60/31.5=1.90 → E_inf≈95 → 强档（正常产仔）
  //   繁殖窗+出生率0+高猎压(100)  → drive=60−0.5*100=10 → 10/31.5=0.32 → E_inf≈31 → 不触发（被猎狠→不繁殖）
  //   非繁殖窗                     → gates 关 → 静息。axon 走 fauna 既有繁殖路径（发事件不直接改数值）。
  seasonal_breeder: {
    weights: {
      [DENDRITES.BREED_WINDOW]:        +0.6,   // 季节主驱动
      [DENDRITES.BIRTH_RATE_CURRENT]:  +0.3,   // 兽群自身状态（密度/年龄结构合成）
      [DENDRITES.POPULATION_PRESSURE]: -0.5,   // 猎压力 → 抑制繁殖（负权抑制）
    },
    gates: { [DENDRITES.BREED_WINDOW]: 50 },
    threshold: 55, decay: 0.002, cooldownMs: 86400_000, minIntervalMs: 3600_000,
    scope: 'herd',
  },

  // ============ B2 prey_flight_stress · 掠食逼近惊逃（per-herd）============
  // 读：PREDATOR_NEAR（掠食者距离×数量）· PREY_DENSITY · NIGHT。
  // 门：PREDATOR_NEAR ≥ 30（没掠食者靠近 → 不起惊逃念头）。
  // 标定（driveScale = 正权和(0.7+0.2+0.1)×35 = 35）：
  //   掠食逼近(100)+猎物稀+夜 → drive=70+20+10=100 → 100/35=2.86 → E_inf≈99 → 强档（惊逃/戒备）
  //   仅掠食逼近(100)          → drive=70 → 70/35=2.0 → E_inf≈96 → 中档（抬头警觉）
  //   掠食远(<30)               → gates 关 → 静息。axon 调兽群惊逃阈值/情绪。
  prey_flight_stress: {
    weights: {
      [DENDRITES.PREDATOR_NEAR]: +0.7,   // 主驱动：掠食者贴近
      [DENDRITES.PREY_DENSITY]:   +0.2,   // 猎物少 → 更易受惊
      [DENDRITES.NIGHT]:          +0.1,   // 夜里更慌
    },
    gates: { [DENDRITES.PREDATOR_NEAR]: 30 },
    threshold: 60, decay: 0.01, cooldownMs: 600_000, minIntervalMs: 300_000,
    scope: 'herd',
  },

  // ============ B3 hibernation_seek · 冬眠蛰伏（per-herd · 洞熊专属）============
  // 读：HIBERNATION_WINDOW · TEMP_ENV（负：越暖越不想蛰）· FATIGUE。
  // 门：HIBERNATION_WINDOW ≥ 50（非冬眠季 → 不蛰）。物种门（cave_bear）在注册层过滤——
  //   ensureHerdNeurons 仅对 species==='cave_bear' 的群挂本 kind（map 现 2 群洞熊，见 P2 spawn）。
  // 标定（driveScale = 正权和(0.7+0.2)×35 = 31.5）：
  //   冬眠窗+极寒(TEMP_ENV≈-30→归一化0)+累 → drive=70+0+20=90 → 90/31.5=2.86 → E_inf≈99 → 强档（蛰伏）
  //   仅冬眠窗(不冷不累)                 → drive=70 → 70/31.5=2.22 → E_inf≈97 → 中档
  //   非冬眠窗                            → gates 关 → 静息。
  hibernation_seek: {
    weights: {
      [DENDRITES.HIBERNATION_WINDOW]: +0.7,   // 季节主驱动
      [DENDRITES.TEMP_ENV]:           -0.4,   // 越暖（TEMP_ENV 大）越不想蛰（负权抑制）
      [DENDRITES.FATIGUE]:            +0.2,   // 累 → 想找洞
    },
    gates: { [DENDRITES.HIBERNATION_WINDOW]: 50 },
    threshold: 55, decay: 0.001, cooldownMs: 86400_000, minIntervalMs: 3600_000,
    scope: 'herd',
  },

  // ============ C1 overhunt_warn · 过度狩猎警示（global 叙事）============
  // 读：MAMMOTH_DENSITY（稀缺度）· POPULATION_PRESSURE（猎压）· IRRECOVERABLE。
  // 门：MAMMOTH_DENSITY ≥ 60（还很丰 → 闭嘴）。
  // 标定（driveScale = 正权和(0.6+0.4+0.8)×35 = 63）：
  //   IRRECOVERABLE=100 单满          → drive=80 → 80/63=1.27 → E_inf≈85 → 高档（"它们回不来了"）
  //   稀缺100+猎压100+不可恢复100     → drive=60+40+80=180 → 180/63=2.86 → E_inf≈99 → 最高档（全服哀告）
  //   ⚠️ 这是"世界的叹息"不是玩家惩罚 → 冷却 6h，避免刷屏。
  overhunt_warn: {
    weights: {
      [DENDRITES.MAMMOTH_DENSITY]:    +0.6,   // 越少越紧张（稀缺度翻转）
      [DENDRITES.POPULATION_PRESSURE]: +0.4,   // 猎压越高越该喊
      [DENDRITES.IRRECOVERABLE]:       +0.8,   // 不可恢复 → 单独满标度就到高档
    },
    gates: { [DENDRITES.MAMMOTH_DENSITY]: 60 },
    threshold: 55, decay: 0.002, cooldownMs: 21600_000, minIntervalMs: 3600_000,
    scope: 'global',
  },

  // ============ C2 corpse_hygiene · 弃尸掩埋念头（player）============
  // 读：CORPSE_EXPOSED（身边弃尸）· NIGHT · FATIGUE（负）。
  // 门：CORPSE_EXPOSED ≥ 50（没弃尸 → 不该起掩埋念头）。
  // 标定（driveScale = 正权和(0.8+0.2)×35 = 35）：
  //   弃尸100+夜100 → drive=80+20=100 → 100/35=2.86 → E_inf≈99 → 强档（拖走/掩埋）
  //   弃尸60 单主项 → drive=48 → 48/35=1.37 → E_inf≈87 → 弱档（闻着味了）
  //   无弃尸          → gates 关 → 静息。在线推叙事；托管可自动掩埋（接 defense）。
  corpse_hygiene: {
    weights: {
      [DENDRITES.CORPSE_EXPOSED]: +0.8,   // 主驱动：身边有没埋的尸体
      [DENDRITES.NIGHT]:          +0.2,   // 夜里有味更招掠食者（调制）
      [DENDRITES.FATIGUE]:        -0.2,   // 太累懒得拖
    },
    gates: { [DENDRITES.CORPSE_EXPOSED]: 50 },
    threshold: 55, decay: 0.004, cooldownMs: 1800_000, minIntervalMs: 900_000,
    scope: 'player',
  },

  // ============ C3 forage_broaden · 转广谱念头（player）============
  // 读：LARGE_PREY_SCARCITY（大型稀缺）· SMALL_PREY_AVAIL（小东西可得）· HUNGER（饿）。
  // 门：LARGE_PREY_SCARCITY ≥ 50（大型兽还多 → 没必要转）。
  // 标定（driveScale = 正权和(0.6+0.3+0.2)×35 = 38.5）：
  //   稀缺100+小东西100+饿100 → drive=60+30+20=110 → 110/38.5=2.86 → E_inf≈99 → 强档（试试小的/植物）
  //   稀缺60 单主项           → drive=36 → 36/38.5=0.94 → E_inf≈74 → 弱档
  //   大型还多(<50)            → gates 关 → 静息。叙事提示，不强制转型。
  forage_broaden: {
    weights: {
      [DENDRITES.LARGE_PREY_SCARCITY]: +0.6,   // 主驱动：大型兽不够了
      [DENDRITES.SMALL_PREY_AVAIL]:    +0.3,   // 小东西/植物好找
      [DENDRITES.HUNGER]:              +0.2,   // 饿了更愿意将就
    },
    gates: { [DENDRITES.LARGE_PREY_SCARCITY]: 50 },
    threshold: 55, decay: 0.003, cooldownMs: 3600_000, minIntervalMs: 1800_000,
    scope: 'player',
  },

  // ============ C4 selective_hunt_hint · 带崽母兽克制念头（player 叙事）============
  // 读：SELECTIVE_HUNT_RISK（近期杀过带崽母兽）· HERD_FITNESS · NIGHT（负）。
  // 门：SELECTIVE_HUNT_RISK ≥ 1（近期没犯过 → 不起这念头）。
  // 标定（driveScale = 正权和(0.7+0.2)×35 = 31.5）：
  //   风险100+群尚健100 → drive=70+20=90 → 90/31.5=2.86 → E_inf≈99 → 强档（"那头带着崽……"）
  //   风险100 单主项    → drive=70 → 70/31.5=2.22 → E_inf≈97 → 中档
  //   近期没犯           → gates 关 → 静息。纯叙事提示，不做强制（玩家仍可杀）。
  selective_hunt_hint: {
    weights: {
      [DENDRITES.SELECTIVE_HUNT_RISK]: +0.7,   // 主驱动：近期刚猎了带崽母兽
      [DENDRITES.HERD_FITNESS]:        +0.2,   // 群还健 → 更该留着（提示）
      [DENDRITES.NIGHT]:               -0.1,   // 夜里看不清崽 → 淡化
    },
    gates: { [DENDRITES.SELECTIVE_HUNT_RISK]: 1 },
    threshold: 55, decay: 0.003, cooldownMs: 7200_000, minIntervalMs: 3600_000,
    scope: 'player',
  },

  // ============ C5 tend_sprout · 照料芽（eraGate:2 · 当前 dormant）============
  // seed_curious 的姊妹：前者"想试试能不能种"，后者"这株芽得有人照看"。
  // ⚠️ 与 seed_curious 同纪律：除 FIRST_SEED_TRY 外不得有任何正权重（"没芽永不 firing"）。
  // 标定（driveScale = 正权和(1.0)×35 = 35）：
  //   有芽(100)+不饿不累 → drive=100 → 100/35=2.86 → E_inf≈99 → 强档（去照看/松土）
  //   没芽               → gates(FIRST_SEED_TRY≥50) 关 → 静息。eraGate:2 在 stage1 恒 dormant。
  tend_sprout: {
    eraGate: 2,
    weights: {
      [DENDRITES.FIRST_SEED_TRY]: +1.0,   // 唯一的正主项
      [DENDRITES.HUNGER]:         -0.2,   // 饿得慌顾不上照料
      [DENDRITES.FATIGUE]:        -0.3,   // 累 → 抑制
    },
    gates: { [DENDRITES.FIRST_SEED_TRY]: 50 },
    threshold: 55, decay: 0.003, cooldownMs: 1800_000, minIntervalMs: 900_000,
    scope: 'player',
  },

  // ============ C6 domestication_drift · 专采惯性（eraGate:2 · 当前 dormant）============
  // 读：DOMESTICATION_PROGRESS（长期专采同种的沉淀）· SEASON_PHASE · HUNGER（负）。
  // 门：DOMESTICATION_PROGRESS ≥ 1（从没专采过 → 没这惯性）。
  // 标定（driveScale = 正权和(0.7+0.2)×35 = 31.5）：
  //   驯化进度100+果季75 → drive=70+15=85 → 85/31.5=2.70 → E_inf≈99 → 强档（老去那几丛）
  //   stage1：DOMESTICATION_PROGRESS 恒 0 → gates 关；叠 eraGate:2 双保险恒 dormant。
  domestication_drift: {
    eraGate: 2,
    weights: {
      [DENDRITES.DOMESTICATION_PROGRESS]: +0.7,   // 主驱动：专采沉淀
      [DENDRITES.SEASON_PHASE]:           +0.2,   // 果熟季更想回那几丛
      [DENDRITES.HUNGER]:                 -0.2,   // 饿得慌就不挑地方了
    },
    gates: { [DENDRITES.DOMESTICATION_PROGRESS]: 1 },
    threshold: 55, decay: 0.001, cooldownMs: 86400_000, minIntervalMs: 3600_000,
    scope: 'player',
  },

  // ============ D1 ecology_consensus · 群体生态共识校正（global）============
  // 读：GROUP_ECOLOGY_CONSENSUS（L3 多数族人近来在做什么生态行为）· SEASON_PHASE。
  // 门：GROUP_ECOLOGY_CONSENSUS ≥ 50（群体还没形成生态共识 → 不起校正念头）。
  // 标定（driveScale = 正权和(0.6+0.2)×35 = 28）：
  //   共识100 单主项 → drive=60 → 60/28=2.14 → E_inf≈97 → 强档（"大伙都这么做"的先验）
  //   stage1 未接 L3 ⇒ 信号恒 0 → gates 关 → 静息。只调 dendrite 归一化/叙事，不改权重。
  ecology_consensus: {
    weights: {
      [DENDRITES.GROUP_ECOLOGY_CONSENSUS]: +0.6,   // 主驱动：群体共识强度
      [DENDRITES.SEASON_PHASE]:            +0.2,   // 季节调制
    },
    gates: { [DENDRITES.GROUP_ECOLOGY_CONSENSUS]: 50 },
    threshold: 60, decay: 0.001, cooldownMs: 86400_000, minIntervalMs: 3600_000,
    scope: 'global',
  },

  // ============ D2 knowledge_seek_ecology · 生态知识查阅念头（player · L4 联动）============
  // 读：SEASONAL_SHIFT（换季突变）· TEMP_TREND · FIRST_SEED_TRY。
  // 门：SEASONAL_SHIFT ≥ 40（"天在变"才想查）。
  // 标定（driveScale = 正权和(0.6+0.4+0.3)×35 = 45.5）：
  //   换季100 单满 → drive=60 → 60/45.5=1.32 → E_inf≈87 → 强档（该去弄明白了）
  //   换季100+变冷100+有芽100 → drive=60+40+30=130 → 130/45.5=2.86 → E_inf≈99 → 最高档
  knowledge_seek_ecology: {
    weights: {
      [DENDRITES.SEASONAL_SHIFT]: +0.6,   // 换季突变 → 想弄明白
      [DENDRITES.TEMP_TREND]:     +0.4,   // 变冷/变暖 → 想知道还会怎么变
      [DENDRITES.FIRST_SEED_TRY]: +0.3,   // 见新芽 → 想查这是什么
    },
    gates: { [DENDRITES.SEASONAL_SHIFT]: 40 },
    threshold: 60, decay: 0.003, cooldownMs: 3600_000, minIntervalMs: 1800_000,
    scope: 'player',
  },

  // ======================================================================
  // A2 · 战斗神经元族（2026-09-25 · docs/19 §3.3 复用层）· 新增 6 kind
  // ----------------------------------------------------------------------
  // 【认知边界（铁律 8）整族 eraGate:2】旧石器部落只有"被夜袭/围猎猛犸"的状态机驱动；
  //   "有组织地攻击/追击/集结另一群人"要等前农耕萌芽（驯养马匹、剩余可掠、邻接文明单元）
  //   之后才存在于脑子里。stage1 恒 dormant：注册/持久化/接口全在，膜电位恒 0、永不 firing。
  // 【纪律（§1.5）】gates 管"许可"（无敌人不警戒 / 敌未溃不追 / 无号不聚），weights 管"多想"。
  //   每个 kind 标 driveScale=正权和×35、单主项满标度 E_inf、全满 E_inf、gate 关时静息。
  // 【铁律 1】本组只产出"念头"（axon 事件），数值在 battleModel.js，对玩家只出叙事。
  // 【D6 指挥模式 · 待作者拍板】本组 firing 后默认走"玩家下大方向 + AI 执行细节"的混合方向
  //   （docs/19 §3.7 D6 讨论倾向，非已定案）。本族不擅自写死指挥细节，axon 只表达"起了这个念头"。
  // ======================================================================

  // ============ battle_scout 侦查（unit/camp 级 · eraGate:2）============
  // 读：ENEMY_UNSCOUTED（邻接有未探明群体）· WAR_SPOIL（打听有什么可图）· HOSTED。
  // 门：ENEMY_UNSCOUTED ≥ 1——没有未知邻接地带就不派探子（"无目标不侦查"）。
  // 标定（driveScale = 正权和(0.6+0.25+0.1)×35 = 33.25）：
  //   有陌生群体(100)+无可图(0)+不托管 → drive=60 → 60/33.25=1.80 → E_inf≈96 → 派人探
  //   有陌生群体(100)+有可图(100)+托管(100) → drive=60+25+10=95 → 2.86 → E_inf≈99（强探）
  //   边界都摸清(0) → gates 关 → 静息。
  battle_scout: {
    eraGate: 2,
    weights: {
      [DENDRITES.ENEMY_UNSCOUTED]: +0.6,   // 主驱动：邻接有不认识的群体
      [DENDRITES.WAR_SPOIL]:        +0.25,  // 打听明白有什么可图（调制）
      [DENDRITES.HOSTED]:           +0.1,   // 托管自动放哨探路（调制项，不单独触发）
    },
    gates: { [DENDRITES.ENEMY_UNSCOUTED]: 1 },
    threshold: 60, decay: 0.004, cooldownMs: 1800_000, minIntervalMs: 900_000,
    scope: 'camp',
  },

  // ============ battle_alert 警戒（unit/camp 级 · eraGate:2）============
  // 读：ENEMY_NEAR（敌接近度）· NIGHT · FIRE_OUT · HOSTED_COUNT。
  // 门：ENEMY_NEAR ≥ 1——★"无敌人不警戒"（任务硬约束）。没敌群靠近时绝不放哨紧张。
  // 标定（driveScale = 正权和(0.7+0.2+0.15+0.1)×35 = 40.25）：
  //   敌贴脸(100)+夜(100)+火熄(100)+有人手(100) → drive=70+20+15+10=115 → 2.86 → E_inf≈99 → HIGH
  //   仅敌近(100)其余0                  → drive=70 → 70/40.25=1.74 → E_inf≈91 → STAND（留人放哨）
  //   无敌(0)                           → gates 关 → 静息。
  battle_alert: {
    eraGate: 2,
    weights: {
      [DENDRITES.ENEMY_NEAR]:    +0.7,     // 主驱动：敌群贴多近
      [DENDRITES.NIGHT]:         +0.2,     // 夜里更紧
      [DENDRITES.FIRE_OUT]:      +0.15,    // 洞口火熄=敌敢摸上来
      [DENDRITES.HOSTED_COUNT]:   +0.1,    // 有人手才能分班放哨
    },
    gates: { [DENDRITES.ENEMY_NEAR]: 1 },
    threshold: 60, decay: 0.008, cooldownMs: 300_000, minIntervalMs: 300_000,
    scope: 'camp',
  },

  // ============ battle_attack 攻击（unit/camp 级 · eraGate:2）============
  // 读：ENEMY_WEAKNESS（敌相对我方劣势）· WAR_SPOIL（可图）· WAR_MORALE（士气）。
  // 门：ENEMY_PRESENT≥1（接战照面）· WAR_SPOIL≥1（无利不起早）· ENEMY_WEAKNESS≥30（没基本胜算不浪战）。
  // 标定（driveScale = 正权和(0.6+0.3+0.2)×35 = 38.5）：
  //   敌弱(100)+可图(100)+士气高(100) → drive=60+30+20=110 → 2.86 → E_inf≈99 → 动手
  //   略占优(WEAKNESS=40)+可图(100)+士气(50) → drive=24+30+10=64 → 1.66 → E_inf≈91 → 打
  //   敌强(WEAKNESS=0)                → gates(WEAKNESS<30) 关 → 静息（不打无把握之仗）
  battle_attack: {
    eraGate: 2,
    weights: {
      [DENDRITES.ENEMY_WEAKNESS]: +0.6,    // 主驱动：敌弱我强才打
      [DENDRITES.WAR_SPOIL]:      +0.3,    // 有战利品可图
      [DENDRITES.WAR_MORALE]:     +0.2,    // 士气高更敢打
    },
    gates: {
      [DENDRITES.ENEMY_PRESENT]: 1,
      [DENDRITES.WAR_SPOIL]:     1,
      [DENDRITES.ENEMY_WEAKNESS]: 30,     // 没基本胜算不浪战
    },
    threshold: 60, decay: 0.006, cooldownMs: 1800_000, minIntervalMs: 600_000,
    scope: 'camp',
  },

  // ============ battle_pursue 追击（unit/camp 级 · eraGate:2）============
  // 读：ENEMY_ROUTED（敌已溃）· CAVALRY_PURSUIT（有骑兵可追）· WAR_MORALE · FATIGUE。
  // 门：ENEMY_ROUTED ≥ 1——敌没溃退绝不追击（不追着严整之敌跑）。
  // 标定（driveScale = 正权和(0.7+0.25+0.15)×35 = 38.5）：
  //   敌溃(100)+有骑兵(100)+士气高(100)+不累(0) → drive=70+25+15=110 → 2.86 → E_inf≈99 → 追
  //   敌溃(100)+无骑兵(0)+士气(50)             → drive=70+0+7.5=77.5 → 2.0 → E_inf≈96（徒步也追）
  //   敌未溃(0)                                  → gates 关 → 静息。FATIGUE 只负向抑制。
  battle_pursue: {
    eraGate: 2,
    weights: {
      [DENDRITES.ENEMY_ROUTED]:    +0.7,   // 主驱动：敌溃了
      [DENDRITES.CAVALRY_PURSUIT]: +0.25,  // 代差：骑兵才追得动（徒步也能追一段）
      [DENDRITES.WAR_MORALE]:      +0.15,  // 士气高追得动
      [DENDRITES.FATIGUE]:         -0.2,   // 累了不追
    },
    gates: { [DENDRITES.ENEMY_ROUTED]: 1 },
    threshold: 60, decay: 0.01, cooldownMs: 300_000, minIntervalMs: 180_000,
    scope: 'camp',
  },

  // ============ battle_retreat 撤退（unit/camp 级 · eraGate:2）============
  // 读：OUR_LOSSES（我方伤亡/不利）· ENEMY_OVERWHELM（敌压来）· WOUNDED。
  // 门：OUR_LOSSES ≥ 40——小挫不撤，战局明显不利才起脱战念头。
  // 标定（driveScale = 正权和(0.7+0.4+0.2)×35 = 45.5）：
  //   伤亡重(100)+敌压(100)+有伤员(100) → drive=70+40+20=130 → 2.86 → E_inf≈99 → 撤
  //   仅伤亡重(100)+敌未压(0)          → drive=70 → 1.54 → E_inf≈89 → 撑不住要撤
  //   小挫(20)                          → gates(<40) 关 → 静息（不轻易溃散）
  battle_retreat: {
    eraGate: 2,
    weights: {
      [DENDRITES.OUR_LOSSES]:      +0.7,   // 主驱动：己方伤亡/战局崩
      [DENDRITES.ENEMY_OVERWHELM]: +0.4,   // 敌压倒性压来
      [DENDRITES.WOUNDED]:         +0.2,   // 抬着伤员更想脱战
    },
    gates: { [DENDRITES.OUR_LOSSES]: 40 },
    threshold: 60, decay: 0.01, cooldownMs: 600_000, minIntervalMs: 180_000,
    scope: 'camp',
  },

  // ============ battle_rally 集结（unit/camp 级 · eraGate:2）============
  // 读：MUSTER_SIGNAL（烟燧号角）· ALLY_SCATTERED（人手散）· BATTLE_NEARBY（近处交火）· WAR_MORALE。
  // 门：MUSTER_SIGNAL ≥ 1——没集结号令不散人聚拢（"无号不聚"）。
  // 标定（driveScale = 正权和(0.6+0.3+0.1)×35 = 35）：
  //   有号(100)+人散(100)+近处打(100)+士气(50) → drive=60+30+5=95 → 2.71 → E_inf≈99 → 聚拢
  //   有号(100)+人已齐(0)+无战事(0)          → drive=5 → 0.14 → E_inf≈14 <60 → 不必聚
  //   无号(0)                                  → gates 关 → 静息。
  battle_rally: {
    eraGate: 2,
    weights: {
      [DENDRITES.ALLY_SCATTERED]: +0.6,    // 主驱动：散在各处的人该拢回来
      [DENDRITES.BATTLE_NEARBY]:  +0.3,    // 近处在交火要聚拢增援
      [DENDRITES.WAR_MORALE]:     +0.1,    // 士气高更响应号令
    },
    gates: { [DENDRITES.MUSTER_SIGNAL]: 1 },
    threshold: 60, decay: 0.008, cooldownMs: 600_000, minIntervalMs: 300_000,
    scope: 'camp',
  },

  // ======================================================================
  // C3 · 知识反哺行为族（2026-09-25 · docs/19 §4.4「神经元读写知识」）
  // ----------------------------------------------------------------------
  // 【这族干什么】知识层（knowledge.js，C1/C2）产生的知识项，反喂成神经元输入：
  //   有陷阱知识的象群 → 绕行念头；有入侵预警的部落 → 戒备念头。
  // 【纪律（§1.5，与 seed_curious 同款）】
  //   · 唯一正驱动就是"知道这条知识"那个 dendrite；gates 也压在同一个 dendrite 上。
  //   · 知识项不存在 ⇒ dendrite=0 ⇒ gate(≥1) 关 ⇒ 目标电位回静息、**永不 firing**（核心负例）。
  //   · ⚠️ 除该 dendrite 外不得加任何正权重——否则"没知识"时也可能被别的正项推过阈值。
  // 【行为管道（硬约束 6）】象群绕行的实际换道路径（abandonWaterFor / mem.abandonedWater）
  //   仍在 fauna.js 既有行为管道里；本族只产出"念头"（叙事 notice），不另起行为系统。
  // ======================================================================

  // ============ herd_trap_avoid · 象群绕行险地（per-herd · eraGate:1）============
  // 读：KNOWLEDGE_TRAP（本群 knowledge.have(TRAP_LOCATION)，空=不知道有坑）。
  // 门：KNOWLEDGE_TRAP ≥ 1——没吃过陷阱亏的群，脑子里没有"绕路"这回事（铁律 8）。
  // 标定（driveScale = 正权和 1.0 × 35 = 35）：
  //   知道一处坑(60)            → drive=60 → 60/35=1.71 → E_inf≈94 → 绕行念头（绕开那处洼地）
  //   知道多处/吃过代价(85)      → drive=85 → 85/35=2.43 → E_inf≈99 → 强烈绕行
  //   没这知识(0)                → gates 关 → 静息，一次都不响（负例断言）
  herd_trap_avoid: {
    weights: {
      [DENDRITES.KNOWLEDGE_TRAP]: +1.0,   // 唯一正驱动：本群知道那处险坑
    },
    gates: { [DENDRITES.KNOWLEDGE_TRAP]: 1 },   // 没吃过陷阱亏 ⇒ 不会有绕路念头
    threshold: 55, decay: 0.003, cooldownMs: 1800_000, minIntervalMs: 900_000,
    scope: 'herd',
  },

  // ============ tribe_vigilant · 部落戒备（per-player · eraGate:1）============
  // 读：KNOWLEDGE_THREAT（本玩家 knowledge.have(THREAT_WARNING)，空=没听说有外敌逼近）。
  // 门：KNOWLEDGE_THREAT ≥ 1——没见过威胁的人，不会无缘无故夜里多留个心眼。
  // 标定（driveScale = 1.0 × 35 = 35）：
  //   有威胁预警(60)      → drive=60 → E_inf≈94 → 戒备念头（夜里多双眼睛）
  //   多条/紧急(85)       → drive=85 → E_inf≈99 → 高度戒备
  //   没这知识(0)         → gates 关 → 静息（production 暂无 threat_warning 发射点 ⇒ 恒静息，
  //                          待 raid/情报网络扩展时由 C2 后续接入；本神经元注册/持久化/接口全在）
  tribe_vigilant: {
    weights: {
      [DENDRITES.KNOWLEDGE_THREAT]: +1.0,  // 唯一正驱动：手里攥着一条威胁预警
    },
    gates: { [DENDRITES.KNOWLEDGE_THREAT]: 1 },
    threshold: 55, decay: 0.003, cooldownMs: 1800_000, minIntervalMs: 900_000,
    scope: 'player',
  },
};

module.exports = { SCHEMES };