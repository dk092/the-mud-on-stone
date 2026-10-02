'use strict';
// config.js —— 运营调控的**单一入口**
// ============================================================================
// 【为什么要有这个文件】
//   这个世界的平衡会随"在线玩家数"漂移：3 个人玩和 30 个人玩，围猎难度不该一样。
//   如果把这类参数散在 world/fauna/carcass 里，每次调平衡都要改代码、重跑全套 _verify——
//   那是运维灾难。所以：**所有可调平衡量收进这里**，改一个数字即可生效，不重写代码。
//
// 【三档托管策略】
//   'protect'  旧行为：离线绝不致死（保命基线；测试服 / 新手期用）
//   'sustain'  新默认：离线照常消耗；**族人会自动就近取用洞里的堆放点 / 冻窖的存粮**；
//              仓空了就开始真挨饿 → 濒死窗口 → 真死。（"下线逃避"不再免费）
//   'harsh'    离线与在线完全同权：不吃不喝就死。
//
// 【铁律仍适用】本文件只放**服务端结算参数**，绝不把概率/公斤/百分比呈现给玩家。
//   玩家看到的始终是叙事（"象群根本不惧这几个人""肉冻硬了，刀子砍不进去"）。
// ============================================================================

// —— 单位口径（与 carcass.PER_PORTION_KG 同源：1 份肉 ≈ 一顿正餐的肉量）——
const KG_PER_PORTION = 0.375;

