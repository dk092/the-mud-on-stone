// fauna.js - 共享世界兽群（猎物）
// 兽群与浆果、泉眼一样，是全局唯一世界地图上的实体：有位置、会游荡迁徙、会被玩家惊扰
// 所有玩家看到的是同一群兽、同一片蹄印——围猎（下一轮文字化重做）将是多名玩家角色
// 对同一兽群实体的协作行动；本模块已预留该数据接口（herd 全局唯一 + 情绪/状态字段）
//
// v1 边界：
// - 只做"目击 / 声音 / 踪迹"三层文字呈现与游荡、惊逃、迁徙移动
// - 不做猎杀、数量增减、出生老死（v2）
// - 猛犸象群情绪取自全局 ecology（狩猎压力驱动），与未来围猎难度联动
//
// 持久化：server/.data/world/fauna.json（全局共享）

const fs = require('fs');
const path = require('path');
const ecology = require('./ecology');
const explore = require('./explore');
const CONFIG = require('./config');   // 运营调控（围猎人数曲线等）
const { dataRoot } = require('./_dataRoot');
// Level D-1: 编年史集成（ai.js 不可用时降级为 null）
let chronicle = null;
try { chronicle = require('./chronicle'); } catch (e) { /* chronicle 依赖 ai.js，ai 不可用时跳过 */ }

// ============ 常量 ============
const WORLD_DIR = path.join(dataRoot(), 'world');
const FAUNA_FILE = path.join(WORLD_DIR, 'fauna.json');
const MAP_FILE = path.join(__dirname, 'map.json');

const MARGIN = 12;                 // 兽群活动边距
const GRAZE_INTERVAL_MS = [1, 4];  // 吃草游荡：换一处目标点的间隔（小时，随机）
const TICK_GUARD = 30;             // 离线补算最大跃迁次数

// 地图尺寸从 map.json 动态读取（init 时覆写）
let WORLD_W = 800, WORLD_H = 496;

// 兽道与饮水规律：陷阱卡在兽道转弯处时，巨兽转弯收不住脚、最易失足落坑
// 这两个半径只用于"物理判定加成"，玩家文案里不出现数字
const BEASTTRAIL_PX = { bend: 18, trail: 30 };  // ≈90m / ≈150m

// 象群生命周期（v0.4.8 起步）：种群随季节生灭，受狩猎压力（生态情绪）抑制
// 内部用整数 count 建模；玩家文案绝不出现数字，status 仅驱动叙事
const LIFECYCLE_STEP_MS = 30 * 24 * 3600 * 1000;   // 评估节奏：每 1 个游戏月推演一次
const HERD_DEFAULT_COUNT = { mammoth: 12, deer: 8, rhino: 6 };
// 承载量 K：每群独立 K 值；整体承载力随 map.json 尺寸放大
// 2400×1488 ≈ 89.3km²，≈1.2 头/km² → 3 群猛犸 (K=12/12/8) + 2 群鹿 (K=8/6)
const HERD_CAPACITY = { mammoth: 12, deer: 8, rhino: 6 };
// B: 栖息地收缩 → 承载量 K 动态化（grasslandRatio 从 ecology 读；每 tick 由 tickLifecycle 重算）
const MIN_CAPACITY = 0.5;  // 承载量下限（草原比例有 minRatio 兜底，这里再夹一道，防归零）
function effectiveCapacity(kind, now = Date.now()) {
  const base = HERD_CAPACITY[kind] || HERD_CAPACITY.mammoth;
  return Math.max(MIN_CAPACITY, base * ecology.grasslandRatio(now));
}
const HERD_BIRTH_RATE = { calm: 0.12, stressed: 0.04 };   // 春季每头可育个体产仔基准比例
const HERD_THRIVING = 16, HERD_STABLE = 9, HERD_STRESSED = 4;  // status 阈值（count）
const CALF_WINDOW_MS = 90 * 24 * 3600 * 1000;   // 幼崽依赖期（约一个季节）：此窗口内叙事显示"有新生崽"
const ELDER_MORT = { calm: 1 / 300, stressed: 1 / 120 };  // 老象月死亡率（无天敌 → 主要死于寿终）

// —— 年龄结构（无天敌、处于承载力 K 时的稳定分布）——
const AGE_BANDS = ['calf', 'juvenile', 'adolescent', 'adult', 'elder'];  // 幼/少/青/成/老
const AGE_BAND_MONTHS = { calf: 24, juvenile: 96, adolescent: 120, adult: 240 }; // 升档所需月数（越老越慢）
const AGE_WEIGHTS = { adult: 4, calf: 2, juvenile: 2, adolescent: 2, elder: 2 };  // 稳定分布权重（合 12）
const AGE_LABEL = { calf: '幼象', juvenile: '少年象', adolescent: '青年象', adult: '成年象', elder: '老象' };
const BREEDER_BANDS = ['adolescent', 'adult'];            // 性成熟、可繁殖

// —— 性别分配（参考考古：Wrangel 基因组 + Kraków Spadzista 遗址 70%♀ 被猎的"母群家域可预测"前提）——
// 幼崽 50/50；adolescent 起略偏♀（家域稳定、寿命更长）；adult/elder 维持稳定
// 注意：这是**自然分布**，不是"猎杀选择"。狩猎结果取决于 HUNT_TAKE_ORDER（年龄优先）+ 陷阱随机
const AGE_SEX_RATIO = { calf: 0.5, juvenile: 0.5, adolescent: 0.55, adult: 0.6, elder: 0.5 };  // female 占比

// 猎杀取用顺序：先取肉多的壮年与青年（抽走繁殖核心），老象/幼崽最后——故重猎后"只剩老与小"
// 注意：**不强制性别优先**——陷阱困谁就是谁（物理随机），托管角色走"原始人策略"优先小象，
// 玩家正面捕猎可以自选（成年雄象有戏剧感但代价高）。三者叠加自然产生考古 70%♀ 比例
const HUNT_TAKE_ORDER = ['adult', 'adolescent', 'elder', 'juvenile', 'calf'];

// 各物种参数（距离均为像素，1px = 5m）
// sight 目击距离 / sound 闻声距离 / sign 见踪迹距离
// speed* 为每分钟移动像素数（1:1 真实时间）
const KINDS = {
  mammoth: {
    label: '猛犸象群',
    large: true,             // 大型兽：落坑按大体型半径判定（与披毛犀同类）
    roamRadius: 130,
    grazeSpeedPxMin: 1.8,    // 吃草缓行 ≈ 0.15 m/s
    migrateSpeedPxMin: 18,  // 迁徙 ≈ 1.5 m/s
    sight: 20, sound: 48, sign: 95,
    boltTrigger: null
  },
  deer: {
    label: '鹿群',
    roamRadius: 80,
    grazeSpeedPxMin: 3.6,    // 吃草游走 ≈ 0.3 m/s
    boltSpeedPxMin: 36,      // 惊逃 ≈ 3 m/s
    sight: 16, sound: 40, sign: 75,
    boltTrigger: 28,         // 玩家进入 140m 内即惊逃
    boltDistance: [70, 110]
  },
  rhino: {
    label: '披毛犀群',
    // —— 关键设定：披毛犀没有"危险记忆"（hasMemory:false）——
    //   它们不会记住陷阱位置，同一处坑会反复踩进去（与有记记的猛犸形成对照）。
    //   行为上仍会避开近处的人（bolt），但落坑后不会习得、不会绕行。
    hasMemory: false,
    large: true,             // 大型兽：落坑碰撞按大体型半径判定，且能被 big_pit 捕抓
    roamRadius: 90,
    grazeSpeedPxMin: 2.4,    // 吃草游走 ≈ 0.2 m/s
    boltSpeedPxMin: 30,      // 惊逃 ≈ 2.5 m/s（比象慢、比鹿稳）
    sight: 18, sound: 44, sign: 80,
    boltTrigger: 26,         // 玩家进入 130m 内即惊逃
    boltDistance: [60, 100]
  }
};

/** 该物种是否拥有"危险记忆"（猛犸/鹿有，披毛犀没有） */
function hasDangerMemory(kind) {
  return !!(KINDS[kind] && KINDS[kind].hasMemory !== false);
}

// 猛犸象情绪（来自 ecology）→ 目击文字
const MAMMOTH_MOOD_SIGHT = {
  calm:      '象群悠然掀着冻土吃草，幼象被护在队伍中央，看似平静。',
  alert:     '一头母象扬起长鼻朝你这边嗅闻，耳朵展开——象群已经察觉异样。',
  resisting: '几头大公象转身面向你，长牙低垂，前蹄刨地示威，绝不可再靠近。',
  fleeing:   '象群正仓皇向南迁徙，队伍拉得很长，地面微颤。'
};
const MAMMOTH_MOOD_HINT = {
  calm: '象群平静，幼象在中',
  alert: '象群已警觉',
  resisting: '公象示威，极危险',
  fleeing: '象群正在南迁'
};

// ============ 状态 ============
const state = {
  herds: [],  // 全局共享兽群
  springs: [], // 地图水源（spring），兽道饮水日程用
  pendingNotices: [], // 待广播的世界事件（如象群灭绝）；由 index.js 每轮 drainNotices 取走
  naturalDeaths: [],  // 自然死亡个体（老象寿终）——待落成尸体（供"拾荒"），由 index/world 取走
  lastMigrationAt: 0, // 上次评估外来迁徙象群刷新时刻（Level B-2，30 分钟节流，非持久化）
  // —— P1 Level C：全局种群压力 + 灭绝归因（持久化）——
  global: {
    // 累计狩猎压力（human pressure）：每次 onHerdLoss 累加 killed × weight
    // weight 因猎杀模式不同：trap=1.0 / primitive=1.2 / target=1.5（正面猎雄象更狠）
    // pressure.human：**累计量**（只增不减，供编年史 / 灭绝归因用）
    // recentHuman   ：**近期强度**（按 lv.halfLifeDays 指数衰减，Lotka-Volterra 捕食项用）
    //   两者必须并存——拿累计量当"当前强度"会让繁殖压制永久锁死，停猎也不恢复。
    pressure: { human: 0, climate: 0, recentHuman: 0, humanAt: 0 },
    // 灭绝总览
    extinctAt: 0,              // 最后一个象群灭绝时间戳（全部猛犸 gone）
    extinctAttribution: null,  // { human: 45, climate: 55 } 百分比（只在全灭时生成）
    totalMammothEver: 0,       // 历史上猛犸总量峰值（用来算归因的分母）
    // —— Level D-3: L3 部落集体决策钩子（L3 上线后由部落决策引擎写入）——
    // 默认 null → 不影响。写入 { huntBoost: 0.3 } 表示部落集体决定"今年停猎猛犸"→ 狩猎压力只计入 30%
    // 不持久化（部落政策是临时性的，重启后清零，运营/L3 引擎会重新设置）
    tribePolicy: null,
  },
};

/** 取走并清空待广播事件（index.js 每轮调用 → 转 world:notice） */
function drainNotices() {
  if (!state.pendingNotices.length) return [];
  const out = state.pendingNotices;
  state.pendingNotices = [];
  return out;
}

/** 取走并清空"自然死亡"队列（index.js 每轮调用 → 落成尸体） */
function drainNaturalDeaths() {
  if (!state.naturalDeaths.length) return [];
  const out = state.naturalDeaths;
  state.naturalDeaths = [];
  return out;
}

// ============ 地图加载 ============
function loadFromMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
    WORLD_W = raw.pixelwidth || WORLD_W;
    WORLD_H = raw.pixelheight || WORLD_H;
    const layer = raw.layers.find(l => l.name === 'fauna');
    const propsOf = (o) => {
      const p = {};
      for (const it of (o.properties || [])) p[it.name] = it.value;
      return p;
    };
    state.herds = (layer?.objects || []).map(o => {
      const p = propsOf(o);
      const kind = KINDS[o.type] ? o.type : 'deer';
      const cx = o.x + (o.width || 16) / 2;
      const cy = o.y + (o.height || 16) / 2;
      return {
        id: 'herd_' + o.id,
        mapId: o.id,
        kind,
        name: o.name || KINDS[kind].label,
        sizeText: p.size || (kind === 'mammoth' ? '十余头' : '一小群'),
        x: cx, y: cy,
        homeX: cx, homeY: cy,
        roamRadius: Number(p.roam_radius) || KINDS[kind].roamRadius,
        mode: 'grazing',          // grazing 吃草游荡 / fleeing 惊逃 / migrating 迁徙
        targetX: cx, targetY: cy,
        nextMoveAt: Date.now() + Math.floor(Math.random() * 3600 * 1000),
        updatedAt: Date.now(),
        // —— 生命周期（v0.4.8 起；v0.4.9 加年龄结构）——
        count: Number(p.count) || HERD_DEFAULT_COUNT[kind] || 8,
        capacity: effectiveCapacity(kind),   // 承载量 K 动态化：HERD_CAPACITY[kind] * grasslandRatio（无天敌时种群规模上限）
        ages: initAges(Number(p.count) || HERD_DEFAULT_COUNT[kind] || 8),  // 各年龄段头数（稳定分布）
        accum: {},                 // 老化/出生/死亡的小数累加器（保证小种群也能确定性推进）
        young: 0,                  // 累计幼崽（风味）
        status: 'stable',          // thriving / stable / stressed / dwindling / gone
        lifeCheckedAt: Date.now(),
        stressedUntil: 0,          // 被猎压力导致的应激截止时间戳
        goneAt: 0,                 // 灭绝时刻（>0 即绝群）
        lastBirthAt: 0,
        lastDeathAt: 0,
        // —— 危险记忆（docs/trap-reuse-and-mammoth-memory.md §三）——
        // dangers: 亲眼目睹/亲历的危险点（陷阱落坑）；weight≥2 = 同地多次损失 → 永久记险
        memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
      };
    });
    // 收集水源（spring）：兽道饮水日程的目标点
    state.springs = [];
    for (const ly of (raw.layers || [])) {
      for (const o of (ly.objects || [])) {
        if (o.type === 'spring') state.springs.push({ x: o.x + (o.width || 16) / 2, y: o.y + (o.height || 16) / 2, name: o.name });
      }
    }
    // 为每群猛犸推算固定兽道（夜宿地 → 最近水源，含转弯点）
    for (const h of state.herds) assignCircuit(h);
    console.log(`[fauna] 地图加载：${state.herds.length} 个兽群，${state.springs.length} 处水源`);
  } catch (e) {
    console.error('[fauna] 地图加载失败：', e.message);
  }
}

// ============ 持久化 ============
function ensureDir() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

function save() {
  try {
    ensureDir();
    fs.writeFileSync(FAUNA_FILE, JSON.stringify({
      savedAt: Date.now(),
      herds: state.herds,
      global: state.global,  // P1 Level C：全局压力 + 灭绝归因
    }, null, 2));
  } catch (e) {
    console.error('[fauna] 保存失败：', e.message);
  }
}

