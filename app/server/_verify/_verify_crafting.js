'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_crafting.js —— 打制工艺独立验证（README §十五 近期任务 4 · v0.6.2 唯一缺独立 verify 的大模块）
// ----------------------------------------------------------------------
// 这套脚本断言的是**不变量关系**，不是"函数没报错"：
//   ① 材料链增量：各基础打制扣对材料、成品进背包，且开工料只扣一次（不重复扣）
//   ② 半成品保留：工序做到一半中断（未完工）→ player.craft 仍在、开工料与体力不退
//   ③ 断线可续：进度由 startedAt 墙钟推导，跨多次 tick 连续不丢，最终完工
//   ④ 崩刃/失败返工：失败时消耗返工料且**不退开工料**，断料则废活无成品
//   ⑤ 打制链终点（石斧→石矛）：缺前置（石斧）或缺料时被拒、不开工、不扣料；给齐则成
// 只读调用 world.startCraft / advanceCraft / finishCraft / tickTasks，不改这三个函数。
const world = require('../world');
world.init();

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}
const NO_DIGIT = /[0-9]/;

// 假时钟 + 固定随机：0.99 远超所有 failChance ⇒ 不崩刃，确定性完工；0 强制崩刃
let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;
const REAL_RAND = Math.random;
Math.random = () => 0.99;