const config = {
  // ============ 一、托管策略：离线角色怎么活 ============
  hosting: {
    policy: 'sustain',
    // sustain：离线自动取食的触发线（饥饿低于此值就从就近储藏点取一份吃的）
    autoEatBelow: 55,
    // sustain：是否允许自动取用公共粮仓 / 冻窖的存粮
    autoEatFromLarder: true,
    // sustain：离线自动饮水的触发线（渴低于此值且近水，才喝）
    autoDrinkBelow: 55,
    // "近水"判定半径（px）：洞中必有渗水/存水；否则看这个半径内有没有泉/河
    drinkRadiusPx: 60,
    // 离线时是否视为"回洞歇着"（体温恒定 + 有渗水可饮）。
    //   true（默认）→ 离线的唯一死因是**没吃的**（正合"粮尽则被动减员"的设计意图）
    //   false       → 沿用最后一刻的坐标，可能在荒野失温 / 渴死
    shelterWhileOffline: true,
    // ============ S4 离线许可（学习系统 · 设计稿 §3.7 / §4.8）============
    // 【一句话】托管 = 一系列技能的实施：**线上无门槛，线下需许可**。
    //   有人看着（在线）可以试错；没人看着（离线）只做有把握的。
    //   解锁 = 「会了」（亲手做成过 ≥ 1 次）**或**「在线完整跑完过一次」；**解锁不回收**。
    //   未解锁的玩家指派活计，在角色下线时**中止**（未完成作废）。
    // ⛔ **豁免**：`caretaker` 兜底生存（归洞 / 去记忆中的水食 / 洞内休息）与**火堆自动补燃**
    //   不受本约束——那是"活着"，且它就是上面 `policy` 的实现基础。
    // ⛔ 判据是「**原始人做不到**」：一个人没独自做成过的活，黑暗中没人可问就该停手（§1.6 / §3.8）。
    //    **不是**"防现代人挂机"——玩家可以用 AI 代理浏览器，防没有意义。
    offlinePermit: {
      // 总开关。true（默认）⇒ 上面这套生效；false ⇒ 退回旧行为（离线照常推进），留给测试服 / 兼容窗口。
      enabled: true
    }
  },

  // ============ 一之四、新手诞生区与归家引导（2026-09-30）============
  // 【一句话】新角色在「家」周围的固定坐标圈内随机诞生；系统托管式自动带其归家，
  //   途中依次学完 8 个外面指令，到家时正好学完，再进入家园阶段（生火/托管/皮囊…）。
  // 【物理基准】行走速度固定 4 公里/时 = 4000/3600 m/s；1px = 5m ⇒ 约 0.222 px/秒（1:1 真实时间）。
  // 【半径怎么来】spawnRadiusPx = walkPacePxPerSec × ΣoutsideStepMinutes×60。
  //   下面 outsideStepMinutes 合计 ≈ 18 分钟 ⇒ 半径 ≈ 243px，固化进 spawnRadiusPx。
  //   ⛔ 改了步速或时长，必须同步重算半径——否则"到家时正好学完外面指令"不成立。
  newbie: {
    // 家锚点：西风荒洞（半成品）圆心（map.json id 1006：x180 y500 w40 h50 ⇒ 中心 200,525）
    home: { x: 200, y: 525 },
    // 归家步速（px/秒）：4 公里/时（4000/3600/5 ≈ 0.2222）。集中在此便于调。
    //   ⚠️ 单一来源：player:you 会把它下发给前端（walkPacePxPerSec 字段），前端不再硬编码。
    walkPacePxPerSec: 0.2222,
    // 外面指令（边走边学，到家时正好学完）：每步分配的"学习时长"（分钟，真实时间）。
    //   v4 新增 gather_wood（捡枯枝）+ find_food 提前到路上；合计 ≈ 20.2 分钟。半径由此自动推导。
    outsideStepMinutes: {
      observe: 2.0, know_home: 1.5, survey: 2.5, track: 2.5,
      gather_wood: 2.0, find_food: 2.7, lookout: 2.5, find_water: 2.5, self_state: 2.0
    },
    // 诞生区半径（px）：由步速 × 总时长推导并固化；新角色在此圈内随机诞生。
    //   数值由 module.exports 前的重算覆盖（v4：≈ 269px）。
    spawnRadiusPx: 269
  },

  // ============ 一之五、学习与教学（S1：状态机 + 面对面传授）============
  // 【设计稿】docs/01-核心系统/技能习得与一对多教学-2026-09-22.md（§3.6 知识只能面对面 / §4.1 状态机 / §4.2 教学）
  // 【一句话】没有"熟练度"，只有状态机：madeCount 0=未会 / 1=会了 / 2+=熟练；**只增不减、不遗忘**。
  //   状态**只能**由"亲手做成"累加（经 CRAFTS 引擎完工），**没有第二条路**——这就是 §3.6「文本可以传，能力不能传」的实现。
  // 【数值口径】本块全是**机制量**：进 config、进判定，**绝不进玩家叙事**（铁律 1：不弹概率/百分比）。
  learn: {
    enabled: true,
    // 【用户定案 · 不要改回去】施教者一次带几名学徒**不设上限**。
    //   长者当众示范一遍，本来就能被很多人看见；"一次只能教一个"防的是**现代人**的传播速度，
    //   属 §1.6 / §1.7 明说不该做的那一类（不防挂机、不给玩家加无谓摩擦）。
    //   真实的物理边界只有两条：**同坐标**（都得在跟前）+ **亲自实操**（学的人自己动手才作数）。
    // 【同样不要改回去】**不做"人越多越教不细"的收益衰减**：
    //   衰减 = 给玩家加难度 = 压低可玩性，与 §1.7「尽量减少对玩家的影响」直接相抵。
    //   文明进度**不靠"教得慢"来挡**，靠**时代门禁**——主要技能不开放时，学得再快也做不出"木头的自行车"。
    // "同坐标"判定半径（px）：40px ≈ 200m。超出即视为"不在场"，教学会话不再成立。
    //   这是 §3.6「同坐标 + 同时在线」的物理根据，也是"示范物资必须在场"的同一件事。
    sameSpotPx: 40,
    // —— S2 三类中断（设计稿 §4.2 第 5 条）——
    // 施教者疲劳到这条线就教不动了（与 construction.`needs.fatigueMax`=85 **同口径**，不另发明数字）。
    teacherFatigueBreak: 85,
    // 「就在火塘边」的判定半径（px）：会话**开场时**近处若有明火，则此后**火灭即散场**；
    //   开场时本就没火的场子**不受影响**（§1.7：不给玩家加无谓干扰）。
    fireNearPx: 40,
    // 示教须先备齐工序主料（"现场就得有什么"：添柴要有火堆与柴）——§4.2 前置 / §4.7 承载物
    demoNeedsMaterials: true,
    // 状态 → 试做崩裂概率乘子（§4.1：未会的最差、会了偏高、熟练下降）。乘在 CRAFTS 的 failChance 上。
    stateFailMul: { unlearned: 1.25, learned: 1.0, skilled: 0.75 },
    // 熟练者在工序内的体力损耗小幅降低（乘在打制过程的微积疲劳上；§4.1）
    skilledFatigueMul: 0.9,
    // —— S3：异步练习 `练 <工序>`（设计稿 §4.3）——
    // 硬前提 = **状态 ≥ 会了**（"会了"只有一条路：当面教 + 亲手做成）
    //   ⇒ 托管 / 练习是"会了之后"的自动化，**不是学会的捷径**（§3.7 同一条规则的另一个视角）。
    // 无人纠错、更易崩裂：乘在 CRAFTS 的 failChance 上，与 stateFailMul **叠乘**。
    practiceFailMul: 1.25,
    // ⛔ 【用户定案 · 不要加回来】**不做"每日练习上限"**（原 `dailyGainCap` 已删）：
    //   "防挂机堆次数"属 §3.8 说的"防现代人"，与 §1.7「尽量减少对玩家的影响」直接相抵；
    //   何况玩家可以用 AI 代理浏览器，"防"没有意义。文明进度由**时代门禁**兜底，不由摩擦兜底。
    // ⛔ 原 `practiceMul`（"收益减半"）也一并删：状态机只有一个计数器 `madeCount`，
    //   它必须 +1 才能推进状态，"半次"**没有可落的状态量**；练习与试做的差异由 practiceFailMul 表达即可。
    // —— 以下为 S6 的**预留旋钮**（已在设计稿定名；本轮不读取，对应阶段落地时再消费）——
    scoutGateState: 'learned'  // S6：scout 工序细节面板的状态门
  },

  // ============ 一之二、死因约束：只约束"怎么死的"，不约束资源 ============
  // 【用户定案 · 不要改回去】**不对无主资源做任何约束**——不加归属字段、不加配额、不加账目、不加锁。
  //   依据：真实的原始人也这么处理。替代"锁"的是**社会机制**——
  //   生产力低下时，一个人偷不走多少；而他从此失去后续合作，撑不过夏天（食物难存）那段，
  //   第二个冬天必死（除非他不想玩了）。任何游戏都躲不开恶意玩家，所以"防"是没有意义的。
  //   ⇒ 洞内堆放点 / 冻窖 / 尸体 / 拖架**一律无归属、可随意取用**，这是设计，不是欠债。
  //     其中"洞内堆放点"是**玩家自己堆出来的** —— 系统不发仓（v0.7.21 定案）；
  //     容量小、无锁、人人可取：别人的洞里堆着的东西，走过去一样能拿走。详见 AGENTS.md 第 7 条。
  // 【唯一保留的约束】**死因**（注：v0.7.21 起**整体关闭**，见下面 `death.enforce`）。
  death: {
    // ========================================================================
    // 【用户定案 · 2026-09-23（v0.7.21）】死因管理**先不做、也不统计**
    // ------------------------------------------------------------------------
    // 原话："先不做死因管理的系统，也不统计，因为不影响游戏的可玩性，也暂时不管理恶意玩家。
    //         因为以后要考虑收点卡，频繁死，也浪费玩家的钱。所以用未来的营运策略来管理。"
    //
    // ⇒ `enforce: false`（**当前默认**）之下：
    //   · `world.judgeDeath` **不跑** neglect / repeat 两条判据，恒返回"非恶意"；
    //   · `finalizeDeath` **不写** `malicious` / `judgedAs`（**这就是"不统计"**）；
    //   · `restoreAt` 恒 0 ⇒ `identities.rebirthStatus` 永不 restricted ⇒ **没人被挡在重生门外**。
    //
    // 【为什么是开关而不是删代码】"用未来的营运策略来管理"⇒ 这套判据
    //   （有粮不吃 / 反复来去）在**收费运营**下会换一种形态回来（点卡按角色时长计费，
    //   频繁死本身就是代价，不需要额外罚）。判据留着、关掉，将来要接运营策略时不必重写。
    // ⛔ **不要**在别处另写一份"现在关着"的判据 —— 全仓只有这一处开关（`_verify_death_identity.js` 钉住）。
    // ========================================================================
    enforce: false,
    // —— 以下旋钮在 `enforce: true` 时才被消费（当前全部空转，保留以便一键恢复）——
    // 自然死亡的重生冷却（默认 0：自然死不受罚，即刻可重生）
    naturalCooldownMs: 0,
    // 恶意死亡的重生限制窗口
    maliciousCooldownMs: 24 * 3600 * 1000,
    // 判定一（自绝）：饥 / 渴而死，且**人就在庇护区、近旁存粮不少于这么多份** → 判恶意
    //   （有粮可吃偏不吃，躺着等死，不是"世界没粮"）
    neglectPortions: 30,
    // 判定一：庇护区判定半径（px）；同时看这个半径内有没有存粮
    neglectRadiusPx: 120,
    // 判定二（惯犯）：同一身份在一个窗口内累计死亡达这次数 → 判恶意（无论死因）
    repeatDeathsInWindow: 3,
    repeatWindowMs: 72 * 3600 * 1000
  },

  // ============ 一之四、体温与庇护所（P1 R1 物理模型的标定）============
  // 【为什么单列】life.js 的体温是 [0..100] 的**体感尺度**，不是摄氏度——两套口径混用会把
  //   中部严冬算成"温暖"（v0.7.0 实测：中部 -16℃ 露天 24h，体温反而升到 75；南境升到 100）。
  //   ⇒ 摄氏↔体感的换算锚点、洞穴恒温、冷却系数一律收在这里：改寒冷强度只改数字，不动代码。
  body: {
    // 摄氏 → 体感尺度（30=危险低温，55=正常，80=温暖）的线性标定
    //   锚点：中部严冬 -16℃ → 10。配合 kBasePerSec 恰好复现物理模型注释里的
    //   「裸奔 55 → 30 约 2 小时」。改这两个数 = 整体改写寒冷强度。
    tempRefC: -16,
    tempRefLife: 10,
    tempPerC: 2.4,
    // 洞内/庇护所：真实洞穴恒温 ≈ 当地**年均温**（四季平均），冬天比露天暖得多——
    //   这是"庇护所"四个字的物理根据，也是 AGENTS.md 铁律「洞内不能冻死人」的兜底。
    //   实测平衡点：北境 ≈47 / 中部 ≈58 / 南境 ≈66（危险线 30 之上都留足余量）。
    shelterFloorLife: 38,   // 绝对兜底：即便季节表被改到极端，洞内平衡点也不低于此
    shelterBonus: 5,        // 洞内挡风（在年均温之上再抬一档）
    fireBonus: 25,          // 火塘旁局部升温（≈10℃）：中部严冬露天拢火刚好过危险线，北境仍致命
    // 牛顿冷却 dT/dt = -k(T - Teq)
    kBasePerSec: 0.000109,  // 裸奔冷却系数（s⁻¹）
    clothesKCut: 0.7,       // 满保暖衣物把 k 降到 30%
    shelterKFactor: 0.3,    // 洞内挡风 → 冷却慢 3.3 倍
    fireKFactor: 0.5,       // 火塘旁 → 再慢一倍
    // 仅 protect 档托管的体温安全区（sustain/harsh 不享受，见 AGENTS.md 铁律 6）
    protectFloor: 40,
    protectCeil: 85
  },

  // ============ 一之二、败血症（认知边界第一类：真实但不被认知）============
  // 【真实但不被认知】感染 → 败血症是**真实会发生**的（后端照实算，状态机齐全），
  //   但原始人脑子里没有"细菌 / 感染 / 败血症"这些范畴（AGENTS.md 铁律 8.1）。
  //   ⇒ 玩家看到的只有**身体在发生什么**（发烫、渗浑水、人渐渐凉下去），
  //     永远看不到病名、看不到"需要抗生素"这类现代因果。
  // 【默认不打扰】不放 warning、不主动推送；只在伤口检视 / 死亡叙事里以处境呈现。
  sepsis: {
    enabled: true,
    onsetAfterMs: 6 * 3600_000,   // 感染持续 6 小时后才可能转成败血（给救治留窗口）
    chancePerHour: 0.12,          // 之后每小时的判定概率
    cleansedMul: 0.6,             // 已清创处理 → 概率打折
    worsenMul: 1.8,               // 转成败血后伤口恶化 ×1.8
    careNoLongerHeals: true,      // 败血后"回洞烤火吃饱睡好"不再让伤口好转——只能靠外敷拖慢（终态）
    dressMul: 0.4                 // 败血后外敷只能拖慢，不能逆转（乘在 slowMul 上）
  },

  // ============ 一之三、猛犸灭绝阈值（P1 Level B：栖息地收缩 → K 值动态）============
  // 【考古锚点】1.2 万年前→现在的升温，猛犸草原栖息地约收缩 90%（F4）；冻原→森林→草原消失。
  //   设计铁律 K5：「栖息地收缩先于种群崩溃」——气候收缩自动抬高狩猎效率，不靠玩家杀光、也不靠系统硬塞。
  //   本块只放平衡量；玩家看到的永远是叙事（"猛犸好像往南边山谷跑了"），绝不弹数字。
  extinction: {
    // 草原收缩曲线：自「游戏元年 worldEpoch」起经过的"月数" → 草原比例（1=满草场，0.1=基本灭绝）
    //   0 月=猛犸巅峰(1.0) → 3 月(0.9) → 6 月(0.7，玩家第一次感到"猛犸变少了")
    //   → 9 月(0.4，被逼到几个角落) → 12 月(0.2，灭绝前夜) → 15 月(0.1，Wrangel 岛级别小种群)
    shrinkCurve: [
      [0, 1.0], [3, 0.9], [6, 0.7], [9, 0.4], [12, 0.2], [15, 0.1]
    ],
    minRatio: 0.1,             // 草原比例下限（不归零，否则承载量塌成 0）
    // 承载量 K 缩放：capacity = HERD_CAPACITY[kind] * grasslandRatio（在 fauna.tickLifecycle 每 tick 重算）

    // —— R2: Lotka-Volterra 捕食项（人类=捕食者，猛犸=猎物）——
    // 【为什么不用 pressure.human】那是个**只增不减的累计量**（编年史 / 灭绝归因用）。
    //   拿它当"当前狩猎强度"会让繁殖压制永久锁死：停猎十年也不恢复，与 D1（灭绝速度由当前
    //   强度决定）/ D2（压到 ≤8 头后停猎可恢复到 200–300）直接冲突。
    //   ⇒ 真正进方程的是 recentHuman：**按半衰期衰减的近期狩猎强度**。
    lv: {
      alpha: 0.4,          // 捕食项强度：近期强度满值时繁殖率再降 40%
      saturation: 120,     // 近期强度的饱和值（≈ 连续每月猎 60 头的稳态）
      halfLifeDays: 30     // 半衰期（天）：停猎一个"月"压制减半 → 种群恢复得回来（D2）
    },

    // —— 外来迁徙象群刷新（Level B-2，D2/D4 定版）——
    // 【考古锚点】F4 草原收缩 90% + K5「栖息地收缩先于种群崩溃」。新玩家涌入期用"远处冰川化了、几群猛犸往这边跑"
    //   做合理虚构缓冲，避免原生种群被快速杀尽；一旦净流入进低谷就关掉（D4：地球承载力到头了）。
    // 【门控】netPlayerGrowth < peak × lowGrowthStopRatio 时停止刷新（D4 定版：净流入低于峰值一半）。
    //   注意：doc §五 D2 行误写为 `> peak × 0.5`，括号"净流入低于峰值一半"与 README/协议均判定为 `<`，以此为准。
    migration: {
      enabled: true,            // 总开关（关掉则永不刷外来象群）
      intervalMin: 30,          // 评估频率：每 30 分钟由 fauna.tick 触发一次 spawnMigrationHerds
      maxHerds: 8,              // 猛犸群上限（原生 + 迁徙合计），达到即不再刷
      lowGrowthStopRatio: 0.5,  // D4 门控阈值：netPlayerGrowth < peak × 0.5 → 停止刷新
      sizeMin: 8,               // 迁徙象群规模下限（头）
      sizeMax: 18,              // 迁徙象群规模上限（头）
      edges: ['south', 'east'], // 从地图南边/东边冰川方向涌入
      namePrefix: '迁徙',       // 玩家可见名前缀（"迁徙的象群"），无数值
      perCheck: 1,              // 每次评估最多生成几群（避免一夜刷爆）
      // —— netPlayerGrowth 统计口径（ecology.recordPlayerCount 用）——
      sampleWindowDays: 7,      // 增长率计算窗口（天）
      sampleIntervalMin: 60,    // 历史采样节流：至少间隔 60 分钟记一条，避免 60s/tick 把历史撑爆
      historyCap: 400           // 历史样本上限（条）
    }
  },

  // ============ 一之二、QQ 弧 B「第一次得手」的两拍（2026-09-26 QQ-3）============
  // 【为什么单列】弧 B 的心智目标是"我做成了一件事——我手里有家伙了"。它有**两拍**：
  //   拍① 打制石矛成功（我手里有家伙了）· 拍② 第一次用这根矛扎中/放倒（成了）。
  //   两拍都原本被随机性压着：石矛四个工序节点各三成崩裂（首次一次过只有 0.7^4 ≈ 24%），
  //   第一次刺杀又可能被概率否掉。新手的"第一次"不该交给骰子。
  // 【两条都是可一键关掉的保底】关掉即回到旧行为（严格更难），不删判据。
  craft: {
    // 第一次打制石矛必定一次过。旧行为：四个工序节点各 30% 崩裂，七成半会崩一次还掉品质。
    // ⛔ 只保"不崩裂"，不额外加成——一次过 ⇒ failures=0 ⇒ 自然拿到精打（+15% 命中），
    //    不给额外品质，免得曲线失控。
    firstSpearNoCrack: true
  },

  // ============ 二、大型狩猎：围猎人数 → 成事概率 ============
  // 现实依据：猛犸是高风险大型猎物，越少人越赶不动、越围不住。
  // 机制落点：fauna.checkPitCollisions 的有效概率会乘上 partyFactor(参与人数)。
  hunt: {
    // 第一次挥矛必定扎中（拍②保底）。
    // ⛔ 只保"扎中"，**不保放倒**——一次放倒成年象会直接掀翻平衡；
    //    第一矛扎中后要不要再补几下、补在哪，仍然是玩家自己的判断。
    firstSpearGuarantee: true,
    minParty: 4,        // 少于此人数：象群不惧这几个人，驱赶近乎无效
    fullParty: 12,      // 达到此人数：满效（"大型狩猎"成为唯一可靠路径）
    minFactor: 0.06,    // 1 人独猎时的系数（≈6%）
    curve: 'smooth',    // 'linear'（线性）| 'smooth'（低人更难、满编陡增）
    fullBoost: 1.0,     // 满编时对基础概率的整体放大
    driveRadiusPx: 40,  // "在场参与"的判定半径（40px ≈ 200m）

    // —— QQ-4「象群被侵入」· 血腥味（第 7 条真冲红线）——
    // 【为什么单列】此前六条真冲红线里**没有一条**管"人在这群象的地界上开了肠剖肚"。
    //   玩家在象群边上屠宰、或者留下一具没掩埋的死物，象群照旧吃草——这是条真实的行为缺口。
    // 【做什么】① 象群半径内有带肉的尸体 ⇒ 它们更警觉，姿态升级**快一半**；
    //           ② 腥味就在跟前（更近的一档）⇒ 直接真冲（"当你是来抢的"）。
    // 【一键调控】关掉 **只** 抹掉血腥味这一条：不额外加成、不减速，比关掉一条红线干净得多。
    //            ⛔ 别用别的方式"削弱"这条（比如偷偷把半径调到 0）——那等于留了个看不见的开关。
    carcassScent: true, // 带肉的尸体（carcass.remaining > 0）才算血腥源；只剩骨架的不算

    // —— 正面捕猎成年雄象（A3 · D3）——
    // 【为什么单列】D3 定版：正面出击是"玩家自选目标"（专挑成年公象），与"陷阱随机（困谁是谁）"、
    //   "托管原始人（留守族人照老法子代劳）"并列的第三条猎杀路径。代价更高：
    //   公象战力强、会反扑，且需要比猎母群（4–6 人）多一倍的人手。
    // 【一键调控】放宽/收紧正面猎雄只改这一块；enabled:false 可整体关掉这条路径。
    bull: {
      enabled: true,
      minParty: 8,              // 正面拦壮年公象的最低在场人数（低于此：近乎送死）
      fullParty: 12,            // 满编：成事系数满档
      minFactor: 0.55,          // 8 人时的成事系数
      fullFactor: 0.9,          // 12 人时的成事系数（不满 1，给"巨兽的反扑"留余地）
      herdRadiusPx: 60,         // 多近才算"盯上了这群象"（60px ≈ 300m）
      counterInjureChance: 0.5, // 成年公象反扑伤人的概率（D3：50% 反伤 1 人）
      counterHealthLoss: 26,    // 反扑扣掉的生命
      counterFatigueLoss: 16,   // 反扑额外消耗的体力
      spearRoleBonus: 0.1       // 队列里有刺击组时对成事系数的加成
    }
  },

  // ============ 三、携带与分割：处理能力的硬上限 ============
  // 【现实锚点】"背运"和"拖运"是两件事，量级差三倍：
  //   背（皮囊/背架扛在肩上）：负重行军能长时间撑住的量级约 45–50 kg；
  //   拖（印第安雪橇 travois，肩索牵引在地面滑行）：极地人力拖曳实测常态 90–160 kg。
  //   ⇒ 所以背运上限 50 kg，拖动交给 transport（150 kg）。
  //     v0.5.1 曾把背运写成 100 kg——那是拖曳的量级，误放在了肩上，本版校准。
  carry: {
    maxKg: 50,          // 一个人一次**背**得动的上限（kg）
    // 换算成"份"供既有皮囊结算用（≈133 份）
    portions() { return Math.floor(config.carry.maxKg / KG_PER_PORTION); }
  },

  // ============ 三之二、拖架（印第安雪橇 / travois）============
  // 【为什么要有它】一个人背不完一头象，但**拖着**能多搬三倍；而且拖架是世界实体，
  //   可以留在猎场、别人也能用 —— 于是"少数人备好工具也收得完"成为可能。
  // 【一键调控】要整体放宽/收紧"搬运能力"，只改这一块；要关掉拖架，把 enabled 置 false。
  transport: {
    enabled: true,        // 关掉 = 造不出拖架（回到只靠背运的旧世界）
    maxKg: 150,           // 拖架载重上限（kg）——落在极地人力拖曳的 90–160 kg 常态区间
    speedMul: 0.6,        // 拖行速度倍率（0.6 × 4km/h = 2.4km/h，对应现实 16–24km/日）
    fatigueMul: 1.6,      // 拖行时的疲劳倍率（拖比走累）
    loadDirectFromCarcass: true,  // 允许从尸体**直接上架**，省掉"先塞满背包再倒出来"
    minPartyToHaul: 1,    // 至少几人才能拖动（预留给"重货需两人抬"的将来）
    breakChancePerTrip: 0  // 预留：每趟往返的磨损概率（本版不触发）
  },
  butcher: {
    secPerPortion: 4,   // 割 1 份肉所需真实秒数（单人 ≈15 份/分钟；多人并行各算各的）
    maxBankSec: 3600,   // 一次最多"攒"多少秒的割肉额度（防离线攒成天文数字）
    frozenBlocks: true, // 冻结后石器切不动
    // 刚冻上还切得动；**冻透**才切不动。这段宽限期 = 你那"一夜"的时间窗。
    freezeGraceMs: 12 * 3600 * 1000
  },

  // ============ 四之一、资源再生：矿脉的缓慢风化 ============
  // 全图只有一处燧石矿脉（南境），石矛/石斧都吃它——若采完永不再生，
  // 全服最多打 3 把石矛就永远瘫痪（而叙事还承诺"过些日子风化出新的再来"）。
  // 【一键调控】要收紧/放宽材料压力，改这两个数字；设 regrowMs: 0 = 关闭再生（硬核模式）。
  resources: {
    flintRegrowMs: 3 * 24 * 3600 * 1000,  // 每 3 个真实日风化出 1 块新燧石
    flintRegrowCap: 6                     // 单矿脉露头存量上限（可采空，慢慢长回来）
  },

  // ============ 四、火与熏制：大型狩猎的"后半场" ============
  // 【为什么要有这一块】v0.5.2 审计（docs/02-玩法设计/大型狩猎玩法审计与待议清单.md）查出两条硬伤：
  //   A1 熏制吞吐是天花板：手熏 10800 人·秒/份 → 一冬要 60–90 人·日连轴；
  //   冻透墙：落尸后 12 小时割不完，剩下的整块作废（冻窖只装得下一头象的 56%）。
  //   两者其实是同一件事 —— **火**。有火：尸体不冻透（分割窗口变成"柴烧多久就多久"）；
  //   有熏房：量产肉干（效率 ×30）。而且**两件都要求"人多"**，于是"大量和玩家合作"成为必需。
  // 【现实锚点】篝火保温是旧石器/极地营地的常识；沟壑式熏坑与半地下熏房是各地的传统保存法。
  // 【一键调控】要放宽/收紧"熏制能力"，只改这一块；关掉整套设施 → enabled:false。
  smoke: {
    enabled: true,
    // —— 火塘 ——
    fireWarmRadiusPx: 45,      // 保温半径（45px ≈ 225m）：半径内尸体不冻透
    fireSecPerWood: 3600,      // 1 根枯木烧 1 小时（现实里一把火就是这么耗柴的）
    fireIgniteMs: 10 * 60 * 1000,  // 生火工序耗时（≈10 分钟，平衡量）：指令触发后角色开始刮木取火，
                                   //   倒计时结束才真正点燃柴堆——避免现代人"生火太快、状态易切"的思维定势
    fireIgniteWood: 1,         // 生火一次耗柴（根）；"添加枯枝/加固火堆"走旧系统的 2 根路径
    maxFireWood: 24,           // 一堆火最多堆多少根（防离线囤成无限火）
    tendRadiusPx: 45,          // "在场作业"的判定半径（45px ≈ 225m）：熏制点只数这个圈里的人
    // —— 熏沟（现场粗制）——
    trenchCapacity: 60,        // 一批装多少（份鲜肉当量）
    trenchPersonSecPerPortion: 240,  // 240 人·秒/份 → 满装一批 = 4 人·小时
    trenchNeedsFirePx: 60,     // 熏沟须紧邻一处**点着的**火塘（60px ≈ 300m）
    // —— 熏房（营地量产，须多人）——
    houseCapacity: 1200,             // 一批最多装多少（份鲜肉当量）
    housePersonSecPerPortion: 360,   // 360 人·秒/份 → 满装一批 = 120 人·小时（3 人 × 40h / 5 人 × 24h）
    houseMinTenders: 3,              // 在场少于 3 人 → 不推进（"烟压不住"）
    houseWoodPerBatch: 12,           // 满装一批耗柴（按投入量折算）
    // —— 转化（份数比）——
    // 两条互不相同，别混用：粗制只脱水、熏干才掉热量。
    //   trench 熏沟：鲜肉 → 半干肉，**1:1**。只脱表层水 → 份数不变、单份变轻（0.375→0.24 kg，0.64×）、
    //                热量不损失。价值在"减重 36% + 保质 24h→5 天"，成本是人力（4 人·小时/批）。
    //   house  熏房：鲜肉 → 肉干，**6:2**（重度脱水，热量损耗 ≈50%，与 CRAFTS.dried_meat 一致）。
    //                半干肉与鲜肉**同份同热量**（饱腹 45），故并入同一条曲线——于是
    //                "先沟后房"与"直接进房"总产出完全一致（粗制那一段不额外损耗）。
    conversion: {
      trench: { in: 1, out: 1 },
      house:  { in: 6, out: 2 }
    }
  },

  // ============ 五之一、文明阶段（一切"分时代"行为的门禁）============
  // 【为什么必须有它】《文明进化与时代更迭》要求所有进化写入 civilization-level.json 可追溯，
  //   但代码里一直没有这个状态 ⇒ 所有"该分阶段解锁"的东西都没有门禁，
  //   于是出现了"石器时代角色想去种地"这种违反禁项清单 1.3 的行为（2026-09-22 自查 V1/V2）。
  // 【核心原则】农耕的触发条件是**生态压力**（人多兽少），**不是角色饥饿**——
  //   角色饿到死也不会推导出种植：他还没学会、社会未进化、周围没有例子。
  //   详见 docs/02-时代规则/石器时代禁项与工艺白名单.md §四（认知边界两条铁律）。
  civilization: {
    // 1 = 旧石器狩猎时代（**当前**；禁项 1.3：农业畜牧零解锁）
    // 2 = 前农耕萌芽（中度生态压力 → 解锁野生种子拾取 + 试探性松土 + seed_curious 念头）
    // 3 = 农耕时代（重度崩盘：象群濒危/灭绝 + 协作与工具等级达标）
    //
    // 【备注 · 作者定案 2026-09-26（QQ-9）】"文明阶段分段解锁"这套**机制**原样留着
    //   （eraGate / eraUnlocked / 单元级 eraUnlockedIn 一个没动，该 dormant 的念头照旧 dormant）；
    //   但**食物保存类工艺**先用起来 —— 它们的 eraGate 一律降到 1（恒开），
    //   不等于"石器时代的人会想到存肉"这条判据作废，而是"**暂时**不作门禁"。
    //   原因：阶段不会自动翻档（autoAdvance=false，只写 pending），门禁一挂就等于这两条工艺
    //   **永远开不了**，过冬保存这条路在现网是断的。
    //   「暂时」二字是明确的收口条件：等后期做**混合模式**（同服并存旧石器部落 / 新石器城邦，
    //   同一念头对前者 dormant、对后者激活，见 eraUnlockedIn）时，再把这里调回 2 甚至做成单元级。
    stage: 1,
    // 是否由生态压力自动推进。
    //   false（**当前默认**）= 只做**评估与记录**：每轮算出"够不够格进阶"，
    //     写进 civilization-level.json 的 pending 字段，**但不真的翻档**，也不推任何 notice。
    //     ⇒ 接口齐全、可追溯、不分散玩家精力；等我（运营）翻档那一刻才生效。
    //   true = 达标即自动翻档（史诗后期才开）。
    autoAdvance: false,
    // 进阶判据（**全是生态压力，没有一条是"角色饿了"**）——
    //   农耕不是被饥饿逼出来的，是被"人还在、兽没了"逼出来的。
    thresholds: {
      // → stage 2：人多兽少，压力持续够久
      toStage2: { populationPressure: 0.6, mammothDensityMax: 0.5, sustainDays: 60 },
      // → stage 3：兽群真的完了
      toStage3: { populationPressure: 0.85, mammothDensityMax: 0.2, sustainDays: 90, requireHerdsGone: true }
    }
  },

  // ============ 五之二、气候信号（给 L2 dendrite 用，不面向玩家）============
  climate: {
    // SEASONAL_SHIFT 的标定：未来 N 天的气温变化达到多少 ℃ 算"正在换季"（满档）。
    //   中部实测 30 天窗口：秋→冬约 16-18℃（2 → -16），季中几乎为 0。
    seasonalLookaheadDays: 30,
    seasonalSwingSaturationC: 18
  },

  // ============ 五之三、生态系统行为窗（2026-09-25 · 生态神经元库 P0 地基）============
  // 【为什么要有它】生态神经元库（docs/03-神经中间件/生态神经元库-...2026-09-25.md）的
  //   A/B 族神经元需要"繁殖窗/育肥窗/冬眠窗/迁徙窗"这些**季节行为窗口**作为 dendrite 数据源；
  //   窗口只回答"哪几个月是哪类行为的窗口"，**不碰任何种群数值**——数值仍由 fauna/ecology 照实算。
  // 【用户定案（2026-09-25）】生态进化（离散度趋向现代习性）是千年/万年尺度的过程，
  //   游戏 2-3 年内几乎不动大节奏；所有生态机制**剥离"真实模拟"、服务玩家为主**；
  //   运营的唯一杠杆 = **调节人数带来的压力**（civilization 阈值），不调节其他。
  //   ⇒ 本段 = "掠食者如何服务玩家"的运营开关：不做死生态仿真，留 mode + 系数，具体手段后续再议。
  ecosystem: {
    // —— 季节行为窗（月份 1–12；沿用 seasonOf 口径：春3-5 / 夏6-8 / 秋9-10 / 冬11-2）——
    windows: {
      breed:       { months: [3, 4, 5] },            // 繁殖窗：春季产仔（承接 HERD_BIRTH_RATE.spring 基准）
      fatten:      { months: [9, 10] },              // 育肥窗：秋季储脂（兽群叙事"壮了"）
      hibernation: { months: [11, 12, 1, 2] },       // 冬眠窗：洞熊蛰伏（B3 hibernation_seek 用）
      migration:   { months: [10, 11, 2, 3] }        // 迁徙窗：冬前南下 + 春初北返（A4 herd_migrate_pressure 用）
    },
    // —— 掠食者管理（服务玩家 · 运营开关；不做死生态仿真）——
    predator: {
      // 模式：'natural' = 神经元按当前数值起念头（默认，服务玩家反馈）；运营手段后续再议。
      mode: 'natural',
      // 跟随灵敏度：调小 = 掠食者对猎物稀缺更敏感（1.0 = 按设计文档标定走）。
      followSensitivity: 1.0,
      // 腐食驻留开关：弃尸是否真的引掠食者驻留分食（false = 只发叙事不驻留，防可玩性损失）。
      scavengerHangAround: true,
      // "减少/迁徙"是否作用于种群数值：false（默认）= 只发叙事/事件、**不真减种群**
      //   ——服务玩家：夜袭玩法不因生态仿真变少；种群走向由 fauna 自然机制决定。
      reducePopulation: false
    },
    // —— C4「带崽母兽」克制念头的记忆窗口（天）——
    //   猎杀"群里还有幼崽的育龄母兽"后，这段时间内玩家会起"是不是该留着它"的念头
    //   （神经元 selective_hunt_hint，纯叙事、不禁止再杀）。过期即忘，不累积、不惩罚。
    selectiveHuntWindowDays: 7
  },

  // —— Q2 洞熊玩法化（原型 · ⚠️ 待作者确认）：占洞 / 组队驱赶 / 冬眠借住 ——
  //   验收（生态神经元库 §7.2 Q2）：洞熊是可玩事件不是惩罚（不加难度、不加惩罚）；
  //   驱赶需要多人协作（非单人秒杀）；冬眠期洞内可利用不破坏铁律 8；零裸数（数值只住本段）。
  //   驱熊属狩猎族 ⇒ 不可托管（worldOps 狩猎闸已纳管，_verify_bear_cave 钉）。
  bearCave: {
    // "占洞"判定：熊心到洞矩形边缘不超过此距即算它占着（map 里两只熊距窝边实测 ≤180px，
    // 生成器 nearCave 上限 200px ⇒ 取 260 留裕量；熊游荡半径 90 不会跑出判定圈）
    claimRadiusPx: 260,
    // 站在离洞边多近才喊得动「驱熊」（太远了声音传不进洞）
    driveStandPx: 200,
    // 协作窗（真实时间）：这段时间内同洞边 others 的驱熊算同一波（与呐喊的"5 秒内同区域"同思路，
    // 驱熊是更重的活计，窗给宽些）
    driveWindowMs: 30 * 1000,
    // 单人两次驱熊之间的喘气间隔（防狂点，与呐喊冷却同量级）
    driveCooldownMs: 8 * 1000,
    // 吼走一头醒着的洞熊至少要几个人（验收：多人协作、非单人秒杀）
    driveMinPeople: 2,
    // 驱离窗（真实时间）：熊被赶出洞后躲开这么久，窗满自己溜达回来（不写死"永不回来"）
    drivenAwayMs: 6 * 60 * 60 * 1000,
    // 驱离期内熊的活动目标压到离窝多远以外（须大于 claimRadiusPx，否则赶了个寂寞）
    driveOutPx: 320,
    // 驱赶失败时熊朝人逼近的距离（象征性——真实时间尺度下它本来就走得很慢，威胁主要靠叙事）
    approachPx: 25,
    // 一次驱熊吼掉的体力 / 累到什么程度吼不动（与呐喊同口径）
    fatigueCost: 12,
    fatigueMax: 88
  },

  // ============ 五之四、区域分片（方案 X 工程底座 · B2 · server/sharding.js）============
  // 【为什么默认 false】分片是性能手段不是世界分裂（铁律 2/4）：当前单进程单服，
  //   世界就是一片。开关关闭时 sharding.shardAt 恒返 'world'、战役钩子为空，
  //   与本开关不存在时**行为完全一致**；开启后世界才按 regions 划分区域片。
  // 【跨片最密集场景】大型狩猎 / 军事冲突不静态硬切，而是由战役运行时
  //   （battleRuntime · A1）按战役临时合并相关片，结算自动还原（docs/19 §五）。
  sharding: {
    // false（现状）= 不分片；true = 按 regions 划分（未配则 2×2 缺省网格）
    enabled: false,
    // 显式布局：[{ id, label, bounds:{x0,y0,x1,y1} }]；空 = 按 worldExtent 走缺省网格
    regions: [],
    // 世界范围（像素，口径同 map.json 的 pixelwidth/pixelheight）
    worldExtent: { w: 800, h: 496 }
  },

  // ============ 五之五、纪元推进与老服生命周期（B3 · server/eraAdvance.js）============
  // 【⛔ D1 / D3 均为开放决策点（docs/19 §2.3/§2.4），本块是"参数化方案 + 待拍板"】
  //   · D1 推进公式：progress = timeProgress × (1 + activity × activityBoostMax)
  //     ——时间打底 + 活跃度加速。讨论倾向如此，但**未拍板**：
  //       enabled=false（当前默认）⇒ eraAdvance.tick() 零副作用，运营仍手翻档（现状不变）。
  //   · D3 老服到顶：建议纪元重置为新文明轮回，玩家积累部分保留——
  //     保留/重置清单与拍板项见 docs/37。本模块只产计划对象，不执行任何重置。
  // 【铁律 2：1:1 真实时间，禁止系统快进】
  //   timeProgress 只按真实流逝算；activity 放大的是"文明被人逼得快"，不是世界时钟跑快。
  // 【autoAdvance=false 基调】即便 enabled=true、ready=true，本模块也**不翻档**——
  //   翻档仍由运营调 civilization.setUnitStage()。拍板后要自动翻档，再加开关。
  eraAdvance: {
    // 总开关：false（**当前默认**）= 连评估都不跑，与本块不存在时行为一致
    enabled: false,
    // 时间打底：从进入本阶段起，经过这么多**真实天**，时间进度达到 1.0
    timeBaselineDays: 365,
    // 活跃度加速系数：活跃度归一化后最多把时间进度放大这么多倍（0=纯时间打底；1=满活跃翻倍）
    activityBoostMax: 1.0,
    // 活跃度采样窗口（天）：保留口径用，窗口内活跃密度归一化（拍板后标定）
    activityWindowDays: 7,
    // 活跃度饱和锚点：这么多"活跃当量/天"对应 activity=1（拍板后标定）
    activitySatPerDay: 16,
    // 生态压力门：农耕是"人多兽少"逼出来的（文明进化与时代更迭.md）。true=未过生态判据不算 ready
    requireEcologicalPressure: true,
    // 最高阶段：到顶即老服，标记"待轮回"（D3 拍板前不处理）
    maxStage: 3
  },

  // ============ 五、籽与芽（L1：农耕起源的触发点）============
  // 【为什么要有这一块】史诗路线图里"猛犸灭绝 = 被迫农耕倒逼"是 2-3 年史诗的核心转折。
  //   而转折点需要一个**世界侧的物**：嚼剩的浆果籽掉在土里，过些天真出了芽——
  //   那是从没人见过的东西。L2 的 `seed_curious` neuron 就靠它 firing（"有人想试试能不能种"）。
  // 【设计红线】这里**只做"世界里有芽"这个事实**，不做种植玩法、不做产量、不弹任何数字。
  //   芽是**提示**，不是系统；能不能种出来，是玩家社群自己的事（L4 抽象层）。
  seed: {
    enabled: true,
    dropChance: 0.25,          // 每摘一份野果，有多大可能在脚边留下籽（不告诉玩家）
    // 掉落 → 发芽：真实天数区间（随机取）
    sproutDelayMinDays: 3,
    sproutDelayMaxDays: 7,
    sproutChance: 0.35,        // 到期后真发出芽的概率（多数籽活不下来）
    witherDays: 10,            // 出芽后无人理会，多少天后枯死
    tendExtendDays: 7,         // 照料一次（浇水/培土）延长多少天
    maxSprouts: 12,            // 全图同时存在的芽上限（防世界堆满）
    maxDrops: 40,              // 未发芽的籽上限
    // 叙事可见半径（px）：站这么近才"看得见有芽"
    noticeRadiusPx: 120
  },

  // ============ 统一知识层 · 行为读口开关（H1 · docs/39，2026-09-25）============
  // 【为什么要有它】C2 已把象群落坑"镜像写"进知识账本（recordDanger → knowledge.emit），
  //   C3 神经元 herd_trap_avoid 已读知识项起"绕行念头"；但此前象群**实际换道/避让**仍读
  //   fauna 本地 h.memory.dangers——念头与走道各读各的，会对不上（念头还在说绕路，本地记忆淡了
  //   象群却走回老路）。H1 把避让读口切到由 knowledge.trap_location 知识项驱动，二者同读一个账本。
  // driveHerdDetour:true（**默认**）= 本群在知识账本里持有的险点才真避让；无 trap_location 知识项
  //   ⇒ 不绕行、照常走旧道（C3 负例，铁律 8：没吃过陷阱亏的群脑子里没有"绕路"这回事）；
  //   载体随群灭绝被摘挂 ⇒ 新群不是载体 ⇒ 不继承旧险（铁律 4）。
  // driveHerdDetour:false = 完全退回旧管道 h.memory.dangers，行为与切换前逐字节一致（可回退）。
  knowledge: {
    driveHerdDetour: true
  },

  // ============ 神经中间件 · 引擎结构参数（2026-09-22 · A 方案率模型）============
  // 这些数值决定"什么时候该 firing"，属平衡量 ⇒ 按 AGENTS.md §1 放 config，运营改一行即可调。
  neuron: {
    // 【率模型】E_inf = 100 × tanh(drive / driveScale)，其中 drive = Σ 权重 × 信号（信号已归一化到 [0,100]）
    //   driveScale 是"饱和点"：drive = driveScale 时目标膜电位 ≈ 76（tanh(1) ≈ 0.762）。
    // 【自动标定】schemes 未显式给 driveScale 时，取「正权重之和 × driveScaleFactor」：
    //   含义 = **所有正项同时满标度（各 100）时 drive = 100·Σw⁺ ≈ 2.9 × driveScale ⇒ E_inf ≈ 99，
    //   最高分档可达**；而"只有一项非零、且该信号只到中低档"时 drive 远够不到阈值 ⇒ 不 firing。
    //   ⇒ 这从机制上治好了"任何单个非零正权重都能触发"（N3a 主体），不再依赖人肉审查权重。
    // 【调法】想更敏感就调小（更易触发），想更迟钝就调大。
    driveScaleFactor: 35
  },

  // ============ 持久化与快照：定期全量落盘（2026-09-23 · Phase 1a）============
  // 【为什么要这档】历史上 16 个模块（fauna/traps/carcass/smoke/defense/...）**只在关机时才落盘**——
  //   进程崩在两次关机之间，层 3"世界运行态"（兽群游荡、陷阱损伤、尸体腐败、神经元膜电位）全丢。
  //   本档把 flushAllState() 的触发频率从"只关机"提升到"定期"，config 可调。
  persistence: {
    // 完整落盘间隔（秒）。默认 600 = 10 分钟。
    //   0 或负数 = 禁用定期全量落盘（退回"只关机"旧行为，留给紧急回退）。
    fullFlushIntervalSec: 600,

    // ============ Phase 1c：关键帧快照 ============
    // 快照 = 某一时刻 .data/world/ 的完整冻结版本（只读），带 SHA1 哈希。
    //   与 Phase 1a 的"定期 flush"关系：flush 每 10 分钟跑，快照每 keyframeIntervalSec 跑——
    //   意味着一份快照包含了 N 次 flush 的累积。
    keyframeIntervalSec: 1800,  // 30 分钟一份
    maxKeyframes: 12,           // 保留最近 12 份（约 6 小时）；0 = 不删

    // ============ P4 flush 成本实测开关（docs/00-定档与spec/P4）============
    //   true = flushAllState() 每步打印耗时（ms），便于定位瓶颈
    //   常态保持 false —— 日志不该变吵；压测/诊断时临时打开
    flushTiming: false
  },

  // ============ 数据回流：匿名神经元训练数据回流（F3 · docs/33）============
  // 【四约束】单独授权 / 默认关闭 / 去标识化 / 服务器不跑游戏 tick（docs/19 §六）。
  //   enabled:false（**当前默认**）⇒ data-backfill.exportBatch() 是 no-op，零流出。
  //   在线服 / 离线沙盒共用此开关；离线沙盒只在作者本地 env MUD_DATA_BACKFILL=1 时开。
  //   详见 server/data-backfill.js 文件头与 docs/33。
  dataBackfill: {
    enabled: false
  },

  // ============ 测试固定密钥（内部开发专用）============
  // 【用途】不用传统登录、只认密钥：测试/开发时用这个固定密钥一键进入，省得每次抄随机串。
  // 【B 方案 · 持久化】测试角色进度照常写入 identities.json / world 存档，重启保留；
  //   手动清理才删（服务端按 isTest 标记过滤清理，不污染正常身份）。
  // 【红线】密钥即身份、丢失即丢失——测试密钥同样遵守。enabled:false 可整体关掉前端入口。
  test: {
    identityKey: 'test-identity-94a7f268bd3c11ef91b50242ac130003',
    enabled: true
  }
};