function restore() {
  if (!fs.existsSync(FAUNA_FILE)) {
    save();
    return;
  }
  try {
    const data = JSON.parse(fs.readFileSync(FAUNA_FILE, 'utf8'));
    // P1 Level C：恢复 global（如果存档里有）
    if (data.global) {
      state.global.pressure = {
        human: data.global.pressure?.human ?? 0,
        climate: data.global.pressure?.climate ?? 0,
        recentHuman: data.global.pressure?.recentHuman ?? 0,
        humanAt: data.global.pressure?.humanAt ?? 0
      };
      state.global.extinctAt = data.global.extinctAt || 0;
      state.global.extinctAttribution = data.global.extinctAttribution || null;
      state.global.totalMammothEver = data.global.totalMammothEver || 0;
    }
    const saved = new Map((data.herds || []).map(h => [h.id, h]));
    for (const h of state.herds) {
      const s = saved.get(h.id);
      if (s) Object.assign(h, {
        x: s.x ?? h.x, y: s.y ?? h.y,
        mode: s.mode || 'grazing',
        targetX: s.targetX ?? h.targetX, targetY: s.targetY ?? h.targetY,
        nextMoveAt: s.nextMoveAt || Date.now(),
        updatedAt: s.updatedAt || Date.now(),
        // 生命周期字段持久化（绝群/种群数/年龄结构重启后保持）
        count: s.count ?? h.count,
        capacity: s.capacity ?? h.capacity,
        ages: s.ages ? { ...s.ages } : h.ages,
        accum: s.accum ? { ...s.accum } : h.accum,
        young: s.young ?? 0,
        status: s.status || 'stable',
        lifeCheckedAt: s.lifeCheckedAt || Date.now(),
        stressedUntil: s.stressedUntil || 0,
        goneAt: s.goneAt || 0,
        lastBirthAt: s.lastBirthAt || 0,
        lastDeathAt: s.lastDeathAt || 0,
        // 危险记忆持久化（重启后象群仍记得哪里折过同伴）
        memory: s.memory ? {
          dangers: Array.isArray(s.memory.dangers)
            ? s.memory.dangers.map(d => ({ x: d.x, y: d.y, weight: d.weight || 1, lastSeenAt: d.lastSeenAt || 0, permanent: !!d.permanent }))
            : [],
          abandonedWater: s.memory.abandonedWater || null,
          abandonedWaterAt: s.memory.abandonedWaterAt || 0,
          holdUntil: 0,          // 瞬态：拒绝前进的驻足截止，重启即清
          lastRefusalAt: 0       // 瞬态：拒绝广播节流
        } : h.memory
      });
      // 兽道按 mapId 确定性重算（与存档位置无关），并清掉瞬态索引；
      // 已"永久放弃"的水源（记险点附近）不再入选
      if (h.kind === 'mammoth') assignCircuit(h, h.memory);
    }
    // 离线补算：长时间停机后兽群已换过若干处草场
    catchUp(Date.now());
    console.log('[fauna] 兽群位置已恢复并补算离线游荡');
  } catch (e) {
    console.error('[fauna] 恢复失败：', e.message);
  }
}

// ============ 移动 ============
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

/** 季节偏移（真实月份）：冬季（11-3月）游荡中心向北（y-），夏季（5-9月）向南（y+） */
function seasonalOffsetY(now = Date.now()) {
  const m = new Date(now).getMonth() + 1; // 1-12
  if (m >= 11 || m <= 3) return -40;      // 冬：北去
  if (m >= 5 && m <= 9) return 40;        // 夏：南移
  return 0;                               // 4/10 过渡
}

function grazeTarget(h, now = Date.now()) {
  const mem = h.memory;
  let t = null;
  for (let i = 0; i < 8; i++) {
    const ang = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * KINDS[h.kind].roamRadius;
    const seasonY = h.kind === 'mammoth' ? seasonalOffsetY() : 0;
    t = {
      x: clamp(h.homeX + Math.cos(ang) * r, MARGIN, WORLD_W - MARGIN),
      y: clamp(h.homeY + seasonY + Math.sin(ang) * r, MARGIN, WORLD_H - MARGIN)
    };
    // 危险记忆避让：目标点落在记险范围里 → 重掷（找不到干净点就用最后一次的）
    if (!mem || !mem.dangers || !mem.dangers.length) break;
    if (!mem.dangers.some(dg => dangerActive(h, dg, now) &&
      explore.distancePx(t.x, t.y, dg.x, dg.y) < (dg.weight >= 2 ? DANGER_RADIUS_STRONG : DANGER_RADIUS))) break;
  }
  return t;
}

function migrateTarget(h) {
  // 猛犸逃亡性迁徙：奔赴南境随机点
  return {
    x: MARGIN + Math.random() * (WORLD_W - MARGIN * 2),
    y: 340 + Math.random() * (WORLD_H - 350)
  };
}

