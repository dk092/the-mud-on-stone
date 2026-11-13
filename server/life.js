// life.js - 玩家角色真实生存状态托管模块（v2 · 24 小时仿真生命体系）
//
// 设计原则（与《玩家角色真实生命周期·1:1 真实时间生存系统》对齐）：
//   - 1:1 真实时间流逝（服务器托管，玩家不操作也持续消耗）
//   - 状态不显示数值，只给分段描述文案（像带婴儿，让玩家自己判断）
//   - 状态产生 debuff，极端情形会致死 —— 但"保命托管"（hosted）兜底，正常不死
//
// 生命字段（0-100，除 age/stage 外）：
//   hunger    饱腹度（越高越饱），随时间下降，狩猎成功/采集浆果补充
//   thirst    润泽度（越高越不渴），随时间下降，靠近泉水交互补充
//   fatigue   疲劳度（越高越累），移动/惊扰累积，随时间缓慢恢复
//   temperature 体温感受（0-100，基于区域 y 坐标），影响疲劳累积速度
//   sleep     睡眠满足度（越高越精神），清醒缓降、洞内/火塘旁快速恢复
//   health    健康（0-100，归零=死亡），饥渴/失温/透支/病痛/高龄拖累，条件良好恢复
//   ageMs     真实存活毫秒数（1:1），映射寿命阶段与寿终
//   stage     生命阶段 infant/youth/adult/elder/dead（不生小孩→新角色由 world 指定起始年龄）
//   illness   是否染病（露天受冻小概率发作，洞内可康复）
//   dead      是否已死亡（终态，冻结一切推进）
//   deathCause 死因（用于遗骸/简报文案）
//
// v2：新增"24 小时仿真"——独立年龄/睡眠/生老病死，洞穴即生命锚点（inShelter 触发睡眠/健康规则）。

const CFG = require('./config');   // 运营调控：体温标定（config.body）唯一入口

// ============ 常量 ============
// 每分钟流逝量（1:1 真实时间）
const HUNGER_PER_MIN = 0.5;    // 约 200 分钟（3.3 小时）从饱腹到饥饿难忍
const THIRST_PER_MIN = 0.8;    // 约 125 分钟（2 小时）从润泽到渴不可耐
const FATIGUE_RECOVER_PER_MIN = 0.4;  // 休息时每分钟恢复疲劳
const FATIGUE_MOVE_COST = 0.3;        // 每次移动累积疲劳
const FATIGUE_STARTLE_COST = 2.0;     // 每次惊扰累积疲劳
const FATIGUE_INTERACT_COST = 0.2;    // 每次交互累积疲劳

// ============ H6 · 季节化代谢（待用户拍板确认，可调整）============
// 【docs/03 §五 P2】冬天更冷、更耗——体温维持要烧更多热量，于是饿得快；夏天反之。
//   这与"肉耐放（H3 已接季节低温防腐）"一进一出，形成"过冬必须储备"的因果闭环。
// 【口径】以春/秋为基线 1.0：
//   冬 ×1.3（呵气成霜、身子蜷缩，热量从胸口往外漏）；夏 ×0.9（天暖，消耗略小）。
//   口渴：冬天不出汗、不渴 → ×0.8；夏春秋照常用 shelterMul。
//   洞内 shelterMul=0.5 与本倍率**相乘**（回洞/拢火 = 既挡风又省柴火）。
//   体温的季节冷感早已由 ambientTempC + 牛顿冷却承担（config.body），这里只补"饿/渴节奏"。
const SEASONAL_HUNGER_MUL = { spring: 1.0, summer: 0.9, autumn: 1.0, winter: 1.3 };
const SEASONAL_THIRST_MUL = { spring: 1.0, summer: 1.0, autumn: 1.0, winter: 0.8 };

// 睡眠（0-100，100=精神饱满）
const SLEEP_DECAY_AWAKE = 0.08;       // 白天清醒每分钟消耗（约 16 小时清醒掉 ~77 点，夜间补回）
const SLEEP_RECOVER_SHELTER = 0.15;   // 洞内（有火塘）每分钟恢复（约 8 小时回满）
const SLEEP_RECOVER_ROUGH = 0.06;     // 洞外露宿（夜间）每分钟勉强恢复

// 健康（0-100，0=死亡）
const HEALTH_DRAIN_STARVE = 0.05;     // 饥饿<10 每分钟拖累
const HEALTH_DRAIN_DEHYDRATE = 0.08;  // 口渴<10
const HEALTH_DRAIN_EXPOSURE = 0.05;   // 失温（温度<=30 且露天）
const HEALTH_DRAIN_EXHAUST = 0.03;    // 睡眠<10
const HEALTH_DRAIN_ELDER = 0.005;     // 老年衰弱（缓慢）
const HEALTH_DRAIN_ILLNESS = 0.04;    // 染病
const HEALTH_RECOVER = 0.1;           // 各项良好时每分钟恢复
const ILLNESS_CHANCE_PER_MIN = 0.0005; // 露天受冻时每分钟染病概率

// ============ 非即时死亡：濒死（wounded）窗口 ============
// health 见底不立即死，而是进入"濒死"态：一段真实时间内按伤口恶化，
// 期间回洞烤火+进食饮水+歇息可被救回；窗口耗尽才真死。
// woundProgress ∈ [0,1]：0=刚倒下还能救，1=撒手人寰。
const WOUND_WORSEN_PER_MIN = 1 / 180;   // 无人照看时每分钟恶化（约 3 小时拖到断气）
const WOUND_HEAL_PER_MIN = 1 / 40;      // 妥善照看（洞内+饱+润+眠）每分钟好转
const WOUND_GRAVE_MUL = 2.5;            // 重伤（被人所伤）恶化得更快
const WOUND_EXPOSURE_MUL = 1.5;         // 露天受冻再加快恶化
const WOUND_RECOVER_HEALTH = 20;        // 救回后把健康抬到至少这么多
// 各入口初始 woundProgress：自然衰竭偏轻（0.25，约 2.25h 无人理才死），重伤偏重（0.55）
const WOUND_START_NATURAL = 0.25;
const WOUND_START_GRAVE = 0.55;

// 医疗外敷效果：不治愈伤口，只降低恶化速度 + 降低感染概率
const WOUND_HEAL_BUFF = {
  bandage:   { slowMul: 0.4, infectionMul: 0.3, label: '树皮纤维包扎' },
  fat:       { slowMul: 0.7, infectionMul: 0.5, label: '兽脂涂抹' },
  yarrow:    { slowMul: 0.5, infectionMul: 0.35, label: '蓍草外敷' },
  ochre:     { slowMul: 0.8, infectionMul: 0.4, label: '赭石粉外敷' },
  birchTar:  { slowMul: 0.3, infectionMul: 0.15, label: '桦树焦油' },
};

// 感染机制：露天 + 非包扎 每分钟有极低概率触发；已包扎但效果过期也会触发
const INFECTION_BASE_PER_MIN = 1 / 600;    // 每分钟 1/600 ≈ 10 小时 1% 概率（基准）
const INFECTION_EXPOSURE_MUL = 3;          // 露天受冻时感染概率 ×3
const INFECTION_WORSEN_PER_MIN = 0.003;    // 已感染后 woundProgress 额外加速（每分钟 +0.003）

// ============ 败血症终态（AGENTS.md 铁律 8.1：真实但不被认知）============
// 后端照实算（感染 → 败血症 → 死亡），玩家侧**只看见身体在发生什么**：
// 发烫、渗浑水、人渐渐凉下去——绝不出现"感染 / 细菌 / 败血症"这些现代词，
// 也**不主动推送告警**（怕分散玩家精力）。平衡参数一律读 config.sepsis。
function sepsisCfg() {
  return (CFG.config && CFG.config.sepsis) || { enabled: false };
}

// 年龄 / 生命周期（纯 1:1 真实时间；不生小孩→无 infant 出生，仅供调试）
const YEAR_MS = 365 * 24 * 3600 * 1000;
const AGE_YOUTH = 12 * YEAR_MS;
const AGE_ADULT = 18 * YEAR_MS;
const AGE_ELDER = 50 * YEAR_MS;
const MAX_LIFE_MS = 80 * YEAR_MS;     // 寿终：自然死亡上限

// 狩猎成功补充量（旧的直接数值接口，保留兼容；新逻辑走 FOODS 表）
const FEED_ON_HUNT_SUCCESS = 40;      // 成功狩猎大幅补充饱腹
const FEED_ON_BERRY = 15;             // 采集浆果小幅补充
const DRINK_ON_SPRING = 50;           // 泉水交互补充润泽

// ============ 时间循环规则（原始人无有效计时设备 → 粗粒度周期） ============
// 生存状态默认「每 1 小时刷新一次」——以 1 小时为离散周期推进（1:1 真实时间，不加速）。
// 玩家一旦产生"相关操作"（进食/饮水/移动/交互…），服务端立即追加一次即时刷新，
// 把生命状态瞬间对齐到"现在"。即：无操作 = 慢周期；有操作 = 立即刷新一次。
// 之所以这样，是因为原始人没有钟表，"生命状态多久变一次"本就该由"做事"来驱动，而非秒表。
const LIFE_CYCLE_MS = 3600 * 1000;    // 默认周期 = 1 小时

