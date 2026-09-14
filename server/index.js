// index.js - 服务入口
// Express 托管 client 静态网页 + Socket.IO 实时双向通信 + /api/command + /api/bot/* HTTP 路由
// 监听 0.0.0.0:process.env.PORT || 3000（适配腾讯云 Cloud Run 端口注入）

const path = require('path');
const express = require('express');
const http = require('http');
const { Server: SocketIOServer } = require('socket.io');
const game = require('./game');

// ============ 应用初始化 ============
const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  // 允许 Trae 预览 / 腾讯云容器化跨域接入
  cors: { origin: '*', methods: ['GET', 'POST'] },
  path: '/socket.io/'
});

// 静态托管前端：从项目根的 client 目录
app.use(express.static(path.join(__dirname, '..', 'client')));
// 解析 JSON body
app.use(express.json({ limit: '1mb' }));

// 端口：本地默认 3000；腾讯云 Cloud Run / TKE 注入 PORT 时自动适配
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0'; // 必须 0.0.0.0，满足 Trae 预览与容器外访问

// ============ HTTP 路由 ============

// 健康检查（腾讯云容器探针可用）
app.get('/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime(), rooms: game.listRooms().length });
});

// 调试：列出所有房间（MVP 暂留便于测试，生产环境建议关闭）
app.get('/api/rooms', (req, res) => {
  res.json({ ok: true, rooms: game.listRooms() });
});

// 外部 JSON 指令通道（预留 MediaPipe 真人动作 / 系统消息 / 调试用）
app.post('/api/command', (req, res) => {
  const authHeader = req.headers.authorization || '';
  // TODO: 鉴权占位，MVP 不校验；未来接入 AI agent token / MediaPipe 设备密钥
  if (authHeader) {
    console.log(`[/api/command] 收到鉴权头: ${authHeader.slice(0, 16)}...`);
  }
  const { roomId, action, payload } = req.body || {};
  const result = game.injectCommand({ roomId, action, payload });
  if (!result.ok) {
    if (result.error === 'room_not_found') return res.status(404).json(result);
    return res.status(400).json(result);
  }
  // 通过 Socket.IO 广播 command:inject 给房内全员
  io.to(roomId).emit('command:inject', { action, payload });
  // 若触发了系统消息，同步推送全量 room:state 让消息历史一致
  if (action === 'system:message' && payload && payload.text) {
    io.to(roomId).emit('room:state', game.getRoomState(roomId));
  }
  res.json(result);
});

// ============ AI bot 控制接口 ============

// AI bot 加入房间
app.post('/api/bot/join', (req, res) => {
  const authHeader = req.headers.authorization || '';
  if (authHeader) {
    console.log(`[/api/bot/join] 收到鉴权头: ${authHeader.slice(0, 16)}...`);
  }
  const { roomId, name, role } = req.body || {};
  const result = game.botJoin({ roomId, name, role });
  if (!result.ok) {
    if (result.error === 'room_not_found') return res.status(404).json(result);
    if (result.error === 'bot_limit_exceeded') return res.status(400).json(result);
    return res.status(400).json(result);
  }
  // 广播 player:joined + room:state 全量快照
  io.to(roomId).emit('player:joined', { player: { ...result.bot, kind: 'bot' } });
  io.to(roomId).emit('room:state', game.getRoomState(roomId));
  console.log(`[bot] ${result.bot.name} 加入房间 ${roomId}（role=${role || 'npc'}, botId=${result.botId}）`);
  res.json(result);
});

// AI bot 退出房间
app.post('/api/bot/leave', (req, res) => {
  const { roomId, botId } = req.body || {};
  const result = game.botLeave({ roomId, botId });
  if (!result.ok) {
    if (result.error === 'room_not_found') return res.status(404).json(result);
    return res.status(400).json(result);
  }
  io.to(roomId).emit('player:left', { playerId: botId, kind: 'bot' });
  const snapshot = game.getRoomState(roomId);
  if (snapshot) io.to(roomId).emit('room:state', snapshot);
  console.log(`[bot] ${result.bot.name} 退出房间 ${roomId}`);
  res.json({ ok: true });
});

