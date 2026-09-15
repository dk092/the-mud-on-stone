// app.js - 前端入口
// socket 连接管理 + 事件监听 + UI 绑定 + Canvas 荒原占位绘制
// 容纳真人玩家与 AI bot 的统一 actors 列表渲染

'use strict';

// ============ 全局状态 ============
let socket = null;           // Socket.IO 客户端
let currentRoomId = null;    // 当前所在房间号
let currentActorId = null;   // 当前玩家 id（= socket.id）
const MSG_VIEW_CAP = 100;    // 消息面板最多保留 100 条
// Canvas 上所有 actor 的最新位置缓存：actorId -> {x, y, name, kind}
const actorPositions = new Map();
// Canvas 上所有场景元素的最新状态缓存：elementId -> element
const elementPositions = new Map();
// 全局地图元数据缓存（从 room:state.mapMeta 同步）
let mapMeta = { loaded: false, meta: {}, regions: [] };
// 当前围猎对局快照（从 room:state.hunt 同步；null=未开始）
let huntState = null;
// 当前玩家的经验地图标记（confirmed/suspected/path）
let myMapMarks = { confirmed: [], suspected: [], path: [] };

// ============ DOM 引用 ============
const $ = (id) => document.getElementById(id);
const els = {
  statusLed: $('status-led'),
  statusText: $('status-text'),
  playerName: $('player-name'),
  playerRole: $('player-role'),
  roomIdInput: $('room-id-input'),
  btnCreate: $('btn-create'),
  btnJoin: $('btn-join'),
  btnLeave: $('btn-leave'),
  roomInfo: $('room-info'),
  actors: $('actors'),
  actorCount: $('actor-count'),
  messages: $('messages'),
  chatText: $('chat-text'),
  btnSend: $('btn-send'),
  canvas: $('canvas'),
  // 围猎 HUD 与控制面板
  huntHud: $('hunt-hud'),
  huntPhases: $('hunt-phases'),
  huntDetail: $('hunt-detail'),
  huntPanel: $('hunt-panel'),
  btnHuntStart: $('btn-hunt-start'),
  btnHuntStartle: $('btn-hunt-startle'),
  btnHuntAbort: $('btn-hunt-abort'),
  huntGuide: $('hunt-guide'),
  // 自身生存状态（托管系统给出感受描述）
  lifeStatus: $('life-status'),
  lifeOverall: $('life-overall'),
  lifeHunger: $('life-hunger'),
  lifeThirst: $('life-thirst'),
  lifeFatigue: $('life-fatigue'),
  lifeTemperature: $('life-temperature'),
  lifeShelter: $('life-shelter'),
  ecologyIndicator: $('ecology-indicator'),
  ecologyMood: $('ecology-mood'),
  // MUD 探索面板
  explorePanel: $('explore-panel'),
  exploreReport: $('explore-report'),
  exploreTask: $('explore-task'),
  taskStatus: $('task-status'),
  btnCancelExplore: $('btn-cancel-explore'),
  exploreConfirm: $('explore-confirm'),
  confirmText: $('confirm-text'),
  exploreText: $('explore-text'),
  btnExplore: $('btn-explore')
};
const ctx = els.canvas ? els.canvas.getContext('2d') : null;

// ============ Canvas 绘制：荒原场景 ============
// 整体重绘 = 静态背景（分区色带 + 岩画） + 所有 actor 位置点