// ============ 饱腹惯性（satiety） ============
// 进食后食物特性带来的"抗饿"倍率：>1 表示饥饿衰减更慢（更耐饿），随后随时间缓慢回落到 1.0。
// 依据现代营养常识：蛋白质 / 肉类 / 膳食纤维 → 高饱腹、消化慢；多汁浆果 → 低饱腹、饿得快。
const SATIETY_MIN = 1.0;
const SATIETY_MAX = 3.0;
const SATIETY_DECAY_PER_MIN = 0.01;   // 每分钟向 1.0 回落（约 100 分钟回落 1 点）

// ============ 食物规则表（服务端规则数据；地图只标"这里有什么食物"，不写生命逻辑） ============
// 每种食物声明：edible 可食 / poisonous 有毒 / hunger 补饱腹 / thirst 补水 /
//               satiety 饱腹惯性倍率 / illness 是否致病 / health（毒物扣血值）
// 「刷新规律」由属性直接决定：
//   · 解渴的果子 → 同补 hunger 与 thirst；satiety 高 → 下次"饿"来得更晚（刷新间隔被拉长）。
//   · 有毒的果子 → 不补饱腹，扣健康并致病（健康漂移被激活，后续刷新更敏感、有致死风险）。
//   · 鸟蛋（蛋白质）→ 高 hunger + 高 satiety(2.4)：即"耐饿"，与瘦肉/膳食纤维同理。
const FOODS = {
  berry:        { label: '野果', edible: true,  poisonous: false, hunger: 18, thirst: 4,  satiety: 1.0 },
  berry_juicy:  { label: '浆果', edible: true,  poisonous: false, hunger: 14, thirst: 12, satiety: 1.1 },
  berry_poison: { label: '毒果', edible: false, poisonous: true,  hunger: 0,  thirst: 0,  satiety: 1.0, illness: true, health: -22 },
  egg:          { label: '鸟蛋', edible: true,  poisonous: false, hunger: 38, thirst: 2,  satiety: 2.4 },
  fish:         { label: '鱼',   edible: true,  poisonous: false, hunger: 34, thirst: 3,  satiety: 1.7 },
  meat:         { label: '兽肉', edible: true,  poisonous: false, hunger: 45, thirst: 0,  satiety: 2.2 },
  rabbit:       { label: '雪兔', edible: true,  poisonous: false, hunger: 30, thirst: 0,  satiety: 2.0 },
  badger:       { label: '肥獾', edible: true,  poisonous: false, hunger: 42, thirst: 0,  satiety: 2.3 },
  // 肉干（熏制/风干所得）：脱水浓缩，同样体积顶饿得多，且极耐放——冬储与远行的主粮
  dried_meat:   { label: '肉干', edible: true,  poisonous: false, hunger: 68, thirst: -4, satiety: 3.0 },
  // 半干肉（坑边熏沟粗制所得）：**中间产物**，不是终品。它买的是"时间"与"重量"——
  // 比鲜肉耐放（5 天 vs 24 小时）、比鲜肉轻（0.64×），且**运回营地后可续熏成肉干**。
  // 关键：**饱腹与鲜肉相同（45）**——粗制只脱表层水，不掉热量。若给更高饱腹，
  // "把肉放进沟里过一遍"就成了凭空增产，那是经济漏洞而不是玩法。
  // 于是它与鲜肉**同份同热量**，可在熏房里并进同一条 6:2 曲线：
  // "先沟后房"与"直接进房"总产出完全一致（见 config.smokeYield）。
  half_dried:   { label: '半干肉', edible: true, poisonous: false, hunger: 45, thirst: -2, satiety: 2.6 },
  spring:       { label: '泉水', edible: true,  poisonous: false, hunger: 0,  thirst: 50, satiety: 1.0 }
};
// 当前版本：地图浆果默认可食；每丛浆果偶发有毒（未来可把 poisonous 挂到地图资源上）
const BERRY_POISON_CHANCE = 0.12;

// ============ 食物腐坏（原始人无计时设备 → 靠"放多久发馊"的自然腐坏叙事） ============
// 背包食物 item 带 storedAt（收储时刻）；腐坏只按"类别 + 收储时长"判定（不建模逐件温度/位置）。
// 设计：野果易烂、鱼最易腐（即便烤过）、兽肉/小兽耐放。到期即"发馊"，进食会致病。
// 时长取真实 1:1（与 LIFE_CYCLE_MS 同一世界观：原始人靠"东西坏没坏"而非钟表判断）。
const FOOD_SPOIL_MS = {
  berry:  10 * 3600 * 1000,   // 野果：易烂，约 10 个真实小时
  fish:    6 * 3600 * 1000,   // 烤鱼：仍最易腐，约 6 小时（腥气先上来）
  meat:   24 * 3600 * 1000,   // 兽肉（烤）：耐放，约 24 小时
  rabbit: 24 * 3600 * 1000,   // 烤兔肉
  badger: 24 * 3600 * 1000,   // 烤獾肉
  // 肉干：脱水熏制，基准气温下可放一两个月——这正是"秋季猎获吃到开春"的抓手
  dried_meat: 60 * 24 * 3600 * 1000,
  // 半干肉：只脱了表层水，是"把 5 天缓冲买回来"的过渡品（基准 10℃ 下 5 天）
  half_dried: 5 * 24 * 3600 * 1000
};

// ============ 季节与气温（现代人懂"低温抑菌" → 冬季天然冷冻） ============
// 现实基线并入：10 万年前坝上—松辽，冬可至 −25℃、夏约 +15℃；南境河谷偏暖。
// 玩家永不看到温度数字，只有叙事（"哈气成霜""肉冻得梆硬"）。
// 季节口径与 fauna.seasonOf 一致：春 3–5 / 夏 6–8 / 秋 9–10 / 冬 11–2。
const SEASON_TEMP_C = { spring: 5, summer: 14, autumn: 2, winter: -16 };   // 中部基准
// 大陆性气候：越往北**冬天越酷寒**，而夏天南北差别不大 → 地理偏移按季节加权（冬季权重最大）。
// 有了这个权重，北境春天才会真正回到零上（"开春解冻"），冻窖才会失效——否则北境终年冰封。
const SEASON_GEO_WEIGHT = { winter: 1.0, spring: 0.5, autumn: 0.5, summer: 0.25 };
function seasonOf(date) {
  const m = new Date(typeof date === 'number' ? date : Date.now()).getMonth() + 1;
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 10) return 'autumn';
  return 'winter';
}
/** 南北地理偏移（℃）：北境(y<165) 更冷、南境河谷(y>330) 更暖，中部为 0 */
function geoOffsetC(y) {
  if (typeof y !== 'number') return 0;
  if (y < 165) return -8;
  if (y > 330) return 6;
  return 0;
}
/**
 * 环境气温（摄氏）：季节基准 + 按季节加权的地理偏移。
 * 标定结果（北境 y<165）：冬 ≈ −24℃（可至 −25℃）、春 ≈ +1℃（解冻）、夏 ≈ +12℃、秋 ≈ −2℃（入夜结冰）。
 * 不面向玩家出数字——玩家只从叙事"哈气成霜 / 肉冻得梆硬 / 开春化了"感知。
 */
function ambientTempC(date, y) {
  const season = seasonOf(date);
  const base = SEASON_TEMP_C[season] != null ? SEASON_TEMP_C[season] : 8;
  const w = SEASON_GEO_WEIGHT[season] != null ? SEASON_GEO_WEIGHT[season] : 0.5;
  return Math.round((base + geoOffsetC(y) * w) * 10) / 10;
}
/**
 * 洞内气温（摄氏）：真实洞穴恒温 ≈ 当地**年均温**（四季平均），与季节无关。
 * 这是"庇护所"的物理根据——北境严冬洞里也冷，但绝不至于冻死（危险线 30 之上留余量）。
 * @param {number} y 地图 y 坐标
 */
function caveTempC(y) {
  let sum = 0;
  for (const s of ['spring', 'summer', 'autumn', 'winter']) {
    sum += (SEASON_TEMP_C[s] != null ? SEASON_TEMP_C[s] : 8)
         + geoOffsetC(y) * (SEASON_GEO_WEIGHT[s] != null ? SEASON_GEO_WEIGHT[s] : 0.5);
  }
  return sum / 4;
}

/**
 * 摄氏 → 体温体感尺度。走 config.body 的标定锚点（不在此处二次映射）。
 * @param {number} tempC
 */
function tempCToLife(tempC) { return CFG.tempCToLife(tempC); }

// 腐坏基准时长按"基准气温"标定（旧数值原样保留，向后兼容）
const SPOIL_REF_TEMP_C = 10;
// 零下 = 天然冷冻（微生物活动几乎停止）——真实世界里这就是"冻窖能存一冬"的物理开关。
const FROZEN_FACTOR = 60;
// 保鲜上限：即便冻着，也不让它变成"永久保存"（≈8 个月，够过一冬，但不是许愿池）
const MAX_SPOIL_MS = 240 * 24 * 3600 * 1000;
/** 由气温求"腐坏时长倍率"：零下走天然冷冻；零上按 Q10≈4（每降 10℃ 腐坏速率约降到 1/4）。 */
function spoilFactorByTemp(tempC) {
  if (tempC <= 0) return FROZEN_FACTOR;
  return Math.pow(4, (SPOIL_REF_TEMP_C - tempC) / 10);
}
/** 某类食物在给定气温下的实际腐坏时长（毫秒）。tempC 缺省按基准气温。 */
function spoilDurationMs(kind, tempC) {
  const base = FOOD_SPOIL_MS[kind];
  if (!base) return Infinity;
  const t = typeof tempC === 'number' ? tempC : SPOIL_REF_TEMP_C;
  return Math.min(base * spoilFactorByTemp(t), MAX_SPOIL_MS);
}

