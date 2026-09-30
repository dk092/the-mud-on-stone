// device.js — 设备识别与差异化布局（index.html 与 admin.html 共用）
// 三档：phone / tablet / desktop。判定用"触摸能力 + 视口宽度 + UA"三者交叉，
// 单靠 UA 会被 iPad（伪装成 Macintosh）与安卓平板骗过，单靠宽度会被桌面窄窗口骗过。
(function (global) {
  'use strict';

  function detect() {
    var ua = navigator.userAgent || '';
    var w = global.innerWidth || (global.screen && global.screen.width) || 1024;
    // 粗指针 + 无 hover = 真触摸设备（iPadOS 13+ 的 UA 是 Macintosh，所以必须看这个）
    var coarse = false;
    try {
      coarse = (global.matchMedia && global.matchMedia('(hover: none) and (pointer: coarse)').matches)
        || (navigator.maxTouchPoints || 0) > 1;
    } catch (e) { coarse = false; }

    var mobileUA = /Android|iPhone|iPod|IEMobile|Windows Phone|webOS|BlackBerry/i.test(ua);
    var tabletUA = /iPad|Tablet|PlayBook|Silk/i.test(ua)
      || (/Android/i.test(ua) && !/Mobile/i.test(ua));   // 安卓平板 UA 里没有 Mobile

    var kind = 'desktop';
    if (tabletUA || (coarse && w > 768 && w <= 1180)) kind = 'tablet';
    else if (mobileUA || (coarse && w <= 768)) kind = 'phone';

    return {
      kind: kind,
      touch: coarse || mobileUA || tabletUA,
      coarse: coarse,
      width: w,
      isPhone: kind === 'phone',
      isTablet: kind === 'tablet',
      isDesktop: kind === 'desktop'
    };
  }

  var current = detect();

  // —— 实体键盘探测 ——
  // 浏览器没有"是否接了键盘"这个 API。策略：
  //   ① 非触摸设备（桌面）→ 默认有；
  //   ② 触摸设备（手机 / 平板）→ 默认 unknown，靠**证据**翻成 yes：
  //      在输入框之外收到 ≥2 个不同的物理键码（Key*/Digit*/Numpad*/Arrow*/F*），
  //      且不是输入法合成态。软键盘不会产生这种"凭空在输入框外按键"的事件。
  //   ③ 玩家可在键位面板里手动强制开启（localStorage 记忆）。
  var KB_KEY = 'mud_force_keyboard';
  var keyEvidence = 0;

  function keyboardState() {
    if (localStorage.getItem(KB_KEY) === '1') return 'yes';
    if (localStorage.getItem(KB_KEY) === '0') return 'no';
    if (!detect().coarse) return 'yes';           // 有鼠标/触控板的桌面
    return keyEvidence >= 2 ? 'yes' : 'unknown';
  }
  function noteKeyEvidence() {
    keyEvidence++;
    if (keyEvidence === 2) {
      try { document.documentElement.setAttribute('data-keyboard', 'yes'); } catch (e) {}
      if (typeof global.MUDDevice.onKeyboardDetected === 'function') global.MUDDevice.onKeyboardDetected();
    }
  }
  function setKeyboardOverride(on) {
    if (on === null) localStorage.removeItem(KB_KEY);
    else localStorage.setItem(KB_KEY, on ? '1' : '0');
    apply();
  }

  // 把设备类型写到 <html data-device> 与 <body class="device-xxx">，样式与脚本都能用
  function apply() {
    current = detect();
    var root = document.documentElement;
    var body = document.body;
    root.setAttribute('data-device', current.kind);
    root.setAttribute('data-touch', current.touch ? '1' : '0');
    root.setAttribute('data-keyboard', keyboardState());
    if (body) {
      body.classList.remove('device-phone', 'device-tablet', 'device-desktop');
      body.classList.add('device-' + current.kind);
    }
    return current;
  }

  // 只有"档位真的变了"才回调：避免手机输入时软键盘弹出触发 resize 导致整页重排
  function onChange(cb) {
    var timer = null;
    function handler() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        var next = detect();
        if (next.kind !== current.kind) { apply(); cb(next, current); }
      }, 180);
    }
    global.addEventListener('resize', handler);
    global.addEventListener('orientationchange', handler);
    return handler;
  }

  global.MUDDevice = {
    detect: detect,
    apply: apply,
    onChange: onChange,
    keyboardState: keyboardState,
    noteKeyEvidence: noteKeyEvidence,
    setKeyboardOverride: setKeyboardOverride,
    hasKeyboard: function () { return keyboardState() === 'yes'; },
    onKeyboardDetected: null,   // 手机上首次确认"接了键盘"时的回调（用来露出快捷键入口）
    get current() { return current; },
    isPhone: function () { return current.kind === 'phone'; },
    isTablet: function () { return current.kind === 'tablet'; },
    isDesktop: function () { return current.kind === 'desktop'; }
  };
})(window);
