/**
 * 全局生态状态 v1（狩猎压力 + 象群情绪反抗）
 *
 * 设计目标：玩家集体狩猎行为持久影响世界，象群情绪随压力升级，
 * 后续围猎难度递增（惊扰所需次数增加）。
 *
 * v1 边界：
 * - 只做"情绪反抗影响围猎难度"，不做象群总数减少/迁徙/灭绝/繁衍（v2）
 * - 压力随狩猎成功累积，无自然时间衰减（v2 加衰减）
 * - 全局单实例，所有房间共享同一份生态状态
 *
 * 持久化：server/.data/ecology/world.json
 */

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const { config } = require('./config');
const civilization = require('./civilization');

// ============ 常量 ============

// 狩猎压力 → 象群情绪阈值
const PRESSURE_ALERT = 3;       // 成功 3 次进入警觉
const PRESSURE_RESISTING = 8;   // 成功 8 次进入反抗
const PRESSURE_FLEEING = 15;    // 成功 15 次进入逃逸迁徙

// 象群情绪 → 惊扰至分割所需次数
const STARTLE_BY_MOOD = {
  calm: 3,       // 平静期：3 次惊扰分割兽群
  alert: 4,      // 警觉期：4 次
  resisting: 5,  // 反抗期：5 次
  fleeing: 6     // 逃逸期：6 次
};

// 情绪中文名
const MOOD_NAMES = {
  calm: '平静',
  alert: '警觉',
  resisting: '反抗',
  fleeing: '逃逸迁徙'
};

// ============ 状态 ============

const ECOLOGY_DIR = path.join(dataRoot(), 'ecology');
const WORLD_FILE = path.join(ECOLOGY_DIR, 'world.json');

// 玩家增长统计用的常量
const DAY_MS = 24 * 3600 * 1000;

// —— 驯化/广谱化进度（P1 · eraGate:2 才累积）——
// 滚动窗口：统计近 N 天的采集事件，看"同一植物种类占比"是否占主导。
const DOMEST_WINDOW_DAYS = 30;          // 采集事件滚动窗口（天）
const DOMEST_HISTORY_CAP = 200;         // 历史事件上限（防内存膨胀）
const DOMEST_DECAY_HALFLIFE_DAYS = 60;  // 长期不专采 → 进度半衰期（天）
const DOMEST_APPROACH_PER_DAY = 0.03;   // 每期向 target 靠近的速率（0.03/天 ≈ 23 天到 50%）
const DOMEST_DOMINANT_MIN = 0.5;        // 主导种类占比 ≥ 50% 才算"专采"

// 内存中的全局生态状态
let world = null;

function defaultWorld() {
  return {
    huntingPressure: 0,   // 全局狩猎压力（成功 +1）
    huntSuccessCount: 0,  // 全局成功狩猎总次数
    huntFailCount: 0,     // 全局失败/撤离总次数
    worldEpoch: null,     // 游戏元年（世界首次启动时刻）；首次 load 时设为 now
    updatedAt: Date.now(),
    // —— 玩家增长历史（Level B-2：netPlayerGrowth 联动）——
    // playerHistory: [{ t, total, online }]  total=注册角色总数（单调增，新玩家涌入代理）
    playerHistory: [],
    peakPlayerGrowth: 0,  // 历史峰值净增长速率（玩家/天），用于 D4 门控
    // —— L1：籽与芽（农耕起源的触发点，见 config.seed）——
    // seedDrops: [{ x, y, at, dueAt }]  嚼剩/落下的籽，到 dueAt 才判定发不发芽
    seedDrops: [],
    // sprouts:   [{ id, x, y, at, withersAt, tendedAt }]  已出芽；过 withersAt 无人理会即枯
    sprouts: [],
    firstSproutAt: 0,      // 世界上第一次出芽的时刻（编年史用；0=还没发生过）
    // —— P1：驯化/广谱化进度（L1 后端数值，不弹给玩家；eraGate:2 才累积）——
    domesticationProgress: 0,   // [0,1] 全局生态级驯化进度
    // gatherHistory: [{ at, species }] 近期采集事件滚动窗（专采同一种的行为统计）
    gatherHistory: [],
    lastDomesticationTick: 0,    // 上次 tickDomestication 的时刻（算 dt 用）
  };
}

// ============ 持久化 ============

