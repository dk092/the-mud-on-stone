/**
 * 私有地图编辑器 — 玩家自己画的羊皮纸地图
 *
 * 设计：
 *   · 打开时渲染 player.marks 三层数据
 *     confirmed  — 探索时自动解锁的已知点（小灰点）
 *     path       — 足迹轨迹（虚线）
 *     playerNotes — 玩家手动放置的标记（图标+名字+备注）
 *   · Canvas 交互：点击放标记 / 拖拽平移 / 滚轮缩放
 *   · 标记对话框：名字 + 备注 + 图标选择
 *   · 数据存 player.marks.playerNotes，通过 socket.emit('player:mapNote') 持久化
 *
 * 坐标系：沿用世界坐标（0~2400, 0~1488），与老地图共享同一 camera 对象
 * 但渲染内容完全不同——空白羊皮纸底 + 玩家数据
 */
(function (global) {
  'use strict';

  // —— 图标枚举：每种一个 Unicode 字符 + 颜色 ——
  const SYMBOLS = [
    { key: 'home',      char: '🏠', color: '#D9A441', label: '家' },
    { key: 'landmark',  char: '⛰',  color: '#C4B898', label: '地标' },
    { key: 'spring',    char: '💧', color: '#7EC8E3', label: '泉' },
    { key: 'berry',     char: '🫐', color: '#8B4513', label: '浆果' },
    { key: 'flint',     char: '🪨', color: '#888',    label: '燧石' },
    { key: 'wood',      char: '🪵', color: '#A0522D', label: '枯木' },
    { key: 'fish',      char: '🐟', color: '#4F81BD', label: '鱼' },
    { key: 'danger',    char: '⚠',  color: '#C8763E', label: '危险' },
    { key: 'cave',      char: '🕳', color: '#6B4226', label: '洞' },
    { key: 'camp',      char: '🔥', color: '#E85D04', label: '火塘' },
    { key: 'route',     char: '→',  color: '#D9A441', label: '路径' },
    { key: 'note',      char: '✎',  color: '#B8A890', label: '备注' },
  ];

  // —— 编辑器状态 ——
  const state = {
    canvas: null,
    ctx: null,
    holder: null,
    camera: null,   // 复用老地图的 camera 对象（如果存在）
    dragging: false,
    dragStart: null,
    pendingClick: null,  // { worldX, worldY } 待弹窗
  };

  // —— 初始化 ——
  function init(canvas, holder, camera) {
    state.canvas = canvas;
    state.ctx = canvas.getContext('2d');
    state.holder = holder;
    state.camera = camera;

    // Canvas 点击（放标记）
    holder.addEventListener('click', onCanvasClick);
    holder.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', () => { state.dragging = false; });
    holder.addEventListener('mousemove', onMouseMove);
    holder.addEventListener('wheel', onWheel, { passive: false });

    // 手机
    let lastTouch = null;
    holder.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) lastTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
    }, { passive: true });
    holder.addEventListener('touchend', (e) => {
      if (lastTouch && Date.now() - lastTouch.t < 300) {
        const rect = holder.getBoundingClientRect();
        onCanvasClick({ clientX: lastTouch.x, clientY: lastTouch.y });
      }
      lastTouch = null;
    }, { passive: true });
  }

  // —— 坐标转换 ——
  function screenToWorld(sx, sy) {
    const rect = state.holder.getBoundingClientRect();
    const vx = sx - rect.left;
    const vy = sy - rect.top;
    return {
      x: (vx + state.camera.x * state.camera.scale) / state.camera.scale,
      y: (vy + state.camera.y * state.camera.scale) / state.camera.scale,
    };
  }

  // —— 交互 ——
  function onCanvasClick(e) {
    if (state.dragging) return;
    const w = screenToWorld(e.clientX, e.clientY);
    state.pendingClick = w;
    openNoteDialog(w.x, w.y);
  }
  function onMouseDown(e) {
    state.dragging = false;
    const rect = state.holder.getBoundingClientRect();
    state.dragStart = { x: e.clientX - rect.left, y: e.clientY - rect.top, cx: state.camera.x, cy: state.camera.y };
  }
  function onMouseMove(e) {
    if (!state.dragStart) return;
    const rect = state.holder.getBoundingClientRect();
    const dx = (e.clientX - rect.left) - state.dragStart.x;
    const dy = (e.clientY - rect.top) - state.dragStart.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) state.dragging = true;
    if (state.dragging) {
      state.camera.x = state.dragStart.cx - dx / state.camera.scale;
      state.camera.y = state.dragStart.cy - dy / state.camera.scale;
      render();
    }
  }
  function onWheel(e) {
    e.preventDefault();
    const rect = state.holder.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    state.camera.zoomAt(sx, sy, state.camera.scale * factor);
    render();
  }

  // —— 标记对话框 ——
  function openNoteDialog(worldX, worldY) {
    // 先检查：点击位置附近（15px）是否已有 playerNote
    const me = global.me;
    if (!me || !me.marks) return;
    const notes = me.marks.playerNotes || [];
    const existing = notes.find(n =>
      Math.abs(n.x - worldX) < 15 && Math.abs(n.y - worldY) < 15
    );

    const dlg = document.createElement('div');
    dlg.className = 'pm-dialog';
    dlg.innerHTML = `
      <div class="pm-dialog-body">
        <h3>${existing ? '编辑标记' : '新标记'}</h3>
        <label>名字：<input id="pm-note-name" maxlength="12" value="${existing ? existing.name : ''}" placeholder="三个字就够"></label>
        <label>备注：<input id="pm-note-text" maxlength="40" value="${existing ? (existing.note || '') : ''}" placeholder="记点什么"></label>
        <div class="pm-symbols">
          ${SYMBOLS.map(s => `<button type="button" class="pm-sym" data-key="${s.key}" ${existing && existing.symbol === s.key ? 'data-active="1"' : ''} title="${s.label}">${s.char}</button>`).join('')}
        </div>
        <div class="pm-dialog-actions">
          <button id="pm-del" type="button" ${existing ? '' : 'hidden'}>删掉</button>
          <button id="pm-cancel" type="button">取消</button>
          <button id="pm-save" type="button" class="primary">记下</button>
        </div>
      </div>
    `;
    document.body.appendChild(dlg);

    let chosenSymbol = existing ? (existing.symbol || 'note') : 'note';
    dlg.querySelectorAll('.pm-sym').forEach(btn => {
      btn.addEventListener('click', () => {
        dlg.querySelectorAll('.pm-sym').forEach(b => b.dataset.active = '');
        btn.dataset.active = '1';
        chosenSymbol = btn.dataset.key;
      });
    });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.remove(); });
    dlg.querySelector('#pm-cancel').onclick = () => dlg.remove();
    dlg.querySelector('#pm-del').onclick = () => {
      if (existing && global.socket) {
        global.socket.emit('player:mapNote', { action: 'delete', id: existing.id }, () => {
          dlg.remove();
          render();
        });
      }
    };
    dlg.querySelector('#pm-save').onclick = () => {
      const name = dlg.querySelector('#pm-note-name').value.trim();
      const note = dlg.querySelector('#pm-note-text').value.trim();
      if (!name) { dlg.querySelector('#pm-note-name').focus(); return; }
      if (!global.socket) { dlg.remove(); return; }
      const payload = {
        action: existing ? 'update' : 'add',
        x: Math.round(worldX), y: Math.round(worldY),
        name, note, symbol: chosenSymbol,
      };
      if (existing) payload.id = existing.id;
      global.socket.emit('player:mapNote', payload, (res) => {
        dlg.remove();
        if (res && res.ok) {
          // 本地同步
          if (!me.marks.playerNotes) me.marks.playerNotes = [];
          if (payload.action === 'add') {
            me.marks.playerNotes.push(res.note || { id: 'pn_' + Date.now(), ...payload });
          } else if (res.note) {
            const idx = me.marks.playerNotes.findIndex(n => n.id === res.note.id);
            if (idx >= 0) me.marks.playerNotes[idx] = res.note;
          } else if (payload.action === 'delete') {
            me.marks.playerNotes = me.marks.playerNotes.filter(n => n.id !== payload.id);
          }
          render();
        }
      });
    };
    // 默认选一个图标
    dlg.querySelector(`.pm-sym[data-key="${chosenSymbol}"]`)?.click();
  }

  // —— 渲染 ——
  function render() {
    if (state.canvas.hidden) return;
    const ctx = state.ctx;
    const me = global.me;
    if (!me || !me.marks) return;

    const w = state.canvas.width;
    const h = state.canvas.height;
    // 先清空——之前老地图渲染遗留的色块全清掉
    ctx.clearRect(0, 0, w, h);
    ctx.save();

    // 1. 羊皮纸底色
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#3a2f22');
    bg.addColorStop(0.5, '#4a3d2d');
    bg.addColorStop(1, '#2e261c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 2. 相机变换
    const cam = state.camera;
    ctx.setTransform(cam.scale, 0, 0, cam.scale, -cam.x * cam.scale, -cam.y * cam.scale);

    // 3. 世界边界（淡框）
    const WORLD_W = 2400, WORLD_H = 1488;
    ctx.strokeStyle = 'rgba(217,164,65,0.2)';
    ctx.lineWidth = 2 / cam.scale;
    ctx.strokeRect(0, 0, WORLD_W, WORLD_H);

    // 4. 足迹轨迹（虚线）
    const path = me.marks.path || [];
    if (path.length > 1) {
      ctx.strokeStyle = 'rgba(217,164,65,0.4)';
      ctx.lineWidth = 1.5 / cam.scale;
      ctx.setLineDash([6 / cam.scale, 4 / cam.scale]);
      ctx.beginPath();
      for (let i = 0; i < path.length; i++) {
        const p = path[i];
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 5. confirmed（探索时自动解锁的点 → 小灰点）
    const confirmed = me.marks.confirmed || [];
    for (const m of confirmed) {
      // 引导足迹类型（金色★ 大图标）—— 比普通 confirmed 更醒目
      if (m.type === 'tutorial') {
        ctx.save();
        // 金色光晕（带 age 衰减：超过1小时变淡）
        const age = Date.now() - (m.recordedAt || 0);
        const fresh = age < 3600000 ? 1 : Math.max(0.3, 1 - (age - 3600000) / 3600000);
        ctx.fillStyle = `rgba(255,200,60,${0.9 * fresh})`;
        ctx.beginPath();
        ctx.arc(m.x + 8, m.y + 8, 9 / cam.scale, 0, Math.PI * 2);
        ctx.fill();
        // 金色 ★ 字符
        ctx.font = `${12 / cam.scale}px system-ui`;
        ctx.fillStyle = `rgba(90,60,0,${fresh})`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('★', m.x + 8, m.y + 8);
        // 名字
        if (cam.scale > 0.4) {
          ctx.font = `${9 / cam.scale}px system-ui`;
          ctx.fillStyle = `rgba(255,220,130,${fresh})`;
          ctx.fillText(m.name, m.x + 8, m.y + 22 / cam.scale);
        }
        ctx.restore();
      } else if (m.type === 'tutorial_next') {
        // 下一步提示（橙色◇ 半透明 + 虚线框）
        ctx.save();
        ctx.setLineDash([3 / cam.scale, 2 / cam.scale]);
        ctx.strokeStyle = 'rgba(255,140,60,0.7)';
        ctx.lineWidth = 1.5 / cam.scale;
        ctx.beginPath();
        ctx.arc(m.x + 8, m.y + 8, 10 / cam.scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `${10 / cam.scale}px system-ui`;
        ctx.fillStyle = 'rgba(255,180,80,0.8)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('◇', m.x + 8, m.y + 8);
        if (cam.scale > 0.5) {
          ctx.font = `${9 / cam.scale}px system-ui`;
          ctx.fillStyle = 'rgba(255,180,80,0.8)';
          ctx.fillText(m.name, m.x + 8, m.y + 24 / cam.scale);
        }
        ctx.restore();
      } else {
        // 普通 confirmed → 小灰点
        ctx.fillStyle = 'rgba(180,168,144,0.5)';
        ctx.beginPath();
        ctx.arc(m.x + 8, m.y + 8, 4 / cam.scale, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5.5 战争迷雾：已探索区圆形遮罩 + 未探索区深色覆盖
    // 以 confirmed 点 + playerNote + 当前位置为中心画"已探索圈"，其余盖黑
    const knownCenters = [];
    for (const m of confirmed) knownCenters.push({ x: m.x + 8, y: m.y + 8 });
    const notes = me.marks.playerNotes || [];
    for (const n of notes) knownCenters.push({ x: n.x, y: n.y });
    if (typeof me.x === 'number') knownCenters.push({ x: me.x, y: me.y });
    if (knownCenters.length) {
      ctx.save();
      // 世界全黑覆盖
      ctx.fillStyle = 'rgba(0,0,0,0.75)';
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
      // 用"目标外合成"挖出已探索区
      ctx.globalCompositeOperation = 'destination-out';
      // 每个中心画一个渐变圆（中心全透 → 边缘渐暗），模拟视野衰减
      for (const c of knownCenters) {
        const R = 180; // 探索半径（px），= 观察约 900m 范围
        const grd = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, R);
        grd.addColorStop(0, 'rgba(0,0,0,1)');
        grd.addColorStop(0.6, 'rgba(0,0,0,0.7)');
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 6. playerNotes（玩家手动标记 → 图标 + 名字）
    const myNotes = me.marks.playerNotes || [];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const n of myNotes) {
      const sym = SYMBOLS.find(s => s.key === n.symbol) || SYMBOLS[11];
      // 背景圆
      ctx.fillStyle = 'rgba(74,61,45,0.85)';
      ctx.beginPath();
      ctx.arc(n.x, n.y, 14 / cam.scale, 0, Math.PI * 2);
      ctx.fill();
      // 图标
      ctx.font = `${14 / cam.scale}px system-ui`;
      ctx.fillStyle = sym.color;
      ctx.fillText(sym.char, n.x, n.y - 3 / cam.scale);
      // 名字
      if (cam.scale > 0.4) {
        ctx.font = `${10 / cam.scale}px system-ui`;
        ctx.fillStyle = '#C4B898';
        ctx.fillText(n.name, n.x, n.y + 11 / cam.scale);
      }
    }

    // 7. 玩家当前位置（三角箭头 → facing）
    if (typeof me.x === 'number') {
      const facingAng = ({ 'N': -Math.PI/2, 'NE': -Math.PI/4, 'E': 0, 'SE': Math.PI/4, 'S': Math.PI/2, 'SW': 3*Math.PI/4, 'W': Math.PI, 'NW': -3*Math.PI/4 })[me.facing] || -Math.PI/2;
      ctx.save();
      ctx.translate(me.x, me.y);
      ctx.rotate(facingAng);
      ctx.fillStyle = '#E8B860';
      ctx.beginPath();
      ctx.moveTo(0, -10 / cam.scale);
      ctx.lineTo(6 / cam.scale, 6 / cam.scale);
      ctx.lineTo(-6 / cam.scale, 6 / cam.scale);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#D9A441';
      ctx.lineWidth = 1.5 / cam.scale;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // 8. 标题 + 缩放提示（屏幕坐标）
    ctx.fillStyle = 'rgba(200,184,152,0.5)';
    ctx.font = '12px system-ui';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`心中地图 · 缩放 ${(cam.scale * 100).toFixed(0)}% · 点击放标记 / 拖拽平移 / 滚轮缩放`, 10, 10);
  }

  // —— 定时渲染（数据变化时自动刷新）——
  let renderTimer = null;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = null; render(); }, 50);
  }

  // —— 外部 API ——
  global.PlayerMap = {
    init,
    render,
    scheduleRender,
  };
})(window);
