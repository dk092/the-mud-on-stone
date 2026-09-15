// game.js - 房间状态、玩家管理、bot 容器、广播快照生成
// 内存存储为主；房间状态通过 persist.js 持久化到 .data/rooms/<roomId>.json
// 地图元数据从 map.json 加载，所有房间共用同一片荒原

const fs = require('fs');  // 用于加载 map.json
const hunt = require('./hunt');  // 围猎对局状态机与复盘（仅操作 RoomState，无循环依赖）
const life = require('./life');  // 玩家生存状态托管（饥饿/口渴/疲劳/体温，1:1 流逝）
const explore = require('./explore');  // MUD 文字探索系统（随机落地/可视报告/托管移动/经验地图）

// ============ 常量配置 ============
const ROOM_ID_LENGTH = 6;          // 房间号长度
const ROOM_ID_MAX_RETRY = 10;     // 房间号冲突最大重试次数
const MSG_HISTORY_CAP = 100;      // 房间消息历史保留上限
const ROOM_EXPIRE_MS = 30 * 60 * 1000; // 房间闲置过期时间 30 分钟
const BOT_LIMIT_PER_ROOM = 10;    // 单房间 bot 数量上限
const CLEANUP_INTERVAL_MS = 60 * 1000; // 清理周期 1 分钟
const CANVAS_W = 800;             // Canvas 宽度（与前端一致）
const CANVAS_H = 500;             // Canvas 高度（与前端一致）

// 岩洞庇护区（南境中部，唯一安全场景）
// 洞内：疲劳恢复 x3、体温恒定、饥饿口渴消耗减半、无失温
const CAVE_AREA = { x: 330, y: 340, width: 130, height: 150 };

/**
 * 判断坐标是否在岩洞庇护区内
 */
function isInCave(x, y) {
  return x >= CAVE_AREA.x && x <= CAVE_AREA.x + CAVE_AREA.width
      && y >= CAVE_AREA.y && y <= CAVE_AREA.y + CAVE_AREA.height;
}
const INTERACT_RANGE = 40;        // 交互有效距离（像素，actor 与元素距离需 <= 此值）
const MAP_FILE = __dirname + '/map.json';  // 全局共用地图文件路径

// 场景元素类型库（按权重随机抽取）
// terrain：地形（侦查返回描述，不可消耗）
// resource：资源点（可采集，有库存）
// trap：陷阱（可被布置/触发）
const ELEMENT_TEMPLATES = [
  { type: 'terrain', subtype: 'rock',    name: '岩石',     desc: '一块风化的花岗岩，表面有远古刻痕。' },
  { type: 'terrain', subtype: 'bush',    name: '灌木丛',   desc: '低矮的灌木，可能藏着小动物。' },
  { type: 'terrain', subtype: 'spring',  name: '泉眼',     desc: '冰凉的泉水从岩缝渗出，是救命的水源。' },
  { type: 'resource', subtype: 'berry',  name: '浆果丛',   desc: '酸涩的红浆果，聊胜于无。',     stock: 5, maxStock: 5 },
  { type: 'resource', subtype: 'wood',   name: '枯木堆',   desc: '干燥的枯枝，过冬的柴火。',     stock: 4, maxStock: 4 },
  { type: 'resource', subtype: 'flint',  name: '燧石矿脉', desc: '灰白色的燧石，可打制石器。',   stock: 3, maxStock: 3 },
  { type: 'trap',     subtype: 'pit',    name: '陷阱坑',   desc: '一个浅坑，可改造为陷阱。',     state: 'idle' }
];

// ============ 内存存储 ============
// Map<roomId, RoomState>
const rooms = new Map();

// socket.id -> roomId 反向索引，便于断线时快速定位
const socketToRoom = new Map();

// ============ 工具函数 ============

