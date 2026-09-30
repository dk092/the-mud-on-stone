'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：生态神经元库 · 农耕/知识族（C5/C6/D2）生成端断言
// ----------------------------------------------------------------------
// 覆盖：eraGate 门禁——stage1 时 C5 tend_sprout / C6 domestication_drift 恒 dormant
//       （即使喂满信号也不 firing）；推进到 stage2 后苏醒；
//       tend_sprout 与 seed_curious 同纪律：FIRST_SEED_TRY 唯一正主项（没芽永不 firing）；
//       D2 knowledge_seek_ecology 换季时触发。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ FAIL: ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { makeNeuronFromScheme } = require('../neuron/core');
const { DENDRITES } = require('../neuron/dendrites');
const { SCHEMES } = require('../neuron/schemes');
const CFG = require('../config');

console.log('\n====== 生态库 · 农耕/知识族验证 ======');

// ------- 1. 配置层：C5/C6 挂 eraGate:2 -------
console.log('\n[1] eraGate 配置');
check('tend_sprout.eraGate === 2', SCHEMES.tend_sprout.eraGate === 2, `got ${SCHEMES.tend_sprout.eraGate}`);
check('domestication_drift.eraGate === 2', SCHEMES.domestication_drift.eraGate === 2);
check('tend_sprout 除 FIRST_SEED_TRY 外无正权重',
  Object.entries(SCHEMES.tend_sprout.weights)
    .filter(([k, w]) => w > 0 && k !== DENDRITES.FIRST_SEED_TRY).length === 0,
  JSON.stringify(SCHEMES.tend_sprout.weights));

// ------- 2. stage1：C5/C6 恒 dormant -------
console.log('\n[2] stage1（狩猎时代）C5/C6 恒 dormant');
CFG.setStageProvider(() => 1);
{
  const t = makeNeuronFromScheme('tend_sprout', 'c5', { playerId: 'p1' });
  check('tend_sprout.isDormant() 在 stage1 = true', t.isDormant() === true);
  t.step(5000, {
    [DENDRITES.FIRST_SEED_TRY]: 100,   // 脚边有芽
    [DENDRITES.HUNGER]: 0,
    [DENDRITES.FATIGUE]: 0,
  });
  check('stage1 喂满信号 membrane 仍 0（dormant）', t.membrane === 0, `got ${t.membrane.toFixed(2)}`);
  check('stage1 永不 firing', t.checkFire(1e9) === null);

  const d = makeNeuronFromScheme('domestication_drift', 'c6', { playerId: 'p1' });
  check('domestication_drift.isDormant() 在 stage1 = true', d.isDormant() === true);
  d.step(5000, { [DENDRITES.DOMESTICATION_PROGRESS]: 100 });
  check('stage1 C6 membrane 仍 0', d.membrane === 0, `got ${d.membrane.toFixed(2)}`);
}

// ------- 3. 推进到 stage2：C5 苏醒 -------
console.log('\n[3] 推进 stage2：tend_sprout 苏醒');
CFG.setStageProvider(() => 2);
{
  check('tend_sprout.isDormant() 在 stage2 = false',
    makeNeuronFromScheme('tend_sprout', 'c5b').isDormant() === false);
  const t = makeNeuronFromScheme('tend_sprout', 'c5c', { playerId: 'p1' });
  // 有芽 + 不饿不累 → 触发
  t.step(5000, {
    [DENDRITES.FIRST_SEED_TRY]: 100,
    [DENDRITES.HUNGER]: 0,
    [DENDRITES.FATIGUE]: 0,
  });
  check('stage2 有芽 → 触发照料念头', t.checkFire(1e9) !== null, `membrane ${t.membrane.toFixed(2)}`);

  // 没芽（FIRST_SEED_TRY=0）→ gate 关 → 永不 firing（唯一正主项纪律）
  const t2 = makeNeuronFromScheme('tend_sprout', 'c5d', { playerId: 'p1' });
  t2.step(5000, {
    [DENDRITES.FIRST_SEED_TRY]: 0,
    [DENDRITES.HUNGER]: 0,
    [DENDRITES.FATIGUE]: 0,
  });
  check('stage2 没芽(FIRST_SEED_TRY=0) 永不 firing', t2.checkFire(2e9) === null,
    `membrane ${t2.membrane.toFixed(2)}`);
}

// ------- 4. D2 knowledge_seek_ecology 换季触发 -------
console.log('\n[4] D2 knowledge_seek_ecology');
{
  const k = makeNeuronFromScheme('knowledge_seek_ecology', 'd2', { playerId: 'p1' });
  // 天没在变（SEASONAL_SHIFT<40）→ gate 关
  k.step(5000, {
    [DENDRITES.SEASONAL_SHIFT]: 20,
    [DENDRITES.TEMP_TREND]: 100,
    [DENDRITES.FIRST_SEED_TRY]: 100,
  });
  check('季中平稳(shift20) → 不触发', k.checkFire(1e9) === null, `membrane ${k.membrane.toFixed(2)}`);
  // 换季突变 → 触发
  k.membrane = 0; k.lastFireAt = null;
  k.step(5000, {
    [DENDRITES.SEASONAL_SHIFT]: 100,
    [DENDRITES.TEMP_TREND]: 0,
    [DENDRITES.FIRST_SEED_TRY]: 0,
  });
  check('换季突变(shift100) → 触发求知念头', k.checkFire(2e9) !== null, `membrane ${k.membrane.toFixed(2)}`);
}

// 复位 stage provider（避免影响同进程其他测试）
CFG.setStageProvider(null);

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
