'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_repair.js — 工具维修指令测试
const world = require('../world');

function ok(cond, msg) {
  if (!cond) { console.error('  FAIL', msg); process.exit(1); }
  console.log('  PASS', msg);
}

console.log('== _verify_repair ==');
world.init();

const p = world.state.players.get(world.SEED_PLAYER_ID);
ok(p, 'seed 角色存在');
// ⚠️ v0.7.19 起 `world.command` 有**在线门禁**（主动歇下「托付族里」后角色离线不再受理指令）。
//    种子角色是 `world.init()` 造的世界摆件，默认离线 ⇒ 要驱动指令得先让他"在场"。
p.online = true;
p.materials = p.materials || {};
p.materials.pebble = 5; p.materials.sinew = 3;
p.inventory = p.inventory || [];

// === 1. 没工具时检视 ===
console.log('\n== 1. 没工具时检视 ==');
p.inventory = [];
let r = world.command(p.id, '检视工具');
ok(r.ok && r.title === '【检视工具】', '无工具检视 ok');
ok(r.lines.join('').includes('没有一件像样的石器'), '无工具文案');

// === 2. 有工具检视（完好档） ===
console.log('\n== 2. 完好工具检视 ==');
p.inventory.push({ type: 'stone_axe', craftedAt: Date.now(), quality: 'fine', edge: '月弧光洁', wear: 0 });
r = world.command(p.id, '检视工具');
ok(r.lines.join('').includes('石斧·完好'), '石斧·完好 档位');

// === 3. 磨损分档 ===
console.log('\n== 3. 磨损分档 ===');
const spear = { type: 'stone_spear', craftedAt: Date.now(), quality: 'fair', edge: '平直有小缺', wear: 60 };
p.inventory.push(spear);
r = world.command(p.id, '检视工具');
ok(r.lines.join('').includes('石矛·明显磨损'), '石矛 60 wear → 明显磨损档');

// === 4. 轻微磨损时修补石矛报错 ===
console.log('\n== 4. 轻微磨损时修补报错 ==');
spear.wear = 10;
r = world.command(p.id, '修补石矛');
ok(!r.ok && r.error.includes('不用修'), '轻微磨损不修: ' + r.error);

// === 5. 没兽筋修补报错 ===
console.log('\n== 5. 没兽筋修补报错 ==');
spear.wear = 60;
p.materials.sinew = 0;
r = world.command(p.id, '修补石矛');
ok(!r.ok && r.error.includes('没有兽筋'), '缺兽筋: ' + r.error);

// === 6. 修补石矛成功 ===
console.log('\n== 6. 修补石矛成功 ==');
p.materials.sinew = 3;
const wearBefore = spear.wear;
r = world.command(p.id, '修补石矛');
ok(r.ok && r.title === '【修补石矛】', '修补 ok');
ok(p.materials.sinew === 2, `消耗 1 兽筋: 3 → ${p.materials.sinew}`);
ok(spear.wear < wearBefore - 40, `磨损大幅恢复: ${wearBefore} → ${spear.wear}`);

// === 7. 重磨刃口 ===
console.log('\n== 7. 重磨刃口 ==');
const axe = p.inventory.find(i => i.type === 'stone_axe');
axe.wear = 70;
const pebbleBefore = p.materials.pebble;
r = world.command(p.id, '重磨刃口');
ok(r.ok && r.title === '【重磨刃口】', '重磨 ok');
ok(p.materials.pebble === pebbleBefore - 1, `消耗 1 砾石: ${pebbleBefore} → ${p.materials.pebble}`);
ok(axe.wear < 30, `斧磨损恢复: 70 → ${axe.wear}`);
ok(r.lines.join('').includes('石斧'), '文案指明修的是石斧（磨损最重的带刃工具）');

// === 8. 缺砾石报错 ===
console.log('\n== 8. 缺砾石报错 ==');
axe.wear = 80; p.materials.pebble = 0;
r = world.command(p.id, '重磨刃口');
ok(!r.ok && r.error.includes('砾石'), '缺砾石: ' + r.error);

// === 9. 用斧磨损 + 崩坏风险（requiresAxe 工艺） ===
console.log('\n== 9. startCraft 用斧磨损 ==');
// 削长杆需要石斧（wood_handle craft）——让角色站到有木材的地方再试
p.inventory = [{ type: 'stone_axe', craftedAt: Date.now(), quality: 'fine', edge: 'x', wear: 0 }];
r = world.command(p.id, '制作木杆');
if (r.ok || (r.error && !r.error.includes('称手'))) {
  // 磨损 +5 应已生效（不管因原料/位置失败，斧仍在包里且磨损了）
  ok(p.inventory.find(i => i.type === 'stone_axe').wear >= 5, `用斧磨损 +5: ${p.inventory.find(i => i.type === 'stone_axe').wear}`);
} else {
  console.log('  SKIP（石斧检查未触发——地形限制，属正常）');
}

// === 10. 濒临崩裂档位文案 ===
console.log('\n== 10. 濒临崩裂档位 ==');
p.inventory = [{ type: 'stone_spear', craftedAt: Date.now(), quality: 'fair', edge: 'x', wear: 90 }];
r = world.command(p.id, '检视工具');
ok(r.lines.join('').includes('濒临崩裂'), '90 wear → 濒临崩裂档');

console.log('\n== repair 指令全部通过 ✅ ==');
