'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_stone_spear.js
// 验证「石矛制作」全链路（代码此前已实现，本脚本确认其可用）：
//   1) 无石斧时 '制作石矛' 被拒（requiresAxe）；
//   2) 备齐 石斧 + 2燧石 + 1直木柄 + 1皮绳 后开工，player.craft 落建；
//   3) 托管 4.5h 后 tickTasks 完工，石矛入背包；
//   4) 行囊双档能看到这支石矛。
//
// 用假时钟 + 固定随机数，使"打 4.5h"可确定性复现、且杜绝崩刃干扰完工判定。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
const DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;
const REAL_RAND = Math.random;
Math.random = () => 0.99; // > failChance(0.30) → 不触发崩刃废品，保证确定性完工

const world = require(path.join(PROJ, 'world'));
world.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

const r = world.enterWorld({ name: '持', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
assert(!!p, '测试角色进入世界');
p.task = null;   // 清除自动归家引导任务（startGoHome）
p.life.fatigue = 0; // 体力充裕

// ===== 1) 无石斧应被拒 =====
let noAxe = world.command(id, '制作石矛');
assert(noAxe && noAxe.ok === false, '无石斧时 制作石矛 被拒（requiresAxe）');

// ===== 2) 备料后开工 =====
p.inventory.push({ type: 'stone_axe', quality: 'fair', edge: '平直有小缺' });
p.materials = { pebble: 0, flint: 2, wood: 1, rope: 1 };
let start = world.command(id, '制作石矛');
assert(start && start.ok, '备齐石斧+料后 制作石矛 开工成功');
assert(p.craft && p.craft.type === 'stone_spear', 'player.craft 已落建为 stone_spear');
assert(typeof p.craft.startedAt === 'number', 'craft.startedAt 已记录（墙钟）');

// ===== 3) 托管 4.5h 后完工 =====
const CRAFT_MS = 4.5 * 3600 * 1000;
FAKE += CRAFT_MS + 1000; // 快进到超过工时
world.tickTasks();        // 推进所有进行中的打制
assert(p.craft === null, '完工后 player.craft 清空');
assert(p.inventory.some(i => i.type === 'stone_spear'), '石矛已入背包');
const spear = p.inventory.find(i => i.type === 'stone_spear');
assert(['fine', 'fair', 'rough'].includes(spear.quality), '石矛带成色 quality（精/良/粗）');

// ===== 4) 行囊能看到石矛 =====
let inv = world.command(id, '行囊');
const invText = (inv && inv.lines || []).join(' ');
assert(invText.includes('石矛'), '行囊文案中出现"石矛"');

Date.now = REAL_NOW;
Math.random = REAL_RAND;
if (process.exitCode) { console.log('\nSTONE SPEAR VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nSTONE SPEAR VERIFY: ALL OK ✅');
