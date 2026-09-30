'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const td = require('../tickDispatcher');

let fails = 0;
function ok(label, cond) {
  if (cond) console.log(`  OK  ${label}`);
  else { console.log(`  FAIL ${label}`); fails++; }
}
function assert(label, fn) {
  try { ok(label, fn()); } catch (e) { console.log(`  FAIL ${label} — ${e.message}`); fails++; }
}

console.log('== 1. start 注册 + describe ==');
assert('describe 空数组', () => td.describe().length === 0);
assert('count 为 0', () => td.count() === 0);

let firedA = 0, firedB = 0;
td.start('test:A', 200, () => firedA++);
td.start('test:B', 300, () => firedB++);
assert('count = 2', () => td.count() === 2);
const desc = td.describe();
assert('describe 返回 2 项', () => desc.length === 2);
assert('name 正确', () => desc[0].name === 'test:A' && desc[1].name === 'test:B');
assert('intervalMs 正确', () => desc[0].intervalMs === 200 && desc[1].intervalMs === 300);
assert('nextInSec 是非负整数', () => desc[0].nextInSec >= 0 && desc[1].nextInSec >= 0);

console.log('== 2. stop 单个 ==');
td.stop('test:A');
assert('stop 后 count = 1', () => td.count() === 1);
assert('stop 后只留 B', () => td.describe()[0].name === 'test:B');

console.log('== 3. stopAll 清场 ==');
td.stopAll();
assert('stopAll 后 count = 0', () => td.count() === 0);

console.log('== 4. 重复注册同 name 跳过 ==');
td.start('dup', 100, () => {});
td.start('dup', 100, () => {});
assert('同 name 只注册 1 个', () => td.count() === 1);

td.stopAll();

console.log('== 5. stopAll 返回空 + 再次 start 可复开 ==');
assert('stopAll 后 describe 空', () => td.describe().length === 0);
td.start('reopen', 5000, () => {});
assert('stopAll 后再 start 成功', () => td.count() === 1);
td.stop('reopen');
assert('stop 后 count 回到 0', () => td.count() === 0);

if (fails > 0) {
  console.log(`\n_tickDispatcher FAIL × ${fails}`);
  process.exitCode = 1;
} else {
  console.log('\n== _verify_tickDispatcher 完成 ==\nALL OK ✅');
}
