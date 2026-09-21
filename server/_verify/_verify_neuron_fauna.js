'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱 ——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-hunter-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

const { DENDRITES, normalize } = require('../neuron/dendrites');
const { NeuronGraph, makeHunterPressureNeuron } = require('../neuron/core');
const arbiter = require('../neuron/arbiter');

let fail = 0, pass = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); pass++; }
  else { console.log(`  ✗ ${msg}`); fail++; }
}

console.log('\n========== L2 dendrite + 全局 hunter_pressure neuron + G1 TRIBE_ORDER_BIAS ==========\n');

// ========== 1. dendrite normalize 语义 ==========
console.log('--- 1. dendrite normalize 语义：越大越紧张 ---');

// MAMMOTH_DENSITY: popDensity [0,1] → 反转为 (1-ratio)*100
check(normalize(DENDRITES.MAMMOTH_DENSITY, 1.0) === 0, `density=1.0(满载) → 紧张=0`);
check(normalize(DENDRITES.MAMMOTH_DENSITY, 0.5) === 50, `density=0.5 → 紧张=50`);
check(normalize(DENDRITES.MAMMOTH_DENSITY, 0.2) === 80, `density=0.2 → 紧张=80`);
check(normalize(DENDRITES.MAMMOTH_DENSITY, 0.0) === 100, `density=0.0(全灭) → 紧张=100`);
check(normalize(DENDRITES.MAMMOTH_DENSITY) === 0, `默认 density=1(假设正常) → 不制造虚假紧张`);

// HUMAN_IMPACT: [0,1] → 直接 ×100
check(normalize(DENDRITES.HUMAN_IMPACT, 0) === 0, `humanImpact=0 → 紧张=0`);
check(normalize(DENDRITES.HUMAN_IMPACT, 0.5) === 50, `humanImpact=0.5 → 紧张=50`);
check(normalize(DENDRITES.HUMAN_IMPACT, 1.0) === 100, `humanImpact=1.0 → 紧张=100`);

// CLIMATE_IMPACT: [0,1] → 直接 ×100
check(normalize(DENDRITES.CLIMATE_IMPACT, 0.8) === 80, `climateImpact=0.8(收缩80%) → 紧张=80`);

// IRRECOVERABLE: bool → 0/100
check(normalize(DENDRITES.IRRECOVERABLE, true) === 100, `irrecoverable=true → 100`);
check(normalize(DENDRITES.IRRECOVERABLE, false) === 0, `irrecoverable=false → 0`);

// ========== 2. hunter_pressure neuron 直接 firing ==========
console.log('\n--- 2. hunter_pressure neuron firing ---');

// 每个场景用全新 graph，避免膜电位残留
let graph, neuron;

// 场景 A/B/C: 统一把 minIntervalMs 设为 0（让每次 tick 都 step，方便测试膜电位累积）
// 真实世界的 minIntervalMs=10min 是世界级 tick 间隔控制的，neuron 自身应该能响应每次 tick

// 场景 A: 正常（density=1.0, climate=0.1, human=0.1）→ 不该 firing
graph = new NeuronGraph();
const nA = makeHunterPressureNeuron('hp_test_a');
nA.minIntervalMs = 0; nA.cooldownMs = 0;  // 测试用：跳过频率/冷却
graph.add(nA);
graph.setSignal('hp_test_a', DENDRITES.MAMMOTH_DENSITY, normalize(DENDRITES.MAMMOTH_DENSITY, 1.0));
graph.setSignal('hp_test_a', DENDRITES.HUMAN_IMPACT, normalize(DENDRITES.HUMAN_IMPACT, 0.1));
graph.setSignal('hp_test_a', DENDRITES.CLIMATE_IMPACT, normalize(DENDRITES.CLIMATE_IMPACT, 0.1));
graph.setSignal('hp_test_a', DENDRITES.IRRECOVERABLE, 0);
// dtSec=1, 300 tick × 1s = 5 分钟累积 → membrane 应该只有 ~30 左右
let hpFiredA = false;
for (let i = 0; i < 300; i++) {
  const evs = graph.tick(1, Date.now() + i * 1000, { worldSignals: {} });
  if (evs.some(e => e.neuronId === 'hp_test_a')) { hpFiredA = true; break; }
}
check(!hpFiredA, `场景 A 正常（低紧张信号）→ 5min 累积后膜电位达不到 threshold=50`);

