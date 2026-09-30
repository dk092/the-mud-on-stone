'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_hunt_not_hostable.js —— S6 命门：狩猎本身永不托管（§3.8 第 2 条 / 设计稿 §八）
//   托管服务狩猎的**准备与善后**（修坑 / 搬石球 / 分肉），唯独替不了"这一仗"。
//   落点：world.startCraftFromHosting 顶部的「狩猎闸」。
const world = require('../world');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

world.init();
const fakeSocket = { data: {}, emit() {} };
const r = world.enterWorld(fakeSocket, { name: '猎手', role: 'member' });
const pid = r.player.id;

// ===== 一、狩猎家族指令一律被「狩猎闸」拒绝 =====
console.log('== 1. 狩猎指令不可托管（命门：拒绝分支必须存在）==');
const huntHints = ['托管 围猎', '托管 狩猎', '托管 驱赶', '托管 刺杀', '托管 呐喊', '托管 投放滚石', '托管 猎雄'];
for (const h of huntHints) {
  const res = world.startCraftFromHosting(pid, h);
  ok(`拒绝「${h}」→ ok=false`, !!(res && res.ok === false), JSON.stringify(res));
  ok(`拒绝「${h}」→ 文案点明"狩猎没法托管"`, !!(res && /狩猎没法托管/.test(res.error || '')), JSON.stringify(res && res.error));
}

// ===== 二、正向对照：可托管的狩猎侧三件 / 打制 / 施工 不被狩猎闸误伤 =====
console.log('== 2. 可托管项不被狩猎闸误伤 ==');
const okHints = ['托管 维护陷阱', '托管 搬运石球', '托管 分肉', '托管 建陷阱', '托管 做肉干'];
for (const h of okHints) {
  const res = world.startCraftFromHosting(pid, h);
  // 不得落在「狩猎没法托管」这句上（它们各有各的前置校验，但不是狩猎闸）
  ok(`「${h}」未被狩猎闸误伤`, !(res && res.ok === false && /狩猎没法托管/.test(res.error || '')),
    JSON.stringify(res && res.error));
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