// ============ 兽道与饮水规律（猛犸每日固定水道）============
// 规范阶段 0：象群"每日何时、沿哪条固定兽道、到哪处水源饮水"。
// 兽道是真实存在于世界里的折线（夜宿地 → 若干转弯点 → 水源）；
// 玩家通过「勘察兽道」多次观测、跨两个昼夜确认后，才会把转弯点写进自己的私有经验地图。
// 陷阱卡在真实转弯处 → 落坑概率提升（见 checkPitCollisions）。
// 所有拐点的生成都按 herd.mapId 确定性算出，重启后不变（已确认的玩家知识仍对得上）。
function srand(s) {
  const x = Math.sin(s * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/** 为某群猛犸推算兽道：最近水源 + 1~2 个确定性转弯点 */
function computeCircuit(h) {
  const water = h.circuitWater;
  if (!water) return null;
  const dx = water.x - h.homeX, dy = water.y - h.homeY;
  const len = Math.hypot(dx, dy) || 1;
  const pxu = -dy / len, pyu = dx / len;     // 垂直于"夜宿地→水源"的单位向量
  const seed = (h.mapId || 1) * 0.137 + 7;
  const bendsN = 1 + Math.floor(srand(seed) * 2);  // 1 或 2 个转弯
  const wps = [];
  for (let i = 0; i < bendsN; i++) {
    const t = (i + 1) / (bendsN + 1);
    const off = (srand(seed + i * 3.3 + 1) - 0.5) * 2 * Math.min(70, len * 0.45);
    wps.push({
      x: Math.round(clamp(h.homeX + dx * t + pxu * off, MARGIN, WORLD_W - MARGIN)),
      y: Math.round(clamp(h.homeY + dy * t + pyu * off, MARGIN, WORLD_H - MARGIN))
    });
  }
  const trail = [
    { x: Math.round(h.homeX), y: Math.round(h.homeY) },
    ...wps,
    { x: Math.round(water.x), y: Math.round(water.y) }
  ];
  return {
    roost: { x: Math.round(h.homeX), y: Math.round(h.homeY) },
    water: { x: Math.round(water.x), y: Math.round(water.y) },
    wps,
    bends: wps.slice(),
    trail
  };
}

/** 给兽群挂上兽道（取最近水源；memory 中永久记险点 30px 内的水源不再入选）；非猛犸跳过 */
function assignCircuit(h, memory = null) {
  if (h.kind !== 'mammoth') return;
  const perma = ((memory && memory.dangers) || []).filter(d => (d.weight >= 2 || d.permanent));
  let water = null, bestD = Infinity;
  for (const s of state.springs) {
    if (perma.some(dg => explore.distancePx(s.x, s.y, dg.x, dg.y) <= 30)) continue; // 记成险地的水源不再走
    const d = Math.hypot(s.x - h.homeX, s.y - h.homeY);
    if (d < bestD) { bestD = d; water = s; }
  }
  h.circuitWater = water || null;
  h.circuit = water ? computeCircuit(h) : null;
  h.circuitIdx = 0;
  h.circuitTravel = false;
  return !!water; // 是否换到了新水源（弃水换道文案分支用）
}

/**
 * 兽道日程：按真实小时决定猛犸此刻在干嘛
 * 夜里(20–5) 在夜宿地歇脚；黎明(5–8) 沿兽道去水源；白天(8–17) 在水边饮水游荡；黄昏(17–20) 沿兽道回夜宿地
 * @returns {{points:Array, travel:boolean, anchor:{x,y}}}
 */
function legPoints(c, hr) {
  if (hr >= 20 || hr < 5) return { points: [], travel: false, anchor: c.roost };
  if (hr >= 5 && hr < 8) return { points: [c.roost, ...c.wps, c.water], travel: true, anchor: c.water };
  if (hr >= 8 && hr < 17) return { points: [], travel: false, anchor: c.water };
  return { points: [c.water, ...c.wps.slice().reverse(), c.roost], travel: true, anchor: c.roost };
}

/** 锚点附近游荡（歇脚/饮水腿用）；带危险记忆避让 */
function grazeNear(h, anchor, rngPx, now = Date.now()) {
  const mem = h.memory;
  let t = null;
  for (let i = 0; i < 8; i++) {
    const ang = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * rngPx;
    t = {
      x: clamp(anchor.x + Math.cos(ang) * r, MARGIN, WORLD_W - MARGIN),
      y: clamp(anchor.y + Math.sin(ang) * r, MARGIN, WORLD_H - MARGIN)
    };
    if (!mem || !mem.dangers || !mem.dangers.length) break;
    if (!mem.dangers.some(dg => dangerActive(h, dg, now) &&
      explore.distancePx(t.x, t.y, dg.x, dg.y) < (dg.weight >= 2 ? DANGER_RADIUS_STRONG : DANGER_RADIUS))) break;
  }
  return t;
}

// ============ 危险记忆（docs/trap-reuse-and-mammoth-memory.md §三）============
// 只有"亲眼目睹/亲身掉入陷阱"才记录危险（trapFromHerd 落坑即记录——全群目睹）。
// 猛犸：weight1 两天记险绕行；同地反复损失 weight≥2 → 永久记险 + 放弃该处饮水地（换道）。
// 鹿群等低记忆动物：七日即忘。老年母象是经验载体——老象死亡丢失最旧一段记忆。
const DANGER_RADIUS        = 25;  // 记险避让半径（weight1，≈125m）
const DANGER_RADIUS_STRONG = 40;  // 永久记险避让半径（weight≥2，≈200m）
const MEMORY_CAP           = 12;  // 每群最多记住的危险点数（超限淘汰最旧）
const REFUSAL_NOTICE_GAP   = 12 * 3600 * 1000; // "拒绝前进"广播节流

/** 危险记忆是否仍活跃 */
function dangerActive(h, dg, now = Date.now()) {
  if (!hasDangerMemory(h.kind)) return false;   // 无记忆物种（披毛犀）：危险点永不活跃
  if (h.kind === 'mammoth') {
    if (dg.weight >= 2 || dg.permanent) return true;                  // 永久记险
    return now - dg.lastSeenAt < 2 * 24 * 3600 * 1000;                // 短期：两天
  }
  return now - dg.lastSeenAt < 7 * 24 * 3600 * 1000;                  // 鹿群：七日即忘
}

/** 该点是否踩进活跃记险范围 → 返回命中的危险点或 null（仅高智商猛犸会"拒绝前进"） */
function dangerRefusal(h, pt, now = Date.now()) {
  // 只有猛犸会"拒绝前进"：鹿群只记险不拒行；披毛犀无危险记忆（落此行下方的 null）
  if (h.kind !== 'mammoth') return null;
  const mem = h.memory;
  if (!mem || !mem.dangers || !mem.dangers.length) return null;
  for (const dg of mem.dangers) {
    if (!dangerActive(h, dg, now)) continue;
    const r = (dg.weight >= 2 || dg.permanent) ? DANGER_RADIUS_STRONG : DANGER_RADIUS;
    if (explore.distancePx(pt.x, pt.y, dg.x, dg.y) < r) return dg;
  }
  return null;
}

/** 记录一次"亲眼目睹的危险"（落坑即全群目睹；同点 15px 内合并加重量） */
function recordDanger(h, x, y, now = Date.now()) {
  if (!h || h.status === 'gone') return;
  if (!hasDangerMemory(h.kind)) return;   // 无记忆物种（披毛犀）：落坑也不记，下次还踩
  if (!h.memory) h.memory = { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 };
  const mem = h.memory;
  mem.dangers = mem.dangers || [];
  let dg = mem.dangers.find(d => explore.distancePx(x, y, d.x, d.y) <= 15);
  let firstTime = false;
  if (dg) {
    dg.weight = (dg.weight || 1) + 1;
    dg.lastSeenAt = now;
  } else {
    firstTime = true;
    dg = { x: Math.round(x), y: Math.round(y), weight: 1, lastSeenAt: now, permanent: false };
    mem.dangers.push(dg);
    if (mem.dangers.length > MEMORY_CAP) {
      mem.dangers.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
      mem.dangers.shift();
    }
  }
  if (h.kind === 'mammoth') {
    if (dg.weight >= 2 && !dg.permanent) {
      // 同一区域多次损失同伴 → 永久放弃这片饮水地、改变迁徙路线（换道）
      dg.permanent = true;
      abandonWaterFor(h, dg);
    } else if (firstTime) {
      state.pendingNotices.push({
        type: 'herd_memory',
        text: `【荒原】${h.name}在那片洼地折了同伴——领头的母象掉转头，领着群远远绕开了那处地方。`,
        ts: now
      });
    }
  }
  save();
}

/** 永久记险 → 换兽道：跳过记险点附近的水源，取下一处最近水源 */
function abandonWaterFor(h, dg) {
  const mem = h.memory;
  mem.abandonedWater = { x: Math.round(dg.x), y: Math.round(dg.y) };
  mem.abandonedWaterAt = Date.now();
  mem.holdUntil = 0; // 换道即解除驻足
  const ok = assignCircuit(h, mem);
  state.pendingNotices.push({
    type: 'herd_memory',
    text: ok
      ? `【荒原】${h.name}又一次在那片洼地失了同伴——领头的母象调转头，再不肯走那条去水的老路。它们换了路线。`
      : `【荒原】${h.name}又一次在那片洼地失了同伴——四周的水源都被它们记成了险地，这群象徘徊着，不知该往哪里去。`,
    ts: Date.now()
  });
}

/** 老象死亡 → 丢失最旧一段群体记忆（母象是经验载体） */
function dropOldestDanger(h) {
  if (!h.memory || !h.memory.dangers || !h.memory.dangers.length) return;
  h.memory.dangers.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
  const lost = h.memory.dangers.shift();
  // 被遗忘的永久险地一并解除"永久"（忘光了就敢再来了）
  if (lost && lost.permanent) {
    lost.permanent = false; lost.weight = 1;
    if (h.memory.abandonedWater && explore.distancePx(lost.x, lost.y, h.memory.abandonedWater.x, h.memory.abandonedWater.y) <= 15) {
      h.memory.abandonedWater = null; h.memory.abandonedWaterAt = 0;
    }
  }
}

/** "拒绝前进"广播（节流）：领头母象嗅出扰动痕迹，不肯带群走向险地 */
function maybeRefusalNotice(h, now) {
  const mem = h.memory;
  if (!mem || now - (mem.lastRefusalAt || 0) < REFUSAL_NOTICE_GAP) return;
  mem.lastRefusalAt = now;
  state.pendingNotices.push({
    type: 'herd_refusal',
    text: `【荒原】${h.name}在去饮水的老路上停住了——领头的母象嗅着地面，长鼻悬在半空，就是不肯再往前走。象群在原地站成了一圈。`,
    ts: now
  });
}

/** 每个 tick 调用：在 grazing 且非 rescuing 时接管目标点 */
function applyCircuit(h, now) {
  const hr = new Date(now).getHours();
  const lp = legPoints(h.circuit, hr);
  if (lp.travel) {
    h.circuitTravel = true;
    if (h.circuitIdx == null || h.circuitIdx >= lp.points.length) h.circuitIdx = 0;
    const wp = lp.points[h.circuitIdx];
    // 危险记忆：下一站落在记险范围里 → 拒绝前进，原地驻足（不推进 index，记忆淡了再走）
    if (dangerRefusal(h, wp, now)) {
      if (!h.memory) h.memory = { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 };
      h.memory.holdUntil = now + 60 * 60 * 1000;
      h.targetX = Math.round(h.x); h.targetY = Math.round(h.y);
      h.nextMoveAt = now + 60 * 60 * 1000;
      maybeRefusalNotice(h, now);
      return;
    }
    h.targetX = wp.x; h.targetY = wp.y;
    h.nextMoveAt = now + 12 * 60 * 1000;   // 行进腿期间不随机换点
  } else {
    h.circuitTravel = false;
    const near = explore.distancePx(h.x, h.y, lp.anchor.x, lp.anchor.y) < 50;
    if (now >= (h.nextMoveAt || 0) || !near) {
      const t = grazeNear(h, lp.anchor, 36, now);
      h.targetX = t.x; h.targetY = t.y;
      h.nextMoveAt = now + grazingWait();
    }
  }
}

/** 行进腿抵达一个路点 → 推进到下一段；到终点则停下歇脚/饮水 */
function advanceCircuit(h, now) {
  const hr = new Date(now).getHours();
  const lp = legPoints(h.circuit, hr);
  h.circuitIdx = (h.circuitIdx || 0) + 1;
  if (h.circuitIdx >= lp.points.length) {
    h.circuitTravel = false;
    h.circuitIdx = 0;
    const t = grazeNear(h, lp.anchor, 36, now);
    h.targetX = t.x; h.targetY = t.y;
    h.nextMoveAt = now + grazingWait();
  } else {
    const wp = lp.points[h.circuitIdx];
    h.targetX = wp.x; h.targetY = wp.y;
    h.nextMoveAt = now + 12 * 60 * 1000;
  }
}

/** 取某群猛犸的兽道信息（确认玩家知识时用） */
function circuitInfo(herdId) {
  const h = state.herds.find(x => x.id === herdId);
  if (!h || !h.circuit) return null;
  return h.circuit;
}

/** 判断一个坑位是否落在已确认兽道的转弯处 / 兽道上（知识门控：只认玩家私有记录） */
function beastTrailMatch(bends, trail, x, y) {
  let onTrailBend = false, onTrail = false;
  for (const b of (bends || [])) {
    if (explore.distancePx(x, y, b.x, b.y) <= BEASTTRAIL_PX.bend) { onTrailBend = true; break; }
  }
  if (!onTrailBend && Array.isArray(trail) && trail.length >= 2) {
    for (let i = 0; i < trail.length - 1; i++) {
      if (explore.pointToSegmentDistance(x, y, trail[i].x, trail[i].y, trail[i + 1].x, trail[i + 1].y) <= BEASTTRAIL_PX.trail) {
        onTrail = true; break;
      }
    }
  }
  return { onTrailBend, onTrail };
}

// ============ 象群生命周期（种群随季节生灭）============
// 起步版：猛犸象群有真实人口 count，按季节推演（春生冬死），
// 被狩猎压力（生态情绪 fleeing/resisting，或刚猎杀后的应激期）抑制出生、抬升死亡；
// count 跌破阈值逐级进入 stressed→dwindling→gone（灭绝）。玩家永不看到数字，只有叙事。
function seasonOf(now) {
  const m = new Date(now).getMonth() + 1;
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 10) return 'autumn';
  return 'winter';
}

function isHerdStressed(h, stepDate) {
  if ((h.stressedUntil || 0) > stepDate) return true;
  const mood = ecology.getMood();
  return mood === 'fleeing' || mood === 'resisting';
}

function agesTotal(ages) {
  // ages 现在是 { female: {calf:0,...}, male: {calf:0,...} } 或旧扁平结构（兼容）
  if (ages.female !== undefined || ages.male !== undefined) {
    let s = 0;
    for (const sex of ['female', 'male'])
      for (const b of AGE_BANDS)
        s += (ages[sex] && ages[sex][b]) || 0;
    return s;
  }
  return AGE_BANDS.reduce((s, b) => s + (ages[b] || 0), 0);
}

/** 可繁殖个体：仅雌性的青年+成年（考古：只有雌性繁殖；雄性独居漫游、不参与群内育幼） */
function breedersOf(h) {
  const a = h.ages || {};
  if (a.female !== undefined) {
    return BREEDER_BANDS.reduce((s, b) => s + ((a.female && a.female[b]) || 0), 0);
  }
  // 兼容旧扁平结构（升级时自动修复）
  return BREEDER_BANDS.reduce((s, b) => s + (a[b] || 0), 0);
}

// 年龄断层：还有头数、但已无可繁殖个体 → 这一群续不下去（只剩老弱与幼崽）
function structureBroken(h) { return h.count > 0 && breedersOf(h) === 0; }

/** 按稳定比例把 count 摊到各年龄段 → 再按 AGE_SEX_RATIO 分到雌雄
 *  ages 结构：{ female: {calf:0, juvenile:0, adolescent:0, adult:0, elder:0},
 *              male:   {calf:0, juvenile:0, adolescent:0, adult:0, elder:0} } */
function initAges(count) {
  // 1) 先按年龄权重摊 count（与旧版同）
  const flat = { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 0 };
  let left = Math.max(0, count | 0);
  const total = 12;
  for (const b of ['adult', 'calf', 'juvenile', 'adolescent', 'elder']) {
    const want = Math.round((count | 0) * AGE_WEIGHTS[b] / total);
    const take = Math.min(left, want);
    flat[b] = take; left -= take;
  }
  if (left > 0) flat.adult += left;

  // 2) 按性别比例分到 female / male
  const ages = { female: {}, male: {} };
  for (const b of AGE_BANDS) {
    const n = flat[b] || 0;
    const femaleCount = Math.round(n * AGE_SEX_RATIO[b]);
    ages.female[b] = Math.max(0, Math.min(n, femaleCount));
    ages.male[b] = n - ages.female[b];
  }
  return ages;
}

/** 旧扁平结构 → 新嵌套结构（升级时调用一次） */
function migrateAges(oldAges) {
  if (!oldAges || oldAges.female !== undefined) return oldAges;  // 已经是新结构或空
  // 按 count = agesTotal(oldAges) 走 initAges 重新生成（性别分配会略有不同，但稳定后没问题）
  return initAges(agesTotal(oldAges));
}

function deriveStatus(h) {
  if (h.count <= 0) return 'gone';
  if (structureBroken(h)) return 'dwindling';   // 断层：即便还有头数也算续不下去
  if (h.count >= HERD_THRIVING) return 'thriving';
  if (h.count >= HERD_STABLE) return 'stable';
  if (h.count >= HERD_STRESSED) return 'stressed';
  return 'dwindling';
}

/**
 * **近期**狩猎强度（Lotka-Volterra 里的 H）：按半衰期指数衰减到指定时刻。
 * 与 `pressure.human`（只增不减的累计量，供编年史 / 灭绝归因用）严格区分。
 * 实现要点：衰减是**按 elapsed 闭式求值**的，所以调用顺序无关——离线补算先算哪群象都一样。
 * @param {number} asOf 求值时刻（Date.now() 戳）
 */
function recentHuntingPressure(asOf) {
  const p = state.global?.pressure;
  if (!p) return 0;
  const val = p.recentHuman || 0;
  const last = p.humanAt || 0;
  if (!last) return val;
  const halfLifeMs = (CONFIG.config.extinction.lv.halfLifeDays || 30) * 24 * 3600 * 1000;
  const elapsed = Math.max(0, (typeof asOf === 'number' ? asOf : Date.now()) - last);
  return val * Math.pow(0.5, elapsed / halfLifeMs);
}

/** 往近期狩猎强度里加一次猎杀（先把旧值衰减到此刻，再叠加） */
function addHuntingPressure(amount, asOf) {
  const p = state.global.pressure;
  const t = (typeof asOf === 'number') ? asOf : Date.now();
  p.recentHuman = recentHuntingPressure(t) + amount;
  p.humanAt = t;
  return p.recentHuman;
}

/** 记录一次象群灭绝。
 *  @param {object} h 象群
 *  @param {number} [now] 灭绝时刻（**必须可注入**——离线补算走模拟时钟，
 *        裸 Date.now() 会把灭绝时间写成"现在"，编年史与归因的时间线就错了） */
function recordExtinction(h, now) {
  const at = (typeof now === 'number') ? now : Date.now();
  console.log(`[fauna] 象群「${h.name}」已灭绝（最后见于 ${new Date(h.goneAt || at).toISOString()}）`);
  // 社会后果：全服广播（把"象群被猎尽"变成公开的世界事件，不点名——无组队面板、靠社会约束）
  state.pendingNotices.push({
    type: 'herd_extinct',
    text: `【荒原】${h.name}的蹄印再没有更新——这一群象，从草场上消失了。`,
    ts: at
  });

  // —— P1 Level C：灭绝归因 ——
  // 只有**全部猛犸群都 gone** 时才生成（鹿群/deer 不算，它们不是这个物种灭绝事件的一部分）
  const anyAlive = state.herds.some(x => x.kind === 'mammoth' && x.status !== 'gone');
  if (!anyAlive) {
    state.global.extinctAt = h.goneAt || at;
    const human = state.global.pressure.human || 0;
    const climate = state.global.pressure.climate || 0;
    const total = human + climate;
    if (total > 0) {
      // 归因百分比，四舍五入
      const humanPct = Math.round(human / total * 100);
      state.global.extinctAttribution = { human: humanPct, climate: 100 - humanPct };
    } else {
      // pressure 都是 0？那就各 50（兜底，不太可能出现）
      state.global.extinctAttribution = { human: 50, climate: 50 };
    }
    // 一条最终的大 notice（无数值化，只给叙事）
    const humanP = state.global.extinctAttribution.human;
    const humanVerdict = humanP >= 70 ? '多半是因为人的猎火太盛'
                      : humanP >= 40 ? '一半是因为人，一半是天越来越热'
                      : humanP >= 20 ? '更多是天越来越热，但人的追猎推了最后一把'
                      : '主要是天越来越热，像是很久很久以前那样';
    state.pendingNotices.push({
      type: 'world_event',
      text: `【全服】荒原上的最后一群猛犸也消失了。它们的骨头散在草场上，${humanVerdict}。`,
      ts: Date.now(),
      attribution: state.global.extinctAttribution,  // 挂 metadata，但 notice 文案无数字
    });

    // —— Level D-1: 编年史归档 ——
    if (chronicle && typeof chronicle.recordWorldEvent === 'function') {
      try {
        chronicle.recordWorldEvent({
          type: 'mammoth_extinct',
          text: `最后一群猛犸也消失了。它们的骨头散在草场上，${humanVerdict}。`,
          ts: state.global.extinctAt,
          meta: { attribution: state.global.extinctAttribution },
        });
      } catch (err) {
        console.warn(`[fauna] chronicle 归档失败：${err.message}`);
      }
    }
  }
}

/** 推演一个"月步"：老化升档 + 老象寿终 + 春季繁殖（仅可育个体，受承载力约束）
 *  同时执行 K-选择恢复曲线：种群密度下降时繁殖非线性崩溃 */
function evaluateLifecycleStep(h, stepDate) {
  const season = seasonOf(stepDate);
  const stressed = isHerdStressed(h, stepDate);
  const vari = 0.7 + Math.random() * 0.6;   // 单步随机浮动 ±

  // 兼容升级：旧扁平结构 → 新嵌套结构（一次性迁移）
  if (!h.ages) h.ages = initAges(h.count);
  else if (h.ages.female === undefined && h.ages.male === undefined)
    h.ages = migrateAges(h.ages);

  if (!h.accum) h.accum = {};
  if (!h.accum.sex) h.accum.sex = { female: {}, male: {} };  // 分性别累积器

  const K = h.capacity || HERD_CAPACITY.mammoth;
  const density = Math.max(0, Math.min(1, 1 - h.count / K));  // 1=满载 → 0=几乎没了（繁殖 rate 用）
  const popDensity = Math.max(0, Math.min(1, h.count / K));   // 实际种群密度（K-选择用）

  // —— A2: K-选择恢复曲线（基于考古 T1 + Wrangel 岛 F6）——
  // 实际种群密度 popDensity 越低，恢复能力越差：
  // popDensity < 0.2 → 繁殖趋近 0（只剩 10%）
  // popDensity < 0.1 → 连续 3 个月 → irrecoverable=true（即使停止狩猎也恢复不了）
  // 参考：猛犸是极端 K-选择（22 月怀孕、一胎一崽），种群结构一旦被破坏就无法恢复
  if (popDensity < 0.1) {
    h.accum.kSelection = (h.accum.kSelection || 0) + 1;
    if (h.accum.kSelection >= 3) h.irrecoverable = true;  // 连续 3 个月极低密度 → 标记不可恢复
  } else {
    h.accum.kSelection = 0;
    // popDensity 回到 0.2 以上 → 解除 irrecoverable（Wrangel 岛 8 头恢复案例）
    if (popDensity >= 0.2) h.irrecoverable = false;
  }

  // 1) 自然老化：各年龄段按 1/带宽 逐月升档（幼→少→青→成→老）
  // 分性别分别老化
  for (const sex of ['female', 'male']) {
    for (let i = 0; i < AGE_BANDS.length - 1; i++) {
      const b = AGE_BANDS[i], next = AGE_BANDS[i + 1];
      const n = h.ages[sex][b] || 0;
      if (n <= 0) continue;
      if (!h.accum.sex[sex]) h.accum.sex[sex] = {};
      h.accum.sex[sex][b] = (h.accum.sex[sex][b] || 0) + n / AGE_BAND_MONTHS[b];
      const mv = Math.floor(h.accum.sex[sex][b]);
      if (mv > 0) {
        h.accum.sex[sex][b] -= mv;
        h.ages[sex][b] -= mv;
        h.ages[sex][next] += mv;
      }
    }
  }

  // 2) 自然死亡：老象寿终（无天敌 → 主要死因）；失去母象时幼崽失哺饿毙
  let deaths = 0;
  const elderMort = stressed ? ELDER_MORT.stressed : ELDER_MORT.calm;

  // 老象死亡（分性别累积）
  for (const sex of ['female', 'male']) {
    const elderN = h.ages[sex].elder || 0;
    if (!h.accum.sex[sex]) h.accum.sex[sex] = {};
    h.accum.sex[sex].death = (h.accum.sex[sex].death || 0) + elderN * elderMort;
    const ddSex = Math.floor(h.accum.sex[sex].death);
    if (ddSex > 0) {
      h.accum.sex[sex].death -= ddSex;
      h.ages[sex].elder = Math.max(0, h.ages[sex].elder - ddSex);
      deaths += ddSex;
    }
  }

  // 失去母象（female.adult = 0）时幼崽饿毙（考古：母象是经验载体、带幼崽，没母象幼崽活不下去）
  const femaleAdults = h.ages.female.adult || 0;
  const totalCalves = (h.ages.female.calf || 0) + (h.ages.male.calf || 0);
  if (femaleAdults === 0 && totalCalves > 0) {
    const lost = Math.max(1, Math.round(totalCalves * 0.25));
    // 按比例从 female/male calf 里扣
    const femaleLost = Math.round(lost * AGE_SEX_RATIO.calf);
    const maleLost = lost - femaleLost;
    h.ages.female.calf = Math.max(0, (h.ages.female.calf || 0) - femaleLost);
    h.ages.male.calf = Math.max(0, (h.ages.male.calf || 0) - maleLost);
    deaths += lost;
  }

  // 3) 春季繁殖：仅雌性青年+成年可育（breedersOf 已改）
  // K-选择曲线：density < 0.2 → 繁殖趋近 0；irrecoverable → 繁殖 = 0
  if (season === 'spring' && !h.irrecoverable) {
    const breeders = breedersOf(h);
    if (breeders > 0) {
      let rateMultiplier = 1.0;
      // K-选择曲线：实际种群密度 popDensity 低时繁殖非线性崩溃
      if (popDensity < 0.2) rateMultiplier = Math.max(0.01, popDensity / 0.2 * 0.1);  // 繁殖趋近 0
      else if (popDensity < 0.3) rateMultiplier = 0.3;

      // —— R2: Lotka-Volterra 捕食者-猎物耦合（人类=捕食者，猛犸=猎物）——
      // 核心方程：dP/dt = r·P - α·P·H  → 繁殖率乘 (1 - α·humanImpact)
      // 【为什么用 recentHuman 而不是 pressure.human】后者是**只增不减的累计量**
      //   （只在 onHerdLoss 里 +=，全仓无衰减），拿它当"当前狩猎强度"会让繁殖压制永久锁死：
      //   停猎多久都不恢复，与 D1（灭绝速度由**当前**强度决定）/ D2（≤8 头可恢复）直接冲突。
      //   ⇒ recentHuman 是按半衰期衰减的近期强度（见 recentHuntingPressure），停猎即回落。
      const lv = CONFIG.config.extinction.lv;
      const humanImpact = Math.min(1, recentHuntingPressure(stepDate) / lv.saturation);
      const lvMul = 1 - lv.alpha * humanImpact;  // 强度 0 → 1.0（无影响）；满值 → 0.6（降 40%）
      rateMultiplier *= Math.max(0, lvMul);      // 夹到 >= 0

      const baseRate = (stressed ? HERD_BIRTH_RATE.stressed : HERD_BIRTH_RATE.calm) * 2 * density;
      const rate = baseRate * rateMultiplier * vari;
      h.accum.birth = (h.accum.birth || 0) + breeders * rate;
      const bb = Math.floor(h.accum.birth);
      if (bb > 0) {
        h.accum.birth -= bb;
        // 幼崽按 50/50 分配性别（出生时 1:1，符合生物学）
        const femaleCalf = Math.round(bb * AGE_SEX_RATIO.calf);
        h.ages.female.calf += femaleCalf;
        h.ages.male.calf += bb - femaleCalf;
        h.lastBirthAt = stepDate;
      }
    }
  }
  if (deaths > 0) h.lastDeathAt = stepDate;
  // 老象寿终 → 丢失最旧一段群体记忆（母象是经验载体，docs/trap-reuse-and-mammoth-memory.md §三）
  if (deaths > 0) dropOldestDanger(h);
  // 自然死亡 → 在象群当前位置留一具尸体（现代人的"拾荒"对象；一步最多记一具，避免世界堆满）
  if (deaths > 0) {
    const dc = [
      '一头老象倒在草场上，牙口磨尽，是寿终的样子',
      '一头年迈的母象再没能跟上队伍，倒在半道'
    ];
    state.naturalDeaths.push({
      kind: 'mammoth',
      x: Math.round(h.x + (Math.random() - 0.5) * 30),
      y: Math.round(h.y + (Math.random() - 0.5) * 30),
      desc: dc[Math.floor(Math.random() * dc.length)],
      herdId: h.id,
      at: stepDate
    });
    if (state.naturalDeaths.length > 20) state.naturalDeaths.shift();
  }

  h.count = agesTotal(h.ages);
  const prev = h.status;
  h.status = deriveStatus(h);
  if (h.status === 'gone' && prev !== 'gone') { h.goneAt = stepDate; recordExtinction(h, stepDate); }

  // —— P1 Level C：累加全局气候压力 ——
  // 气候对种群的压力 = (1 - 当前栖息地收缩度) × (1 - 种群密度) × 月数权重
  // 即：栖息地越收缩 + 种群越稀疏 → 气候压力越大
  try {
    const grasslandRatio = ecology.grasslandRatio(stepDate);
    const climateContribution = (1 - grasslandRatio) * (1 - popDensity);
    state.global.pressure.climate += climateContribution;
  } catch (e) { /* ecology 可能还没初始化，跳过 */ }
}

/** 依赖期窗口内（lastBirthAt 距今 < CALF_WINDOW_MS）视为"群里有新生崽"，驱动叙事 */
function herdHasCalves(h, now) {
  return !!(h.lastBirthAt && now - h.lastBirthAt < CALF_WINDOW_MS);
}

/** 每 tick 调用：按真实流逝时间推进若干"月步"（离线补算自然发生，最多 TICK_GUARD 步） */
function tickLifecycle(h, now) {
  if (h.kind !== 'mammoth') return;
  if (h.status === 'gone') return;
  if (h.goneAt) { h.status = 'gone'; return; }
  if (h.lifeCheckedAt == null) h.lifeCheckedAt = now;
  // B: 栖息地收缩 → 每 tick 用当前草原比例重算承载量 K（动态 K）
  h.capacity = effectiveCapacity(h.kind, now);
  let guard = 0;
  while (now - h.lifeCheckedAt >= LIFECYCLE_STEP_MS && guard++ < TICK_GUARD) {
    h.lifeCheckedAt += LIFECYCLE_STEP_MS;
    evaluateLifecycleStep(h, h.lifeCheckedAt);
    if (h.status === 'gone') break;
  }
  if (guard >= TICK_GUARD) h.lifeCheckedAt = now; // 极端离线时长后只补算有限步，避免持续重算
}

/** 猎杀 → 从年龄结构里抽走个体
 *  @param {string} herdId
 *  @param {number} n — 猎杀数量
 *  @param {object} [opts]
 *  @param {'trap'|'primitive'|'target'} [opts.mode='trap']
 *    - 'trap'（默认，物理捕猎）：按 band 优先顺序，但每个 band 内**按 AGE_SEX_RATIO 比例**随机抽 female/male
 *      → 自然产生考古 70%♀ 比例（因为 female.adult 本来就多，陷阱困谁是谁）
 *    - 'primitive'（托管原始人）：band 顺序**反转为 calf→juvenile→...**（原始人好猎小象），性别同 trap
 *    - 'target'（玩家自选）：精确指定 { band, sex }
 *  @param {string} [opts.band] — target 模式下的目标年龄 band
 *  @param {'female'|'male'} [opts.sex] — target 模式下的目标性别
 *  @returns {object|null} { killed, breakdown: {female:{adult:2,...}, male:{...}} }
 */
function onHerdLoss(herdId, n = 1, opts = {}) {
  const h = state.herds.find(x => x.id === herdId);
  if (!h || h.kind !== 'mammoth' || h.status === 'gone') return null;
  if (!h.ages) h.ages = initAges(h.count);
  else if (h.ages.female === undefined) h.ages = migrateAges(h.ages);

  const mode = opts.mode || 'trap';
  const breakdown = { female: {}, male: {} };
  let killed = 0;

  if (mode === 'target' && opts.band && opts.sex) {
    // 精确目标：从指定 band + sex 里抽
    const avail = h.ages[opts.sex][opts.band] || 0;
    const take = Math.min(n, avail);
    h.ages[opts.sex][opts.band] -= take;
    breakdown[opts.sex][opts.band] = take;
    killed = take;
  } else {
    // trap / primitive：按 band 顺序遍历，每个 band 内按 sex 比例抽
    const bandOrder = mode === 'primitive'
      ? ['calf', 'juvenile', 'elder', 'adolescent', 'adult']  // 原始人好猎：幼→老→青→成
      : ['adult', 'adolescent', 'elder', 'juvenile', 'calf']; // 陷阱/正面：成→青→老→少→幼

    let left = n;
    const elderBefore = (h.ages.female.elder || 0) + (h.ages.male.elder || 0);

    for (const band of bandOrder) {
      if (left <= 0) break;
      const femaleAvail = h.ages.female[band] || 0;
      const maleAvail = h.ages.male[band] || 0;
      const bandTotal = femaleAvail + maleAvail;
      if (bandTotal <= 0) continue;

      // trap: 按 band 里的 female/male 比例抽（自然分布）
      // primitive: 同 trap（性别不影响"好猎"难度）
      let femaleTake = Math.min(femaleAvail, Math.round(left * femaleAvail / bandTotal));
      let maleTake = Math.min(maleAvail, Math.round(left * maleAvail / bandTotal));
      // 处理 round 误差，让总数刚好 = left
      const roundDiff = (femaleTake + maleTake) - Math.min(left, bandTotal);
      if (roundDiff > 0) {
        // 多了 → 从较大的那边减（修复 Level A 遗留 typo: femaleTake - x → femaleTake -= x）
        if (femaleTake >= maleTake) femaleTake -= Math.abs(roundDiff);
        else maleTake -= Math.abs(roundDiff);
      }

      h.ages.female[band] -= femaleTake;
      h.ages.male[band] -= maleTake;
      if (femaleTake > 0) breakdown.female[band] = femaleTake;
      if (maleTake > 0) breakdown.male[band] = maleTake;
      const takenThisBand = femaleTake + maleTake;
      left -= takenThisBand;
      killed += takenThisBand;
    }

    // 老象被猎杀 → 丢失最旧一段群体记忆
    const elderNow = (h.ages.female.elder || 0) + (h.ages.male.elder || 0);
    if (elderNow < elderBefore) dropOldestDanger(h);
  }

  // 灭绝时刻**必须走注入的时钟**（opts.now）——落持久层的裸 Date.now() 会让离线补算把
  // 灭绝时间写成"现在"，编年史的时间线就散了（既有约定见 .workbuddy/memory/MEMORY.md）。
  const extinctAtMs = (typeof opts.now === 'number') ? opts.now : Date.now();
  h.count = agesTotal(h.ages);
  const prev = h.status;
  h.status = deriveStatus(h);
  if (h.status === 'gone' && prev !== 'gone') { h.goneAt = extinctAtMs; recordExtinction(h, extinctAtMs); }

  // —— P1 Level C + D-3：累加全局人类狩猎压力（乘部落政策系数）——
  // mode 权重：target=1.5（正面猎成年雄象，杀得最狠）/ primitive=1.2（托管原始人好猎小象，破坏繁殖层）/ trap=1.0（默认）
  // D-3 tribePolicy.huntBoost：部落集体决定"今年停猎"→ 狩猎压力只计入 30%。默认 null → 1.0（不影响）
  if (killed > 0) {
    const modeWeight = mode === 'target' ? 1.5 : mode === 'primitive' ? 1.2 : 1.0;
    const tribeBoost = state.global.tribePolicy?.huntBoost ?? 1.0;
    const amount = killed * modeWeight * tribeBoost;
    state.global.pressure.human += amount;              // 累计量：编年史 / 灭绝归因
    addHuntingPressure(amount, opts.now);               // 近期强度：LV 捕食项（会衰减）
  }

  save();

  return { killed, breakdown, mode };
}

// ============ 外来迁徙象群刷新（Level B-2，D2/D4 定版）============

/** 构造一个与 loadFromMap 同构的猛犸群对象（迁徙象群用）。 */
function makeMigrationHerd(x, y, count, name, now) {
  return {
    id: 'herd_migr_' + now + '_' + Math.floor(Math.random() * 1e6),
    mapId: 0,
    kind: 'mammoth',
    name,
    sizeText: count >= 12 ? '十余头' : (count >= 8 ? '一小群' : '几头'),
    x, y, homeX: x, homeY: y,
    roamRadius: KINDS.mammoth.roamRadius,
    mode: 'grazing',
    targetX: x, targetY: y,
    nextMoveAt: now + Math.floor(Math.random() * 3600 * 1000),
    updatedAt: now,
    count,
    capacity: effectiveCapacity('mammoth', now),  // 动态 K（grasslandRatio 缩放）
    ages: initAges(count),
    accum: {},
    young: 0,
    status: 'stable',
    lifeCheckedAt: now,
    stressedUntil: 0,
    goneAt: 0,
    lastBirthAt: 0,
    lastDeathAt: 0,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
}

/**
 * 评估并刷新外来迁徙象群（南边/东边冰川方向涌入的"迁徙的象群"）。
 * 门控（D4）：netPlayerGrowth < peak × lowGrowthStopRatio → 跳过（净流入进低谷，地球承载力到头）。
 * 上限：猛犸群数达 maxHerds → 跳过。
 * 返回 { spawned, skipped }。
 */
function spawnMigrationHerds(now = Date.now()) {
  const cfg = (CONFIG.extinction && CONFIG.extinction.migration) || {};
  if (cfg.enabled === false) return { spawned: 0, skipped: 'disabled' };

  // D4 门控：净流入低于峰值一半 → 停止刷新外来象群
  const peak = ecology.peakPlayerGrowth();
  const growth = ecology.netPlayerGrowth(now);
  const lowRatio = (cfg.lowGrowthStopRatio != null) ? cfg.lowGrowthStopRatio : 0.5;
  if (peak > 0 && growth < peak * lowRatio) {
    return { spawned: 0, skipped: 'low-growth' };
  }

  // 上限：猛犸群数（含原生）达到 maxHerds 不再刷
  const mammoths = state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
  const maxHerds = (cfg.maxHerds != null) ? cfg.maxHerds : 8;
  let room = maxHerds - mammoths.length;
  if (room <= 0) return { spawned: 0, skipped: 'at-cap' };

  const edges = (cfg.edges && cfg.edges.length) ? cfg.edges : ['south', 'east'];
  const sizeMin = (cfg.sizeMin != null) ? cfg.sizeMin : 8;
  const sizeMax = (cfg.sizeMax != null) ? cfg.sizeMax : 18;
  const prefix = cfg.namePrefix || '迁徙';
  const perCheck = (cfg.perCheck != null) ? cfg.perCheck : 1;
  const ww = WORLD_W || 2400, wh = WORLD_H || 1488, m = MARGIN || 30;

  const toSpawn = Math.min(room, perCheck);
  let spawned = 0;
  for (let i = 0; i < toSpawn; i++) {
    const edge = edges[Math.floor(Math.random() * edges.length)];
    let x, y;
    if (edge === 'south') {
      x = m + Math.random() * (ww - 2 * m);
      y = wh - m - Math.random() * 40;
    } else { // east
      x = ww - m - Math.random() * 40;
      y = m + Math.random() * (wh - 2 * m);
    }
    const count = sizeMin + Math.floor(Math.random() * (sizeMax - sizeMin + 1));
    const h = makeMigrationHerd(x, y, count, prefix + '的象群', now);
    try { assignCircuit(h); } catch (e) { /* 兽道推算失败不影响生成 */ }
    state.herds.push(h);
    spawned++;
  }
  if (spawned > 0) {
    state.pendingNotices.push({
      type: 'herd_migration',
      text: '【荒原】远处的地平线上动了动——几头陌生的猛犸正从南方荒原的方向走来，像是被融化的冰川赶着，往这片草场聚拢。',
      ts: now
    });
    save();
  }
  return { spawned, skipped: null };
}

function stepToward(h, speedPxMin, dtMin) {
  const dx = h.targetX - h.x;
  const dy = h.targetY - h.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const step = speedPxMin * dtMin;
  if (dist <= step || dist === 0) {
    h.x = h.targetX;
    h.y = h.targetY;
    return true; // 抵达目标
  }
  h.x += dx / dist * step;
  h.y += dy / dist * step;
  return false;
}

/**
 * 推进所有兽群（每 60 秒一次，1:1 真实时间）
 * @param {number} now
 * @param {Array<{x:number,y:number}>} onlinePlayers - 在线玩家坐标（用于惊逃判定）
 */
function tick(now = Date.now(), onlinePlayers = []) {
  let changed = false;
  for (const h of state.herds) {
    const cfg = KINDS[h.kind];
    const dtMin = Math.min(5, Math.max(0, (now - (h.updatedAt || now)) / 60000));
    h.updatedAt = now;

    if (h.kind === 'deer') {
      // 玩家靠近 → 惊逃
      if (h.mode !== 'fleeing' && cfg.boltTrigger) {
        let near = null;
        let bestD = cfg.boltTrigger;
        for (const p of onlinePlayers) {
          if (p.online === false) continue; // 离线托管角色不在场，其落点坐标不惊扰兽群
          const d = explore.distancePx(h.x, h.y, p.x, p.y);
          if (d < bestD) { bestD = d; near = p; }
        }
        if (near) {
          const away = Math.atan2(h.y - near.y, h.x - near.x);
          const bolt = cfg.boltDistance[0] + Math.random() * (cfg.boltDistance[1] - cfg.boltDistance[0]);
          h.mode = 'fleeing';
          h.targetX = clamp(h.x + Math.cos(away) * bolt, MARGIN, WORLD_W - MARGIN);
          h.targetY = clamp(h.y + Math.sin(away) * bolt, MARGIN, WORLD_H - MARGIN);
          changed = true;
        }
      }
      const arrived = stepToward(h, h.mode === 'fleeing' ? cfg.boltSpeedPxMin : cfg.grazeSpeedPxMin, dtMin);
      if (arrived && h.mode === 'fleeing') {
        // 逃远后安顿：以落点为新的活动中心
        h.mode = 'grazing';
        h.homeX = h.x; h.homeY = h.y;
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      } else if (arrived || now >= h.nextMoveAt) {
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      }
    }

    if (h.kind === 'rhino') {
      // 玩家靠近 → 惊逃（与鹿同逻辑）；但披毛犀**没有危险记忆**，落坑后不记、不会绕开陷阱
      if (h.mode !== 'fleeing' && cfg.boltTrigger) {
        let near = null;
        let bestD = cfg.boltTrigger;
        for (const p of onlinePlayers) {
          if (p.online === false) continue; // 离线托管角色不在场，其落点坐标不惊扰兽群
          const d = explore.distancePx(h.x, h.y, p.x, p.y);
          if (d < bestD) { bestD = d; near = p; }
        }
        if (near) {
          const away = Math.atan2(h.y - near.y, h.x - near.x);
          const bolt = cfg.boltDistance[0] + Math.random() * (cfg.boltDistance[1] - cfg.boltDistance[0]);
          h.mode = 'fleeing';
          h.targetX = clamp(h.x + Math.cos(away) * bolt, MARGIN, WORLD_W - MARGIN);
          h.targetY = clamp(h.y + Math.sin(away) * bolt, MARGIN, WORLD_H - MARGIN);
          changed = true;
        }
      }
      const arrived = stepToward(h, h.mode === 'fleeing' ? cfg.boltSpeedPxMin : cfg.grazeSpeedPxMin, dtMin);
      if (arrived && h.mode === 'fleeing') {
        h.mode = 'grazing';
        h.homeX = h.x; h.homeY = h.y;
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      } else if (arrived || now >= h.nextMoveAt) {
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      }
    }

    if (h.kind === 'mammoth') {
      tickLifecycle(h, now);                 // 种群随季节生灭（离线补算在内）
      if (h.status === 'gone') continue;     // 绝群：不再游荡/惊逃/姿态
      const mood = ecology.getMood();

      // 生态情绪 → 迁徙（最高优先，覆盖兽道日程）
      if (mood === 'fleeing' && h.mode !== 'migrating') {
        h.mode = 'migrating';
        const t = migrateTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        changed = true;
      } else if (mood !== 'fleeing' && h.mode === 'migrating') {
        h.mode = 'grazing';
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      }

      // 救援行为：有被困同伴且未被驱离 → 向坑靠拢（覆盖兽道日程）
      if (h.mode !== 'migrating' && h.mode !== 'fleeing') {
        const rescueTarget = trapped.find(t =>
          !t.dead && !t.escaped && t.herdId === h.id && t.deterUntil <= now
        );
        if (rescueTarget) {
          const dist = explore.distancePx(h.x, h.y, rescueTarget.x, rescueTarget.y);
          if (dist > 12) {
            h.targetX = rescueTarget.x;
            h.targetY = rescueTarget.y;
            if (h.mode !== 'rescuing') {
              h.mode = 'rescuing';
              changed = true;
            }
          } else {
            if (h.mode !== 'rescuing') {
              h.mode = 'rescuing';
              changed = true;
            }
          }
        } else if (h.mode === 'rescuing') {
          h.mode = 'grazing';
          const t = grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
          h.nextMoveAt = now + grazingWait();
          changed = true;
        }
      }

      // 兽道饮水日程：仅在 grazing 且非 rescuing 时接管目标点
      if (h.circuit && h.mode === 'grazing') {
        applyCircuit(h, now);
      }

      const arrived = stepToward(h,
        h.mode === 'migrating' ? cfg.migrateSpeedPxMin :
        h.mode === 'rescuing' ? cfg.grazeSpeedPxMin * 1.2 : cfg.grazeSpeedPxMin,
        dtMin);
      if (arrived) {
        if (h.mode === 'migrating') {
          h.homeX = h.x; h.homeY = h.y;
          h.mode = ecology.getMood() === 'fleeing' ? 'migrating' : 'grazing';
          const t = h.mode === 'migrating' ? migrateTarget(h) : grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
        } else if (h.mode === 'rescuing') {
          // 抵达坑边 → 停留不动，救援进度由 tickTrapped 推进
        } else if (h.circuitTravel) {
          // 拒绝前进驻足期内：原地站定，不推进兽道（记忆淡了再走）
          if (((h.memory && h.memory.holdUntil) || 0) > now) {
            h.targetX = Math.round(h.x); h.targetY = Math.round(h.y);
          } else {
            advanceCircuit(h, now);   // 行进腿：推进到下一站 / 到终点歇脚
          }
        } else {
          const t = grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
          h.nextMoveAt = now + grazingWait();
        }
        changed = true;
      }
    }
  }
  // —— 外来迁徙象群刷新（Level B-2：每 intervalMin 评估一次，30 分钟节流）——
  const migCfg = (CONFIG.extinction && CONFIG.extinction.migration) || {};
  if (migCfg.enabled !== false) {
    const migInt = ((migCfg.intervalMin != null) ? migCfg.intervalMin : 30) * 60000;
    if (now - (state.lastMigrationAt || 0) >= migInt) {
      state.lastMigrationAt = now;
      try { spawnMigrationHerds(now); } catch (e) { /* 刷新失败不影响兽群游荡 */ }
    }
  }
  // 姿态层：象群如何评估站在面前的这个人（哨兵/火/人多 → 提高警戒；详见 docs/02-玩法设计/象群对人的反应-情绪阶梯.md）
  try { updateAwareness(now, onlinePlayers); } catch (e) { /* 姿态推进失败不影响兽群游荡 */ }
  if (changed) save();
}

function grazingWait() {
  const [a, b] = GRAZE_INTERVAL_MS;
  return (a + Math.random() * (b - a)) * 3600 * 1000;
}

/** 离线补算：跳过赶路过程，只按"换草场"次数重定位 */
function catchUp(now) {
  let changed = false;
  for (const h of state.herds) {
    let guard = 0;
    while (h.nextMoveAt && now >= h.nextMoveAt && guard++ < TICK_GUARD) {
      const t = h.kind === 'mammoth' && ecology.getMood() === 'fleeing' ? migrateTarget(h) : grazeTarget(h);
      h.x = t.x; h.y = t.y;
      h.targetX = t.x; h.targetY = t.y;
      h.homeX = (h.kind === 'deer' || h.kind === 'rhino') ? h.x : h.homeX;
      h.homeY = (h.kind === 'deer' || h.kind === 'rhino') ? h.y : h.homeY;
      h.nextMoveAt += grazingWait();
      changed = true;
    }
    if (h.mode === 'fleeing') h.mode = 'grazing'; // 离线已久，惊逃早已结束
    h.updatedAt = now;
  }
  if (changed) save();
}

// ============ 文字呈现 ============
function dirAndMeters(x, y, hx, hy) {
  const d = explore.distancePx(x, y, hx, hy);
  const angle = Math.atan2(hy - y, hx - x) * 180 / Math.PI;
  return { d, meters: Math.round(d * explore.PX_PER_METER), dir: explore.angleToDirection(angle) };
}

/**
 * 观察报告中的兽群内容（目击 / 闻声 / 踪迹 三层）
 * @returns {{tactical:string[], survival:string[]}}
 */
function describeNearby(x, y) {
  const tactical = [];
  const survival = [];
  for (const h of state.herds) {
    const cfg = KINDS[h.kind];
    const { d, meters, dir } = dirAndMeters(x, y, h.x, h.y);

    if (h.kind === 'mammoth') {
      // 绝群：兽道还在，象群不见了——只剩踪迹叙事
      if (h.status === 'gone') {
        if (d <= cfg.sign) tactical.push(`方位${dir}：那条宽宽的兽道还压在冻土上，蹄印却都是旧年的——象群不见了，只剩空荡的草场与风。`);
        continue;
      }
      const mood = ecology.getMood();
      if (d <= cfg.sight) {
        tactical.push(`方位${dir}，约 ${meters}m：${h.name}（${h.sizeText}）。${MAMMOTH_MOOD_SIGHT[mood]}`);
        if (herdHasCalves(h, Date.now())) tactical.push(`几头小象在母象腿间跌跌撞撞，用长鼻子拱着妈妈的肚子，还不大会走。`);
        if (h.ages && h.ages.elder > 0) tactical.push(`队尾拖着几头步履迟缓的老象，象牙磨得发钝。`);
        if (structureBroken(h)) tactical.push(`细看之下，群里竟没有一头壮年的成象——只剩老象与幼崽，这一群怕是续不下去了。`);
        if (mood === 'calm') survival.push('围猎巨兽需多名族人协作配合，单人近群无异于送死。');
        if (mood === 'alert') survival.push('象群警觉时惊扰更难奏效，贸然动手代价惨重。');
        if (mood === 'resisting') survival.push('公牙正在示威——退开，活下来才有下一次围猎。');
        if (mood === 'fleeing') survival.push('象群正在迁徙，尾随也许能找到它们的新草场。');
      } else if (d <= cfg.sound) {
        tactical.push(`方位${dir}：顺风传来低沉的象鸣与胃部隆隆声，间或有树枝折断的脆响。`);
        if (herdHasCalves(h, Date.now())) tactical.push(`象鸣里夹着小象尖细的吱吱声——群里有今年春天落地的崽。`);
        survival.push('巨兽在附近活动，逆风接近才不易被嗅出。');
      } else if (d <= cfg.sign) {
        tactical.push(`方位${dir}：一道宽阔的兽道，碗大的蹄印与象粪通向${dir}方。`);
        if (herdHasCalves(h, Date.now())) tactical.push(`兽道旁还有一圈圈小巧的蹄印，比成象的小一半——是今年新生的崽跟着走的。`);
        if (h.status === 'dwindling' || h.status === 'stressed') tactical.push(`草场上新踩出的蹄印比从前稀了，粪也少了——这群象怕是一年不如一年。`);
        if (structureBroken(h)) tactical.push(`蹄印里再没有壮年象那碗口大的深坑，尽是小的与浅的——能领头、能生育的，都不在了。`);
        survival.push('新鲜象粪尚有余温说明群走得不远；沿兽道追踪需要耐心。');
      }
    }

    if (h.kind === 'deer') {
      if (d <= cfg.sight) {
        const scene = h.mode === 'fleeing'
          ? '鹿群正惊跃奔逃，白色的臀斑在枯草丛间一闪一闪。'
          : '一小群鹿正低头啃食苔藓，雄鹿偶抬头竖耳，警惕地望向四周。';
        tactical.push(`方位${dir}，约 ${meters}m：${h.name}。${scene}`);
        if (h.mode !== 'fleeing') survival.push('鹿极警觉，靠近要压低身形、借灌木掩护。');
      } else if (d <= cfg.sound) {
        tactical.push(`方位${dir}：几声短促的鹿鸣，接着是枯枝被踩断的轻响。`);
      } else if (d <= cfg.sign) {
        tactical.push(`方位${dir}：地上有羊齿状的小鹿蹄印，混着黑色鹿粪。`);
      }
    }

    if (h.kind === 'rhino') {
      if (d <= cfg.sight) {
        const scene = h.mode === 'fleeing'
          ? '披毛犀群正笨重地转身奔逃，厚皮在枯草间挤撞出沉闷的响动。'
          : '几头披毛犀正低头啃食苔藓，鼻上双角随头部的动作一沉一抬，并不怎么警觉。';
        tactical.push(`方位${dir}，约 ${meters}m：${h.name}。${scene}`);
        if (h.mode !== 'fleeing') survival.push('披毛犀皮厚角利，近身极危险；但它们好像从不为旧事惊慌，惊过也不绕道。');
      } else if (d <= cfg.sound) {
        tactical.push(`方位${dir}：粗重的鼻息与枯枝被踩断的咔嚓声，间或一声低沉的哼鸣。`);
      } else if (d <= cfg.sign) {
        tactical.push(`方位${dir}：地上有碗口大的三趾犀蹄印，深陷进冻土，旁边还蹭落了几撮厚毛。`);
      }
    }
  }
  return { tactical, survival };
}

/** 托管赶路途中与兽群遭遇（点到行进路线距离） */
function checkPathEvents(startX, startY, endX, endY, alreadyFoundIds) {
  const found = [];
  for (const h of state.herds) {
    if (alreadyFoundIds.includes(h.id)) continue;
    const cfg = KINDS[h.kind];
    const dist = explore.pointToSegmentDistance(h.x, h.y, startX, startY, endX, endY);
    if (dist <= cfg.sight + 6) found.push({ id: h.id, herd: h });
  }
  return found;
}

/** 遭遇面板上的简短提示 */
function sightHint(h) {
  if (h.kind === 'mammoth') return `${h.sizeText}，${MAMMOTH_MOOD_HINT[ecology.getMood()]}`;
  if (h.kind === 'rhino') return h.mode === 'fleeing' ? '披毛犀群正在惊逃' : '披毛犀群正在吃草';
  return h.mode === 'fleeing' ? '鹿群正在惊逃' : '鹿群正在吃草';
}

// ============ 预留：多玩家围猎接口（下一轮实现）============
// 围猎数据模型：一次围猎 = 多个玩家角色 + 同一个 herd 实体
// startHunt(herdId, participantIds) → 建立围猎会话、惊扰状态机（平静→警觉→慌乱→分割）
// settleHunt(...) → 成败结算、ecology.onHuntSuccess/onHuntFail、herd 迁徙/情绪联动
// 本轮不实现猎杀交互，仅保证兽群是全局唯一、可被定位与追踪的实体

// ============ 初始化 ============
function init() {
  loadFromMap();
  ensureDirs();
  restore();
  loadTrapped();
}

function ensureDirs() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

// ============ 驱赶 / 惊逃（stampede）============
// 驱赶手段：呐喊、滚石、火把（v2）等；每种手段产生"惊扰源"，兽群按距离和强度判定是否改变方向
// 落坑碰撞：兽群移动时经过已武装的 pit（来自各玩家 marks），有概率触发落坑

const STAMPEDE_DECAY_MS = 2 * 60 * 1000;  // 惊扰效果 2 分钟后自然消退
const STAMPEDE_MIN_DIST_PX = 12;          // 最小惊逃距离（12px = 60m）
const STAMPEDE_MAX_DIST_PX = 80;          // 最大惊逃距离（80px = 400m）

// 当前活跃的惊扰源数组：{ id, x, y, strength: 0.3~1.2, type: 'shout'|'boulder', sourceName, createdAt }
const stampedeSources = [];

/**
 * 触发一次惊扰（驱赶）事件
 * @param {Object} src - 惊扰源
 * @param {number} src.x - 源点 x
 * @param {number} src.y - 源点 y
 * @param {number} src.strength - 强度（0.3 弱 ~ 1.2 强）
 * @param {string} src.type - 类型：'shout' | 'boulder' | 'torch'
 * @param {string} src.sourceName - 发起者名字（用于文案）
 * @returns {{ affected: number }} 受影响兽群数
 */
function triggerStampede(src) {
  const source = {
    id: `stamp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    x: src.x, y: src.y,
    strength: src.strength,
    type: src.type,
    sourceName: src.sourceName || '族人',
    createdAt: Date.now()
  };
  stampedeSources.push(source);

  // 立即对所有兽群产生方向影响
  let affected = 0;
  for (const h of state.herds) {
    const cfg = KINDS[h.kind];
    const d = explore.distancePx(h.x, h.y, src.x, src.y);
    // 有效范围：声音传播距离 * 强度系数
    const effectiveRange = cfg.sound * (1 + src.strength * 0.8);
    if (d > effectiveRange) continue;

    // 计算惊逃方向：远离源点
    const awayAngle = Math.atan2(h.y - src.y, h.x - src.x);
    // 惊逃距离：基础 + 强度加成，距离越近跑得越远
    const proximityFactor = Math.max(0.3, 1 - d / effectiveRange);
    const boltDist = STAMPEDE_MIN_DIST_PX +
      (STAMPEDE_MAX_DIST_PX - STAMPEDE_MIN_DIST_PX) * src.strength * proximityFactor;

    // 猛犸：根据情绪决定反应强度
    if (h.kind === 'mammoth') {
      const mood = ecology.getMood();
      // calm 情绪下，驱赶效果减半；alert 正常；resisting/fleeing 加成
      const moodFactor = mood === 'calm' ? 0.4 : (mood === 'alert' ? 0.8 : 1.2);
      const actualDist = boltDist * moodFactor;

      if (mood === 'fleeing') {
        // 已在迁徙：调整方向（不切换 mode）
        h.targetX = clamp(h.x + Math.cos(awayAngle) * actualDist * 1.5, MARGIN, WORLD_W - MARGIN);
        h.targetY = clamp(h.y + Math.sin(awayAngle) * actualDist * 1.5, MARGIN, WORLD_H - MARGIN);
      } else {
        // 进入惊逃模式（mammoth 也用 fleeing 表示短距离惊逃，migrating 才是长迁徙）
        h.mode = 'fleeing';
        h.targetX = clamp(h.x + Math.cos(awayAngle) * actualDist, MARGIN, WORLD_W - MARGIN);
        h.targetY = clamp(h.y + Math.sin(awayAngle) * actualDist, MARGIN, WORLD_H - MARGIN);
      }
      affected++;
    }

    // 鹿群：直接惊逃
    if (h.kind === 'deer') {
      h.mode = 'fleeing';
      h.targetX = clamp(h.x + Math.cos(awayAngle) * boltDist * 1.2, MARGIN, WORLD_W - MARGIN);
      h.targetY = clamp(h.y + Math.sin(awayAngle) * boltDist * 1.2, MARGIN, WORLD_H - MARGIN);
      affected++;
    }
  }

  if (affected > 0) save();

  // 逼退救援：对受影响兽群的被困个体设置 deterUntil
  // 逼退时长：基础 15 分钟 × 强度，最强滚石约 15 分钟
  let rescuedDeterred = 0;
  const deterMs = 15 * 60 * 1000 * Math.min(1.5, src.strength);
  const now = Date.now();
  for (const t of trapped) {
    if (t.dead || t.escaped) continue;
    // 只对受惊扰兽群的被困个体生效
    const herd = state.herds.find(h => h.id === t.herdId);
    if (!herd) continue;
    const d = explore.distancePx(herd.x, herd.y, src.x, src.y);
    const cfg = KINDS[herd.kind];
    const effectiveRange = cfg.sound * (1 + src.strength * 0.8);
    if (d <= effectiveRange) {
      t.deterUntil = Math.max(t.deterUntil, now + deterMs);
      rescuedDeterred++;
    }
  }
  if (rescuedDeterred > 0) saveTrapped();

  return { affected, rescuedDeterred };
}

/**
 * 清理过期的惊扰源（tick 中调用）
 */
function cleanStampede(now) {
  let i = stampedeSources.length;
  while (i--) {
    if (now - stampedeSources[i].createdAt > STAMPEDE_DECAY_MS) {
      stampedeSources.splice(i, 1);
    }
  }
}

// ============ 陷阱碰撞检测（落坑）============
/**
 * 检查兽群移动路径上是否有已武装的猎象陷坑
 *
 * v0.5.1：新增 partyN —— **围猎人数系数**。
 *   现实依据：猛犸是高风险大型猎物，三五个人根本赶不动、围不住一头象。
 *   落点：有效概率 × partyFactor(参与人数)。人数不足时象群压根不惧，驱赶近乎无效。
 *   这样做的**运营理由**：少数人就算侥幸得手，也来不及在冻透前分割搬完，
 *   剩下的肉只能整块烂掉——那是**世界资源的纯浪费**（等同于运营作弊）。
 *   把成功率提前掐掉，就不会产出"注定被浪费的猎物"。
 *
 * @param {Object} herd - 兽群对象
 * @param {Array} pits - 陷坑标记数组 [{x, y, name, id}]
 * @param {number} [partyN] - 在场参与围猎的**在线**人数；**省略则不做人数缩放**（旧行为，供测试与直接调用）
 * @returns {Array} 触发的陷坑 [{ pit, herd, impact, chance, partyFactor }]
 */
function checkPitCollisions(herd, pits, partyN) {
  const triggered = [];
  const isLarge = !!(KINDS[herd.kind] && KINDS[herd.kind].large);
  const herdRadius = isLarge ? 8 : 5; // 大型兽（猛犸/披毛犀）体型半径更大（像素）
  const pitRadius = 6; // 陷坑口径（像素 ≈ 30m）
  const pf = (typeof partyN === 'number') ? CONFIG.partyFactor(partyN) : 1;

  for (const pit of pits) {
    if (pit.name !== '猎象陷坑') continue;
    const d = explore.distancePx(herd.x, herd.y, pit.x, pit.y);
    let impact = null, base = 0;
    if (d <= pitRadius + herdRadius * 0.3) {
      impact = 'direct'; base = 0.85;       // 直接踏入：大概率落坑
    } else if (d <= pitRadius + herdRadius) {
      impact = 'glancing'; base = 0.3;      // 擦边而过：小概率踩塌
    }
    if (!impact) continue;
    // 兽道门控加成：坑卡在已确认兽道的转弯处 → 巨兽转弯收不住脚、最易失足；
    // 仅落在兽道上（非转弯）也有小幅提升。未确认兽道者挖的坑不享受加成。
    let chance = base;
    if (pit.onTrailBend) chance = impact === 'direct' ? 0.92 : 0.6;
    else if (pit.onTrail) chance = impact === 'direct' ? 0.88 : 0.4;
    // 围猎人数缩放：人手不足时象群不惧，落坑机会被大幅压低（概率只在服务端结算）
    const eff = chance * pf;
    triggered.push({ pit, herd, impact, chance: eff, baseChance: chance, partyFactor: pf });
  }
  return triggered;
}

// ============ 被困个体（落坑后的巨兽）============
// 从兽群中分离出一头个体，困在陷坑里，随时间经历三阶段：愤怒 → 疲惫 → 绝望
// 玩家可靠近观察，但愤怒期靠近有被甩伤的风险

const TRAPPED_FILE = path.join(WORLD_DIR, 'trapped.json');

// 阶段时长（真实毫秒）
const TRAP_STAGE_DURATIONS = {
  angry:     6 * 3600 * 1000,    // 愤怒期：6 小时
  exhausted: 18 * 3600 * 1000,   // 疲惫期：18 小时
  dying:     24 * 3600 * 1000    // 绝望期：24 小时后死亡
};

const TRAP_STAGE_ORDER = ['angry', 'exhausted', 'dying'];

// 被困个体描述模板（随机选一个，增加多样性）
const TRAPPED_DESCRIPTIONS = {
  mammoth: [
    '一头成年公象，长牙粗壮，皮毛厚密',
    '一头半大的母象，肚子微微隆起，像是怀着孕',
    '一头老象，皮毛灰白，一只牙断了半截',
    '一头壮实的青年公象，额头上有一道旧疤'
  ],
  rhino: [
    '一头披毛犀，鼻上双角磨得发亮，厚皮褶子里挂着草屑',
    '一头半大的年轻犀，角还软，蹄子在地坑壁上乱刨',
    '一头老犀，背上的毛褪得稀疏，一身的旧伤痂',
    '一头壮实的母犀，侧腹随着喘息剧烈起伏'
  ]
};

// 状态：全局被困个体数组
const trapped = [];

/** 加载持久化的被困个体 */
function loadTrapped() {
  if (!fs.existsSync(TRAPPED_FILE)) return;
  try {
    const data = JSON.parse(fs.readFileSync(TRAPPED_FILE, 'utf-8'));
    if (Array.isArray(data.trapped)) {
      // 清理已死亡/逃脱超过 1 天的（保留历史感但不膨胀）
      const now = Date.now();
      for (const t of data.trapped) {
        if (t.dead && now - t.diedAt > 24 * 3600 * 1000) continue;
        if (t.escaped && now - t.escapedAt > 24 * 3600 * 1000) continue;
        trapped.push(t);
      }
    }
  } catch (e) {
    console.error('[fauna] 被困个体加载失败：', e.message);
  }
}

/** 保存被困个体 */
function saveTrapped() {
  try {
    ensureDir();
    fs.writeFileSync(TRAPPED_FILE, JSON.stringify({ savedAt: Date.now(), trapped }, null, 2));
  } catch (e) {
    console.error('[fauna] 被困个体保存失败：', e.message);
  }
}

/**
 * 落坑：从兽群中分离出一头个体，生成被困状态
 * @param {Object} herd - 兽群对象
 * @param {Object} pit - 陷坑信息 {x, y, id, ownerId, ownerName}
 * @param {string} impact - 'direct' | 'glancing'
 * @returns {Object} 被困个体对象
 */
function trapFromHerd(herd, pit, impact) {
  const cfg = KINDS[herd.kind];
  const descs = TRAPPED_DESCRIPTIONS[herd.kind] || ['一头巨兽'];
  const desc = descs[Math.floor(Math.random() * descs.length)];
  // 危险记忆：落坑即全群亲眼目睹 → 记录危险点
  // （猛犸：两天绕行，同地反复损失→永久弃水换道；鹿群：七日即忘。见 §三）
  try { recordDanger(herd, pit.x, pit.y); } catch (e) { /* 记忆失败不影响落坑主流程 */ }

  const victim = {
    id: `trapped_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    herdId: herd.id,
    herdName: herd.name,
    kind: herd.kind,
    description: desc,
    x: pit.x,
    y: pit.y,
    pitId: pit.id,
    pitOwnerId: pit.ownerId,
    pitOwnerName: pit.ownerName,
    impact,
    stage: 'angry',
    stageStartedAt: Date.now(),
    trappedAt: Date.now(),
    health: 100,           // 生命值（刺杀用）
    strength: 100,         // 体力（影响危险性）
    dead: false,
    escaped: false,
    rescueProgress: 0,     // 救援进度 0-100（象群推坑壁/填土的进度）
    deterUntil: 0,         // 被驱离截止时间戳（之前象群不回来救援）
    updatedAt: Date.now()
  };

  // 擦边落坑：初始受伤更重，体力更低
  if (impact === 'glancing') {
    victim.health = 75;
    victim.strength = 70;
  }

  trapped.push(victim);
  saveTrapped();
  return victim;
}

/**
 * 推进所有被困个体的阶段
 * @param {number} now
 */
function tickTrapped(now = Date.now()) {
  let changed = false;
  for (const t of trapped) {
    if (t.dead || t.escaped) continue;

    const dtMs = now - t.updatedAt;
    if (dtMs <= 0) continue;
    t.updatedAt = now;

    // 体力随时间缓慢下降（愤怒期消耗快，疲惫期慢）
    const strengthDrain = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.2 : 0.05);
    t.strength = Math.max(0, t.strength - strengthDrain * (dtMs / 60000)); // 每分钟掉

    // 阶段推进
    const stageDur = TRAP_STAGE_DURATIONS[t.stage];
    if (now - t.stageStartedAt >= stageDur) {
      const curIdx = TRAP_STAGE_ORDER.indexOf(t.stage);
      if (curIdx < TRAP_STAGE_ORDER.length - 1) {
        t.stage = TRAP_STAGE_ORDER[curIdx + 1];
        t.stageStartedAt = now;
        changed = true;
      } else {
        // 绝望期到了 → 死亡
        t.dead = true;
        t.diedAt = now;
        changed = true;
        try { onHerdLoss(t.herdId, 1); } catch (e) {}   // 困死坑中 → 种群减员
      }
    }

    // 愤怒期有极小概率挣脱（擦边落坑概率更高）
    if (t.stage === 'angry' && Math.random() < 0.002 * (t.impact === 'glancing' ? 2 : 1) * (dtMs / 60000)) {
      t.escaped = true;
      t.escapedAt = now;
      changed = true;
    }

    // 象群救援：同群象在附近时推进救援进度（推坑壁、填土台）
    if (!t.escaped && !t.dead && t.deterUntil <= now) {
      const herd = state.herds.find(h => h.id === t.herdId);
      if (herd) {
        const dist = explore.distancePx(herd.x, herd.y, t.x, t.y);
        if (dist <= 15) {
          // 象群在坑边 → 推进救援
          // 愤怒期被困个体挣扎有力，救援更快；绝望期没力气配合，救援慢
          const rescueRate = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.3 : 0.1); // 每分钟进度%
          const progressGain = rescueRate * (dtMs / 60000);
          t.rescueProgress = Math.min(100, t.rescueProgress + progressGain);
          if (t.rescueProgress >= 100) {
            // 救援成功！
            t.escaped = true;
            t.escapedAt = now;
            t.escapedBy = 'herd_rescue';
            changed = true;
          }
        }
      }
    }
  }
  if (changed) saveTrapped();
  return changed;
}

