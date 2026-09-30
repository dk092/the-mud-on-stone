// keys.js — 可重映射的快捷键 / 手柄系统
//
// 约束（用户定案）：
//   ① **一个按键只能关联一个功能**（不能两个功能抢同一个键）；
//   ② **一个功能最多两个按键**（主键 + 副键，模仿场景游戏的 Primary / Secondary）；
//   ③ 键位分三个区：主键盘 26 字母等、小键盘 Numpad 区、手柄（通用 USB / Xbox 走同一套 standard mapping）；
//   ④ 只在**有实体键盘**的设备上露出（PC 默认开，手机/平板靠证据或手动开启——见 device.js）。
//
// 键位用 `KeyboardEvent.code`（**物理键位**），所以主键盘的 E 与小键盘的 1 天然不冲突，
// 换键盘布局（AZERTY / 德式）也不会错位。
//
// ⚠️ 服务端文案里**不许出现具体按键**：键位可被玩家改掉，写死就变成错误引导。
//    服务端只说指令名（"采集"），键位由本模块渲染到按钮上。

(function (global) {
  'use strict';

  const STORE_KEY = 'mud_keybinds_v1';

  // ============ 动作表 ============
  // cmd  = 直接发送的指令文本；fill = 填入输入框等玩家补充；ui = 界面动作
  const ACTIONS = [
    { id: 'observe', label: '观察', cmd: '观察', group: '生存' },
    { id: 'gather', label: '采集', cmd: '采集', group: '生存' },
    { id: 'drink', label: '饮水', cmd: '饮水', group: '生存' },
    { id: 'fish', label: '捕鱼', cmd: '捕鱼', group: '生存' },
    { id: 'search', label: '搜索', cmd: '搜索', group: '生存' },
    { id: 'record', label: '记录', cmd: '记录', group: '生存' },
    { id: 'life', label: '生命状态', cmd: '生命状态', group: '生存' },
    { id: 'stop', label: '停止', cmd: '停止', group: '生存' },
    { id: 'help', label: '帮助', cmd: '帮助', group: '生存' },

    { id: 'say', label: '说…（填入输入框）', fill: '说 ', group: '协作' },

    { id: 'moveN', label: '北行半时', cmd: '向北走30分钟 托管 目的探索', group: '赶路' },
    { id: 'moveS', label: '南行半时', cmd: '向南走30分钟 托管 目的探索', group: '赶路' },
    { id: 'moveW', label: '西行半时', cmd: '向西走30分钟 托管 目的探索', group: '赶路' },
    { id: 'moveE', label: '东行半时', cmd: '向东走30分钟 托管 目的探索', group: '赶路' },

    { id: 'map', label: '岩壁刻痕（地图）', ui: 'map', group: '界面' },
    { id: 'mapMe', label: '定位到我', ui: 'mapMe', group: '界面' },
    { id: 'mapAll', label: '全图', ui: 'mapAll', group: '界面' },
    { id: 'close', label: '关闭遮罩', ui: 'close', group: '界面' },
    { id: 'focus', label: '聚焦输入框', ui: 'focus', group: '界面' },
    { id: 'clear', label: '清空输入框', ui: 'clear', group: '界面' },
    { id: 'keys', label: '键位设置', ui: 'keys', group: '界面' }
  ];

  // 默认键位：主键盘 + 小键盘 + 手柄各占一档，演示"一个功能两个键"
  const DEFAULTS = {
    observe: [{ k: 'KeyQ' }, { k: 'Numpad0' }],
    gather: [{ k: 'KeyE' }, { k: 'Numpad1' }],
    drink: [{ k: 'KeyR' }, { k: 'Numpad2' }],
    fish: [{ k: 'KeyF' }, null],
    search: [{ k: 'KeyC' }, null],
    record: [{ k: 'KeyG' }, null],
    life: [{ k: 'KeyH' }, null],
    stop: [{ k: 'KeyX' }, null],
    help: [{ k: 'Slash' }, null],
    say: [{ k: 'KeyT' }, null],
    moveN: [{ k: 'KeyW' }, { p: 12 }],
    moveS: [{ k: 'KeyS' }, { p: 13 }],
    moveW: [{ k: 'KeyA' }, { p: 14 }],
    moveE: [{ k: 'KeyD' }, { p: 15 }],
    map: [{ k: 'KeyM' }, { p: 8 }],
    mapMe: [{ k: 'KeyP' }, null],
    mapAll: [{ k: 'KeyN' }, null],
    close: [{ k: 'Escape' }, { p: 1 }],
    focus: [{ k: 'Enter' }, null],     // 输入框外按回车 = 回到输入框
    clear: [null, null],
    keys: [{ k: 'F1' }, { p: 9 }]
  };

  // 手柄 standard mapping（Xbox / 通用 USB 一致）
  const PAD_BTN_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', '返回', '开始', '左摇杆', '右摇杆', '↑', '↓', '←', '→', 'Guide'];
  const PAD_AXIS_NAMES = [['左摇杆 ←', '左摇杆 →'], ['左摇杆 ↑', '左摇杆 ↓'], ['右摇杆 ←', '右摇杆 →'], ['右摇杆 ↑', '右摇杆 ↓']];

  // ============ 绑定存储 ============
  let binds = load();

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        // 与 ACTIONS 对齐，缺的补默认
        const out = {};
        for (const a of ACTIONS) {
          out[a.id] = Array.isArray(raw[a.id]) ? raw[a.id].slice(0, 2) : (DEFAULTS[a.id] || [null, null]).slice();
          while (out[a.id].length < 2) out[a.id].push(null);
        }
        return out;
      }
    } catch (e) {}
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(binds)); } catch (e) {}
  }
  function resetDefaults() {
    binds = JSON.parse(JSON.stringify(DEFAULTS));
    save();
  }

  // ============ 键位标签 ============
  function codeToLabel(code) {
    if (code.indexOf('padax:') === 0) {
      const [, ai, dir] = code.split(':');
      const pair = PAD_AXIS_NAMES[Number(ai)];
      return pair ? pair[Number(dir) > 0 ? 1 : 0] : code;
    }
    const m = /^Key([A-Z])$/.exec(code); if (m) return m[1];
    const d = /^Digit(\d)$/.exec(code); if (d) return d[1];
    const n = /^Numpad(\d)$/.exec(code); if (n) return '小' + n[1];
    const map = {
      Escape: 'Esc', Enter: 'Enter', Space: '空格', Tab: 'Tab', Backspace: '退格',
      Slash: '/', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Minus: '-', Equal: '=',
      BracketLeft: '[', BracketRight: ']', Backslash: '\\'
    };
    if (map[code]) return map[code];
    const ar = /^Arrow(Up|Down|Left|Right)$/.exec(code);
    if (ar) return ({ Up: '↑', Down: '↓', Left: '←', Right: '→' })[ar[1]];
    if (/^F\d{1,2}$/.test(code)) return code;
    return code;
  }
  function padLabel(idx) { return PAD_BTN_NAMES[idx] != null ? '手柄 ' + PAD_BTN_NAMES[idx] : '手柄 ' + idx; }

  function bindingLabel(b) {
    if (!b) return '';
    if (b.p != null) return padLabel(b.p);
    if (b.ax != null) {
      const pair = PAD_AXIS_NAMES[b.ax];
      return pair ? pair[b.dir > 0 ? 1 : 0] : '摇杆';
    }
    return codeToLabel(b.k || '');
  }
  function bindingKey(b) {
    if (!b) return null;
    if (b.p != null) return 'p' + b.p;
    if (b.ax != null) return 'a' + b.ax + ':' + (b.dir > 0 ? 1 : -1);
    return 'k' + b.k;
  }
  // 动作当前的键位文本（"E / 小1"），给按钮角标用
  function labelFor(actionId) {
    const arr = binds[actionId] || [];
    return arr.filter(Boolean).map(bindingLabel).join(' / ');
  }
  function actionById(id) { return ACTIONS.find(a => a.id === id) || null; }

  // 查某个键位被谁占了（返回 {actionId, slot} 或 null）
  function ownerOf(b) {
    const key = bindingKey(b);
    if (!key) return null;
    for (const a of ACTIONS) {
      const arr = binds[a.id] || [];
      for (let s = 0; s < arr.length; s++) {
        if (arr[s] && bindingKey(arr[s]) === key) return { actionId: a.id, slot: s };
      }
    }
    return null;
  }

  // 绑定：一个键只能属于一个功能 → 抢占时把原主人的那一槽清掉
  function setBinding(actionId, slot, b) {
    if (!binds[actionId]) binds[actionId] = [null, null];
    const owner = ownerOf(b);
    if (owner && owner.actionId !== actionId) {
      binds[owner.actionId][owner.slot] = null;
    }
    // 同一动作内部防重复（主键副键不能是同一个键）
    const other = 1 - slot;
    const ob = binds[actionId][other];
    if (ob && bindingKey(ob) === bindingKey(b)) binds[actionId][other] = null;
    binds[actionId][slot] = b;
    save();
    return { ok: true, tookFrom: owner && owner.actionId !== actionId ? owner.actionId : null };
  }
  function clearBinding(actionId, slot) {
    if (!binds[actionId]) return;
    binds[actionId][slot] = null;
    save();
  }

  // ============ 触发 ============
  let enabled = true;
  let onActionCb = null;
  let capturing = null;      // { actionId, slot } —— 正在等玩家按一个键
  let padPrev = [];
  let padAxisPrev = [];

  function typingNow(e) {
    const t = e && e.target;
    if (!t) return false;
    const tag = (t.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
  }

  function fire(actionId, via) {
    const a = actionById(actionId);
    if (!a || !onActionCb) return;
    onActionCb(a, via || '');
  }

  function matchKeyCode(code) {
    for (const a of ACTIONS) {
      const arr = binds[a.id] || [];
      for (let s = 0; s < arr.length; s++) {
        const b = arr[s];
        if (b && b.k === code) return a.id;
      }
    }
    return null;
  }

  function onKeyDown(e) {
    // 捕获模式：吃掉这一次按键，当作新绑定
    if (capturing) {
      e.preventDefault();
      if (e.code === 'Escape') { endCapture(); return; }   // Esc = 取消改键
      const b = { k: e.code };
      const r = setBinding(capturing.actionId, capturing.slot, b);
      if (r.tookFrom) {
        const oa = actionById(r.tookFrom);
        toast('已从「' + (oa ? oa.label : r.tookFrom) + '」收回这个键（一键只能给一个功能）');
      }
      endCapture();
      return;
    }

    if (!enabled) return;
    if (typingNow(e)) return;            // 输入时不当快捷键（Enter 发送由 app.js 自己处理）
    if (e.isComposing) return;           // 输入法合成中
    if (e.ctrlKey || e.metaKey || e.altKey) return;  // 让浏览器快捷键（复制/刷新）先走

    // 手机上"接了键盘"的证据：在输入框之外敲了物理键
    if (global.MUDDevice && /^(Key|Digit|Numpad|Arrow|F\d)/.test(e.code)) {
      global.MUDDevice.noteKeyEvidence();
    }

    const id = matchKeyCode(e.code);
    if (!id) return;
    e.preventDefault();
    fire(id, 'key');
  }

  // ============ 手柄 ============
  function pollPad() {
    if (!global.navigator || !navigator.getGamepads) return;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;

      // 捕获模式：手柄按钮也能当绑定
      if (capturing) {
        for (let i = 0; i < gp.buttons.length; i++) {
          if (gp.buttons[i].pressed && !padPrev[i]) {
            setBinding(capturing.actionId, capturing.slot, { p: i });
            endCapture();
            break;
          }
        }
        for (let ai = 0; ai < Math.min(4, gp.axes.length); ai++) {
          const v = gp.axes[ai];
          if (Math.abs(v) > 0.75) {
            setBinding(capturing.actionId, capturing.slot, { ax: ai, dir: v > 0 ? 1 : -1 });
            endCapture();
            break;
          }
        }
        padPrev = gp.buttons.map(b => b.pressed);
        continue;
      }

      if (!enabled) { padPrev = gp.buttons.map(b => b.pressed); continue; }
      if (typingNow({ target: document.activeElement })) { padPrev = gp.buttons.map(b => b.pressed); continue; }

      // 按钮（按下沿）
      for (let i = 0; i < gp.buttons.length; i++) {
        const down = gp.buttons[i].pressed;
        if (down && !padPrev[i]) {
          for (const a of ACTIONS) {
            const arr = binds[a.id] || [];
            if (arr.some(b => b && b.p === i)) { fire(a.id, 'pad'); break; }
          }
        }
      }
      padPrev = gp.buttons.map(b => b.pressed);

      // 摇杆（推到底算一次）
      for (let ai = 0; ai < Math.min(4, gp.axes.length); ai++) {
        const v = gp.axes[ai];
        const dir = v > 0.75 ? 1 : (v < -0.75 ? -1 : 0);
        if (dir && padAxisPrev[ai] !== dir) {
          for (const a of ACTIONS) {
            const arr = binds[a.id] || [];
            if (arr.some(b => b && b.ax === ai && b.dir === dir)) { fire(a.id, 'pad'); break; }
          }
        }
        padAxisPrev[ai] = dir;
      }
      break;   // 只认第一个手柄
    }
  }

  // ============ 设置面板 ============
  let overlay = null;
  function toast(msg) {
    let t = document.getElementById('keys-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'keys-toast';
      t.className = 'keys-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(t._t);
    t._t = setTimeout(() => { t.hidden = true; }, 3200);
  }

  function beginCapture(actionId, slot) {
    capturing = { actionId, slot };
    renderPanel();
    const box = document.getElementById('keys-capture');
    if (box) {
      box.hidden = false;
      box.textContent = '请按下要绑定的键（或手柄按钮）——Esc 取消';
    }
  }
  function endCapture() {
    capturing = null;
    const box = document.getElementById('keys-capture');
    if (box) box.hidden = true;
    renderPanel();
  }

  function renderPanel() {
    if (!overlay) return;
    const groups = {};
    for (const a of ACTIONS) (groups[a.group] = groups[a.group] || []).push(a);
    let html = `<div class="keys-modal">
      <div class="keys-head">
        <h3>键位设置</h3>
        <span class="hint">一个键只能给一个功能；一个功能最多两个键（主键 / 副键）。键位存本地，换设备不互通。</span>
        <button type="button" id="keys-close" class="admin-btn">关闭</button>
      </div>
      <div class="keys-capture" id="keys-capture" hidden></div>
      <div class="keys-body">`;
    for (const g of Object.keys(groups)) {
      html += `<div class="keys-group"><h4>${g}</h4>`;
      for (const a of groups[g]) {
        const arr = binds[a.id] || [null, null];
        html += `<div class="keys-row">
          <span class="keys-name">${a.label}</span>`;
        for (let s = 0; s < 2; s++) {
          const b = arr[s];
          html += `<button type="button" class="keys-slot ${capturing && capturing.actionId === a.id && capturing.slot === s ? 'waiting' : ''}"
            data-act="${a.id}" data-slot="${s}">${b ? bindingLabel(b) : '<i>空</i>'}</button>
            ${b ? `<button type="button" class="keys-clear" data-clear="${a.id}" data-slot="${s}" title="清除">×</button>` : '<span class="keys-clear"></span>'}`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
    html += `</div>
      <div class="keys-foot">
        <label class="admin-toggle"><input type="checkbox" id="keys-force"> 我接了实体键盘（手机 / 平板也启用快捷键）</label>
        <label class="admin-toggle"><input type="checkbox" id="keys-enable" checked> 启用快捷键</label>
        <button type="button" id="keys-reset" class="admin-btn">恢复默认</button>
      </div>
      <p class="hint">手柄走 standard mapping（Xbox 与通用 USB 一致）：A/B/X/Y、LB/RB/LT/RT、十字键、双摇杆、开始/返回。</p>
    </div>`;
    overlay.innerHTML = html;

    overlay.querySelectorAll('.keys-slot').forEach(btn => {
      btn.onclick = () => beginCapture(btn.dataset.act, Number(btn.dataset.slot));
    });
    overlay.querySelectorAll('[data-clear]').forEach(btn => {
      btn.onclick = () => { clearBinding(btn.dataset.clear, Number(btn.dataset.slot)); renderPanel(); };
    });
    document.getElementById('keys-close').onclick = closePanel;
    document.getElementById('keys-reset').onclick = () => { resetDefaults(); renderPanel(); toast('已恢复默认键位'); };
    const en = document.getElementById('keys-enable');
    en.checked = enabled;
    en.onchange = () => setEnabled(en.checked);
    const fo = document.getElementById('keys-force');
    if (global.MUDDevice) {
      const forced = localStorage.getItem('mud_force_keyboard');
      fo.checked = forced === '1';
      fo.onchange = () => { global.MUDDevice.setKeyboardOverride(fo.checked ? true : null); toast(fo.checked ? '已强制启用' : '回到自动判定'); };
    } else fo.disabled = true;
  }

  function openPanel() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'keys-overlay';
      overlay.className = 'keys-overlay';
      overlay.addEventListener('click', (e) => { if (e.target === overlay) closePanel(); });
      document.body.appendChild(overlay);
    }
    overlay.hidden = false;
    renderPanel();
  }
  function closePanel() { if (overlay) overlay.hidden = true; if (capturing) endCapture(); }

  function setEnabled(v) { enabled = !!v; }
  function isEnabled() { return enabled; }

  // ============ 初始化 ============
  function init(opts) {
    onActionCb = (opts && opts.onAction) || null;
    window.addEventListener('keydown', onKeyDown);
    // 手柄没有"connect"之外的事件，只能轮询
    const loop = () => { pollPad(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    window.addEventListener('gamepadconnected', (e) => toast('手柄已连接：' + ((e && e.gamepad && e.gamepad.id) || '未知设备')));
  }

  global.MUDKeys = {
    ACTIONS, DEFAULTS,
    init, openPanel, closePanel, renderPanel,
    bindings: () => binds,
    setBinding, clearBinding, resetDefaults,
    labelFor, actionById, bindingLabel, ownerOf,
    setEnabled, isEnabled, toast
  };
})(window);