// ============ 纯函数：围猎人数系数 ============
/**
 * 参与围猎的人数 → 落坑概率系数（0~1）
 * 少于 minParty 时贴着 minFactor；到 fullParty 满效。
 * @param {number} n 在场参与围猎的在线人数
 * @returns {number}
 */
function partyFactor(n) {
  const h = config.hunt;
  const k = Math.max(1, Number(n) || 0);
  if (k >= h.fullParty) return h.fullBoost;
  if (k <= 1) return h.minFactor;
  const t = (k - 1) / (h.fullParty - 1);          // 0..1
  const shaped = h.curve === 'linear' ? t : t * t * (3 - 2 * t);  // smoothstep
  return h.minFactor + (h.fullBoost - h.minFactor) * shaped;
}

/** 参与围猎的人数是否"够格"（够格才有像样的机会） */
function partyEnough(n) { return (Number(n) || 0) >= config.hunt.minParty; }

// ============ 纯函数：正面猎雄人数系数（A3 · D3）============
/**
 * 正面拦成年公象：在场人数 → 成事系数（0~1）。
 * 低于 minParty 直接返回 0（调用方据此拒绝，不给机会）；到 fullParty 满效；
 * 队列里领队是刺击组时略加一档。
 * @param {number} n 在场参与人数
 * @param {boolean} [spearRole] 领队是否刺击组
 * @returns {number}
 */
