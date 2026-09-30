// traps.js - 全局共享陷阱层（无环依赖模块）
// ============================================================================
// 【定位】坑是世界共享的物理事实，但用途是私有知识：
//   - 本模块只维护"哪里有一个坑/机关"这一物理事实（位置/类型/归属），
//     供 construction（完工登记）、world（象群碰撞）、trap_trigger（状态迁移）三方共用。
//   - 不 require world / construction / trap_trigger，避免循环依赖；只 require explore（只读比例尺）。
//   - 用途推断（"这坑是干嘛的"）由 world.scoutSurvey 按玩家身份+私有知识自行判断，不在本层。
//
// 【字段】
//   id        与玩家私有 mark.id 一致（trap_<playerId>_<ts>），便于双向对齐/删除
//   type      big_pit（猎象陷坑）| boulder（猎象滚石）| deadfall（落石陷阱）
//   name      与 mark.name 一致（fauna.checkPitCollisions 认 name==='猎象陷坑'）
//   x,y       坑位像素坐标
//   ownerId / ownerName  归属（私有：普通玩家侦查时不得暴露名字）
//   trapState armed | prey | misfired | wounded（deadfall 状态机）
//             big_pit：armed（完好待发）| broken（已触发、伪装破损，可修复复用，docs/trap-reuse-and-mammoth-memory.md §二）
//   createdAt 完工时刻
//   uses        已触发次数（内部统计，复用价值叙事用，不外显数字）
//   disturbance 人工扰动痕迹强度（反复建造/修复会加重，高阶动物更易识破——给猛犸象记忆用）
//   repair      { stage, stageStartedAt } 修复进度（物理事实落共享层，随 traps.json 持久化；null=未在修）
//
// 【持久化】内存数组 + 落盘 .data/world/traps.json；world.init() 时 load()。
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const explore = require('./explore');
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const TRAPS_FILE = path.join(WORLD_DIR, 'traps.json');

// 内存：世界上所有已登记的陷阱（位置共享，用途私有）
let traps = [];

function ensureDir() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

/** 从 traps.json 载入；文件不存在即空层 */
function load() {
  traps = [];
  if (!fs.existsSync(TRAPS_FILE)) return;
  try {
    const data = persist.readJson(TRAPS_FILE, '[traps] 共享陷阱') || {};
    if (Array.isArray(data.traps)) traps = data.traps;
  } catch (e) {
    console.error('[traps] 共享陷阱加载失败：', e.message);
  }
}

/** 落盘（写失败不影响游戏，仅日志） */
function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(TRAPS_FILE, { savedAt: Date.now(), traps }, '[traps] 共享陷阱');
  } catch (e) {
    console.error('[traps] 共享陷阱落盘失败：', e.message);
  }
}

/**
 * 登记/更新一条陷阱（按 id 去重：重复登记即覆盖，保证多入口一致）。
 * @param {object} info {id,type,name,x,y,ownerId,ownerName,trapState,createdAt}
 */
function addTrap(info) {
  const t = {
    id: info.id,
    type: info.type,                 // big_pit | boulder | deadfall
    name: info.name,                 // 猎象陷坑 / 猎象滚石 / 落石陷阱
    x: Math.round(info.x),
    y: Math.round(info.y),
    ownerId: info.ownerId || null,
    ownerName: info.ownerName || null,
    trapState: info.trapState || 'armed',
    createdAt: info.createdAt || Date.now(),
    uses: info.uses || 0,               // 已触发次数
    disturbance: info.disturbance || 0, // 人工扰动痕迹强度
    repair: info.repair || null,        // big_pit 修复进度 { stage, stageStartedAt }
    onTrailBend: !!info.onTrailBend,    // 卡在已确认兽道转弯处 → 落坑概率提升
    onTrail: !!info.onTrail             // 落在已确认兽道上（非转弯）
  };
  const idx = traps.findIndex(x => x.id === t.id);
  if (idx >= 0) traps[idx] = t;
  else traps.push(t);
  save();
  return t;
}

/** 按 id 移除陷阱；命中即落盘。返回是否真的删到了 */
function removeTrap(id) {
  const before = traps.length;
  traps = traps.filter(x => x.id !== id);
  const removed = traps.length !== before;
  if (removed) save();
  return removed;
}

/** 只更新 trapState（deadfall 状态机迁移时用） */
function updateTrapState(id, state) {
  const t = traps.find(x => x.id === id);
  if (!t) return false;
  t.trapState = state;
  save();
  return true;
}

/** 按 id 取单条陷阱（引用，非副本——调用方可直接读 repair/uses 等字段） */
function getTrap(id) {
  return traps.find(x => x.id === id) || null;
}

/** 合并更新任意字段（陷阱触发转破损 / 修复进度推进 / 扰动累加），命中即落盘 */
function patchTrap(id, patch) {
  const t = traps.find(x => x.id === id);
  if (!t) return false;
  Object.assign(t, patch);
  save();
  return true;
}

/** 全部陷阱（只读副本） */
function allTraps() {
  return traps.slice();
}

/**
 * 找 (x,y) 半径 px（含）内的共享陷阱。
 * @param {number} px 像素半径（调用方用 explore.PX_PER_METER 把米换算进来）
 */
function nearby(x, y, px) {
  const r = Math.max(0, Number(px) || 0);
  return traps.filter(t => explore.distancePx(x, y, t.x, t.y) <= r);
}

module.exports = {
  addTrap, removeTrap, updateTrapState, getTrap, patchTrap,
  allTraps, nearby,
  load, save,
  FILE: TRAPS_FILE
};
