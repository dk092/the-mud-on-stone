'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：生态神经元库 · 掠食者族（A1/A2）生成端断言
// ----------------------------------------------------------------------
// 覆盖：PREY_DENSITY 变化 → A1 高低档切换（徘徊/迁徙）；
//       A2 scavenger_attracted 白天/夜间分级 axon；
//       predator.reducePopulation=false ⇒ 不真减种群（只发叙事）。
// 端到端：用 NeuronGraph.tick 跑出 event.axon，断言分档正确。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ FAIL: ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { NeuronGraph, makeNeuronFromScheme } = require('../neuron/core');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { AXONS } = require('../neuron/axons');
const CFG = require('../config');

console.log('\n====== 生态库 · 掠食者族验证 ======');

// ------- 1. reducePopulation=false（不真减种群） -------
console.log('\n[1] 运营开关：不真减种群');
check('config.ecosystem.predator.reducePopulation === false',
  CFG.config.ecosystem.predator.reducePopulation === false,
  `got ${CFG.config.ecosystem.predator.reducePopulation}`);

// ------- 2. A1 predator_follow_prey：PREY_DENSITY 高低档 -------
console.log('\n[2] A1 predator_follow_prey 高低档');
{
  // 弱档：猎物稀缺 50（一半没了）→ E_inf≈71 → strength≈35 → WANDER
  const gWeak = new NeuronGraph();
  const nWeak = makeNeuronFromScheme('predator_follow_prey', 'a1_weak');
  gWeak.add(nWeak);
  gWeak.setSignal(nWeak.id, DENDRITES.PREY_DENSITY, 50);
  gWeak.setSignal(nWeak.id, DENDRITES.HERD_FITNESS, 0);
  gWeak.setSignal(nWeak.id, DENDRITES.SCAVENGER_ATTRACT, 0);
  const evWeak = gWeak.tick(5000, 1e9);
  check('稀缺50 触发且走 PREDATOR_WANDER（弱档）',
    evWeak.length === 1 && evWeak[0].axon === AXONS.PREDATOR_WANDER,
    evWeak.length ? evWeak[0].axon : '无事件');

  // 强档：猎物彻底空（稀缺100）→ E_inf≈95 → strength≈88 → MIGRATE
  const gStrong = new NeuronGraph();
  const nStrong = makeNeuronFromScheme('predator_follow_prey', 'a1_strong');
  gStrong.add(nStrong);
  gStrong.setSignal(nStrong.id, DENDRITES.PREY_DENSITY, 100);
  gStrong.setSignal(nStrong.id, DENDRITES.HERD_FITNESS, 0);
  gStrong.setSignal(nStrong.id, DENDRITES.SCAVENGER_ATTRACT, 0);
  const evStrong = gStrong.tick(5000, 1e9);
  check('稀缺100 触发且走 PREDATOR_MIGRATE（强档叙事）',
    evStrong.length === 1 && evStrong[0].axon === AXONS.PREDATOR_MIGRATE,
    evStrong.length ? evStrong[0].axon : '无事件');

  // 猎物充足（稀缺<25）→ gate 关 → 静息
  const gQ = new NeuronGraph();
  const nQ = makeNeuronFromScheme('predator_follow_prey', 'a1_quiet');
  gQ.add(nQ);
  gQ.setSignal(nQ.id, DENDRITES.PREY_DENSITY, 10);   // 充足
  gQ.setSignal(nQ.id, DENDRITES.HERD_FITNESS, 100);
  gQ.setSignal(nQ.id, DENDRITES.SCAVENGER_ATTRACT, 0);
  const evQ = gQ.tick(5000, 1e9);
  check('猎物充足(稀缺10) 不触发', evQ.length === 0, evQ.length ? evQ[0].axon : '');
}

// ------- 3. A2 scavenger_attracted：白天/夜间 -------
console.log('\n[3] A2 scavenger_attracted 昼夜门');
{
  // 白天（NIGHT=0）→ gate 关 → 即使有弃尸也不聚
  const gDay = new NeuronGraph();
  const nDay = makeNeuronFromScheme('scavenger_attracted', 'a2_day');
  gDay.add(nDay);
  gDay.setSignal(nDay.id, DENDRITES.CORPSE_EXPOSED, 100);
  gDay.setSignal(nDay.id, DENDRITES.NIGHT, 0);
  gDay.setSignal(nDay.id, DENDRITES.SEASON_PHASE, 100);
  const evDay = gDay.tick(5000, 1e9);
  check('白天(NIGHT=0) 有弃尸也不驻留', evDay.length === 0, evDay.length ? evDay[0].axon : '');

  // 夜间 + 弃尸高 + 冬 → 强档 FEAST
  const gNight = new NeuronGraph();
  const nNight = makeNeuronFromScheme('scavenger_attracted', 'a2_night');
  gNight.add(nNight);
  gNight.setSignal(nNight.id, DENDRITES.CORPSE_EXPOSED, 100);
  gNight.setSignal(nNight.id, DENDRITES.NIGHT, 100);
  gNight.setSignal(nNight.id, DENDRITES.SEASON_PHASE, 100);
  const evNight = gNight.tick(5000, 1e9);
  check('夜间+弃尸满 → SCAVENGER_FEAST（强档）',
    evNight.length === 1 && evNight[0].axon === AXONS.SCAVENGER_FEAST,
    evNight.length ? evNight[0].axon : '无事件');

  // 夜间 + 弃尸刚过门(30) + 夏天(phase=50) → drive=30+20+10=60 → E_inf≈77 → strength≈49 → CIRCLE
  const gMid = new NeuronGraph();
  const nMid = makeNeuronFromScheme('scavenger_attracted', 'a2_mid');
  gMid.add(nMid);
  gMid.setSignal(nMid.id, DENDRITES.CORPSE_EXPOSED, 30);
  gMid.setSignal(nMid.id, DENDRITES.NIGHT, 100);
  gMid.setSignal(nMid.id, DENDRITES.SEASON_PHASE, 50);
  const evMid = gMid.tick(5000, 1e9);
  check('夜间+弃尸刚过门 → SCAVENGER_CIRCLE（试探）',
    evMid.length === 1 && evMid[0].axon === AXONS.SCAVENGER_CIRCLE,
    evMid.length ? evMid[0].axon + ' (strength=' + evMid[0].strength?.toFixed(0) + ')' : '无事件');
}

// ------- 4. PREY_DENSITY 翻转语义 -------
console.log('\n[4] PREY_DENSITY 翻转');
check('密度比0.5 → 稀缺50', normalize(DENDRITES.PREY_DENSITY, 0.5) === 50);
check('密度比0（全灭）→ 稀缺100', normalize(DENDRITES.PREY_DENSITY, 0) === 100);
check('密度比1（满载）→ 稀缺0', normalize(DENDRITES.PREY_DENSITY, 1) === 0);

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