function bullPartyFactor(n, spearRole = false) {
  const b = config.hunt.bull || {};
  const lo = b.minParty != null ? b.minParty : 8;
  const hi = b.fullParty != null ? b.fullParty : 12;
  const fLo = b.minFactor != null ? b.minFactor : 0.55;
  const fHi = b.fullFactor != null ? b.fullFactor : 0.9;
  const bonus = spearRole ? (b.spearRoleBonus || 0) : 0;
  const k = Math.max(1, Number(n) || 0);
  if (k < lo) return 0;
  if (k >= hi) return Math.min(1, fHi + bonus);
  const t = (k - lo) / Math.max(1, hi - lo);       // 0..1
  const shaped = t * t * (3 - 2 * t);              // smoothstep：低人更难、满编陡增
  return Math.min(1, fLo + (fHi - fLo) * shaped + bonus);
}

/** 携带上限（份）——背运 */
function carryPortions() { return config.carry.portions(); }

/** 拖架是否启用 */
function transportEnabled() { return !!config.transport.enabled; }

/** 拖架载重上限（kg） */
function travoisKg() { return config.transport.maxKg; }

/** 拖架载重上限（份） */
function travoisPortions() { return Math.floor(config.transport.maxKg / KG_PER_PORTION); }

/** 一个人带拖架一次能挪走多少 kg（背 50 + 拖 150 = 200） */
function kgPerHaulerTrip() { return config.carry.maxKg + (transportEnabled() ? travoisKg() : 0); }

