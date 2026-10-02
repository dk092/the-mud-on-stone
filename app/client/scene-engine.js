/**
 * 活景主渲染引擎（v2 · 全屏 Canvas · 客户端重计算）
 *
 * ═══════════════════════════════════════════════════════════════
 * 【核心设计哲学：视觉是象征，不是复刻】
 * ═══════════════════════════════════════════════════════════════
 *  ✅ 唯一精确的东西：玩家坐标、shelter/homes/landmarks 位置
 *     —— 这些是服务端真值，必须准
 *  ⚠️ 模糊的东西：天气、时辰、空间距离感、粒子数量、overlay 浓淡
 *     —— 客户端自己算个大概，让人"感受到"就行
 *  🎨 纯装饰的东西：精灵帧动画、闪烁、抖动、火光、水波
 *     —— 不对应服务端任何状态变化，只为让画面"活"起来
 *
 *  用户端的地图和动画都是示意，不会实时跟用户互动。
 *  只有地图是准确的——这符合真实人的感受：
 *  你知道自己在地图上哪个位置，但风多大、天多冷、路有多远，都是模糊的。
 * ═══════════════════════════════════════════════════════════════
 *
 * 实现要点：
 *   - 零服务端新增事件：只消费 player:you / world:roster / world:report
 *   - 全屏 rAF 渲染（60fps），2.4GHz 手机 CPU 扛视觉计算
 *   - 服务端只发"真值数据"（纯数字坐标），不生任何视觉描述
 *   - 客户端做 lerp 插值消除 tick 跳帧（这是技术手段，不是游戏逻辑）
 *
 * 数据流：
 *   world:roster → 所有在线玩家坐标 x/y（真值）→ 客户端 lerp + 装饰帧
 *   player:you   → 自己的位置/朝向（真值）→ 相机跟随 + 装饰帧
 *   world:report → shelter / homes / marks 坐标（真值）→ 锚点
 */