// 生成 6 位房间号（大写字母+数字）
function generateRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去除易混淆字符
  let id = '';
  for (let i = 0; i < ROOM_ID_LENGTH; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

// 生成 botId
function generateBotId() {
  return 'bot_' + Math.random().toString(36).slice(2, 10);
}

// 生成 Canvas 上的初始位置（中心附近随机分散，避免堆叠）
function randomPosition() {
  return {
    x: Math.floor(CANVAS_W / 2 + (Math.random() - 0.5) * 200),
    y: Math.floor(CANVAS_H / 2 + (Math.random() - 0.5) * 120)
  };
}

// 生成元素 id（房内唯一，不与地图原始 id 冲突）
function generateElementId() {
  return 'el_' + Math.random().toString(36).slice(2, 8);
}

// ============ 全局地图加载（所有房间共用） ============
// mapState = {
//   loaded: boolean,
//   meta: { worldName, worldSloganZh, worldSloganEn, pixelWidth, pixelHeight, backgroundcolor },
//   regions: [{ id, name, type, x, y, width, height, color, tag }],
//   elementTemplates: [elementTemplate]   // 从 objectgroup "elements" 解析的元素模板
// }
const mapState = { loaded: false, meta: {}, regions: [], elementTemplates: [] };

// Tiled object properties 数组转 KV 对象
function objectPropertiesToProps(obj) {
  const props = {};
  for (const p of obj.properties || []) {
    props[p.name] = p.value;
  }
  return props;
}

// 把 Tiled object（来自 objectgroup "elements"）转为 Element 模板
function tiledObjectToElementTemplate(obj) {
  const props = objectPropertiesToProps(obj);
  const type = props.element_type || 'terrain';
  const tpl = {
    mapId: obj.id,                       // 地图原始 id（参考用）
    type,
    subtype: obj.type,                   // Tiled object.type 字段
    name: obj.name,
    desc: props.desc || '',
    x: Math.floor(obj.x),
    y: Math.floor(obj.y)
  };
  if (type === 'resource') {
    tpl.stock = Number(props.stock) || 0;
    tpl.maxStock = Number(props.max_stock) || tpl.stock;
  } else if (type === 'trap') {
    tpl.state = props.state || 'idle';  // 'idle' | 'armed' | 'triggered'
  }
  return tpl;
}

// 把 Tiled object（来自 objectgroup "regions"）转为地理分区
function tiledObjectToRegion(obj) {
  const props = objectPropertiesToProps(obj);
  return {
    id: obj.id,
    name: obj.name,
    type: obj.type,
    x: obj.x,
    y: obj.y,
    width: obj.width,
    height: obj.height,
    color: props.color || '#2B2622',
    tag: props.tag || ''
  };
}

// 启动时同步加载 map.json；失败则降级到 ELEMENT_TEMPLATES 随机生成
function loadMap() {
  try {
    const raw = fs.readFileSync(MAP_FILE, 'utf-8');
    const data = JSON.parse(raw);
    const metaProps = objectPropertiesToProps(data);
    mapState.meta = {
      worldName: metaProps.world_name || 'The Mud on Stone｜石上泥痕',
      worldSloganZh: metaProps.world_slogan_zh || '',
      worldSloganEn: metaProps.world_slogan_en || '',
      pixelWidth: data.pixelwidth || CANVAS_W,
      pixelHeight: data.pixelheight || CANVAS_H,
      backgroundcolor: data.backgroundcolor || '#2B2622'
    };
    mapState.regions = [];
    mapState.elementTemplates = [];
    for (const layer of data.layers || []) {
      if (layer.type !== 'objectgroup') continue;
      if (layer.name === 'regions') {
        for (const obj of layer.objects || []) {
          mapState.regions.push(tiledObjectToRegion(obj));
        }
      } else if (layer.name === 'elements') {
        for (const obj of layer.objects || []) {
          mapState.elementTemplates.push(tiledObjectToElementTemplate(obj));
        }
      }
    }
    mapState.loaded = true;
    console.log(`[map] 已加载 ${MAP_FILE}`);
    console.log(`[map] 元素模板 ${mapState.elementTemplates.length} 个，地理分区 ${mapState.regions.length} 个`);
  } catch (err) {
    mapState.loaded = false;
    console.warn(`[map] 加载失败：${err.message}，降级到随机生成`);
  }
}

// 房间创建时从 mapState.elementTemplates 拷贝初始元素状态（库存/陷阱状态重置）
// 每个 element 实例获得新的房内唯一 id；mapId 保留作参考
function cloneMapElements() {
  const elements = new Map();
  if (!mapState.loaded || mapState.elementTemplates.length === 0) {
    // fallback：地图未加载时，从 ELEMENT_TEMPLATES 随机生成
    for (let i = 0; i < 8; i++) {
      const tpl = ELEMENT_TEMPLATES[Math.floor(Math.random() * ELEMENT_TEMPLATES.length)];
      const el = {
        id: generateElementId(),
        type: tpl.type,
        subtype: tpl.subtype,
        name: tpl.name,
        desc: tpl.desc,
        x: Math.floor(40 + Math.random() * (CANVAS_W - 80)),
        y: Math.floor(40 + Math.random() * (CANVAS_H - 80))
      };
      if (tpl.type === 'resource') {
        el.stock = tpl.stock;
        el.maxStock = tpl.maxStock;
      } else if (tpl.type === 'trap') {
        el.state = tpl.state;
      }
      elements.set(el.id, el);
    }
    return elements;
  }
  for (const tpl of mapState.elementTemplates) {
    const el = {
      id: generateElementId(),
      mapId: tpl.mapId,
      type: tpl.type,
      subtype: tpl.subtype,
      name: tpl.name,
      desc: tpl.desc,
      x: tpl.x,
      y: tpl.y
    };
    if (tpl.type === 'resource') {
      el.stock = tpl.stock;
      el.maxStock = tpl.maxStock;
    } else if (tpl.type === 'trap') {
      el.state = tpl.state;
    }
    elements.set(el.id, el);
  }
  return elements;
}

// 暴露 mapState 给 index.js（前端通过 /api/map 或 room:state 获取元数据）
function getMapMeta() {
  return {
    loaded: mapState.loaded,
    meta: mapState.meta,
    regions: mapState.regions,
    elementCount: mapState.elementTemplates.length
  };
}

// 房间内重名处理：若 players / bots 中已存在同名，自动加 _2 / _3 后缀
function dedupeName(room, name) {
  const used = new Set([
    ...[...room.players.values()].map(p => p.name),
    ...[...room.bots.values()].map(b => b.name)
  ]);
  if (!used.has(name)) return name;
  let suffix = 2;
  while (used.has(`${name}_${suffix}`)) suffix++;
  return `${name}_${suffix}`;
}

// 返回可直接 emit 的序列化快照
function serializeRoom(room) {
  if (!room) return null;
  // 玩家：暴露生存状态描述（不含数值），像带婴儿一样只给感受
  const players = [...room.players.values()].map(p => ({
    id: p.id, name: p.name, role: p.role, joinedAt: p.joinedAt,
    x: p.x, y: p.y, kind: 'human',
    life: life.describeLife(p.life),
    mapMarks: p.explore ? p.explore.mapMarks : { confirmed: [], suspected: [], path: [] }
  }));
  const bots = [...room.bots.values()].map(b => ({ ...b, kind: 'bot' }));
  const elements = room.elements ? [...room.elements.values()] : [];
  return {
    roomId: room.roomId,
    creatorId: room.creatorId,
    actors: [...players, ...bots].sort((a, b) => a.joinedAt - b.joinedAt),
    elements,
    messages: room.messages.slice(),
    createdAt: room.createdAt,
    // 围猎对局快照（未开始时为 null；eventLog 过大不进快照，复盘时单独取）
    hunt: hunt.huntSnapshot(room),
    // 附带全局地图元数据（前端 drawBackground 按 regions 绘制分区色带与名称）
    mapMeta: {
      loaded: mapState.loaded,
      meta: mapState.meta,
      regions: mapState.regions
    }
  };
}

// 更新房间最近活跃时间
function touchRoom(room) {
  if (room) room.lastActiveAt = Date.now();
}

// 追加消息到房间历史（type 默认 'system'，chat 路由可传 'chat'）
function pushSystemMessage(room, text, from, type = 'system', extra = {}) {
  const msg = {
    id: 'm_' + Math.random().toString(36).slice(2, 10),
    type,
    from: from || null,
    text,
    ts: Date.now(),
    ...extra
  };
  room.messages.push(msg);
  if (room.messages.length > MSG_HISTORY_CAP) {
    room.messages.shift();
  }
  return msg;
}

// ============ 核心函数 ============

// 角色白名单校验：追踪者/工匠/矛手/首领/族人（默认）
function normalizeRole(role) {
  return hunt.ROLES.includes(role) ? role : 'member';
}

/**
 * 创建房间
 * @param {Socket} socket
 * @param {{playerName:string, role?:string}} param1
 * @returns {{ok:boolean, roomId?:string, error?:string}}
 */
function createRoom(socket, { playerName, role } = {}) {
  if (!playerName || typeof playerName !== 'string' || !playerName.trim()) {
    return { ok: false, error: 'invalid_player_name' };
  }
  // 生成不冲突的房间号
  let roomId;
  let retry = 0;
  do {
    roomId = generateRoomId();
    retry++;
    if (retry > ROOM_ID_MAX_RETRY) {
      return { ok: false, error: 'room_id_collision' };
    }
  } while (rooms.has(roomId));

  const now = Date.now();
  const room = {
    roomId,
    creatorId: socket.id,
    players: new Map(),
    bots: new Map(),
    elements: cloneMapElements(),  // 从全局地图拷贝元素初始状态（库存/陷阱状态重置）
    messages: [],
    hunt: null,                    // 围猎对局状态（startHunt 后挂载）
    eventLog: [],                  // 结构化剧情事件日志（供复盘使用）
    offlineLifeStates: {},         // 离线玩家生存状态（按 name 存，含 life + leftAt，供回归简报）
    exploreTasks: new Map(),       // 探索托管任务（按 playerId 存）
    createdAt: now,
    lastActiveAt: now
  };
  // 创建者直接加入（随机落地在野外，非岩洞）
  const spawnPos = explore.randomSpawnPosition(CANVAS_W, CANVAS_H, CAVE_AREA);
  const player = {
    id: socket.id,
    name: playerName.trim().slice(0, 20),
    role: normalizeRole(role),
    joinedAt: now,
    life: life.createLifeState(),  // 生存状态托管（v1：房间内有效，离开不保留）
    x: spawnPos.x,
    y: spawnPos.y,
    explore: {
      mapMarks: { confirmed: [], suspected: [], path: [] },
      lastReport: null,
      pendingConfirm: null  // 等待玩家确认的发现事件
    }
  };
  player.life.inShelter = isInCave(player.x, player.y);
  room.players.set(socket.id, player);
  rooms.set(roomId, room);
  socketToRoom.set(socket.id, roomId);
  // 生成初始可视范围报告（双层）
  const initialReport = explore.generateVisibleReport(player.x, player.y, room.elements, mapState.regions);
  player.explore.lastReport = initialReport;
  // 新成员简报
  const briefing = life.generateBriefing(player.life, {
    offlineMs: 0,
    isNewMember: true,
    name: player.name
  });
  pushSystemMessage(room, `房间 ${roomId} 已创建，${player.name} 是创建者`);
  return { ok: true, roomId, briefing, initialReport };
}

/**
 * 加入房间
 * @param {Socket} socket
 * @param {{roomId:string, playerName:string, role?:string}} param1
 * @returns {{ok:boolean, error?:string, room?:object}}
 */
function joinRoom(socket, { roomId, playerName, role } = {}) {
  if (!roomId || !playerName || !playerName.trim()) {
    return { ok: false, error: 'invalid_params' };
  }
  const room = rooms.get(roomId);
  if (!room) {
    return { ok: false, error: 'room_not_found' };
  }
  // 若该 socket 已在别的房，先退出
  const prevRoomId = socketToRoom.get(socket.id);
  if (prevRoomId && prevRoomId !== roomId) {
    leaveRoom(socket);
  }
  // 重名处理
  const rawName = playerName.trim().slice(0, 20);
  const finalName = dedupeName(room, rawName);
  const now = Date.now();

  // 离线恢复：如果该名字之前在房间里留过 life 状态，则恢复并补算离线消耗
  const offline = room.offlineLifeStates && room.offlineLifeStates[rawName];
  let playerLife;
  let briefing;
  let spawnPos;
  let isNewMember = true;
  if (offline && offline.life) {
    // 恢复 life（深拷贝，避免污染离线存档）
    playerLife = JSON.parse(JSON.stringify(offline.life));
    const offlineMs = now - (offline.leftAt || now);
    // 保存离线前快照用于简报对比
    const before = life.snapshot(playerLife);
    // 补算离线期间的真实消耗（1:1 时间）
    life.tickLife(playerLife, offlineMs);
    // 生成回归简报（v1 模板；v2 替换为 AI）
    briefing = life.generateBriefing(playerLife, {
      offlineMs,
      isNewMember: false,
      name: finalName,
      before
    });
    // 从离线存档移除（已恢复）
    delete room.offlineLifeStates[rawName];
    // 保留离线前的位置
    spawnPos = { x: offline.x || 400, y: offline.y || 250 };
    isNewMember = false;
  } else {
    // 新成员：新建 life 状态，随机落地在野外
    playerLife = life.createLifeState();
    briefing = life.generateBriefing(playerLife, {
      offlineMs: 0,
      isNewMember: true,
      name: finalName
    });
    spawnPos = explore.randomSpawnPosition(CANVAS_W, CANVAS_H, CAVE_AREA);
  }

  const player = {
    id: socket.id,
    name: finalName,
    role: normalizeRole(role),
    joinedAt: now,
    life: playerLife,
    x: spawnPos.x,
    y: spawnPos.y,
    explore: {
      mapMarks: { confirmed: [], suspected: [], path: [] },
      lastReport: null,
      pendingConfirm: null
    }
  };
  player.life.inShelter = isInCave(player.x, player.y);
  room.players.set(socket.id, player);
  socketToRoom.set(socket.id, roomId);
  touchRoom(room);
  // 生成初始可视范围报告
  const initialReport = explore.generateVisibleReport(player.x, player.y, room.elements, mapState.regions);
  player.explore.lastReport = initialReport;
  return { ok: true, room, briefing, initialReport };
}

/**
 * 玩家离开房间
 * @param {Socket} socket
 * @returns {{ok:boolean, roomId?:string, player?:object}}
 */
function leaveRoom(socket) {
  const roomId = socketToRoom.get(socket.id);
  if (!roomId) return { ok: false };
  const room = rooms.get(roomId);
  if (!room) {
    socketToRoom.delete(socket.id);
    return { ok: false };
  }
  const player = room.players.get(socket.id);
  if (player) {
    // 离线保留：按 name 存储 life 状态 + 位置 + 离开时间，供回归时补算消耗并生成简报
    if (player.life) {
      room.offlineLifeStates[player.name] = {
        life: JSON.parse(JSON.stringify(player.life)),
        x: player.x,
        y: player.y,
        leftAt: Date.now()
      };
    }
    room.players.delete(socket.id);
    pushSystemMessage(room, `${player.name} 离开了房间`, player.id);
  }
  socketToRoom.delete(socket.id);
  touchRoom(room);
  return { ok: true, roomId, player };
}

/**
 * 处理断线：等价于离开房间，但保留 socket.id 用于广播
 * @param {Socket} socket
 * @returns {{roomId?:string, player?:object}}
 */
function handleDisconnect(socket) {
  return leaveRoom(socket);
}

// ============ MUD 探索系统 ============

/**
 * 处理玩家探索指令（文字指令）
 * 格式："向东走1小时，托管，目的找水" / "向北30分钟" / "观察"
 * @returns {{ok:boolean, error?:string, task?:object, report?:object}}
 */
function processExploreCommand(socket, text) {
  const roomId = socketToRoom.get(socket.id);
  if (!roomId) return { ok: false, error: 'not_in_room' };
  const room = rooms.get(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  const player = room.players.get(socket.id);
  if (!player) return { ok: false, error: 'player_not_found' };

  const raw = text.trim();

  // "观察"指令：重新生成可视范围报告
  if (raw === '观察' || raw === '查看周围' || raw === 'look') {
    const report = explore.generateVisibleReport(player.x, player.y, room.elements, mapState.regions);
    player.explore.lastReport = report;
    return { ok: true, action: 'report', report };
  }

  // 解析移动指令
  const cmd = explore.parseCommand(raw);
  if (cmd.error) return { ok: false, error: cmd.error };

  // 如果已有托管任务在运行，先取消
  if (room.exploreTasks.has(socket.id)) {
    room.exploreTasks.delete(socket.id);
  }

  if (cmd.is托管 && cmd.durationMs > 0) {
    // 托管模式：启动后台移动任务
    const endPoint = explore.computeEndPoint(player.x, player.y, cmd.direction, cmd.durationMs);
    const task = {
      direction: cmd.direction,
      purpose: cmd.purpose,
      durationMs: cmd.durationMs,
      startX: player.x,
      startY: player.y,
      endX: endPoint.x,
      endY: endPoint.y,
      distanceMeters: endPoint.distanceMeters,
      startedAt: Date.now(),
      status: 'moving',
      foundEventIds: [],
      logs: []
    };
    room.exploreTasks.set(socket.id, task);
    return { ok: true, action: 'start_task', task };
  } else {
    // 即时移动模式：移动固定距离（50m），生成报告
    const moveMs = 5 * 60 * 1000; // 默认走 5 分钟
    const endPoint = explore.computeEndPoint(player.x, player.y, cmd.direction, moveMs);
    player.x = Math.max(0, Math.min(CANVAS_W, endPoint.x));
    player.y = Math.max(0, Math.min(CANVAS_H, endPoint.y));
    player.life.inShelter = isInCave(player.x, player.y);
    // 累积疲劳
    life.addFatigue(player.life, moveMs);
    // 检查路径发现
    const found = explore.checkPathEvents(task?.startX || player.x, player.y, player.x, player.y, room.elements, player.explore.mapMarks.confirmed.map(m => m.id));
    const report = explore.generateVisibleReport(player.x, player.y, room.elements, mapState.regions);
    player.explore.lastReport = report;
    return { ok: true, action: 'move', report, found };
  }
}

/**
 * 推进所有托管任务（由定时器调用）
 * @returns {Array} 需要广播给玩家的事件列表
 */
function tickExploreTasks(roomId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  const events = [];
  const now = Date.now();

  for (const [playerId, task] of room.exploreTasks) {
    const player = room.players.get(playerId);
    if (!player) {
      room.exploreTasks.delete(playerId);
      continue;
    }
    if (task.status !== 'moving') continue;

    const elapsed = now - task.startedAt;
    const progress = Math.min(1, elapsed / task.durationMs);

    // 更新玩家位置
    const dir = explore.DIRECTIONS[task.direction];
    const len = Math.sqrt(dir.dx * dir.dx + dir.dy * dir.dy);
    const totalDist = Math.sqrt((task.endX - task.startX) ** 2 + (task.endY - task.startY) ** 2);
    const currentDist = totalDist * progress;
    player.x = task.startX + (dir.dx / len) * currentDist;
    player.y = task.startY + (dir.dy / len) * currentDist;
    player.life.inShelter = isInCave(player.x, player.y);

    // 生存消耗（按已用时间）
    life.addFatigue(player.life, 5000); // 每 tick 5 秒疲劳

    // 检查路径上的发现事件
    const found = explore.checkPathEvents(task.startX, task.startY, player.x, player.y, room.elements, task.foundEventIds);
    for (const el of found) {
      task.foundEventIds.push(el.id);
      // 添加为推测标记
      player.explore.mapMarks.suspected.push({
        id: el.id,
        type: el.type,
        x: el.x,
        y: el.y,
        name: el.name
      });
      // 暂停托管，等待玩家确认
      task.status = 'paused';
      player.explore.pendingConfirm = {
        elementId: el.id,
        taskId: playerId,
        discovery: explore.describeDiscovery(el)
      };
      events.push({
        type: 'explore:event',
        playerId,
        discovery: explore.describeDiscovery(el),
        progress
      });
      break; // 一次只处理一个事件
    }

    // 生成赶路日志（每 25% 进度）
    const logKey = Math.floor(progress * 4);
    if (logKey > (task.lastLogKey || -1)) {
      task.lastLogKey = logKey;
      const logs = explore.generateTravelLog(progress, task.direction, task.distanceMeters, elapsed);
      task.logs.push(...logs);
      events.push({
        type: 'explore:log',
        playerId,
        logs
      });
    }

    // 到达终点
    if (progress >= 1) {
      task.status = 'ended';
      const report = explore.generateVisibleReport(player.x, player.y, room.elements, mapState.regions);
      player.explore.lastReport = report;
      room.exploreTasks.delete(playerId);
      events.push({
        type: 'explore:arrived',
        playerId,
        task,
        report
      });
    }
  }

  return events;
}

/**
 * 玩家确认发现事件
 * @param {string} choice - '继续' | '采集' | '饮水' | '停止'
 */
function confirmExploreEvent(socket, choice) {
  const roomId = socketToRoom.get(socket.id);
  if (!roomId) return { ok: false, error: 'not_in_room' };
  const room = rooms.get(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  const player = room.players.get(socket.id);
  if (!player || !player.explore.pendingConfirm) return { ok: false, error: 'no_pending_event' };

  const confirm = player.explore.pendingConfirm;
  const el = room.elements.get(confirm.elementId);
  const task = room.exploreTasks.get(socket.id);

  let result = { action: choice };

  const elType = el ? (el.subtype || el.type) : null;

  switch (choice) {
    case '采集':
      if (el && el.stock > 0) {
        el.stock--;
        if (elType === 'berry') {
          player.life.hunger = Math.min(100, player.life.hunger + 15);
          result.message = '采集了一些浆果，饱腹度上升。';
        } else if (elType === 'flint') {
          result.message = '采集了一些燧石。';
        } else if (elType === 'wood') {
          result.message = '拾取了一些干柴。';
        }
      }
      // 确认为地标
      confirmMark(player, el, true);
      break;
    case '饮水':
      if (el && elType === 'spring') {
        player.life.thirst = 100;
        result.message = '饮下泉水，润泽度恢复满。';
      }
      confirmMark(player, el, true);
      break;
    case '停止':
      if (task) room.exploreTasks.delete(socket.id);
      result.message = '停止探索，原地观察。';
      break;
    case '继续':
    default:
      // 标记为推测，继续移动
      confirmMark(player, el, false);
      result.message = '记录位置，继续探索。';
      if (task) {
        task.status = 'moving';
        // 调整起点为当前位置，剩余时间继续
        task.startX = player.x;
        task.startY = player.y;
        task.startedAt = Date.now();
        task.durationMs = task.durationMs * (1 - (task.lastLogKey ? task.lastLogKey / 4 : 0));
      }
      break;
  }

  player.explore.pendingConfirm = null;
  const report = explore.generateVisibleReport(player.x, player.y, room.elements, mapState.regions);
  player.explore.lastReport = report;
  result.report = report;
  return { ok: true, ...result };
}

/**
 * 标记经验地图（推测或确认）
 */
function confirmMark(player, element, confirmed) {
  const mark = {
    id: element.id,
    type: element.subtype || element.type,
    x: element.x,
    y: element.y,
    name: element.name
  };
  // 从 suspected 移除
  player.explore.mapMarks.suspected = player.explore.mapMarks.suspected.filter(m => m.id !== element.id);
  if (confirmed) {
    // 加入 confirmed（去重）
    if (!player.explore.mapMarks.confirmed.find(m => m.id === element.id)) {
      player.explore.mapMarks.confirmed.push(mark);
    }
  } else {
    // 保持 suspected
    if (!player.explore.mapMarks.suspected.find(m => m.id === element.id)) {
      player.explore.mapMarks.suspected.push(mark);
    }
  }
}

/**
 * 取消托管任务
 */
function cancelExploreTask(socket) {
  const roomId = socketToRoom.get(socket.id);
  if (!roomId) return { ok: false };
  const room = rooms.get(roomId);
  if (!room) return { ok: false };
  if (room.exploreTasks.has(socket.id)) {
    room.exploreTasks.delete(socket.id);
    return { ok: true, message: '已取消探索托管。' };
  }
  return { ok: false, error: 'no_active_task' };
}

/**
 * 获取房间序列化快照
 * @param {string} roomId
 * @returns {object|null}
 */
function getRoomState(roomId) {
  const room = rooms.get(roomId);
  return serializeRoom(room);
}

/**
 * 外部 JSON 指令通道：向房间内广播指令
 * @param {{roomId:string, action:string, payload:object}} param0
 * @returns {{ok:boolean, delivered?:number, error?:string}}
 */
function injectCommand({ roomId, action, payload } = {}) {
  if (!roomId || !action) {
    return { ok: false, error: 'invalid_params' };
  }
  const room = rooms.get(roomId);
  if (!room) {
    return { ok: false, error: 'room_not_found' };
  }
  touchRoom(room);
  // delivered 数量即房内真人数量（bot 不计）
  const delivered = room.players.size;
  // MVP 只落地 system:message / broadcast，其余枚举留 TODO
  if (action === 'system:message' && payload && payload.text) {
    pushSystemMessage(room, payload.text, 'external');
  }
  return { ok: true, delivered };
}

/**
 * AI bot 加入房间
 * @param {{roomId:string, name:string, role:string}} param0
 * @returns {{ok:boolean, botId?:string, bot?:object, error?:string}}
 */
function botJoin({ roomId, name, role } = {}) {
  if (!roomId || !name || !name.trim()) {
    return { ok: false, error: 'invalid_params' };
  }
  const room = rooms.get(roomId);
  if (!room) {
    return { ok: false, error: 'room_not_found' };
  }
  if (room.bots.size >= BOT_LIMIT_PER_ROOM) {
    return { ok: false, error: 'bot_limit_exceeded' };
  }
  const finalName = dedupeName(room, name.trim().slice(0, 20));
  const bot = {
    id: generateBotId(),
    name: finalName,
    role: hunt.ROLES.includes(role) ? role : 'member',  // 归一化到围猎角色白名单
    joinedAt: Date.now(),
    kind: 'bot',
    controller: 'external',
    ...randomPosition()
  };
  room.bots.set(bot.id, bot);
  touchRoom(room);
  pushSystemMessage(room, `${bot.name} 加入了房间（AI）`, bot.id);
  return { ok: true, botId: bot.id, bot };
}

/**
 * AI bot 退出房间
 * @param {{roomId:string, botId:string}} param0
 * @returns {{ok:boolean, bot?:object, error?:string}}
 */
function botLeave({ roomId, botId } = {}) {
  if (!roomId || !botId) {
    return { ok: false, error: 'invalid_params' };
  }
  const room = rooms.get(roomId);
  if (!room) {
    return { ok: false, error: 'room_not_found' };
  }
  const bot = room.bots.get(botId);
  if (!bot) {
    return { ok: false, error: 'bot_not_found' };
  }
  room.bots.delete(botId);
  touchRoom(room);
  pushSystemMessage(room, `${bot.name} 离开了房间（AI）`, bot.id);
  return { ok: true, bot };
}

/**
 * AI bot 发起动作
 * @param {{roomId:string, botId:string, action:string, payload:object}} param0
 * @returns {{ok:boolean, delivered?:number, error?:string}}
 */
function botAction({ roomId, botId, action, payload } = {}) {
  if (!roomId || !botId || !action) {
    return { ok: false, error: 'invalid_params' };
  }
  const room = rooms.get(roomId);
  if (!room) {
    return { ok: false, error: 'room_not_found' };
  }
  const bot = room.bots.get(botId);
  if (!bot) {
    return { ok: false, error: 'bot_not_found' };
  }
  touchRoom(room);
  const delivered = room.players.size;
  // MVP 落地 speak；move / interact 留 TODO（由 index.js 转译为 command:inject 广播）
  if (action === 'speak' && payload && payload.text) {
    const msg = {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'chat',
      from: bot.name,
      fromId: bot.id,
      fromKind: 'bot',
      text: String(payload.text).slice(0, 500),
      ts: Date.now()
    };
    room.messages.push(msg);
    if (room.messages.length > MSG_HISTORY_CAP) {
      room.messages.shift();
    }
    return { ok: true, delivered };
  }
  if (action === 'move') {
    // 更新 bot 在 Canvas 上的位置；payload 支持两种形式：
    //   1) {x, y} —— 直接指定目标坐标
    //   2) {dx, dy} —— 相对当前位置偏移
    let nx = bot.x;
    let ny = bot.y;
    if (payload) {
      if (typeof payload.x === 'number' && typeof payload.y === 'number') {
        nx = Math.max(0, Math.min(CANVAS_W, Math.floor(payload.x)));
        ny = Math.max(0, Math.min(CANVAS_H, Math.floor(payload.y)));
      } else if (typeof payload.dx === 'number' && typeof payload.dy === 'number') {
        nx = Math.max(0, Math.min(CANVAS_W, Math.floor(bot.x + payload.dx)));
        ny = Math.max(0, Math.min(CANVAS_H, Math.floor(bot.y + payload.dy)));
      }
    }
    bot.x = nx;
    bot.y = ny;
    return { ok: true, delivered, x: nx, y: ny };
  }
  if (action === 'interact') {
    // bot 与场景元素交互；payload 需含 elementId
    const elementId = payload && payload.elementId;
    if (!elementId) return { ok: false, error: 'invalid_params', message: 'payload.elementId 必填' };
    const r = interactElement({
      roomId,
      actorId: botId,
      actorName: bot.name,
      elementId
    });
    if (!r.ok) return r;
    return { ok: true, delivered, result: r.result };
  }
  return { ok: false, error: 'unknown_action' };
}

/**
 * 真人玩家移动（客户端键盘触发）
 * @param {Socket} socket
 * @param {{dx?:number, dy?:number, x?:number, y?:number}} payload
 * @returns {{ok:boolean, x?:number, y?:number, error?:string}}
 */
function movePlayer(socket, payload = {}) {
  const info = playerOf(socket.id);
  if (!info) return { ok: false, error: 'not_in_room' };
  const { roomId, player } = info;
  const room = rooms.get(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  const stored = room.players.get(socket.id);
  if (!stored) return { ok: false, error: 'player_not_found' };
  let nx = stored.x;
  let ny = stored.y;
  if (typeof payload.x === 'number' && typeof payload.y === 'number') {
    nx = Math.max(0, Math.min(CANVAS_W, Math.floor(payload.x)));
    ny = Math.max(0, Math.min(CANVAS_H, Math.floor(payload.y)));
  } else if (typeof payload.dx === 'number' && typeof payload.dy === 'number') {
    nx = Math.max(0, Math.min(CANVAS_W, Math.floor(stored.x + payload.dx)));
    ny = Math.max(0, Math.min(CANVAS_H, Math.floor(stored.y + payload.dy)));
  }
  stored.x = nx;
  stored.y = ny;
  // 生存状态：移动累积疲劳 + 按区域更新体温感受 + 检测是否进入岩洞
  if (stored.life) {
    life.addFatigue(stored.life, life.FATIGUE_MOVE_COST);
    const wasInShelter = stored.life.inShelter;
    stored.life.inShelter = isInCave(nx, ny);
    // 洞内不更新体温（恒定），洞外按区域更新
    if (!stored.life.inShelter) {
      life.updateTemperature(stored.life, ny);
    }
    // 进入/离开岩洞时记一条育婴日志
    if (!wasInShelter && stored.life.inShelter) {
      life.recordLifeEvent(stored.life, 'event', '族人回到了岩洞庇护区，寒风被挡在洞外，体力开始恢复。');
    } else if (wasInShelter && !stored.life.inShelter) {
      life.recordLifeEvent(stored.life, 'event', '族人离开了岩洞，踏入寒风呼啸的荒原。');
    }
  }
  touchRoom(room);
  return { ok: true, roomId, x: nx, y: ny };
}

/**
 * 与场景元素交互（真人或 bot 都可调用）
 * @param {{roomId:string, actorId:string, actorName:string, elementId?:string}} param0
 * @returns {{ok:boolean, result?:{elementId, type, subtype, name, text}, error?:string}}
 *  - terrain：返回描述（侦查）
 *  - resource：采集，库存 -1，库存为 0 后从场景移除
 *  - trap：armed → triggered（陷阱被触发）
 */
function interactElement({ roomId, actorId, actorName, elementId } = {}) {
  if (!roomId || !actorId || !elementId) {
    return { ok: false, error: 'invalid_params' };
  }
  const room = rooms.get(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  if (!room.elements) return { ok: false, error: 'no_elements' };
  const el = room.elements.get(elementId);
  if (!el) return { ok: false, error: 'element_not_found' };

  // 查找 actor 当前位置（真人或 bot）
  let actor = room.players.get(actorId);
  let actorKind = 'human';
  if (!actor) {
    actor = room.bots.get(actorId);
    actorKind = 'bot';
  }
  if (!actor) return { ok: false, error: 'actor_not_found' };

  // 距离校验
  const dx = (actor.x || 0) - el.x;
  const dy = (actor.y || 0) - el.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > INTERACT_RANGE) {
    return { ok: false, error: 'out_of_range', distance: Math.floor(dist) };
  }
  touchRoom(room);

  const who = actorName || actor.name;

  // 生存状态：任何交互都累积少量疲劳
  if (actor.life) life.addFatigue(actor.life, life.FATIGUE_INTERACT_COST);

  // terrain：返回描述；泉眼可饮水
  if (el.type === 'terrain') {
    let text = `${who} 侦查了${el.name}：${el.desc}`;
    if (el.subtype === 'spring' && actor.life) {
      life.drink(actor.life, life.DRINK_ON_SPRING);
      text += ` ${who} 捧起冰凉的泉水饮下，口舌渐润。`;
    }
    return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, removed: false } };
  }

  // resource：采集，库存 -1；浆果可充饥
  if (el.type === 'resource') {
    if (el.stock <= 0) {
      // 库存耗尽，从场景移除
      room.elements.delete(el.id);
      const text = `${who} 想采集${el.name}，但已经枯竭了。`;
      return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, removed: true } };
    }
    el.stock -= 1;
    let text = `${who} 从${el.name}采集了 1 份资源（剩余 ${el.stock}/${el.maxStock}）。`;
    if (el.subtype === 'berry' && actor.life) {
      life.feed(actor.life, life.FEED_ON_BERRY);
      text += ` ${who} 塞了几颗酸涩的浆果下肚，稍解饥饿。`;
    }
    if (el.stock <= 0) {
      // 库存归零后从场景移除（最终文本追加一句枯竭提示）
      room.elements.delete(el.id);
      return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text: text + `${el.name}已枯竭，从场景消失。`, removed: true } };
    }
    return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, removed: false, stock: el.stock, maxStock: el.maxStock } };
  }

  // trap：state 流转 armed → triggered
  if (el.type === 'trap') {
    if (el.state === 'idle') {
      el.state = 'armed';
      const text = `${who} 把${el.name}改造为陷阱（已布设）。`;
      return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, state: el.state, removed: false } };
    }
    if (el.state === 'armed') {
      el.state = 'triggered';
      const text = `${who} 触发了${el.name}！陷阱被激活。`;
      return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, state: el.state, removed: false } };
    }
    // triggered 状态：已失效
    const text = `${el.name} 已经触发过了，没什么可做的。`;
    return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, state: el.state, removed: false } };
  }

  return { ok: false, error: 'unknown_element_type' };
}

