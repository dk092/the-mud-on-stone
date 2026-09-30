'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_travois_notice.js —— 拖架被拖走的叙事可见性（待议清单 B2 · 只做看见，不做归属锁）
// ----------------------------------------------------------------------
// 不变量：
//   ① 主人的架子被别人"拉起"时，记录 lastTakenBy / lastTakenAt / lastTakenFrom（仅叙事）
//   ② 主人"查看拖架"能看到一句"拖痕"叙事，且**不含真名、不含数字**（知识私有 + 铁律1）
//   ③ 无归属锁：被拖走后，主人仍能把自己的架子拉回来（attachedTo 可以被任何人改）
//   ④ 记录落盘：save → 破坏内存 → restore 后仍能读回 lastTakenBy（跨重启认人）
// 严禁：不加权限检查、不加确认框、不阻止任何人拖走（AGENTS.md 第7条）。
const world = require('../world');
world.init();
const transport = require('../transport');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}
const NO_DIGIT = /[0-9]/;

let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;

const o = world.enterWorld({ name: '主', role: 'member' });
const p = world.enterWorld({ name: '客', role: 'member' });
const owner = world.state.players.get(o.player.id);
const taker = world.state.players.get(p.player.id);

// ======================================================================
console.log('=== 1. 主人造架 → 松架撂原处 → 客人拉起（真实命令路径）===');
const t = transport.craft(owner, FAKE);
ok('主人造出拖架，ownerId = 主人', !!t && t.ownerId === owner.id);
ok('造好时 attachedTo = 主人', t.attachedTo === owner.id);

transport.detach(owner);
ok('松架后撂在原地（attachedTo = null）', t.attachedTo === null);

taker.x = owner.x; taker.y = owner.y;   // 客人走到架子旁
const pull = world.command(taker.id, '拉起');
ok('客人「拉起」成功', pull && pull.ok);
ok('拉起后 attachedTo = 客人（被拖走）', t.attachedTo === taker.id);
ok('记录 lastTakenBy = 客人', t.lastTakenBy === taker.id);
ok('记录 lastTakenFrom = 拖走前位置', t.lastTakenFrom && typeof t.lastTakenFrom.x === 'number');

// ======================================================================
console.log('=== 2. 主人查看：看见拖痕叙事，无真名、无数字 ===');
const view = world.command(owner.id, '查看拖架');
const vtext = (view && view.lines || []).join(' ');
ok('主人查看能看到"拖痕"叙事', /拖痕/.test(vtext), vtext.slice(0, 48));
ok('叙事不含客人真名（知识私有）', !vtext.includes(taker.name), vtext.slice(0, 48));
ok('叙事无数字（铁律1）', !NO_DIGIT.test(vtext));

// ======================================================================
console.log('=== 3. 无归属锁：主人仍能拉回自己的架子 ===');
const back = transport.attach(owner, t);
ok('主人仍能 attach 自己的拖架（无锁）', back && back.ok);
ok('拉回后 attachedTo = 主人', t.attachedTo === owner.id);
// 客人此时也能再拖（任何人都能拖），证明没有加权限门
const again = transport.attach(taker, t);
ok('客人仍能将架子拖走（无锁）', again && again.ok && t.attachedTo === taker.id);

// ======================================================================
console.log('=== 4. 记录持久化：save → 破坏内存 → restore 读回 ===');
transport.save();
t.lastTakenBy = null;   // 破坏内存，逼 restore 从文件恢复
transport.restore();
const reloaded = transport.byOwner(owner.id);
ok('restore 后仍读回 lastTakenBy（跨重启认人）', reloaded && reloaded.lastTakenBy === taker.id,
  'lastTakenBy=' + (reloaded && reloaded.lastTakenBy));

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
Date.now = REAL_NOW;
if (fails) process.exitCode = 1;
