'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：生态神经元库 · A/B 族（非生物/季节窗）生成端断言
// ----------------------------------------------------------------------
// 覆盖：SEASON_PHASE 归一化；B1 seasonal_breeder 非繁殖窗恒静息/繁殖窗触发；
//       A4 herd_migrate_pressure 迁徙窗单门可触发/非迁徙窗静息。
// 打在生成端：直接喂信号给 Neuron，断言 membrane/firing，不测映射表。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ FAIL: ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { Neuron, makeNeuronFromScheme } = require('../neuron/core');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const CFG = require('../config');

console.log('\n====== 生态库 · 非生物/季节窗验证 ======');

// ------- 1. SEASON_PHASE 归一化 -------
console.log('\n[1] SEASON_PHASE 月份→季节相位');
check('1月(冬)→100', normalize(DENDRITES.SEASON_PHASE, 1) === 100, `got ${normalize(DENDRITES.SEASON_PHASE,1)}`);
check('3月(春)→25',  normalize(DENDRITES.SEASON_PHASE, 3) === 25);
check('7月(夏)→50',  normalize(DENDRITES.SEASON_PHASE, 7) === 50);
check('9月(秋)→75',  normalize(DENDRITES.SEASON_PHASE, 9) === 75);
check('12月(冬)→100', normalize(DENDRITES.SEASON_PHASE, 12) === 100);

// ------- 2. B1 seasonal_breeder：非繁殖窗恒静息 -------
console.log('\n[2] B1 seasonal_breeder 门控');
{
  const n = makeNeuronFromScheme('seasonal_breeder', 'test_b1', { herdId: 'h1' });
  // 非繁殖月（7月）：BREED_WINDOW=0 → gate 关
  n.step(5000, {
    [DENDRITES.BREED_WINDOW]: normalize(DENDRITES.BREED_WINDOW, 7),
    [DENDRITES.BIRTH_RATE_CURRENT]: 100,
    [DENDRITES.POPULATION_PRESSURE]: 0,
  });
  check('非繁殖窗(7月) membrane 回静息', n.membrane < 1, `got ${n.membrane.toFixed(2)}`);
  check('非繁殖窗不 firing', n.checkFire(1e9) === null);

  // 繁殖窗（4月）+ 无猎压 → 应触发
  n.membrane = 0;
  n.step(5000, {
    [DENDRITES.BREED_WINDOW]: normalize(DENDRITES.BREED_WINDOW, 4),   // 100
    [DENDRITES.BIRTH_RATE_CURRENT]: 0,
    [DENDRITES.POPULATION_PRESSURE]: 0,
  });
  const f = n.checkFire(1e9);
  check('繁殖窗(4月)+无猎压 触发', f !== null, `membrane ${n.membrane.toFixed(2)}`);

  // 繁殖窗但高猎压 → 被抑制（drive=60−0.5*100=10 → E_inf≈31 < 阈值55）
  n.membrane = 0; n.lastFireAt = null;
  n.step(5000, {
    [DENDRITES.BREED_WINDOW]: 100,
    [DENDRITES.BIRTH_RATE_CURRENT]: 0,
    [DENDRITES.POPULATION_PRESSURE]: 100,
  });
  check('高猎压(100)抑制繁殖 → 不触发', n.checkFire(2e9) === null, `membrane ${n.membrane.toFixed(2)}`);
}

// ------- 3. A4 herd_migrate_pressure：迁徙窗单门可触发 -------
console.log('\n[3] A4 herd_migrate_pressure 门控');
{
  const n = makeNeuronFromScheme('herd_migrate_pressure', 'test_a4');
  // 非迁徙窗（5月：migration=[10,11,2,3]）→ gate 关
  n.step(5000, {
    [DENDRITES.MIGRATION_WINDOW]: normalize(DENDRITES.MIGRATION_WINDOW, 5), // 0
    [DENDRITES.PREY_DENSITY]: 100,
    [DENDRITES.TEMP_TREND]: 100,
    [DENDRITES.POPULATION_PRESSURE]: 100,
  });
  check('非迁徙窗(5月) 即使猎物稀缺也静息', n.membrane < 1, `got ${n.membrane.toFixed(2)}`);
  check('非迁徙窗不 firing', n.checkFire(1e9) === null);

  // 迁徙窗单门（10月，其余信号 0）→ drive=0.5*100=50, driveScale=52.5 → E_inf≈74 > 55
  n.membrane = 0; n.lastFireAt = null;
  n.step(5000, {
    [DENDRITES.MIGRATION_WINDOW]: normalize(DENDRITES.MIGRATION_WINDOW, 10), // 100
    [DENDRITES.PREY_DENSITY]: 0,
    [DENDRITES.TEMP_TREND]: 0,
    [DENDRITES.POPULATION_PRESSURE]: 0,
  });
  check('迁徙窗单门满标度 触发(E_inf≈74)', n.checkFire(2e9) !== null, `membrane ${n.membrane.toFixed(2)}`);
}

// ------- 4. 配置自检：季节窗来自 config.ecosystem -------
console.log('\n[4] 季节窗口径');
const win = CFG.config.ecosystem.windows;
check('config.ecosystem.windows.breed 是数组', Array.isArray(win.breed.months));
check('冬眠窗含12月', win.hibernation.months.includes(12));
check('迁徙窗含10月', win.migration.months.includes(10));

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