/**
 * 调试：列出所有房间
 */
function listRooms() {
  return [...rooms.values()].map(r => ({
    roomId: r.roomId,
    players: r.players.size,
    bots: r.bots.size,
    createdAt: r.createdAt,
    lastActiveAt: r.lastActiveAt
  }));
}

// ============ 持久化支持函数 ============
// 直接访问 RoomState（persist.js 在启动时回填 / 写入时读取）
function getRoom(roomId) {
  return rooms.get(roomId) || null;
}
// 回填一个 RoomState（persist.js 在启动时调用恢复已存房间）
function setRoom(roomId, room) {
  rooms.set(roomId, room);
}
// 销毁一个房间（持久化清理 / 长期闲置回收）
function deleteRoom(roomId) {
  rooms.delete(roomId);
}

/**
 * 反查 socket 所在的 roomId
 * @param {string} socketId
 * @returns {string|null}
 */
function socketRoomOf(socketId) {
  return socketToRoom.get(socketId) || null;
}

/**
 * 反查 socket 所在房间内的玩家对象
 * @param {string} socketId
 * @returns {{roomId:string, player:object}|null}
 */
function playerOf(socketId) {
  const roomId = socketToRoom.get(socketId);
  if (!roomId) return null;
  const room = rooms.get(roomId);
  if (!room) return null;
  const player = room.players.get(socketId);
  if (!player) return null;
  return { roomId, player: { ...player, kind: 'human' } };
}

