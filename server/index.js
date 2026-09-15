// index.js - 服务入口
// Express 托管 client 静态网页 + Socket.IO 实时双向通信 + /api/command + /api/bot/* HTTP 路由
// 监听 0.0.0.0:process.env.PORT || 3000（适配腾讯云 Cloud Run 端口注入）

const path = require('path');
const express = require('express');
const http = require('http');
const { Server: SocketIOServer } = require('socket.io');
const game = require('./game');
const persist = require('./persist');
const hunt = require('./hunt');
const chronicle = require('./chronicle');
const ecology = require('./ecology');

// 注入全局生态模块到 hunt.js，使惊扰阈值随象群情绪动态变化
hunt.setEcology(ecology);

// ============ 应用初始化 ============
const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  // 允许 Trae 预览 / 腾讯云容器化跨域接入
  cors: { origin: '*', methods: ['GET', 'POST'] },
  path: '/socket.io/'
});

// 根据 socket.id 查找 socket 实例（探索事件推送用）
function findSocketById(id) {
  return io.sockets.sockets.get(id) || null;
}

// 静态托管前端：从项目根的 client 目录
app.use(express.static(path.join(__dirname, '..', 'client')));
// 世界史册页路由（需求固定 /chronicle；实际文件为 chronicle.html）
app.get('/chronicle', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'chronicle.html'));
});
// 静态托管 AI 生成的四格漫画图片：.data/chronicles/images/<chronicleId>/panel-N.ext
app.use('/chronicle-assets', express.static(chronicle.IMAGES_DIR));
// 解析 JSON body
app.use(express.json({ limit: '2mb' }));

// 端口：本地默认 3000；腾讯云 Cloud Run / TKE 注入 PORT 时自动适配
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0'; // 必须 0.0.0.0，满足 Trae 预览与容器外访问

// ============ HTTP 路由 ============

// 辅助：广播 房间全量快照 + 触发持久化（debounce 500ms）
// 用于所有 房间状态变更后；地图元数据本身不持久化
function broadcastRoomState(roomId) {
  const snapshot = game.getRoomState(roomId);
  if (snapshot) io.to(roomId).emit('room:state', snapshot);
  persist.saveDebounced(roomId);
}

// ============ 编年史模块初始化 ============
// AI 流水线进度（文本/每格漫画完成）实时推送给对应房间
chronicle.init({
  onUpdate: (entry) => {
    io.to(entry.roomId).emit('chronicle:update', {
      id: entry.id,
      expeditionNo: entry.expeditionNo,
      zh: entry.zh,
      en: entry.en,
      textSource: entry.textSource,
      comic: entry.comic,
      createdAt: entry.createdAt
    });
  }
});

// ============ 围猎对局辅助 ============
// interact 完成后的 hunt 钩子：足迹侦查 / 灌木伪装 / 陷阱布设
// 返回 true 表示触发了 hunt 状态变化（调用方随后会 broadcastRoomState）
function hookAfterInteract(room, actorInfo, result) {
  if (!room || !room.hunt || !result || !result.result) return false;
  const r = result.result;
  const common = {
    actorName: actorInfo.name,
    actorKind: actorInfo.kind,
    role: actorInfo.role
  };
  let changed = false;
  // 足迹侦查 / 灌木伪装
  const n1 = hunt.noteInteraction(room, { ...common, subtype: r.subtype, elementId: r.elementId });
  if (n1 && n1.matched) {
    changed = true;
    if (n1.advanced) announcePhase(room.roomId, room.hunt.phase);
  }
  // 陷阱布设（idle→armed 的那次）
  if (r.type === 'trap' && r.state === 'armed') {
    const el = room.elements.get(r.elementId);
    const n2 = hunt.noteTrapArmed(room, {
      ...common,
      elementId: r.elementId,
      x: el ? el.x : null,
      y: el ? el.y : null
    });
    if (n2 && n2.matched) {
      changed = true;
      if (n2.advanced) announcePhase(room.roomId, room.hunt.phase);
    }
  }
  return changed;
}

