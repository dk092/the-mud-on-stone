'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：生态神经元库 · 人类-生态接口（C1/C2/C3/C4）生成端断言
// ----------------------------------------------------------------------
// 覆盖：弃尸→C2 corpse_hygiene；猎杀带崽→C4 selective_hunt_hint；
//       密度低→C1 overhunt_warn（叙事）；大型稀缺→C3 forage_broaden。
// 另验：CORPSE_EXPOSED 对象归一化、SELECTIVE_HUNT_RISK 布尔翻转。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ FAIL: ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { makeNeuronFromScheme } = require('../neuron/core');
const { DENDRITES, normalize } = require('../neuron/dendrites');

console.log('\n====== 生态库 · 人类-生态接口验证 ======');

function fireAfter(neuron, signals, dt = 5000, now = 1e9) {
  neuron.step(dt, signals);
  return neuron.checkFire(now);
}

// ------- 1. C2 corpse_hygiene -------
console.log('\n[1] C2 corpse_hygiene 弃尸→掩埋念头');
{
  const n = makeNeuronFromScheme('corpse_hygiene', 'c2', { playerId: 'p1' });
  // 无弃尸 → gate 关
  const quiet = fireAfter(n, { [DENDRITES.CORPSE_EXPOSED]: 0, [DENDRITES.NIGHT]: 100, [DENDRITES.FATIGUE]: 0 });
  check('无弃尸不触发', quiet === null, `membrane ${n.membrane.toFixed(2)}`);
  // 弃尸高 + 白天 → 触发（drive=80 → E_inf≈97）
  n.membrane = 0; n.lastFireAt = null;
  const f = fireAfter(n, { [DENDRITES.CORPSE_EXPOSED]: 100, [DENDRITES.NIGHT]: 0, [DENDRITES.FATIGUE]: 0 }, 5000, 2e9);
  check('弃尸高 → 触发掩埋念头', f !== null, `membrane ${n.membrane.toFixed(2)}`);
}

// ------- 2. C4 selective_hunt_hint -------
console.log('\n[2] C4 selective_hunt_hint 带崽母兽克制');
{
  const n = makeNeuronFromScheme('selective_hunt_hint', 'c4', { playerId: 'p1' });
  // 近期没杀带崽母兽（risk=0）→ gate 关
  const quiet = fireAfter(n, { [DENDRITES.SELECTIVE_HUNT_RISK]: 0, [DENDRITES.HERD_FITNESS]: 100 });
  check('近期没犯过 → 不触发', quiet === null, `membrane ${n.membrane.toFixed(2)}`);
  // 近期杀过（risk=100）→ 触发
  n.membrane = 0; n.lastFireAt = null;
  const f = fireAfter(n, { [DENDRITES.SELECTIVE_HUNT_RISK]: 100, [DENDRITES.HERD_FITNESS]: 100 }, 5000, 2e9);
  check('近期猎了带崽母兽 → 触发克制叙事', f !== null, `membrane ${n.membrane.toFixed(2)}`);
}

// ------- 3. C1 overhunt_warn -------
console.log('\n[3] C1 overhunt_warn 过度狩猎叙事');
{
  const n = makeNeuronFromScheme('overhunt_warn', 'c1_global');
  // 还很丰（稀缺<60）→ gate 关
  const quiet = fireAfter(n, {
    [DENDRITES.MAMMOTH_DENSITY]: 30,   // 还很多（稀缺度低）
    [DENDRITES.POPULATION_PRESSURE]: 100,
    [DENDRITES.IRRECOVERABLE]: 100,
  });
  check('种群还丰(稀缺30) → 闭嘴不喊', quiet === null, `membrane ${n.membrane.toFixed(2)}`);
  // 稀缺高 + 猎压高 → 触发
  n.membrane = 0; n.lastFireAt = null;
  const f = fireAfter(n, {
    [DENDRITES.MAMMOTH_DENSITY]: 100,
    [DENDRITES.POPULATION_PRESSURE]: 100,
    [DENDRITES.IRRECOVERABLE]: 0,
  }, 5000, 2e9);
  check('稀缺100+猎压100 → 触发世界叙事', f !== null, `membrane ${n.membrane.toFixed(2)}`);
}

// ------- 4. C3 forage_broaden -------
console.log('\n[4] C3 forage_broaden 转广谱');
{
  const n = makeNeuronFromScheme('forage_broaden', 'c3', { playerId: 'p1' });
  // 大型兽还多（稀缺<50）→ gate 关
  const quiet = fireAfter(n, {
    [DENDRITES.LARGE_PREY_SCARCITY]: 20,
    [DENDRITES.SMALL_PREY_AVAIL]: 100,
    [DENDRITES.HUNGER]: 100,
  });
  check('大型还多(稀缺20) → 不转广谱', quiet === null, `membrane ${n.membrane.toFixed(2)}`);
  // 大型稀缺 + 小东西可得 → 触发
  n.membrane = 0; n.lastFireAt = null;
  const f = fireAfter(n, {
    [DENDRITES.LARGE_PREY_SCARCITY]: 100,
    [DENDRITES.SMALL_PREY_AVAIL]: 100,
    [DENDRITES.HUNGER]: 0,
  }, 5000, 2e9);
  check('大型稀缺100 → 触发转广谱念头', f !== null, `membrane ${n.membrane.toFixed(2)}`);
}

// ------- 5. 归一化 -------
console.log('\n[5] 人类影响信号归一化');
check('CORPSE_EXPOSED {count:2,freshness:1}=50',
  normalize(DENDRITES.CORPSE_EXPOSED, { count: 2, freshness: 1 }) === 50,
  `got ${normalize(DENDRITES.CORPSE_EXPOSED,{count:2,freshness:1})}`);
check('CORPSE_EXPOSED {count:0}=0', normalize(DENDRITES.CORPSE_EXPOSED, { count: 0 }) === 0);
check('LARGE_PREY_SCARCITY 密度0.3 → 70', normalize(DENDRITES.LARGE_PREY_SCARCITY, 0.3) === 70);
check('SELECTIVE_HUNT_RISK false → 0', normalize(DENDRITES.SELECTIVE_HUNT_RISK, false) === 0);

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
