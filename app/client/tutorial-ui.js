/**
 * tutorial-ui.js — 新手引导 UI 状态机
 *
 * ═══════════════════════════════════════════════════════════════
 * 【设计原则：逐步解锁，焦点跟随】
 * ═══════════════════════════════════════════════════════════════
 *
 *  4 个解锁阶段（引导期间）：
 *    PHASE 0 BLACKOUT    → 全黑遮罩 + 终端容器（固定比例）+ 打字机"你睁开了眼"
 *    PHASE 1 TERMINAL    → 命令输入框解锁（但只允许引导命令）
 *                          → SceneEngine 延迟淡入（2s 后）
 *                          → 聚光灯圈高亮玩家
 *    PHASE 2 FULL        → SceneEngine 完全可见
 *                          → 藏宝图按钮可用（两套地图切换）
 *                          → 命令白名单逐步放开
 *    PHASE 3 ALL_DONE    → 引导完成：全部解锁，打字机关闭
 *
 *  核心机制：
 *    - 打字机队列（queue + isTyping + typeNext()）
 *    - 命令白名单（allowedCommands 从当前 step.triggers 推导）
 *    - SceneEngine 延迟 start（不在 player:you 里立即启动）
 *    - 聚光灯遮罩层（CSS radial-gradient + pointer-events:none）
 *
 *  安全守卫：
 *    - 所有状态切换都先检查 player.tutorialStep 是否存在
 *    - 老玩家（无引导）→ 所有新逻辑跳过，完全不影响
 * ═══════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  // ========== 阶段常量 ==========
  const PHASE = { BLACKOUT: 0, TERMINAL: 1, FULL: 2, ALL_DONE: 3 };

  // ========== 状态 ==========
  let phase = PHASE.BLACKOUT;
  let tutorialActive = false;
  let currentStep = null;      // { id, step, title, hint, triggers }
  let sceneStarted = false;
  let sceneStartTimer = null;

  // 打字机队列
  let typeQueue = [];
  let isTyping = false;
  const TYPE_SPEED_MS = 30;    // 每 30ms 打一个字
  const TYPE_GAP_MS = 400;     // 上一条完后等 400ms 再下一条

  // ========== DOM 引用 ==========
  function els() {
    return {
      terminal: document.getElementById('terminal'),
      sceneContainer: document.getElementById('scene-canvas-container'),
      sceneCanvas: document.getElementById('scene-canvas'),
      commandInput: document.getElementById('command-text'),
      spotlight: document.getElementById('tutorial-spotlight'),
      terminalContainer: document.getElementById('terminal-container'),
      banner: document.getElementById('tutorial-banner'),
      mapBtn: document.getElementById('btn-map'),
    };
  }

  // ========== 主入口 ==========

  /** player:you 后调一次 —— 判断是否要进入引导模式 */
  function enterIfNeeded(player) {
    const tutorial = player && player.tutorial;
    if (!tutorial || tutorial.finished) {
      // 老玩家 / 引导完成 → 跳过，立即启动 SceneEngine
      tutorialActive = false;
      phase = PHASE.ALL_DONE;
      setPhaseStyles();
      return false;
    }
    // 新玩家引导中
    tutorialActive = true;
    phase = PHASE.BLACKOUT;
    setPhaseStyles();
    return true;
  }

  /** tutorial:update 到达时调 */
  function onTutorialUpdate(payload) {
    if (!tutorialActive) return;
    currentStep = payload.currentStep;

    if (payload.finished) {
      // 引导完成
      phase = PHASE.ALL_DONE;
      tutorialActive = false;
      setPhaseStyles();
      flushTypeQueue();
      return;
    }

    const step = currentStep ? currentStep.step : 0;

    // 阶段推进逻辑
    if (phase === PHASE.BLACKOUT && step >= 1) {
      phase = PHASE.TERMINAL;
      setPhaseStyles();
      // 活景引擎已屏蔽（2026-10-02）——SceneEngine.start() 不再调用
      // if (!sceneStarted) {
      //   sceneStartTimer = setTimeout(() => {
      //     if (typeof window.SceneEngine !== 'undefined') {
      //       window.SceneEngine.start();
      //       sceneStarted = true;
      //     }
      //   }, 2000);
      // }
    }

    if (phase === PHASE.TERMINAL && step >= 3) {
      phase = PHASE.FULL;
      setPhaseStyles();
    }

    // 打字机推 hint
    if (currentStep && currentStep.hint) {
      typeEnqueue(currentStep.hint, 'hint');
    }

    setCommandWhitelist();
  }

  // ========== 样式切换 ==========
  function setPhaseStyles() {
    const e = els();
    if (!e.terminal) return;

    switch (phase) {
      case PHASE.BLACKOUT:
        // 终端容器隐藏（黑遮罩覆盖）
        if (e.terminalContainer) e.terminalContainer.classList.add('tutorial-hidden');
        if (e.sceneContainer) e.sceneContainer.classList.add('tutorial-hidden');
        if (e.spotlight) e.spotlight.classList.add('active');
        if (e.commandInput) { e.commandInput.disabled = true; e.commandInput.placeholder = '……'; }
        if (e.mapBtn) e.mapBtn.hidden = true;
        break;

      case PHASE.TERMINAL:
        // 终端容器出现（固定比例）+ SceneEngine 还在延迟
        if (e.terminalContainer) e.terminalContainer.classList.remove('tutorial-hidden');
        if (e.terminalContainer) e.terminalContainer.classList.add('tutorial-terminal-mode');
        if (e.sceneContainer) e.sceneContainer.classList.add('tutorial-hidden');
        if (e.spotlight) e.spotlight.classList.add('active');
        if (e.mapBtn) e.mapBtn.hidden = true;
        break;

      case PHASE.FULL:
        // SceneEngine 淡入 + 聚光灯高亮
        if (e.terminalContainer) e.terminalContainer.classList.remove('tutorial-terminal-mode');
        if (e.sceneContainer) e.sceneContainer.classList.remove('tutorial-hidden');
        if (e.spotlight) e.spotlight.classList.add('active');
        if (e.mapBtn) e.mapBtn.hidden = false;
        break;

      case PHASE.ALL_DONE:
        // 全部解锁
        if (e.terminalContainer) {
          e.terminalContainer.classList.remove('tutorial-terminal-mode');
          e.terminalContainer.classList.remove('tutorial-hidden');
        }
        if (e.sceneContainer) e.sceneContainer.classList.remove('tutorial-hidden');
        if (e.spotlight) e.spotlight.classList.remove('active');
        if (e.commandInput) { e.commandInput.disabled = false; e.commandInput.placeholder = '输入指令…'; }
        if (e.mapBtn) e.mapBtn.hidden = false;
        // 活景引擎已屏蔽——不再 SceneEngine.start()
        // if (!sceneStarted && typeof window.SceneEngine !== 'undefined') {
        //   window.SceneEngine.start();
        //   sceneStarted = true;
        // }
        break;
    }
  }

  // ========== 命令白名单 ==========
  function setCommandWhitelist() {
    const e = els();
    if (!e.commandInput) return;

    if (!tutorialActive) {
      e.commandInput.disabled = false;
      e.commandInput.placeholder = '输入指令…';
      e.commandInput.dataset.tutorialMode = 'off';
      return;
    }

    if (phase === PHASE.BLACKOUT) {
      e.commandInput.disabled = true;
      e.commandInput.placeholder = '……';
      e.commandInput.dataset.tutorialMode = 'blackout';
      return;
    }

    // PHASE 1+：从当前 step.triggers 推导 allowedCommands
    const triggers = (currentStep && currentStep.triggers) || [];
    // 额外允许：观察（基础）、回家（场景 2+）
    const extra = phase >= PHASE.FULL ? ['回家', '观察'] : ['观察'];
    const allowed = Array.from(new Set([...triggers, ...extra]));
    e.commandInput.disabled = false;
    e.commandInput.placeholder = `试试：${triggers.slice(0, 3).join(' / ')}`;
    e.commandInput.dataset.tutorialMode = 'on';
    e.commandInput.dataset.allowed = JSON.stringify(allowed);
  }

  /** 拦截命令——返回 true 表示允许通过，false 表示要拒绝 */
  function guardCommand(raw) {
    if (!tutorialActive) return true;
    if (phase === PHASE.BLACKOUT) {
      // ⛔ 死锁 bug（2026-10-02）：之前 BLACKOUT 一刀切拦截全部指令 → step 永远不推进 → phase 永远不切
      //   SceneEngine.start() 屏蔽后，那个"延迟 2s 自动切 TERMINAL"的 escape hatch 也没了。
      //   修复：BLACKOUT 阶段放行 step 1 的 triggers（'观察'/'查看周围'/'look'），让玩家能推进；
      //   非 step 1 指令继续拦截 + 提示"先看看周围"。
      const BLACKOUT_ALLOWED = ['观察', '查看周围', 'look'];
      const trimmed = raw.trim().toLowerCase();
      const ok = BLACKOUT_ALLOWED.some(t => trimmed.startsWith(t.toLowerCase()));
      if (!ok) {
        typeEnqueue('（还别急——先看看周围有什么。敲 「观察」 回车。）', 'system');
        return false;
      }
      // 放行！但 phase 还是 BLACKOUT——等服务端 tutorial:update 到 step>=1 时自动切 TERMINAL
      return true;
    }
    const allowed = JSON.parse(els().commandInput?.dataset.allowed || '[]');
    const trimmed = raw.trim();
    if (!allowed.some(c => trimmed.startsWith(c)) && trimmed.length > 0) {
      typeEnqueue(`（这条指令现在还用不上——试试本步教你的那些词。）`, 'system');
      return false;
    }
    return true;
  }

  // ========== 打字机队列 ==========
  function typeEnqueue(text, cls) {
    const queue = typeQueue;  // 避免 shadow
    queue.push({ text, cls: cls || 'normal' });
    if (!isTyping) typeNext();
  }
  function typeNext() {
    if (!typeQueue.length) { isTyping = false; return; }
    isTyping = true;
    const item = typeQueue.shift();
    typeInLine(item.text, item.cls);
  }
  function typeInLine(text, cls) {
    const e = els();
    if (!e.terminal) { isTyping = false; return; }
    // 创建一个新行
    const div = document.createElement('div');
    div.className = 'tutorial-typewriter ' + cls;
    div.dataset.full = text;
    e.terminal.appendChild(div);
    e.terminal.scrollTop = e.terminal.scrollHeight;

    // 逐字显示
    let i = 0;
    function tick() {
      if (i >= text.length) {
        // 打完了——等 TYPE_GAP_MS 再下一条
        setTimeout(typeNext, TYPE_GAP_MS);
        return;
      }
      div.textContent += text[i];
      i++;
      e.terminal.scrollTop = e.terminal.scrollHeight;
      setTimeout(tick, TYPE_SPEED_MS);
    }
    tick();
  }
  function flushTypeQueue() {
    // 把队列里剩下的全部一次性倒出来（引导结束或关闭时用）
    typeQueue.forEach(item => {
      const e = els();
      if (e.terminal) {
        const div = document.createElement('div');
        div.className = 'tutorial-typewriter ' + (item.cls || '');
        div.textContent = item.text;
        e.terminal.appendChild(div);
      }
    });
    typeQueue = [];
    isTyping = false;
  }

  /** 外部调用：把引导期间的 normal chat/world:notice 走打字机队列 */
  function shouldUseTypewriter() {
    return tutorialActive;
  }

  // ========== 状态查询 ==========
  function isActive() { return tutorialActive; }
  function getPhase() { return phase; }

  window.TutorialUI = {
    enterIfNeeded, onTutorialUpdate,
    guardCommand, typeEnqueue, shouldUseTypewriter,
    isActive, getPhase,
    // 测试用
    _setPhase(p) { phase = p; setPhaseStyles(); }
  };
})();