function ensureDir() {
  if (!fs.existsSync(ECOLOGY_DIR)) {
    fs.mkdirSync(ECOLOGY_DIR, { recursive: true });
  }
}

function load() {
  try {
    if (fs.existsSync(WORLD_FILE)) {
      world = persist.readJson(WORLD_FILE, '[ecology] 全局生态') || {};
      // 兼容旧字段
      if (typeof world.huntingPressure !== 'number') world.huntingPressure = 0;
      if (typeof world.huntSuccessCount !== 'number') world.huntSuccessCount = 0;
      if (typeof world.huntFailCount !== 'number') world.huntFailCount = 0;
      if (!Array.isArray(world.playerHistory)) world.playerHistory = [];
      if (typeof world.peakPlayerGrowth !== 'number') world.peakPlayerGrowth = 0;
      // L1：籽与芽（旧存档没有这两个字段）
      if (!Array.isArray(world.seedDrops)) world.seedDrops = [];
      if (!Array.isArray(world.sprouts)) world.sprouts = [];
      if (typeof world.firstSproutAt !== 'number') world.firstSproutAt = 0;
      // P1：驯化进度（旧存档没有这三个字段）
      if (typeof world.domesticationProgress !== 'number') world.domesticationProgress = 0;
      if (!Array.isArray(world.gatherHistory)) world.gatherHistory = [];
      if (typeof world.lastDomesticationTick !== 'number') world.lastDomesticationTick = 0;
    } else {
      world = defaultWorld();
      save();
    }
  } catch (e) {
    console.error('[ecology] 加载失败，使用默认状态:', e.message);
    world = defaultWorld();
  }
  if (!world.worldEpoch) { world.worldEpoch = Date.now(); save(); }
  return world;
}

function save() {
  if (!world) return;
  try {
    ensureDir();
    world.updatedAt = Date.now();
    persist.writeJsonAtomic(WORLD_FILE, world, '[ecology] 全局生态');
  } catch (e) {
    console.error('[ecology] 保存失败:', e.message);
  }
}

// ============ 压力与情绪计算 ============

/**
 * 根据狩猎压力计算象群情绪
 */
function getMood(pressure = world.huntingPressure) {
  if (pressure >= PRESSURE_FLEEING) return 'fleeing';
  if (pressure >= PRESSURE_RESISTING) return 'resisting';
  if (pressure >= PRESSURE_ALERT) return 'alert';
  return 'calm';
}

/**
 * 当前象群情绪下，惊扰至兽群分割所需次数
 */
function getStartleThreshold(mood = getMood()) {
  return STARTLE_BY_MOOD[mood] || STARTLE_BY_MOOD.calm;
}

// ============ 事件更新 ============

/**
 * 狩猎成功：压力 +1
 */
function onHuntSuccess() {
  if (!world) load();
  world.huntingPressure += 1;
  world.huntSuccessCount += 1;
  save();
  return snapshot();
}

/**
 * 狩猎失败/撤离：压力不变（失败不增加压力，但计次数）
 * v2 可考虑失败也增加少量压力
 */
function onHuntFail() {
  if (!world) load();
  world.huntFailCount += 1;
  save();
  return snapshot();
}

/**
 * 驱赶/惊扰（滚石、呐喊、火把等）：压力 +0.3（比猎杀轻，但会累积）
 * 用于围猎前置驱赶阶段——多次驱赶叠加会抬高象群警觉度
 */
function onStampede(source) {
  if (!world) load();
  world.huntingPressure += 0.3;
  world.stampedeCount = (world.stampedeCount || 0) + 1;
  save();
  return snapshot();
}

// ============ 对外快照 ============

function snapshot() {
  if (!world) load();
  const mood = getMood();
  return {
    huntingPressure: world.huntingPressure,
    huntSuccessCount: world.huntSuccessCount,
    huntFailCount: world.huntFailCount,
    mood,
    moodName: MOOD_NAMES[mood],
    startleThreshold: getStartleThreshold(mood),
    updatedAt: world.updatedAt
  };
}

// ============ 栖息地收缩（P1 Level B）============

const MONTH_MS = 30 * 24 * 3600 * 1000;
const DEFAULT_SHRINK_CURVE = [
  [0, 1.0], [3, 0.9], [6, 0.7], [9, 0.4], [12, 0.2], [15, 0.1]
];

