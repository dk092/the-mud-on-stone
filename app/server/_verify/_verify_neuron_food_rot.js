'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_neuron_food_rot.js —— v0.7.21 坏食管理神经元（food_rot_guard）
// 【为什么要有这份验证】沿用 seed_curious 的规矩：断言"关系不变量"，不是"函数没报错"。
//   最关键的不变量：
//   ① 不会辨食（FOOD_SAFETY 门关着）的人 → 永不 firing（铁律 8 第一类：脑子里没有"这肉要坏了"的念头）。
//   ② 吃食都新鲜（FOOD_ROT < 50，门关着） → 永不 firing（别去烦正常玩家）。
//   ③ 认得 + 有馊肉 → firing；托管（HOSTED）把强度推到"动手"那一档（提醒 vs 动手的档位差）。
//   ④ 托管 cleanup 真把坏食清掉（countSpoiledFood / clearSpoiledFood）。
const life = require('../life');
const world = require('../world');
const neuron = require('../neuron');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { makeFoodRotGuardNeuron } = require('../neuron/core');
const SCHEMES = require('../neuron/schemes').SCHEMES;

world.init();   // 让 larder/storeAt 可用（foodRotRaw 会查脚下仓）

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const now = Date.now();
// 远超 MAX_SPOIL_MS(240 天) 的存放时长：任何气温下都判为发馊（不依赖 temperature 缩放，测例稳定）
const STALE = 250 * DAY;

console.log('=== 1. FOOD_ROT / FOOD_SAFETY 归一化都在 [0,100] ===');
ok('FOOD_ROT: 全新鲜(soonest=1,spoiled=0) = 0', normalize(DENDRITES.FOOD_ROT, { soonest: 1, spoiled: 0 }) === 0);
ok('FOOD_ROT: 半保质期(soonest=0.5) = 50', normalize(DENDRITES.FOOD_ROT, { soonest: 0.5, spoiled: 0 }) === 50);
ok('FOOD_ROT: 将坏(soonest=0) = 100', normalize(DENDRITES.FOOD_ROT, { soonest: 0, spoiled: 0 }) === 100);
ok('FOOD_ROT: 已有馊肉(spoiled>0) = 100（一票到底）', normalize(DENDRITES.FOOD_ROT, { soonest: 0.9, spoiled: 2 }) === 100);
ok('FOOD_ROT: 缺失/非对象 = 0（无事可担心）', normalize(DENDRITES.FOOD_ROT, null) === 0 && normalize(DENDRITES.FOOD_ROT, 7) === 0);
ok('FOOD_SAFETY: 认得 = 100', normalize(DENDRITES.FOOD_SAFETY, true) === 100);
ok('FOOD_SAFETY: 不认得 = 0', normalize(DENDRITES.FOOD_SAFETY, false) === 0);

console.log('=== 2. foodRotRaw：身边吃食的腐坏紧迫度（行囊口径）===');
// 馊肉 2 份（存了 250 天，任何气温下都馊）+ 新鲜野果 3 份（1h 前）
const playerWithRot = {
  id: 'p_rot', x: 5000, y: 5000,
  inventory: [
    { type: 'food', kind: 'meat', portions: 2, storedAt: now - STALE },
    { type: 'food', kind: 'berry', portions: 3, storedAt: now - 1 * HOUR },
  ],
};
const rawRot = world.foodRotRaw(playerWithRot, now);
ok('有馊肉 → spoiled = 2', rawRot.spoiled === 2, JSON.stringify(rawRot));
ok('新鲜野果占主导 → soonest 较高(>0.8)', rawRot.soonest > 0.8, 'soonest=' + rawRot.soonest.toFixed(3));

const playerFresh = {
  id: 'p_fresh', x: 5000, y: 5000,
  inventory: [
    { type: 'food', kind: 'berry', portions: 3, storedAt: now - 1 * HOUR },
  ],
};
const rawFresh = world.foodRotRaw(playerFresh, now);
ok('全新鲜 → spoiled = 0 且 soonest > 0.5', rawFresh.spoiled === 0 && rawFresh.soonest > 0.5, JSON.stringify(rawFresh));
// normalize 后 FOOD_ROT < 50（门关着，不响）——用区间不卡死具体温度缩放
ok('全新鲜 → 归一化 FOOD_ROT < 50（不触发门槛）',
  normalize(DENDRITES.FOOD_ROT, rawFresh) < 50, 'FOOD_ROT=' + normalize(DENDRITES.FOOD_ROT, rawFresh).toFixed(2));