/** 拖行速度倍率（无拖架时恒为 1） */
function haulSpeedMul(hasTravois, loaded) {
  if (!hasTravois) return 1;
  // 空架几乎不减速（现实里空拖架很轻），载重后才吃满减速
  return loaded ? config.transport.speedMul : Math.min(1, config.transport.speedMul + 0.25);
}

/** 单人割肉额度：经过 elapsedMs 能割多少份（被 maxBankSec 截断） */
function carveBudget(elapsedMs) {
  const sec = Math.min((Number(elapsedMs) || 0) / 1000, config.butcher.maxBankSec);
  return Math.floor(sec / config.butcher.secPerPortion);
}

/** 火与熏制是否启用 */
function smokeEnabled() { return !!config.smoke.enabled; }

/**
 * 重生冷却（ms）：自然死 vs 恶意死。
 * 玩家文案**永不出现这个数**，仅供服务端结算"身份何时才能再诞生一个角色"。
 * @param {boolean} malicious
 */
function rebirthCooldownMs(malicious) {
  return malicious ? (config.death.maliciousCooldownMs || 0) : (config.death.naturalCooldownMs || 0);
}

/**
 * 熏制转化：把投入折算成产出份数。
 * @param {number} inputPortions      投入的鲜肉份数
 * @param {'trench'|'house'} mode     熏沟只出半干肉；熏房出肉干
 * @param {number} [halfDriedPortions] 熏房里同时投进去的半干肉（与鲜肉同份同热量，合并折算）
 * @returns {number} 产出份数（半干肉 or 肉干）
 */