// 场景 B: 紧张（density=0.2, climate=0.7, human=0.6）→ 应该 firing
graph = new NeuronGraph();
const nB = makeHunterPressureNeuron('hp_test_b');
nB.minIntervalMs = 0; nB.cooldownMs = 0;
graph.add(nB);
graph.setSignal('hp_test_b', DENDRITES.MAMMOTH_DENSITY, normalize(DENDRITES.MAMMOTH_DENSITY, 0.2)); // 80
graph.setSignal('hp_test_b', DENDRITES.HUMAN_IMPACT, normalize(DENDRITES.HUMAN_IMPACT, 0.6));        // 60
graph.setSignal('hp_test_b', DENDRITES.CLIMATE_IMPACT, normalize(DENDRITES.CLIMATE_IMPACT, 0.7));  // 70
let hpFired = false;
for (let i = 0; i < 600; i++) {
  const evs = graph.tick(1, Date.now() + i * 1000, { worldSignals: {} });
  if (evs.some(e => e.neuronId === 'hp_test_b')) { hpFired = true; break; }
}
check(hpFired, `场景 B 紧张（drive≈71/秒）→ 10min 内应该 firing`);

// 场景 C: IRRECOVERABLE=true → 单独一个强 dendrite 就能驱动 firing
graph = new NeuronGraph();
const nC = makeHunterPressureNeuron('hp_test_c');
nC.minIntervalMs = 0; nC.cooldownMs = 0;
graph.add(nC);
graph.setSignal('hp_test_c', DENDRITES.MAMMOTH_DENSITY, 50);
graph.setSignal('hp_test_c', DENDRITES.HUMAN_IMPACT, 0);
graph.setSignal('hp_test_c', DENDRITES.CLIMATE_IMPACT, 0);
graph.setSignal('hp_test_c', DENDRITES.IRRECOVERABLE, 100); // 权重 +0.8 = 80 drive
let hpFiredC = false;
for (let i = 0; i < 100; i++) {
  const evs = graph.tick(1, Date.now() + i * 1000, { worldSignals: {} });
  if (evs.some(e => e.neuronId === 'hp_test_c')) { hpFiredC = true; break; }
}
check(hpFiredC, `场景 C irrecoverable=100 → drive=80/s → 100s 内快速 firing`);

// ========== 3. arbiter TRIBE_ORDER_BIAS 接口 ==========
console.log('\n--- 3. arbiter TRIBE_ORDER_BIAS 接口 ---');

// 默认：tribeOrder 不存在 → bias 不变
const noTribeBias = arbiter.priorityBias('player_food', { larderEmpty: true });
check(noTribeBias === 2.5, `player_food + larderEmpty=true（默认无 tribeOrder） → bias=2.5`);

// 有 tribeOrder：player_food 加权到 5.0
const withTribeBias = arbiter.priorityBias('player_food', {
  larderEmpty: true,
  tribeOrder: { player_food: 2.0, fire_guard: 0.5 }
});
check(withTribeBias === 5.0, `player_food + larderEmpty=true + tribeOrder{player_food:2.0} → bias=5.0`);

// 有 tribeOrder：fire_guard 降权到 1.0
const withTribeDown = arbiter.priorityBias('fire_guard', {
  night: true,
  tribeOrder: { player_food: 2.0, fire_guard: 0.5 }
});
check(withTribeDown === 1.0, `fire_guard + night + tribeOrder{fire_guard:0.5} → bias=2.0*0.5=1.0`);

// tribeOrder 有但 kind 不在里面 → 正常 bias（tribeBias=1.0）
const tribeMissingKind = arbiter.priorityBias('player_water', {
  tribeOrder: { player_food: 2.0 }
});
check(tribeMissingKind === 1.0, `player_water + tribeOrder 不包含它 → 正常 bias=1.0`);

// ========== 总结 ==========
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