/**
 * 判定一份背包食物是否已腐坏（发馊）。
 * @param {string} kind    食物类别（对应 FOOD_SPOIL_MS / FOODS 的键）
 * @param {number} storedAt 收储时刻（Date.now() 戳）
 * @param {number} [now]   当前时刻（不传用 Date.now()，便于测试注入假时钟）
 * @param {object} [opts]  { tempC?:number } 给定气温时按气温缩放腐坏时长；不给走基准（向后兼容）
 * @returns {boolean} true=已发馊
 */
function isFoodSpoiled(kind, storedAt, now, opts) {
  if (!FOOD_SPOIL_MS[kind] || typeof storedAt !== 'number') return false;
  const t = typeof now === 'number' ? now : Date.now();
  const ms = (opts && typeof opts.tempC === 'number') ? spoilDurationMs(kind, opts.tempC) : FOOD_SPOIL_MS[kind];
  return (t - storedAt) > ms;
}

// 区域温度（基于 y 坐标：北境 y<160 冷，中部 160-320 凉，南境 y>320 暖）
function temperatureByY(y) {
  if (y < 160) return 25;   // 北境：寒风刺骨
  if (y > 320) return 80;   // 南境：温暖
  return 55;                // 中部：凉爽
}

// ============ 年龄 / 阶段 / 死亡文案 ============
function stageFromAge(ageMs) {
  if (ageMs >= MAX_LIFE_MS) return 'dead';
  if (ageMs >= AGE_ELDER) return 'elder';
  if (ageMs >= AGE_ADULT) return 'adult';
  if (ageMs >= AGE_YOUTH) return 'youth';
  return 'infant';
}

/**
 * 死亡叙事。
 * 【认知边界】败血症是真实死因，但**不点破病名**——原始人只会看见"烫退了、人凉了"。
 * ⚠️ **本函数已不再面向玩家**（死了白死 · 报告 §11.2）：玩家侧的死亡告知一律走
 *    `deathSightText`（现场观测，不含结论）。本函数保留 **`deathCause` → 中文** 的内部映射，
 *    供后台 / 运维 / 遗骸等**非玩家**通道使用 —— 改本函数**不会**改变玩家看到的东西。
 *    ⛔ 不要"顺手"把它接回任何面向前端的通道（防线见 `_verify_death_sight.js`）。
 * @param {string} cause
 * @param {object} [opts] { septic } 败血而亡（死因已落定为 illness，这里只换措辞）
 */
function deathText(cause, opts) {
  if (opts && opts.septic) return '族人身上那阵烫退了下去，人却跟着一起凉了，再没暖回来。';
  return {
    starvation: '族人久久未能进食，力竭倒在了荒原上。',
    dehydration: '族人缺水太久，干渴地闭上了眼睛。',
    exposure: '族人冻僵在寒风里，再没能暖回来。',
    exhaustion: '族人累垮了身子，再没醒来。',
    illness: '族人的风寒转为沉疴，撒手去了。',
    old_age: '族人走完了漫长的一生，安眠在荒原。',
    wound: '族人被人放倒在血泊里，再没能站起来。'
  }[cause] || '族人长眠于荒原。';
}

/**
 * 死亡时的**现场观测句** —— 玩家侧唯一允许的死亡告知。
 * ---------------------------------------------------------------------------
 * 【死了白死 · 报告 §11.2 通道 2/3 + §11.3】
 *   死因**留在 `life.deathCause` 里给后台**（`finalizeDeath` 照旧判定、照旧落档），
 *   但**不告诉玩家**。他不知道自己是被猛虎在梦里放倒的、还是被一场暴雪收走的——
 *   这正是原始人的真实处境（用户定案）。
 *   玩家想弄清，只能**走到现场去认**：尸身、伤口、周围的兽迹与塌土
 *   （§11.3 的 L2，用现成的 `观察` / `踏勘` / `观察兽迹`）。
 * ⛔ 本函数**刻意不接收 cause** —— 从签名上就堵死"给它一个结论"的可能。
 * @param {object} [opts] { inShelter?:boolean, self?:boolean, name?:string }
 *   - inShelter 死时是否在洞里（只改**场景**，不改结论）
 *   - self      true = 第二人称（发给本人的 `life:death`）；缺省第三人称
 *   - name      指定第三人称的主语（简报里点名："阿石没能再睁开眼睛……"）；缺省"他"
 * @returns {string}
 */
function deathSightText(opts = {}) {
  const scene = opts.inShelter
    ? '火塘里的火还在烧'
    : '风从草叶上刮过去，日头的光还亮着';
  // ⚠️ "身子一点点凉下去"是**感官观测**，不是结论 —— 原始人看见的就是这个。
  //    它同时是 `_verify_cognitive_boundary.js` 钉住的那条判据（死亡叙事须落在体感上，
  //    而不是落在"死于何因"上）：改措辞时别把这层体感一起删掉。
  const who = opts.self ? '你' : (opts.name ? String(opts.name) : '他');
  return scene + '。' + who + '没能再睁开眼睛——身子正一点点凉下去。';
}

// ============ 状态初始化 ============
function createLifeState(opts = {}) {
  // 默认 30 岁壮年（不生小孩 → 任何角色都该是成年探索者，避免误生成婴儿）
  const startAgeMs = (opts && opts.startAgeMs != null) ? opts.startAgeMs : 30 * YEAR_MS;
  const now = Date.now();
  return {
    hunger: 100,
    thirst: 100,
    fatigue: 0,
    temperature: 55,
    lastTick: now,
    inShelter: false,  // 是否在岩洞庇护区内（洞内：疲劳恢复 x3、体温恒定、睡眠/健康规则触发）
    // —— 24 小时仿真生命体系（v2）——
    ageMs: startAgeMs,            // 真实存活时长（1:1）
    bornAt: now - startAgeMs,     // 出生时间戳（用于"约 N 岁"推算）
    stage: stageFromAge(startAgeMs),
    sleep: 100,                   // 睡眠满足度（0-100）
    satiety: 1.0,                 // 饱腹惯性倍率（1.0=正常；>1=更耐饿，进食后随时间回落）
    health: 100,                  // 健康（0-100，归零=死亡）
    illness: false,               // 是否染病
    dead: false,                  // 是否已死亡（终态）
    deathCause: null,             // 'starvation'|'dehydration'|'exposure'|'exhaustion'|'illness'|'old_age'|'wound'
    // —— 非即时死亡：濒死（wounded）态 ——
    wounded: false,               // 是否正处于濒死窗口（health 见底但未咽气）
    woundSince: null,            // 倒下时刻（Date.now()）
    woundCause: null,             // 濒死起因（与 deathCause 同表；无人救治时落定成死因）
    woundSeverity: null,          // 'natural' | 'light' | 'grave'
    woundSource: null,            // 被谁所伤（sourceName；自然衰竭为 null）
    // 【死了白死】受伤那一刻**他到底看清了对方没有**（见 death.js inflictWound 的 sourceSeen）。
    //   只记"看清与否"这个事实，**不**据此给玩家任何额外提示：
    //   看清了 ⇒ 濒死预兆里能说出是谁；没看清（夜色/背后/远程）⇒ 只有伤口，没有人。
    //   缺省 false（老存档 / 自然衰竭一律"没看清"，最保守的那一档）。
    woundSourceSeen: false,
    woundProgress: 0,             // 0~1，1 即死
    // —— 感染（医疗系统）——
    woundDressings: [],           // [{type, appliedAt}]：包扎/敷药记录（最多 3 条，新的顶旧的）
    infected: false,              // 是否已感染
    infectedSince: null,          // 感染时刻
    infectionCleansed: false,     // 感染后是否被治疗过（true 后恶化速度减半）
    // —— 败血症终态（真实但不被认知：后端算，玩家只看"人渐渐凉下去"）——
    septic: false,                // 是否已转入败血（终态：几乎拖不过去）
    septicSince: null,
    // 育婴式生存日志：记录进食/饮水/疲劳/告警等事件（上限滚动）
    // v1 由规则模板写入；v2 可由真实 AI 托管写入
    lifeLog: []
  };
}

// lifeLog 上限
const LIFE_LOG_CAP = 50;

/**
 * 记录一条生存事件到 lifeLog（育婴日志）
 * @param {object} life
 * @param {string} type  feed/drink/rest/warning/event
 * @param {string} desc  人类可读描述
 */
function recordLifeEvent(life, type, desc) {
  if (!life) return;
  if (!Array.isArray(life.lifeLog)) life.lifeLog = [];
  life.lifeLog.push({ ts: Date.now(), type, desc });
  if (life.lifeLog.length > LIFE_LOG_CAP) life.lifeLog.shift();
}