// AI bot 发起动作
app.post('/api/bot/action', (req, res) => {
  const { roomId, botId, action, payload } = req.body || {};
  const snapshot = game.getRoomState(roomId);
  if (!snapshot) return res.status(404).json({ ok: false, error: 'room_not_found' });
  const bot = snapshot.actors.find(a => a.id === botId && a.kind === 'bot');
  if (!bot) return res.status(404).json({ ok: false, error: 'bot_not_found' });
  const result = game.botAction({ roomId, botId, action, payload });
  if (!result.ok) {
    return res.status(400).json(result);
  }
  // 根据动作类型转发为对应的 Socket 事件
  if (action === 'speak' && payload && payload.text) {
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'chat',
      from: bot.name,
      fromId: botId,
      fromKind: 'bot',
      text: String(payload.text).slice(0, 500),
      ts: Date.now()
    });
    io.to(roomId).emit('room:state', game.getRoomState(roomId));
  } else if (action === 'move') {
    // 广播 actor:move 让前端 Canvas 实时移动 bot 位置点
    io.to(roomId).emit('actor:move', {
      actorId: botId,
      kind: 'bot',
      name: bot.name,
      x: result.x,
      y: result.y,
      ts: Date.now()
    });
  } else if (action === 'interact') {
    // bot 与场景元素交互；interactElement 已更新元素状态并返回文本
    // 这里统一广播交互文本（system:message）+ 全量 room:state（含元素库存/状态变更）
    if (result.result && result.result.text) {
      io.to(roomId).emit('system:message', {
        id: 'm_' + Math.random().toString(36).slice(2, 10),
        type: 'system',
        from: bot.name,
        fromId: botId,
        fromKind: 'bot',
        text: result.result.text,
        ts: Date.now()
      });
    }
    io.to(roomId).emit('room:state', game.getRoomState(roomId));
  }
  res.json(result);
});

// ============ Socket.IO 事件路由 ============