// 阶段自动推进时广播系统消息
function announcePhase(roomId, phase) {
  const textMap = {
    preparing: '足迹已辨，兽群动向明了。进入筹备阶段：布设陷阱、以灌木伪装。',
    confronting: '陷阱就位，伪装已成。进入对峙阶段：靠近兽群（90 步内）惊扰它。',
    finale: '兽群被分割！围猎进入收官。'
  };
  if (!textMap[phase]) return;
  io.to(roomId).emit('system:message', {
    id: 'm_' + Math.random().toString(36).slice(2, 10),
    type: 'system', from: null, fromKind: 'system',
    text: textMap[phase],
    ts: Date.now()
  });
}

// 结算后的统一处理：成功触发编年史流水线，失败仅写日志
function afterSettled(roomId, settled) {
  const room = game.getRoom(roomId);
  if (!room || !settled || !settled.ok) return;
  if (settled.result === 'success' && settled.replay) {
    // 回填远征编号到对局状态（chronicle 内部生成编号）
    const entry = chronicle.processSuccessfulHunt(settled.replay);
    room.hunt.expeditionNo = entry.expeditionNo;
    // 更新全局生态：狩猎成功 → 压力 +1，象群情绪可能升级
    const eco = ecology.onHuntSuccess();
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'system',
      from: null,
      fromKind: 'system',
      text: `围猎成功！荒原第 ${entry.expeditionNo} 次远征载入史册，编年史记与四格岩画正在生成中……（象群情绪：${eco.moodName}，分割需 ${eco.startleThreshold} 次惊扰）`,
      ts: Date.now()
    });
  } else if (settled.result === 'failed' && settled.replay) {
    chronicle.logFailedHunt(settled.replay);
    ecology.onHuntFail();
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'system',
      from: null,
      fromKind: 'system',
      text: '围猎失败，本次撤离仅记录于部族口述，不刻入磐石。',
      ts: Date.now()
    });
  }
  broadcastRoomState(roomId);
}

// 开始远征（Socket 与 HTTP 共用）
function startHuntForRoom(roomId) {
  const room = game.getRoom(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  const r = hunt.startHunt(room);
  if (!r.ok) return r;
  io.to(roomId).emit('system:message', {
    id: 'm_' + Math.random().toString(36).slice(2, 10),
    type: 'system', from: null, fromKind: 'system',
    text: '远征开始：猛犸象群已在北境现身，追踪者请沿冻土足迹侦查。',
    ts: Date.now()
  });
  broadcastRoomState(roomId);
  return { ok: true, hunt: hunt.huntSnapshot(room) };
}

// 惊扰兽群（Socket 真人 / HTTP bot 共用）
function startleForRoom(roomId, actor) {
  const room = game.getRoom(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  const r = hunt.startleHerd(room, actor);
  if (!r.ok) return r;
  if (r.fumbled) {
    // 生存状态 debuff 导致惊扰失手（不推进兽群状态，可重试）
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'system', from: actor.actorName, fromKind: actor.actorKind || 'human',
      text: `${actor.actorName} 试图惊扰兽群，却因体力不支/饥寒交迫而失手，象群依旧${{ alert: '警觉', panic: '慌乱', split: '被分割' }[r.herdState] || '平静'}。稍作休整再试。`,
      ts: Date.now()
    });
  } else {
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'system', from: actor.actorName, fromKind: actor.actorKind || 'human',
      text: `${actor.actorName} 逼近惊扰兽群（第 ${r.startleCount} 次），象群${{ alert: '警觉', panic: '慌乱', split: '被分割' }[r.herdState] || '平静'}。`,
      ts: Date.now()
    });
  }
  broadcastRoomState(roomId);
  if (r.settled) afterSettled(roomId, r.settled);
  return r;
}