/**
 * 获取某坐标附近的被困个体
 * @param {number} x
 * @param {number} y
 * @param {number} rangePx - 范围（像素）
 */
function getTrappedNearby(x, y, rangePx = 20) {
  return trapped.filter(t => !t.dead && !t.escaped &&
    explore.distancePx(x, y, t.x, t.y) <= rangePx
  );
}

/**
 * 检查某点附近的象群威胁（救援中的象群特别危险）
 * @param {number} x
 * @param {number} y
 * @param {number} rangePx - 危险范围（像素）
 * @returns {{ dangerous: boolean, herd: Object|null, dist: number, mode: string }}
 */
function herdThreatAt(x, y, rangePx = 25) {
  let nearest = null;
  let minDist = Infinity;
  for (const h of state.herds) {
    if (h.kind !== 'mammoth') continue;
    const d = explore.distancePx(x, y, h.x, h.y);
    if (d < minDist) { minDist = d; nearest = h; }
  }
  if (!nearest || minDist > rangePx) return { dangerous: false, herd: null, dist: minDist, mode: 'none' };
  // rescuing 模式的象群特别危险（攻击性强）
  const dangerous = nearest.mode === 'rescuing' || minDist < 15;
  return { dangerous, herd: nearest, dist: Math.round(minDist), mode: nearest.mode };
}

