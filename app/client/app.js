// app.js - 石上泥痕 客户端（纯文字 MUD + 经验地图）
// 一切交互通过文字指令；Canvas 仅显示玩家自己记录过的地标，未探索皆为黑暗

let socket = null;
let playerId = localStorage.getItem('mud_player_id') || null;   // 兼容老玩家（旧键）
let identityToken = localStorage.getItem('mud_identity_token') || null; // 新身份令牌（新流程以此为准）
let currentLiving = null;   // identity:claim 返回的活角色（用于"回到荒原"）
let me = null;                       // 当前角色（含 marks）
let ecologyMood = null;

// ============ 称呼系统：观察 → 提议 → 认领 ============
// 头像 emoji 临时方案（后续可能换 SVG/文字符号）；key 与服务端 player.avatar 对齐
const AVATAR_MAP = { spear: '🗡️', gather: '🍇', grind: '⚒️', fire: '🔥', scout: '👁️', walker: '🚶' };
const AVATAR_LABEL = { spear: '持矛者', gather: '采果者', grind: '磨石者', fire: '守火者', scout: '望风者', walker: '负重者' };
function avatarEmoji(a) { return AVATAR_MAP[a] || '🚶'; }
function avatarLabel(a) { return AVATAR_LABEL[a] || '族人'; }
let namingTarget = null;     // 正在给其起称呼的目标 { playerId, avatar, gender, description }
let pendingProposal = null;  // 正等我认领的提议 { fromId, name }
// 登录门禁 · 当前读到第几份报告。⚠️ 必须是模块级：#gate-next 的点击处理器在模块作用域
//   （socket 处理大函数之外），声明在函数内会抛 "gateWhich is not defined"，门禁永远关不掉。
let gateWhich = null;

// ============ DOM ============
const $ = (id) => document.getElementById(id);
const els = {
  statusLed: $('status-led'),
  statusText: $('status-text'),
  tutorialIndicator: $('tutorial-indicator'),
  reconnectBtn: $('reconnect-btn'),
  connectingOverlay: $('connecting-overlay'),
  connectingText: $('connecting-text'),
  connectingError: $('connecting-error'),
  btnReconnect: $('btn-reconnect'),
  connDiagLog: $('conn-diag-log'),
  ecologyMood: $('ecology-mood'),
  loginOverlay: $('login-overlay'),
  createOverlay: $('create-overlay'),
  // 称呼系统：提议遮罩 + 认领/否认通知条
  namingOverlay: $('naming-overlay'),
  namingTargetDesc: $('naming-target-desc'),
  recommendList: $('recommend-list'),
  namingInput: $('naming-input'),
  namingError: $('naming-error'),
  btnNamingPropose: $('btn-naming-propose'),
  btnNamingCancel: $('btn-naming-cancel'),
  nameNotify: $('name-notify'),
  nameNotifyText: $('name-notify-text'),
  btnNameClaim: $('btn-name-claim'),
  btnNameDeny: $('btn-name-deny'),
  btnEnter: $('btn-enter'),
  roleOverlay: $('role-overlay'),
  btnChooseRole: $('btn-choose-role'),
  roleError: $('role-error'),
  btnResume: $('btn-resume'),
  loginError: $('login-error'),
  createError: $('create-error'),
  createStatus: $('create-status'),
  loginName: $('login-name'),
  loginRole: $('login-role'),
  loginNote: $('login-note'),
  loginAge: $('login-age'),
  deceasedList: $('deceased-list'),
  // 玩家层 · 记事簿（报告 §四）：入口页与抽屉各一个入口，共用同一块遮罩
  btnNotebook: $('btn-notebook'),
  drawerNotebookBtn: $('drawer-notebook-btn'),
  notebookOverlay: $('notebook-overlay'),
  notebookList: $('notebook-list'),
  notebookInput: $('notebook-input'),
  notebookAdd: $('notebook-add'),
  notebookClear: $('notebook-clear'),
  notebookClose: $('notebook-close'),
  notebookLegend: $('notebook-legend'),
  notebookError: $('notebook-error'),
  notebookSub: $('notebook-sub'),
  // 工作室 · 只读知识橱窗（知识百科 / 记录报告 / 研究手札）
  btnStudio: $('btn-studio'),
  studioOverlay: $('studio-overlay'),
  studioBody: $('studio-body'),
  studioTabs: $('studio-tabs'),
  studioError: $('studio-error'),
  studioClose: $('studio-close'),
  // 知识中心独立页：新标签打开 workshop.html（只读 REST，与游戏页双开互不顶替）
  btnWorkshop: $('btn-workshop'),
  // 【这一趟 · 交代】主动歇下后的「歇下」卡片（内容全由服务端给）
  restOverlay: $('rest-overlay'),
  gateOverlay: $('gate-overlay'),
  gateProgress: $('gate-progress'),
  gateBody: $('gate-body'),
  gateNext: $('gate-next'),
  restTitle: $('rest-title'),
  restLines: $('rest-lines'),
  restResume: $('rest-resume'),
  restNotebook: $('rest-notebook'),
  restStay: $('rest-stay'),
  lifeStatus: $('life-status'),
  lifeOverall: $('life-overall'),
  lifeStage: $('life-stage'),
  lifeHunger: $('life-hunger'),
  lifeThirst: $('life-thirst'),
  lifeSleep: $('life-sleep'),
  lifeHealth: $('life-health'),
  lifeFatigue: $('life-fatigue'),
  lifeTemperature: $('life-temperature'),
  rosterCount: $('roster-count'),
  canvas: $('canvas'),
  terminal: $('terminal'),
  playerBar: $('player-bar'),
  pbDay: $('pb-day'),
  pbLoc: $('pb-loc'),
  pbHome: $('pb-home'),
  pbSpeed: $('pb-speed'),
  pbStage: $('pb-stage'),
  pbHunger: $('pb-hunger'),
  pbThirst: $('pb-thirst'),
  pbSleep: $('pb-sleep'),
  pbHealth: $('pb-health'),
  pbFatigue: $('pb-fatigue'),
  pbTemp: $('pb-temp'),
  mapBtn: $('map-btn'),
  mapOverlay: $('map-overlay'),
  mapCloseBtn: $('map-close-btn'),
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
  logOffline: $('log-offline'),
  // 桌面端侧栏（手机 / 平板由底部 tab + 抽屉承担）
  sidePanel: $('side-panel'),
  sideRoster: $('side-roster'),
  sideCmds: $('side-cmds'),
  // 快捷键
  sideKeysBtn: $('side-keys-btn'),
  drawerKeysBtn: $('drawer-keys-btn')
};
const ctx = els.canvas.getContext('2d');

// ============ 世界元数据（启动时从 /api/map-meta 拉取） ============
const worldMeta = { width: 800, height: 496, regions: [], shelters: [], landmarks: [] };

// ============ 子路径部署基址（与 connect() 同口径）============
// CloudStudio / 容器预览常把应用挂在子路径反向代理后（如 /pre/）。
// 静态脚本与 /api REST 不能写死根路径，否则子路径下会 404（同 connect() 已修的连接基址问题）。
// 这里取"页面所在目录"作为基址，根部署下等价于同源根。
const API_BASE = (() => {
  const dir = window.location.pathname.replace(/\/[^\/]*$/, ''); // 当前页面所在目录，无尾斜杠
  return (window.location.origin + dir).replace(/\/$/, '');
})();

// ============ 相机系统：大地图可平移/缩放/定位到我 ============
const camera = {
  x: 0, y: 0,       // 世界坐标的左上角
  scale: 1,          // 缩放倍率（0.3x ~ 2x）
  minScale: 0.3,
  maxScale: 2.0,
  dragging: false,
  dragStartX: 0,
  dragStartY: 0,
  dragStartCamX: 0,
  dragStartCamY: 0,
  // 以 (sx, sy) 屏幕点为中心，放大/缩小到 newScale
  zoomAt(sx, sy, newScale) {
    newScale = Math.max(this.minScale, Math.min(this.maxScale, newScale));
    const wx = this.x + sx / this.scale; // 旧中心对应的世界 x
    const wy = this.y + sy / this.scale;
    this.scale = newScale;
    this.x = wx - sx / newScale;
    this.y = wy - sy / newScale;
    this.clamp();
  },
  // 确保相机不超出地图边界（缩得够小时才能看到全图，缩得大时边界对齐）
  clamp() {
    const holder = els.mapCanvasHolder;
    if (!holder) return;
    const vw = holder.clientWidth, vh = holder.clientHeight;
    const worldW = worldMeta.width, worldH = worldMeta.height;
    // 缩得够小：全图都能装下时，居中
    const shownW = vw / this.scale, shownH = vh / this.scale;
    if (shownW >= worldW) {
      this.x = (worldW - shownW) / 2;
    } else {
      this.x = Math.max(0, Math.min(worldW - shownW, this.x));
    }
    if (shownH >= worldH) {
      this.y = (worldH - shownH) / 2;
    } else {
      this.y = Math.max(0, Math.min(worldH - shownH, this.y));
    }
  },
  // 定位到 me（居中且缩放到合适倍率）
  focusOnMe() {
    const holder = els.mapCanvasHolder;
    if (!holder || !me) return;
    const vw = holder.clientWidth, vh = holder.clientHeight;
    // 自适应目标视野：视口短边的 70%（下限 400px），小屏大屏都合理
    const targetWorldPx = Math.max(400, Math.min(vw, vh) * 0.7);
    const scaleW = vw / targetWorldPx;
    const scaleH = vh / targetWorldPx;
    this.scale = Math.max(this.minScale, Math.min(this.maxScale, Math.min(scaleW, scaleH)));
    const shownW = vw / this.scale, shownH = vh / this.scale;
    this.x = me.x - shownW / 2;
    this.y = me.y - shownH / 2;
    this.clamp();
  },
  // 全图视图
  focusAll() {
    const holder = els.mapCanvasHolder;
    if (!holder) return;
    const vw = holder.clientWidth, vh = holder.clientHeight;
    this.scale = Math.max(this.minScale, Math.min(this.maxScale, Math.min(vw / worldMeta.width, vh / worldMeta.height) * 0.9));
    const shownW = vw / this.scale, shownH = vh / this.scale;
    this.x = (worldMeta.width - shownW) / 2;
    this.y = (worldMeta.height - shownH) / 2;
    this.clamp();
  }
};

// ============ 地图元数据加载（启动时一次拉全） ============
async function loadMapMeta() {
  try {
    const res = await fetch(API_BASE + '/api/map-meta');
    const data = await res.json();
    if (!data.ok) return;
    worldMeta.width = data.world.width;
    worldMeta.height = data.world.height;
    worldMeta.regions = data.regions;
    worldMeta.shelters = data.shelters;
    worldMeta.landmarks = data.landmarks;
    // 设置 canvas 实际像素尺寸 = 世界尺寸（这样所有坐标都是 1:1 的）
    els.canvas.width = worldMeta.width;
    els.canvas.height = worldMeta.height;
    console.log(`[map] 已加载 ${worldMeta.width}×${worldMeta.height} / 洞穴 ${worldMeta.shelters.length} / 地标 ${worldMeta.landmarks.length}`);
  } catch (e) {
    console.warn('[map] 地图元数据加载失败，使用默认尺寸', e.message);
    els.canvas.width = worldMeta.width;
    els.canvas.height = worldMeta.height;
  }
}
loadMapMeta();

// ============ 工具 ============
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function nowTime(precision = 'sec') {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (precision === 'min') return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}
// 昼夜兜底：世界是 1:1 真实时间，本地钟点即世界钟点（18:00 入夜 / 06:00 天亮）
function isNightHour() {
  const h = new Date().getHours();
  return h >= 18 || h < 6;
}

// 终端时间戳里程碑追踪（用户定案：方便玩家算工序间耗时）
// —— 两条终端行之间如果隔了 >60 秒（意味着过了一个工序周期），
//    就给新行加 `milestone` class + 时间戳后追 `(+Δ秒)`。
let _termLastTick = 0;   // 上一次 termAdd 的时间戳（毫秒）
const TERM_MILESTONE_SEC = 60;  // 超过这个秒数就算里程碑

// 终端追加一条记录
function termAdd(html, cls = '') {
  const now = Date.now();
  const elapsedMs = now - _termLastTick;
  _termLastTick = now;
  const elapsedSec = Math.round(elapsedMs / 1000);
  const isMilestone = _termLastTick > 0 && elapsedSec > TERM_MILESTONE_SEC;
  const extraClass = isMilestone ? ' milestone' : '';
  const deltaMark = isMilestone ? ` <span class="term-delta">(+${elapsedSec}秒)</span>` : '';

  const div = document.createElement('div');
  div.className = `term-line ${cls}${extraClass}`;
  div.innerHTML = `<span class="term-time">${nowTime()}${deltaMark}</span> ${html}`;
  els.terminal.appendChild(div);
  els.terminal.scrollTop = els.terminal.scrollHeight;
  // 限制终端条数
  while (els.terminal.children.length > 200) els.terminal.removeChild(els.terminal.firstChild);
}

/** 把文本里的裸阿拉伯数字包成 dim-num（视觉弱化，突出体感词）。
 *  ⚠️ 调用顺序必须是 dimNums(esc(text))：所以这里要跳过 HTML 实体（&#39; / &amp; …）里的数字，
 *     否则会把实体切成 `&#<span…>39</span>;`，终端里直接显示成乱码。 */
