// persist.js - 房间状态持久化模块
// 每个房间状态以 JSON 文件存储：server/.data/rooms/<roomId>.json
// 设计目标：进程重启后玩家可凭 roomId 重连续接，元素库存/陷阱状态/消息历史保留
// 地图元数据本身不持久化（map.json 是静态文件，所有房间共用）

const fs = require('fs');
const path = require('path');

// 持久化根目录（server/.data/）
const DATA_DIR = path.join(__dirname, '.data');
const ROOMS_DIR = path.join(DATA_DIR, 'rooms');

// debounce 写入定时器：roomId -> timeoutId
const writeTimers = new Map();
const WRITE_DEBOUNCE_MS = 500;  // 500ms 内多次变更合并为一次写入

// ============ 初始化目录 ============
// 启动时确保目录存在（递归创建，不抛异常）
function ensureDirs() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(ROOMS_DIR)) fs.mkdirSync(ROOMS_DIR, { recursive: true });
  } catch (err) {
    console.warn(`[persist] 创建数据目录失败：${err.message}`);
  }
}

// ============ 序列化 / 反序列化 ============
// 把 RoomState 序列化为可持久化的对象
// 注意：players 中的 socket.id 是会话级别的，重启后无意义，所以只持久化 bots 与元素状态、消息历史
function serializeForPersistence(room) {
  if (!room) return null;
  return {
    version: 1,
    roomId: room.roomId,
    creatorId: room.creatorId,           // 创建者 socket.id（重启后失效，仅作记录）
    createdAt: room.createdAt,
    lastActiveAt: room.lastActiveAt,
    // 玩家不持久化（socket.id 会话级别，重启后所有人需重新加入）
    // bots 持久化（外部 AI 控制实体）
    bots: [...room.bots.values()].map(b => ({ ...b })),
    // 元素状态持久化（库存/陷阱状态演化，含对局期间动态生成的足迹 track）
    elements: [...(room.elements ? room.elements.values() : [])].map(el => ({ ...el })),
    // 消息历史持久化
    messages: room.messages.slice(),
    // 围猎对局状态与结构化事件日志（对局中断重启后可继续/复盘）
    hunt: room.hunt ? JSON.parse(JSON.stringify(room.hunt)) : null,
    eventLog: (room.eventLog || []).slice(),
    // 离线玩家生存状态（按 name 存，供回归时补算消耗并生成简报）
    offlineLifeStates: room.offlineLifeStates ? JSON.parse(JSON.stringify(room.offlineLifeStates)) : {}
  };
}

// 从持久化对象反序列化为 RoomState（注意：players 是新 Map，需要重新加入）
function deserializeFromPersistence(data) {
  if (!data || data.roomId === undefined) return null;
  const room = {
    roomId: data.roomId,
    creatorId: data.creatorId || null,
    players: new Map(),                 // 玩家不恢复，需要重新加入
    bots: new Map((data.bots || []).map(b => [b.id, b])),
    elements: new Map((data.elements || []).map(el => [el.id, el])),
    messages: (data.messages || []).slice(),
    hunt: data.hunt || null,
    eventLog: data.eventLog || [],
    offlineLifeStates: data.offlineLifeStates || {},
    createdAt: data.createdAt || Date.now(),
    lastActiveAt: data.lastActiveAt || Date.now()
  };
  return room;
}

// ============ API ============
// 异步保存（debounce 500ms）—— 多次快速变更合并为一次写入
function saveDebounced(roomId) {
  if (writeTimers.has(roomId)) {
    clearTimeout(writeTimers.get(roomId));
  }
  const timer = setTimeout(() => {
    writeTimers.delete(roomId);
    saveSync(roomId);
  }, WRITE_DEBOUNCE_MS);
  writeTimers.set(roomId, timer);
}

// 同步立即保存（用于 shutdown / 主动持久化）
function saveSync(roomId, room) {
  const game = require('./game.js');
  const targetRoom = room || game.getRoom(roomId);
  if (!targetRoom) {
    return false;
  }
  const data = serializeForPersistence(targetRoom);
  if (!data) return false;
  const filePath = path.join(ROOMS_DIR, `${roomId}.json`);
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (err) {
    console.warn(`[persist] 保存 房间 ${roomId} 失败：${err.message}`);
    return false;
  }
}

// 删除持久化文件（房间销毁时调用）
function remove(roomId) {
  // 先清 debounce 队列
  if (writeTimers.has(roomId)) {
    clearTimeout(writeTimers.get(roomId));
    writeTimers.delete(roomId);
  }
  const filePath = path.join(ROOMS_DIR, `${roomId}.json`);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`[persist] 删除 房间 ${roomId} 持久化文件失败：${err.message}`);
    return false;
  }
}

// 启动时恢复所有房间
// 遍历 ROOMS_DIR，把所有 .json 文件加载回内存并调用 game.setRoom 回填
// 返回恢复的 roomId 列表
function restoreAll() {
  const game = require('./game.js');
  ensureDirs();
  const restored = [];
  let files = [];
  try {
    files = fs.readdirSync(ROOMS_DIR).filter(f => f.endsWith('.json'));
  } catch (err) {
    console.warn(`[persist] 读取持久化目录失败：${err.message}`);
    return restored;
  }
  for (const file of files) {
    const roomId = file.replace(/\.json$/, '');
    const filePath = path.join(ROOMS_DIR, file);
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const data = JSON.parse(raw);
      const room = deserializeFromPersistence(data);
      if (room) {
        game.setRoom(roomId, room);
        restored.push(roomId);
        console.log(`[persist] 恢复 房间 ${roomId}：bots ${room.bots.size}，elements ${room.elements.size}，messages ${room.messages.length}`);
      }
    } catch (err) {
      console.warn(`[persist] 恢复 房间 ${roomId} 失败：${err.message}`);
    }
  }
  console.log(`[persist] 共恢复 ${restored.length} 个房间`);
  return restored;
}

// 优雅关闭：把所有内存中的 房间 立即写入磁盘
function flushAll() {
  const game = require('./game.js');
  // 清所有 debounce 队列
  for (const timer of writeTimers.values()) {
    clearTimeout(timer);
  }
  writeTimers.clear();
  // 立即写入所有 房间（listRooms 返回 [{roomId, ...}] 数组）
  const roomIds = game.listRooms().map(r => r.roomId);
  for (const roomId of roomIds) {
    saveSync(roomId);
  }
  console.log(`[persist] 优雅关闭：已写入 ${roomIds.length} 个房间`);
}

module.exports = {
  saveDebounced,
  saveSync,
  remove,
  restoreAll,
  flushAll,
  // 暴露常量给测试
  DATA_DIR,
  ROOMS_DIR
};
