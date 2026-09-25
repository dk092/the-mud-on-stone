'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：代差战斗模型（A2 · server/battleModel.js）
// ----------------------------------------------------------------------
// 覆盖：基准表可复算、同文明对拼 vs 代差碾压的边界、地形/季节/士气修正方向、
//       四个分歧点参数化、D6/D7 开放决策点不擅自定默认值、铁律1（不暴露原始比率给玩家面）。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail ? '— ' + detail : ''}`); }
}

const bm = require('../battleModel');
const { TIERS } = bm;

console.log('\n====== 代差战斗模型验证 ======');

// —— 1. 基准表：同文明对拼 → ratio≈1，even ——
console.log('\n[1] 同文明对拼（同兵种同人数、旷野春、本能防御）');
const eq = bm.compare(
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'spring', defenderIntelligence: 'instinct' }
);
check('ratio ≈ 1.0', Math.abs(eq.ratio - 1.0) < 0.05, `got ${eq.ratio.toFixed(3)}`);
check('档位 = even（相持/同文明对拼）', eq.tier === TIERS.EVEN, `got ${eq.tier}`);

// —— 2. 代差碾压：骑兵 vs 旧石器步兵，旷野夏，高士气 ——
console.log('\n[2] 代差碾压（骑兵 旷野夏 高士气 vs 旧石器步兵）');
const gap = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'summer', defenderIntelligence: 'instinct' }
);
check('ratio ≥ 2.5（碾压线）', gap.ratio >= 2.5, `got ${gap.ratio.toFixed(2)}`);
check('档位 = overwhelm（代差碾压）', gap.tier === TIERS.OVERWHELM, `got ${gap.tier}`);
check('旷野骑兵 base×地形 显著放大（骑兵在旷野比同数步兵强）',
  gap.ratio > 4, `got ${gap.ratio.toFixed(2)}`);

// —— 3. 地形反转：骑兵进密林/山地 → 碾压被拉回相持 ——
console.log('\n[3] 地形修正：旧石器防御抓手（密林/山地/洞窟）');
const forest = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'forest', season: 'summer', defenderIntelligence: 'tactical' }
);
check('密林+战术防御：碾压拉回 even（ratio < 1.5）',
  forest.ratio < 1.5 && forest.tier === TIERS.EVEN, `got ratio=${forest.ratio.toFixed(2)} ${forest.tier}`);
const cave = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'cave', season: 'summer', defenderIntelligence: 'tactical' }
);
check('洞窟据守：强攻方占不到便宜（ratio < 1.5）',
  cave.ratio < 1.5, `got ratio=${cave.ratio.toFixed(2)} ${cave.tier}`);
// 同一支骑兵，旷野 vs 密林，比值方向正确（地形压低进攻方）
check('密林的进攻方战力 < 旷野的进攻方战力（地形修正方向对）',
  bm.computeSidePower({ type: 'cavalry', count: 10, morale: 80 }, 'attacker', { terrain: 'forest' })
  < bm.computeSidePower({ type: 'cavalry', count: 10, morale: 80 }, 'attacker', { terrain: 'open' }));

// —— 4. 季节限制：深冬远征削进攻方 ——
console.log('\n[4] 季节限制：深冬远征');
const summer = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'summer' }
);
const deepwinter = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'deepwinter' }
);
check('深冬 ratio < 夏 ratio（季节削远征方）',
  deepwinter.ratio < summer.ratio, `summer=${summer.ratio.toFixed(2)} winter=${deepwinter.ratio.toFixed(2)}`);
check('守方在自家不受季节远征惩罚（守方战力夏/冬相同）',
  bm.computeSidePower({ type: 'infantry_paleolithic', count: 10, morale: 50 }, 'defender', { season: 'summer' })
  === bm.computeSidePower({ type: 'infantry_paleolithic', count: 10, morale: 50 }, 'defender', { season: 'deepwinter' }));

// —— 5. 士气：低士气压低进攻方 ——
console.log('\n[5] 士气修正');
const highMorale = bm.compare(
  { type: 'cavalry', count: 10, morale: 90 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'summer' }
);
const lowMorale = bm.compare(
  { type: 'cavalry', count: 10, morale: 10 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'summer' }
);
check('低士气 ratio < 高士气 ratio（士气方向对）',
  lowMorale.ratio < highMorale.ratio, `low=${lowMorale.ratio.toFixed(2)} high=${highMorale.ratio.toFixed(2)}`);
check('moraleMul(50) ≈ 1.0（中点）', Math.abs(bm.moraleMul(50) - 1.0) < 1e-9, `got ${bm.moraleMul(50)}`);
check('moraleMul 落在 [0.7,1.3]', bm.moraleMul(0) >= 0.7 && bm.moraleMul(100) <= 1.3);

// —— 6. 分歧点①：防御方智能层次（tactical 吃加成）——
console.log('\n[6] 分歧点参数化（§3.4 四点）');
const instinctD = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'summer', defenderIntelligence: 'instinct' }
);
const tacticalD = bm.compare(
  { type: 'cavalry', count: 10, morale: 80 },
  { type: 'infantry_paleolithic', count: 10, morale: 50 },
  { terrain: 'open', season: 'summer', defenderIntelligence: 'tactical' }
);
check('①战术性防御（tactical）压低进攻方 ratio',
  tacticalD.ratio < instinctD.ratio, `instinct=${instinctD.ratio.toFixed(2)} tactical=${tacticalD.ratio.toFixed(2)}`);

// ②后果深度 ③目标可灭性 ④第三方 —— 透传到 divergence 字段
const div = bm.compare(
  { type: 'cavalry', count: 5, morale: 60 },
  { type: 'infantry_paleolithic', count: 5, morale: 50 },
  { terrain: 'open', consequenceDepth: 'lasting', targetKillable: false, thirdParty: [{ id: 'neighbor_band' }] }
);
check('②后果深度透传（lasting=入侵失败有延续后果）', div.divergence.consequenceDepth === 'lasting');
check('③目标可灭性透传（部落=false：只能击退/掠夺）', div.divergence.targetKillable === false);
check('④第三方参与方透传（相邻部落干预）',
  div.divergence.thirdParty.length === 1 && div.divergence.thirdParty[0].id === 'neighbor_band');

// —— 7. D6/D7 开放决策点：绝不擅自设默认值 ——
console.log('\n[7] 开放决策点纪律（D6/D7 不擅自定案）');
check('D6 指挥模式 decision 仍为 null（待作者拍板）',
  bm.COMMAND_MODE_STUB.decision === null, `got ${JSON.stringify(bm.COMMAND_MODE_STUB.decision)}`);
check('D6 标注了"待作者拍板"说明', /待作者拍板/.test(bm.COMMAND_MODE_STUB.note));
check('本模块不导出任何 casualtyRule / 伤亡函数（D7 留给结算钩子）',
  typeof bm.casualtyRule !== 'function' && typeof bm.applyCasualties !== 'function');

// —— 8. 铁律 1：玩家面只给档位，不给原始比率/战力 ——
console.log('\n[8] 铁律1：playerFacing 不泄露原始数值');
check('playerFacing 只有 lean（档位），没有 ratio/power',
  div.playerFacing && typeof div.playerFacing.lean === 'string' &&
  !('ratio' in div.playerFacing) && !('attackerPower' in div.playerFacing));

console.log(`\n====== 结果: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