/**
 * 让一个活人跌进濒死窗口（health 见底的自然衰竭 / 被人所伤，都走这里）。
 * @param {object} life
 * @param {string} cause 与 deathCause 同表
 * @param {object} [opts] { severity, sourceName, sourceSeen }
 *   - sourceSeen  受伤那一刻**是否看清了对方**（死了白死；缺省 false = 没看清）
 */
function enterWounded(life, cause, opts = {}) {
  if (!life || life.dead || life.wounded) return false;
  const severity = opts.severity || 'natural';
  life.wounded = true;
  life.woundSince = Date.now();
  life.woundCause = cause;
  life.woundSeverity = severity;
  life.woundSource = opts.sourceName || null;
  life.woundSourceSeen = !!opts.sourceSeen;
  life.woundProgress = severity === 'grave' ? WOUND_START_GRAVE : WOUND_START_NATURAL;
  // 新伤 = 干净的伤口：感染 / 败血 / 外敷记录全部清零（不存在"新伤自带败血"）
  life.infected = false; life.infectedSince = null; life.infectionCleansed = false;
  life.septic = false; life.septicSince = null;
  life.woundDressings = [];
  recordLifeEvent(life, 'warning',
    opts.sourceName
      ? `族人被${opts.sourceName}伤了，倒在地上，血流不止。`
      : '族人撑不住了，倒在地上，气息渐渐弱下去。');
  return true;
}

/**
 * 濒死预兆双档文案：member 直白警告；scout 给原始伤口观测（不暴露数值）。
 *
 * 【死了白死 · 报告 §11.2 通道 1 / §11.3】这里**不再无条件点名伤者**。
 *   限定词是"在没有侦测到敌人**前**"——所以判据是 `life.woundSourceSeen`：
 *     · 看清了（白天、近身、当面）⇒ 可以说出是谁下的手；
 *     · 没看清（夜色、背后、远程投掷）⇒ **只有伤口，没有人**，玩家得自己走到现场去认。
 *   两档（member / scout）都遵守这一条：scout 给的是**观测**，不是"凶手名单"。
 * @param {object} life
 * @param {boolean} isScout
 */
function woundPremonition(life, isScout) {
  if (!life || !life.wounded) return null;
  if (isScout) {
    // 追踪者的原始观测：伤在哪、怎么个渗法
    if (life.woundCause === 'wound') {
      const who = (life.woundSourceSeen && life.woundSource) ? life.woundSource : null;
      return who
        ? `伤在肋侧，血浸透了皮甲，${who}那一击又沉又准——再走下去就要脱力，得有人把你拖回火堆。`
        : `伤在肋侧，血浸透了皮甲，那一击又沉又准——可你始终没看清对面是谁。再走下去就要脱力，得有人把你拖回火堆。`;
    }
    return `气息浮在胸口，脉象虚得像风里的火星。身子不进洞、口腹不添东西，这口气撑不到天亮。`;
  }
  return '你眼前阵阵发黑，伤口还在冒热乎气，得找地方躺下——回洞烤火、吃口东西，兴许还能缓过来。';
}

/**
 * 外敷治疗：不直接治愈伤口，只降低恶化速度 + 降低感染概率。
 * @param {object} life
 * @param {'bandage'|'fat'|'yarrow'|'ochre'|'birchTar'} dressingType
 * @returns {{ok:boolean, text:string, label:string}}
 */
function healWound(life, dressingType) {
  if (!life || !life.wounded || life.dead) {
    return { ok: false, text: '现在没伤口要处理。' };
  }
  const buff = WOUND_HEAL_BUFF[dressingType];
  if (!buff) return { ok: false, text: `没有这种外敷材料（${dressingType}）。` };

  // 记录包扎/敷药（最多 3 条，新的顶旧的）
  life.woundDressings = life.woundDressings || [];
  life.woundDressings.push({ type: dressingType, appliedAt: Date.now() });
  if (life.woundDressings.length > 3) life.woundDressings.shift();

  // 已感染的话，外敷降低恶化速度但不能逆转（措辞只讲身体感受，不点病名）
  const lines = [
    `你把${buff.label}敷在伤口上——`,
    life.septic
      ? '那股烫已经走到全身，敷上只是压一压，看着是拖不过去了。'
      : life.infected
        ? '伤口这股烫在往里走，敷上能慢一点，不能指望全好。'
        : '创面被盖住，血渗得慢了些，也少了脏土落进去的可能。'
  ];
  // 立即效果：小幅降低 woundProgress（让伤口往"还能撑"的方向挪）
  const before = life.woundProgress;
  life.woundProgress = Math.max(0, life.woundProgress - 0.03); // 敷一次 -3%（温和，不治愈）
  const msg = lines.join('');
  return { ok: true, text: msg, label: buff.label, reducedBy: (before - life.woundProgress).toFixed(2) };
}

/**
 * 生成伤口检视报告（member 简洁；scout 详细）。
 */
function describeWound(life, isScout) {
  if (!life || !life.wounded) return '没伤口。';
  const sev = life.woundSeverity;
  const prog = life.woundProgress;
  const pct = Math.round(prog * 100);
  const dressingType = life.woundDressings && life.woundDressings.length
    ? life.woundDressings[life.woundDressings.length - 1].type : null;
  const dressingLabel = dressingType ? WOUND_HEAL_BUFF[dressingType].label : null;

  let base;
  if (isScout) {
    if (prog < 0.2) base = '伤得不深，血流已经缓了，歇一歇能撑住。';
    else if (prog < 0.45) base = '伤口在渗血，还没到要命的地步，但不能再动了。';
    else if (prog < 0.7) base = '血一直渗，撑不了太久——得拖回火堆。';
    else base = '气息奄奄，血渗得止不住，再不拖回火堆就要没了。';
  } else {
    base = `伤口状态：${sev === 'grave' ? '重伤' : sev === 'light' ? '轻伤' : '伤'}，危急度 ${pct}%。`;
  }
  const parts = [base];
  // 【认知边界】只描述**身体在发生什么**，不出现"感染/细菌"这类现代范畴，也不用 Markdown 粗体
  if (life.septic) parts.push('那股烫已经从伤口走到全身，人一阵阵发昏。');
  else if (life.infected) parts.push('伤口摸上去烫手，边上渗着浑水。');
  else if (!dressingLabel) parts.push('伤口还没处理，露天晾着。');
  else parts.push(`已经敷了${dressingLabel}。`);
  return parts.join(' ');
}

/**
 * 保存当前状态快照（用于对比离线前后变化，生成简报）
 */
function snapshot(life) {
  if (!life) return null;
  return {
    hunger: life.hunger,
    thirst: life.thirst,
    fatigue: life.fatigue,
    temperature: life.temperature,
    ageMs: life.ageMs,
    stage: life.stage,
    sleep: life.sleep,
    health: life.health,
    illness: life.illness,
    dead: life.dead
  };
}

// ============ 时间流逝 tick ============
/**
 * 按真实时间流逝更新生存状态（含 24h 仿真生命体系）
 * @param {object} life 生存状态对象
 * @param {number} [deltaMs] 距上次 tick 的毫秒数；不传则用 life.lastTick 计算
 * @param {object} [opts] { night?:boolean, inShelter?:boolean, hosted?:boolean, policy?:string }
 *   - night: 是否夜间（影响露宿恢复）
 *   - hosted: 离线托管中
 *   - policy: 托管策略（决定 hosted 的含义）
 *       'protect'（缺省，向后兼容）：离线=免疫——不致死、维持有吃有喝有眠（测试服 / 新手期）
 *       'sustain'：离线=照常消耗（进食由 world 侧就近取用公共粮仓代劳）→ 粮尽则真会饿死
 *       'harsh'  ：离线与在线完全同权
 * @returns {{hungerDropped:boolean, thirstDropped:boolean, fatigueRecovered:boolean, died:boolean}}
 */