// 手动结算（撤离/失败演示；成功走自动结算，手动成功需满足全部条件）
function settleHuntForRoom(roomId, result, reason) {
  const room = game.getRoom(roomId);
  if (!room) return { ok: false, error: 'room_not_found' };
  const r = hunt.settleHunt(room, { result, reason, forcedBy: result === 'success' ? 'manual' : 'manual' });
  if (!r.ok) return r;
  afterSettled(roomId, r);
  return r;
}

// 健康检查（腾讯云容器探针可用）
app.get('/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime(), rooms: game.listRooms().length });
});

// 调试：列出所有房间（MVP 暂留便于测试，生产环境建议关闭）
app.get('/api/rooms', (req, res) => {
  res.json({ ok: true, rooms: game.listRooms() });
});

// 全局地图元数据（所有房间共用同一片荒原）
app.get('/api/map', (req, res) => {
  res.json({ ok: true, map: game.getMapMeta() });
});

// ============ 围猎对局 HTTP 接口（外部 AI / bot / 调试用） ============
// 开始远征
app.post('/api/hunt/start', (req, res) => {
  const { roomId } = req.body || {};
  if (!roomId) return res.status(400).json({ ok: false, error: 'invalid_params' });
  const r = startHuntForRoom(roomId);
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
});

// 惊扰兽群（外部 bot：actorId 必填，需在兽群 90 像素内）
app.post('/api/hunt/startle', (req, res) => {
  const { roomId, actorId } = req.body || {};
  if (!roomId || !actorId) return res.status(400).json({ ok: false, error: 'invalid_params' });
  const room = game.getRoom(roomId);
  if (!room) return res.status(404).json({ ok: false, error: 'room_not_found' });
  const bot = room.bots.get(actorId);
  const player = room.players.get(actorId);
  const who = bot || player;
  if (!who) return res.status(404).json({ ok: false, error: 'actor_not_found' });
  const r = startleForRoom(roomId, {
    actorId,
    actorName: who.name,
    actorKind: bot ? 'bot' : 'human',
    role: who.role
  });
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
});

// 手动结算（撤离=失败 / 强制成功；成功需满足全部条件）
app.post('/api/hunt/settle', (req, res) => {
  const { roomId, result, reason } = req.body || {};
  if (!roomId || !['success', 'failed'].includes(result)) {
    return res.status(400).json({ ok: false, error: 'invalid_params' });
  }
  const r = settleHuntForRoom(roomId, result, reason || (result === 'failed' ? 'manual_abort' : null));
  if (!r.ok) return res.status(400).json(r);
  // 手动结算返回轻量结果（replay 较大，剥离原始 eventLog 输出）
  const { eventLog, ...replayLite } = r.replay || {};
  res.json({ ok: true, result: r.result, durationMs: r.durationMs, replay: replayLite });
});

// ============ 编年史 HTTP 接口 ============
// 史册列表（时序倒序）
app.get('/api/chronicle', (req, res) => {
  res.json({ ok: true, chronicles: chronicle.listEntries() });
});
// 单篇详情
app.get('/api/chronicle/:id', (req, res) => {
  const entry = chronicle.getEntry(req.params.id);
  if (!entry) return res.status(404).json({ ok: false, error: 'not_found' });
  res.json({ ok: true, chronicle: entry });
});

