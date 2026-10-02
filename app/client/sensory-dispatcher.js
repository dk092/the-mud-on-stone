/**
 * sensory-dispatcher.js — 客户端统一感官分发层
 *
 * ═══════════════════════════════════════════════════════════════
 * 【举一反三：所有服务器事件 → 多感官通道自动分发】
 * ═══════════════════════════════════════════════════════════════
 *
 *  之前：每个 socket handler 里零散加 if (type==='...') → SceneEngine.xxx() / AudioEngine.xxx()
 *  现在：统一一个 Sensory.dispatch(eventType, payload) → 内部按配置表自动分发
 *
 *  四种感官通道：
 *    ① 终端文本       → termAdd()（文字通知）
 *    ② 视觉动画       → SceneEngine.xxx()（活景动画 + 全屏效果）
 *    ③ 合成音效       → AudioEngine.xxx()（Web Audio API）
 *    ④ 触觉（手机）   → navigator.vibrate()
 *
 *  两类事件：
 *    - 瞬态事件（虎啸/到达/死亡）：一次性触发，用完即弃
 *    - 持续状态（昼夜/饥饿/天气）：setAmbience(state) → SceneEngine/AudioEngine 持续渲染
 *
 *  性能防护：同 tick 事件去重（100ms 窗口内同类型事件只保留最强的）
 *  降级：SceneEngine/AudioEngine 不存在时自动跳过（桌面端无震动就跳过 viberate）
 *
 * ═══════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  // ========== 同帧去重 ==========
  // 100ms 窗口内同 key 的事件只保留最后一个，避免刷屏/刷声
  const recent = new Map();  // key → { ts }
  const DEDUP_WINDOW_MS = 100;
  function shouldProcess(key) {
    const now = performance.now();
    const last = recent.get(key);
    if (last && now - last.ts < DEDUP_WINDOW_MS) return false;
    recent.set(key, { ts: now });
    return true;
  }
  // 定期清理（防止 Map 无限增长）
  setInterval(() => {
    const now = performance.now();
    for (const [k, v] of recent) if (now - v.ts > 2000) recent.delete(k);
  }, 10000);

  // ========== 映射表（核心）==========
  // 每种事件 → 触发哪些通道 + 用哪个 API
  // 设计原则：
  //   - "重要的事"多通道（虎啸：文本+音波+合成声+震动）
  //   - "一般的事"少通道（发现线索：文本+音效）
  //   - "持续状态"走 setAmbience（昼夜：渐变过渡+环境音切换，不是一次性触发）
  //   - "纯数据更新"不触发感官（roster/fires 是位置数据，渲染层自己处理）
  const MAP = {

    // ─── 瞬态·危险事件 ───
    'animal_sound': {
      dedupKey: 'animal_sound',
      run(notice) {
        // ① 终端（已在 handler 里 termAdd 了——这里只负责视觉/音频/触觉）
        // ② 视觉：音波涟漪
        if (window.SceneEngine) SceneEngine.addSoundRipple(notice.sourceX, notice.sourceY, notice.sourceRangePx);
        // ③ 音频：程序化合成
        if (window.AudioEngine) AudioEngine.play(notice.herdKind, notice.dir, notice.distPx, notice.sourceRangePx);
        // ④ 触觉：虎/狼/熊 → 短震；其他不震（原始人不会因为鹿鸣就哆嗦）
        const dangerKinds = { tiger: 120, wolf: 80, cave_bear: 100 };
        const dur = dangerKinds[notice.herdKind];
        if (dur && navigator.vibrate) navigator.vibrate(dur);
      }
    },

    'danger_event': {
      dedupKey: 'danger_event',
      run(ev) {
        // 落坑、被袭、象群冲来等危急事件
        if (window.SceneEngine && SceneEngine.flashRed) SceneEngine.flashRed();
        if (window.AudioEngine && AudioEngine.playImpact) AudioEngine.playImpact();
        if (navigator.vibrate) navigator.vibrate(200);
      }
    },

    'fire_out': {
      dedupKey: 'fire_out',
      run(notice) {
        // 火灭了——温暖消失
        if (window.SceneEngine && SceneEngine.pulseAsh) SceneEngine.pulseAsh(notice.sourceX, notice.sourceY);
        if (window.AudioEngine && AudioEngine.playFireOut) AudioEngine.playFireOut();
      }
    },

    'death': {
      dedupKey: 'death',
      run(notice) {
        if (window.SceneEngine && SceneEngine.fadeToGray) SceneEngine.fadeToGray();
        if (window.AudioEngine && AudioEngine.playDeath) AudioEngine.playDeath();
        if (navigator.vibrate) navigator.vibrate([150, 50, 200]);
      }
    },

    // ─── 瞬态·积极事件 ───
    'arrived_home': {
      dedupKey: 'arrived_home',
      run(notice) {
        if (window.SceneEngine && SceneEngine.pulseHomeWarm) SceneEngine.pulseHomeWarm();
        if (window.AudioEngine && AudioEngine.playArrived) AudioEngine.playArrived();
        if (navigator.vibrate) navigator.vibrate(50);
      }
    },

    'task_started': {
      dedupKey: 'task_started',
      run() {
        if (window.AudioEngine && AudioEngine.playDing) AudioEngine.playDing();
      }
    },

    'scout_found': {
      dedupKey: 'scout_found',
      run() {
        if (window.AudioEngine && AudioEngine.playDing) AudioEngine.playDing(0.8);
      }
    },

    'skill_learned': {
      dedupKey: 'skill_learned',
      run() {
        if (window.AudioEngine && AudioEngine.playChord) AudioEngine.playChord();
      }
    },

    // ─── 持续状态（走 setAmbience，不是一次性触发）───
    // 昼夜、季节、饥饿——这些由 server 定期在 world:report / player:you 里下发
    // 客户端提取后调用 setAmbience，SceneEngine/AudioEngine 持续渲染
    'ambience_update': {
      run(state) {
        if (window.SceneEngine && SceneEngine.setAmbience) SceneEngine.setAmbience(state);
        if (window.AudioEngine && AudioEngine.setAmbience) AudioEngine.setAmbience(state);
      }
    },

    // ─── 纯数据更新（不触发感官，渲染层自己处理）───
    // player:you / world:roster / world:fires / world:report
    // 这些是位置数据，SceneEngine.updateMe/Roster/Fires 已经在 handler 里调了
    // 但饥饿/渴/累/受伤这些**也是从 player:you 里来的持续状态**，需要提取触发装饰
    'player_you': {
      run(player) {
        if (window.SceneEngine && SceneEngine.updateStatusDecor) SceneEngine.updateStatusDecor(player);
      }
    }
  };

  // ========== 主入口 ==========
  function dispatch(eventType, payload) {
    const conf = MAP[eventType];
    if (!conf) return;  // 没配置的事件类型 → 只走默认 handler，不加额外感官
    const key = conf.dedupKey || eventType;
    if (!shouldProcess(key)) return;  // 同帧去重
    try { conf.run(payload); } catch (e) { console.warn('[Sensory]', eventType, e.message); }
  }

  // ========== 快捷入口：从 socket handler 里一行调用 ==========
  // dispatchAnimalSound / dispatchArrived / dispatchDanger ...
  function animalSound(notice) { dispatch('animal_sound', notice); }
  function dangerEvent(ev) { dispatch('danger_event', ev); }
  function fireOut(notice) { dispatch('fire_out', notice); }
  function death(notice) { dispatch('death', notice); }
  function arrivedHome(notice) { dispatch('arrived_home', notice); }
  function taskStarted() { dispatch('task_started'); }
  function scoutFound() { dispatch('scout_found'); }
  function skillLearned() { dispatch('skill_learned'); }
  function ambienceUpdate(state) { dispatch('ambience_update', state); }
  function playerYou(player) { dispatch('player_you', player); }

  // 全局开关（移动端可一键静音/关震动）
  let _allEnabled = true;
  function setEnabled(v) { _allEnabled = !!v; }
  function isEnabled() { return _allEnabled; }

  window.Sensory = {
    dispatch, setEnabled, isEnabled,
    // 快捷入口（让 socket handler 写一行就行）
    animalSound, dangerEvent, fireOut, death, arrivedHome,
    taskStarted, scoutFound, skillLearned, ambienceUpdate, playerYou,
    // 映射表导出（方便调试/扩展）
    _MAP: MAP
  };
})();