/** 草原收缩曲线插值：月数 → 草原比例 [minRatio, 1.0] */
function grasslandRatioAtMonths(months) {
  const curve = (config.extinction && config.extinction.shrinkCurve) || DEFAULT_SHRINK_CURVE;
  const minRatio = (config.extinction && config.extinction.minRatio) || 0.1;
  if (months <= curve[0][0]) return curve[0][1];
  const last = curve[curve.length - 1];
  if (months >= last[0]) return last[1];
  for (let i = 0; i < curve.length - 1; i++) {
    const [m0, r0] = curve[i], [m1, r1] = curve[i + 1];
    if (months >= m0 && months <= m1) {
      const t = (months - m0) / (m1 - m0);
      return r0 + (r1 - r0) * t;
    }
  }
  return last[1];
}

/** 当前草原比例（栖息地收缩度）。now 可注入，便于 _verify 测试。 */
function grasslandRatio(now = Date.now()) {
  if (!world) load();
  const epoch = world.worldEpoch || now;
  const months = Math.max(0, (now - epoch) / MONTH_MS);
  return grasslandRatioAtMonths(months);
}

/** 仅供测试 / 首启控制：设定游戏元年（默认首次 load 时取 now）。 */
function setWorldEpoch(ts) {
  if (!world) load();
  world.worldEpoch = ts;
  save();
}

// ============ 玩家增长统计（Level B-2：netPlayerGrowth 联动）============

/** 近 sampleWindowDays 窗口的净增长速率（玩家/天），可正可负。
 *  start = 窗口内最早一条样本；rate = (当前总数 - start.total) / 窗口天数。 */
function computePlayerGrowthRate(hist, now) {
  if (!hist || hist.length < 2) return 0;
  const winDays = (config.extinction && config.extinction.migration && config.extinction.migration.sampleWindowDays) || 7;
  const winMs = winDays * DAY_MS;
  const cutoff = now - winMs;
  let start = hist[0];
  for (const s of hist) { if (s.t >= cutoff) { start = s; break; } }
  const cur = hist[hist.length - 1];
  const days = Math.max(1, (now - start.t) / DAY_MS);
  return (cur.total - start.total) / days;
}

/** 记录一次玩家计数（由 index.js 每轮 fauna.tick 调用）。
 *  - 采样节流：距上次样本不足 sampleIntervalMin 则跳过（避免 60s/tick 把历史撑爆）
 *  - 限长 historyCap；每次落样本时更新 peakPlayerGrowth 并持久化 */
function recordPlayerCount(total, online, now = Date.now()) {
  if (!world) load();
  if (!Array.isArray(world.playerHistory)) world.playerHistory = [];
  const intervalMin = (config.extinction && config.extinction.migration && config.extinction.migration.sampleIntervalMin) || 60;
  const last = world.playerHistory[world.playerHistory.length - 1];
  if (last && now - last.t < intervalMin * 60000) return; // 节流：未到采样间隔，跳过
  world.playerHistory.push({ t: now, total: total, online: online });
  const cap = (config.extinction && config.extinction.migration && config.extinction.migration.historyCap) || 400;
  if (world.playerHistory.length > cap) world.playerHistory = world.playerHistory.slice(-cap);
  const rate = computePlayerGrowthRate(world.playerHistory, now);
  if (rate > (world.peakPlayerGrowth || 0)) world.peakPlayerGrowth = rate;
  save();
}

/** 当前净增长速率（玩家/天）。D4 门控：netPlayerGrowth < peak × lowGrowthStopRatio → 停止刷新外来象群。 */
function netPlayerGrowth(now = Date.now()) {
  if (!world) load();
  return computePlayerGrowthRate(world.playerHistory, now);
}

/** 历史峰值净增长速率（玩家/天）。 */
function peakPlayerGrowth() {
  if (!world) load();
  return world.peakPlayerGrowth || 0;
}

// ============ L1：籽与芽（农耕起源的触发点）============
//
// 【设计红线】这里只做"世界里有芽"这个**事实**：籽掉进土里、过些天可能出芽、没人理会会枯。
//   不做种植玩法、不做产量、不给玩家弹任何数字。芽是给 L2 `seed_curious` neuron 的输入信号，
//   firing 的结果是"部落里有人想去看看/试试"——**能不能种出来是玩家社群自己的事**（L4 抽象层）。
// 平衡量全部在 `config.seed`。