// 绘制静态背景：按 mapMeta.regions 绘制地理分区色带 + 名称标签
// 地图未加载时降级到纵向渐变
function drawBackground() {
  if (!ctx) return;
  const w = els.canvas.width;
  const h = els.canvas.height;

  if (mapMeta.loaded && mapMeta.regions.length > 0) {
    // 按 regions 绘制分区色带（覆盖整个 Canvas）
    for (const r of mapMeta.regions) {
      ctx.fillStyle = r.color || '#2B2622';
      ctx.fillRect(r.x, r.y, r.width, r.height);
      // 分区名称标签
      ctx.fillStyle = 'rgba(200, 184, 158, 0.55)';
      ctx.font = '13px serif';
      ctx.fillText(r.name, r.x + 12, r.y + 22);
      // 分区上沿淡色分割线
      ctx.strokeStyle = 'rgba(110, 59, 46, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x + r.width, r.y);
      ctx.stroke();
    }
  } else {
    // 降级：原纵向渐变（地图未加载时）
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#1F1B17');
    grad.addColorStop(0.6, '#2B2622');
    grad.addColorStop(1, '#3A2F23');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  // 赭石手印岩画占位（左上区，作为远古装饰元素）
  ctx.fillStyle = 'rgba(184, 151, 112, 0.35)';
  drawHandprint(80, 80, 22);
  drawHandprint(150, 110, 18);
  drawHandprint(60, 160, 20);

  // 简单岩画线条（右下区，模拟远古刻画痕迹）
  ctx.strokeStyle = 'rgba(110, 59, 46, 0.5)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(550, 380);
  ctx.bezierCurveTo(600, 340, 660, 360, 720, 320);
  ctx.stroke();

  // 提示文字
  ctx.fillStyle = 'rgba(139, 129, 112, 0.6)';
  ctx.font = '12px serif';
  ctx.fillText('荒原地图（WASD/方向键移动，E 键与最近元素交互）', 16, h - 16);
}

// 绘制所有 actor 位置点
function drawActors() {
  if (!ctx) return;
  for (const a of actorPositions.values()) {
    if (typeof a.x !== 'number' || typeof a.y !== 'number') continue;
    const isMe = a.id === currentActorId;
    const isBot = a.kind === 'bot';
    // 颜色：自己 = 苔藓亮色；真人同伴 = 米黄；bot = 赭石棕
    const color = isMe ? '#A8C490' : (isBot ? '#B89770' : '#C8B89E');
    const radius = isMe ? 6 : 5;
    // 外圈光晕
    ctx.fillStyle = isMe ? 'rgba(168, 196, 144, 0.25)' : 'rgba(184, 151, 112, 0.2)';
    ctx.beginPath();
    ctx.arc(a.x, a.y, radius + 4, 0, Math.PI * 2);
    ctx.fill();
    // 主体点
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(a.x, a.y, radius, 0, Math.PI * 2);
    ctx.fill();
    // 名字标签
    ctx.fillStyle = 'rgba(200, 184, 158, 0.85)';
    ctx.font = '11px sans-serif';
    const label = (isBot ? '[AI] ' : '') + (a.name || a.id.slice(0, 6));
    ctx.fillText(label, a.x + 8, a.y - 6);
  }
}

// 绘制所有场景元素
// terrain（地形）：空心方块 + 描述
// resource（资源点）：实心圆 + 库存数字
// trap（陷阱）：三角，按 state 上色（idle=灰 / armed=暗红 / triggered=亮红）
function drawElements() {
  if (!ctx) return;
  for (const el of elementPositions.values()) {
    if (typeof el.x !== 'number' || typeof el.y !== 'number') continue;
    const cx = el.x;
    const cy = el.y;
    if (el.subtype === 'track') {
      // 猛犸足迹：椭圆足印；未探查半透明描边（似有似无），已探查实心赭红
      const found = !!el.trackFound;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.fillStyle = found ? 'rgba(138, 59, 46, 0.85)' : 'rgba(200, 184, 158, 0.28)';
      ctx.strokeStyle = found ? 'rgba(200, 184, 158, 0.8)' : 'rgba(200, 184, 158, 0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, 11, 8, -0.2, 0, Math.PI * 2);
      if (found) ctx.fill();
      ctx.stroke();
      ctx.restore();
      if (found) {
        ctx.fillStyle = 'rgba(200, 184, 158, 0.85)';
        ctx.font = '10px sans-serif';
        ctx.fillText('足迹已辨', cx + 14, cy + 3);
      }
    } else if (el.type === 'terrain') {
      // 空心方块
      ctx.strokeStyle = 'rgba(184, 151, 112, 0.7)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - 8, cy - 8, 16, 16);
      ctx.fillStyle = 'rgba(200, 184, 158, 0.8)';
      ctx.font = '10px sans-serif';
      ctx.fillText(el.name, cx + 12, cy + 4);
    } else if (el.type === 'resource') {
      // 实心圆 + 库存
      const color = el.stock > 0 ? '#8A9A7B' : '#5C5448';
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();
      // 库存数字
      ctx.fillStyle = 'rgba(31, 27, 23, 0.95)';
      ctx.font = 'bold 10px sans-serif';
      ctx.fillText(String(el.stock), cx - 3, cy + 3);
      ctx.fillStyle = 'rgba(200, 184, 158, 0.8)';
      ctx.font = '10px sans-serif';
      ctx.fillText(el.name, cx + 12, cy + 4);
    } else if (el.type === 'trap') {
      // 三角，按 state 上色
      const colorMap = { idle: '#5C5448', armed: '#8A3B2E', triggered: '#E65B3E' };
      const color = colorMap[el.state] || '#5C5448';
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 9);
      ctx.lineTo(cx - 8, cy + 6);
      ctx.lineTo(cx + 8, cy + 6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(200, 184, 158, 0.8)';
      ctx.font = '10px sans-serif';
      ctx.fillText(`${el.name}[${el.state}]`, cx + 12, cy + 4);
    }
  }
}

// 绘制猛犸象群（围猎对局期间出现）
// 兽群状态着色：calm 石灰 / alert 土黄 / panic 赭橙 / split 暗红（已被分割）
function drawHerd() {
  if (!ctx || !huntState || !huntState.herd) return;
  const { x: hx, y: hy, state, size } = huntState.herd;
  const colorMap = {
    calm: '#7A7066',
    alert: '#B89770',
    panic: '#C8763E',
    split: '#8A3B2E'
  };
  const color = colorMap[state] || '#7A7066';
  // 象群围绕 herd 坐标松散排布（确定性偏移，避免抖动）
  const n = Math.max(1, Math.min(6, size || 5));
  for (let i = 0; i < n; i++) {
    const ox = ((i % 3) - 1) * 26 + (i >= 3 ? 10 : 0);
    const oy = (i >= 3 ? 18 : 0) + ((i % 2) ? 6 : -4);
    // split 状态象群向南北散开
    const sx = state === 'split' ? ox * 2.2 : ox;
    const sy = state === 'split' ? (i % 2 ? 26 : -14) : oy;
    drawMammoth(hx + sx, hy + sy, color, state === 'split' && i === 0);
  }
  // 兽群状态标签
  const labelMap = { calm: '象群·平静', alert: '象群·警觉', panic: '象群·慌乱', split: '象群·已分割' };
  ctx.fillStyle = 'rgba(230, 210, 180, 0.9)';
  ctx.font = 'bold 12px serif';
  ctx.fillText(labelMap[state] || '象群', hx - 24, hy - 34);
}

// 单个猛犸剪影（椭圆身体 + 头 + 弯牙 + 四腿）
function drawMammoth(cx, cy, color, isLead) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.globalAlpha = isLead ? 1 : 0.92;
  // 身体
  ctx.beginPath();
  ctx.ellipse(0, 0, 15, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  // 头
  ctx.beginPath();
  ctx.ellipse(-13, -3, 7, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  // 弯牙
  ctx.strokeStyle = '#C8B89E';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(-17, 2, 5, 0.2, 2.6);
  ctx.stroke();
  // 腿
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-8, 8); ctx.lineTo(-8, 16);
  ctx.moveTo(7, 8); ctx.lineTo(7, 16);
  ctx.stroke();
  ctx.restore();
}

// 整体重绘：背景 → 元素 → 兽群 → actor（actor 在最上层）
function drawScene() {
  drawBackground();
  drawElements();
  drawMapMarks();   // 经验地图：已确认地标 + 推测标记
  drawHerd();
  drawActors();
}

// 绘制经验地图标记（confirmed=实心图标，suspected=虚线问号）
function drawMapMarks() {
  if (!ctx) return;
  // 推测标记（虚线圆圈 + 问号）
  for (const m of (myMapMarks.suspected || [])) {
    const x = m.x + 8, y = m.y + 8;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 200, 100, 0.7)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255, 200, 100, 0.9)';
    ctx.font = 'bold 14px serif';
    ctx.textAlign = 'center';
    ctx.fillText('?', x, y + 5);
    ctx.restore();
  }
  // 确认地标（实心小图标）
  for (const m of (myMapMarks.confirmed || [])) {
    const x = m.x + 8, y = m.y + 8;
    ctx.save();
    ctx.fillStyle = '#E8B860';
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1a1612';
    ctx.font = '9px serif';
    ctx.textAlign = 'center';
    const label = m.type === 'spring' ? '水' : m.type === 'berry' ? '果' : m.type === 'flint' ? '燧' : m.type === 'wood' ? '柴' : '●';
    ctx.fillText(label, x, y + 3);
    ctx.restore();
  }
}

