'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：P1 广谱化与驯化进度（ecology L1 底座 + A3/C6 信号接入）
// ----------------------------------------------------------------------
// 覆盖：
//   1. ecology DOMESTICATION_PROGRESS：stage1 恒 0（即使专采也不累积）
//   2. ecology DOMESTICATION_PROGRESS：stage2 专采累积、长期不采衰减
//   3. A3 ecosystem_cascade：大型稀缺时 firing、不稀缺时静息（生成端直喂信号）
//   4. C6 domestication_drift：stage1 dormant、stage2 且进度>0 时可 firing
//   5. dendrite 归一化：LARGE_PREY_SCARCITY / SMALL_PREY_AVAIL / DOMESTICATION_PROGRESS
// ======================================================================

const CONFIG = require('../config');
const ecology = require('../ecology');
const civilization = require('../civilization');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { makeNeuronFromScheme } = require('../neuron/core');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}

const DAY = 24 * 3600 * 1000;
const T0 = new Date(2026, 3, 1, 12, 0, 0).getTime();   // 春

// 确保初始 stage=1
civilization.setStage(1, 'verify: 初始 stage1', T0);

console.log('\n=== 1. stage1：驯化进度恒 0（即使有专采行为也不累积）===');
{
  ok('stage1 时 getDomesticationProgress() = 0',
    ecology.getDomesticationProgress() === 0,
    `got ${ecology.getDomesticationProgress()}`);

  // 模拟一堆专采行为（全是 berry）
  for (let i = 0; i < 20; i++) {
    ecology.noteGather('berry', T0 + i * 3600 * 1000);
  }
  ecology.tickDomestication(T0 + 20 * 3600 * 1000);
  ok('stage1 专采 20 次后进度仍恒 0',
    ecology.getDomesticationProgress() === 0,
    `got ${ecology.getDomesticationProgress()}`);
}

console.log('\n=== 2. stage2：专采累积 + 长期不采衰减 ===');
{
  civilization.setStage(2, 'verify: 切到 stage2', T0);

  // 清空历史，重新模拟专采（同一种 berry 连续采）
  // 直接通过 noteGather 喂事件
  const base = T0 + 1 * DAY;
  for (let i = 0; i < 30; i++) {
    ecology.noteGather('berry', base + i * 2 * 3600 * 1000);  // 每2小时一次，连续5天
  }
  // tick 推进
  ecology.tickDomestication(base + 6 * DAY);

  const p1 = ecology.getDomesticationProgress();
  ok('stage2 专采 berry 5 天后进度 > 0', p1 > 0, `got ${p1.toFixed(3)}`);
  ok('进度未超 1', p1 <= 1, `got ${p1.toFixed(3)}`);

  // 长期不采（60 天）→ 衰减
  ecology.tickDomestication(base + 6 * DAY + 60 * DAY);
  const p2 = ecology.getDomesticationProgress();
  ok('长期不采 60 天后进度衰减', p2 < p1, `p1=${p1.toFixed(3)} p2=${p2.toFixed(3)}`);

  // 切回 stage1 → 进度归 0
  civilization.setStage(1, 'verify: 切回 stage1', T0);
  ecology.tickDomestication(T0 + 200 * DAY);
  ok('切回 stage1 后进度归 0', ecology.getDomesticationProgress() === 0,
    `got ${ecology.getDomesticationProgress()}`);

  // 还原 stage2 供后续测试
  civilization.setStage(2, 'verify: 还原 stage2', T0);
}

console.log('\n=== 3. dendrite 归一化 ===');
{
  // LARGE_PREY_SCARCITY: raw=密度比[0,1] → (1-ratio)*100
  ok('LARGE_PREY_SCARCITY raw=1（满密度）→ 0',
    normalize(DENDRITES.LARGE_PREY_SCARCITY, 1) === 0);
  ok('LARGE_PREY_SCARCITY raw=0.3（30%密度）→ 70',
    normalize(DENDRITES.LARGE_PREY_SCARCITY, 0.3) === 70);
  ok('LARGE_PREY_SCARCITY raw=0（枯竭）→ 100',
    normalize(DENDRITES.LARGE_PREY_SCARCITY, 0) === 100);

  // SMALL_PREY_AVAIL: raw [0,1] → ×100
  ok('SMALL_PREY_AVAIL raw=0.5 → 50',
    normalize(DENDRITES.SMALL_PREY_AVAIL, 0.5) === 50);
  ok('SMALL_PREY_AVAIL raw=0 → 0',
    normalize(DENDRITES.SMALL_PREY_AVAIL, 0) === 0);

  // DOMESTICATION_PROGRESS: raw [0,1] → ×100
  ok('DOMESTICATION_PROGRESS raw=0.3 → 30',
    normalize(DENDRITES.DOMESTICATION_PROGRESS, 0.3) === 30);
  ok('DOMESTICATION_PROGRESS raw=0 → 0',
    normalize(DENDRITES.DOMESTICATION_PROGRESS, 0) === 0);
}

