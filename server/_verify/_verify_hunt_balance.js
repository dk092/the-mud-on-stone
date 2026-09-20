'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_hunt_balance.js —— 大型狩猎平衡：围猎人数 → 落坑概率缩放
//   为什么需要它：少数人侥幸围到一头 2.7t 的猛犸，也来不及在冻透前分割搬完，
//   剩肉只能整块作废——那是**世界资源的纯浪费**（等同运营作弊）。所以要把成功率提前掐掉。
const CONFIG = require('../config');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_hunt_balance ==');
const H = CONFIG.config.hunt;

// 0) 曲线本身
{
  ok('partyFactor 单调不减（1..16）',
     (() => { let prev = -1; for (let n = 1; n <= 16; n++) { const v = CONFIG.partyFactor(n); if (v < prev - 1e-9) return false; prev = v; } return true; })());
  ok('1 人 = minFactor', Math.abs(CONFIG.partyFactor(1) - H.minFactor) < 1e-9, 'got ' + CONFIG.partyFactor(1));
  ok('满编 = fullBoost', Math.abs(CONFIG.partyFactor(H.fullParty) - H.fullBoost) < 1e-9, 'got ' + CONFIG.partyFactor(H.fullParty));
  ok('超过满编不再增（封顶）', Math.abs(CONFIG.partyFactor(H.fullParty + 8) - H.fullBoost) < 1e-9);
  ok('独猎系数 < 一成（象群根本不惧几个人）', CONFIG.partyFactor(1) < 0.1, 'got ' + CONFIG.partyFactor(1).toFixed(3));
  ok('4 人仍不足满编效率的 1/3', CONFIG.partyFactor(H.minParty) < H.fullBoost / 3,
     'got ' + CONFIG.partyFactor(H.minParty).toFixed(3));
  ok('partyEnough 门槛正确（4 人够格 / 3 人不够）', CONFIG.partyEnough(4) === true && CONFIG.partyEnough(3) === false);
}

// 1) 落坑概率：省略人数 = 旧行为（向后兼容，不缩放）
{
  const herd = { kind: 'mammoth', x: 100, y: 100 };
  // 兽道转弯处的坑：onTrailBend 门控把直踏概率抬到 0.92（最易失足的地方）
  const bendPit = { id: 'p1', name: '猎象陷坑', x: 100, y: 100, ownerId: 'o', ownerName: '辰', onTrailBend: true };
  // 野坑（未确认兽道）：基础 0.85
  const plainPit = { id: 'p2', name: '猎象陷坑', x: 100, y: 100, ownerId: 'o', ownerName: '辰' };
  const legacy = fauna.checkPitCollisions(herd, [bendPit]);
  ok('省略 partyN → 概率不缩放（转弯直踏 = 0.92 旧值）',
     legacy.length === 1 && Math.abs(legacy[0].chance - 0.92) < 1e-9,
     JSON.stringify(legacy.map(x => x.chance)));
  ok('未确认兽道的坑：基础 0.85（无门控加成）',
     Math.abs(fauna.checkPitCollisions(herd, [plainPit])[0].chance - 0.85) < 1e-9);

  const one = fauna.checkPitCollisions(herd, [bendPit], 1);
  const full = fauna.checkPitCollisions(herd, [bendPit], H.fullParty);
  ok('1 人围猎：有效概率被压到 ≈0.92×minFactor',
     Math.abs(one[0].chance - 0.92 * CONFIG.partyFactor(1)) < 1e-9,
     'got ' + one[0].chance.toFixed(4));
  ok('满编围猎：有效概率回到基础值', Math.abs(full[0].chance - 0.92) < 1e-9, 'got ' + full[0].chance.toFixed(4));
  ok('人数越多概率越高（1 < 2 < 4 < 8 < 12）',
     (() => { const v = [1, 2, 4, 8, 12].map(n => fauna.checkPitCollisions(herd, [bendPit], n)[0].chance);
              for (let i = 1; i < v.length; i++) if (v[i] <= v[i - 1]) return false; return true; })());
  ok('回传 partyFactor 供广播/日志核对', typeof full[0].partyFactor === 'number' && full[0].partyFactor === 1);
}