// ============ 闲置房间清理 ============
setInterval(() => {
  const now = Date.now();
  for (const [roomId, room] of rooms) {
    if (now - room.lastActiveAt > ROOM_EXPIRE_MS && room.players.size === 0) {
      rooms.delete(roomId);
      console.log(`[cleanup] 房间 ${roomId} 已闲置过期，清理`);
    }
  }
}, CLEANUP_INTERVAL_MS);

// ============ 生存状态全局 tick ============
// 遍历所有房间的所有玩家，按真实时间流逝更新生存状态（1:1）
// 由 index.js 的 setInterval 每分钟调用一次
function tickAllLife() {
  for (const room of rooms.values()) {
    for (const player of room.players.values()) {
      if (player.life) life.tickLife(player.life);
    }
  }
}

// ============ 模块初始化 ============
// 所有 const（mapState / rooms 等）声明完成后再加载地图，避免暂时性死区
loadMap();

// ============ 模块导出 ============
module.exports = {
  createRoom,
  joinRoom,
  leaveRoom,
  isInCave,
  handleDisconnect,
  getRoomState,
  injectCommand,
  botJoin,
  botLeave,
  botAction,
  movePlayer,
  interactElement,
  listRooms,
  serializeRoom,
  socketRoomOf,
  playerOf,
  // 暴露 pushSystemMessage 用于 index.js 在 chat 路由中持久化
  pushSystemMessage,
  // 地图元数据与持久化所需
  getMapMeta,
  getRoom,           // 持久化模块需要直接访问 RoomState
  setRoom,           // 持久化恢复时回填 rooms Map
  deleteRoom,        // 房间销毁时清理
  tickAllLife,       // 生存状态全局 tick（index.js 定时器调用）
  life,              // 暴露 life 模块，供 hunt.js/index.js 直接调用
  // MUD 探索系统
  processExploreCommand,
  tickExploreTasks,
  confirmExploreEvent,
  cancelExploreTask,
  explore            // 暴露 explore 模块
};