// 渲染探索报告（双层：战术报告 + 生存提示）
function renderExploreReport(report) {
  if (!els.exploreReport) return;
  const tactical = (report.tactical || []).map(t => `<li>${escapeHtml(t)}</li>`).join('');
  const survival = (report.survival || []).map(s => `<li>${escapeHtml(s)}</li>`).join('');
  els.exploreReport.innerHTML = `
    <div class="report-section">
      <div class="report-title">【战术报告】</div>
      <ul class="report-list">${tactical || '<li>无异常。</li>'}</ul>
    </div>
    <div class="report-section">
      <div class="report-title">【生存提示】</div>
      <ul class="report-list survival">${survival || '<li>环境稳定。</li>'}</ul>
    </div>
  `;
}

// 兼容旧调用名（drawCanvas 仍指向绘制背景占位，用于初始化）
function drawCanvas() {
  drawBackground();
}

// 画一只简化版赭石手印
function drawHandprint(cx, cy, r) {
  ctx.save();
  ctx.translate(cx, cy);
  // 手掌
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  // 五指
  for (let i = 0; i < 5; i++) {
    const angle = (Math.PI * 2 / 5) * i - Math.PI / 2;
    const fx = Math.cos(angle) * r * 1.4;
    const fy = Math.sin(angle) * r * 1.4;
    ctx.beginPath();
    ctx.arc(fx, fy, r * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ============ Socket 连接管理 ============
function connectSocket() {
  socket = io({
    // 自动重连
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 1000
  });

  // 连接成功
  socket.on('connect', () => {
    setConnected(true);
    currentActorId = socket.id;
    console.log('[socket] 已连接，id=' + socket.id);
  });

  // 断线
  socket.on('disconnect', () => {
    setConnected(false);
    console.log('[socket] 已断开');
  });

  // 重连尝试
  socket.on('reconnect_attempt', (n) => {
    console.log('[socket] 重连中… 第 ' + n + ' 次');
  });

  // ============ 业务事件 ============

  // 全量房间快照
  socket.on('room:state', (snapshot) => {
    if (!snapshot) return;
    currentRoomId = snapshot.roomId;
    // 同步全局地图元数据（用于 drawBackground 按 regions 绘制分区色带）
    if (snapshot.mapMeta) {
      mapMeta = snapshot.mapMeta;
    }
    // 同步 actor 位置缓存（全量替换）
    actorPositions.clear();
    for (const a of (snapshot.actors || [])) {
      actorPositions.set(a.id, { ...a });
    }
    // 同步场景元素缓存（全量替换，含库存/状态变化）
    elementPositions.clear();
    for (const el of (snapshot.elements || [])) {
      elementPositions.set(el.id, { ...el });
    }
    // 同步围猎对局快照（未开始时为 null）
    huntState = snapshot.hunt || null;
    // 同步全局象群情绪（对局快照中携带，无对局时用上次 fetch 的值）
    if (huntState && huntState.herdMoodName) {
      updateEcologyMood(huntState.herdMoodName);
    }
    renderRoomInfo(snapshot);
    renderActors(snapshot.actors || []);
    renderMessages(snapshot.messages || [], true);
    updateRoomControls(!!currentRoomId);
    renderHunt();
    renderLife(snapshot.actors || []);
    // 启用探索面板 + 同步当前玩家的经验地图标记
    if (els.explorePanel) {
      els.explorePanel.hidden = !currentRoomId;
      if (els.exploreText) els.exploreText.disabled = !currentRoomId;
      if (els.btnExplore) els.btnExplore.disabled = !currentRoomId;
    }
    // 找到当前玩家（按 socket.id 匹配）的 mapMarks
    const me = (snapshot.actors || []).find(a => a.id === socket.id);
    if (me && me.mapMarks) {
      myMapMarks = me.mapMarks;
    }
    drawScene();
  });

  // 编年史流水线进度（文本/漫画逐格生成完成时推送）
  socket.on('chronicle:update', (c) => {
    const panelsDone = c.comic ? c.comic.panels.filter(p => p.status === 'ready' || p.status === 'placeholder').length : 0;
    if (c.comic && c.comic.status === 'generating') {
      appendMessage({
        id: 'chr_' + c.id + '_' + panelsDone,
        type: 'system', from: null,
        text: `荒原刻痕生成中……第 ${panelsDone}/4 格岩画已落壁。`,
        ts: Date.now()
      });
    } else if (c.comic && (c.comic.status === 'ready' || c.comic.status === 'failed')) {
      appendMessage({
        id: 'chr_done_' + c.id,
        type: 'system', from: null,
        text: `第 ${c.expeditionNo} 次远征的编年史记与四格岩画已成，前往「世界史册」查看。`,
        ts: Date.now()
      });
    }
  });

  // 生存简报（育婴日志）：玩家上线时服务器推送离线期间的生存记录
  socket.on('life:briefing', (briefing) => {
    if (!briefing) return;
    // 以育婴日志卡片形式插入消息面板顶部
    const li = document.createElement('li');
    li.className = 'life-briefing';
    const timelineHtml = (briefing.timeline || [])
      .map(t => `<div class="life-log-item"><span class="life-log-time">${escapeHtml(t.time || '')}</span> <span class="life-log-text">${escapeHtml(t.text || '')}</span></div>`)
      .join('');
    li.innerHTML = `
      <div class="life-briefing-title">${escapeHtml(briefing.title || '生存日志')}</div>
      <div class="life-briefing-duration">离线时长：${escapeHtml(briefing.offlineDuration || '—')}</div>
      <div class="life-briefing-summary">${escapeHtml(briefing.summary || '')}</div>
      <div class="life-briefing-timeline">${timelineHtml}</div>
      <div class="life-briefing-suggestion">💡 ${escapeHtml(briefing.suggestion || '')}</div>
    `;
    // 插入到消息面板最顶部
    const placeholder = els.messages.querySelector('.muted:only-child');
    if (placeholder) els.messages.innerHTML = '';
    els.messages.insertBefore(li, els.messages.firstChild);
    els.messages.scrollTop = 0;
    trimMessages();
  });

  // ============ MUD 探索事件 ============

  // 可视范围报告（双层：战术 + 生存提示）
  socket.on('explore:report', (report) => {
    if (!report) return;
    renderExploreReport(report);
  });

  // 托管任务启动
  socket.on('explore:task_started', ({ task }) => {
    if (!els.exploreTask) return;
    els.exploreTask.hidden = false;
    els.taskStatus.textContent = `向${task.direction}探索中（${task.purpose}），预计 ${Math.round(task.durationMs / 60000)} 分钟，距离约 ${task.distanceMeters}m`;
    appendMessage({
      id: 'evt_' + Date.now(),
      type: 'explore',
      from: null,
      text: `出发向${task.direction}探索（${task.purpose}）`,
      ts: Date.now()
    });
  });

  // 赶路日志
  socket.on('explore:log', ({ logs }) => {
    if (!logs || !logs.length) return;
    for (const log of logs) {
      appendMessage({
        id: 'evt_' + Date.now(),
        type: 'explore',
        from: null,
        text: `【探索】${log}`,
        ts: Date.now()
      });
    }
  });

  // 发现事件（暂停托管，等待确认）
  socket.on('explore:event', ({ discovery, progress }) => {
    if (!discovery) return;
    if (els.exploreConfirm) {
      els.exploreConfirm.hidden = false;
      els.confirmText.textContent = `发现：${discovery.name}。${discovery.hint}`;
    }
    appendMessage({
      id: 'evt_' + Date.now(),
      type: 'explore',
      from: null,
      text: `【发现】${discovery.name}：${discovery.hint}`,
      ts: Date.now()
    });
  });

  // 到达终点
  socket.on('explore:arrived', ({ task, report }) => {
    if (els.exploreTask) els.exploreTask.hidden = true;
    appendMessage({
      id: 'evt_' + Date.now(),
      type: 'explore',
      from: null,
      text: `【到达】探索结束，共行进约 ${task.distanceMeters}m`,
      ts: Date.now()
    });
    if (report) renderExploreReport(report);
  });

  // 单个 actor 位置移动
  socket.on('actor:move', ({ actorId, kind, name, x, y }) => {
    const prev = actorPositions.get(actorId) || {};
    actorPositions.set(actorId, { ...prev, id: actorId, kind, name: name || prev.name, x, y });
    drawScene();
  });

  // 单个玩家加入（增量通知，主渲染仍依赖 room:state）
  socket.on('player:joined', ({ player }) => {
    appendMessage({
      id: 'evt_' + Date.now(),
      type: 'system',
      from: null,
      text: `${player.name} 加入了房间${player.kind === 'bot' ? '（AI）' : ''}`,
      ts: Date.now()
    });
  });

  // 单个玩家离开
  socket.on('player:left', ({ playerId, kind }) => {
    // 从位置缓存移除并重绘
    actorPositions.delete(playerId);
    drawScene();
    // 不在这里渲染列表（room:state 会刷新），仅追加一条系统消息
    appendMessage({
      id: 'evt_' + Date.now(),
      type: 'system',
      from: null,
      text: `${kind === 'bot' ? 'AI 成员' : '成员'} ${playerId} 离开了房间`,
      ts: Date.now()
    });
  });

  // 系统消息 / 聊天
  socket.on('system:message', (msg) => {
    appendMessage(msg);
  });

  // 外部 JSON 指令 / bot 动作广播
  socket.on('command:inject', ({ action, payload }) => {
    appendMessage({
      id: 'cmd_' + Date.now(),
      type: 'command',
      from: 'external',
      text: `[${action}] ${JSON.stringify(payload)}`,
      ts: Date.now()
    });
  });
}

// ============ UI 渲染 ============
function setConnected(connected) {
  els.statusLed.classList.toggle('connected', connected);
  els.statusText.textContent = connected ? '已连接' : '未连接';
}

function renderRoomInfo(snapshot) {
  if (!snapshot) {
    els.roomInfo.innerHTML = '<span class="muted">当前未在任何房间</span>';
    return;
  }
  const time = new Date(snapshot.createdAt).toLocaleString();
  els.roomInfo.innerHTML = `
    房间号：<strong>${snapshot.roomId}</strong><br>
    创建时间：${time}<br>
    成员：${snapshot.actors.length} 人
  `;
}

function renderActors(actors) {
  els.actorCount.textContent = actors.length;
  if (actors.length === 0) {
    els.actors.innerHTML = '<li class="muted">尚无成员</li>';
    return;
  }
  const roleNames = { scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人', npc: 'AI族人' };
  els.actors.innerHTML = actors.map(a => {
    const isMe = a.id === currentActorId;
    const cls = ['actor'];
    if (a.kind === 'bot') cls.push('bot');
    if (isMe) cls.push('me');
    const roleLabel = roleNames[a.role] || a.role || '';
    const role = roleLabel ? `<span class="actor-role">${roleLabel}</span>` : '';
    return `<li class="${cls.join(' ')}">
      <span>${a.kind === 'bot' ? '[AI] ' : ''}${escapeHtml(a.name)}</span>
      ${role}
    </li>`;
  }).join('');
}

// 重渲染消息列表（全量）
function renderMessages(messages, replaceAll) {
  if (replaceAll) {
    els.messages.innerHTML = '';
  }
  if (els.messages.children.length === 0 && messages.length === 0) {
    els.messages.innerHTML = '<li class="muted">尚无消息</li>';
    return;
  }
  // 若 placeholder 占位存在先清掉
  const placeholder = els.messages.querySelector('.muted');
  if (placeholder && messages.length > 0) {
    els.messages.innerHTML = '';
  }
  messages.forEach(m => appendMessageDom(m));
  // 滚动到底
  els.messages.scrollTop = els.messages.scrollHeight;
  trimMessages();
}

// 追加单条消息
function appendMessage(msg) {
  // 清掉初始 placeholder
  const placeholder = els.messages.querySelector('.muted:only-child');
  if (placeholder) els.messages.innerHTML = '';
  appendMessageDom(msg);
  els.messages.scrollTop = els.messages.scrollHeight;
  trimMessages();
}

function appendMessageDom(msg) {
  const li = document.createElement('li');
  let cls = msg.type || 'system';
  if (msg.fromKind === 'bot' || msg.fromId && msg.fromId.startsWith('bot_')) {
    cls += ' bot';
  }
  li.className = cls;
  const time = new Date(msg.ts || Date.now()).toLocaleTimeString();
  if (msg.type === 'chat') {
    li.innerHTML = `<span class="time">${time}</span> <span class="from">${escapeHtml(msg.from || '匿名')}</span>: ${escapeHtml(msg.text)}`;
  } else if (msg.type === 'command') {
    li.innerHTML = `<span class="time">${time}</span> <span class="from">${escapeHtml(msg.from || 'external')}</span> ${escapeHtml(msg.text)}`;
  } else {
    li.innerHTML = `<span class="time">${time}</span> ${escapeHtml(msg.text)}`;
  }
  els.messages.appendChild(li);
}

// 控制消息面板长度
function trimMessages() {
  while (els.messages.children.length > MSG_VIEW_CAP) {
    els.messages.removeChild(els.messages.firstChild);
  }
}

// 是否在房间内，控制按钮可用性
function updateRoomControls(inRoom) {
  els.btnLeave.disabled = !inRoom;
  els.chatText.disabled = !inRoom;
  els.btnSend.disabled = !inRoom;
  els.btnCreate.disabled = inRoom;
  els.btnJoin.disabled = inRoom;
  els.playerName.disabled = inRoom;
  els.playerRole.disabled = inRoom;
  els.roomIdInput.disabled = inRoom;
  // 围猎控制面板仅在房内显示
  els.huntPanel.hidden = !inRoom;
}

// ============ 围猎 HUD 渲染 ============
const HUNT_PHASES = [
  { key: 'scouting', label: '侦查寻迹' },
  { key: 'preparing', label: '设伏伪装' },
  { key: 'confronting', label: '惊扰对峙' },
  { key: 'finale', label: '收官存续' }
];
const HUNT_PHASE_INDEX = { idle: -1, scouting: 0, preparing: 1, confronting: 2, finale: 3, ended: 3 };

// 渲染自身生存状态（托管系统给出感受描述，无数值，像照顾婴儿）
function renderLife(actors) {
  if (!currentRoomId) {
    if (els.lifeStatus) els.lifeStatus.hidden = true;
    return;
  }
  const me = (actors || []).find(a => a.id === socket.id && a.kind === 'human');
  if (!els.lifeStatus) return;
  if (!me || !me.life) {
    els.lifeStatus.hidden = true;
    return;
  }
  els.lifeStatus.hidden = false;
  const l = me.life;
  els.lifeOverall.textContent = l.overall || '状态尚可';
  if (els.lifeHunger) els.lifeHunger.textContent = l.hunger || '';
  if (els.lifeThirst) els.lifeThirst.textContent = l.thirst || '';
  if (els.lifeFatigue) els.lifeFatigue.textContent = l.fatigue || '';
  if (els.lifeTemperature) els.lifeTemperature.textContent = l.temperature || '';
  // 岩洞庇护区标识（洞内安全恢复）
  if (els.lifeShelter) {
    els.lifeShelter.textContent = l.shelterText || '荒原露天';
    els.lifeShelter.classList.toggle('in-cave', !!l.inShelter);
  }
  // 整体状态不佳时高亮提示
  els.lifeOverall.classList.toggle('life-warn',
    (l.overall || '').indexOf('咕咕') >= 0 ||
    (l.overall || '').indexOf('干裂') >= 0 ||
    (l.overall || '').indexOf('发软') >= 0 ||
    (l.overall || '').indexOf('打颤') >= 0);
}

// 更新顶部象群情绪指示器（情绪越高颜色越警示）
const MOOD_COLORS = { calm: '#8A9A7A', alert: '#C8B04E', resisting: '#C8763E', fleeing: '#C83E3E' };
function updateEcologyMood(moodName) {
  if (!moodName || !els.ecologyMood) return;
  els.ecologyMood.textContent = moodName;
  const moodKey = Object.keys(MOOD_COLORS).find(k => {
    const map = { calm: '平静', alert: '警觉', resisting: '反抗', fleeing: '逃逸' };
    return map[k] === moodName;
  });
  els.ecologyMood.style.color = MOOD_COLORS[moodKey] || '#8A9A7A';
}

// 启动时拉取全局生态状态
async function fetchEcology() {
  try {
    const r = await fetch('/api/ecology');
    const j = await r.json();
    if (j.ok && j.ecology) updateEcologyMood(j.ecology.moodName);
  } catch (e) { /* 忽略，room:state 会同步 */ }
}

function renderHunt() {
  // 未开始：隐藏 HUD，按钮复位
  if (!huntState) {
    els.huntHud.hidden = true;
    els.btnHuntStart.disabled = !currentRoomId;
    els.btnHuntStartle.disabled = true;
    els.btnHuntAbort.disabled = !currentRoomId;
    els.huntGuide.textContent = currentRoomId
      ? '进入房间后可开始远征：侦查足迹 → 设伏伪装 → 惊扰分割。'
      : '进入房间后可开始远征：侦查足迹 → 设伏伪装 → 惊扰分割。';
    return;
  }
  const h = huntState;
  const ended = h.phase === 'ended';
  els.huntHud.hidden = false;

  // 四阶段进度条
  const curIdx = HUNT_PHASE_INDEX[h.phase] ?? 0;
  els.huntPhases.innerHTML = HUNT_PHASES.map((p, i) => {
    const cls = ended && h.result === 'success'
      ? (i <= curIdx ? 'phase done' : 'phase')
      : (i < curIdx ? 'phase done' : (i === curIdx ? 'phase active' : 'phase'));
    return `<span class="${cls}">${i + 1}·${p.label}</span>`;
  }).join('<span class="phase-arrow">→</span>');

  // 详情行
  const herdLabel = { calm: '平静', alert: '警觉', panic: '慌乱', split: '已分割' }[h.herd.state] || h.herd.state;
  let detail = `足迹 ${h.tracksFound}/${h.tracksRequired} · 陷阱 ${h.trapsArmed}/${h.trapsRequired} · 伪装 ${h.camouflage}/${h.camouflageRequired} · 惊扰 ${h.startleCount}/${h.startleToSplit} · 兽群：${herdLabel}`;
  if (ended) {
    detail = h.result === 'success'
      ? `远征成功（荒原第 ${h.expeditionNo || '?'} 次远征）· ` + detail
      : `远征失败（${h.failReason === 'team_abort' ? '小队撤离' : (h.failReason || '未知')}）· ` + detail;
  }
  els.huntDetail.textContent = detail;

  // 按钮状态机
  els.btnHuntStart.disabled = true; // 对局开始后不可重复开始
  els.btnHuntStartle.disabled = !(h.phase === 'confronting');
  els.btnHuntAbort.disabled = ended;
  // 阶段引导
  const guideMap = {
    scouting: '追踪者：沿兽群南迁方向找到足迹（椭圆足印），靠近按 E 侦查，需辨明 2 处。',
    preparing: '工匠：靠近陷阱坑按 E 布设；靠近灌木丛按 E 伪装。各完成 1 次。',
    confronting: `全员：移动到象群附近（90 步内）按 F 或点「惊扰兽群」，共需 ${h.startleToSplit} 次（象群情绪：${h.herdMoodName || '平静'}）。`,
    finale: '收官中……'
  };
  els.huntGuide.textContent = ended
    ? (h.result === 'success' ? '围猎成功，史记与四格岩画正在生成，请留意消息或前往世界史册。' : '本次撤离仅记录于部族口述，不刻入磐石。')
    : (guideMap[h.phase] || '');
}

// ============ 事件绑定 ============
function bindRoomUI() {
  els.btnCreate.addEventListener('click', () => {
    const playerName = els.playerName.value.trim();
    if (!playerName) {
      alert('请先输入玩家名');
      els.playerName.focus();
      return;
    }
    const role = els.playerRole.value;
    socket.emit('room:create', { playerName, role }, (ack) => {
      if (!ack || !ack.ok) {
        alert('创建房间失败：' + (ack && ack.error ? ack.error : '未知错误'));
        return;
      }
      console.log('[room:create] 成功 房间号=' + ack.roomId);
    });
  });

  els.btnJoin.addEventListener('click', () => {
    const playerName = els.playerName.value.trim();
    const roomId = els.roomIdInput.value.trim().toUpperCase();
    if (!playerName) {
      alert('请先输入玩家名');
      els.playerName.focus();
      return;
    }
    if (!roomId) {
      alert('请输入房间号');
      els.roomIdInput.focus();
      return;
    }
    const role = els.playerRole.value;
    socket.emit('room:join', { roomId, playerName, role }, (ack) => {
      if (!ack || !ack.ok) {
        alert('加入房间失败：' + (ack && ack.error ? ack.error : '未知错误'));
        return;
      }
      console.log('[room:join] 成功 房间号=' + ack.roomId);
    });
  });

  els.btnLeave.addEventListener('click', () => {
    socket.emit('room:leave');
    currentRoomId = null;
    huntState = null;
    actorPositions.clear();
    elementPositions.clear();
    els.huntHud.hidden = true;
    drawBackground();  // 退房后只保留背景
    els.actors.innerHTML = '<li class="muted">尚无成员</li>';
    els.actorCount.textContent = '0';
    els.messages.innerHTML = '<li class="muted">尚无消息</li>';
    renderRoomInfo(null);
    updateRoomControls(false);
  });

  // 聊天发送
  const sendChat = () => {
    const text = els.chatText.value.trim();
    if (!text || !currentRoomId) return;
    socket.emit('chat:message', { text });
    els.chatText.value = '';
  };
  els.btnSend.addEventListener('click', sendChat);
  els.chatText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendChat();
    }
  });

  // ============ MUD 探索指令 ============
  const sendExplore = () => {
    const text = els.exploreText.value.trim();
    if (!text || !currentRoomId) return;
    socket.emit('explore:command', { text }, (res) => {
      if (!res || !res.ok) {
        appendMessage({
          id: 'evt_' + Date.now(),
          type: 'system', from: null,
          text: `探索指令无效：${res?.error || '未知错误'}`,
          ts: Date.now()
        });
      }
    });
    els.exploreText.value = '';
  };
  els.btnExplore.addEventListener('click', sendExplore);
  els.exploreText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendExplore();
    }
  });

  // 确认发现事件
  if (els.exploreConfirm) {
    els.exploreConfirm.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        const choice = btn.dataset.choice;
        socket.emit('explore:confirm', { choice }, () => {
          els.exploreConfirm.hidden = true;
        });
      });
    });
  }

  // 取消托管
  if (els.btnCancelExplore) {
    els.btnCancelExplore.addEventListener('click', () => {
      socket.emit('explore:cancel', {}, () => {
        if (els.exploreTask) els.exploreTask.hidden = true;
      });
    });
  }

  // 回车键快捷创建/加入
  els.playerName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnCreate.click();
  });
  els.roomIdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnJoin.click();
  });

  // ============ 围猎按钮 ============
  // 开始远征
  els.btnHuntStart.addEventListener('click', () => {
    socket.emit('hunt:start', {}, (ack) => {
      if (!ack || !ack.ok) {
        console.log('[hunt:start] 失败：', ack);
      }
    });
  });
  // 惊扰兽群（与 F 键等价；距离校验在服务端）
  els.btnHuntStartle.addEventListener('click', () => doStartle());
  // 撤离（失败结算）
  els.btnHuntAbort.addEventListener('click', () => {
    if (!confirm('确认撤离？本次对局将按失败结算，仅记录日志，不生成史记与漫画。')) return;
    socket.emit('hunt:abort', {}, (ack) => {
      if (!ack || !ack.ok) console.log('[hunt:abort] 失败：', ack);
    });
  });
}

