// game.js - 房间状态、玩家管理、bot 容器、广播快照生成
// 内存存储，无数据库；MVP 阶段所有状态生命周期随进程

// ============ 常量配置 ============
const ROOM_ID_LENGTH = 6;          // 房间号长度
const ROOM_ID_MAX_RETRY = 10;     // 房间号冲突最大重试次数
const MSG_HISTORY_CAP = 100;      // 房间消息历史保留上限
const ROOM_EXPIRE_MS = 30 * 60 * 1000; // 房间闲置过期时间 30 分钟
const BOT_LIMIT_PER_ROOM = 10;    // 单房间 bot 数量上限
const CLEANUP_INTERVAL_MS = 60 * 1000; // 清理周期 1 分钟
const CANVAS_W = 800;             // Canvas 宽度（与前端一致）
const CANVAS_H = 500;             // Canvas 高度（与前端一致）
const INTERACT_RANGE = 40;        // 交互有效距离（像素，actor 与元素距离需 <= 此值）
const INITIAL_ELEMENTS = 8;       // 每个房间初始生成的场景元素数量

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

// 生成元素 id
function generateElementId() {
  return 'el_' + Math.random().toString(36).slice(2, 8);
}

// 在 Canvas 边缘区域随机生成元素坐标（避开中心出生区，避免立即堆叠）
function randomElementPosition() {
  // 在四周边带随机分散，远离中心
  const margin = 40;
  let x, y;
  // 50% 概率分布在左右边带，50% 概率分布在上下边带
  if (Math.random() < 0.5) {
    x = Math.random() < 0.5
      ? Math.floor(margin + Math.random() * 120)             // 左边带
      : Math.floor(CANVAS_W - margin - Math.random() * 120); // 右边带
    y = Math.floor(margin + Math.random() * (CANVAS_H - margin * 2));
  } else {
    x = Math.floor(margin + Math.random() * (CANVAS_W - margin * 2));
    y = Math.random() < 0.5
      ? Math.floor(margin + Math.random() * 80)              // 上边带
      : Math.floor(CANVAS_H - margin - Math.random() * 80);  // 下边带
  }
  return { x, y };
}

// 为房间生成初始场景元素
function generateElements(room) {
  const elements = new Map();
  for (let i = 0; i < INITIAL_ELEMENTS; i++) {
    const tpl = ELEMENT_TEMPLATES[Math.floor(Math.random() * ELEMENT_TEMPLATES.length)];
    const el = {
      id: generateElementId(),
      type: tpl.type,
      subtype: tpl.subtype,
      name: tpl.name,
      desc: tpl.desc,
      ...randomElementPosition()
    };
    // 资源点带库存；陷阱带状态
    if (tpl.type === 'resource') {
      el.stock = tpl.stock;
      el.maxStock = tpl.maxStock;
    } else if (tpl.type === 'trap') {
      el.state = tpl.state; // 'idle' | 'armed' | 'triggered'
    }
    elements.set(el.id, el);
  }
  return elements;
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
  const players = [...room.players.values()].map(p => ({ ...p, kind: 'human' }));
  const bots = [...room.bots.values()].map(b => ({ ...b, kind: 'bot' }));
  const elements = room.elements ? [...room.elements.values()] : [];
  return {
    roomId: room.roomId,
    creatorId: room.creatorId,
    actors: [...players, ...bots].sort((a, b) => a.joinedAt - b.joinedAt),
    elements,
    messages: room.messages.slice(),
    createdAt: room.createdAt
  };
}

// 更新房间最近活跃时间
function touchRoom(room) {
  if (room) room.lastActiveAt = Date.now();
}

// 追加系统消息到房间历史
function pushSystemMessage(room, text, from) {
  const msg = {
    id: 'm_' + Math.random().toString(36).slice(2, 10),
    type: 'system',
    from: from || null,
    text,
    ts: Date.now()
  };
  room.messages.push(msg);
  if (room.messages.length > MSG_HISTORY_CAP) {
    room.messages.shift();
  }
  return msg;
}

// ============ 核心函数 ============

/**
 * 创建房间
 * @param {Socket} socket
 * @param {{playerName:string}} param1
 * @returns {{ok:boolean, roomId?:string, error?:string}}
 */
function createRoom(socket, { playerName } = {}) {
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
    elements: generateElements(),  // 房间初始场景元素
    messages: [],
    createdAt: now,
    lastActiveAt: now
  };
  // 创建者直接加入
  const player = {
    id: socket.id,
    name: playerName.trim().slice(0, 20),
    joinedAt: now,
    ...randomPosition()
  };
  room.players.set(socket.id, player);
  rooms.set(roomId, room);
  socketToRoom.set(socket.id, roomId);
  pushSystemMessage(room, `房间 ${roomId} 已创建，${player.name} 是创建者`);
  return { ok: true, roomId };
}

/**
 * 加入房间
 * @param {Socket} socket
 * @param {{roomId:string, playerName:string}} param1
 * @returns {{ok:boolean, error?:string, room?:object}}
 */
function joinRoom(socket, { roomId, playerName } = {}) {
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
  const finalName = dedupeName(room, playerName.trim().slice(0, 20));
  const now = Date.now();
  const player = {
    id: socket.id,
    name: finalName,
    joinedAt: now,
    ...randomPosition()
  };
  room.players.set(socket.id, player);
  socketToRoom.set(socket.id, roomId);
  touchRoom(room);
  return { ok: true, room };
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
    role: role || 'npc',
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

  // terrain：返回描述
  if (el.type === 'terrain') {
    const text = `${who} 侦查了${el.name}：${el.desc}`;
    return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, removed: false } };
  }

  // resource：采集，库存 -1
  if (el.type === 'resource') {
    if (el.stock <= 0) {
      // 库存耗尽，从场景移除
      room.elements.delete(el.id);
      const text = `${who} 想采集${el.name}，但已经枯竭了。`;
      return { ok: true, result: { elementId: el.id, type: el.type, subtype: el.subtype, name: el.name, text, removed: true } };
    }
    el.stock -= 1;
    const text = `${who} 从${el.name}采集了 1 份资源（剩余 ${el.stock}/${el.maxStock}）。`;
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

// ============ 模块导出 ============
module.exports = {
  createRoom,
  joinRoom,
  leaveRoom,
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
  pushSystemMessage
};
