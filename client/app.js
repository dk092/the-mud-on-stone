// app.js - 石上泥痕 客户端（纯文字 MUD + 经验地图）
// 一切交互通过文字指令；Canvas 仅显示玩家自己记录过的地标，未探索皆为黑暗

let socket = null;
let playerId = localStorage.getItem('mud_player_id') || null;   // 兼容老玩家（旧键）
let identityToken = localStorage.getItem('mud_identity_token') || null; // 新身份令牌（新流程以此为准）
let currentLiving = null;   // identity:claim 返回的活角色（用于"回到荒原"）
let me = null;                       // 当前角色（含 marks）
let ecologyMood = null;

// ============ DOM ============
const $ = (id) => document.getElementById(id);
const els = {
  statusLed: $('status-led'),
  statusText: $('status-text'),
  ecologyMood: $('ecology-mood'),
  loginOverlay: $('login-overlay'),
  createOverlay: $('create-overlay'),
  playerName: $('player-name'),
  btnEnter: $('btn-enter'),
  btnResume: $('btn-resume'),
  loginError: $('login-error'),
  createError: $('create-error'),
  loginName: $('login-name'),
  loginRole: $('login-role'),
  loginNote: $('login-note'),
  loginAge: $('login-age'),
  deceasedList: $('deceased-list'),
  lifeStatus: $('life-status'),
  lifeOverall: $('life-overall'),
  lifeHunger: $('life-hunger'),
  lifeThirst: $('life-thirst'),
  lifeFatigue: $('life-fatigue'),
  lifeTemperature: $('life-temperature'),
  rosterCount: $('roster-count'),
  canvas: $('canvas'),
  terminal: $('terminal'),
  playerBar: $('player-bar'),
  pbDay: $('pb-day'),
  pbLoc: $('pb-loc'),
  pbHunger: $('pb-hunger'),
  pbThirst: $('pb-thirst'),
  pbFatigue: $('pb-fatigue'),
  pbTemp: $('pb-temp'),
  mapBtn: $('map-btn'),
  mapOverlay: $('map-overlay'),
  canvasHidden: $('canvas-hidden'),
  mapCanvasHolder: $('map-canvas-holder'),
  exploreConfirm: $('explore-confirm'),
  confirmText: $('confirm-text'),
  confirmButtons: $('confirm-buttons'),
  commandText: $('command-text'),
  btnCommand: $('btn-command'),
  logBtn: $('log-btn'),
  logOverlay: $('log-overlay'),
  logClose: $('log-close'),
  logOnline: $('log-online'),
  logOffline: $('log-offline')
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
  // 顶部状态栏同步
  els.playerBar.hidden = false;
  els.pbHunger.textContent = life.hunger || '—';
  els.pbThirst.textContent = life.thirst || '—';
  els.pbFatigue.textContent = life.fatigue || '—';
  els.pbTemp.textContent = life.temperature || '—';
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

  // 洞穴庇护区（家族之家）：默认可见锚点，不依赖探索
  if (me && me.shelter) {
    const sh = me.shelter;
    ctx.fillStyle = 'rgba(200, 118, 62, 0.16)';
    ctx.fillRect(sh.x, sh.y, sh.width, sh.height);
    ctx.strokeStyle = 'rgba(200, 118, 62, 0.55)';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sh.x, sh.y, sh.width, sh.height);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(232, 184, 96, 0.95)';
    ctx.font = 'bold 11px serif';
    ctx.textAlign = 'center';
    ctx.fillText(sh.name + '·族群之家', sh.x + sh.width / 2, sh.y + sh.height / 2);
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

// ============ 大地图展开 / 关闭 ============
// 地图不是主界面：平时只有底部按钮，点击或按 M 展开，Esc / 点击空白关闭
function openMap() {
  if (els.mapOverlay.hidden === false) return;
  els.mapOverlay.hidden = false;
  els.mapCanvasHolder.appendChild(els.canvas);   // 从隐藏容器移到大图
  drawMap();
}
function closeMap() {
  if (els.mapOverlay.hidden) return;
  els.mapOverlay.hidden = true;
  els.canvasHidden.appendChild(els.canvas);     // 移回隐藏容器
}
function toggleMap() {
  if (els.mapOverlay.hidden) openMap(); else closeMap();
}
els.mapBtn.addEventListener('click', openMap);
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
  } else if (e.key === 'Escape' && !els.logOverlay.classList.contains('hidden')) {
    closeLogModal();
  }
});

// ============ 日志下载弹窗（纯 .txt，不打包 zip） ============
function openLogModal() {
  if (!els.logOverlay.classList.contains('hidden')) return;
  els.logOverlay.classList.remove('hidden');
}
function closeLogModal() {
  if (els.logOverlay.classList.contains('hidden')) return;
  els.logOverlay.classList.add('hidden');
}
els.logBtn.addEventListener('click', openLogModal);
els.logClose.addEventListener('click', closeLogModal);
els.logOverlay.addEventListener('click', (e) => { if (e.target === els.logOverlay) closeLogModal(); });
// 点击下载后顺手收起弹窗（下载仍由 <a download> 默认行为触发）
els.logOnline.addEventListener('click', () => setTimeout(closeLogModal, 300));
els.logOffline.addEventListener('click', () => setTimeout(closeLogModal, 300));