function smokeYield(inputPortions, mode, halfDriedPortions = 0) {
  const n = Math.max(0, Math.floor(Number(inputPortions) || 0));
  const h = Math.max(0, Math.floor(Number(halfDriedPortions) || 0));
  if (mode === 'trench') {
    const { in: IN, out: OUT } = config.smoke.conversion.trench;
    return Math.floor(n / IN * OUT);          // 1:1 —— 只脱水，不失热量
  }
  const { in: IN, out: OUT } = config.smoke.conversion.house;
  // 合并后一次取整：避免"鲜肉 5 + 半干 1"被拆成两段各取整而白丢一份
  return Math.floor((n + h) / IN * OUT);
}

/** 熏制一批所需的人·秒（按投入量线性） */
function smokeLaborSec(inputPortions, mode) {
  const n = Math.max(0, Math.floor(Number(inputPortions) || 0));
  const per = mode === 'trench' ? config.smoke.trenchPersonSecPerPortion
                                : config.smoke.housePersonSecPerPortion;
  return n * per;
}

/** 熏房一批所需柴火（按投入量折算，满装 = houseWoodPerBatch） */
function smokeWoodNeeded(inputPortions, mode) {
  if (mode !== 'house') return 0;
  const cap = config.smoke.houseCapacity || 1;
  const n = Math.max(0, Math.floor(Number(inputPortions) || 0));
  return Math.max(1, Math.ceil(n / cap * config.smoke.houseWoodPerBatch));
}