/** 掉落一颗籽（玩家嚼浆果/采集时把籽留在了这里）。不保证发芽——多数籽活不下来。 */
function dropSeed(x, y, now = Date.now()) {
  if (!world) load();
  const S = config.seed;
  if (!S || !S.enabled) return { ok: false, reason: 'disabled' };
  if (!Array.isArray(world.seedDrops)) world.seedDrops = [];
  const cap = S.maxDrops || 40;
  if (world.seedDrops.length >= cap) world.seedDrops.shift();
  const lo = (S.sproutDelayMinDays || 3) * DAY_MS;
  const hi = Math.max(lo, (S.sproutDelayMaxDays || 7) * DAY_MS);
  const delay = lo + Math.random() * (hi - lo);
  world.seedDrops.push({
    x: Math.round(x), y: Math.round(y),
    at: now, dueAt: now + delay
  });
  save();
  return { ok: true, dueAt: now + delay };
}

/** 推进籽与芽（由 world 主循环定期调用；离线补算也走这里，now 可注入）。 */
function tickSprouts(now = Date.now()) {
  if (!world) load();
  const S = config.seed;
  if (!S || !S.enabled) return { sprouted: 0, withered: 0 };
  if (!Array.isArray(world.seedDrops)) world.seedDrops = [];
  if (!Array.isArray(world.sprouts)) world.sprouts = [];

  let sprouted = 0, withered = 0;

  // 1) 到期的籽 → 判定发不发芽
  const pending = [];
  for (const d of world.seedDrops) {
    if (now < d.dueAt) { pending.push(d); continue; }
    if (Math.random() < (S.sproutChance || 0)) {
      if (world.sprouts.length < (S.maxSprouts || 12)) {
        world.sprouts.push({
          id: 'sprout_' + now + '_' + Math.floor(Math.random() * 1e6),
          x: d.x, y: d.y, at: now,
          withersAt: now + (S.witherDays || 10) * DAY_MS,
          tendedAt: 0
        });
        if (!world.firstSproutAt) world.firstSproutAt = now;
        sprouted++;
      }
      // 满了就静默丢弃（世界不堆芽）
    }
    // 没发芽的籽就此烂掉
  }
  world.seedDrops = pending;

  // 2) 过了枯死期的芽 → 移除
  const alive = [];
  for (const s of world.sprouts) {
    if (now >= (s.withersAt || 0)) { withered++; continue; }
    alive.push(s);
  }
  world.sprouts = alive;

  if (sprouted || withered) save();
  return { sprouted, withered };
}

/** 当前活着的芽（只读副本） */
function sprouts() {
  if (!world) load();
  return (world.sprouts || []).map(s => ({ ...s }));
}

/** 附近的芽（叙事可见半径内）。now 用于剔除已枯的。 */
function sproutsNear(x, y, radiusPx, now = Date.now()) {
  const r = radiusPx != null ? radiusPx : (config.seed && config.seed.noticeRadiusPx) || 120;
  const r2 = r * r;
  return sprouts().filter(s => {
    if (now >= (s.withersAt || 0)) return false;
    const dx = s.x - x, dy = s.y - y;
    return dx * dx + dy * dy <= r2;
  });
}

/** 照料一株芽（浇水/培土）→ 延后枯死期。返回是否找得到这株芽。 */
function tendSprout(id, now = Date.now()) {
  if (!world) load();
  const S = config.seed;
  const s = (world.sprouts || []).find(v => v.id === id);
  if (!s || now >= (s.withersAt || 0)) return { ok: false };
  s.withersAt = now + (S.witherDays || 10) * DAY_MS + ((S.tendExtendDays || 7) * DAY_MS);
  s.tendedAt = now;
  save();
  return { ok: true, withersAt: s.withersAt };
}

/** 世界上第一次出芽的时刻（编年史用；0=还没发生过） */
function firstSproutAt() {
  if (!world) load();
  return world.firstSproutAt || 0;
}

// ============ P1：驯化/广谱化进度（L1 后端数值，不弹给玩家）============
//
// 【设计红线】这是 L1 后端数值，**不弹给玩家**、不出现在观察里。
//   它喂给 C6 domestication_drift neuron 的 DOMESTICATION_PROGRESS dendrite，
//   firing 的结果是叙事提示（"老去那几丛"），不强制行为。
//   eraGate:2 之前恒 0（stage1 不累积，门禁挂好、stage 推进自然苏醒）。