// 全局生态状态（象群情绪、狩猎压力、惊扰阈值）
app.get('/api/ecology', (req, res) => {
  res.json({ ok: true, ecology: ecology.snapshot() });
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
    broadcastRoomState(roomId);  // 广播 房间快照 + 持久化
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
  broadcastRoomState(roomId);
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
  if (snapshot) { io.to(roomId).emit('room:state', snapshot); persist.saveDebounced(roomId); }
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
    // 写入消息历史（type='chat'） + 广播到房内全员
    const room = game.getRoom(roomId);
    const msg = game.pushSystemMessage(
      room,
      String(payload.text).slice(0, 500),
      bot.name,
      'chat',
      { fromId: botId, fromKind: 'bot' }
    );
    io.to(roomId).emit('system:message', msg);
    persist.saveDebounced(roomId);  // 消息历史变更 持久化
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
    persist.saveDebounced(roomId);  // bot 位置变化 持久化
  } else if (action === 'interact') {
    // bot 与场景元素交互；interactElement 已更新元素状态并返回文本
    // 把交互文本写入消息历史 + 广播到房内全员
    const room = game.getRoom(roomId);
    if (result.result && result.result.text) {
      const msg = game.pushSystemMessage(
        room,
        result.result.text,
        bot.name,
        'system',
        { fromId: botId, fromKind: 'bot' }
      );
      io.to(roomId).emit('system:message', msg);
    }
    // 围猎钩子：足迹侦查 / 灌木伪装 / 陷阱布设进度
    hookAfterInteract(room, { name: bot.name, kind: 'bot', role: bot.role }, result);
    broadcastRoomState(roomId);  // 广播 房间快照 + 持久化
  }
  res.json(result);
});

// ============ Socket.IO 事件路由 ============