io.on('connection', (socket) => {
  console.log(`[+] ${socket.id} 已连接`);

  // 创建房间
  socket.on('room:create', ({ playerName } = {}, ack) => {
    const result = game.createRoom(socket, { playerName });
    if (!result.ok) {
      console.log(`[room:create] 失败 ${socket.id} ${result.error}`);
      if (typeof ack === 'function') ack(result);
      return;
    }
    socket.join(result.roomId);
    socket.emit('room:state', game.getRoomState(result.roomId));
    console.log(`[room:create] ${socket.id} -> 房间 ${result.roomId}`);
    if (typeof ack === 'function') ack(result);
  });

  // 加入房间
  socket.on('room:join', ({ roomId, playerName } = {}, ack) => {
    const result = game.joinRoom(socket, { roomId, playerName });
    if (!result.ok) {
      console.log(`[room:join] 失败 ${socket.id} -> ${roomId} ${result.error}`);
      if (typeof ack === 'function') ack(result);
      return;
    }
    socket.join(roomId);
    const player = result.room.players.get(socket.id);
    // 向房内原有成员广播新玩家加入
    socket.to(roomId).emit('player:joined', { player: { ...player, kind: 'human' } });
    // 给加入者回全量快照
    socket.emit('room:state', game.getRoomState(roomId));
    // 广播系统消息到房内全员
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'system',
      from: null,
      text: `${player.name} 加入了房间`,
      ts: Date.now()
    });
    console.log(`[room:join] ${socket.id}(${player.name}) -> 房间 ${roomId}`);
    if (typeof ack === 'function') ack({ ok: true, roomId });
  });

  // 离开房间
  socket.on('room:leave', () => {
    const result = game.leaveRoom(socket);
    if (result.ok && result.player) {
      socket.leave(result.roomId);
      io.to(result.roomId).emit('player:left', { playerId: socket.id, kind: 'human' });
      const snapshot = game.getRoomState(result.roomId);
      if (snapshot) io.to(result.roomId).emit('room:state', snapshot);
      console.log(`[room:leave] ${socket.id}(${result.player.name}) <- 房间 ${result.roomId}`);
    }
  });

  // 玩家聊天
  socket.on('chat:message', ({ text } = {}) => {
    const info = game.playerOf(socket.id);
    if (!info) return;
    const { roomId, player } = info;
    const msg = {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'chat',
      from: player.name,
      fromId: socket.id,
      fromKind: 'human',
      text: String(text).slice(0, 500),
      ts: Date.now()
    };
    // 广播到房内全员（含发送者）
    io.to(roomId).emit('system:message', msg);
    console.log(`[chat] ${roomId} ${player.name}: ${String(text).slice(0, 60)}`);
  });

  // 玩家移动（键盘触发；payload 支持 {dx,dy} 或 {x,y}）
  socket.on('player:move', (payload = {}, ack) => {
    const result = game.movePlayer(socket, payload);
    if (!result.ok) {
      if (typeof ack === 'function') ack(result);
      return;
    }
    // 广播 actor:move 给房内全员（含移动者本人，便于客户端统一更新）
    io.to(result.roomId).emit('actor:move', {
      actorId: socket.id,
      kind: 'human',
      x: result.x,
      y: result.y,
      ts: Date.now()
    });
    if (typeof ack === 'function') ack({ ok: true, x: result.x, y: result.y });
  });

  // 玩家与场景元素交互（键盘 E 触发；payload 含 elementId）
  socket.on('player:interact', (payload = {}, ack) => {
    const info = game.playerOf(socket.id);
    if (!info) {
      if (typeof ack === 'function') ack({ ok: false, error: 'not_in_room' });
      return;
    }
    const { roomId, player } = info;
    const elementId = payload && payload.elementId;
    if (!elementId) {
      if (typeof ack === 'function') ack({ ok: false, error: 'invalid_params', message: 'payload.elementId 必填' });
      return;
    }
    const result = game.interactElement({
      roomId,
      actorId: socket.id,
      actorName: player.name,
      elementId
    });
    if (!result.ok) {
      if (typeof ack === 'function') ack(result);
      return;
    }
    // 广播交互结果文本 + 全量 room:state（含元素状态变更）
    if (result.result && result.result.text) {
      io.to(roomId).emit('system:message', {
        id: 'm_' + Math.random().toString(36).slice(2, 10),
        type: 'system',
        from: player.name,
        fromId: socket.id,
        fromKind: 'human',
        text: result.result.text,
        ts: Date.now()
      });
    }
    io.to(roomId).emit('room:state', game.getRoomState(roomId));
    if (typeof ack === 'function') ack({ ok: true, result: result.result });
  });

  // 断线
  socket.on('disconnect', () => {
    const result = game.handleDisconnect(socket);
    if (result.ok && result.player) {
      io.to(result.roomId).emit('player:left', { playerId: socket.id, kind: 'human' });
      const snapshot = game.getRoomState(result.roomId);
      if (snapshot) io.to(result.roomId).emit('room:state', snapshot);
      console.log(`[-] ${socket.id}(${result.player.name}) 断线 <- 房间 ${result.roomId}`);
    } else {
      console.log(`[-] ${socket.id} 断线（不在任何房间内）`);
    }
  });
});

// ============ 启动服务 ============
server.listen(PORT, HOST, () => {
  console.log(`The Mud on Stone｜石上泥痕 服务已启动`);
  console.log(`监听: http://${HOST}:${PORT}`);
  console.log(`本地访问: http://localhost:${PORT}`);
});

// ============ 兜底：404 ============
app.use((req, res) => {
  res.status(404).json({ ok: false, error: 'not_found' });
});