function tickLife(life, deltaMs, opts = {}) {
  if (!life) return {};
  if (life.dead) return { died: false };
  const now = Date.now();
  // 缺省 'protect' 是**刻意的向后兼容**：既有调用/测试不传 policy 时，行为与改造前完全一致。
  const policy = opts.policy || 'protect';
  const immune = !!opts.hosted && policy === 'protect';   // 只有 protect 才"离线免疫"
  // 托管中处于濒死：仅 protect 冻结伤口（保命）；sustain/harsh 下离线照样恶化 → 会真死
  if (life.wounded && immune) { life.lastTick = now; return { died: false, wounded: true }; }
  const dt = typeof deltaMs === 'number' ? deltaMs : (now - (life.lastTick || now));
  if (dt <= 0) return {};
  const minutes = dt / 60000;
  const hosted = immune;               // 下文所有 hosted 分支 = "离线免疫"分支
  const night = !!opts.night;
  // opts.inShelter 优先，并写回字段：
  //   历史上本参数**一直被静默忽略**（只有 life.inShelter 字段生效），于是主循环/离线补算
  //   按坐标算出的"此刻在庇护区内"传进来完全不起作用 → 洞内的离线者睡眠照常衰减，
  //   最终被判"力竭"而死（sustain 策略下实测死于第 76 小时）。这里让参数真正生效，
  //   并写回字段以保证 observe/snapshot 看到的是同一个真相（移动时 world 会按坐标覆盖它）。
  if (typeof opts.inShelter === 'boolean') life.inShelter = opts.inShelter;
  const shelterMul = life.inShelter ? 0.5 : 1;
  const fatigueRecoverMul = life.inShelter ? 3 : 1;
  // 【角色级代谢乘数】默认 1（对真实玩家零影响）。目前唯一的用法是虚拟族人
  //   （server/villager.js）——"低消耗"是那名角色的设定，不是一个全局调参。
  //   口径与 shelterMul 相乘：洞内 × 本乘数 = 更省；乘数只管"饿/渴"两行，不碰睡眠/健康。
  const metaMul = (typeof life.metabolismMul === 'number' && life.metabolismMul > 0) ? life.metabolismMul : 1;

  // —— 年龄推进（1:1 真实时间）——
  life.ageMs += dt;
  life.stage = stageFromAge(life.ageMs);

  // —— 饥饿 / 口渴 ——
  const oldHunger = life.hunger;
  const oldThirst = life.thirst;
  if (hosted) {
    // 保命托管：维持在有吃有喝的状态（不低于 50，避免离线过久饿死）
    life.hunger = Math.max(life.hunger, 50);
    life.thirst = Math.max(life.thirst, 50);
  } else {
    const sat = Math.max(SATIETY_MIN, life.satiety || 1);
    // H6 季节代谢：冬季更耗（饿得快）、夏季略省；冬天不渴。shelterMul（洞内减半）与之相乘。
    const seasonNow = (typeof opts.now === 'number') ? opts.now : now;
    const season = seasonOf(seasonNow);
    const hunSeasonMul = (SEASONAL_HUNGER_MUL[season] != null ? SEASONAL_HUNGER_MUL[season] : 1.0);
    const thiSeasonMul = (SEASONAL_THIRST_MUL[season] != null ? SEASONAL_THIRST_MUL[season] : 1.0);
    life.hunger = Math.max(0, life.hunger - (HUNGER_PER_MIN / sat) * minutes * shelterMul * hunSeasonMul * metaMul);
    life.thirst = Math.max(0, life.thirst - THIRST_PER_MIN * minutes * shelterMul * thiSeasonMul * metaMul);
    // 饱腹惯性随时间回落（吃了高蛋白/肉类后"耐饿"一阵，随后恢复常态）
    life.satiety = Math.max(SATIETY_MIN, sat - SATIETY_DECAY_PER_MIN * minutes);
  }

  // —— 疲劳恢复（洞内 x3）——
  const oldFatigue = life.fatigue;
  life.fatigue = Math.max(0, life.fatigue - FATIGUE_RECOVER_PER_MIN * minutes * fatigueRecoverMul);

  // —— 体温：牛顿冷却定律（P1 R1 物理模型）——
  // dT/dt = -k(T - T_equilibrium)，解析解 T(t+dt) = Teq + (T - Teq) × e^(-k×dt)
  // T 在 [0..100] **体感尺度**：30=危险低温, 55=正常, 80=温暖舒适
  // Teq（平衡点）：露天=环境气温；洞内=当地年均温（洞穴恒温）+ 挡风；火塘旁再抬一档
  //
  // 【口径警告 · 别再踩】life.temperature 与 temperatureByY 都是**体感尺度**，
  //   ambientTempC() 才是摄氏度。v0.7.0 曾把体感值当摄氏度代进 25 + C×2（等价 2×T_geo−35），
  //   结果中部 -16℃ 严冬露天 24h 体温反而升到 75、南境升到 100，季节与庇护所双双失效。
  //   换算一律走 tempCToLife()，锚点与冷却系数一律读 config.body。
  {
    const B = CFG.config.body;
    const T_old = life.temperature ?? 55;
    const y = (typeof opts.yCoord === 'number') ? opts.yCoord : 240;
    const nowMs = (typeof opts.now === 'number') ? opts.now : now;
    // 环境气温（摄氏）：季节基准 + 按季节加权的地理偏移；洞内改用洞穴恒温
    const envC = (typeof opts.envTempC === 'number') ? opts.envTempC : ambientTempC(nowMs, y);
    const clothesWarmth = (typeof opts.clothesWarmth === 'number') ? opts.clothesWarmth : 0;  // 默认裸奔
    const fireNear = !!opts.fireNear;

    // 平衡点：洞内取"年均温 + 挡风"，且不低于兜底线（铁律：庇护所不能冻死人）
    let T_env = life.inShelter
      ? Math.max(tempCToLife(caveTempC(y)) + B.shelterBonus, B.shelterFloorLife)
      : tempCToLife(envC);
    if (fireNear) T_env += B.fireBonus;
    T_env = Math.max(0, Math.min(100, T_env));

    // 冷却系数 k（秒⁻¹）：裸奔 0.000109/s，穿 fine 毛皮 ≈ 0.000033/s
    const k_base = B.kBasePerSec;
    const clothesFactor = 1 - (clothesWarmth / 100) * B.clothesKCut;  // fine(100) → 0.3, fair(70) → 0.51, rough(30) → 0.79
    const shelterFactor = life.inShelter ? B.shelterKFactor : 1.0;
    const fireFactor = fireNear ? B.fireKFactor : 1.0;
    const k = k_base * clothesFactor * shelterFactor * fireFactor;

    const dtSec = dt / 1000;
    const T_new = T_env + (T_old - T_env) * Math.exp(-k * dtSec);
    life.temperature = Math.max(0, Math.min(100, Math.round(T_new)));

    // 托管保护：仅 protect 档（hosted === immune，见上方 policy 判定）下体温不脱出安全区
    if (hosted) {
      life.temperature = Math.max(B.protectFloor, Math.min(B.protectCeil, life.temperature));
    }
  }

  // —— 睡眠 ——
  if (life.inShelter || hosted) {
    life.sleep = Math.min(100, life.sleep + SLEEP_RECOVER_SHELTER * minutes);
  } else if (night) {
    life.sleep = Math.min(100, life.sleep + SLEEP_RECOVER_ROUGH * minutes);
  } else {
    life.sleep = Math.max(0, life.sleep - SLEEP_DECAY_AWAKE * minutes);
  }

  // —— 健康漂移 ——
  if (hosted) {
    // 保命最低托管：饥/渴已托底、睡眠/体温已恢复；健康向满值回满，且绝不致死（连寿终都不计）
    life.illness = false;
    life.health = Math.min(100, life.health + HEALTH_RECOVER * minutes);
  } else {
    let drain = 0;
    if (life.hunger < 10) drain += HEALTH_DRAIN_STARVE;
    if (life.thirst < 10) drain += HEALTH_DRAIN_DEHYDRATE;
    if (life.temperature <= 30 && !life.inShelter) drain += HEALTH_DRAIN_EXPOSURE;
    if (life.sleep < 10) drain += HEALTH_DRAIN_EXHAUST;
    if (life.stage === 'elder') drain += HEALTH_DRAIN_ELDER;
    // 染病发作：露天且受冻时小概率染上风寒
    if (!life.illness && !life.inShelter && life.temperature <= 30 && Math.random() < ILLNESS_CHANCE_PER_MIN * minutes) {
      life.illness = true;
      recordLifeEvent(life, 'warning', '族人受了风寒，身子发起热来。');
    }
    if (life.illness) drain += HEALTH_DRAIN_ILLNESS;
    // 恢复：饱、润、眠俱佳且不受冻
    const well = life.hunger > 60 && life.thirst > 60 && life.sleep > 60 && (life.inShelter || life.temperature > 30);
    const recover = well ? HEALTH_RECOVER : 0;
    if (life.illness && life.inShelter && life.health > 70 && Math.random() < 0.005 * minutes) {
      life.illness = false;
      recordLifeEvent(life, 'event', '族人退热了，风寒渐渐好转。');
    }
    life.health = Math.max(0, Math.min(100, life.health - drain * minutes + recover * minutes));
  }

  // —— 濒死窗口：恶化 or 救治；窗口耗尽才真死（托管保命模式绝不走到这一步）——
  let died = false;
  if (!hosted && life.wounded && !life.dead) {
    // 妥善救治：回洞烤火 + 吃得饱 + 喝得润 + 睡得着
    // 【败血 = 终态】伤口护理救不回来（config.sepsis.careNoLongerHeals）⇒ 不再走"好转"分支，
    //   只能靠外敷把恶化拖慢（dressMul）。这是"真实但不被认知"的那一类：后端照实算到死，
    //   玩家只看见人一点点凉下去。
    const wellCared = !(life.septic && sepsisCfg().careNoLongerHeals)
      && life.inShelter && life.hunger > 40 && life.thirst > 40 && life.sleep > 40;
    if (wellCared) {
      life.woundProgress = Math.max(0, life.woundProgress - WOUND_HEAL_PER_MIN * minutes);
      if (life.woundProgress <= 0) {
        const cause = life.woundCause;
        life.wounded = false; life.woundSince = null; life.woundCause = null;
        life.woundSeverity = null; life.woundSource = null; life.woundSourceSeen = false; life.woundProgress = 0;
        // 伤口愈合 ⇒ 感染/败血一并清掉（不存在"伤口好了但败血还在"）
        life.infected = false; life.infectedSince = null; life.infectionCleansed = false;
        life.septic = false; life.septicSince = null;
        life.woundDressings = [];
        life.health = Math.max(life.health, WOUND_RECOVER_HEALTH);
        recordLifeEvent(life, 'event', cause === 'wound'
          ? '你被人搀回洞子，伤口好歹止住了血，又缓过一口气来。'
          : '你被人搀回洞子，烤着火啃了几口干肉，又缓过一口气来。');
      }
    } else {
      const sevMul = life.woundSeverity === 'grave' ? WOUND_GRAVE_MUL : 1;
      let worsen = WOUND_WORSEN_PER_MIN * sevMul * minutes;
      if (life.temperature <= 30 && !life.inShelter) worsen *= WOUND_EXPOSURE_MUL;
      // 外敷减速：取最新一条 dressing 的 slowMul（没包扎 = 1.0 不变）
      const latest = life.woundDressings && life.woundDressings.length
        ? life.woundDressings[life.woundDressings.length - 1] : null;
      const slowMul = latest ? WOUND_HEAL_BUFF[latest.type].slowMul : 1.0;
      worsen *= slowMul;
      // 感染已存在：额外加速（败血后 ×config.sepsis.worsenMul，且外敷只能拖慢不能逆转）
      if (life.infected) {
        let infMul = life.infectionCleansed ? 0.5 : 1;
        if (life.septic) infMul *= (sepsisCfg().worsenMul || 1.8);
        worsen += INFECTION_WORSEN_PER_MIN * minutes * infMul;
      }
      if (life.septic && latest) worsen *= (sepsisCfg().dressMul || 0.4);
      life.woundProgress = Math.min(1, life.woundProgress + worsen);

      // 感染概率：每分钟极低概率；露天 ×3；外敷后 ×infectionMul（降低）
      // 【不推送】感染这件事**不主动告警**（AGENTS.md 铁律 8.1/8.4）：
      //   只写进生命事件流，措辞是身体感受（发烫、渗浑水），不是"你感染了"。
      if (!life.infected) {
        let infChance = INFECTION_BASE_PER_MIN * minutes;
        if (life.temperature <= 30 && !life.inShelter) infChance *= INFECTION_EXPOSURE_MUL;
        if (latest) infChance *= WOUND_HEAL_BUFF[latest.type].infectionMul;
        if (Math.random() < infChance) {
          life.infected = true;
          life.infectedSince = Date.now();
          recordLifeEvent(life, 'event', '伤口摸上去烫手，边上渗出了浑水。');
        }
      } else if (!life.septic && sepsisCfg().enabled) {
        // —— 感染 → 败血症（终态）：持续够久后每小时判定，已清创则打折 ——
        const sc = sepsisCfg();
        const dur = Date.now() - (life.infectedSince || Date.now());
        if (dur >= (sc.onsetAfterMs || 6 * 3600_000)) {
          const hourly = (sc.chancePerHour || 0.12) * (minutes / 60);
          const p = hourly * (life.infectionCleansed ? (sc.cleansedMul || 0.6) : 1);
          if (Math.random() < p) {
            life.septic = true;
            life.septicSince = Date.now();
            // 仍是 event 不是 warning：不弹告警、不点破病名
            recordLifeEvent(life, 'event', '烫从伤口往全身走，人开始一阵阵发昏。');
          }
        }
      }

      if (life.woundProgress >= 1) {
        life.dead = true;
        life.stage = 'dead';
        // 败血而亡落定为 illness（病痛）——自然死，不受任何重生惩罚（铁律 7）
        life.deathCause = life.septic ? 'illness' : (life.woundCause || 'starvation');
        // 【死了白死】日志里**不写死因结论**——日志会被回归简报原样回放给玩家。
        //   玩家的例子正是这一条：「下线 → 角色托管中饿死 → 回来一看，简报直接把死因告诉了他」。
        //   改记"当时看到了什么"，结论由玩家自己拼（报告 §11.2 通道 3）。
        recordLifeEvent(life, 'warning', deathSightText({ inShelter: !!life.inShelter }));
        died = true;
        // 结算后清空濒死/败血态：死亡即终态，不留残迹（知识私有，铁律 4）
        life.septic = false; life.septicSince = null;
      }
    }
  }

  // —— health 见底 / 寿尽：不立即死，先跌进濒死窗口（给人救的机会）——
  if (!hosted && !life.dead && !life.wounded && (life.health <= 0 || life.ageMs >= MAX_LIFE_MS)) {
    const cause = life.ageMs >= MAX_LIFE_MS ? 'old_age'
      : (life.hunger < 10 ? 'starvation'
        : life.thirst < 10 ? 'dehydration'
        : (life.temperature <= 30 && !life.inShelter) ? 'exposure'
        : life.sleep < 10 ? 'exhaustion'
        : life.illness ? 'illness' : 'starvation');
    enterWounded(life, cause, { severity: cause === 'old_age' ? 'light' : 'natural' });
  }

  // 跨入极差状态时记录育婴告警（只在跨越阈值时记一次）
  if (oldHunger >= 20 && life.hunger < 20) {
    recordLifeEvent(life, 'warning', '族人饥饿难忍，肚子咕咕直叫。');
  }
  if (oldThirst >= 20 && life.thirst < 20) {
    recordLifeEvent(life, 'warning', '族人口渴难耐，嘴唇干裂。');
  }
  if (oldFatigue <= 80 && life.fatigue > 80) {
    recordLifeEvent(life, 'warning', '族人精疲力竭，几乎站不稳了。');
  }

  life.lastTick = now;
  return {
    hungerDropped: life.hunger < oldHunger,
    thirstDropped: life.thirst < oldThirst,
    fatigueRecovered: life.fatigue < oldFatigue,
    died
  };
}

