// app.js - 石上泥痕 客户端（纯文字 MUD + 经验地图）
// 一切交互通过文字指令；Canvas 仅显示玩家自己记录过的地标，未探索皆为黑暗

let socket = null;
let playerId = localStorage.getItem('mud_player_id') || null;
let me = null;                       // 当前角色（含 marks）
let ecologyMood = null;

// ============ DOM ============
const $ = (id) => document.getElementById(id);
const els = {
  statusLed: $('status-led'),
  statusText: $('status-text'),
  ecologyMood: $('ecology-mood'),
  loginOverlay: $('login-overlay'),
  playerName: $('player-name'),
  playerRole: $('player-role'),
  btnEnter: $('btn-enter'),
  loginError: $('login-error'),
  lifeStatus: $('life-status'),
  lifeOverall: $('life-overall'),
  lifeHunger: $('life-hunger'),
  lifeThirst: $('life-thirst'),
  lifeFatigue: $('life-fatigue'),
  lifeTemperature: $('life-temperature'),
  rosterCount: $('roster-count'),
  canvas: $('canvas'),
  terminal: $('terminal'),
  miniMap: $('mini-map'),
  mapOverlay: $('map-overlay'),
  miniMapHolder: $('mini-map-holder'),
  mapCanvasHolder: $('map-canvas-holder'),
  exploreConfirm: $('explore-confirm'),
  confirmText: $('confirm-text'),
  confirmButtons: $('confirm-buttons'),
  commandText: $('command-text'),
  btnCommand: $('btn-command')
};
const ctx = els.canvas.getContext('2d');

// ============ 工具 ============
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 终端追加一条记录
function termAdd(html, cls = '') {
  const div = document.createElement('div');
  div.className = `term-line ${cls}`;
  div.innerHTML = `<span class="term-time">${nowTime()}</span> ${html}`;
  els.terminal.appendChild(div);
  els.terminal.scrollTop = els.terminal.scrollHeight;
  // 限制终端条数
  while (els.terminal.children.length > 200) els.terminal.removeChild(els.terminal.firstChild);
}

function renderReport(report) {
  if (!report) return;
  const tactical = (report.tactical || []).map(t => `<li>${esc(t)}</li>`).join('');
  const survival = (report.survival || []).map(s => `<li>${esc(s)}</li>`).join('');
  const div = document.createElement('div');
  div.className = 'term-report';
  div.innerHTML = `
    <div class="tr-title">【战术研判】</div>
    <ul class="tr-list">${tactical || '<li>无异常。</li>'}</ul>
    <div class="tr-title survival">【生存经验】</div>
    <ul class="tr-list survival">${survival || '<li>环境稳定。</li>'}</ul>`;
  const wrap = document.createElement('div');
  wrap.className = 'term-line report';
  wrap.innerHTML = `<span class="term-time">${nowTime()}</span>`;
  wrap.appendChild(div);
  els.terminal.appendChild(wrap);
  els.terminal.scrollTop = els.terminal.scrollHeight;
  while (els.terminal.children.length > 200) els.terminal.removeChild(els.terminal.firstChild);
}

function updateLife(life) {
  if (!life) return;
  els.lifeStatus.hidden = false;
  els.lifeOverall.textContent = life.overall || '状态尚可';
  els.lifeHunger.textContent = life.hunger || '';
  els.lifeThirst.textContent = life.thirst || '';
  els.lifeFatigue.textContent = life.fatigue || '';
  els.lifeTemperature.textContent = life.temperature || '';
}

// ============ 经验地图绘制 ============
// 层次：未探索全黑 → 已确认地标（半透明光晕=探索过）→ 褪色灰标 → 传说灰字（道听途说）→ 自己
const Faded_STATES = new Set(['eaten', 'rotten', 'depleted', 'scared']); // 采空/被啃/腐烂/鱼汛散去 → 记忆褪色