/**
 * 靠近被困个体的风险判定（愤怒期可能被甩伤）
 * @param {Object} victim - 被困个体
 * @param {Object} playerLife - 玩家生命对象（会扣健康）
 * @returns {{ safe: boolean, damage: number, reason: string }}
 */
function approachRisk(victim, playerLife) {
  if (victim.dead || victim.escaped) return { safe: true, damage: 0, reason: '' };

  // 愤怒期：高风险
  if (victim.stage === 'angry') {
    // 体力越高越危险
    const danger = victim.strength / 100;
    if (Math.random() < 0.4 * danger) {
      const dmg = Math.round(10 + danger * 20);
      if (playerLife && playerLife.health != null) {
        playerLife.health = Math.max(0, playerLife.health - dmg);
      }
      return {
        safe: false,
        damage: dmg,
        reason: `你刚探出头，象鼻子猛地甩过来——正抽在肩膀上，一阵剧痛。你连滚带爬退了回来。`
      };
    }
    return { safe: true, damage: 0, reason: '你小心翼翼探出头，那头象正用长鼻子卷着坑壁的土乱甩，没注意到你。你赶紧缩了回来。' };
  }

  // 疲惫期：低风险
  if (victim.stage === 'exhausted') {
    if (Math.random() < 0.08) {
      const dmg = 5;
      if (playerLife && playerLife.health != null) {
        playerLife.health = Math.max(0, playerLife.health - dmg);
      }
      return {
        safe: false,
        damage: dmg,
        reason: '你凑近了些，那头象突然抬起头，长鼻一扫——你躲开了大半，但肩还是被蹭了一下，火辣辣的。'
      };
    }
    return { safe: true, damage: 0, reason: '你探出头去，那头象正趴在坑底喘粗气，只抬了抬眼皮，没力气动弹。' };
  }

  // 绝望期：安全
  return { safe: true, damage: 0, reason: '你走到坑边往下看——它躺在坑底，一动不动，只有腹部还在微微起伏。' };
}