// ============ 行为消耗 ============
// —— 文案辅助：动词按食物形态挑，状态段只写真的跨了档的那一段 ——
/** 进食动词：水只能"饮"，果肉才是"吃"（"吃了些泉水"读不通） */
function eatVerb(food) {
  return (food && !food.hunger && food.thirst > 0) ? '饮下些' : '吃了些';
}
/** 玩家视角动词（第二人称） */
function eatVerbYou(food) {
  return (food && !food.hunger && food.thirst > 0) ? '饮下' : '吃下';
}
/** 状态推进段：前后分段相同就整段不写（"饥饿 → 饥饿"是废话） */
function stepText(before, after, describeFn) {
  const b = describeFn(before), a = describeFn(after);
  return b === a ? '' : `${b} → ${a}`;
}

function addFatigue(life, amount) {
  if (!life) return;
  const before = life.fatigue;
  life.fatigue = Math.min(100, life.fatigue + amount);
  // 跨入"疲惫不堪"区间时记一条育婴日志
  if (before <= 60 && life.fatigue > 60) {
    recordLifeEvent(life, 'warning', '族人开始显得疲惫不堪，手脚有些发软。');
  }
}

function feed(life, amount) {
  if (!life) return;
  const before = life.hunger;
  life.hunger = Math.min(100, life.hunger + amount);
  const step = stepText(before, life.hunger, describeHunger);
  recordLifeEvent(life, 'feed', step
    ? `族人进食了一些食物，饥饿感稍解（${step}）。`
    : '族人进食了一些食物，腹中如故。');
}

function drink(life, amount) {
  if (!life) return;
  const before = life.thirst;
  life.thirst = Math.min(100, life.thirst + amount);
  const step = stepText(before, life.thirst, describeThirst);
  recordLifeEvent(life, 'drink', step
    ? `族人饮下一些水，口舌渐润（${step}）。`
    : '族人饮下一些水，口舌如故。');
}

// ============ 动作即时刷新 + 按食物表进食 ============
/**
 * 即时刷新：把生命状态对齐到"现在"（动作触发的额外一次刷新）。
 * 原始人无有效计时设备 → 平时按 1 小时粗周期推进；一旦玩家有操作，就立即刷新一次
 * （哪怕只是"判断野果能不能吃"，也要先刷新，让判定基于当下的真实状态）。
 * @param {object} life
 * @param {object} [opts] { night?, inShelter?, hosted? }
 * @returns {object} tickLife 的结果
 */
function refresh(life, opts = {}) {
  if (!life || life.dead) return {};
  const dt = Date.now() - (life.lastTick || Date.now());
  if (dt <= 0) return {};
  return tickLife(life, dt, opts);
}

/**
 * 按食物表进食 / 饮用：先即时刷新，再落食物效果（补饱腹 / 补水 / 饱腹惯性 / 中毒）。
 * @param {object} life
 * @param {string} foodId FOODS 的键（berry/berry_juicy/berry_poison/egg/fish/meat/spring…）
 * @param {object} [opts] 透传给 refresh（如 { inShelter, night }）
 * @returns {{ok:boolean, food:object|null, text:string, poisonous:boolean}}
 */