/** 记录一次采集植物的行为（玩家摘野果/挖根/采籽时调用）。
 *  species：植物种类 id（如 'berry' / 'tubers'）。用于统计"专采同一种"的占比。 */
function noteGather(species, now = Date.now()) {
  if (!world) load();
  if (!Array.isArray(world.gatherHistory)) world.gatherHistory = [];
  world.gatherHistory.push({ at: now, species: String(species || 'unknown') });
  if (world.gatherHistory.length > DOMEST_HISTORY_CAP) {
    world.gatherHistory = world.gatherHistory.slice(-DOMEST_HISTORY_CAP);
  }
  save();
}

/** 计算近窗口内"主导植物种类占比" [0,1]。无数据返回 0。 */
function _dominantConcentration(now) {
  const cutoff = now - DOMEST_WINDOW_DAYS * DAY_MS;
  const counts = {};
  let total = 0;
  for (const g of world.gatherHistory) {
    if (g.at < cutoff) continue;
    counts[g.species] = (counts[g.species] || 0) + 1;
    total++;
  }
  if (total === 0) return 0;
  let dominant = 0;
  for (const k in counts) if (counts[k] > dominant) dominant = counts[k];
  return dominant / total;
}

/** 推进驯化进度（由 world 主循环定期调用；now 可注入便于测试）。
 *  - stage1（eraGate:2 未解锁）：进度恒归 0，不累积
 *  - stage≥2：按近窗口主导种类占比向 target 靠近；长期不专采则指数衰减 */
function tickDomestication(now = Date.now()) {
  if (!world) load();
  if (!Array.isArray(world.gatherHistory)) world.gatherHistory = [];

  // eraGate:2 门禁：stage1 恒 0
  const unlocked = civilization.unlocked(2);
  if (!unlocked) {
    if (world.domesticationProgress !== 0 || world.gatherHistory.length > 0) {
      world.domesticationProgress = 0;
      // stage1 不清空历史（stage 推进后历史还在），只不累积
      save();
    }
    world.lastDomesticationTick = now;
    return { progress: 0, stage: 1 };
  }

  // dt（天）
  let dtDays = 0;
  if (world.lastDomesticationTick > 0) {
    dtDays = Math.max(0, (now - world.lastDomesticationTick) / DAY_MS);
  }
  world.lastDomesticationTick = now;

  const conc = _dominantConcentration(now);
  let prev = world.domesticationProgress || 0;

  if (conc >= DOMEST_DOMINANT_MIN) {
    // 有主导种类 → 向 concentration 靠近（专采越多，目标越高）
    const target = conc;
    const k = Math.min(1, DOMEST_APPROACH_PER_DAY * dtDays);
    world.domesticationProgress = prev + (target - prev) * k;
  } else {
    // 无主导种类 / 无采集 → 指数衰减（半衰期风格，与 POPULATION_PRESSURE 一致）
    if (dtDays > 0) {
      world.domesticationProgress = prev * Math.pow(0.5, dtDays / DOMEST_DECAY_HALFLIFE_DAYS);
    }
  }
  world.domesticationProgress = Math.max(0, Math.min(1, world.domesticationProgress));
  save();
  return { progress: world.domesticationProgress, stage: 2, concentration: conc };
}

/** 当前驯化进度 [0,1]（供 neuron dendrite 归一化调用）。
 *  eraGate:2 之前恒返回 0。 */
function getDomesticationProgress() {
  if (!world) load();
  if (!civilization.unlocked(2)) return 0;
  return world.domesticationProgress || 0;
}

// ============ 初始化 ============

// 模块加载时立即读取（同步，确保服务启动时可用）
load();

module.exports = {
  load,
  save,
  snapshot,
  grasslandRatio,
  setWorldEpoch,
  recordPlayerCount,
  netPlayerGrowth,
  peakPlayerGrowth,
  // —— L1：籽与芽 ——
  dropSeed,
  tickSprouts,
  sprouts,
  sproutsNear,
  tendSprout,
  firstSproutAt,
  // —— P1：驯化/广谱化进度 ——
  noteGather,
  tickDomestication,
  getDomesticationProgress,
  getMood,
  getStartleThreshold,
  onHuntSuccess,
  onHuntFail,
  onStampede,
  MOOD_NAMES,
  STARTLE_BY_MOOD,
  PRESSURE_ALERT,
  PRESSURE_RESISTING,
  PRESSURE_FLEEING,
  ECOLOGY_DIR
};