/** 被困个体阶段名（中文） */
function stageName(stage) {
  return { angry: '愤怒', exhausted: '疲惫', dying: '绝望' }[stage] || stage;
}

// ============ 刺杀（近身弱点收尾）============
// 三部位：腹 / 肌腱 / 腋下
// 不同部位命中率、伤害量、适用阶段不同；武器品质（石矛）影响命中与伤害

const SPEAR_TARGETS = {
  belly: {
    label: '腹',
    desc: '腹部——最软的地方，扎进去深，出得多',
    // 命中率：绝望期高，疲惫期尚可，愤怒期想都别想
    hitByStage: { angry: 0, exhausted: 0.25, dying: 0.7 },
    // 基础伤害
    baseDamage: 55,
    // 刺中后目标的反应强度（影响反扑概率）
    reaction: 0.6,
    // 肉产出倍率
    meatMultiplier: 1.0
  },
  tendon: {
    label: '肌腱',
    desc: '后腿肌腱——扎断了它就站不起来，再没力气挣扎',
    hitByStage: { angry: 0.05, exhausted: 0.5, dying: 0.85 },
    baseDamage: 25,
    // 肌腱断了 → 体力大减，反扑力骤降
    reaction: 0.3,
    debuffStrength: 40,
    meatMultiplier: 0.8
  },
  armpit: {
    label: '腋下',
    desc: '前腿腋下——皮薄、下面就是心脏旁边的大血管，扎对了一下就放倒',
    hitByStage: { angry: 0, exhausted: 0.15, dying: 0.45 },
    baseDamage: 90, // 致命
    reaction: 1.0, // 临死反扑最猛
    meatMultiplier: 1.2
  }
};