function applyFood(life, foodId, opts = {}) {
  const food = FOODS[foodId];
  if (!life || !food) return { ok: false, food: null, text: '这不是能吃的东西。', poisonous: false };

  // 动作即刷新：先把状态对齐到"现在"，再叠加食物效果
  refresh(life, opts);

  const beforeH = life.hunger, beforeT = life.thirst;

  // —— 有毒：不补饱腹，扣健康并致病 ——
  if (food.poisonous) {
    life.health = Math.max(0, life.health + (food.health || -20));
    life.illness = true;
    recordLifeEvent(life, 'warning', `族人误食了${food.label}，腹中绞痛，身子发起热来。`);
    return {
      ok: true, food, poisonous: true,
      text: `你咽下${food.label}，初时并无异样，片刻后腹中却翻江倒海——这不是能吃的东西。（${describeHealth(life.health)}）`
    };
  }

  // —— 可食：补饱腹 / 补水 / 抬升饱腹惯性 ——
  if (food.hunger) life.hunger = Math.min(100, life.hunger + food.hunger);
  if (food.thirst) life.thirst = Math.max(0, Math.min(100, life.thirst + food.thirst));
  life.satiety = Math.min(SATIETY_MAX, Math.max(life.satiety || 1, food.satiety || 1));

  // 只写"真跨了档"的那一段；一段都没跨就不写括号（"饥饿 → 饥饿"是废话）
  const steps = [];
  const hStep = stepText(beforeH, life.hunger, describeHunger);
  if (hStep) steps.push(hStep);
  if (food.thirst) {
    const tStep = stepText(beforeT, life.thirst, describeThirst);
    if (tStep) steps.push(tStep);
  }
  recordLifeEvent(life, food.thirst > 10 ? 'drink' : 'feed',
    `族人${eatVerb(food)}${food.label}${steps.length ? `（${steps.join('，')}）` : ''}。`);

  // 收尾感受：纯水解渴 ≠ 顶饿，别写成"也顶了些饥"
  let fill;
  if (!food.hunger && food.thirst >= 10) fill = '清冽的水滑下喉咙，干渴退了几分。';
  else if (food.thirst >= 10) fill = '汁水润过喉咙，也顶了些饥。';
  else if ((food.satiety || 1) >= 1.5) fill = '腹中充实，一时半会儿不会再饿。';
  else fill = '腹中稍安。';
  return { ok: true, food, poisonous: false, text: `你${eatVerbYou(food)}${food.label}，${fill}` };
}

function updateTemperature(life, y) {
  if (!life) return;
  life.temperature = temperatureByY(y);
}

// ============ 分段描述（不暴露数值） ============
// 像带婴儿一样，只给感受描述，让玩家自己判断
function describeHunger(v) {
  if (v >= 70) return '饱腹';
  if (v >= 40) return '微饿';
  if (v >= 20) return '饥饿';
  return '饥饿难忍';
}
function describeThirst(v) {
  if (v >= 70) return '口舌润泽';
  if (v >= 40) return '微渴';
  if (v >= 20) return '口干舌燥';
  return '渴不可耐';
}
function describeFatigue(v) {
  if (v <= 30) return '精神饱满';
  if (v <= 60) return '有些疲惫';
  if (v <= 80) return '疲惫不堪';
  return '精疲力竭';
}
function describeTemperature(v) {
  if (v <= 30) return '寒风刺骨';
  if (v <= 50) return '凉意袭人';
  if (v <= 70) return '凉爽宜人';
  return '温暖和煦';
}
function describeStage(v) {
  return { infant: '幼年', youth: '青年', adult: '壮年', elder: '老年', dead: '亡故' }[v] || '壮年';
}
function describeSleep(v) {
  if (v >= 70) return '精神饱满';
  if (v >= 40) return '略显困倦';
  if (v >= 20) return '昏沉欲睡';
  return '昏睡难醒';
}
function describeHealth(v) {
  if (v >= 70) return '无恙';
  if (v >= 40) return '略有不适';
  if (v >= 20) return '气色不佳';
  return '命悬一线';
}

/**
 * 返回生存状态的描述对象（不含数值，供前端展示）
 * @param {object} life
 * @returns {{hunger:string, thirst:string, fatigue:string, temperature:string, stage:string, sleep:string, health:string, overall:string}}
 */
function describeLife(life) {
  if (!life) {
    return { hunger: '未知', thirst: '未知', fatigue: '未知', temperature: '未知', stage: '未知', sleep: '未知', health: '未知', overall: '状态不明' };
  }
  const hunger = describeHunger(life.hunger);
  const thirst = describeThirst(life.thirst);
  const fatigue = describeFatigue(life.fatigue);
  const temperature = describeTemperature(life.temperature);
  const stage = describeStage(life.stage);
  const sleep = describeSleep(life.sleep);
  const health = describeHealth(life.health);

  if (life.dead) {
    return {
      hunger, thirst, fatigue, temperature, stage: '亡故', sleep: '—', health: '—',
      illness: false, dead: true,
      overall: '已长眠于荒原',
      inShelter: !!life.inShelter,
      shelterText: life.inShelter ? '岩洞庇护区内' : '荒原露天'
    };
  }

  // 整体状态一句话（像照顾婴儿的感受）
  let overall = '状态尚可';
  const bad = [];
  if (life.hunger < 30) bad.push('肚子咕咕叫');
  if (life.thirst < 30) bad.push('嘴唇干裂');
  if (life.fatigue > 70) bad.push('手脚发软');
  if (life.temperature <= 30) bad.push('冻得打颤');
  if (life.sleep < 30) bad.push('困得睁不开眼');
  if (life.health < 30) bad.push('身子很虚');
  if (life.illness) bad.push('身子发热');
  if (bad.length) overall = bad.join('，');

  return {
    hunger, thirst, fatigue, temperature, stage, sleep, health,
    illness: !!life.illness,
    dead: false,
    wounded: !!life.wounded,
    overall,
    inShelter: !!life.inShelter,
    shelterText: life.inShelter ? '岩洞庇护区内' : '荒原露天'
  };
}

// ============ 轻度 debuff（仅影响惊扰效率，不致死、不致败） ============
/**
 * 计算狩猎惊扰的成功系数（0.7~1.0）
 * 状态越差，系数越低，惊扰越可能"失手"（不推进兽群状态，可重试）
 * @param {object} life
 * @returns {number} 0.7 ~ 1.0
 */
function getHuntDebuff(life) {
  if (!life) return 1.0;
  let factor = 1.0;
  // 饥饿：<30 时降 8%
  if (life.hunger < 30) factor *= 0.92;
  // 口渴：<30 时降 6%
  if (life.thirst < 30) factor *= 0.94;
  // 疲劳：>70 时降 10%，>85 时再降 5%
  if (life.fatigue > 70) factor *= 0.90;
  if (life.fatigue > 85) factor *= 0.95;
  // 睡眠：<30 时降 5%
  if (life.sleep < 30) factor *= 0.95;
  // 健康：<30 时降 5%
  if (life.health < 30) factor *= 0.95;
  // 染病：降 7%
  if (life.illness) factor *= 0.93;
  // 低温：<30 时疲劳累积加快（这里只给惊扰 debuff）
  if (life.temperature <= 30) factor *= 0.97;
  return Math.max(0.7, Math.min(1.0, factor));
}

/**
 * 惊扰是否失手（debuff 越低越可能失手）
 * 失手：本次惊扰不推进兽群状态，但玩家可重试
 * @param {object} life
 * @returns {boolean} true=失手
 */
function isStartleFumble(life) {
  const factor = getHuntDebuff(life);
  // factor=1.0 时失手率 0；factor=0.7 时失手率约 30%
  return Math.random() > factor;
}

// ============ 离线简报生成（状态机接口：v1 模板，v2 接真实 AI） ============
//
// 状态机：
//   pending → generating → ready
//                       → failed
// v1：generateBriefing 同步返回 status='ready'，source='template'
// v2：可改为先返回 status='generating'，异步调 LLM 后再更新为 'ready'，source='llm'
//
// 简报内容模拟育婴日志：记录离线期间进食/饮水/疲劳/告警事件，让玩家像看婴儿喂养记录一样了解角色经历

// 把毫秒数格式化为中文时长（如 "2小时15分钟"、"30分钟"、"刚刚"）
function formatDuration(ms) {
  if (ms < 60000) return '片刻';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem ? `${hours} 小时 ${rem} 分钟` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}