io.on('connection', (socket) => {
  console.log(`[+] ${socket.id} 已连接`);

  // 创建房间（payload 可带 role：scout/crafter/spearer/leader/member）
  socket.on('room:create', ({ playerName, role } = {}, ack) => {
    const result = game.createRoom(socket, { playerName, role });
    if (!result.ok) {
      console.log(`[room:create] 失败 ${socket.id} ${result.error}`);
      if (typeof ack === 'function') ack(result);
      return;
    }
    socket.join(result.roomId);
    socket.emit('room:state', game.getRoomState(result.roomId));
    // 推送新成员生存简报（育婴日志）到该玩家"邮箱"
    if (result.briefing) {
      socket.emit('life:briefing', result.briefing);
    }
    // 推送初始可视范围报告（MUD 探索）
    if (result.initialReport) {
      socket.emit('explore:report', result.initialReport);
    }
    persist.saveDebounced(result.roomId);  // 新建 房间 立即持久化
    console.log(`[room:create] ${socket.id} -> 房间 ${result.roomId}`);
    if (typeof ack === 'function') ack(result);
  });

  // 加入房间（payload 可带 role）
  socket.on('room:join', ({ roomId, playerName, role } = {}, ack) => {
    const result = game.joinRoom(socket, { roomId, playerName, role });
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
    persist.saveDebounced(roomId);  // 玩家加入后 持久化
    // 推送生存简报（育婴日志）到该玩家"邮箱"
    if (result.briefing) {
      socket.emit('life:briefing', result.briefing);
      // 简报摘要写入房间消息历史，作为邮箱存档（所有人可见）
      const room = game.getRoom(roomId);
      if (room) {
        game.pushSystemMessage(
          room,
          `【生存日志】${result.briefing.title}：${result.briefing.summary} ${result.briefing.suggestion}`,
          player.name,
          'life',
          { fromId: socket.id, fromKind: 'human' }
        );
        io.to(roomId).emit('system:message', {
          id: 'm_' + Math.random().toString(36).slice(2, 10),
          type: 'life',
          from: player.name,
          fromKind: 'human',
          text: `【生存日志】${result.briefing.title}：${result.briefing.summary}`,
          ts: Date.now()
        });
      }
    }
    // 推送初始可视范围报告（MUD 探索）
    if (result.initialReport) {
      socket.emit('explore:report', result.initialReport);
    }
    // 广播系统消息到房内全员（含分工角色）
    io.to(roomId).emit('system:message', {
      id: 'm_' + Math.random().toString(36).slice(2, 10),
      type: 'system',
      from: null,
      text: `${player.name}（${hunt.ROLE_NAMES[player.role] || '族人'}）加入了房间`,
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
      if (snapshot) { io.to(result.roomId).emit('room:state', snapshot); persist.saveDebounced(result.roomId); }
      console.log(`[room:leave] ${socket.id}(${result.player.name}) <- 房间 ${result.roomId}`);
    }
  });

  // 玩家聊天
  socket.on('chat:message', ({ text } = {}) => {
    const info = game.playerOf(socket.id);
    if (!info) return;
    const { roomId, player } = info;
    const room = game.getRoom(roomId);
    if (!room) return;
    // 写入消息历史（type='chat'） + 广播到房内全员（含发送者）
    const msg = game.pushSystemMessage(
      room,
      String(text).slice(0, 500),
      player.name,
      'chat',
      { fromId: socket.id, fromKind: 'human' }
    );
    io.to(roomId).emit('system:message', msg);
    persist.saveDebounced(roomId);  // 消息历史变更 持久化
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
    // 把交互文本写入消息历史 + 广播到房内全员
    const room = game.getRoom(roomId);
    if (result.result && result.result.text) {
      const msg = game.pushSystemMessage(
        room,
        result.result.text,
        player.name,
        'system',
        { fromId: socket.id, fromKind: 'human' }
      );
      io.to(roomId).emit('system:message', msg);
    }
    // 围猎钩子：足迹侦查 / 灌木伪装 / 陷阱布设进度（可能自动推进阶段）
    hookAfterInteract(room, { name: player.name, kind: 'human', role: player.role }, result);
    broadcastRoomState(roomId);  // 广播 房间快照 + 持久化
    if (typeof ack === 'function') ack({ ok: true, result: result.result });
  });

  // ============ 围猎对局：玩家 Socket 事件 ============
  // 开始远征（任意房内成员可发起）
  socket.on('hunt:start', (_payload = {}, ack) => {
    const info = game.playerOf(socket.id);
    if (!info) {
      if (typeof ack === 'function') ack({ ok: false, error: 'not_in_room' });
      return;
    }
    const r = startHuntForRoom(info.roomId);
    if (typeof ack === 'function') ack(r);
  });

  // 惊扰兽群（需移动到兽群 90 像素内后触发）
  socket.on('hunt:startle', (_payload = {}, ack) => {
    const info = game.playerOf(socket.id);
    if (!info) {
      if (typeof ack === 'function') ack({ ok: false, error: 'not_in_room' });
      return;
    }
    const r = startleForRoom(info.roomId, {
      actorId: socket.id,
      actorName: info.player.name,
      actorKind: 'human',
      role: info.player.role
    });
    if (typeof ack === 'function') ack(r);
  });

  // 撤离（结算失败；仅记录日志，不生成史记/漫画）
  socket.on('hunt:abort', (_payload = {}, ack) => {
    const info = game.playerOf(socket.id);
    if (!info) {
      if (typeof ack === 'function') ack({ ok: false, error: 'not_in_room' });
      return;
    }
    const r = settleHuntForRoom(info.roomId, 'failed', 'team_abort');
    if (typeof ack === 'function') ack(r);
  });

  // ============ MUD 探索系统 ============

  // 探索指令（文字）
  socket.on('explore:command', ({ text } = {}, ack) => {
    if (!text || typeof text !== 'string') {
      if (typeof ack === 'function') ack({ ok: false, error: 'invalid_text' });
      return;
    }
    const result = game.processExploreCommand(socket, text);
    if (!result.ok) {
      if (typeof ack === 'function') ack(result);
      return;
    }
    const info = game.playerOf(socket.id);
    const roomId = info?.roomId;
    // 推送报告
    if (result.report) {
      socket.emit('explore:report', result.report);
    }
    if (result.action === 'start_task') {
      socket.emit('explore:task_started', { task: result.task });
      const room = game.getRoom(roomId);
      if (room) {
        game.pushSystemMessage(room, `${info?.player?.name || '族人'} 出发向${result.task.direction}探索（${result.task.purpose}）`, info?.player?.name, 'explore');
      }
    }
    // 同步位置
    if (roomId) {
      io.to(roomId).emit('room:state', game.getRoomState(roomId));
    }
    if (typeof ack === 'function') ack({ ok: true, action: result.action });
  });

  // 确认发现事件
  socket.on('explore:confirm', ({ choice } = {}, ack) => {
    const result = game.confirmExploreEvent(socket, choice);
    if (!result.ok) {
      if (typeof ack === 'function') ack(result);
      return;
    }
    const info = game.playerOf(socket.id);
    const roomId = info?.roomId;
    if (result.report) {
      socket.emit('explore:report', result.report);
    }
    if (result.message) {
      socket.emit('explore:log', { logs: [result.message] });
    }
    if (roomId) {
      io.to(roomId).emit('room:state', game.getRoomState(roomId));
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  // 取消托管
  socket.on('explore:cancel', (_payload, ack) => {
    const result = game.cancelExploreTask(socket);
    if (typeof ack === 'function') ack(result);
  });

  // 断线
  socket.on('disconnect', () => {
    const result = game.handleDisconnect(socket);
    if (result.ok && result.player) {
      io.to(result.roomId).emit('player:left', { playerId: socket.id, kind: 'human' });
      const snapshot = game.getRoomState(result.roomId);
      if (snapshot) { io.to(result.roomId).emit('room:state', snapshot); persist.saveDebounced(result.roomId); }
      console.log(`[-] ${socket.id}(${result.player.name}) 断线 <- 房间 ${result.roomId}`);
    } else {
      console.log(`[-] ${socket.id} 断线（不在任何房间内）`);
    }
  });
});

// ============ 启动服务 ============
// 启动时从磁盘恢复已持久化的房间（地图元数据由 game.js 加载 map.json）
persist.restoreAll();
// 恢复历史编年史记与漫画归档
chronicle.restoreAll();

// ============ 生存状态全局 tick（1:1 真实时间） ============
// 每分钟更新所有房间玩家的饥饿/口渴/疲劳/体温（服务器托管，玩家不操作也持续消耗）
// v1 克制：只产生轻度 debuff，不致死
setInterval(() => {
  game.tickAllLife();
}, 60 * 1000);

// 每 5 秒推进所有房间的探索托管任务（真实速度移动 + 事件检测）
setInterval(() => {
  for (const roomId of game.listRooms()) {
    const events = game.tickExploreTasks(roomId);
    for (const evt of events) {
      const room = game.getRoom(roomId);
      if (!room) continue;
      const socket = findSocketById(evt.playerId);
      if (!socket) continue;
      if (evt.type === 'explore:event') {
        socket.emit('explore:event', { discovery: evt.discovery, progress: evt.progress });
      } else if (evt.type === 'explore:log') {
        socket.emit('explore:log', { logs: evt.logs });
      } else if (evt.type === 'explore:arrived') {
        socket.emit('explore:arrived', { task: evt.task, report: evt.report });
        // 同步房间状态
        io.to(roomId).emit('room:state', game.serializeRoom(room));
      }
    }
  }
}, 5000);

server.listen(PORT, HOST, () => {
  console.log(`The Mud on Stone｜石上泥痕 服务已启动`);
  console.log(`监听: http://${HOST}:${PORT}`);
  console.log(`本地访问: http://localhost:${PORT}`);
  const mapMeta = game.getMapMeta();
  console.log(`地图: ${mapMeta.loaded ? '已加载' : '降级到随机'}，元素 ${mapMeta.elementCount} 个，分区 ${mapMeta.regions.length} 个`);
});

// ============ 优雅关闭：把内存中的 房间状态 写入磁盘 ============
function gracefulShutdown(signal) {
  console.log(`\n[shutdown] 收到 ${signal}，开始持久化 房间状态...`);
  persist.flushAll();
  console.log('[shutdown] 持久化完成，退出进程');
  process.exit(0);
}
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

// ============ 兜底：404 ============
app.use((req, res) => {
  res.status(404).json({ ok: false, error: 'not_found' });
});