// ============ Socket ============
function connect() {
  socket = io({ reconnection: true, reconnectionAttempts: 10, reconnectionDelay: 1500 });

  socket.on('connect', () => {
    els.statusLed.className = 'status-led online';
    els.statusText.textContent = '已连接';
    // 断线重连且已在世：静默续接，不重新弹遮罩
    if (me) {
      if (playerId) socket.emit('player:enter', { playerId });
      return;
    }
    // 新流程：连上即读身份令牌，claim 后由 ack 决定走登录或创建
    if (identityToken) {
      claimIdentity(identityToken);
    } else if (playerId) {
      // 兼容老玩家：旧 localStorage.mud_player_id 直接走服务端 player:enter {playerId} 续用
      socket.emit('player:enter', { playerId }, (res) => {
        if (res && !res.ok && res.error !== '请先建立角色') {
          playerId = null;
          localStorage.removeItem('mud_player_id');
          claimIdentity(null); // 旧角色已失效，转入新身份流程
        }
      });
    } else {
      claimIdentity(null);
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
    els.createOverlay.classList.add('hidden');
    els.commandText.disabled = false;
    els.btnCommand.disabled = false;
    els.playerBar.hidden = false;
    updateLife(player.life);
    if (!els.mapOverlay.hidden) drawMap();
    termAdd(`<b>${esc(player.name)}</b> 睁开了双眼。（分工：${esc(roleName(player.role))}）`, 'enter');
  });

  // 可视范围报告
  socket.on('world:report', (data) => {
    renderReport(data);
    if (data.life) updateLife(data.life);
    // 顶部栏：天色 + 位置（从 tactical 文本提取）
    const tac = (data.report?.tactical || []).join('|');
    const dayMatch = tac.match(/天色：(.+?)(?:[|。]|$)/);
    if (dayMatch) els.pbDay.textContent = '天色：' + dayMatch[1];
    const locMatch = tac.match(/所在区域：(.+?)(?:[|。]|$)/);
    if (locMatch) els.pbLoc.textContent = '位置：' + locMatch[1];
    if (data.shelter) me.shelter = data.shelter;
    els.logOnline.href = `/api/logs/${me.id}/online.txt`;
    els.logOffline.href = `/api/logs/${me.id}/offline.txt`;
    if (me && data.marks) { me.marks = data.marks; if (!els.mapOverlay.hidden) drawMap(); }
  });

  // 行动结果
  socket.on('world:message', ({ text }) => termAdd(esc(text), 'action'));

  // 帮助
  socket.on('world:help', (text) => {
    termAdd(`<pre class="help-text">${esc(text)}</pre>`, 'help');
  });

  // 侦查面板（踏勘/兽迹/风向/潜行/瞭望/水源）：追踪者为多行详细面板，普通角色精简
  socket.on('world:scout', ({ title, lines }) => {
    const body = (lines || []).map(l => esc(l)).join('\n');
    termAdd(`<pre class="scout-panel"><span class="scout-title">${esc(title || '')}</span>\n${body}</pre>`, 'scout');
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

  // 新手引导更新
  socket.on('tutorial:update', (tut) => {
    if (!tut) return;
    if (tut.finished) {
      // 全部完成：显示完成卡片，3 秒后自动淡出
      termAdd(`
        <div class="tutorial-card" id="tutorial-card">
          <div class="tutorial-header">
            <span class="tutorial-title">引导完成</span>
            <span class="tutorial-step-indicator">3 / 3</span>
          </div>
          <div class="tutorial-finish">${esc(tut.rewardText || '你已经掌握了在荒原上生存的入门之法。')}</div>
          <div class="tutorial-progress">
            <span class="tutorial-dot done"></span>
            <span class="tutorial-dot done"></span>
            <span class="tutorial-dot done"></span>
          </div>
        </div>`, 'tutorial');
      // 3 秒后淡出
      setTimeout(() => {
        const card = document.getElementById('tutorial-card');
        if (card) {
          card.style.transition = 'opacity 0.8s';
          card.style.opacity = '0';
          setTimeout(() => { if (card.parentNode) card.parentNode.removeChild(card); }, 800);
        }
      }, 5000);
      return;
    }
    // 当前步骤
    const step = tut.currentStep;
    if (!step) return;
    const totalSteps = 3;
    const dots = [];
    for (let i = 1; i <= totalSteps; i++) {
      const isDone = (tut.completedSteps || []).length >= i;
      const isCurrent = step.step === i;
      dots.push(`<span class="tutorial-dot ${isDone ? 'done' : ''} ${isCurrent ? 'current' : ''}"></span>`);
    }
    const rewardHtml = tut.rewardText
      ? `<div class="tutorial-reward">✓ ${esc(tut.rewardText)}</div>` : '';
    termAdd(`
      <div class="tutorial-card" id="tutorial-card">
        <div class="tutorial-header">
          <span class="tutorial-title">${esc(step.title)}</span>
          <span class="tutorial-step-indicator">${step.step} / ${totalSteps}</span>
        </div>
        <div class="tutorial-hint">${esc(step.hint)}</div>
        ${rewardHtml}
        <div class="tutorial-progress">${dots.join('')}</div>
      </div>`, 'tutorial');
  });

  // 长眠（在线角色死亡广播）
  socket.on('life:death', ({ name, cause, text }) => {
    termAdd(`<b class="death">【长眠】</b>${esc(text || (name + ' 已长眠于荒原。'))}`, 'death');
    els.commandText.disabled = true;
    els.btnCommand.disabled = true;
  });

  // 身份被清算（自己的活角色死亡）：终端打出碑文，回到创建遮罩
  socket.on('identity:cleared', ({ epitaph, deceased }) => {
    termAdd(`<b class="death">【长眠】</b>${esc(epitaph || '你的角色已长眠于荒原。')}`, 'death');
    me = null;
    playerId = null;
    els.playerBar.hidden = true;
    els.commandText.disabled = true;
    els.btnCommand.disabled = true;
    showCreate(deceased);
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

// ============ 身份引导：claim / 登录 / 创建 ============
// 角色气质说明（纯文字，无数值）
function roleNote(r) {
  return ({
    scout: '辨兽迹、识风向，独行于荒原边缘',
    crafter: '打制石器、布设陷阱，以双手养族',
    spearer: '持矛临阵，护族人于猛兽之前',
    leader: '凭经验断方向，领族人渡难关',
    member: '守本分、协同劳作，与众共生死'
  })[r] || '荒原上的一个族人';
}

function claimIdentity(token) {
  socket.emit('identity:claim', { token }, (ack) => {
    if (!ack) { showCreate(); return; }
    if (ack.token) {
      identityToken = ack.token;
      localStorage.setItem('mud_identity_token', ack.token);
    }
    if (ack.living) showLogin(ack.living, ack.deceased || []);
    else showCreate(ack.deceased || []);
  });
}

// 活角色存在 → 显示"归来"登录遮罩
function showLogin(living, deceased) {
  currentLiving = living;
  els.loginName.textContent = living.name || '无名者';
  els.loginRole.textContent = roleName(living.role);
  els.loginNote.textContent = living.note || roleNote(living.role);
  els.loginAge.textContent = (living.age != null ? living.age : '数');
  renderDeceased(deceased);
  els.loginError.hidden = true;
  els.createOverlay.classList.add('hidden');
  els.loginOverlay.classList.remove('hidden');
}

// 无活角色 → 显示"睁眼"创建遮罩
function showCreate(/* deceased */) {
  // TODO 后续接入场 CG 背景与图标动画
  els.loginOverlay.classList.add('hidden');
  els.createOverlay.classList.remove('hidden');
  els.createError.hidden = true;
}

// 折叠区：列出逝者碑文
function renderDeceased(list) {
  const box = els.deceasedList;
  box.innerHTML = '';
  if (!list || !list.length) {
    box.innerHTML = '<p class="muted">荒原上暂无碑文。</p>';
    return;
  }
  for (const d of list) {
    const div = document.createElement('div');
    div.className = 'deceased-item';
    const died = d.diedAt ? `<div class="muted">卒于 ${esc(d.diedAt)}</div>` : '';
    div.innerHTML = `<span class="d-name">${esc(d.name)}</span>（${esc(roleName(d.role))}）<br/>${esc(d.epitaph || '长眠于荒原。')}${died}`;
    box.appendChild(div);
  }
}

// "回到荒原"：续用活角色进世界
els.btnResume.addEventListener('click', () => {
  if (!currentLiving) return;
  els.loginError.hidden = true;
  socket.emit('player:enter', { playerId: currentLiving.id }, (res) => {
    if (res && !res.ok) {
      els.loginError.textContent = res.error || '回到荒原失败';
      els.loginError.hidden = false;
    }
  });
});

// "睁眼入世"：创建新角色进世界
els.btnEnter.addEventListener('click', enterWorld);
els.playerName.addEventListener('keydown', (e) => { if (e.key === 'Enter') enterWorld(); });

function enterWorld() {
  const name = els.playerName.value.trim();
  if (!name) {
    els.createError.textContent = '先给自己起个名字。';
    els.createError.hidden = false;
    return;
  }
  const roleEl = document.querySelector('input[name="player-role"]:checked');
  const role = roleEl ? roleEl.value : 'member';
  els.createError.hidden = true;
  socket.emit('player:enter', {
    token: identityToken,
    name,
    role
  }, (res) => {
    if (res && !res.ok) {
      els.createError.textContent = res.error || '进入失败';
      els.createError.hidden = false;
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