(function () {
  'use strict';

  const WORLD_W = 2400;
  const WORLD_H = 1488;

  // ========== 模块状态 ==========
  let canvas = null, ctx = null, el = null;
  let active = false, rafId = null;

  // 世界数据快照
  const data = {
    me: null,             // player:you 最新值
    roster: [],           // world:roster 完整数组
    report: null,         // world:report 最新 payload
    fires: [],            // world:fires 完整数组（火堆/熏沟/熏房）
    lastTickAt: 0,        // 上次 world:roster / world:report 到达时间
    prevPos: new Map(),   // 实体上次 tick 位置 Map<key, {x,y}>
    frameIndex: 0,        // 动画帧计数器（每 80ms +1）
    terrainCache: null    // 程序化地形纹理（懒生成 + 缓存）
  };

  // 相机
  const camera = {
    x: 1200, y: 744,      // 中心世界坐标
    zoom: 1.0,
    panX: 0, panY: 0,     // 手动平移覆盖
    targetX: 1200, targetY: 744,
    lerpFactor: 0.08
  };

  // 粒子系统（雨雪）
  const particles = [];
  // 音波涟漪（动物主动发声的纯装饰动画——只让用户"看到"声音从哪来，不是真有声波）
  const ripples = [];
  function addSoundRipple(x, y, rangePx) {
    ripples.push({ x, y, rangePx, born: performance.now(), maxAge: 3000 });
  }
  function drawRipples() {
    if (!ripples.length) return;
    const now = performance.now();
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      const age = now - r.born;
      if (age > r.maxAge) { ripples.splice(i, 1); continue; }
      const t = age / r.maxAge;
      const curR = r.rangePx * (0.3 + t * 0.7);  // 从小到大扩散
      const alpha = (1 - t) * 0.3;                // 逐渐淡出
      const cx = camera.x * camera.zoom - canvas.width/2 + camera.panX + canvas.width/2 - (camera.x - r.x) * camera.zoom;
      const cy = camera.y * camera.zoom - canvas.height/2 + camera.panY + canvas.height/2 - (camera.y - r.y) * camera.zoom;
      // 裁剪视口外（服务端已在范围内广播，基本都能看见）
      ctx.strokeStyle = `rgba(200, 200, 220, ${alpha})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(r.x, r.y, curR, 0, Math.PI * 2);
      ctx.stroke();
      // 第二圈（稍小、稍亮）
      const t2 = Math.max(0, t - 0.15);
      if (t2 > 0) {
        ctx.strokeStyle = `rgba(220, 220, 240, ${(1 - t2) * 0.25})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.rangePx * (0.3 + t2 * 0.7), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  // ========== 初始化 ==========
  function init() {
    el = document.getElementById('scene-canvas-container');
    canvas = document.getElementById('scene-canvas');
    if (!canvas || !el) { console.warn('[SceneEngine] 容器不存在，跳过初始化'); return; }
    ctx = canvas.getContext('2d', { alpha: false });
    resize();
    window.addEventListener('resize', resize);
    // 相机控制
    el.addEventListener('wheel', onWheel, { passive: false });
    let dragging = false, dragStart = null;
    el.addEventListener('mousedown', e => { dragging = true; dragStart = { x: e.clientX, y: e.clientY, cx: camera.panX, cy: camera.panY }; });
    window.addEventListener('mousemove', e => { if (!dragging) return; camera.panX = dragStart.cx + (e.clientX - dragStart.x); camera.panY = dragStart.cy + (e.clientY - dragStart.y); });
    window.addEventListener('mouseup', () => { dragging = false; });
    // 触屏
    let touchStart = null;
    el.addEventListener('touchstart', e => { if (e.touches.length === 1) touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY, cx: camera.panX, cy: camera.panY }; }, { passive: true });
    el.addEventListener('touchmove', e => { if (!touchStart || e.touches.length !== 1) return; camera.panX = touchStart.cx + (e.touches[0].clientX - touchStart.x); camera.panY = touchStart.cy + (e.touches[0].clientY - touchStart.y); }, { passive: true });
    el.addEventListener('touchend', () => { touchStart = null; });
  }
  function resize() {
    if (!canvas) return;
    const rect = el.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;
  }
  function onWheel(e) { e.preventDefault(); const d = e.deltaY > 0 ? 0.9 : 1.1; camera.zoom = Math.max(0.3, Math.min(2.5, camera.zoom * d)); }
  function resetCamera() { camera.panX = 0; camera.panY = 0; camera.zoom = 1.0; }

  // ========== 生命周期 ==========
  function start() {
    if (!canvas) init();
    if (active) return;
    active = true;
    if (el) { el.hidden = false; el.classList.remove('hidden'); }
    resize();
    loop();
    startParticleTimer();
  }
  function stop() {
    active = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (el) { el.hidden = true; el.classList.add('hidden'); }
    stopParticleTimer();
  }
  function pause() { if (!active) return; cancelAnimationFrame(rafId); rafId = null; }
  function resume(){ if (!active) return; loop(); }

  // ========== 数据更新（由 app.js socket handler 调）==========
  function updateMe(player) {
    data.lastTickAt = performance.now();
    savePrevPos('me', data.me);
    data.me = player;
    // 相机跟随自己（被拖拽过就不自动跟）
    if (camera.panX === 0 && camera.panY === 0) {
      camera.targetX = player?.x ?? camera.targetX;
      camera.targetY = player?.y ?? camera.targetY;
    }
  }
  function updateRoster(rosterArr) {
    data.lastTickAt = performance.now();
    // 保存上一 tick 的位置（只 merge 新位置，不整体替换——否则会丢 'me' 键）
    const old = data.prevPos || new Map();
    for (const p of data.roster) old.set(p.id, { x: p.x, y: p.y });
    data.prevPos = old;
    data.roster = rosterArr || [];
  }
  function updateReport(report) {
    data.lastTickAt = performance.now();
    data.report = report;
  }
  function updateFires(firesArr) {
    data.lastTickAt = performance.now();
    data.fires = firesArr || [];
  }

  function savePrevPos(key, oldPlayer) {
    if (oldPlayer?.x != null) {
      if (!data.prevPos) data.prevPos = new Map();
      data.prevPos.set(key, { x: oldPlayer.x, y: oldPlayer.y });
    }
  }

  // ========== 渲染主循环 60fps ==========
  function loop() {
    if (!active || !ctx) return;
    draw();
    rafId = requestAnimationFrame(loop);
  }

  function draw() {
    const w = canvas.width, h = canvas.height;
    ctx.imageSmoothingEnabled = false;  // 像素画锐利

    // 相机跟随插值（smoothing）
    camera.x += (camera.targetX - camera.x) * camera.lerpFactor;
    camera.y += (camera.targetY - camera.y) * camera.lerpFactor;

    // 清屏
    ctx.fillStyle = '#2a2a1a';
    ctx.fillRect(0, 0, w, h);

    // 世界变换
    const zoom = camera.zoom;
    const ox = w/2 - (camera.x * zoom) + camera.panX;
    const oy = h/2 - (camera.y * zoom) + camera.panY;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(zoom, zoom);

    // 层次：地形 → shelter → **火堆** → homes → 地标 → 玩家(他人) → 自己 → 昼夜 overlay → HUD
    drawTerrain();
    drawShelters();
    drawFires();
    drawHomes();
    drawLandmarks();
    drawRipples();        // 音波涟漪（动物主动发声的纯装饰，在世界变换里画）
    drawOtherPlayers();
    drawSelf();
    drawStatusDecor();   // 饥饿红点 / 口渴蓝点 / 受伤闪红（画在自己身上）

    ctx.restore();

    // 全屏 overlay：昼夜 + HUD + 粒子 + 瞬态视觉效果（红闪/灰化）
    drawDayNightOverlay(w, h);
    drawHUD(w, h);
    drawParticles(w, h);
    drawTransientFX();   // 红闪/灰化（在所有 overlay 之上）
  }

  // ========== 程序化地形 ==========
  function drawTerrain() {
    const w = WORLD_W, h = WORLD_H;
    // 底色：荒原灰褐色
    ctx.fillStyle = '#3a3828';
    ctx.fillRect(0, 0, w, h);
    // 粗纹理：大块深色/浅色斑点（伪随机但确定性，基于区域坐标 hash）
    const step = 40;
    const startX = Math.max(0, Math.floor((camera.x - canvas.width/2 / camera.zoom) / step) * step - step);
    const startY = Math.max(0, Math.floor((camera.y - canvas.height/2 / camera.zoom) / step) * step - step);
    const endX = Math.min(w, camera.x + canvas.width/2 / camera.zoom + step);
    const endY = Math.min(h, camera.y + canvas.height/2 / camera.zoom + step);
    for (let y = startY; y < endY; y += step) {
      for (let x = startX; x < endX; x += step) {
        const hash = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
        const noise = hash < 0 ? hash + 1 : hash; // abs
        // shelter 附近 → 草地；远处 → 岩石/沙地
        const nearShelter = distToNearestShelter(x + step/2, y + step/2) < 200;
        if (nearShelter) {
          ctx.fillStyle = noise > 0.5 ? '#4a5a3a' : '#3d4e30';
        } else {
          ctx.fillStyle = noise > 0.7 ? '#4a4838' : noise > 0.4 ? '#353322' : '#2a281a';
        }
        ctx.fillRect(x, y, step, step);
      }
    }
    // 世界边界（岩石墙）
    ctx.fillStyle = '#1a1810';
    ctx.fillRect(0, 0, w, 4); ctx.fillRect(0, h-4, w, 4);
    ctx.fillRect(0, 0, 4, h); ctx.fillRect(w-4, 0, 4, h);
  }

  function distToNearestShelter(x, y) {
    const sh = data.report?.shelter;
    if (!sh) return 9999;
    const cx = sh.x + sh.width/2, cy = sh.y + sh.height/2;
    return Math.hypot(cx - x, cy - y);
  }

  // ========== Shelter（灰色岩石矩形 + 洞口）==========
  function drawShelters() {
    const sh = data.report?.shelter;
    if (!sh) return;
    // 洞壁：深灰填充 + 岩石纹理边框
    ctx.fillStyle = '#1a1a22';
    ctx.fillRect(sh.x, sh.y, sh.width, sh.height);
    ctx.fillStyle = '#4a4a52';
    ctx.fillRect(sh.x, sh.y, sh.width, 4);
    ctx.fillRect(sh.x, sh.y, 4, sh.height);
    ctx.fillRect(sh.x + sh.width - 4, sh.y, 4, sh.height);
    ctx.fillRect(sh.x, sh.y + sh.height - 4, sh.width, 4);
    // 洞口开口（金色火光暗示有人在）
    const fireInside = data.me && distToRect(data.me.x, data.me.y, sh) < 0;
    ctx.fillStyle = fireInside ? '#ffcc33' : '#3a3a42';
    const cx = sh.x + sh.width/2;
    const cy = sh.y + sh.height - 2;
    ctx.fillRect(cx - 8, cy, 16, 4);
    // 火光粒子（极轻量，在 shelter 洞口上方画 3 个闪烁像素）
    if (fireInside) {
      const t = data.frameIndex * 0.3;
      ctx.fillStyle = `rgba(255, 180, 60, ${0.3 + 0.3 * Math.abs(Math.sin(t))})`;
      ctx.fillRect(cx - 3, sh.y - 6, 6, 6);
    }
  }

  function distToRect(x, y, rect) {
    const dx = Math.max(rect.x - x, 0, x - (rect.x + rect.width));
    const dy = Math.max(rect.y - y, 0, y - (rect.y + rect.height));
    return Math.hypot(dx, dy);
  }

  // ========== 火堆 / 熏沟 / 熏房 ============
  // 原则：只有"正在烧"的火堆画可视范围光圈——真实感（原始人知道暖区在哪）
  // 光圈是精确的（来自服务端 config.fireWarmRadiusPx），火光闪烁/烟雾是装饰
  function drawFires() {
    const fires = data.fires || [];
    for (const f of fires) {
      const fx = f.x, fy = f.y;
      // 裁剪：视口外跳过
      const cx = camera.x * camera.zoom - canvas.width/2;
      const cy = camera.y * camera.zoom - canvas.height/2;
      if (fx * camera.zoom < cx - 60 || fx * camera.zoom > cx + canvas.width/camera.zoom + 60) continue;
      if (fy * camera.zoom < cy - 60 || fy * camera.zoom > cy + canvas.height/camera.zoom + 60) continue;

      if (f.type === 'fire') {
        if (f.isLit) {
          // ① 可视范围光圈（暖色半透明 —— 精确半径，服务端 config.fireWarmRadiusPx ≈ 80px）
          //    但客户端不知道准确值，用经验值 100px 表示"暖区"——象征性精确
          const warmR = 100;
          const pulse = 0.35 + 0.1 * Math.sin(data.frameIndex * 0.15); // 呼吸闪烁
          const grad = ctx.createRadialGradient(fx, fy, 2, fx, fy, warmR);
          grad.addColorStop(0, `rgba(255, 140, 50, ${pulse})`);
          grad.addColorStop(0.3, 'rgba(255, 100, 30, 0.25)');
          grad.addColorStop(1, 'rgba(255, 80, 20, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(fx, fy, warmR, 0, Math.PI * 2);
          ctx.fill();

          // ② 火堆本体（橙色 + 红色闪烁像素块）
          const flicker = Math.sin(data.frameIndex * 0.4) * 2;
          ctx.fillStyle = '#d46a20';  // 柴堆（暗橙）
          ctx.fillRect(fx - 5, fy - 1, 10, 4);
          ctx.fillStyle = '#ff8030';  // 火焰（亮橙）
          ctx.fillRect(fx - 3 + flicker, fy - 5, 6, 5);
          ctx.fillStyle = '#ffcc33';  // 焰心（亮黄）
          ctx.fillRect(fx - 1, fy - 7, 2, 3);

          // ③ 烟雾粒子（纯装饰，不对应服务端任何状态）
          const smokeAlpha = 0.2 + 0.15 * Math.sin(data.frameIndex * 0.2 + fx);
          ctx.fillStyle = `rgba(180, 170, 150, ${smokeAlpha})`;
          const puff1 = Math.sin(data.frameIndex * 0.1 + fx * 0.01) * 3;
          const puff2 = Math.cos(data.frameIndex * 0.12 + fy * 0.01) * 3;
          ctx.beginPath();
          ctx.arc(fx + puff1, fy - 14, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(150, 140, 130, ${smokeAlpha * 0.7})`;
          ctx.beginPath();
          ctx.arc(fx + puff2 + 2, fy - 20, 4, 0, Math.PI * 2);
          ctx.fill();

          // ④ 剩余柴量（极小的数字提示，方便玩家判断火还能烧多久）
          if (f.wood > 0) {
            ctx.fillStyle = 'rgba(200, 180, 140, 0.5)';
            ctx.font = '5px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`柴${f.wood}`, fx, fy + 10);
          }
        } else {
          // 熄灭的火堆：灰色小方块（残留的灰）
          ctx.fillStyle = '#5a5040';
          ctx.fillRect(fx - 4, fy - 1, 8, 3);
          ctx.fillStyle = '#3a3428';
          ctx.fillRect(fx - 2, fy + 2, 4, 2);
        }
      } else if (f.type === 'trench') {
        // 熏沟：长条矩形 + 上面画几根挂着的肉条（纯装饰）
        ctx.fillStyle = f.isLit ? '#6a4a2a' : '#3a2a1a';
        ctx.fillRect(fx - 12, fy - 3, 24, 6);
        if (f.isLit) {
          ctx.fillStyle = '#cc7040';
          // 挂肉条 3 根
          ctx.fillRect(fx - 8, fy - 8, 2, 5);
          ctx.fillRect(fx, fy - 9, 2, 6);
          ctx.fillRect(fx + 6, fy - 8, 2, 5);
        }
      } else if (f.type === 'house') {
        // 熏房：小房子形状 + 烟囱冒烟
        ctx.fillStyle = f.isLit ? '#7a5a3a' : '#4a3a2a';
        ctx.fillRect(fx - 8, fy - 4, 16, 10);
        ctx.fillStyle = f.isLit ? '#5a4020' : '#2a2010';
        ctx.beginPath();
        ctx.moveTo(fx - 9, fy - 4);
        ctx.lineTo(fx, fy - 11);
        ctx.lineTo(fx + 9, fy - 4);
        ctx.closePath();
        ctx.fill();
        if (f.isLit) {
          // 烟囱
          ctx.fillStyle = '#6a5a4a';
          ctx.fillRect(fx + 4, fy - 13, 3, 4);
          // 烟
          const sA = 0.3 + 0.15 * Math.sin(data.frameIndex * 0.18);
          ctx.fillStyle = `rgba(170,160,140,${sA})`;
          ctx.beginPath();
          ctx.arc(fx + 5.5, fy - 18, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // ========== Homes（多住所锚点）==========
  function drawHomes() {
    const homes = data.me?.homes || [];
    if (!homes.length) return;
    for (let i = 0; i < homes.length; i++) {
      const h = homes[i];
      const isMain = i === 0 || h.id === 'home_1';
      // 小房子：基座 + 三角屋顶
      ctx.fillStyle = isMain ? '#d4a05a' : '#8899aa';
      ctx.fillRect(h.x - 8, h.y - 6, 16, 12);
      ctx.fillStyle = isMain ? '#b88840' : '#6a7a8a';
      ctx.beginPath();
      ctx.moveTo(h.x - 10, h.y - 6);
      ctx.lineTo(h.x, h.y - 14);
      ctx.lineTo(h.x + 10, h.y - 6);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ========== Landmarks（已确认地标）==========
  function drawLandmarks() {
    const marks = (data.report?.marks?.confirmed) || (data.me?.marks?.confirmed) || [];
    for (const m of marks) {
      const mx = m.x, my = m.y;
      if (mx == null || my == null) continue;
      // 裁剪：视口外跳过
      const cx = camera.x * camera.zoom - canvas.width/2;
      const cy = camera.y * camera.zoom - canvas.height/2;
      if (mx * camera.zoom < cx - 50 || mx * camera.zoom > cx + canvas.width/camera.zoom + 50) continue;
      if (my * camera.zoom < cy - 50 || my * camera.zoom > cy + canvas.height/camera.zoom + 50) continue;
      // 根据 type 选形状
      ctx.fillStyle = m.type === 'water'    ? '#4a90d9'
                    : m.type === 'resource' ? '#4a9050'
                    : m.type === 'fire'     ? '#ff8833'
                    : '#9966cc';
      ctx.beginPath();
      ctx.arc(mx, my, 4, 0, Math.PI * 2);
      ctx.fill();
      // 名称（小字）
      if (m.name) {
        ctx.fillStyle = 'rgba(220,220,180,0.6)';
        ctx.font = '6px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(m.name.length > 6 ? m.name.slice(0,6) : m.name, mx, my - 7);
      }
    }
  }

  // ========== 其他在线玩家（world:roster 里的 x/y/avatar）==========
  function drawOtherPlayers() {
    const roster = data.roster || [];
    for (const p of roster) {
      if (!p.online) continue;
      if (p.id === data.me?.id) continue; // 自己单独画
      const pos = lerpPos(p.id, p.x, p.y);
      drawPlayerSprite(pos.x, pos.y, p.avatar || 'walker', false, data.frameIndex);
    }
  }

  // ========== 自己 ==========
  function drawSelf() {
    const me = data.me;
    if (!me) return;
    const pos = lerpPos('me', me.x, me.y);
    drawPlayerSprite(pos.x, pos.y, me.avatar || 'walker', true, data.frameIndex);
    // 朝向指示
    drawFacingArrow(pos.x, pos.y, me.facing);
    // 状态装饰
    drawLifeDecor(pos.x, pos.y, me.life);
  }

  function drawPlayerSprite(x, y, avatar, isSelf, frameIdx) {
    const bobY = Math.sin(frameIdx * 0.25) * 0.5; // 行走上下抖动（极轻）
    // 身体颜色按 avatar
    const bodyColor = avatar === 'hunter'   ? '#c85a3a'
                    : avatar === 'gatherer' ? '#4a9050'
                    : avatar === 'walker'   ? '#8a6a3a'
                    : '#6a5a3a';
    // 躯干
    ctx.fillStyle = bodyColor;
    ctx.fillRect(x - 4, y - 2 + bobY, 8, 9);
    // 头
    ctx.fillStyle = isSelf ? '#f0d090' : '#d0b070';
    ctx.beginPath();
    ctx.arc(x, y - 5 + bobY, 4, 0, Math.PI * 2);
    ctx.fill();
    // 腿（两帧交替 = 走路动画）
    const legOffset = Math.floor(frameIdx / 15) % 2 === 0 ? 1 : -1;
    ctx.fillStyle = bodyColor;
    ctx.fillRect(x - 3, y + 7 + bobY, 2, 4 + legOffset);
    ctx.fillRect(x + 1, y + 7 + bobY, 2, 4 - legOffset);
  }

  function drawFacingArrow(x, y, facing) {
    const angle = facingToAngle(facing);
    if (angle == null) return;
    const ax = Math.cos(angle) * 10;
    const ay = Math.sin(angle) * 10;
    ctx.strokeStyle = '#ffcc33';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x + ax, y - 4 + ay);
    ctx.stroke();
  }

  function drawLifeDecor(x, y, life) {
    if (!life) return;
    let badgeX = x - 12;
    const marks = [];
    if (life.hunger === 'starving')  marks.push({ c: '#ff3333', s: '饿' });
    if (life.thirst === 'dehydrated') marks.push({ c: '#3399ff', s: '渴' });
    if (life.temperature === 'cold' || life.temperature === 'freezing') marks.push({ c: '#aaddee', s: '冷' });
    if (marks.length) {
      for (const m of marks) {
        ctx.fillStyle = m.c;
        ctx.fillRect(badgeX, y - 16, 3, 3);
        badgeX += 4;
      }
    }
  }

  // ========== 坐标 lerp（服务器 5s tick → 客户端 60fps 平滑）==========
  function lerpPos(key, curX, curY) {
    const prev = data.prevPos?.get(key);
    if (!prev) return { x: curX, y: curY };
    const elapsed = performance.now() - data.lastTickAt;
    const t = Math.min(1, Math.max(0, elapsed / 5000));
    return {
      x: prev.x + (curX - prev.x) * t,
      y: prev.y + (curY - prev.y) * t
    };
  }

  function facingToAngle(f) {
    const m = { '北': -Math.PI/2, '南': Math.PI/2, '东': 0, '西': Math.PI,
                '东北': -Math.PI/4, '西北': -3*Math.PI/4, '东南': Math.PI/4, '西南': 3*Math.PI/4 };
    return m[f] != null ? m[f] : null;
  }

  // ========== 昼夜 overlay（全屏蓝紫色渐变）==========
  function drawDayNightOverlay(w, h) {
    const life = data.report?.life || data.me?.life;
    const isNight = life && (life.timeOfDay === 'night' || life.night === true);
    // 平滑过渡（2s 内从白天渐变到夜晚，或反过来）
    nightAlphaTarget = isNight ? 0.55 : 0;
    nightAlpha += (nightAlphaTarget - nightAlpha) * 0.03;  // 更灵敏一点
    if (nightAlpha < 0.01) return;
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, `rgba(20, 30, 60, ${nightAlpha * 0.8})`);
    grad.addColorStop(1, `rgba(10, 15, 30, ${nightAlpha})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    // 月光（只在夜晚显示）
    if (isNight) {
      ctx.fillStyle = 'rgba(200, 210, 240, 0.15)';
      ctx.beginPath();
      ctx.arc(w - 80, 60, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(200, 210, 240, 0.08)';
      ctx.beginPath();
      ctx.arc(w - 80, 60, 45, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ========== HUD（画布角落固定位置）==========
  // 原则：朝向/正在做什么 = 真值直接显示；距离是坐标算的但文案模糊化（"大概"）
  function drawHUD(w, h) {
    const me = data.me;
    if (!me) return;
    const hudY = h - 28;
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(8, hudY - 2, 180, 22);
    ctx.fillStyle = '#e0dcc8';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    const f = me.facing || '北';
    ctx.fillText(`面朝 ${f}`, 14, hudY + 12);
    const home = me.home;
    if (home) {
      // 距离是坐标真值算的，但显示成"大概多少步"——不是精确米数
      const d = Math.round(Math.hypot(home.x - me.x, home.y - me.y));
      ctx.fillStyle = '#d4a05a';
      ctx.fillText(`距家 ≈${d}步`, 80, hudY + 12);
    }
    if (me.task && me.task.purpose) {
      ctx.fillStyle = '#9aa5b0';
      ctx.fillText(`→ ${me.task.purpose}`, 130, hudY + 12);
    }
    // 右下：缩放指示
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(w - 50, h - 28, 42, 18);
    ctx.fillStyle = '#9aa5b0';
    ctx.fillText(`${camera.zoom.toFixed(1)}x`, w - 44, h - 15);
  }

  // ========== 粒子系统（纯装饰：让画面"活"起来，不对应服务端天气真值）==========
  let particleTimer = null;
  function startParticleTimer() {
    if (particleTimer) return;
    particleTimer = setInterval(() => {
      if (!active || !canvas) return;
      // 象征性地加几个飘浮粒子——模糊、随机、从不精确
      if (particles.length < 60) {
        const isNight = data.report?.life?.timeOfDay === 'night';
        // 夜晚粒子偏冷、偏慢（感觉上像雪/露）；白天粒子偏暖、偏快（感觉上像尘/风）
        // 但数值是"大概"——不是精确的天气模拟
        particles.push({
          x: Math.random() * canvas.width,
          y: -5,
          vx: isNight ? 0.3 : 0.15,
          vy: isNight ? 0.7 : 1.1,
          size: isNight ? 1.5 : 0.9,
          alpha: 0.35 + Math.random() * 0.35,
          tint: isNight ? '215,225,240' : '165,155,105'
        });
      }
    }, 130);
  }
  function stopParticleTimer() { if (particleTimer) { clearInterval(particleTimer); particleTimer = null; } particles.length = 0; }

  function drawParticles(w, h) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx; p.y += p.vy;
      if (p.y > h + 5 || p.x < -5 || p.x > w + 5) { particles.splice(i, 1); continue; }
      ctx.fillStyle = `rgba(${p.tint}, ${p.alpha})`;
      ctx.fillRect(p.x, p.y, p.size, p.size);
    }
  }

  // ========== 帧计数器（全局 80ms 节奏）==========
  setInterval(() => { if (active) data.frameIndex++; }, 80);

  // ========== 滚动平移辅助 ==========
  function setPan(dx, dy) { camera.panX = dx; camera.panY = dy; }

  // ========== 全局变量（给 drawDayNightOverlay 和平滑过渡用）==========
  let nightAlphaTarget = 0;
  let nightAlpha = 0;

  // ========== 视觉瞬态效果 ==========
  // 全屏红闪（危险事件：落坑/被袭）
  let flashRedState = null;
  function flashRed() { flashRedState = { born: performance.now(), maxAge: 200 }; }
  // 全屏灰化过渡（死亡）
  let grayFadeState = null;
  function fadeToGray() { grayFadeState = { born: performance.now(), maxAge: 2000 }; }
  // 到家暖圈脉冲
  let homePulseState = null;
  function pulseHomeWarm() { homePulseState = { born: performance.now(), maxAge: 1200 }; }
  // 灰堆脉冲（火灭了）
  let ashPulseState = null;
  function pulseAsh(x, y) { ashPulseState = { born: performance.now(), maxAge: 800, x, y }; }

  // 在 HUD 层之上、昼夜 overlay 之下画这些效果
  function drawTransientFX() {
    const now = performance.now();
    // 红闪
    if (flashRedState) {
      const age = now - flashRedState.born;
      if (age > flashRedState.maxAge) { flashRedState = null; }
      else {
        const alpha = (1 - age / flashRedState.maxAge) * 0.5;
        ctx.fillStyle = `rgba(200, 30, 30, ${alpha})`;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    // 灰化（死亡）
    if (grayFadeState) {
      const age = now - grayFadeState.born;
      if (age > grayFadeState.maxAge) { grayFadeState = null; }
      else {
        const alpha = Math.min(0.7, age / grayFadeState.maxAge * 0.7);
        ctx.fillStyle = `rgba(80, 80, 80, ${alpha})`;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
  }

  // ========== 持续环境（昼夜/季节渐变）==========
  let ambience = { timeOfDay: 'day', season: 'summer' };
  function setAmbience(state) {
    if (state.timeOfDay) ambience.timeOfDay = state.timeOfDay;
    if (state.season) ambience.season = state.season;
    // 昼夜切换：立即生效（渐变已在 drawDayNightOverlay 里做了）
  }

  // ========== 角色状态装饰（饥饿/渴/累/受伤）==========
  let statusDecor = { hunger: 0, thirst: 0, fatigue: 0, injured: 0 };
  function updateStatusDecor(player) {
    if (!player) return;
    const life = player.life || {};
    // 0-100 归一化：hunger/thirst 越低越紧急，fatigue 越高越累
    statusDecor.hunger = Math.max(0, 1 - (life.hunger || 0) / 100);
    statusDecor.thirst = Math.max(0, 1 - (life.thirst || 0) / 100);
    statusDecor.fatigue = Math.min(1, (life.fatigue || 0) / 100);
    statusDecor.injured = Math.min(1, (life.injuries ? Object.values(life.injuries).reduce((a,b)=>a+b,0) : 0) / 100);
  }

  // 画自己身上的状态装饰（在 drawSelf 之后调用）
  function drawStatusDecor() {
    if (!data.me) return;
    const sx = data.me.x, sy = data.me.y;
    const dx = sx - camera.x, dy = sy - camera.y;
    const sx2 = canvas.width/2 + dx * camera.zoom + camera.panX;
    const sy2 = canvas.height/2 + dy * camera.zoom + camera.panY;
    // 饥饿红点（头上一个小红点）
    if (statusDecor.hunger > 0.3) {
      ctx.fillStyle = `rgba(220, 60, 60, ${0.3 + statusDecor.hunger * 0.5})`;
      ctx.beginPath();
      ctx.arc(sx2, sy2 - 20, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    // 口渴蓝点
    if (statusDecor.thirst > 0.3) {
      ctx.fillStyle = `rgba(60, 120, 220, ${0.3 + statusDecor.thirst * 0.5})`;
      ctx.beginPath();
      ctx.arc(sx2 - 5, sy2 - 20, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // 受伤闪红
    if (statusDecor.injured > 0.2 && Math.sin(data.frameIndex * 0.3) > 0.3) {
      ctx.fillStyle = `rgba(220, 50, 50, ${statusDecor.injured * 0.3})`;
      ctx.beginPath();
      ctx.arc(sx2, sy2 - 3, 12, 0, Math.PI * 2);
      ctx.fill();
    }
    // 疲劳：角色动画速度变慢（lerp 速度系数）
    // 这个在外部 lerp 循环里处理
  }

  // ========== 导出（app.js 通过 window.SceneEngine 调）==========
  window.SceneEngine = {
    init, start, stop, pause, resume,
    updateMe, updateRoster, updateReport, updateFires,
    addSoundRipple,
    // 瞬态视觉效果
    flashRed, fadeToGray, pulseHomeWarm, pulseAsh,
    // 持续环境
    setAmbience,
    // 状态装饰
    updateStatusDecor,
    // 给渲染主循环调用的内部 hook
    _drawTransientFX: drawTransientFX,
    _drawStatusDecor: drawStatusDecor,
    resetCamera, setPan, resize,
    get active() { return active; },
    get camera() { return camera; }
  };
})();
