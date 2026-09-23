// _verify_keys.js — 客户端键位系统的**约束**测试（node client/_verify_keys.js）
//
// 为什么要测：keys.js 的两条硬约束（一键只能给一个功能 / 一个功能最多两个键）
// 全靠运行时保证，一旦写错就是"玩家按了没反应"或"一个键触发两件事"，而浏览器里很难重现。
// 这里用最小 DOM 桩把模块跑起来，只测**纯逻辑**（不测渲染）。
//
// 用法：node client/_verify_keys.js

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, 'keys.js');

// —— 最小 DOM / 存储桩 ——
const store = {};
const sandbox = {
  console,
  setTimeout, clearTimeout,
  requestAnimationFrame: () => 0,
  navigator: { getGamepads: () => [] },
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  },
  document: {
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, querySelectorAll: () => [] }),
    getElementById: () => null,
    body: { appendChild() {} },
    addEventListener() {}
  }
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(SRC, 'utf8'), sandbox, { filename: 'keys.js' });

const K = sandbox.MUDKeys;
if (!K) { console.error('FAIL · 模块没挂上 window.MUDKeys'); process.exit(1); }

let fail = 0;
const ok = (name, cond, extra) => {
  console.log((cond ? 'PASS' : 'FAIL') + ' · ' + name + (extra ? '  | ' + extra : ''));
  if (!cond) fail++;
};

// 1) 默认键位本身必须满足"一键一功能"
const seen = new Map();
let dup = null;
for (const a of K.ACTIONS) {
  for (const b of (K.bindings()[a.id] || [])) {
    if (!b) continue;
    const key = (b.p != null) ? 'p' + b.p : (b.ax != null ? 'a' + b.ax + ':' + b.dir : 'k' + b.k);
    if (seen.has(key)) dup = key + '（' + seen.get(key) + ' 与 ' + a.id + '）';
    seen.set(key, a.id);
  }
}
ok('默认键位没有一键多用', !dup, dup || '');

// 2) 一功能两键：主键 + 副键都要留得住
ok('采集默认有两个键（主 KeyE + 小键盘1）',
  (K.bindings().gather || []).filter(Boolean).length === 2,
  K.labelFor('gather'));
ok('键位标签可读', K.labelFor('gather').indexOf('E') === 0 && K.labelFor('gather').indexOf('小1') > 0, K.labelFor('gather'));

// 3) 一键一功能：把「饮水」主键改成 E，必须从「采集」手里把 E 收回来
const before = JSON.stringify(K.bindings().gather);
const r = K.setBinding('drink', 0, { k: 'KeyE' });
const gatherNow = K.bindings().gather;
ok('抢占：E 已从采集收回', r.tookFrom === 'gather' && !gatherNow.some(b => b && b.k === 'KeyE'), 'gather: ' + JSON.stringify(gatherNow));
ok('抢占：饮水拿到了 E', (K.bindings().drink[0] || {}).k === 'KeyE');
ok('抢占前采集确有两个键', JSON.parse(before).filter(Boolean).length === 2);

// 4) 同一动作内主键副键不能是同一个键
K.resetDefaults();
K.setBinding('gather', 1, { k: 'KeyE' });
const g2 = K.bindings().gather;
ok('同一动作内重复键会被顶掉', !(g2[0] && g2[0].k === 'KeyE' && g2[1] && g2[1].k === 'KeyE'), JSON.stringify(g2));

// 5) 手柄区与主键盘区互不冲突（Xbox/通用 USB 一套 standard mapping）
K.resetDefaults();
ok('手柄键默认存在（十字键 = 四方向赶路）',
  (K.bindings().moveN || []).some(b => b && b.p === 12));
K.setBinding('stop', 1, { p: 1 });
const close = K.bindings().close;
ok('手柄 B 键被抢占后，原主人那一槽被清空',
  !close.some(b => b && b.p === 1) && (K.bindings().stop[1] || {}).p === 1, JSON.stringify(close));

// 6) 清除与恢复默认
K.resetDefaults();
K.clearBinding('fish', 0);
ok('清除单槽', !K.bindings().fish[0]);
K.resetDefaults();
ok('恢复默认', (K.bindings().fish[0] || {}).k === 'KeyF');

// 7) 持久化：改动要落 localStorage
K.setBinding('search', 0, { k: 'KeyZ' });
ok('改动已落盘', String(store['mud_keybinds_v1'] || '').indexOf('KeyZ') > 0);

// 8) 动作表本身没有重复 id / 空动作
const ids = K.ACTIONS.map(a => a.id);
ok('动作 id 无重复', new Set(ids).size === ids.length);
ok('每个动作都有可执行内容', K.ACTIONS.every(a => a.cmd || a.fill || a.ui));

console.log(fail === 0 ? '\nALL PASS' : '\nFAILED: ' + fail);
process.exit(fail ? 1 : 0);