function dimNums(str) {
  if (!str) return str;
  return String(str).replace(
    /&(?:#\d+|#x[\da-fA-F]+|\w+);|\d+(?:\.\d+)?(?:月|日|时|刻|步|里|米|分钟|时辰|根|块|头|份)?/g,
    (m) => {
      if (m.charCodeAt(0) === 38) return m;                             // & 开头 = HTML 实体，原样放过
      if (/\d$/.test(m)) return `<span class="dim-num">${m}</span>`;    // 纯数字 → 弱化
      return m;                                                          // 带单位的（"三十分钟"）→ 不动
    });
}

function renderReport(report) {
  if (!report) return;
  const tactical = report.tactical || [];
  const survival = report.survival || [];
  const div = document.createElement('div');
  div.className = 'term-narrative';
  let html = '';
  if (tactical.length) {
    // 观察事实：合并成一段自然叙事
    html += `<div class="narr-title">你环顾四周——</div>`;
    html += `<p class="narr-observe">${tactical.map(t => dimNums(esc(t))).join('；')}。</p>`;
  }
  if (survival.length) {
    // 生存经验：单独一段，语气更像"隐约觉得"
    html += `<p class="narr-warn">${survival.map(s => dimNums(esc(s))).join(' ')}。</p>`;
  }
  // 附近的其他族人：头像 + 描述，可点击 → 打开称呼提议遮罩
  const others = report.others || [];
  if (others.length) {
    html += `<div class="others-block"><div class="narr-title">附近的族人——</div>`;
    for (const o of others) {
      const known = o.claimedName ? `（${esc(o.claimedName)}）` : '<span class="other-unknown">（还没人喊过他）</span>';
      const pending = o.pendingForMe ? '<span class="other-pending">· 你已提议，等他应</span>' : '';
      const clickable = o.pendingForMe ? '' : ' data-action="open-naming"';
      html += `<div class="other-row"${clickable} data-pid="${esc(o.playerId)}">`
        + `<span class="other-avatar">${avatarEmoji(o.avatar)}</span>`
        + `<span class="other-desc">${esc(o.description || '')}</span>`
        + `<span class="other-name">${known}${pending}</span>`
        + `</div>`;
    }
    html += `</div>`;
  }
  div.innerHTML = html || '<p class="narr-empty">周围没什么异常。</p>';
  const wrap = document.createElement('div');
  wrap.className = 'term-line narr';
  wrap.innerHTML = `<span class="term-time">${nowTime()}</span>`;
  // 可点击族人 → 打开称呼提议遮罩
  for (const row of div.querySelectorAll('.other-row[data-action="open-naming"]')) {
    row.addEventListener('click', () => {
      const pid = row.dataset.pid;
      const o = others.find(x => String(x.playerId) === String(pid));
      if (o) openNaming(o);
    });
  }
  wrap.appendChild(div);
  els.terminal.appendChild(wrap);
  els.terminal.scrollTop = els.terminal.scrollHeight;
  while (els.terminal.children.length > 200) els.terminal.removeChild(els.terminal.firstChild);
}

// ---- 称呼提议遮罩：从观察列表点开，系统先给推荐，也可自拟 ----
function openNaming(target) {
  namingTarget = target;
  els.namingTargetDesc.textContent = target.description
    ? `${avatarEmoji(target.avatar)} ${target.description}`
    : '一个族人。';
  els.recommendList.innerHTML = '<p class="muted small">族人正歪着脑袋琢磨……</p>';
  els.namingInput.value = '';
  els.namingError.hidden = true;
  els.namingOverlay.classList.remove('hidden');
  socket.emit('name:recommend', { targetId: target.playerId }, (ack) => {
    if (!ack || !ack.ok || !ack.names || !ack.names.length) {
      els.recommendList.innerHTML = '<p class="muted small">一时想不出什么妥当的称呼，自己想一个吧。</p>';
      return;
    }
    renderRecommend(ack.names);
  });
}
function renderRecommend(names) {
  els.recommendList.innerHTML = '';
  for (const n of names) {
    const div = document.createElement('div');
    div.className = 'recommend-item';
    div.innerHTML = `<span class="rec-name">${esc(n.name)}</span>`
      + `<span class="rec-reason">${esc(n.reason || '')}</span>`;
    div.addEventListener('click', () => {
      els.namingInput.value = n.name;
      els.namingInput.focus();
    });
    els.recommendList.appendChild(div);
  }
}
function closeNaming() {
  els.namingOverlay.classList.add('hidden');
  namingTarget = null;
}
// 服务端过滤失败的提示词（侮辱 / 出戏），其余原样回显
function namingErrorText(err) {
  if (!err) return '这称呼喊不出口，换一个。';
  if (/侮辱|辱骂|不妥|脏话/.test(err)) return '这称呼不妥，换一个。';
  if (/出戏|时代|现代|穿越/.test(err)) return '这词不像这个时代的话。';
  return err;
}
function proposeName() {
  if (!namingTarget || !socket) return;
  const name = els.namingInput.value.trim();
  if (!name) {
    els.namingError.textContent = '总得想个称呼。';
    els.namingError.hidden = false;
    return;
  }
  els.namingError.hidden = true;
  socket.emit('name:propose', { targetId: namingTarget.playerId, name }, (ack) => {
    if (ack && ack.ok) {
      termAdd(`你喊了他一声『${esc(name)}』，等他应不应。`, 'system');
      closeNaming();
    } else {
      els.namingError.textContent = namingErrorText(ack && ack.error);
      els.namingError.hidden = false;
    }
  });
}

function updateLife(life) {
  if (!life) return;
  els.lifeStatus.hidden = false;
  els.lifeOverall.textContent = life.overall || '状态尚可';
  els.lifeStage.textContent = life.stage || '—';
  els.lifeHunger.textContent = life.hunger || '';
  els.lifeThirst.textContent = life.thirst || '';
  els.lifeSleep.textContent = life.sleep || '';
  els.lifeHealth.textContent = life.health || '';
  els.lifeFatigue.textContent = life.fatigue || '';
  els.lifeTemperature.textContent = life.temperature || '';
  // 顶部状态栏同步（describeLife 的档位词，无数值）
  els.playerBar.hidden = false;
  els.pbStage.textContent = life.stage || '—';
  els.pbHunger.textContent = life.hunger || '—';
  els.pbThirst.textContent = life.thirst || '—';
  els.pbSleep.textContent = life.sleep || '—';
  els.pbHealth.textContent = life.health || '—';
  els.pbFatigue.textContent = life.fatigue || '—';
  els.pbTemp.textContent = life.temperature || '—';
}

/**
 * 冻结区：显示回家预计时间 + 步速 + 已认识的落脚点数量。
 * 从 me 对象读 x/y/home/homes（由 player:you 下发），前端按固定步速 0.2222 px/s 计算。
 */
const WALK_PACE_PX_PER_SEC = 0.2222; // 兜底默认值；服务端会在 player:you 下发真实步速 me.walkPacePxPerSec
function updateHomeStatus() {
  if (!me || !els.pbHome || !els.pbSpeed) return;
  const pace = me.walkPacePxPerSec || WALK_PACE_PX_PER_SEC; // 步速单一来源：服务端 config.newbie.walkPacePxPerSec
  els.pbSpeed.textContent = `🚶 ${pace.toFixed(2)}px/s`;
  // 多住所：优先从 homes 列表选最近的；老档 fallback 到 me.home
  const homes = me.homes || [];
  let target = null;
  if (homes.length) {
    // 选最近的
    let best = null, bestD = Infinity;
    for (const h of homes) {
      const d = Math.hypot(h.x - (me.x || 0), h.y - (me.y || 0));
      if (d < bestD) { bestD = d; best = h; }
    }
    target = best;
  } else if (me.home) {
    target = { x: me.home.x, y: me.home.y, name: '家' };
  }
  if (!target) {
    els.pbHome.textContent = '🏠 家未知';
    return;
  }
  const dx = target.x - (me.x || 0), dy = target.y - (me.y || 0);
  const dist = Math.hypot(dx, dy);
  const homeName = homes.length > 1 ? `🏠×${homes.length} → ${target.name || '家'}` : '🏠';
  if (dist < 5) {
    els.pbHome.textContent = `${homeName} 已到家`;
    return;
  }
  const sec = dist / pace;
  if (sec < 60) {
    els.pbHome.textContent = `${homeName} 约 ${Math.round(sec)} 秒`;
  } else {
    const min = sec / 60;
    els.pbHome.textContent = `${homeName} 约 ${min.toFixed(1)} 分钟`;
  }
}

// ============ 经验地图绘制 ============
// 层次：未探索全黑 → 已确认地标（半透明光晕=探索过）→ 褪色灰标 → 传说灰字（道听途说）→ 自己
const Faded_STATES = new Set(['eaten', 'rotten', 'depleted', 'scared']); // 采空/被啃/腐烂/鱼汛散去 → 记忆褪色

// ============ 大地图展开 / 关闭 ============
// 地图不是主界面：平时只有底部按钮，点击或按 M 展开，Esc / 点击空白关闭
function openMap() {
  if (els.mapOverlay.hidden === false) return;
  els.mapOverlay.hidden = false;
  els.mapCanvasHolder.appendChild(els.canvas);
  // 画布缓冲设为视口实际尺寸（而非世界 2400×1488），杜绝拉伸失真且相机钳制精确
  const holder = els.mapCanvasHolder;
  els.canvas.width = holder.clientWidth || 800;
  els.canvas.height = holder.clientHeight || 600;
  // 临时收起引导聚光灯，避免挖圈残影叠在地图上；关闭时按标记恢复
  const spot = document.getElementById('tutorial-spotlight');
  if (spot && spot.classList.contains('active')) {
    spot.dataset.spotWasActive = '1';
    spot.classList.remove('active');
  }
  if (me && me.x) camera.focusOnMe();
  else camera.focusAll();
  // 新系统：私有地图编辑器（player-map.js）
  if (typeof PlayerMap !== 'undefined') {
    PlayerMap.init(els.canvas, els.mapCanvasHolder, camera);
    PlayerMap.render();
  }
  document.dispatchEvent(new CustomEvent('map:open'));
}
function closeMap() {
  if (els.mapOverlay.hidden) return;
  els.mapOverlay.hidden = true;
  els.canvasHidden.appendChild(els.canvas);
  const spot = document.getElementById('tutorial-spotlight');
  if (spot && spot.dataset.spotWasActive === '1') {
    delete spot.dataset.spotWasActive;
    spot.classList.add('active');
  }
  document.dispatchEvent(new CustomEvent('map:close'));
}
function toggleMap() {
  if (els.mapOverlay.hidden) openMap(); else closeMap();
}
els.mapBtn.addEventListener('click', openMap);
els.mapCloseBtn?.addEventListener('click', closeMap);
els.mapOverlay.addEventListener('click', (e) => {
  if (e.target === els.mapOverlay) closeMap();
});

// 窗口尺寸变化：重设画布缓冲并重绘（防抖 120ms）
let mapResizeTimer = null;
window.addEventListener('resize', () => {
  if (els.mapOverlay.hidden) return;
  clearTimeout(mapResizeTimer);
  mapResizeTimer = setTimeout(() => {
    const holder = els.mapCanvasHolder;
    els.canvas.width = holder.clientWidth || 800;
    els.canvas.height = holder.clientHeight || 600;
    camera.clamp();
    // drawMapWithCamera(); // 老地图已屏蔽
  }, 120);
});

// ============ 地图相机事件（滚轮缩放 / 拖拽平移 / M 再按定位到我 / F 全图）============
els.mapCanvasHolder?.addEventListener('wheel', (e) => {
  if (els.mapOverlay.hidden) return;
  e.preventDefault();
  const rect = els.mapCanvasHolder.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
  camera.zoomAt(sx, sy, camera.scale * factor);
  // drawMapWithCamera(); // 老地图已屏蔽
}, { passive: false });

els.mapCanvasHolder?.addEventListener('mousedown', (e) => {
  if (els.mapOverlay.hidden) return;
  camera.dragging = true;
  camera.dragStartX = e.clientX;
  camera.dragStartY = e.clientY;
  camera.dragStartCamX = camera.x;
  camera.dragStartCamY = camera.y;
});
window.addEventListener('mousemove', (e) => {
  if (!camera.dragging) return;
  const dx = e.clientX - camera.dragStartX;
  const dy = e.clientY - camera.dragStartY;
  camera.x = camera.dragStartCamX - dx / camera.scale;
  camera.y = camera.dragStartCamY - dy / camera.scale;
  camera.clamp();
  // drawMapWithCamera(); // 老地图已屏蔽
});
window.addEventListener('mouseup', () => { camera.dragging = false; });

// 触摸：单指平移 + 双指捏合缩放。手机端没有 wheel / mouse 事件，
// 不加这段地图在手机上就是"只能打开、不能缩放也不能拖动"。
let touchState = null;
els.mapCanvasHolder?.addEventListener('touchstart', (e) => {
  if (els.mapOverlay.hidden) return;
  if (e.touches.length === 1) {
    const t = e.touches[0];
    touchState = { mode: 'pan', x: t.clientX, y: t.clientY, camX: camera.x, camY: camera.y };
  } else if (e.touches.length === 2) {
    const [a, b] = e.touches;
    touchState = { mode: 'pinch', dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), scale: camera.scale };
  }
}, { passive: true });

els.mapCanvasHolder?.addEventListener('touchmove', (e) => {
  if (els.mapOverlay.hidden || !touchState) return;
  e.preventDefault();
  if (touchState.mode === 'pan' && e.touches.length === 1) {
    const t = e.touches[0];
    camera.x = touchState.camX - (t.clientX - touchState.x) / camera.scale;
    camera.y = touchState.camY - (t.clientY - touchState.y) / camera.scale;
    camera.clamp();
  } else if (touchState.mode === 'pinch' && e.touches.length === 2) {
    const [a, b] = e.touches;
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const rect = els.mapCanvasHolder.getBoundingClientRect();
    camera.zoomAt((a.clientX + b.clientX) / 2 - rect.left,
                  (a.clientY + b.clientY) / 2 - rect.top,
                  touchState.scale * (d / touchState.dist));
  }
  // drawMapWithCamera(); // 老地图已屏蔽
}, { passive: false });

els.mapCanvasHolder?.addEventListener('touchend', () => { touchState = null; }, { passive: true });