/**
 * 尝试刺杀被困个体
 * @param {Object} victim - 被困个体
 * @param {string} target - 'belly' | 'tendon' | 'armpit'
 * @param {string} spearQuality - 'fine' | 'fair' | 'rough' 石矛品质
 * @returns {{ hit: boolean, damage: number, killed: boolean, counterAttack: boolean, counterDamage: number, reason: string, debuff: boolean }}
 */
function attemptSpear(victim, target, spearQuality) {
  const t = SPEAR_TARGETS[target];
  if (!t) return { hit: false, damage: 0, killed: false, counterAttack: false, counterDamage: 0, reason: '你不知道该往哪儿扎。', debuff: false };

  // 愤怒期基本不能近身（腋下/腹直接0；肌腱极低，且反扑概率高）
  if (victim.stage === 'angry' && (target === 'belly' || target === 'armpit')) {
    return { hit: false, damage: 0, killed: false, counterAttack: true, counterDamage: 25, reason: '你还没凑近，象鼻子就横扫过来——你举矛去挡，整个人被抽得倒飞出去。', debuff: false };
  }

  // 基础命中
  let hitChance = t.hitByStage[victim.stage] ?? 0;
  // 石矛品质加成
  const qualityMod = { fine: 1.15, fair: 1.0, rough: 0.8 }[spearQuality] || 1.0;
  hitChance = Math.min(0.95, hitChance * qualityMod);

  // 体力越低越容易命中（挣扎越弱）
  const strengthFactor = 1 - victim.strength / 200; // 0.5~1.0
  hitChance = Math.min(0.95, hitChance * (1 + strengthFactor * 0.3));

  const hit = Math.random() < hitChance;

  if (!hit) {
    // 未命中 → 可能反扑
    const counterChance = victim.stage === 'angry' ? 0.6 : (victim.stage === 'exhausted' ? 0.2 : 0.02);
    if (Math.random() < counterChance * t.reaction) {
      const dmg = Math.round(8 + victim.strength / 10);
      return { hit: false, damage: 0, killed: false, counterAttack: true, counterDamage: dmg, reason: '矛尖擦着皮滑了过去——它猛地一甩头，你被撞得胸口发闷。', debuff: false };
    }
    return { hit: false, damage: 0, killed: false, counterAttack: false, counterDamage: 0, reason: '矛尖扎偏了，蹭着厚皮滑了开去。它闷哼一声，动了动身子。', debuff: false };
  }

  // 命中！计算伤害
  let damage = t.baseDamage;
  // 品质加成
  damage *= qualityMod;
  // 随机浮动
  damage *= 0.85 + Math.random() * 0.3;
  damage = Math.round(damage);
  victim.health = Math.max(0, victim.health - damage);

  // 肌腱：额外减体力
  let debuff = false;
  if (target === 'tendon' && t.debuffStrength) {
    victim.strength = Math.max(0, victim.strength - t.debuffStrength);
    debuff = true;
  }

  const killed = victim.health <= 0;
  if (killed) {
    victim.dead = true;
    victim.diedAt = Date.now();
    victim.killedBy = 'spear_' + target;
    try { onHerdLoss(victim.herdId, 1); } catch (e) {}   // 真实个体死亡 → 种群减员
  }

  // 命中后反扑（未死才反扑；越愤怒反扑越猛）
  let counterAttack = false;
  let counterDamage = 0;
  if (!killed) {
    const counterChance = victim.stage === 'angry' ? 0.8 : (victim.stage === 'exhausted' ? 0.3 : 0.05);
    if (Math.random() < counterChance * t.reaction) {
      counterDamage = Math.round(5 + victim.strength / 8);
      counterAttack = true;
    }
  }

  saveTrapped();
  return {
    hit: true,
    damage,
    killed,
    counterAttack,
    counterDamage,
    debuff,
    reason: ''
  };
}

/**
 * 估算一头巨兽能出多少份肉（简化：按个体体量固定，部位加成）
 */
function estimateMeat(victim, target) {
  const t = SPEAR_TARGETS[target] || { meatMultiplier: 1 };
  // 按真实体重折算（1 份 ≈ 0.375 kg 肉）：
  //   成年猛犸 6t、可食 45–50% → ≈2.7t → ≈7200 份；披毛犀 ≈2t → ≈3000 份；鹿 ≈140 份。
  // 部位加成：腋下/腹取到的好肉多些，肌腱（多为筋腱）少些。
  const MEAT_BASE = { mammoth: 7200, rhino: 3000 };
  const base = MEAT_BASE[victim.kind] || 140;
  return Math.round(base * t.meatMultiplier);
}

// ============ 象群对人的「姿态阶梯」（态度层，与 mode 行为层正交）============
// 依据见 docs/02-玩法设计/象群对人的反应-情绪阶梯.md：
//   象的首选是避让不是冲突；绝大多数冲锋是佯攻（张耳吼叫、冲到跟前停住）；
//   真攻的信号恰好相反（沉默、贴耳、卷鼻）。一个人不踩红线不该被真冲。
const POSTURE_ORDER = ['unaware', 'noticing', 'assessing', 'warning', 'charging'];
const POSTURE_RETREAT = 'retreating';
const POSTURE_NAMES = {
  unaware: '未觉', noticing: '察觉', assessing: '打量',
  warning: '警告', charging: '真冲', retreating: '避让'
};
// 逐级升级所需的「人在近处滞留」时间（毫秒）
const POSTURE_DWELL_MS = {
  noticing: 60 * 1000,        // 察觉 → 打量
  assessing: 2 * 60 * 1000,   // 打量 → 警告
  warning: 90 * 1000          // 警告 → 真冲（仍需红线，见 chargeRedlines）
};
const POSTURE_COOL_MS = 3 * 60 * 1000;   // 人离开后每 3 分钟降一级
const DOWNWIND_PX = 20;                  // 下风处：象要靠得这么近才发现（≈100m，视力级）
const CROSSWIND_PX = 34;                 // 侧风
const UPWIND_PX = 48;                    // 上风处：气味送过去，这个距离就被闻到（≈240m）
const KIN_CALF_PX = 12;                  // 「离幼象太近」：象群身位半径（≈60m），不是目击距离
const RETREAT_MIN_HUMANS = 3;            // 几人成伙算「人多势众」
const CROWD_NOTICE_BONUS = 0.85;         // 每多一人，被发现距离放大比例（气味+声压叠加）

/** 世界级的风：按小时确定性变化（同一时刻全服一致）。返回风的「来向」 */
function windFrom(now = Date.now()) {
  const dirs = ['北', '西北', '西', '南'];
  const h = Math.floor(now / 3600000);
  const x = Math.abs(Math.sin(h * 12.9898) * 43758.5453) % 1;
  return dirs[Math.floor(x * dirs.length)];
}
/** 风吹向的单位向量（北风＝从北吹向南） */
function windVector(now = Date.now()) {
  switch (windFrom(now)) {
    case '北风': case '北': return { x: 0, y: 1 };
    case '西北风': case '西北': return { x: 0.7071, y: 0.7071 };
    case '西风': case '西': return { x: 1, y: 0 };
    default: return { x: 0, y: -1 };              // 南风：从南吹向北
  }
}

/**
 * 象群对这个人的察觉距离：由这个人相对象群的「上/下风位」决定（嗅觉主导）
 * @returns {number} 像素；-1 表示人不在场
 */
function noticeRangeFor(h, p, now = Date.now()) {
  if (!p) return -1;
  const dx = p.x - h.x, dy = p.y - h.y;
  const len = Math.hypot(dx, dy) || 1;
  const dot = (dx / len) * windVector(now).x + (dy / len) * windVector(now).y;
  // dot > 0：人站在象的下风处（气味被吹离象）→ 要贴很近才被发现
  // dot < 0：人站在象的上风处（气味被吹向象）→ 很远就被闻到
  if (dot > 0.3) return DOWNWIND_PX;
  if (dot < -0.3) return UPWIND_PX;
  return CROSSWIND_PX;
}

/**
 * 象群对「这一群人」的察觉距离（取最容易被发现的那个），人多则气味/声压叠加更早暴露
 * @returns {number} 像素；无人在场返回 0
 */
function noticeRange(h, humans, now = Date.now()) {
  const cfg = KINDS[h.kind] || KINDS.mammoth;
  if (!humans || !humans.length) return 0;
  let best = 0;
  for (const p of humans) best = Math.max(best, noticeRangeFor(h, p, now));
  // 人多势众：一群人的气味与走动声压叠加，比单人早得多被发现
  // （也正是这种"看得见的一伙人"才让象群选择避让而非真冲——F1）
  return Math.min(cfg.sign, best * (1 + CROWD_NOTICE_BONUS * (humans.length - 1)));
}

/** 人是不是挡在象群要去的方向上（含去水源的路）——真冲红线之一 */
function blockingPath(h, humans) {
  const tx = h.targetX, ty = h.targetY;
  if (tx == null || ty == null) return false;
  const segLen = explore.distancePx(h.x, h.y, tx, ty);
  if (segLen < 4) return false;
  for (const p of humans) {
    const d = explore.pointToSegmentDistance(p.x, p.y, h.x, h.y, tx, ty);
    const ahead = explore.distancePx(h.x, h.y, p.x, p.y) < 30;
    if (d <= 6 && ahead) return true;
  }
  return false;
}

/**
 * 真冲红线（六条，全部可读可避，不做随机数）
 * @returns {string[]} 命中的红线说明
 */
function chargeRedlines(h, humans, nearest, dist, now) {
  const why = [];
  if (!nearest) return why;
  // 1) 靠近幼崽：猛犸是母系群，恒有幼象护在队伍中央。这是"身位"红线（≈60m），
  //    比目击距离近得多——远远看见不算，贴到跟前才算。
  if (h.kind === 'mammoth' && dist <= KIN_CALF_PX) why.push('你离幼象太近了');
  // 2) 挡住去路（含去水源的路）
  if (blockingPath(h, humans)) why.push('你挡在它们要走的那条道上');
  // 3) 无视佯攻继续进逼：警告之后仍朝象群靠近
  if (h.posture === 'warning' && h.lastDist != null && dist < h.lastDist - 1) why.push('它已经警告过，你还在往前走');
  // 4) 刚被刺激过（滚石/呐喊）人还在近处 → 阈值降低
  const fresh = stampedeSources.some(s => now - s.createdAt < STAMPEDE_DECAY_MS);
  if (fresh && dist <= (KINDS[h.kind] || KINDS.mammoth).sight) why.push('刚被惊过一回，它们眼里全是火');
  // 5) 坑边有亲属被困 → 最容易真冲
  const kin = trapped.find(t => !t.dead && !t.escaped && t.herdId === h.id);
  if (kin && explore.distancePx(h.x, h.y, kin.x, kin.y) <= 25 && dist <= 30) why.push('坑里困着它们的同伴，谁靠近都算敌人');
  // 6) 生态情绪已进入反抗/逃逸：被猎怕了，见人就狠
  const mood = ecology.getMood();
  if ((mood === 'resisting' || mood === 'fleeing') && dist <= (KINDS[h.kind] || KINDS.mammoth).sight * 1.5) {
    why.push('这一带的人把它们猎狠了，见着人就往前顶');
  }
  return why;
}