console.log('=== 3. 神经元 gate：不会辨食 / 还新鲜 → 永不 firing ===');
const n = makeFoodRotGuardNeuron('test_food_rot', 'p1');
const sig = (foodRot, safety, hosted) => ({
  [DENDRITES.FOOD_ROT]: foodRot,
  [DENDRITES.FOOD_SAFETY]: safety,
  [DENDRITES.HOSTED]: hosted || 0,
});
function fireWith(s) {
  n.membrane = 0; n.lastFireAt = null;
  n.step(7200, s);                       // 2h，足够爬到 E_inf（decay 0.004）
  return n.checkFire(Date.now() + 7200 * 1000);
}
// ① 有馊肉但**不会辨食**：FOOD_SAFETY 门(>=1)关着 → 不 firing（铁律 8 第一类）
ok('有馊肉 + 不会辨食 → 不 firing（门控生效）', !fireWith(sig(100, 0, 0)));
// ② 认得但吃食都新鲜（FOOD_ROT=0）：FOOD_ROT 门(>=50)关着 → 不 firing（别烦正常玩家）
ok('认得 + 全新鲜(FOOD_ROT=0) → 不 firing（不扰民）', !fireWith(sig(0, 100, 0)));
// ③ 认得 + 馊肉(FOOD_ROT=100) → firing（在线提醒）
const fired = fireWith(sig(100, 100, 0));
ok('认得 + 馊肉 → firing', !!fired, fired ? 'strength=' + fired.strength.toFixed(1) : 'no fire');
ok('firing 强度落在合法档位 [60,100]', fired && fired.strength >= 60 && fired.strength <= 100);
// ④ 档位差：临期(FOOD_ROT=50) 时，在线=弱档(只提醒) vs 托管=强档(动手)
const onlineEdge = fireWith(sig(50, 100, 0));
const hostedEdge = fireWith(sig(50, 100, 100));
ok('临期·在线 → 弱档(强度 < 75，只提醒)', onlineEdge && onlineEdge.strength < 75, onlineEdge ? 'strength=' + onlineEdge.strength.toFixed(1) : 'no fire');
ok('临期·托管 → 强档(强度 > 80，动手)', hostedEdge && hostedEdge.strength > 80, hostedEdge ? 'strength=' + hostedEdge.strength.toFixed(1) : 'no fire');
ok('托管比在线强度更高（提醒 vs 动手）', hostedEdge && onlineEdge && hostedEdge.strength > onlineEdge.strength);

console.log('=== 4. 托管清理：countSpoiledFood / clearSpoiledFood ===');
ok('countSpoiledFood 数出 2 份馊肉', world.countSpoiledFood(playerWithRot, now) === 2);
const cleared = world.clearSpoiledFood(playerWithRot, now);
ok('clearSpoiledFood 清掉 2 份', cleared === 2, 'cleared=' + cleared);
ok('清理后行囊只剩新鲜野果（3 份）',
  playerWithRot.inventory.length === 1 && playerWithRot.inventory[0].portions === 3,
  JSON.stringify(playerWithRot.inventory));
ok('清理后再数：0 份馊肉', world.countSpoiledFood(playerWithRot, now) === 0);

console.log('=== 5. 注册与 scope ===');
ok('scheme 已注册 food_rot_guard', SCHEMES.food_rot_guard != null);
ok('scope 是 player（绑人，不是绑洞）', SCHEMES.food_rot_guard.scope === 'player');
// 判据只落门控：没有 eraGate（food_rot 是现代人也躲不过的生理问题，不是"分时代念头"）
ok('无 eraGate（不是分时代门禁）', !SCHEMES.food_rot_guard.eraGate || SCHEMES.food_rot_guard.eraGate === 1);
neuron.init();
neuron.ensurePlayerCareNeurons('p_verify_fr');
ok('ensurePlayerCareNeurons 会挂上 food_rot_guard', !!neuron.graph.get('food_rot_p_verify_fr'));

console.log(fails === 0 ? 'RESULT: ALL OK' : `RESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