// 绘制时应用相机变换（保存/恢复避免影响文字样式等）
function drawMapWithCamera() {
  if (els.mapOverlay.hidden) return;
  const holder = els.mapCanvasHolder;
  if (!holder) return;
  // Canvas 像素尺寸保持不变（= world 尺寸）；显示尺寸由 CSS 控制
  // 应用相机：用 ctx.setTransform 统一处理 translate + scale
  ctx.save();
  ctx.setTransform(camera.scale, 0, 0, camera.scale, -camera.x * camera.scale, -camera.y * camera.scale);
  // 现在 ctx 坐标就是世界坐标
  const oldFaded = Faded_STATES; // 保留引用
  // 黑暗底色（整个世界）
  ctx.fillStyle = '#15120e';
  ctx.fillRect(0, 0, worldMeta.width, worldMeta.height);

  // 区域底色（四带梯度）
  for (const r of worldMeta.regions) {
    ctx.fillStyle = r.color || '#241f1b';
    ctx.globalAlpha = 0.5;
    ctx.fillRect(r.x, r.y, r.width, r.height);
  }
  ctx.globalAlpha = 1;

  // 岩壁纹理
  ctx.strokeStyle = 'rgba(120, 96, 66, 0.06)';
  const ridgeCount = Math.max(12, Math.floor(worldMeta.height / 45));
  for (let i = 0; i < ridgeCount; i++) {
    ctx.beginPath();
    ctx.moveTo(0, i * 45 + 10);
    ctx.bezierCurveTo(worldMeta.width * 0.25, i * 45 - 8, worldMeta.width * 0.65, i * 45 + 14, worldMeta.width, i * 45 + 4);
    ctx.stroke();
  }

  // 所有岩洞
  for (const sh of worldMeta.shelters) {
    const isHalf = sh.halfBuilt;
    const isPrimary = sh.isPrimary;
    ctx.fillStyle = isHalf ? 'rgba(120, 100, 80, 0.2)'
                          : 'rgba(200, 118, 62, 0.16)';
    ctx.fillRect(sh.x, sh.y, sh.width, sh.height);
    ctx.strokeStyle = isHalf ? 'rgba(120, 100, 80, 0.6)'
                            : (isPrimary ? 'rgba(200, 118, 62, 0.8)' : 'rgba(200, 118, 62, 0.55)');
    ctx.setLineDash(isHalf ? [3, 3] : [6, 4]);
    ctx.lineWidth = isPrimary ? 2 : 1.5;
    ctx.strokeRect(sh.x, sh.y, sh.width, sh.height);
    ctx.setLineDash([]);
    ctx.fillStyle = isHalf ? 'rgba(160, 140, 110, 0.8)'
                          : (isPrimary ? 'rgba(232, 184, 96, 0.95)' : 'rgba(232, 184, 96, 0.75)');
    ctx.font = 'bold 11px serif';
    ctx.textAlign = 'center';
    const label = isHalf ? sh.name + '·半成品'
                        : (isPrimary ? sh.name + '·族群之家' : sh.name);
    ctx.fillText(label, sh.x + sh.width / 2, sh.y + sh.height / 2);
  }

  // 地标（服务器下发的 landmark 列表，始终可见——作为方向参照）
  for (const lm of worldMeta.landmarks) {
    const x = lm.x, y = lm.y;
    ctx.fillStyle = 'rgba(184, 151, 112, 0.5)';
    ctx.beginPath();
    ctx.moveTo(x, y - 6); ctx.lineTo(x + 5, y + 4); ctx.lineTo(x - 5, y + 4); ctx.closePath();
    ctx.fill();
  }

  // === 玩家 marks ===
  if (me && me.marks) {
    const marks = me.marks;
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
    if (marks.path && marks.path.length > 1) {
      ctx.strokeStyle = 'rgba(200, 184, 158, 0.25)';
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(marks.path[0].x, marks.path[0].y);
      for (const p of marks.path) ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // 传说层（灰色虚线圈）
    for (const m of (marks.suspected || [])) {
      const x = m.x + 8, y = m.y + 8;
      ctx.strokeStyle = 'rgba(139, 129, 112, 0.55)';
      ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(139, 129, 112, 0.9)';
      ctx.font = 'bold 14px serif'; ctx.textAlign = 'center';
      ctx.fillText('?', x, y + 5);
      ctx.font = '10px serif';
      ctx.fillStyle = 'rgba(139, 129, 112, 0.75)';
      ctx.fillText(m.fragment || '听说的地方', x, y - 18);
    }
    // 已确认地标
    for (const m of (marks.confirmed || [])) {
      const x = m.x + 8, y = m.y + 8;
      const faded = m.type !== 'landmark' && m.type !== 'cave' && oldFaded.has(m.foodState);
      if (m.type === 'landmark') {
        ctx.fillStyle = '#B89770';
        ctx.beginPath(); ctx.moveTo(x, y - 8); ctx.lineTo(x + 7, y + 6); ctx.lineTo(x - 7, y + 6); ctx.closePath(); ctx.fill();
      } else if (faded) {
        ctx.fillStyle = '#5C5448'; ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = '#E8B860'; ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = faded ? '#5C5448' : '#15120e';
      ctx.font = '10px serif'; ctx.textAlign = 'center';
      const label = faded ? '空'
        : m.type === 'spring' ? '水' : m.type === 'berry' ? '果'
        : m.type === 'flint' ? '燧' : m.type === 'wood' ? '柴'
        : m.type === 'cave' ? '洞' : m.type === 'fish' ? '鱼'
        : m.type === 'landmark' ? '▲' : '●';
      ctx.fillText(label, x, y + 3);
      ctx.fillStyle = faded ? 'rgba(92,84,72,0.8)' : 'rgba(232, 184, 96, 0.85)';
      ctx.font = '11px serif';
      ctx.fillText(m.name || '', x, y - 12);
    }
  }

  // 自己的位置（最后画，最上层）
  if (me && me.x) {
    ctx.fillStyle = '#C8763E';
    ctx.beginPath(); ctx.arc(me.x, me.y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(200, 118, 62, 0.6)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(me.x, me.y, 14, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#E8B860';
    ctx.font = 'bold 12px serif'; ctx.textAlign = 'center';
    ctx.fillText('●你', me.x, me.y - 18);
  }

  ctx.restore();
}
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  // 地图暂时屏蔽：无地形纹理，不够直观。后续补地形几何数据后再恢复 M / F / Esc 快捷键。
  if (e.key === 'Escape' && !els.logOverlay.classList.contains('hidden')) {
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

// F10 标准地图（docs/10/05）：新标签页打开坐标 1:1 标准图
const mapBtn = $('map-btn');
if (mapBtn) mapBtn.addEventListener('click', () => window.open('/map-standard.svg', '_blank'));

// ============ Socket ============
// 接通荒原遮罩：默认显示，连上后让位给登录/创建；连不上则摆出原因 + 重连按钮
function showConnecting(msg, errMsg) {
  if (els.connectingOverlay) els.connectingOverlay.classList.remove('hidden');
  if (els.connectingText) els.connectingText.textContent = msg || '正在接通荒原……';
  if (errMsg != null) {
    if (els.connectingError) { els.connectingError.textContent = errMsg; els.connectingError.hidden = false; }
    if (els.btnReconnect) els.btnReconnect.hidden = false;
  } else {
    if (els.connectingError) els.connectingError.hidden = true;
    if (els.btnReconnect) els.btnReconnect.hidden = true;
  }
}
function hideConnecting() {
  if (els.connectingOverlay) els.connectingOverlay.classList.add('hidden');
}
// 连接诊断：把每次尝试/失败堆进页面上的「连接诊断」面板（免去开 F12）。也在控制台留一份。
function connLog(line) {
  const ts = new Date().toLocaleTimeString();
  const text = '[' + ts + '] ' + line;
  if (window.console) console.log('[MUD] ' + line);
  if (els.connDiagLog) els.connDiagLog.textContent += text + '\n';
}

function connect() {
  // Socket.IO 连接基址与端点路径：
  //  ⚠️⚠️ 真正的坑（P0 根因）：socket.io-client 把 io(url) 里 url 的【路径部分当成命名空间】，
  //     端点前缀只认 `path` 选项。所以 `io('https://host/pre')` 实际是「连 host 的命名空间 /pre」，
  //     而不是「端点前缀 /pre + 命名空间 /」。服务端没有 /pre 这个命名空间 → 回 "Invalid namespace"。
  //  → 因此：url 必须是【纯 origin】（不带 /pre），子路径前缀只能拼进 `path` 选项：path = 页面目录 + '/socket.io/'。
  //     这样实际请求落在 origin + path = host/pre/socket.io/，再由反向代理剥离 /pre 转发到应用根。
  //  - 仍可用 window.MUD_SERVER_URL 强制覆盖（如代理转发到别的域名/端口）；此时取该 URL 的 origin 作基址，
  //    其路径前缀并入 path 选项（同样不能让 url 带路径，否则又会被当命名空间）。
  let SERVER_URL, ioPath;
  if (typeof window !== 'undefined' && window.MUD_SERVER_URL) {
    const u = new URL(window.MUD_SERVER_URL, window.location.href);
    SERVER_URL = u.origin; // 只取 origin，路径前缀并入下面的 path
    ioPath = (u.pathname.replace(/\/$/, '') + '/socket.io/').replace(/\/+/g, '/');
  } else if (typeof window !== 'undefined' && window.location) {
    const pageDir = window.location.pathname.replace(/\/[^\/]*$/, ''); // 当前页面所在目录（无尾斜杠），根部署为 ''，子路径为 '/pre'
    SERVER_URL = window.location.origin; // 纯 origin，不带前缀（否则会被当命名空间）
    ioPath = (pageDir + '/socket.io/').replace(/\/+/g, '/'); // 根：/socket.io/ ；子路径：/pre/socket.io/
  } else {
    SERVER_URL = undefined; // 退化为同源根
    ioPath = '/socket.io/';
  }
  if (typeof io === 'undefined') {
    els.statusLed.className = 'status-led';
    els.statusText.textContent = '通信库缺失';
    showConnecting('通信库未能加载',
      '页面没能载到 /socket.io/socket.io.js（可能被代理拦截或路径不对）。请确认部署会转发该静态资源，' +
      '或在页面注入 window.MUD_SERVER_URL 指向正确的 Socket.IO 服务地址。');
    return;
  }
  const endpoint = (window.location && window.location.origin ? window.location.origin : '') + ioPath;
  showConnecting('正在接通荒原……（' + endpoint + '）');
  connLog('页面地址 ' + (window.location && window.location.href) + ' → 连接端点 ' + endpoint + '（path=' + ioPath + '）');
  try {
    socket = io(SERVER_URL, {
      path: ioPath,
      reconnection: true, reconnectionAttempts: 10, reconnectionDelay: 1500,
      transports: ['polling', 'websocket']
    });
  } catch (e) {
    connLog('建立 Socket.IO 连接抛出异常：' + (e && e.message));
    showConnecting('接通初始化失败',
      '建立连接时抛出异常：' + (e && e.message) + '。多半是 Socket.IO 客户端（/socket.io/socket.io.js）未加载或版本不兼容。');
    return;
  }
  if (window.console) console.log('[MUD] 尝试连接 Socket.IO 基址：', SERVER_URL, 'path=' + ioPath);

  socket.on('connect', () => {
    // ⚠️ CSS 里绿灯的类名是 .status-led.connected（不是 .online）
    els.statusLed.className = 'status-led connected';
    els.statusText.textContent = '已连接';
    els.reconnectBtn.hidden = true;
    hideConnecting();   // 让位给登录/创建遮罩（由下方的 claimIdentity 唤起）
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

  // 每次握手失败都会触发：把真实原因摆出来，而不是让创建页"假死"。
  // 常见原因：xhr poll error ⇒ 代理没把 /socket.io/ 长轮询转进来；websocket error ⇒ 代理不支持升级。
  socket.on('connect_error', (err) => {
    const reason = (err && err.message) ? err.message : '未知原因';
    connLog('连接失败：' + reason);
    if (window.console) console.error('[MUD] Socket.IO 连接失败：', reason, err);
    els.statusLed.className = 'status-led';
    els.statusText.textContent = '接通失败';
    if (!me) {
      showConnecting('没能接通荒原',
        '连接失败：' + reason + '。\n连接端点=' + endpoint + '（path=' + ioPath + '）。' +
        '若部署在子路径代理之后，请确认代理把该子路径下的 /socket.io/ 转发到应用，' +
        '或注入 window.MUD_SERVER_URL 指向正确的 Socket.IO 服务地址（去掉尾斜杠）。');
    }
  });

  socket.on('disconnect', () => {
    els.statusLed.className = 'status-led';
    els.statusText.textContent = '重连中……';
    if (typeof SceneEngine !== 'undefined') SceneEngine.stop();
    if (!me) showConnecting('与荒原失去联系，正在重连……');
  });

  // 重连用尽（默认 10 次）后 Socket.IO 不再自动重试：给一个手动入口，
  // 否则页面会永远停在"重连中"，玩家以为世界没了。
  socket.on('reconnect_failed', () => {
    els.statusLed.className = 'status-led';
    els.statusText.textContent = '连接中断';
    els.reconnectBtn.hidden = false;
    if (!me) {
      showConnecting('与荒原失联，已停止自动重连',
        '点击「重新接通」再试一次。若反复失败，多半是部署的代理没有把 Socket.IO 的 /socket.io/ 长轮询或 WebSocket 转进来。');
    }
  });

  if (els.btnReconnect) els.btnReconnect.onclick = () => {
    if (socket && typeof socket.connect === 'function') socket.connect();
    else connect();
  };

  // 角色信息
  socket.on('player:you', (player) => {
    me = player;
    if (player.id) {
      playerId = player.id;
      localStorage.setItem('mud_player_id', player.id);
    }
    els.loginOverlay.classList.add('hidden');
    els.createOverlay.classList.add('hidden');
    // 【登录门禁 · 兜底】真正睁眼这一刻，无论如何把门禁遮罩收掉——
    //   正常流程里它由 report:read 的 done 回调 closeReportGate() 关闭；但若中途掉线重连等边缘，
    //   门禁遮罩会残留卡在 MUD 之上（按钮文案恰是"读完了，睁眼入世"，极易被当成"创建页没关"）。
    if (typeof closeReportGate === 'function') closeReportGate();
    els.roleOverlay.classList.add('hidden'); // 回归玩家已选过分工；新玩家稍后由 role:prompt 重新弹出
    els.commandText.disabled = false;
    els.btnCommand.disabled = false;
    els.playerBar.hidden = false;
    updateLife(player.life);
    updateHomeStatus();
    // 活景主渲染引擎（v2 · 客户端扛视觉计算）
    // ⚠️ 新手引导期间延迟 start — 先让终端打字机有存在感，2 秒后淡入活景
    if (typeof SceneEngine !== 'undefined') {
      SceneEngine.updateMe(player);
      const inTutorial = typeof TutorialUI !== 'undefined' && TutorialUI.enterIfNeeded(player);
      if (!inTutorial) SceneEngine.start();  // 老玩家 / 引导已完成 → 立即启动
      // 新玩家引导中 → 由 TutorialUI 在 PHASE 1 自动 start（延迟 2s）
    } else if (typeof TutorialUI !== 'undefined') {
      TutorialUI.enterIfNeeded(player);
    }
    // 感官层：角色状态装饰（饥饿红点/口渴蓝点/受伤闪红）
    if (typeof Sensory !== 'undefined') Sensory.playerYou(player);
    // if (!els.mapOverlay.hidden) drawMapWithCamera(); // 老地图已屏蔽
    // 分工后置（v0.7.17 P4）：未选活计的新角色，开局不谎报分工
    // 单人系统消息不显示名字（名字由族人日后称呼），统一第一人称
    if (player.roleChosen) {
      termAdd(`你睁开了双眼。（分工：${esc(roleName(player.role))}）`, 'enter');
    } else {
      termAdd(`你睁开了双眼。荒原在眼前铺开，你两手空空，什么都得从头学。`, 'enter');
    }
  });

  // 可视范围报告
  socket.on('world:report', (data) => {
    renderReport(data);
    markContextActions(data);
    if (data.life) updateLife(data.life);
    // 顶部栏：天色 + 位置
    // ⚠️ 服务端下发的是**扁平**结构 { tactical, survival, life, marks, shelter }，没有 data.report 这一层；
    //    且"天色"是叙事句（"天光大亮…" / "夜色浓稠…"），没有"天色："前缀，只能按关键词判昼夜，
    //    读不到时用本地真实钟点兜底（世界 1:1 真实时间）。
    const tac = (data.tactical || []).join('|');
    const locMatch = tac.match(/所在区域：(.+?)(?:[|。]|$)/);
    if (locMatch) els.pbLoc.textContent = '位置：' + locMatch[1];
    const night = tac.includes('夜色') ? true : tac.includes('天光大亮') ? false : isNightHour();
    els.pbDay.textContent = '天色：' + (night ? '夜色浓稠' : '天光大亮');
    if (me) {
      if (data.shelter) me.shelter = data.shelter;
      els.logOnline.href = API_BASE + `/api/logs/${me.id}/online.txt`;
      els.logOffline.href = API_BASE + `/api/logs/${me.id}/offline.txt`;
      if (data.marks) { me.marks = data.marks; /* 老地图已屏蔽：if (!els.mapOverlay.hidden) drawMapWithCamera(); */ }
      // 活景主渲染引擎：report 里有 shelter/marks/life
      if (typeof SceneEngine !== 'undefined') SceneEngine.updateReport(data);
      // 感官层：持续环境（昼夜切换 → overlay 渐变 + AudioEngine 环境音循环）
      if (typeof Sensory !== 'undefined') Sensory.ambienceUpdate({ timeOfDay: data.life?.timeOfDay, season: data.life?.season });
    }
  });

  // 行动结果
  socket.on('world:message', ({ text }) => {
    if (typeof text === 'string' && text.indexOf('【导出·豆包视频提示词】') === 0) {
      // F5 编年史视频化：一键复制 10 秒豆包视频提示词（docs/11 F5）
      const promptBody = text.replace(/^【导出·豆包视频提示词】/, '').split('\n——粘贴到豆包')[0].trim();
      termAdd('<div class="video-export"><div class="detail-title">导出 · 豆包视频提示词（约十秒）</div>' +
        '<pre class="scout-panel">' + esc(text) + '</pre>' +
        '<button class="pb-item" type="button">一键复制</button></div>', 'action');
      const btns = document.querySelectorAll('.video-export button');
      const last = btns[btns.length - 1];
      if (last) last.addEventListener('click', () => {
        const done = (ok) => { last.textContent = ok ? '已复制 ✓' : '复制失败，请手动选中复制'; setTimeout(() => { last.textContent = '一键复制'; }, 1800); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(promptBody).then(() => done(true)).catch(() => done(false));
        } else {
          const ta = document.createElement('textarea');
          ta.value = promptBody; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); done(true); } catch (e) { done(false); }
          document.body.removeChild(ta);
        }
      });
    } else {
      termAdd(esc(text), 'action');
    }
  });

  // 分工选择提示（P4）：引导收尾 / 转职 → 弹出分工遮罩
  socket.on('role:prompt', ({ current } = {}) => {
    if (current) {
      const cur = document.querySelector(`input[name="choose-role"][value="${current}"]`);
      if (cur) cur.checked = true;
    }
    els.roleOverlay.classList.remove('hidden');
    els.roleError.hidden = true;
  });

  // 帮助（支持结构化 menu 折叠面板 + 纯文本 fallback）
  socket.on('world:help', (data) => {
    // 兼容旧格式（纯文本）
    if (typeof data === 'string') {
      termAdd(`<pre class="help-text">${esc(data)}</pre>`, 'help');
      return;
    }
    const { text, menu } = data;
    if (menu && Array.isArray(menu)) {
      // 结构化折叠菜单
      let html = `<div class="help-menu">`;
      html += `<div class="help-menu-title">📜 可用指令（点击分组展开/折叠）</div>`;
      for (const grp of menu) {
        html += `<details class="help-group"><summary>${esc(grp.group)} (${grp.commands.length})</summary>`;
        for (const c of grp.commands) {
          html += `<div class="help-cmd"><span class="help-keys">${c.keys.map(k => `<kbd>${esc(k)}</kbd>`).join(' / ')}</span><span class="help-desc">${esc(c.desc)}</span></div>`;
        }
        html += `</details>`;
      }
      html += `</div>`;
      termAdd(html, 'help');
    } else if (text) {
      termAdd(`<pre class="help-text">${esc(text)}</pre>`, 'help');
    }
  });

  // 侦查面板（踏勘/兽迹/风向/潜行/瞭望/水源）：追踪者为多行详细面板，普通角色精简
  socket.on('world:scout', ({ title, lines }) => {
    const body = (lines || []).map(l => esc(l)).join('\n');
    termAdd(`<pre class="scout-panel"><span class="scout-title">${esc(title || '')}</span>\n${body}</pre>`, 'scout');
  });

  // F1 状态机详情卡（docs/06）：key → 文本块；只讲过程/材料/来源，不弹数字
  socket.on('world:detail', (card) => {
    if (!card || !card.title) return;
    let html = `<div class="detail-card"><div class="detail-title">${esc(card.title)}</div>`;
    for (const b of (card.body || [])) html += `<div class="detail-body">${esc(b)}</div>`;
    if (card.materials && card.materials.length) {
      html += `<div class="detail-sec">用什么 · 去哪找</div>`;
      for (const m of card.materials) {
        html += `<div class="detail-material"><span class="detail-mname">${esc(m.name || '')}</span><span class="detail-msrc">${esc(m.source || '')}</span></div>`;
      }
    }
    if (card.steps && card.steps.length) {
      html += `<div class="detail-sec">一步步来</div><div class="detail-steps">`;
      for (const st of card.steps) html += `<span class="detail-step">${esc(st)}</span>`;
      html += `</div>`;
    }
    if (card.hint) html += `<div class="detail-hint">${esc(card.hint)}</div>`;
    html += `</div>`;
    termAdd(html, 'detail');
  });

  // 赶路日志
  socket.on('world:log', ({ logs }) => {
    for (const l of logs) termAdd(esc(l), 'travel');
  });

  // 托管开始
  socket.on('world:task_started', ({ task }) => {
    // 相对方位词（bearingText），不报任何距离/时长数字（铁律 1）
    termAdd(`你${esc(task.bearingText || '动身')}动身，意在「${esc(task.purpose)}」。托管中，沿途有所发现会停下问你。`, 'travel');
  });

  // 托管结束（取消时服务端下发）：收起可能还挂着的"途中发现"确认面板，
  // 否则 pendingConfirm 已随托管一起作废，这个面板会永远卡在屏幕上没人能点掉。
  socket.on('world:task_ended', () => {
    if (els.exploreConfirm) els.exploreConfirm.hidden = true;
  });

  // 途中发现 → 暂停请示
  socket.on('world:event', ({ discovery }) => {
    termAdd(`<b>【发现】</b>${esc(discovery.name)}——${esc(discovery.hint)}`, 'discovery');
    els.exploreConfirm.hidden = false;
    els.confirmText.textContent = `${discovery.name}：${discovery.hint}`;
    els.confirmButtons.innerHTML = '';
    // 兜底：万一服务端没给选项，至少给一个"继续"，否则 pendingConfirm 会永远挂住
    const choices = (discovery.choices && discovery.choices.length) ? discovery.choices : ['继续'];
    for (const choice of choices) {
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
  socket.on('world:arrived', ({ distanceWord, x, y }) => {
    termAdd(`你停下脚步。这${esc(distanceWord || '一段路')}终于到了头。`, 'arrived');
    // 抵达后把角色坐标刷新为真实落点（服务端在 world:arrived 里带上了 x/y）：
    // 否则冻结区「回家预计时间」永远停在出发时的估值、不会翻成「已到家」，地图镜头也不跟过来。
    if (me && typeof x === 'number' && typeof y === 'number') { me.x = x; me.y = y; }
    // drawMapWithCamera(); // 老地图已屏蔽
    updateHomeStatus();
  });

  // 荒原变迁 + 动物主动发声（虎啸/狼嚎/象鸣——推送式声响感知）
  socket.on('world:notice', (notice) => {
    if (notice.type === 'animal_sound') {
      // 终端文本 + 感官分发（音波涟漪 + 程序化合成声 + 触觉震动）
      const dir = notice.dir ? ` <span class="sound-dir">【${esc(notice.dir)}方 ${esc(notice.soundLabel || '')}】</span>` : '';
      termAdd(`<span class="sound-notice">${dir} ${esc(notice.text)}</span>`, 'notice');
      if (typeof Sensory !== 'undefined') Sensory.animalSound(notice);
    } else {
      termAdd(esc(notice.text), 'notice');
    }
  });

  // 族人聊天（说 xxx）——口耳相传的唯一渠道
  // fromName：服务端下发的称呼（claimedName 或兜底"一个族人"）；不再显示 player.name（新角色名字为 null）
  socket.on('world:chat', ({ from, fromName, text }) => {
    const who = fromName || from || '一个族人';
    termAdd(`<b class="chat-from">${esc(who)}</b>：${esc(text)}`, 'chat');
  });

  // 全员名册（在线 + 离线托管角色）
  socket.on('world:roster', (list) => {
    const online = list.filter(p => p.online);
    const offline = list.length - online.length;
    const others = online.filter(p => p.id !== me?.id).length;
    els.rosterCount.textContent = offline > 0
      ? `同行 ${others}人 · 洞中休憩 ${offline}人`
      : `同行族人 ${others}人`;
    renderSideRoster(list);
    if (typeof SceneEngine !== 'undefined') SceneEngine.updateRoster(list);
    if (me) {
      const self = list.find(p => p.id === me.id);
      if (self) { me.x = self.x; me.y = self.y; /* drawMapWithCamera(); // 老地图已屏蔽 */ updateHomeStatus(); }
    }
  });

  // 火堆/熏沟/熏房 位置广播（客户端 scene-engine 渲染可视范围光圈 + 火光 + 烟雾）
  socket.on('world:fires', (firesArr) => {
    if (typeof SceneEngine !== 'undefined') SceneEngine.updateFires(firesArr);
  });

  // 称呼系统 · 出站事件（服务端 → 前端）
  // 有人喊你 → 顶部通知条，认领 / 否认
  socket.on('name:proposed', ({ fromId, fromAvatar, fromGender, name, observation }) => {
    pendingProposal = { fromId, name };
    const who = fromGender === 'female' ? '女人' : '男人';
    els.nameNotifyText.textContent = `一个${who}（${avatarEmoji(fromAvatar)} ${avatarLabel(fromAvatar)}）喊你『${name}』。`
      + (observation ? ' ' + observation : '');
    els.nameNotify.hidden = false;
  });
  // 称呼被认领：targetId 是被喊的人。是自己 → 认领成功；是别人 → 他应了
  socket.on('name:claimed', ({ targetId, name }) => {
    if (me && String(targetId) === String(me.id)) {
      termAdd(`你认领了称呼『${esc(name)}』，以后族人这么喊你。`, 'system');
    } else {
      termAdd(`他应了『${esc(name)}』这个称呼——往后就这么喊他。`, 'system');
    }
  });
  socket.on('name:denied', ({ targetId, name }) => {
    termAdd(`那人没应『${esc(name)}』这个称呼。`, 'system');
  });
  socket.on('name:consensus', ({ targetId, name }) => {
    termAdd(`族里都喊他『${esc(name)}』——这称呼就算定下了。`, 'system');
  });

  // 玩家层 · 记事簿：门禁与文案**全部由服务端给**（前端不写第二份判据，免得两处漂开）
  socket.on('notebook:update', (res) => {    if (!res) return;
    if (res.action === 'clear' && res.ok && !res.needConfirm) notebookAskClear = false;
    renderNotebook(res);
  });

  // 【这一趟 · 交代】「托付族里」歇下（mode='left' → 盖屏卡片）／「报告」回看（mode='review' → 终端一栏）
  socket.on('session:report', (p) => renderSessionReport(p));
// ============ 登录门禁 · 报告阅读（v0.7.20）============
// 谁读完了谁才可以游戏 —— 服务端按顺序发：上一趟的交代 → 生存日志；
// 读完最后一份服务端才放行（真正睁眼，补发上线广播）。
//（gateWhich 声明在模块顶部——#gate-next 点击处理器在模块作用域，须可见）
socket.on('report:gate', (g) => renderReportGate(g));
function renderReportGate(g) {
  if (!g) return;
  gateWhich = g.step || 'briefing';
  els.gateProgress.textContent = '第 ' + g.index + ' 份 / 共 ' + g.total + ' 份';
  els.gateNext.textContent = (g.index >= g.total) ? '读完了，睁眼入世' : '读完了，看下一份';
  let body = '';
  if (g.step === 'session' && g.session) {
    const rows = (g.session.lines || []).length ? g.session.lines : [g.session.title || '上一趟 · 交代'];
    body = '<div class="report-card"><div class="report-title">' + esc(g.session.title || '上一趟 · 交代') + '</div>'
      + rows.map(l => '<div class="report-line">' + esc(l) + '</div>').join('') + '</div>';
  } else if (g.briefing) {
    const timeline = (g.briefing.timeline || []).map(t =>
      '<div class="life-log-item"><span class="life-log-time">' + esc(t.time || '') + '</span> ' + esc(t.text || '') + '</div>').join('');
    body = '<div class="briefing-card">'
      + '<div class="briefing-title">' + esc(g.briefing.title || '生存日志') + '</div>'
      + '<div class="briefing-duration">' + esc(g.briefing.offlineDuration || '—') + '</div>'
      + '<div>' + esc(g.briefing.summary || '') + '</div>'
      + '<div class="briefing-timeline">' + timeline + '</div>'
      + '<div class="briefing-tip">' + esc(g.briefing.suggestion || '') + '</div>'
      + (g.briefing.notebookHint ? '<div class="briefing-notebook">' + esc(g.briefing.notebookHint) + '</div>' : '')
      + (g.briefing.reportHint ? '<div class="briefing-notebook">' + esc(g.briefing.reportHint) + '</div>' : '')
      + '</div>';
  }
  els.gateBody.innerHTML = body;
  els.gateOverlay.classList.remove('hidden');
  // 门禁是"回归前"的拦截层，必须盖住底层登录/创建页，否则两层叠一起、视觉与点击都错乱
  els.loginOverlay.classList.add('hidden');
  els.createOverlay.classList.add('hidden');
}
//（closeReportGate 已上移到模块作用域——#gate-next 点击处理器与重连兜底都在那里调用）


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
        ${briefing.notebookHint ? `<div class="briefing-notebook">${esc(briefing.notebookHint)}</div>` : ''}
        ${briefing.reportHint ? `<div class="briefing-notebook">${esc(briefing.reportHint)}</div>` : ''}
      </div>`, 'briefing');
    if (briefing.life) updateLife(briefing.life);
  });

  // 新手引导更新（v3：10 步、不可跳过、族中长者代讲）
  // 引导 = 族长（系统代讲，不出角色，见 server/tutorial.js 头注释）——
  // 故每张卡片都带上「族中长者」的署名，让"有人在身旁教你"这件事看得见。
  socket.on('tutorial:update', (tut) => {
    if (!tut) return;
    // ⚠️ 新手引导 UI 状态机：阶段推进 + SceneEngine 延迟 + 命令白名单
    if (typeof TutorialUI !== 'undefined') TutorialUI.onTutorialUpdate(tut);
    // 服务端 completedSteps 存的是「step id」（字符串），但前端进度点 / 本领徽章按「步号」比对；
    // 这里就地归一化成步号数组（allSteps 自带 id→step 映射，缺失时原样透传，向后兼容）。
    if (tut.allSteps && Array.isArray(tut.completedSteps)) {
      const idToNum = new Map(tut.allSteps.map(s => [s.id, s.step]));
      tut = { ...tut, completedSteps: tut.completedSteps.map(id => {
        const n = idToNum.get(id);
        return typeof n === 'number' ? n : id;
      }) };
    }
    const totalSteps = tut.totalSteps || tut.allSteps?.length || 10;
    removeOldTutorialCard();  // 清掉上一张 card（每次 update 换新）
    updateTutorialIndicator(tut, totalSteps);
    updateTutorialBanner(tut, totalSteps);

    if (tut.finished) {
      // 全部完成：最后一张完成卡片，5 秒后淡出
      // —— 在底部补上"想从头再走？请教 引导"的入口提示
      termAdd(`
        <div class="tutorial-card tutorial-finish-card" id="tutorial-card">
          <div class="tutorial-voice">族中长者</div>
          <div class="tutorial-header">
            <span class="tutorial-title">引导完成</span>
            <span class="tutorial-step-indicator">${totalSteps} / ${totalSteps}</span>
          </div>
          <div class="tutorial-finish">${esc(tut.rewardText || '你已经掌握了在荒原上生存的全部入门之法。')}</div>
          ${renderProgressDots(tut.completedSteps || [], totalSteps, null)}
          ${renderSkillBadges(tut.completedSteps)}
          <div class="tutorial-restart-hint">想从头再走一遍？走到岩洞火塘边，敲「<b>请教 引导</b>」——这一步什么时候都作数。</div>
        </div>`, 'tutorial');
      setTimeout(() => {
        const card = document.getElementById('tutorial-card');
        fadeOutTutorialCard(card);
      }, 5000);
      return;
    }
    // 当前步骤
    const step = tut.currentStep;
    if (!step) return;  // 神经元辅助触发完成 step 时 currentStep=null（已推进）
    const rewardHtml = tut.rewardText
      ? `<div class="tutorial-reward">长者颔首：${esc(tut.rewardText)}</div>` : '';
    termAdd(`
      <div class="tutorial-card" id="tutorial-card">
        <div class="tutorial-voice">族中长者</div>
        <div class="tutorial-header">
          <span class="tutorial-title">${esc(step.title)}</span>
          <span class="tutorial-step-indicator">${step.step} / ${totalSteps}</span>
        </div>
        <div class="tutorial-hint">${esc(step.hint)}</div>
        ${rewardHtml}
        ${renderProgressDots(tut.completedSteps || [], totalSteps, step.step)}
        ${renderSkillBadges(tut.completedSteps)}
      </div>`, 'tutorial');
  });

  // ============ tutorial 状态 helper ============
  // 顶部状态栏徽章：显示当前引导进度（未完成=pulsing 绿色，已完成=灰色可点）
  function updateTutorialIndicator(tut, totalSteps) {
    const el = els.tutorialIndicator;
    if (!el) return;
    el.hidden = false;
    if (tut.finished) {
      el.className = 'tutorial-indicator done';
      el.textContent = `✅ 引导已完成（${totalSteps}/${totalSteps}）`;
      el.title = '想从头再走？走到岩洞长者跟前敲「请教 引导」';
    } else {
      const curStep = tut.currentStep?.step || tut.completedSteps.length + 1;
      el.className = 'tutorial-indicator pending';
      el.textContent = `🧑🏫 引导 ${curStep}/${totalSteps}`;
      el.title = '新手引导进行中，跟着族中长者走——点此滚动到当前引导卡';
    }
  }
  // indicator 点击 → 滚到当前引导卡 / 帮助条目
  els.tutorialIndicator?.addEventListener('click', () => {
    const card = document.getElementById('tutorial-card') || document.getElementById('tutorial-bubble');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else termAdd('走到岩洞火塘边，敲「请教 引导」—— 族中长者随时都在。', 'notice');
  });

  // 终端顶部 banner：引导启动时显著告知、完成时告诉怎么重走
  function updateTutorialBanner(tut, totalSteps) {
    const existing = document.getElementById('tutorial-banner');
    const completedCount = (tut.completedSteps || []).length;

    if (tut.finished) {
      const html = `
        <div class="tutorial-banner finished" id="tutorial-banner">
          <div class="tut-banner-title">✅ 新手引导已完成（${completedCount}/${totalSteps}）</div>
          想从头再走一遍？走到岩洞火塘边，敲「<b>请教 引导</b>」——这一步什么时候都作数。
        </div>`;
      if (existing) existing.outerHTML = html;
      else {
        const t = els.terminal;
        t.insertAdjacentHTML('afterbegin', html);
        t.scrollTop = t.scrollHeight;
      }
      return;
    }

    // 未完成：只在 banner 还没插过时才插（避免每次推进都重写）
    if (!existing) {
      const curStep = tut.currentStep?.step || completedCount + 1;
      const totalMin = tut.allSteps ? Math.round(tut.allSteps.length * 1.4) : 20; // 粗估：每步约 1.4 分钟
      const html = `
        <div class="tutorial-banner started" id="tutorial-banner">
          <div class="tut-banner-title">🌟 新手引导已开启（${curStep}/${totalSteps}，不可跳过 · 全程约二十分钟）</div>
          族中长者会一步步带你入门 —— 跟着终端里的指引敲指令。想停下或重走？走到岩洞火塘边敲「<b>请教 引导</b>」。
        </div>`;
      const t = els.terminal;
      t.insertAdjacentHTML('afterbegin', html);
      t.scrollTop = t.scrollHeight;
      // banner 点击 → 滚到当前引导卡
      document.getElementById('tutorial-banner')?.addEventListener('click', () => {
        const card = document.getElementById('tutorial-card') || document.getElementById('tutorial-bubble');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    } else {
      // 更新 banner 上的进度数字（如果 banner 已存在）
      const curStep = tut.currentStep?.step || completedCount + 1;
      const title = existing.querySelector('.tut-banner-title');
      if (title) title.textContent = `🌟 新手引导已开启（${curStep}/${totalSteps}，不可跳过）`;
    }
  }

  // v2 神经元辅助触发提示（气泡形式，比 card 轻量）
  socket.on('tutorial:neuron_hint', (tut) => {
    if (!tut || !tut.hintText) return;
    removeOldTutorialCard();  // 神经元 hint 覆盖硬引导 card
    const stepId = tut.stepId || '';
    const hintEscaped = esc(tut.hintText);
    termAdd(`
      <div class="tutorial-bubble" id="tutorial-bubble" data-step="${stepId}">
        <span class="tutorial-bubble-icon">💡</span>
        <div class="tutorial-bubble-body"><span class="tutorial-voice-inline">族中长者提点：</span>${hintEscaped}</div>
      </div>`, 'tutorial_bubble');
    // 10 秒后自动淡出（不阻塞玩家）
    setTimeout(() => {
      const bub = document.getElementById('tutorial-bubble');
      if (bub) fadeOutTutorialCard(bub);
    }, 10000);
  });

  // ============ tutorial DOM 辅助函数 ============
  function removeOldTutorialCard() {
    document.querySelectorAll('#tutorial-card, #tutorial-bubble').forEach(el => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }
  function fadeOutTutorialCard(el) {
    if (!el) return;
    el.style.transition = 'opacity 0.8s';
    el.style.opacity = '0';
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 800);
  }
  function renderProgressDots(completedSteps, totalSteps, currentStepNum) {
    const dots = [];
    for (let i = 1; i <= totalSteps; i++) {
      const isDone = completedSteps.includes(i);
      const isCurrent = currentStepNum === i;
      dots.push(`<span class="tutorial-dot ${isDone ? 'done' : ''} ${isCurrent ? 'current' : ''}"></span>`);
    }
    return `<div class="tutorial-progress">${dots.join('')}</div>`;
  }

  // 新手技能图标行：跟着引导进度点亮（completedSteps 为「步号」数组）。
  // 这 7 个即新手在荒原上逐步学得的"看世界"本领（对应 skills.js 的 icon）。
  const NEWBIE_SKILL_BADGES = [
    { step: 1,  icon: '👁', name: '观察' },
    { step: 3,  icon: '🧭', name: '踏勘' },
    { step: 4,  icon: '🐾', name: '兽迹' },
    { step: 5,  icon: '🔭', name: '瞭望' },
    { step: 6,  icon: '💧', name: '找水' },
    { step: 8,  icon: '🍖', name: '辨食' },
    { step: 10, icon: '🏠', name: '托付' }
  ];
  function renderSkillBadges(completedSteps) {
    const done = new Set(completedSteps || []);
    const badges = NEWBIE_SKILL_BADGES.map(b =>
      `<span class="tutorial-skill-badge ${done.has(b.step) ? 'on' : 'off'}" title="${b.name}">${b.icon}</span>`
    ).join('');
    return `<div class="tutorial-skill-badges"><span class="tsb-label">本领</span>${badges}</div>`;
  }

  // 长眠（在线角色死亡广播）
  // 【死了白死】载荷里**没有 cause**（服务端刻意不发，见 server/index.js）——
  //   所以这里绝不解构它：一旦解构，读到的永远是 undefined，还给了下一个人"接回去"的错觉。
  socket.on('life:death', ({ name, text }) => {
    termAdd(`<b class="death">【长眠】</b>${esc(text || (name + ' 已长眠于荒原。'))}`, 'death');
    els.commandText.disabled = true;
    els.btnCommand.disabled = true;
  });

  // 身份被清算（自己的活角色死亡）：终端打出碑文，回到创建遮罩
  socket.on('identity:cleared', ({ epitaph, deceased }) => {
    termAdd(`<b class="death">【长眠】</b>${esc(epitaph || '你的角色已长眠于荒原。')}`, 'death');
    me = null;
    playerId = null;
    // 同 showCreate：角色已死，本机存着的 mud_player_id 已失效，一并清掉
    try { localStorage.removeItem('mud_player_id'); } catch (e) {}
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

els.reconnectBtn?.addEventListener('click', () => {
  els.reconnectBtn.hidden = true;
  els.statusText.textContent = '重连中……';
  if (socket) socket.connect();
});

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
    // 内部测试入口：服务端只在 config.test.enabled 时下发 testKey
    const tb = document.getElementById('btn-load-test-key');
    if (tb) {
      const has = !!(ack.testKey && ack.testKey.length);
      tb.hidden = !has;
      if (has) tb.dataset.key = ack.testKey;
    }
    if (ack.living) showLogin(ack.living, ack.deceased || []);
    else showCreate(ack.deceased || []);
  });
}

// 活角色存在 → 显示"归来"登录遮罩
function showLogin(living, deceased) {
  currentLiving = living;
  // 名字不再自起：优先称呼（claimedName），兜底旧存档 name，再兜底"无名族人"；头像一并画出
  const selfName = living.claimedName || living.name || '无名族人';
  els.loginName.textContent = living.avatar ? `${avatarEmoji(living.avatar)} ${selfName}` : selfName;
  els.loginRole.textContent = roleName(living.role);
  els.loginNote.textContent = living.note || roleNote(living.role);
  els.loginAge.textContent = (living.age != null ? living.age : '数');
  renderDeceased(deceased);
  els.loginError.hidden = true;
  els.createOverlay.classList.add('hidden');
  els.loginOverlay.classList.remove('hidden');
  // 【登录门禁 · 重连兜底】若上次停留在门禁里时掉线，重连走 showLogin 不会触发 closeReportGate，
  //   这里顺手把可能残留的门禁遮罩收掉（player:you 也会再兜底一次）。
  if (typeof closeReportGate === 'function') closeReportGate();
  const lk = document.getElementById('login-key');
  if (lk) lk.textContent = identityToken || '';
}

// 无活角色 → 显示"睁眼"创建遮罩
function showCreate(/* deceased */) {
  // TODO 后续接入场 CG 背景与图标动画
  els.loginOverlay.classList.add('hidden');
  els.createOverlay.classList.remove('hidden');
  // 【密钥 / 身份 id 流程】走到创建遮罩 = 这个身份没有活角色 ⇒ 本机残留的 mud_player_id
  //   一定是陈旧的（上一个身份 / 上一条命留下的）。不清掉的话，"睁眼入世"会把它带给服务端，
  //   旧角色会劫持新建流程、新身份永远绑不上。清干净，让服务端按令牌新建并 bindCharacter。
  if (playerId) { playerId = null; try { localStorage.removeItem('mud_player_id'); } catch (e) {} }
  els.createError.hidden = true;
  const ck = document.getElementById('create-key');
  if (ck) ck.textContent = identityToken || '';
}

// 折叠区：列出逝者"往哪边去了"
// 【死了白死】服务端下发的名单是**白名单**（name / role / lostAt / diedAt）——
//   里面**没有**死因、也没有凶手，所以这里也拼不出来。别"顺手"去读 d.epitaph / d.cause。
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
    const line = d.lostAt ? `往${esc(d.lostAt)}去了，再没回来。` : '长眠于荒原，再没回到火堆旁。';
    div.innerHTML = `<span class="d-name">${esc(d.name)}</span>（${esc(roleName(d.role))}）<br/>${line}${died}`;
    box.appendChild(div);
  }
}

// ============ 玩家层 · 记事簿（报告 §四）============
// ★ 可见性门禁**只在服务端**（"此刻有没有玩家正在操控的在线活角色"）。
//   前端**不做**第二次判断——两处判据迟早漂开，而且是"能看/不能看"这种安全相关的分叉。
//   前端只负责把服务端回来的 lines / message / error 画出来。
// ★ 薄子里的字一律 `textContent` 落 DOM，**绝不用 innerHTML**：那是玩家的自由输入。
// ★ 它不产生任何世界影响（不占物资、不计工时、不出现在「观察」里），只本人可见。
let notebookAskClear = false;   // 二次确认：第一次点「擦掉」只警告，带了「确定」那次才真清

function sendNotebook(text) {
  if (!socket) return;
  socket.emit('notebook:cmd', { token: identityToken, text });
}

function openNotebook() {
  notebookAskClear = false;
  els.notebookError.hidden = true;
  els.notebookOverlay.classList.remove('hidden');
  sendNotebook('记事簿');
}

function closeNotebook() {
  els.notebookOverlay.classList.add('hidden');
  els.notebookError.hidden = true;
  notebookAskClear = false;
}

function renderNotebook(res) {
  const box = els.notebookList;
  box.innerHTML = '';
  const lines = res.lines || [];
  if (lines.length) {
    for (const l of lines) {
      const row = document.createElement('div');
      row.className = 'notebook-item';
      const no = document.createElement('span');
      no.className = 'nb-no';
      no.textContent = l.no + '.';
      const tx = document.createElement('span');
      tx.className = 'nb-text';
      tx.textContent = l.text;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'nb-del';
      del.textContent = '划掉';
      del.addEventListener('click', () => sendNotebook('划掉 ' + l.no));
      row.append(no, tx, del);
      box.appendChild(row);
    }
  } else if (res.ok) {
    // ⚠️ **只有"确实看得到、确实是空的"才说空**。
    //    被门禁拒答时（角色还在线）若也走这里，玩家会读到"薄子上还什么都没有"——
    //    那等于告诉他"你的笔记没了"，而真相只是"现在不给看"。锁与空必须分开说。
    const p = document.createElement('p');
    p.className = 'notebook-empty';
    p.textContent = res.message || '薄子上还什么都没有。';
    box.appendChild(p);
  }
  els.notebookLegend.textContent = res.legend || '';
  if (res.ok) {
    els.notebookSub.textContent = res.message || '';
    els.notebookError.hidden = true;
  } else {
    els.notebookSub.textContent = '';
    els.notebookError.textContent = res.error || '';
    els.notebookError.hidden = false;
  }
}

els.btnNotebook?.addEventListener('click', openNotebook);
els.drawerNotebookBtn?.addEventListener('click', () => { closeDrawer(); openNotebook(); });
els.notebookClose?.addEventListener('click', closeNotebook);
els.notebookAdd?.addEventListener('click', () => {
  const v = (els.notebookInput.value || '').trim();
  if (!v) return;
  sendNotebook('记 ' + v);
  els.notebookInput.value = '';
});
els.notebookInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); els.notebookAdd?.click(); }
});
// 「擦掉」两步：第一次只警告（服务端回 needConfirm），第二次才真清
els.notebookClear?.addEventListener('click', () => {
  sendNotebook(notebookAskClear ? '擦掉 确定' : '擦掉');
  notebookAskClear = true;
});

// ============ 工作室 · 独立页（client/workshop.html，统一走 REST /api/workshop/*）============
// ★ B 方案双入口：PC 大屏可开第二个 web（独立页）一边游戏一边查；手机/平板单窗口时，
//   点本按钮打开同一张独立页（_blank 新标签）。独立页自带返回荒原链接。
// ★ 数据通道唯一 = REST /api/workshop/*（曾并存的 socket studio:open 已废弃）。
let studioData = null;
let studioTab = 'knowledge';

function openStudio() {
  // 独立页为主入口：新标签打开（PC 双开）；窄屏同标签切换也在独立页完成。
  window.open('/workshop', '_blank');
}
function closeStudio() {
  // 弹层形态已让位于独立页；此函数保留占位，不再弹出内嵌面板。
  studioData = null;
}
function switchStudioTab(tab) {
  studioTab = tab;
  els.studioTabs?.querySelectorAll('.studio-tab').forEach(b =>
    b.classList.toggle('active', b.dataset.studioTab === tab));
  renderStudio();
}
function el(tag, cls, text) {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  if (text != null) d.textContent = text;
  return d;
}

function renderStudio() {
  const box = els.studioBody;
  box.textContent = '';
  if (!studioData) return;
  if (studioTab === 'knowledge') renderStudioKnowledge(box, studioData.knowledge || {});
  else if (studioTab === 'report') renderStudioReport(box, studioData.report || {});
  else renderStudioResearch(box, studioData.research || {});
}

function renderStudioKnowledge(box, k) {
  box.append(el('h4', 'studio-group', '物种档案'));
  for (const s of (k.species || [])) {
    const card = el('div', 'studio-card');
    card.append(el('div', 'studio-card-head', s.name));
    card.append(el('div', 'studio-card-line', `行止：${s.density} · 威胁：${s.danger}`));
    card.append(el('div', 'studio-card-body', s.habit));
    card.append(el('div', 'studio-card-foot', `猎法：${s.hunt}　可得：${(s.loot || []).join('、')}`));
    box.append(card);
  }

  box.append(el('h4', 'studio-group', '地形带'));
  for (const b of (k.bands || [])) {
    const card = el('div', 'studio-card');
    card.append(el('div', 'studio-card-head', b.name));
    card.append(el('div', 'studio-card-line', b.veg));
    card.append(el('div', 'studio-card-body', `${b.detail}。${b.slope}。`));
    box.append(card);
  }

  box.append(el('h4', 'studio-group', '技能一览'));
  for (const s of (k.skills || [])) {
    const card = el('div', 'studio-card');
    card.append(el('div', 'studio-card-head', s.name + (s.needsTeaching ? '（需面授）' : '（学问）')));
    card.append(el('div', 'studio-card-body', s.note));
    box.append(card);
  }

  box.append(el('h4', 'studio-group', '荒原里的理'));
  for (const p of (k.physics || [])) {
    const card = el('div', 'studio-card studio-card-physics');
    card.append(el('div', 'studio-card-head', p.title));
    card.append(el('div', 'studio-card-body', p.body));
    box.append(card);
  }
}

function renderStudioReport(box, r) {
  box.append(el('h4', 'studio-group', '生存报告'));
  if (!r.present) {
    box.append(el('p', 'studio-empty', r.note || '你还没有留下任何记录。'));
    return;
  }
  const card = el('div', 'studio-card');
  card.append(el('div', 'studio-card-head', r.title || '这一趟 · 交代'));
  for (const line of (r.lines || [])) card.append(el('div', 'studio-card-line', line));
  box.append(card);
  box.append(el('p', 'studio-empty', '行动记录：当日的亲手与托管动静，随这张交代一并刻下了。'));
}

function renderStudioResearch(box, rs) {
  box.append(el('h4', 'studio-group', '私门手艺'));
  const skills = rs.skills || [];
  if (!skills.length) {
    box.append(el('p', 'studio-empty', '你还没有研究出任何私门手艺——在荒原上用「研究 <做法>」试试。'));
  }
  for (const s of skills) {
    const card = el('div', 'studio-card');
    card.append(el('div', 'studio-card-head', s.name));
    card.append(el('div', 'studio-card-body', s.desc));
    card.append(el('div', 'studio-card-line', `用料：${(s.materials || []).join('、')}`));
    card.append(el('div', 'studio-card-line', `工序：${(s.stages || []).join(' → ')}`));
    if (s.boostText) card.append(el('div', 'studio-card-line', `好处：${s.boostText}`));
    card.append(el('div', 'studio-card-line', `手头：${s.made}；${s.taught}。`));
    box.append(card);
  }
  box.append(el('h4', 'studio-group', '试错的火候'));
  box.append(el('p', 'studio-empty', rs.trialsText || ''));
  box.append(el('p', 'studio-empty', rs.gatheredText || ''));
}

els.btnStudio?.addEventListener('click', openStudio);
els.studioClose?.addEventListener('click', closeStudio);
els.studioOverlay?.addEventListener('click', (e) => { if (e.target === els.studioOverlay) closeStudio(); });
els.studioTabs?.addEventListener('click', (e) => {
  const btn = e.target.closest('.studio-tab');
  if (btn && studioData) switchStudioTab(btn.dataset.studioTab);
});
// 知识中心独立页：新标签打开（纯只读 REST，不建 Socket、不 enterWorld，游戏连接不受影响）
els.btnWorkshop?.addEventListener('click', () => window.open('/workshop.html', '_blank'));

// ============ 这一趟 · 交代（主动下线「托付族里」+ 「报告」回看）============
// ★ 内容一律 `textContent` 落 DOM（**不用 innerHTML**）：交代里夹着玩家自己输入过的原话。
// ★ 这里**不做**任何"该不该显示"的判断——服务端发来什么就画什么。
function renderSessionReport(p) {
  if (!p) return;
  const lines = p.lines || [];
  if (p.mode === 'left') {
    // 歇下：盖住屏幕的卡片（此时角色已离线，终端上的指令基本都不受理了）
    els.restTitle.textContent = p.title || '托付族里 · 这一趟';
    els.restLines.textContent = '';
    const rows = lines.length ? lines : (p.note ? [p.note] : []);
    for (const l of rows) {
      const d = document.createElement('div');
      d.className = 'rest-line';
      d.textContent = l;
      els.restLines.appendChild(d);
    }
    els.restOverlay.classList.remove('hidden');
    return;
  }
  // 回看：落在终端里的一栏（在线离线都能敲「报告」）
  if (!lines.length) {
    termAdd(`<div class="report-card"><div class="report-note">${esc(p.note || '还没有可看的交代。')}</div></div>`, 'report');
    return;
  }
  const body = lines.map(l => `<div class="report-line">${esc(l)}</div>`).join('');
  termAdd(`<div class="report-card"><div class="report-title">${esc(p.title || '这一趟 · 交代')}</div>${body}</div>`, 'report');
}

// 回到荒原：让这个（已经歇下的）角色重新接管身体。与登录页的「回到荒原」是同一条路。
function resumeFromRest() {
  els.restOverlay.classList.add('hidden');
  if (!socket) return;
  if (!playerId) { termAdd('<span class="cmd-error">页面状态丢了——刷新一下再回来。</span>', 'error'); return; }
  socket.emit('player:enter', { playerId, token: identityToken }, (res) => {
    if (res && !res.ok) termAdd(`<span class="cmd-error">${esc(res.error || '回到荒原失败')}</span>`, 'error');
  });
}

els.restResume?.addEventListener('click', resumeFromRest);
els.restNotebook?.addEventListener('click', () => {
  els.restOverlay.classList.add('hidden');
  openNotebook();
});
els.restStay?.addEventListener('click', () => els.restOverlay.classList.add('hidden'));
// 关掉登录门禁遮罩。⚠️ 必须在模块作用域：#gate-next 点击处理器（下）与重连兜底都从这里调用；
//   曾因嵌在 socket 处理大函数内而模块层不可见，点「读完了」直接抛 ReferenceError，门禁永远关不掉。
function closeReportGate() {
  els.gateOverlay.classList.add('hidden');
  els.gateBody.innerHTML = '';
  gateWhich = null;
}

els.gateNext?.addEventListener('click', () => {
  if (!socket || !gateWhich) return;
  socket.emit('report:read', { which: gateWhich }, (res) => {
    if (res && res.ok && res.done) closeReportGate();
  });
});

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

// "睁眼入世"：创建新角色进世界（分工留到引导收尾再选；不再自起名字，改选头像+性别）
els.btnEnter.addEventListener('click', enterWorld);

// 称呼提议遮罩：提交 / 取消 / 回车提交
els.btnNamingPropose.addEventListener('click', proposeName);
els.btnNamingCancel.addEventListener('click', closeNaming);
els.namingInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') proposeName(); });

// 称呼认领 / 否认通知条
els.btnNameClaim.addEventListener('click', () => {
  if (!pendingProposal || !socket) return;
  socket.emit('name:claim', { fromId: pendingProposal.fromId, name: pendingProposal.name, accept: true }, () => {
    els.nameNotify.hidden = true;
    pendingProposal = null;
  });
});
els.btnNameDeny.addEventListener('click', () => {
  if (!pendingProposal || !socket) return;
  socket.emit('name:claim', { fromId: pendingProposal.fromId, name: pendingProposal.name, accept: false }, () => {
    els.nameNotify.hidden = true;
    pendingProposal = null;
  });
});

// ============ 密钥制登录（无账号、无找回：密钥即身份） ============
// 复制密钥
async function copyKey(codeId, btn) {
  const t = identityToken || '';
  if (!t) return;
  try {
    await navigator.clipboard.writeText(t);
    btn.textContent = '已抄下';
    setTimeout(() => { btn.textContent = '抄下'; }, 1800);
  } catch (e) {
    btn.textContent = '抄不了，请手动复制';
  }
}
// 凭密钥回来：只读探测（服务端 peekIdentity，不建号）——对得上才认领，对不上就明说。
function resumeByKey() {
  const box = document.getElementById('resume-key');
  const k = (box && box.value.trim()) || '';
  els.createError.hidden = true;
  if (!k) {
    els.createError.textContent = '把你存下的那串密钥贴进来。';
    els.createError.hidden = false;
    return;
  }
  socket.emit('identity:probe', { token: k }, (ack) => {
    if (!ack || !ack.exists) {
      els.createError.textContent = (ack && ack.message) || '这串密钥对不上任何已知身份——是不是记岔了？';
      els.createError.hidden = false;
      return;
    }
    identityToken = ack.token;
    localStorage.setItem('mud_identity_token', ack.token);
    if (box) box.value = '';
    claimIdentity(ack.token);
  });
}
document.getElementById('btn-copy-key')?.addEventListener('click', (e) => copyKey('#create-key', e.currentTarget));
document.getElementById('btn-copy-login-key')?.addEventListener('click', (e) => copyKey('#login-key', e.currentTarget));
document.getElementById('btn-resume-key')?.addEventListener('click', resumeByKey);
document.getElementById('resume-key')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') resumeByKey(); });
// 换身份 / 忘密钥：抹掉本机密钥（角色不删，但没有密钥就永远回不来了）
function forgetKey() {
  if (!confirm('把这串密钥从这台机器上抹掉？\n荒原只当没你这个人——角色还在，但没了密钥你就永远回不来了。')) return;
  try { localStorage.removeItem('mud_identity_token'); } catch (e) {}
  location.reload();
}
document.getElementById('btn-forget-key-login')?.addEventListener('click', forgetKey);
document.getElementById('btn-forget-key-create')?.addEventListener('click', forgetKey);
// 载入测试密钥（内部）：把服务端下发的固定密钥填进输入框并直接认领
document.getElementById('btn-load-test-key')?.addEventListener('click', () => {
  const tb = document.getElementById('btn-load-test-key');
  const k = (tb && tb.dataset.key) || '';
  const box = document.getElementById('resume-key');
  if (!k || !box) return;
  box.value = k;
  resumeByKey();
});
// "定下活计"：引导收尾 / 转职 时选定分工
els.btnChooseRole.addEventListener('click', chooseRole);
[...document.querySelectorAll('input[name="choose-role"]')].forEach(r =>
  r.addEventListener('keydown', (e) => { if (e.key === 'Enter') chooseRole(); }));

function enterWorld() {
  // 收掉旧提示
  els.createError.hidden = true;
  if (els.createStatus) els.createStatus.hidden = true;
  // ① 先确认连接：socket 没连上就 emit，回调不会触发，按钮会"毫无反应"——这是测试时最常见的"没反应"
  if (!socket || !socket.connected) {
    if (socket && typeof socket.connect === 'function') {
      // 连接还在重连中：主动推一把，并提示用户等绿灯
      socket.connect();
      if (els.createStatus) {
        els.createStatus.textContent = '还没连上荒原——正在重新接通，等顶上那盏灯变绿（已连接）再睁眼；若一直不亮，刷新页面重试。';
        els.createStatus.hidden = false;
      }
    } else if (els.createStatus) {
      els.createStatus.textContent = '还没连上荒原——等顶上那盏灯变绿（已连接）再睁眼；若一直不亮，刷新页面重试。';
      els.createStatus.hidden = false;
    } else {
      els.createError.textContent = '还没连上荒原，稍等片刻或刷新页面再试。';
      els.createError.hidden = false;
    }
    return;
  }
  // 创建角色不再输入名字：选头像 + 性别即可（名字由族人日后称呼）
  const avatarEl = document.querySelector('input[name="avatar"]:checked');
  const genderEl = document.querySelector('input[name="gender"]:checked');
  const avatar = avatarEl ? avatarEl.value : 'walker';
  const gender = genderEl ? genderEl.value : 'male';
  const payload = { token: identityToken, avatar, gender };
  if (playerId) payload.playerId = playerId;   // 重连/换身份回来时带上
  if (els.createStatus) {
    els.createStatus.textContent = '正在睁眼立契……';
    els.createStatus.hidden = false;
  }
  let settled = false;
  // ③ 兜底：若服务端迟迟不回（网络打绊），明确给提示，而不是静默
  const timer = setTimeout(function () {
    if (settled) return;
    if (els.createStatus) {
      els.createStatus.textContent = '荒原迟迟没有回音——网络可能打了个绊，再点一次「睁眼入世」试试，或刷新页面。';
      els.createStatus.hidden = false;
    }
  }, 8000);
  socket.emit('player:enter', payload, function (res) {
    settled = true;
    clearTimeout(timer);
    if (els.createStatus) els.createStatus.hidden = true;
    // ④ 回调拿到空（无确认）：也可能是连接中途掉了
    if (!res) {
      els.createError.textContent = '荒原没有回音（没拿到确认）——再点一次试试，或刷新页面。';
      els.createError.hidden = false;
      return;
    }
    if (!res.ok) {
      els.createError.textContent = res.error || '进入失败';
      els.createError.hidden = false;
      return;
    }
    // 成功：服务端会推 player:you，前端自动收起遮罩、切进荒原（见 socket.on('player:you')）
  });
}

// 选定 / 转换分工（P4）
function chooseRole() {
  const roleEl = document.querySelector('input[name="choose-role"]:checked');
  const role = roleEl ? roleEl.value : 'member';
  els.roleError.hidden = true;
  socket.emit('player:chooseRole', { role }, (res) => {
    if (res && res.ok) {
      els.roleOverlay.classList.add('hidden');
      if (me) { me.role = res.role; me.roleChosen = true; }
      termAdd(`族中长者点了点头——你定下了自己的活计：${esc(roleName(res.role))}。往后荒原上的事，便照这个份子来。`, 'system');
    } else {
      els.roleError.textContent = (res && res.error) || '没能定下分工';
      els.roleError.hidden = false;
    }
  });
}

// ============ 指令 ============
// 「回到荒原」是一条**客户端指令**（不是服务端世界指令）：歇下之后这个角色已经离线，
//   世界层只会回一句"他已经歇下了"。所以它在这里被截住，改走 `player:enter` 那条回归路径。
//   ⇒ 玩家有两条路回荒原：歇下卡片上的按钮，或者直接敲这四个字。
const REST_CMDS = ['回到荒原', '回荒原', '重返荒原'];
function sendCommand(text) {
  const t = (text ?? els.commandText.value).trim();
  if (!t || !socket) return;
  // ⚠️ 新手引导白名单守卫：不在 allowedCommands 里的命令打回（打字机反馈）
  if (typeof TutorialUI !== 'undefined' && !TutorialUI.guardCommand(t)) {
    els.commandText.value = '';
    return;
  }
  termAdd(`<span class="cmd-echo">${esc(t)}</span>`, 'echo');
  if (REST_CMDS.includes(t)) {
    els.commandText.value = '';
    resumeFromRest();
    return;
  }
  socket.emit('player:command', { text: t }, (res) => {
    if (res && !res.ok) {
      termAdd(`<span class="cmd-error">${esc(res.error || '指令无效')}</span>`, 'error');
    } else if (res && res.ok) {
      // 成功即时反馈——根据 action 给简短确认，叙事细节稍后由 world:report 推送
      const action = res.action || '';
      const notice = res.notice ? esc(res.notice) : '';
      if (action === 'move') {
        termAdd(`<span class="cmd-ok">好，你往前行了一段。</span>`, 'system');
      } else if (action === 'task_started') {
        const bt = res.task && res.task.bearingText ? esc(res.task.bearingText) : '';
        termAdd(`<span class="cmd-ok">好，${bt ? ('你' + bt + '。') : '你踏上了一段路。'}</span>`, 'system');
      } else if (action === 'gaze') {
        termAdd(`<span class="cmd-ok">你转了转视线。</span>`, 'system');
      } else if (action === 'scout' || action === 'observe') {
        termAdd(`<span class="cmd-ok">好。</span>`, 'system');
      } else if (action === 'help') {
        termAdd(`<span class="cmd-ok">好。</span>`, 'system');
      } else {
        termAdd(`<span class="cmd-ok">好。</span>`, 'system');
      }
      // 文本卡渲染：scout 卡（title + lines）/ gaze 卡（title + lines）
      if (res.title) termAdd(`<span class="term-title">${esc(res.title)}</span>`, 'system');
      if (res.lines && res.lines.length) {
        for (const l of res.lines) termAdd(`<span class="term-card-line">${esc(l)}</span>`, 'narr');
      }
      if (notice) termAdd(`<span class="cmd-narr">${notice}</span>`, 'narr');
      // ack 里直接带 report 时（少数指令 world.command 直接返回），也渲染
      if (res.report && !res._suppressReport) {
        renderReport(res.report);
        if (res.report.life) updateLife(res.report.life);
      }
      // ack 里直接带 player 状态时（move/gaze 等），同步客户端坐标朝向
      if (res.player) me = { ...me, ...res.player };
    }
  });
  els.commandText.value = '';
}
els.btnCommand.addEventListener('click', () => sendCommand());
els.commandText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); sendCommand(); }
});

// 快捷指令（"说…"只填入输入框，等玩家补充内容）
// ⚠️ 这里的判据写**指令名**而不是带空格的字面量：index.html 里的 data-cmd 一旦多敲/少敲一个空格就会失配，
//    之前正是硬编码 '说 ' 才两处各写一遍、改一处漏一处（v0.7.14 前端审计 E 项）。
const FILL_ONLY_CMDS = ['说'];   // 点了只把「指令 + 空格」填进输入框，不直接发送
function runQuickCmd(btn) {
  const cmd = String(btn.dataset.cmd || '').trim();
  if (!cmd) return;
  if (FILL_ONLY_CMDS.includes(cmd)) {
    els.commandText.value = cmd + ' ';
    els.commandText.focus();
    return;
  }
  sendCommand(cmd);
}
document.querySelectorAll('.quick-commands button[data-cmd]').forEach(btn => {
  btn.addEventListener('click', () => runQuickCmd(btn));
});

// ============ 象群情绪 ============
// 象群情绪随狩猎压力变化，只拉一次会让它一整天停在"平静"，故每分钟刷新
function refreshEcology() {
  fetch(API_BASE + '/api/ecology').then(r => r.json()).then(d => {
    if (d.ok && d.ecology) {
      ecologyMood = d.ecology.moodName || '平静';
      els.ecologyMood.textContent = ecologyMood;
    }
  }).catch(() => {});
}
refreshEcology();
setInterval(refreshEcology, 60000);

// ============ 设备适配：phone / tablet / desktop 三档各一套布局 ============
function setupLayout() {
  const isMobile = () => window.MUDDevice ? window.MUDDevice.isPhone() : window.innerWidth <= 768;
  const sloganBar = $('slogan-bar');
  const sloganToggle = $('slogan-toggle');
  const tabBar = $('tab-bar');
  const drawerMask = $('drawer-mask');
  const moreDrawer = $('more-drawer');
  const drawerCmds = $('drawer-cmds');
  const quickRows = document.querySelectorAll('.quick-commands');
  const logBtn = $('log-btn');
  const drawerLogBtn = $('drawer-log-btn');

  // 被搬走的按钮要记住原位置：否则手机→桌面 resize 后，那几个按钮永远消失在打不开的抽屉里
  const movedNodes = [];

  // 分离 quick-commands：第一行保留在主界面，第二行移到抽屉
  function separateQuickCmds() {
    if (!isMobile() || movedNodes.length) return;
    // 手机端第二行（方向行走 + 说）全移到抽屉
    const row2 = quickRows[1];
    if (row2) {
      row2.querySelectorAll('button').forEach(btn => {
        // 抽屉用事件委托，所以放**克隆**进去即可——搬真身会被委托 + 原监听各触发一次
        drawerCmds.appendChild(btn.cloneNode(true));
        movedNodes.push({ node: btn, parent: row2, next: btn.nextSibling });
        btn.remove();
      });
      row2.hidden = true;   // 空行藏起来，还原时再显示
    }
    // 第一行的"帮助"与抽屉里重复，撤掉（但记住位置以便还原）
    const helpBtn = quickRows[0]?.querySelector('button[data-cmd="帮助"]');
    if (helpBtn) {
      movedNodes.push({ node: helpBtn, parent: quickRows[0], next: helpBtn.nextSibling });
      helpBtn.remove();
    }
  }

  function restoreQuickCmds() {
    while (movedNodes.length) {
      const { node, parent, next } = movedNodes.pop();
      if (next && next.parentNode === parent) parent.insertBefore(node, next);
      else parent.appendChild(node);
    }
    if (drawerCmds) drawerCmds.innerHTML = '';
    if (quickRows[1]) quickRows[1].hidden = false;
  }

  // 三档布局（device.js 判定：粗指针 + 视口宽 + UA 交叉，iPad 不会被误判成桌面）
  function applyDeviceLayout() {
    if (window.MUDDevice) window.MUDDevice.apply();  // 先更新内部状态
    // ⚠️ MUDDevice.apply() 的返回值是 detect() 结果（isPhone 是布尔值），
    //    不能拿来当函数调用。真正的 isPhone()/isTablet()/isDesktop() 在 MUDDevice 自身上。
    const d = window.MUDDevice || { isPhone: isMobile, isTablet: () => false, isDesktop: () => !isMobile() };
    if (d.isPhone()) {
      // 手机：单栏 + 底部 tab + 抽屉，指令折进抽屉
      sloganToggle.hidden = false;
      tabBar.hidden = false;
      els.sidePanel.hidden = true;
      separateQuickCmds();
    } else if (d.isTablet()) {
      // 平板：触摸优先（保留 tab bar），但空间够，指令不必折叠
      sloganToggle.hidden = false;
      tabBar.hidden = false;
      els.sidePanel.hidden = true;
      restoreQuickCmds();
    } else {
      // 桌面：双栏 + 常驻侧栏（同行族人 / 常用指令 / 快捷键），不要 tab bar
      sloganToggle.hidden = true;
      tabBar.hidden = true;
      restoreQuickCmds();
      els.sidePanel.hidden = false;
      renderSideCmds();
    }
  }

  // slogan toggle 点击
  sloganToggle?.addEventListener('click', () => {
    sloganBar.classList.toggle('mobile-open');
    sloganToggle.classList.toggle('open');
  });

  // tab bar 切换
  tabBar?.querySelectorAll('.tab-item').forEach(item => {
    item.addEventListener('click', () => {
      const tab = item.dataset.tab;
      tabBar.querySelectorAll('.tab-item').forEach(t => t.classList.remove('tab-active'));
      item.classList.add('tab-active');
      if (tab === 'map') {
        // 打开地图 overlay
        if (els.mapOverlay) els.mapOverlay.hidden = false;
        tabBar.querySelector('[data-tab="terminal"]')?.classList.add('tab-active');
        item.classList.remove('tab-active'); // 切回记事为 active
      } else if (tab === 'more') {
        openDrawer();
        tabBar.querySelector('[data-tab="terminal"]')?.classList.add('tab-active');
        item.classList.remove('tab-active');
      }
      // terminal tab 什么都不用做，就是主界面
    });
  });

  // 打开抽屉
  function openDrawer() {
    drawerMask.hidden = false;
    moreDrawer.hidden = false;
  }
  function closeDrawer() {
    drawerMask.hidden = true;
    moreDrawer.hidden = true;
  }
  drawerMask?.addEventListener('click', closeDrawer);
  // 抽屉里的按钮（动态绑定）
  drawerCmds?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cmd]');
    if (!btn) return;
    runQuickCmd(btn);
    closeDrawer();
  });
  // 抽屉里"其它"的帮助/下载
  moreDrawer?.querySelector('.drawer-btn[data-cmd="帮助"]')?.addEventListener('click', () => {
    sendCommand('帮助');
    closeDrawer();
  });
  drawerLogBtn?.addEventListener('click', () => {
    logBtn?.click();
    closeDrawer();
  });

  // 横竖屏 / 缩放：只有"档位真的变了"才重排（device.js 已做防抖，
  // 避免手机软键盘弹出触发 resize 把页面抖一遍）
  if (window.MUDDevice) window.MUDDevice.onChange(applyDeviceLayout);

  applyDeviceLayout();
}

// 桌面侧栏：常用指令（手机端这些在抽屉里）
const SIDE_CMDS = ['观察', '记录', '采集', '饮水', '捕鱼', '搜索', '生命状态', '帮助'];
let sideCmdsBuilt = false;
function renderSideCmds() {
  if (!els.sideCmds || sideCmdsBuilt) return;
  els.sideCmds.innerHTML = '';
  for (const c of SIDE_CMDS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'side-cmd';
    b.textContent = c;
    b.dataset.cmd = c;              // 与快捷指令同一套匹配口径（键位角标 / 上下文高亮都靠它）
    b.addEventListener('click', () => sendCommand(c));
    els.sideCmds.appendChild(b);
  }
  sideCmdsBuilt = true;
}

// 桌面侧栏：同行族人（手机端只有底部"同行 N 人"计数）
function renderSideRoster(list) {
  if (!els.sideRoster || els.sidePanel.hidden) return;
  const others = list.filter(p => !me || p.id !== me.id);
  if (!others.length) {
    els.sideRoster.innerHTML = '<li class="side-empty">荒原上只有风声。</li>';
    return;
  }
  els.sideRoster.innerHTML = '';
  for (const p of others) {
    const li = document.createElement('li');
    li.className = 'side-roster-item' + (p.online ? '' : ' offline');
    const displayName = p.claimedName || p.name || '无名族人';
    li.innerHTML = `<span class="sr-dot"></span>`
      + `<span class="sr-avatar">${avatarEmoji(p.avatar)}</span>`
      + `<span class="sr-name">${esc(displayName)}</span>`
      + `<span class="sr-role">${esc(roleName(p.role))}</span>`
      + `<span class="sr-state">${p.online ? '在荒原上' : '洞中托管'}</span>`;
    els.sideRoster.appendChild(li);
  }
}

// ============ 快捷键 / 手柄（client/keys.js）============
// 只在**有实体键盘**的设备上露出：PC 默认开；手机 / 平板靠"输入框外敲了物理键"的证据翻开，
// 玩家也可在键位面板里手动强制开启。
function handleKeyAction(a) {
  if (a.cmd) { sendCommand(a.cmd); return; }
  if (a.fill) { els.commandText.value = a.fill; els.commandText.focus(); return; }
  switch (a.ui) {
    case 'map': openMap(); break;
    // case 'mapMe': if (els.mapOverlay.hidden) openMap(); else { camera.focusOnMe(); drawMapWithCamera(); } break; // 老地图已屏蔽
    // case 'mapAll': if (els.mapOverlay.hidden) openMap(); else { camera.focusAll(); drawMapWithCamera(); } break; // 老地图已屏蔽
    case 'close':
      if (!els.mapOverlay.hidden) closeMap();
      else if (!els.logOverlay.classList.contains('hidden')) closeLogModal();
      break;
    case 'focus': els.commandText.focus(); break;
    case 'clear': els.commandText.value = ''; els.commandText.focus(); break;
    case 'keys': if (window.MUDKeys) window.MUDKeys.openPanel(); break;
  }
}

// 快捷指令按钮上贴键位角标（键位由玩家自定，所以只能运行时渲染，不能写死在 HTML 里）
function renderQuickKeycaps() {
  if (!window.MUDKeys) return;
  const show = window.MUDDevice ? window.MUDDevice.hasKeyboard() : true;
  document.querySelectorAll('.quick-commands button[data-cmd], #side-cmds .side-cmd').forEach(btn => {
    const old = btn.querySelector('.keycap');
    if (old) old.remove();
    const cmd = btn.dataset.cmd;
    const act = window.MUDKeys.ACTIONS.find(a => a.cmd === cmd || a.fill === cmd);
    if (!act || !show) return;
    const label = window.MUDKeys.labelFor(act.id);
    if (!label) return;
    const k = document.createElement('kbd');
    k.className = 'keycap';
    k.textContent = label;
    btn.appendChild(k);
  });
}

// 上下文高亮：把"靠近浆果丛可以采集"这类引导做成**看得见的按钮**，而不是写死在文案里的按键。
// 键位由玩家自定，所以这里只高亮按钮 + 亮出它当前的键位角标，不提任何具体键名。
const CONTEXT_RULES = [
  { act: 'gather', kw: ['浆果', '野果', '熟得正好', '灌木'] },
  { act: 'drink', kw: ['泉', '水洼', '水面', '溪', '河'] },
  { act: 'fish', kw: ['鱼汛', '鱼'] },
  { act: 'search', kw: ['枯枝', '燧石', '卵石'] },
  { act: 'record', kw: ['未曾记下', '还没记'] }
];
function markContextActions(report) {
  if (!window.MUDKeys) return;
  const tac = (((report && report.tactical) || []).join('|') + '|' + ((report && report.survival) || []).join('|'));
  const hot = new Set();
  for (const r of CONTEXT_RULES) if (r.kw.some(k => tac.indexOf(k) >= 0)) hot.add(r.act);
  document.querySelectorAll('.quick-commands button[data-cmd], #side-cmds .side-cmd').forEach(btn => {
    const cmd = btn.dataset.cmd;
    if (!cmd) return;
    const act = window.MUDKeys.ACTIONS.find(a => a.cmd === cmd || a.fill === cmd);
    btn.classList.toggle('ctx-hot', !!(act && hot.has(act.id)));
  });
}

// 键位入口的可见性 + 文案（键位可变，所以连按钮文字都要跟着改）
function syncKeysUi() {
  if (!window.MUDKeys) return;
  const has = window.MUDDevice ? window.MUDDevice.hasKeyboard() : true;
  const keysLabel = window.MUDKeys.labelFor('keys') || '';
  if (els.sideKeysBtn) {
    els.sideKeysBtn.textContent = '键位设置' + (keysLabel ? '（' + keysLabel + '）' : '');
    els.sideKeysBtn.onclick = () => window.MUDKeys.openPanel();
  }
  if (els.drawerKeysBtn) {
    els.drawerKeysBtn.hidden = !has;
    els.drawerKeysBtn.onclick = () => {
      window.MUDKeys.openPanel();
      const d = $('more-drawer'), m = $('drawer-mask');
      if (d) d.hidden = true;
      if (m) m.hidden = true;
    };
  }
  renderQuickKeycaps();
}

function initKeys() {
  if (!window.MUDKeys) return;
  window.MUDKeys.init({ onAction: handleKeyAction });
  if (window.MUDDevice) {
    window.MUDDevice.onKeyboardDetected = () => { syncKeysUi(); if (window.MUDKeys) window.MUDKeys.toast('检测到实体键盘，已启用快捷键'); };
  }
  syncKeysUi();
}

// 启动
setupLayout();
initKeys();
if (typeof SceneEngine !== 'undefined') {
  SceneEngine.init();
  // 浮动按钮：回到自己 / 切换活景显示
  document.getElementById('scene-reset')?.addEventListener('click', () => SceneEngine.resetCamera());
  document.getElementById('scene-toggle-engine')?.addEventListener('click', () => {
    const c = document.getElementById('scene-canvas-container');
    if (!c) return;
    if (c.hidden) { c.hidden = false; SceneEngine.resume(); }
    else { c.hidden = true; SceneEngine.pause(); }
  });
  // 地图大页展开时暂停活景（避免双 Canvas 渲染）
  document.addEventListener('map:open', () => SceneEngine.pause());
  document.addEventListener('map:close', () => SceneEngine.resume());

  // 两套地图风格切换按钮：实用风（默认）↔ 藏宝图风
  const mapStyleToggle = document.getElementById('btn-map-style-toggle');
  const mapHolder = document.getElementById('map-canvas-holder');
  if (mapStyleToggle && mapHolder) {
    const STORAGE_KEY = 'mud.mapStyle';
    const saved = localStorage.getItem(STORAGE_KEY);
    let treasureMode = saved === 'treasure';
    const applyMapStyle = () => {
      mapHolder.classList.toggle('treasure-mode', treasureMode);
      mapStyleToggle.textContent = treasureMode ? '🗺' : '📜';  // 🗺=实用 / 📜=藏宝图
      mapStyleToggle.title = treasureMode ? '切回实用地图' : '切到藏宝图风';
      localStorage.setItem(STORAGE_KEY, treasureMode ? 'treasure' : 'plain');
    };
    applyMapStyle();
    mapStyleToggle.addEventListener('click', () => {
      treasureMode = !treasureMode;
      applyMapStyle();
    });
  }
}
if (typeof connLog === 'function') connLog('app.js 已加载，准备连接（若此行都没有，说明脚本未执行到末尾，可能是旧缓存）。');
connect();