// 把时间戳格式化为 "HH:MM"
function formatTime(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * 生成离线简报（育婴日志风格）
 *
 * 统一接口，v1 走模板，v2 替换内部实现为 LLM 调用
 *
 * @param {object} life       当前生存状态
 * @param {object} opts
 * @param {number} opts.offlineMs     离线时长（毫秒）；新成员为 0
 * @param {boolean} opts.isNewMember  是否为新加入成员
 * @param {string} opts.name          角色名
 * @param {object} [opts.before]      离线前的状态快照（snapshot），用于对比变化
 * @returns {{status:string, source:string, title:string, offlineDuration:string, timeline:Array, summary:string, suggestion:string}}
 */
function generateBriefing(life, { offlineMs = 0, isNewMember = false, name = '族人', before = null, advanced = false } = {}) {
  const now = Date.now();

  // ===== 已长眠：纪念简报 =====
  if (life.dead) {
    return {
      status: 'ready',
      source: 'template',
      title: `「${name}」的生存日志 · 长眠`,
      offlineDuration: offlineMs ? formatDuration(offlineMs) : '—',
      timeline: [
        // 【死了白死 · 报告 §11.2 通道 3】回归简报**不再报死因**。
        //   原来是 `${name} 已长眠于荒原——${deathText(life.deathCause)}`，
        //   等于玩家一下线再回来，系统就把"他是饿死的"直接摊在面前。
        //   现在只给现场观测（日头还亮着 / 身子凉下去），**死因与凶手都不出现**。
        { time: formatTime(now), type: 'warning', text: deathSightText({ inShelter: !!life.inShelter, name }) }
      ],
      summary: `${name} 没有再醒来。荒原收走了又一缕炊烟。`,
      suggestion: '逝者已矣。若这是你的角色，可另立新族人或重启测试。'
    };
  }

  // ===== v1：模板生成 =====
  // v2 替换为：调用 ai.generateLifeBriefing(life, context)，返回 status='generating' 后异步回填

  if (isNewMember || !before) {
    // 新成员简报
    const stageText = describeStage(life.stage);
    return {
      status: 'ready',
      source: 'template',
      title: `「${name}」的生存日志 · 新成员入族`,
      offlineDuration: '—',
      timeline: [
        { time: formatTime(now), type: 'event', text: `${name} 加入了族群，开始在冻土荒原上求生。是一位${stageText}的族人。` },
        { time: formatTime(now), type: 'event', text: `初始状态：${describeLife(life).overall}。` }
      ],
      summary: `${name} 是族群的新成员，一位${stageText}，当前${describeLife(life).overall}。荒原苦寒，需留意进食、饮水、睡眠与休息。`,
      // ⚠️ 这里**只说指令名，绝不提具体按键**：键位由客户端重映射（玩家可自定），
      //     服务端一旦写死"按 E"，玩家改了键就变成错误引导。
      //     （v0.7.15 前这里写的是"靠近浆果丛按 E 可采集…"——那是房间架构时代照抄
      //      通用按键生存游戏的残留，本作从来是纯文字指令，没有"按 E"这回事。）
      suggestion: '饿了就走到浆果丛边说「采集」，渴了到泉眼边说「饮水」；困了少走动，在洞里歇着，力气自己会回来。'
    };
  }

  // 回归成员：离线期间消耗 + 事件回放
  const desc = describeLife(life);
  const duration = formatDuration(offlineMs);

  // 状态变化描述
  const changes = [];
  if (before) {
    if (life.hunger < before.hunger - 5) {
      changes.push(`饱腹度从「${describeHunger(before.hunger)}」降到「${describeHunger(life.hunger)}」`);
    }
    if (life.thirst < before.thirst - 5) {
      changes.push(`润泽度从「${describeThirst(before.thirst)}」降到「${describeThirst(life.thirst)}」`);
    }
    if (life.fatigue < before.fatigue - 5) {
      changes.push(`疲劳从「${describeFatigue(before.fatigue)}」恢复到「${describeFatigue(life.fatigue)}」`);
    } else if (life.fatigue > before.fatigue + 5) {
      changes.push(`疲劳从「${describeFatigue(before.fatigue)}」加重到「${describeFatigue(life.fatigue)}」`);
    }
    if (life.sleep < (before.sleep ?? 100) - 5) {
      changes.push(`睡眠从「${describeSleep(before.sleep ?? 100)}」降到「${describeSleep(life.sleep)}」`);
    }
    if (life.health < (before.health ?? 100) - 5) {
      changes.push(`健康从「${describeHealth(before.health ?? 100)}」降到「${describeHealth(life.health)}」`);
    }
  }

  // 期间事件回放（取离线期间的 lifeLog）
  const offlineStart = now - offlineMs;
  const offlineEvents = (life.lifeLog || []).filter(e => e.ts >= offlineStart);
  const timeline = [
    { time: formatTime(offlineStart), type: 'event', text: `${name} 离开了族群视野，独自在荒原中……` }
  ];
  for (const e of offlineEvents.slice(-10)) {
    timeline.push({ time: formatTime(e.ts), type: e.type, text: e.desc });
  }
  timeline.push({ time: formatTime(now), type: 'event', text: `${name} 回到了族群中。` });

  // 建议（基于当前最差的状态）
  let suggestion = '族人状态尚可，可继续活动。';
  if (life.hunger < 30) suggestion = '族人饥饿难忍，建议尽快采集浆果或组织围猎进食。';
  else if (life.thirst < 30) suggestion = '族人口渴难耐，建议前往泉眼饮水。';
  else if (life.sleep < 30) suggestion = '族人困得睁不开眼，建议回洞穴火塘边歇息。';
  else if (life.fatigue > 70) suggestion = '族人疲惫不堪，建议减少移动，原地休息恢复体力。';
  else if (life.health < 30) suggestion = '族人气色极差，需立刻回洞休养、进食饮水。';
  else if (life.temperature <= 30) suggestion = '寒风刺骨，进洞或拢一堆火都好过些。';
  else if (life.illness) suggestion = '族人染了风寒，回洞避寒静养可慢慢好转。';

  const summary = changes.length
    ? `离线 ${duration}，${changes.join('；')}。`
    : `离线 ${duration}，族人状态无明显变化。`;

  // ===== 高级托管（肉食储备解锁的"更详细简报"，但**不再虚构事件**）=====
  // 【为什么删掉 ADVANCED_EVENTS】v0.7.12（S6）——之前的 7 类"高级托管事件"（远足侦查 / 陷阱翻新 /
  //   兽迹复盘 / 工艺接续 / 战利品整理）**只往 timeline 里插叙事行、没有任何状态改动**，属于"说了没做"。
  //   按 §4.9 末尾登记的决议：要么实装要么删掉。S5 已经让 repair:trap / haul:stone_ball /
  //   butcher:allocate 成为**玩家在线离合项**，caretaker 不会去做它们（也不能做——那是玩家在线托管的）；
  //   远足侦查/兽迹复盘/战利品整理没有对应模块。**所以删掉虚构事件，只保留 hostingLevel 三档的标题区分**——
  //   timeline 里的事件全来自离线期间的真实 lifeLog（caretaker 的 seek/饮水/采食/累垮/兽袭）。
  const hostingLevel = advanced ? 'premium' : (offlineMs >= 3600000 ? 'basic' : 'minimal');

  return {
    status: 'ready',
    source: 'template',
    hostingLevel,
    title: `「${name}」的生存日志 · ${hostingLevel === 'premium' ? '高级托管简报' : hostingLevel === 'basic' ? '回归简报' : '简短回归'}`,
    offlineDuration: duration,
    timeline,
    summary,   // ← 不再往 summary 里塞"额外执行了 xxx 进阶任务"（诚实：真发生啥就说啥）
    suggestion
  };
}

// ============ 导出 ============
module.exports = {
  createLifeState,
  tickLife,
  addFatigue,
  feed,
  drink,
  refresh,
  applyFood,
  updateTemperature,
  describeLife,
  getHuntDebuff,
  isStartleFumble,
  recordLifeEvent,
  enterWounded,
  woundPremonition,
  healWound,
  describeWound,
  snapshot,
  generateBriefing,
  formatDuration,
  // 年龄/阶段辅助（供 world 生成起始年龄、测试）
  stageFromAge,
  describeStage,
  describeSleep,
  describeHealth,
  // 【N6】分段描述（"不暴露数值"的那一套）——world 的面板必须走这里，别再自建档位
  describeHunger,
  describeThirst,
  describeFatigue,
  describeTemperature,
  deathText,          // ⚠️ 不再面向玩家（死了白死）：只给后台/运维的内部分因映射
  deathSightText,     // 玩家侧唯一允许的死亡告知（现场观测，不含结论）
  // 常量供测试
  HUNGER_PER_MIN,
  THIRST_PER_MIN,
  // H6 季节代谢倍率（供 _verify 注入季节断言）
  SEASONAL_HUNGER_MUL,
  SEASONAL_THIRST_MUL,
  FATIGUE_RECOVER_PER_MIN,
  FATIGUE_MOVE_COST,
  FATIGUE_STARTLE_COST,
  FEED_ON_HUNT_SUCCESS,
  FEED_ON_BERRY,
  DRINK_ON_SPRING,
  YEAR_MS,
  AGE_YOUTH,
  AGE_ADULT,
  AGE_ELDER,
  MAX_LIFE_MS,
  // 时间循环 / 食物规则（供 world 与测试）
  LIFE_CYCLE_MS,
  SATIETY_MIN,
  SATIETY_MAX,
  SATIETY_DECAY_PER_MIN,
  FOODS,
  BERRY_POISON_CHANCE,
  // 食物腐坏（供 world 行囊/进食与测试）
  FOOD_SPOIL_MS,
  isFoodSpoiled,
  // 季节与气温（现代猎手冬储的基础；carcass/larder 依赖）
  seasonOf,
  ambientTempC,
  caveTempC,
  tempCToLife,
  geoOffsetC,
  spoilDurationMs,
  spoilFactorByTemp,
  SPOIL_REF_TEMP_C,
  SEASON_TEMP_C,
  SEASON_GEO_WEIGHT,
  FROZEN_FACTOR,
  MAX_SPOIL_MS,
  // 濒死窗口常量（供测试）
  WOUND_WORSEN_PER_MIN,
  WOUND_HEAL_PER_MIN,
  WOUND_GRAVE_MUL,
  WOUND_EXPOSURE_MUL,
  WOUND_START_NATURAL,
  WOUND_START_GRAVE,
  INFECTION_BASE_PER_MIN,
  INFECTION_EXPOSURE_MUL,
  INFECTION_WORSEN_PER_MIN,
  WOUND_HEAL_BUFF
};