const r = world.enterWorld({ name: '匠', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);

// 每次子测试把玩家状态归零，避免互相污染
function reset(mats, withAxe) {
  p.craft = null;
  p.task = null;  // enterWorld 现在会设移动任务，打制需要站着不动
  p.inventory = withAxe ? [{ type: 'stone_axe', quality: 'fair', edge: 'x', wear: 0 }] : [];
  p.materials = Object.assign(
    { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 },
    mats || {}
  );
  p.life.fatigue = 0;
}
function finishCraftNow() {
  const dur = p.craft.durationMs;
  FAKE = p.craft.startedAt + dur + 1000;   // 快进到超过工时（不依赖 TIME_SCALE）
  world.tickTasks();
}

// ======================================================================
console.log('=== 1. 材料链增量：各基础打制扣对料、成品进背包、开工料只扣一次 ===');
reset({ pebble: 1 });
let s1 = world.startCraft(id, 'stone_flake');
ok('石片开工成功', s1 && s1.ok);
ok('石片开工扣 1 卵石（pebble 1→0）', p.materials.pebble === 0, 'pebble=' + p.materials.pebble);
finishCraftNow();
ok('石片完工入背包', p.inventory.some(i => i.type === 'stone_flake'));
ok('石片完工后卵石仍 0（不重复扣）', p.materials.pebble === 0, 'pebble=' + p.materials.pebble);

reset({ pebble: 1 });
let s2 = world.startCraft(id, 'stone_ball');
ok('石球开工成功', s2 && s2.ok);
ok('石球开工扣 1 卵石', p.materials.pebble === 0);
finishCraftNow();
ok('石球完工入背包', p.inventory.some(i => i.type === 'stone_ball'));

reset({ wood: 1 }, true);   // 削木柄需先有石斧
let s3 = world.startCraft(id, 'wood_handle');
ok('削木杆开工成功（有石斧）', s3 && s3.ok);
ok('削木杆开工扣 1 直木（wood 1→0）', p.materials.wood === 0, 'wood=' + p.materials.wood);
finishCraftNow();
ok('木杆完工入背包', p.inventory.some(i => i.type === 'wood_handle'));

reset({});   // 剥树皮取纤维无用料声明
let s4 = world.startCraft(id, 'bark_fiber');
ok('剥纤维开工成功（无用料）', s4 && s4.ok);
finishCraftNow();
ok('纤维完工入背包', p.inventory.some(i => i.type === 'bark_fiber'));
ok('剥纤维不改动物料（无声明即不扣）', p.materials.pebble === 0 && p.materials.flint === 0);

// ======================================================================
console.log('=== 2. 半成品保留：做到一半中断 → 仍在、开工料与体力不退 ===');
reset({ pebble: 2, flint: 3 });   // 石斧：pebble2 + flint3，开工耗疲劳 10
let s5 = world.startCraft(id, 'stone_axe');
ok('石斧开工成功', s5 && s5.ok);
ok('石斧开工扣 2 卵石 + 3 燧石', p.materials.pebble === 0 && p.materials.flint === 0,
  `pebble=${p.materials.pebble} flint=${p.materials.flint}`);
ok('石斧开工耗体力（fatigue ≥ startFatigue=10）', p.life.fatigue >= 10, 'fatigue=' + p.life.fatigue.toFixed(1));
// 只推进到 40% 工时（跨过 25% 阶段但未完工）
const dur5 = p.craft.durationMs;
FAKE = p.craft.startedAt + dur5 * 0.4;
world.tickTasks();
ok('中断时 player.craft 仍在（半成品保留，未自动取消）', p.craft !== null);
ok('中断时已过至少一个工序节点（stage ≥ 1）', p.craft && p.craft.stage >= 1, 'stage=' + (p.craft && p.craft.stage));
ok('中断时开工料未退（卵石仍 0）', p.materials.pebble === 0);
ok('中断时体力未退（fatigue 仍 ≥ 10）', p.life.fatigue >= 10, 'fatigue=' + p.life.fatigue.toFixed(1));

// ======================================================================
console.log('=== 3. 断线可续：进度由 startedAt 推导，继续推进最终完工 ===');
// 续：直接快进到超过总工时，再 tick 一次 —— 应接着中断点完成（而非从头）
FAKE = p.craft.startedAt + dur5 + 1000;
world.tickTasks();
ok('续做后石斧完工（player.craft 清空）', p.craft === null);
ok('续做后石斧入背包（进度未丢）', p.inventory.some(i => i.type === 'stone_axe'));

// ======================================================================
console.log('=== 4. 崩刃/失败返工：消耗返工料、不退开工料、断料则废活无成品 ===');
Math.random = () => 0;   // 强制每个工序节点崩刃
reset({ pebble: 4, flint: 4 });   // 够开工(2+3) + 至少一个返工(1+1)
let s6 = world.startCraft(id, 'stone_axe');
ok('（崩刃测试）石斧开工成功', s6 && s6.ok);
const dur6 = p.craft.durationMs;
FAKE = p.craft.startedAt + dur6 * 0.4;   // 只跨过第一个阶段 → 触发一次崩刃返工
world.tickTasks();
ok('崩刃后仍在工序中（半成品保留）', p.craft !== null);
ok('崩刃消耗返工料（卵石 4→1：开工2+返工1）', p.materials.pebble === 1, 'pebble=' + p.materials.pebble);
ok('崩刃不退开工料（燧石 4→0：开工3+返工1，未回退）', p.materials.flint === 0, 'flint=' + p.materials.flint);
ok('崩刃无成品（石斧未成）', !p.inventory.some(i => i.type === 'stone_axe'));
Math.random = () => 0.99;   // 还原

// ======================================================================
console.log('=== 5. 打制链终点（石斧→石矛）：缺前置/缺料被拒，给齐则成 ===');
// 5a 缺前置石斧 → 被拒，且文案无数字（铁律1）
reset({ flint: 2, wood: 1, rope: 1 });   // 料齐但无石斧
let noAxe = world.startCraft(id, 'stone_spear');
ok('无石斧时 制作石矛 被拒（requiresAxe）', noAxe && noAxe.ok === false);
ok('无石斧拒绝文案无数字（铁律1）', noAxe && !NO_DIGIT.test(noAxe.error || ''), noAxe && noAxe.error);
ok('被拒时未落建 craft', p.craft === null);
ok('被拒时不扣料（flint/wood/rope 原样）',
  p.materials.flint === 2 && p.materials.wood === 1 && p.materials.rope === 1,
  `flint=${p.materials.flint} wood=${p.materials.wood} rope=${p.materials.rope}`);

// 5b 缺料（有斧但无燧石）→ 被拒、不开工、不扣料
reset({ wood: 1, rope: 1 }, true);   // 有斧，缺 flint
let noMat = world.startCraft(id, 'stone_spear');
ok('有斧缺料时 制作石矛 被拒', noMat && noMat.ok === false);
ok('缺料被拒未落建 craft', p.craft === null);
ok('缺料被拒不扣料（wood/rope 原样）', p.materials.wood === 1 && p.materials.rope === 1);

// 5c 给齐（斧 + 2燧石 + 1直木 + 1皮绳）→ 开工并完工
reset({ flint: 2, wood: 1, rope: 1 }, true);
let s7 = world.startCraft(id, 'stone_spear');
ok('给齐前置与料后 制作石矛 开工成功', s7 && s7.ok);
ok('石矛开工扣 2燧石+1直木+1皮绳',
  p.materials.flint === 0 && p.materials.wood === 0 && p.materials.rope === 0,
  `flint=${p.materials.flint} wood=${p.materials.wood} rope=${p.materials.rope}`);
finishCraftNow();
ok('石矛完工入背包（链终点打通）', p.inventory.some(i => i.type === 'stone_spear'));

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
Date.now = REAL_NOW;
Math.random = REAL_RAND;
if (fails) process.exitCode = 1;