console.log('\n=== 4. A3 ecosystem_cascade（生成端直喂信号）===');
{
  const n = makeNeuronFromScheme('ecosystem_cascade', 'a3_test');
  ok('A3 kind=ecosystem_cascade', n.kind === 'ecosystem_cascade');

  // 大型猎物还多（密度比=0.8 → 稀缺度=20 < gate 50）→ 静息
  n.membrane = 0; n.lastFireAt = null;
  n.step(5000, {
    [DENDRITES.LARGE_PREY_SCARCITY]: normalize(DENDRITES.LARGE_PREY_SCARCITY, 0.8),
    [DENDRITES.CLIMATE_IMPACT]: 0,
    [DENDRITES.SMALL_PREY_AVAIL]: 50,
  });
  const quiet = n.checkFire(T0);
  ok('大型猎物充足(稀缺20) → A3 静息', quiet === null,
    `membrane=${n.membrane.toFixed(2)}`);

  // 大型猎物枯竭（密度比=0.2 → 稀缺度=80 ≥ gate 50）→ firing
  n.membrane = 0; n.lastFireAt = null;
  n.step(5000, {
    [DENDRITES.LARGE_PREY_SCARCITY]: normalize(DENDRITES.LARGE_PREY_SCARCITY, 0.2),
    [DENDRITES.CLIMATE_IMPACT]: 50,
    [DENDRITES.SMALL_PREY_AVAIL]: 80,
  });
  const fired = n.checkFire(T0 + 10000);
  ok('大型猎物枯竭(稀缺80)+气候收缩 → A3 firing', fired !== null,
    `membrane=${n.membrane.toFixed(2)} strength=${fired && fired.strength.toFixed(1)}`);
}

console.log('\n=== 5. C6 domestication_drift（生成端直喂信号）===');
{
  // stage1：eraGate:2 → isDormant()=true
  civilization.setStage(1, 'verify: C6 stage1', T0);
  const c6 = makeNeuronFromScheme('domestication_drift', 'c6_test', { playerId: 'p1' });
  ok('C6 eraGate=2', c6.eraGate === 2);
  ok('stage1 时 C6 isDormant()=true', c6.isDormant() === true);

  // stage1 即使喂高进度也不 firing（dormant 直接 return）
  c6.membrane = 0; c6.lastFireAt = null;
  c6.step(5000, {
    [DENDRITES.DOMESTICATION_PROGRESS]: 100,
    [DENDRITES.SEASON_PHASE]: 50,
    [DENDRITES.HUNGER]: 0,
  });
  const dormantFire = c6.checkFire(T0);
  ok('stage1 即使喂进度=100 也不 firing（dormant）', dormantFire === null,
    `membrane=${c6.membrane.toFixed(2)}`);

  // stage2：eraGate 解锁 → 可 firing
  civilization.setStage(2, 'verify: C6 stage2', T0);
  ok('stage2 时 C6 isDormant()=false', c6.isDormant() === false);

  // 进度=0 → gate 关（DOMESTICATION_PROGRESS ≥ 1）
  c6.membrane = 0; c6.lastFireAt = null;
  c6.step(5000, {
    [DENDRITES.DOMESTICATION_PROGRESS]: 0,
    [DENDRITES.SEASON_PHASE]: 50,
    [DENDRITES.HUNGER]: 0,
  });
  const noProg = c6.checkFire(T0 + 10000);
  ok('stage2 但进度=0 → C6 不 firing（gate 关）', noProg === null,
    `membrane=${c6.membrane.toFixed(2)}`);

  // 进度高 + 果季 → firing
  c6.membrane = 0; c6.lastFireAt = null;
  c6.step(5000, {
    [DENDRITES.DOMESTICATION_PROGRESS]: 80,
    [DENDRITES.SEASON_PHASE]: 75,
    [DENDRITES.HUNGER]: 0,
  });
  const fired = c6.checkFire(T0 + 20000);
  ok('stage2 进度80+果季75 → C6 firing', fired !== null,
    `membrane=${c6.membrane.toFixed(2)} strength=${fired && fired.strength.toFixed(1)}`);

  // 还原
  civilization.setStage(1, 'verify: 还原 stage1', T0);
}

console.log('\n=== 结果 ===');
if (fails > 0) {
  console.log(`RESULT: ${fails} FAIL`);
  process.exitCode = 1;
} else {
  console.log('RESULT: ALL OK');
}