/**
 * 摄氏 → 体温体感尺度（0..100，30=危险低温 / 55=正常 / 80=温暖）。
 * 标定锚点全部来自 config.body，改平衡不用改代码。
 * 【口径警告】life.temperature 与 temperatureByY 都已是体感尺度，**不要再对这个结果二次映射**。
 * @param {number} tempC 摄氏度
 */
function tempCToLife(tempC) {
  const b = config.body;
  const c = Number(tempC) || 0;
  return Math.max(0, Math.min(100, b.tempRefLife + (c - b.tempRefC) * b.tempPerC));
}

// ============ 调控自述（给运维/文档看，不给玩家看）============
function describe() {
  const h = config.hunt;
  const rows = [];
  for (const n of [1, 2, 3, h.minParty, 6, 8, h.fullParty, 16]) {
    rows.push(`  ${String(n).padStart(2)} 人 → 成功率系数 ${partyFactor(n).toFixed(3)}`);
  }
  return [
    `托管策略 hosting.policy = ${config.hosting.policy}`,
    `围猎曲线 hunt.curve = ${h.curve}（minParty=${h.minParty} / fullParty=${h.fullParty} / minFactor=${h.minFactor}）`,
    `正面猎雄 hunt.bull：${h.bull.enabled ? '启用' : '已关闭'}（minParty=${h.bull.minParty} / fullParty=${h.bull.fullParty} / 反扑概率 ${h.bull.counterInjureChance}）`,
    ...rows,
    `携带上限 carry.maxKg = ${config.carry.maxKg} kg ≈ ${carryPortions()} 份（背运）`,
    `拖架 transport.maxKg = ${travoisKg()} kg ≈ ${travoisPortions()} 份；拖行 ${config.transport.speedMul}× 步速，疲劳 ${config.transport.fatigueMul}×（${transportEnabled() ? '启用' : '已关闭'}）`,
    `一人一趟可挪走 ${kgPerHaulerTrip()} kg（背 ${config.carry.maxKg} + ${transportEnabled() ? '拖 ' + travoisKg() : '无拖架'}）`,
    `分割 butcher.secPerPortion = ${config.butcher.secPerPortion}s/份；冻结禁割 = ${config.butcher.frozenBlocks}（冻透宽限 ${config.butcher.freezeGraceMs / 3600000}h）`,
    `火塘 smoke.fireWarmRadiusPx = ${config.smoke.fireWarmRadiusPx}px（≈${config.smoke.fireWarmRadiusPx * 5}m）；1 根枯木 = ${config.smoke.fireSecPerWood / 3600}h 火（${smokeEnabled() ? '启用' : '已关闭'}）`,
    `熏沟 trench：容量 ${config.smoke.trenchCapacity} 份 / ${config.smoke.trenchPersonSecPerPortion} 人·秒·份 → 满批 ${(config.smoke.trenchCapacity * config.smoke.trenchPersonSecPerPortion / 3600).toFixed(1)} 人·小时`,
    `熏房 house：容量 ${config.smoke.houseCapacity} 份 / ${config.smoke.housePersonSecPerPortion} 人·秒·份 → 满批 ${(config.smoke.houseCapacity * config.smoke.housePersonSecPerPortion / 3600).toFixed(0)} 人·小时；最少在场 ${config.smoke.houseMinTenders} 人；满批耗柴 ${config.smoke.houseWoodPerBatch} 根`,
    `转化 smoke.conversion = 熏沟 ${config.smoke.conversion.trench.in}:${config.smoke.conversion.trench.out}（鲜肉→半干肉，只脱水不失热量）` 
      + `；熏房 ${config.smoke.conversion.house.in}:${config.smoke.conversion.house.out}（鲜肉/半干肉→肉干，损耗 ≈50%）`,
    `体温标定 body：${config.body.tempRefC}℃ → 体感 ${config.body.tempRefLife}（每 ℃ ${config.body.tempPerC} 点）；`
      + ` 中部严冬露天 ${tempCToLife(-16).toFixed(0)} / 北境严冬露天 ${tempCToLife(-24).toFixed(0)} / 南境严冬露天 ${tempCToLife(-10).toFixed(0)}`
      + `；洞内兜底 ${config.body.shelterFloorLife}，火塘 +${config.body.fireBonus}`,
    `籽与芽 seed：${config.seed.enabled ? '启用' : '已关闭'}（${config.seed.sproutDelayMinDays}-${config.seed.sproutDelayMaxDays} 天发芽 / 概率 ${config.seed.sproutChance} / ${config.seed.witherDays} 天枯死 / 上限 ${config.seed.maxSprouts} 株）`
      + ` —— 只做"世界里有芽"这个事实，**不做种植玩法**（L4 的事）`,
    `生态系统 ecosystem（2026-09-25）：季节窗 繁殖[${config.ecosystem.windows.breed.months}] / 育肥[${config.ecosystem.windows.fatten.months}] / 冬眠[${config.ecosystem.windows.hibernation.months}] / 迁徙[${config.ecosystem.windows.migration.months}]`
      + `；掠食者 predator.mode=${config.ecosystem.predator.mode}（灵敏度 ${config.ecosystem.predator.followSensitivity} / 驻留 ${config.ecosystem.predator.scavengerHangAround ? '开' : '关'} / 减群 ${config.ecosystem.predator.reducePopulation ? '开' : '关'}，默认关=服务玩家不真减种群）`
      + ` —— 生态进化是万年尺度，服务玩家为主；运营只调人数压力（civilization 阈值），不调其他`,
    `Lotka-Volterra 捕食项 lv：alpha=${config.extinction.lv.alpha} / 饱和 ${config.extinction.lv.saturation} / 半衰期 ${config.extinction.lv.halfLifeDays} 天`
      + `（用**衰减的** recentHuman，不是只增不减的 pressure.human）`,
    // 【v0.7.21 定案】死因管理**先不做、也不统计**（用户原话见 config.death 头注释）。
    //   关闭态下**不打印判据参数**——打印了反而像"这套东西在跑"。
    // ⛔ 这是全仓对玩家/运维暴露"死因管理开关"的唯一一处；别在别处再写一份。
    config.death.enforce
      ? `死因约束 death：**启用**（自然死冷却 ${(config.death.naturalCooldownMs / 3600000).toFixed(1)}h / 恶意死限制 ${(config.death.maliciousCooldownMs / 3600000).toFixed(1)}h）`
        + `；自绝判定 = 庇护区内守粮 ≥${config.death.neglectPortions} 份；惯犯判定 = ${config.death.repeatWindowMs / 3600000}h 内死 ${config.death.repeatDeathsInWindow} 次`
      : '死因约束 death：**已关闭**（enforce=false）—— 自然死 / 恶意死一律不受限、不统计；改由营运策略接管（原话见 config.death）',
    `学习与教学 learn：${config.learn.enabled ? '启用' : '已关闭'}（人数不设上限 / 同坐标 ${config.learn.sameSpotPx}px / 不做收益衰减）`
      + `；状态机 madeCount：0=未会 / 1=会了 / 2+=熟练（**只增不减、不遗忘**）；状态只能靠"亲手做成"累加`,
    `【资源约束】无主资源一律不设归属 / 配额 / 账目（设计如此，见 AGENTS.md 第 7 条）`
  ].join('\n');
}