// 2) 统计验证：独猎 vs 满编，实测落坑率之比 ≈ 系数之比
{
  const herd = { kind: 'mammoth', x: 100, y: 100 };
  const pit = { id: 'p1', name: '猎象陷坑', x: 100, y: 100, ownerId: 'o', ownerName: '辰' };
  const N = 40000;
  function trialRate(partyN) {
    const ch = fauna.checkPitCollisions(herd, [pit], partyN)[0].chance;
    let hit = 0;
    for (let i = 0; i < N; i++) { if (Math.random() <= ch) hit++; }
    return { ch, rate: hit / N };
  }
  const solo = trialRate(1);
  const full = trialRate(H.fullParty);
  const ratio = solo.rate / full.rate;
  const expect = solo.ch / full.ch;
  ok('独猎实测落坑率 < 满编的 1/5', ratio < 0.2, `solo=${solo.rate.toFixed(4)} full=${full.rate.toFixed(4)} ratio=${ratio.toFixed(3)}`);
  ok('实测比值与系数比值相符（±25%）', Math.abs(ratio - expect) / expect < 0.25,
     `ratio=${ratio.toFixed(3)} expect=${expect.toFixed(3)}`);
}

// 3) 携带上限：单人一次搬不走零头（v0.5.2 起拆成"背运"与"拖曳"两层）
{
  const cap = CONFIG.carryPortions();
  const CARRY_KG = CONFIG.config.carry.maxKg;
  // 背运：现实负重行军量级（40–60 kg）——v0.5.1 把 100 kg 误放在肩上，那是拖曳的量级
  ok('单人背运 ≈133 份（50kg ÷ 0.375kg）', cap === Math.floor(CARRY_KG / 0.375), 'got ' + cap);
  ok('背运上限落在现实负重区间（40–60 kg）', CARRY_KG >= 40 && CARRY_KG <= 60, 'got ' + CARRY_KG);
  ok('单人一次搬走 < 一头象的 3%', cap / 7200 < 0.03, (100 * cap / 7200).toFixed(2) + '%');
  ok('携带有上限且随 kg 换算（不是无限制）', cap > 0 && cap < 7200);
  // 拖曳：把人力的第二层算力接进来（拖架 = 印第安雪橇）
  ok('拖架容量 > 背运（拖着比背着多）', CONFIG.travoisPortions() > cap,
     `travois=${CONFIG.travoisPortions()} carry=${cap}`);
  ok('一人一趟（背 + 拖）= 200 kg ≈ 533 份',
     CONFIG.kgPerHaulerTrip() === CARRY_KG + CONFIG.config.transport.maxKg,
     'got ' + CONFIG.kgPerHaulerTrip());
  // 关掉拖架 → 回到只有背运的旧世界（一键调控可用）
  const saved = CONFIG.config.transport.enabled;
  CONFIG.config.transport.enabled = false;
  ok('关掉拖架后一人一趟退回纯背运（一键调控生效）', CONFIG.kgPerHaulerTrip() === CARRY_KG);
  CONFIG.config.transport.enabled = saved;
}

// 4) 分割速率：为什么要"人手"
{
  const secPer = CONFIG.config.butcher.secPerPortion;
  const onePerMin = 60 / secPer;
  const hoursSolo = 7200 / onePerMin / 60;
  ok('单人割完一头象需数小时（不是几分钟）', hoursSolo >= 4 && hoursSolo <= 24, hoursSolo.toFixed(1) + 'h');
  ok('5 人并行 ≈ 1/5 时间（线性加速）', Math.abs((7200 / (onePerMin * 5) / 60) - hoursSolo / 5) < 1e-6);
  ok('单次可攒额度有上限（防离线攒成天文数字）', CONFIG.carveBudget(1e12) === Math.floor(CONFIG.config.butcher.maxBankSec / secPer));
  ok('额度随真实时间线性增长', CONFIG.carveBudget(60 * 1000) === Math.floor(60 / secPer));
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