// 惊扰兽群：服务端校验是否在兽群 90 步内
function doStartle() {
  if (!socket || !currentRoomId) return;
  socket.emit('hunt:startle', {}, (ack) => {
    if (!ack || !ack.ok) {
      if (ack && ack.error === 'too_far_from_herd') {
        appendMessage({
          id: 'far_' + Date.now(), type: 'system', from: null,
          text: `距离象群 ${ack.distance} 步，需靠近至 ${ack.range} 步内才能惊扰。`,
          ts: Date.now()
        });
      } else if (ack && ack.error === 'wrong_phase') {
        console.log('[hunt:startle] 阶段不对：', ack.phase);
      } else {
        console.log('[hunt:startle] 失败：', ack);
      }
    }
  });
}

// ============ 键盘控制：WASD / 方向键移动 + E 键交互 ============
function bindKeyboard() {
  const STEP = 12; // 每次移动步长（像素）
  const INTERACT_RANGE = 40; // 交互有效距离（与服务端 INTERACT_RANGE 一致）
  document.addEventListener('keydown', (e) => {
    // 在输入框/下拉中时不触发游戏操作
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    // 未在房内不响应
    if (!currentRoomId || !socket) return;

    // E 键：与最近的场景元素交互
    if (e.key === 'e' || e.key === 'E') {
      e.preventDefault();
      const me = actorPositions.get(currentActorId);
      if (!me) return;
      // 查找距离最近的元素
      let nearest = null;
      let nearestDist = Infinity;
      for (const el of elementPositions.values()) {
        const dx = (me.x || 0) - el.x;
        const dy = (me.y || 0) - el.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = el;
        }
      }
      if (!nearest) {
        console.log('[interact] 房间内没有可交互的场景元素');
        return;
      }
      if (nearestDist > INTERACT_RANGE) {
        console.log(`[interact] 最近元素 ${nearest.name} 距离 ${Math.floor(nearestDist)}，需靠近至 ${INTERACT_RANGE} 内`);
        return;
      }
      socket.emit('player:interact', { elementId: nearest.id }, (ack) => {
        if (!ack || !ack.ok) {
          console.log('[interact] 失败：', ack);
        }
      });
      return;
    }

    // F 键：惊扰兽群（confronting 阶段，需在兽群 90 步内，服务端校验）
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      doStartle();
      return;
    }

    // WASD / 方向键：移动
    let dx = 0, dy = 0;
    switch (e.key) {
      case 'ArrowUp': case 'w': case 'W': dy = -STEP; break;
      case 'ArrowDown': case 's': case 'S': dy = STEP; break;
      case 'ArrowLeft': case 'a': case 'A': dx = -STEP; break;
      case 'ArrowRight': case 'd': case 'D': dx = STEP; break;
      default: return;
    }
    e.preventDefault();
    socket.emit('player:move', { dx, dy });
  });
}

// ============ 工具 ============
function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ============ 初始化 ============
function init() {
  drawCanvas();
  connectSocket();
  bindRoomUI();
  bindKeyboard();
  fetchEcology(); // 拉取全局象群情绪状态
}

document.addEventListener('DOMContentLoaded', init);