/** 推进所有猛犸象群对人的姿态（由 tick 调用） */
function updateAwareness(now = Date.now(), players = []) {
  const humans = (players || []).filter(p => p && p.online !== false);
  let changed = false;
  for (const h of state.herds) {
    if (h.kind !== 'mammoth') continue;              // 鹿群沿用既有的惊逃逻辑
    if (h.status === 'gone') continue;                // 绝群不再评估姿态
    let nearest = null, dist = Infinity;
    for (const p of humans) {
      const d = explore.distancePx(h.x, h.y, p.x, p.y);
      if (d < dist) { dist = d; nearest = p; }
    }
    if (!h.posture) { h.posture = 'unaware'; h.postureAt = now; }
    const range = noticeRange(h, humans, now);

    // 人不在感知范围内 → 逐级冷却回未觉（人趴着不动、待在下风，象群会习惯化）
    if (!nearest || dist >= range) {
      // 人不在感知范围内 → 逐级冷却回未觉（人趴着不动、待在下风，象群会习惯化）
      if (h.posture !== 'unaware' && now - (h.postureAt || now) >= POSTURE_COOL_MS) {
        const i = POSTURE_ORDER.indexOf(h.posture);
        h.posture = i > 0 ? POSTURE_ORDER[i - 1] : 'unaware';
        h.postureAt = now;
        changed = true;
      }
      h.lastDist = dist === Infinity ? null : dist;
      continue;
    }

    // 避让：人多势众又不逼近 → 象群选择不惹你（首选策略是避让，不是冲突；F1）
    if (humans.length >= RETREAT_MIN_HUMANS && h.posture !== POSTURE_RETREAT && dist < range) {
      h.posture = POSTURE_RETREAT;
      h.postureAt = now;
      const away = Math.atan2(h.y - nearest.y, h.x - nearest.x);
      h.targetX = clamp(h.x + Math.cos(away) * 24, MARGIN, WORLD_W - MARGIN);
      h.targetY = clamp(h.y + Math.sin(away) * 24, MARGIN, WORLD_H - MARGIN);
      if (h.mode === 'grazing') h.nextMoveAt = now + 60 * 1000;
      changed = true;
      h.lastDist = dist;
      continue;
    }

    const redlines = chargeRedlines(h, humans, nearest, dist, now);
    if (redlines.length) {
      h.posture = 'charging';
      h.postureAt = now;
      h.chargeWhy = redlines;
      changed = true;
    } else if (h.posture !== 'charging' && h.posture !== POSTURE_RETREAT) {
      const i = POSTURE_ORDER.indexOf(h.posture);
      const next = POSTURE_ORDER[Math.min(POSTURE_ORDER.length - 1, i + 1)];
      // 升级需要「人在近处滞留」够久；生态情绪越高升得越快
      const moodFactor = (ecology.getMood() === 'calm') ? 1 : 0.6;
      const need = (POSTURE_DWELL_MS[h.posture] || 60000) * moodFactor;
      if (next !== h.posture && now - (h.postureAt || now) >= need) {
        h.posture = next;
        h.postureAt = now;
        changed = true;
      }
    }
    h.lastDist = dist;
  }
  if (changed) save();
}

/**
 * 单人试探逼近：把象群姿态往前推一档（更警觉），但不触发真冲、不削减数量、不开围猎。
 * 逼近的代价是"象更警觉"——可能招来佯攻（warning），但 probe 本身只推一档、封顶 warning。
 * 大型狩猎的协作门槛（config.hunt.minParty=4）是铁律，单人只能试探，不能独自围猎。
 * @param {string} herdId
 * @param {{now?:number}} [opts]
 */
function probeHerd(herdId, opts = {}) {
  const h = state.herds.find(x => x.id === herdId);
  if (!h || h.kind !== 'mammoth' || h.status === 'gone') return { ok: false };
  const now = opts.now || Date.now();
  if (!h.posture) { h.posture = 'unaware'; h.postureAt = now; }
  const i = POSTURE_ORDER.indexOf(h.posture);
  const cap = POSTURE_ORDER.indexOf('warning');   // 封顶 warning（佯攻），不直达 charging（真冲）
  const stepped = Math.min(i + 1, cap);
  if (stepped !== i) {
    h.posture = POSTURE_ORDER[stepped];
    h.postureAt = now;
    save();
  }
  return { ok: true, posture: h.posture, advanced: stepped !== i };
}

/** 象群当前姿态的可观察信号（双档：scout 看细节，member 给直白判断） */
function describePosture(h, role = 'member') {
  // 容错：既可传兽群对象，也可直接传姿态名（如 'warning'）——传字符串时不得改动任何状态
  const p = (typeof h === 'string') ? h : ((h && h.posture) || 'unaware');
  const scout = {
    unaware:    ['象群照常采食、甩尾，偶有低沉的腹音互相招呼——没有朝你这边。'],
    noticing:   ['采食停了。几头抬起头，耳朵张开，长鼻举起朝你这边嗅。', '风把你的气味送过去了。'],
    assessing:  ['一头母象朝你踱了几步又停住，前蹄在原地前后倒腾。', '有象大声折下枯枝、扬起尘土——这是拿不定主意，还没决定打还是走。'],
    warning:    ['耳朵整个张开、站得极高，鼻子甩得啪啪响。', '它低吼一声，朝你冲了几步——到跟前猛地刹住，又退回去。', '这是佯攻：它在请你走开。注意：佯攻时它耳朵是张开的、还在叫。'],
    charging:   ['它不出声了。耳朵紧紧贴向后脑，长鼻向内卷起护住，头压得很低——直直冲着你来。', '这不是吓唬。佯攻会张耳吼叫，真攻是沉默的。'],
    retreating: ['成年象把幼象拢到中间，掉头朝反方向走开——它们选择不惹你。']
  }[p] || ['你看不出它在想什么。'];
  const member = {
    unaware:    ['象群没注意到你，自顾自地吃。'],
    noticing:   ['象群好像闻到什么了，都抬起头朝你这边看。'],
    assessing:  ['有几头象在朝你这边挪，又犹犹豫豫地停下——它们拿不定主意。这时候退开最好。'],
    warning:    ['一头大象冲你吼叫、扬起尘土，冲了两步又猛地停住——它是在赶你走。再不走就要出事了。'],
    charging:   ['它闷着头直冲过来，一声不吭，耳朵紧贴着脑袋——这次是真的。'],
    retreating: ['象群把小的护在中间，掉头走了——不打算跟你计较。']
  }[p] || ['你看不出它在想什么。'];
  return { posture: p, name: POSTURE_NAMES[p] || p, lines: role === 'scout' ? scout : member };
}

/**
 * 玩家面对 warning / charging 的应对结算（依据：转身逃跑＝屈服信号，会招来穷追；
 * 站定正对并发出巨响宣告不怕，反倒可能逼退佯攻）
 * @param {string} herdId
 * @param {'retreat'|'hold'|'flee'} choice
 */
function resolveCharge(herdId, choice, now = Date.now()) {
  const h = state.herds.find(x => x.id === herdId);
  if (!h) return { ok: false, error: '附近没有那群象了。' };
  const p = h.posture || 'unaware';
  if (p !== 'warning' && p !== 'charging') {
    return { ok: false, error: '象群并没有冲着你来——你不需要做什么。' };
  }
  const wasCharging = p === 'charging';
  let damage = 0, posture, title, lines;

  if (choice === 'flee') {
    // 转身就跑＝屈服 → 追击。最差选项。
    damage = wasCharging ? 34 : 18;
    posture = 'charging';
    title = '【转身就跑】';
    lines = [
      '你扭头就跑——身后地面震得发麻。',
      '跑是认输的意思。它追上来了，长牙一挑，你整个人被掀得飞出去，重重摔在冻土上。',
      '等你爬起来，它已经停下了——它不要你的命，只要你滚远点。'
    ];
  } else if (choice === 'hold') {
    // 站住 + 大吼：宣告不怕。可能逼退，也可能彻底激怒
    if (Math.random() < (wasCharging ? 0.35 : 0.65)) {
      posture = POSTURE_RETREAT;
      damage = 0;
      title = '【站住大吼】';
      lines = [
        '你没动。迎着它，把嗓子里的气全吼了出去——声音在荒原上炸开。',
        '它在离你几步的地方刹住，耳朵张了一下，又收回去。',
        '它掉头了。成年象把幼象拢到中间，慢慢走开——你赌赢了这一回。'
      ];
    } else {
      posture = 'charging';
      damage = wasCharging ? 26 : 14;
      title = '【站住大吼】';
      lines = [
        '你没动，扯着嗓子朝它吼。',
        '它根本没停。肩膀一沉，重重撞在你身上——你被撞飞出去，肋骨处一阵剧痛。',
        '它没再补第二下，甩了甩鼻子走开了。'
      ];
    }
  } else {
    // retreat：慢慢退开。大概率安全，但不是百分之百
    if (Math.random() < 0.85) {
      posture = 'assessing';
      damage = 0;
      title = '【慢慢退开】';
      lines = [
        '你压着步子，眼睛不离它，一步一步往后退。',
        '它盯着你看了很久，耳朵慢慢放下来，重新低头去掀冻土。',
        '你退远了。它没追。'
      ];
    } else {
      posture = 'warning';
      damage = 8;
      title = '【慢慢退开】';
      lines = [
        '你往后退，脚下一滑踩碎了枯枝——啪的一声。',
        '它猛地转过来，鼻子一甩扫在你肩上，你踉跄着跌坐在地。',
        '它没追上来，只是又冲你扬了扬耳朵。'
      ];
    }
  }

  h.posture = posture;
  h.postureAt = now;
  if (posture !== 'charging') h.chargeWhy = null;
  save();
  return { ok: true, posture, postureName: POSTURE_NAMES[posture], wasCharging, damage, title, lines };
}

module.exports = {
  init,
  state,
  tick,
  save,
  describeNearby,
  checkPathEvents,
  sightHint,
  triggerStampede,
  checkPitCollisions,
  cleanStampede,
  trapFromHerd,
  tickTrapped,
  getTrappedNearby,
  herdThreatAt,
  approachRisk,
  stageName,
  trapped,
  saveTrapped,
  attemptSpear,
  // —— 象群对人的姿态阶梯 ——
  updateAwareness,
  probeHerd,
  describePosture,
  resolveCharge,
  noticeRange,
  windFrom,
  windVector,
  noticeRange,
  noticeRangeFor,
  POSTURE_NAMES,
  estimateMeat,
  SPEAR_TARGETS,
  KINDS,
  // —— 兽道与饮水规律 ——
  circuitInfo,
  beastTrailMatch,
  BEASTTRAIL_PX,
  // —— 危险记忆（docs/trap-reuse-and-mammoth-memory.md §三）——
  recordDanger,
  dangerActive,
  dangerRefusal,
  dropOldestDanger,
  // —— 象群生命周期（v0.4.8 起；v0.4.9 加年龄结构 + 性别；v0.7.0 加 K-选择恢复曲线）——
  tickLifecycle,
  evaluateLifecycleStep,
  recentHuntingPressure,
  onHerdLoss,
  spawnMigrationHerds,
  herdHasCalves,
  seasonOf,
  drainNotices,
  drainNaturalDeaths,
  initAges,
  agesTotal,
  breedersOf,
  structureBroken,
  AGE_BANDS,
  AGE_LABEL,
  HUNT_TAKE_ORDER,
  HERD_CAPACITY,
  effectiveCapacity,
  HERD_DEFAULT_COUNT,
  HERD_THRIVING,
  HERD_STABLE,
  HERD_STRESSED,
  // —— P1 Level C：线下运营只读导出接口 ——
  exportForOffline,
  // —— Level D-3：L3 部落集体决策钩子 ——
  setTribePolicy,
};

/** P1 Level C：给线下运营活动用的**只读导出**（绝不反写服务器）
 *  调用方（线下运营脚本 / 直播素材工具）可以传 { nowMs } 来拿快照
 *  返回值里**没有任何物理修改能力**——纯数值快照
 *  见 docs/00-服务器史诗/线下运营与社会历史意义-2026-09-21.md §七 */
function exportForOffline(opts = {}) {
  const nowMs = opts.nowMs || Date.now();
  // 只统计 mammoth 群（deer 鹿群不算猛犸灭绝叙事的一部分）
  const mammothsAlive = state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
  const totalMammoth = mammothsAlive.reduce((s, h) => s + h.count, 0);
  let totalCapacity = 0;
  try {
    // 只算 mammoth 群的承载量
    totalCapacity = state.herds
      .filter(h => h.kind === 'mammoth')
      .reduce((s, h) => s + (effectiveCapacity('mammoth', nowMs) || h.capacity || 12), 0);
  } catch (e) { /* ecology 未 init 时 fallback */ }
  const popDensity = totalCapacity > 0 ? totalMammoth / totalCapacity : 1;

  // 只导出 mammoth 群的"摘要"，不导完整 ages 明细（防止线下运营手改）
  const herdSnapshots = mammothsAlive.map(h => ({
    name: h.name,
    count: h.count,
    status: h.status,
    stress: h.stressed ? true : false,
    structureBroken: structureBroken(h),
    irrecoverable: !!h.irrecoverable,
    breeders: breedersOf(h),
    lastBirthAt: h.lastBirthAt || 0,
    lastDeathAt: h.lastDeathAt || 0,
    lastRaidAt: h.lastRaidAt || 0,
  }));

  return {
    exportedAt: nowMs,
    summary: {
      totalMammothAlive: totalMammoth,
      totalHerdsAlive: mammothsAlive.length,
      totalHerdsEver: state.herds.length,
      popDensity: Math.round(popDensity * 100),  // 整数百分比（无数值化——运营自己用，不给玩家）
      // 全局压力（累计值，不是百分比）
      humanPressure: Math.round(state.global.pressure.human),
      climatePressure: Math.round(state.global.pressure.climate * 100) / 100,
    },
    herds: herdSnapshots,
    extinction: {
      extinctAt: state.global.extinctAt || 0,
      attribution: state.global.extinctAttribution,  // null 表示还没全灭
    },
    naturalDeathsCount: state.naturalDeaths.length,
  };
}


// ============ Level D-3: L3 部落集体决策钩子 ============
/** 设置部落集体狩猎政策（L3 部落决策引擎/线下运营工具调用）。
 *  @param {object|null} policy
 *  @param {number} [policy.huntBoost=1.0]  狩猎压力系数：0.0=完全不计入 / 0.3=只计30% / 1.0=正常
 *                                           例：部落协商"今年停猎猛犸"→ { huntBoost: 0.3 }
 *  不传 / null → 恢复默认（不影响）
 *  注意：这个政策**不持久化**——L3/运营重启后需要重新设置。
 *  为什么：部落政策是临时性的（"今年停猎"只停一年），不应该永久挂在 .data 里。
 */
function setTribePolicy(policy) {
  if (policy == null) {
    state.global.tribePolicy = null;
    console.log('[fauna] 部落政策已重置');
  } else {
    // 只白名单允许的字段，防止运营/L3 引擎误写其他东西
    const clean = {};
    if (typeof policy.huntBoost === 'number' && policy.huntBoost >= 0 && policy.huntBoost <= 2) {
      clean.huntBoost = policy.huntBoost;
    }
    state.global.tribePolicy = Object.keys(clean).length > 0 ? clean : null;
    console.log('[fauna] 部落政策已设置: ' + JSON.stringify(state.global.tribePolicy));
  }
}