/** 当前文明阶段（1=狩猎 / 2=前农耕萌芽 / 3=农耕）。一切"分时代"行为的门禁都读它。
 *  运行时真值在 server/civilization.js 的持久化状态里；它由 setStageProvider 注入进来。
 *  没注入时（如 _verify 直连 config）退回 config.civilization.stage。 */
function civilizationStage() { return _stageProvider ? _stageProvider() : (config.civilization.stage || 1); }

/** 由 civilization.js 在 load() 后调用，把持久化状态接成"阶段真值"。
 *  （config 不反向 require civilization，避免循环依赖） */
function setStageProvider(fn) { _stageProvider = typeof fn === 'function' ? fn : null; }
let _stageProvider = null;

/**
 * 某个念头/行为在当前文明阶段**是否已经存在于这个世界**。
 * 【判据】不是"技术上能不能做"，而是"**这个时代的人会想到去做吗**"——
 *   想到 → true；想不到 → false（接口留着，门禁关着）。
 * @param {number} eraGate 该念头所需的文明阶段
 */
function eraUnlocked(eraGate) { return civilizationStage() >= (eraGate || 1); }

/**
 * 某个念头/行为在**指定文明单元**是否已存在（B1 · eraGate 降级到单元级）。
 * 同服内旧石器部落与新石器城邦可以并存：同一念头对前者 dormant、对后者激活。
 * 单元级 provider 由 civilization.js 注入；没注入时（裸 config / 老验证器）退回全局默认阶段。
 * @param {string|number} unitId 文明单元 id（空 = 默认单元）
 * @param {number} eraGate 该念头所需的文明阶段
 */
function eraUnlockedIn(unitId, eraGate) {
  if (_unitEraProvider) return !!_unitEraProvider(unitId, eraGate);
  return civilizationStage() >= (eraGate || 1);
}

/** 由 civilization.js 在 load() 后注入"单元级门禁"函数 (unitId, eraGate)=>boolean。 */
function setUnitEraProvider(fn) { _unitEraProvider = typeof fn === 'function' ? fn : null; }
let _unitEraProvider = null;

// ============ 新手诞生区半径：步速 × 总时长，自动推导并固化 ============
// 改了 newbie.walkPacePxPerSec 或 outsideStepMinutes，这里会重算 spawnRadiusPx，
// 保证"以该步速从诞生圈边缘走回家"的时间 ≡ 学完外面指令的总时长（到家正好学完）。
(function recomputeNewbieSpawnRadius() {
  const nb = config.newbie;
  const totalMin = Object.values(nb.outsideStepMinutes).reduce((a, b) => a + Number(b || 0), 0);
  nb.spawnRadiusPx = Math.max(60, Math.round(nb.walkPacePxPerSec * totalMin * 60));
})();

module.exports = {
  config,
  KG_PER_PORTION,
  civilizationStage,
  setStageProvider,
  eraUnlocked,
  eraUnlockedIn,
  setUnitEraProvider,
  partyFactor,
  partyEnough,
  bullPartyFactor,
  carryPortions,
  transportEnabled,
  travoisKg,
  travoisPortions,
  kgPerHaulerTrip,
  haulSpeedMul,
  carveBudget,
  smokeEnabled,
  smokeYield,
  smokeLaborSec,
  smokeWoodNeeded,
  tempCToLife,
  rebirthCooldownMs,
  describe
};
