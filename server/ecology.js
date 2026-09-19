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
const { dataRoot } = require('./_dataRoot');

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

// 内存中的全局生态状态
let world = null;

function defaultWorld() {
  return {
    huntingPressure: 0,   // 全局狩猎压力（成功 +1）
    huntSuccessCount: 0,  // 全局成功狩猎总次数
    huntFailCount: 0,     // 全局失败/撤离总次数
    updatedAt: Date.now()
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
      const raw = fs.readFileSync(WORLD_FILE, 'utf-8');
      world = JSON.parse(raw);
      // 兼容旧字段
      if (typeof world.huntingPressure !== 'number') world.huntingPressure = 0;
      if (typeof world.huntSuccessCount !== 'number') world.huntSuccessCount = 0;
      if (typeof world.huntFailCount !== 'number') world.huntFailCount = 0;
    } else {
      world = defaultWorld();
      save();
    }
  } catch (e) {
    console.error('[ecology] 加载失败，使用默认状态:', e.message);
    world = defaultWorld();
  }
  return world;
}

function save() {
  if (!world) return;
  try {
    ensureDir();
    world.updatedAt = Date.now();
    fs.writeFileSync(WORLD_FILE, JSON.stringify(world, null, 2), 'utf-8');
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

// ============ 初始化 ============

// 模块加载时立即读取（同步，确保服务启动时可用）
load();

module.exports = {
  load,
  save,
  snapshot,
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