function drawMap() {
  if (!ctx) return;
  // 黑暗底色：未探索的世界不可见（决策 10：不暴露真实地形）
  ctx.fillStyle = '#15120e';
  ctx.fillRect(0, 0, 800, 500);
  // 岩壁纹理（暗纹）
  ctx.strokeStyle = 'rgba(120, 96, 66, 0.06)';
  for (let i = 0; i < 12; i++) {
    ctx.beginPath();
    ctx.moveTo(0, i * 45 + 10);
    ctx.bezierCurveTo(200, i * 45 - 8, 500, i * 45 + 14, 800, i * 45 + 4);
    ctx.stroke();
  }

  if (!me || !me.marks) return;
  const marks = me.marks;

  // 已探索区域：确认过的地标周围一层半透明光晕（决策 10：已探索区域半透明显示）
  for (const m of (marks.confirmed || [])) {
    const x = m.x + 8, y = m.y + 8;
    const grad = ctx.createRadialGradient(x, y, 4, x, y, 34);
    grad.addColorStop(0, 'rgba(200, 184, 158, 0.10)');
    grad.addColorStop(1, 'rgba(200, 184, 158, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, 34, 0, Math.PI * 2);
    ctx.fill();
  }

  // 走过的路径（淡线）
  if (marks.path && marks.path.length > 1) {
    ctx.strokeStyle = 'rgba(200, 184, 158, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(marks.path[0].x, marks.path[0].y);
    for (const p of marks.path) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 岩洞壁画（纯视觉装饰：手印、奔鹿、河流符号；不承担知识同步）
  const caveMark = (marks.confirmed || []).find(m => m.type === 'cave');
  if (caveMark) {
    const cx = caveMark.x + 65, cy = caveMark.y + 70;
    ctx.strokeStyle = 'rgba(232, 184, 96, 0.22)';
    ctx.fillStyle = 'rgba(232, 184, 96, 0.22)';
    ctx.font = '14px serif';
    ctx.textAlign = 'center';
    ctx.fillText('🖐 🦌 ≈', cx, cy);
    ctx.font = '8px serif';
    ctx.fillText('历代族人的记号', cx, cy + 14);
  }

  // 传说层（道听途说）：灰色残片名 + 虚线圈，上限 50 条，亲到才点亮
  for (const m of (marks.suspected || [])) {
    const x = m.x + 8, y = m.y + 8;
    ctx.strokeStyle = 'rgba(139, 129, 112, 0.55)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(139, 129, 112, 0.9)';
    ctx.font = 'bold 13px serif';
    ctx.textAlign = 'center';
    ctx.fillText('?', x, y + 5);
    ctx.font = '9px serif';
    ctx.fillStyle = 'rgba(139, 129, 112, 0.75)';
    ctx.fillText(m.fragment || '听说的地方', x, y - 18);
    ctx.font = '8px serif';
    ctx.fillStyle = 'rgba(139, 129, 112, 0.5)';
    ctx.fillText('道听途说', x, y + 28);
  }

  // 已确认地标（亲历：全名点亮；采空的资源记忆褪色为灰标）
  for (const m of (marks.confirmed || [])) {
    const x = m.x + 8, y = m.y + 8;
    const faded = m.type !== 'landmark' && m.type !== 'cave' && Faded_STATES.has(m.foodState);
    if (m.type === 'landmark') {
      // 命名地标：三角山形
      ctx.fillStyle = '#B89770';
      ctx.beginPath();
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x + 7, y + 6);
      ctx.lineTo(x - 7, y + 6);
      ctx.closePath();
      ctx.fill();
    } else if (faded) {
      // 记忆褪色：灰标 + "此处已空"
      ctx.fillStyle = '#5C5448';
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#E8B860';
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = faded ? '#5C5448' : '#15120e';
    ctx.font = '9px serif';
    ctx.textAlign = 'center';
    const label = faded ? '空'
      : m.type === 'spring' ? '水'
      : m.type === 'berry' ? '果'
      : m.type === 'flint' ? '燧'
      : m.type === 'wood' ? '柴'
      : m.type === 'cave' ? '洞'
      : m.type === 'fish' ? '鱼'
      : m.type === 'landmark' ? '▲'
      : '●';
    ctx.fillText(label, x, y + 3);
    // 名字（亲历才显示全名）
    ctx.fillStyle = faded ? 'rgba(92, 84, 72, 0.8)' : (m.type === 'landmark' ? 'rgba(184, 151, 112, 0.9)' : 'rgba(232, 184, 96, 0.75)');
    ctx.font = '10px serif';
    ctx.fillText(m.name || '', x, y - 12);
    if (faded) {
      ctx.fillStyle = 'rgba(92, 84, 72, 0.7)';
      ctx.font = '8px serif';
      ctx.fillText('此处已空', x, y + 18);
    }
  }

  // 自己的位置
  ctx.fillStyle = '#C8763E';
  ctx.beginPath();
  ctx.arc(me.x, me.y, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(200, 118, 62, 0.4)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(me.x, me.y, 11, 0, Math.PI * 2);
  ctx.stroke();
}

// ============ 小地图 / 大地图切换 ============
// 地图不是主界面：平时右下角小窗，点击或按 M 展开，Esc / 点击空白关闭
function openMap() {
  if (els.mapOverlay.hidden === false) return;
  els.mapOverlay.hidden = false;
  els.mapCanvasHolder.appendChild(els.canvas);   // 移动同一个 canvas 到大图容器
  drawMap();
}
function closeMap() {
  if (els.mapOverlay.hidden) return;
  els.mapOverlay.hidden = true;
  els.miniMapHolder.appendChild(els.canvas);     // 移回小窗
  drawMap();
}
function toggleMap() {
  if (els.mapOverlay.hidden) openMap(); else closeMap();
}
els.miniMap.addEventListener('click', openMap);
els.mapOverlay.addEventListener('click', (e) => {
  if (e.target === els.mapOverlay) closeMap();
});
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if ((e.key === 'm' || e.key === 'M') && !typing) {
    e.preventDefault();
    toggleMap();
  } else if (e.key === 'Escape' && !els.mapOverlay.hidden) {
    closeMap();
  }
});

// ============ Socket ============
function connect() {
  socket = io({ reconnection: true, reconnectionAttempts: 10, reconnectionDelay: 1500 });

  socket.on('connect', () => {
    els.statusLed.className = 'status-led online';
    els.statusText.textContent = '已连接';
    // 自动回归已有角色
    if (playerId) {
      socket.emit('player:enter', { playerId }, (res) => {
        if (res && !res.ok && res.error !== '请先建立角色') {
          playerId = null;
          localStorage.removeItem('mud_player_id');
        }
      });
    }
  });

  socket.on('disconnect', () => {
    els.statusLed.className = 'status-led';
    els.statusText.textContent = '连接中断';
  });

  // 角色信息
  socket.on('player:you', (player) => {
    me = player;
    if (player.id) {
      playerId = player.id;
      localStorage.setItem('mud_player_id', player.id);
    }
    els.loginOverlay.classList.add('hidden');
    updateLife(player.life);
    drawMap();
    termAdd(`<b>${esc(player.name)}</b> 睁开了双眼。（分工：${esc(roleName(player.role))}）`, 'enter');
  });

  // 可视范围报告
  socket.on('world:report', (data) => {
    renderReport(data);
    if (data.life) updateLife(data.life);
    if (me && data.marks) { me.marks = data.marks; drawMap(); }
  });

  // 行动结果
  socket.on('world:message', ({ text }) => termAdd(esc(text), 'action'));

  // 帮助
  socket.on('world:help', (text) => {
    termAdd(`<pre class="help-text">${esc(text)}</pre>`, 'help');
  });

  // 赶路日志
  socket.on('world:log', ({ logs }) => {
    for (const l of logs) termAdd(esc(l), 'travel');
  });

  // 托管开始
  socket.on('world:task_started', ({ task }) => {
    termAdd(`你向${esc(task.direction)}动身，意在「${esc(task.purpose)}」。此行约 ${Math.round(task.durationMs / 60000)} 分钟、${task.distanceMeters}m。托管中，沿途有所发现会停下问你。`, 'travel');
  });

  // 途中发现 → 暂停请示
  socket.on('world:event', ({ discovery }) => {
    termAdd(`<b>【发现】</b>${esc(discovery.name)}——${esc(discovery.hint)}`, 'discovery');
    els.exploreConfirm.hidden = false;
    els.confirmText.textContent = `${discovery.name}：${discovery.hint}`;
    els.confirmButtons.innerHTML = '';
    for (const choice of discovery.choices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = choice;
      btn.addEventListener('click', () => {
        socket.emit('player:confirm', { choice });
        els.exploreConfirm.hidden = true;
      });
      els.confirmButtons.appendChild(btn);
    }
  });

  // 到达
  socket.on('world:arrived', ({ distanceMeters }) => {
    termAdd(`你停下脚步。此行共约 ${distanceMeters}m。`, 'arrived');
    drawMap();
  });

  // 荒原变迁（食物周期等）
  socket.on('world:notice', (notice) => {
    termAdd(esc(notice.text), 'notice');
  });

  // 族人聊天（说 xxx）——口耳相传的唯一渠道
  socket.on('world:chat', ({ from, text }) => {
    termAdd(`<b class="chat-from">${esc(from)}</b>：${esc(text)}`, 'chat');
  });

  // 全员名册（在线 + 离线托管角色）
  socket.on('world:roster', (list) => {
    const online = list.filter(p => p.online);
    const offline = list.length - online.length;
    const others = online.filter(p => p.id !== me?.id).length;
    els.rosterCount.textContent = offline > 0
      ? `同行 ${others}人 · 洞中休憩 ${offline}人`
      : `同行族人 ${others}人`;
    if (me) {
      const self = list.find(p => p.id === me.id);
      if (self) { me.x = self.x; me.y = self.y; drawMap(); }
    }
  });

  // 育婴简报
  socket.on('life:briefing', (briefing) => {
    if (!briefing) return;
    const timeline = (briefing.timeline || []).map(t =>
      `<div class="life-log-item"><span class="life-log-time">${esc(t.time || '')}</span> ${esc(t.text || '')}</div>`).join('');
    termAdd(`
      <div class="briefing-card">
        <div class="briefing-title">${esc(briefing.title || '生存日志')}</div>
        <div class="briefing-duration">离线时长：${esc(briefing.offlineDuration || '—')}</div>
        <div>${esc(briefing.summary || '')}</div>
        <div class="briefing-timeline">${timeline}</div>
        <div class="briefing-tip">${esc(briefing.suggestion || '')}</div>
      </div>`, 'briefing');
    if (briefing.life) updateLife(briefing.life);
  });

  // 编年史进度
  socket.on('chronicle:update', (c) => {
    const panelsDone = c.comic ? c.comic.panels.filter(p => p.status === 'ready' || p.status === 'placeholder').length : 0;
    if (c.comic && c.comic.status === 'generating') {
      termAdd(`荒原刻痕生成中……第 ${panelsDone}/4 格岩画已落壁。`, 'notice');
    } else {
      termAdd(`新的编年史记已刻入世界史册（第 ${c.expeditionNo} 次远征）。`, 'notice');
    }
  });
}

function roleName(r) {
  return { scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' }[r] || '族人';
}

// ============ 进入世界 ============
els.btnEnter.addEventListener('click', enterWorld);
els.playerName.addEventListener('keydown', (e) => { if (e.key === 'Enter') enterWorld(); });

function enterWorld() {
  const name = els.playerName.value.trim();
  if (!name) {
    els.loginError.textContent = '先给自己起个名字。';
    els.loginError.hidden = false;
    return;
  }
  els.loginError.hidden = true;
  socket.emit('player:enter', {
    playerId,
    name,
    role: els.playerRole.value
  }, (res) => {
    if (res && !res.ok) {
      els.loginError.textContent = res.error || '进入失败';
      els.loginError.hidden = false;
    }
  });
}

// ============ 指令 ============
function sendCommand(text) {
  const t = (text ?? els.commandText.value).trim();
  if (!t || !socket) return;
  termAdd(`<span class="cmd-echo">${esc(t)}</span>`, 'echo');
  socket.emit('player:command', { text: t }, (res) => {
    if (res && !res.ok) termAdd(`<span class="cmd-error">${esc(res.error || '指令无效')}</span>`, 'error');
  });
  els.commandText.value = '';
}
els.btnCommand.addEventListener('click', () => sendCommand());
els.commandText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); sendCommand(); }
});

// 快捷指令（"说…"只填入输入框，等玩家补充内容）
document.querySelectorAll('.quick-commands button[data-cmd]').forEach(btn => {
  btn.addEventListener('click', () => {
    const cmd = btn.dataset.cmd;
    if (cmd === '说 ') {
      els.commandText.value = '说 ';
      els.commandText.focus();
      return;
    }
    sendCommand(cmd);
  });
});

// ============ 象群情绪 ============
fetch('/api/ecology').then(r => r.json()).then(d => {
  if (d.ok && d.ecology) {
    ecologyMood = d.ecology.moodName || '平静';
    els.ecologyMood.textContent = ecologyMood;
  }
}).catch(() => {});

// 启动
connect();
