'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_temperature_cave.js —— 体温物理模型：三区 × 洞内/露天 × 冬/夏
// 【为什么要有这份验证】v0.7.0 的 R1 物理模型把 temperatureByY（体感尺度 25/55/80）当成摄氏度
//   再代进 25 + C×2（等价 2×T_geo−35），结果中部 -16℃ 严冬露天体温反而升到 75、南境 100：
//   季节与庇护所双双失效，而当时 42 份 _verify 全绿——因为它们压根没覆盖体温。
//   ⇒ 本脚本把"寒冷必须成立、庇护所必须成立"钉成不变量，防止再次静默回归。
const life = require('../life');
const CONFIG = require('../config');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}

const DAY = 24 * 3600 * 1000;
const Jan = new Date(2026, 0, 15, 12, 0, 0).getTime();   // 严冬
const Jul = new Date(2026, 6, 15, 12, 0, 0).getTime();   // 盛夏
const Y = { north: 100, mid: 240, south: 400 };

/** 24h 静置后的体温 */
function settle(t0, y, { shelter = false, clothes = 0, fire = false, hours = 24, policy = 'sustain' } = {}) {
  const l = life.createLifeState();
  l.temperature = 55;          // 从"正常"起步
  l.inShelter = shelter;
  l.lastTick = t0;
  life.tickLife(l, hours * 3600 * 1000, {
    now: t0, inShelter: shelter, yCoord: y,
    clothesWarmth: clothes, fireNear: fire, policy
  });
  return l.temperature;
}

console.log('=== 1. 两套口径不混（摄氏 vs 体感尺度）===');
// ambientTempC 是摄氏度；temperatureByY / life.temperature 是体感尺度，绝不能互相代入
ok('中部严冬是零下（摄氏口径）', life.ambientTempC(Jan, Y.mid) < -10, life.ambientTempC(Jan, Y.mid) + '℃');
ok('北境严冬比南境冷（摄氏）', life.ambientTempC(Jan, Y.north) < life.ambientTempC(Jan, Y.south));
ok('体感尺度随摄氏单调（tempCToLife）',
  CONFIG.tempCToLife(-24) < CONFIG.tempCToLife(-16) && CONFIG.tempCToLife(-16) < CONFIG.tempCToLife(14));
ok('洞穴恒温 = 当地年均温，三区递增',
  life.caveTempC(Y.north) < life.caveTempC(Y.mid) && life.caveTempC(Y.mid) < life.caveTempC(Y.south),
  `${life.caveTempC(Y.north).toFixed(1)} / ${life.caveTempC(Y.mid).toFixed(1)} / ${life.caveTempC(Y.south).toFixed(1)} ℃`);

console.log('=== 2. 地理梯度：越北越冷（冬 / 夏，露天）===');
const wN = settle(Jan, Y.north), wM = settle(Jan, Y.mid), wS = settle(Jan, Y.south);
const sN = settle(Jul, Y.north), sM = settle(Jul, Y.mid), sS = settle(Jul, Y.south);
console.log(`  冬: 北 ${wN} / 中 ${wM} / 南 ${wS}　夏: 北 ${sN} / 中 ${sM} / 南 ${sS}`);
ok('冬季 北 < 中 < 南', wN < wM && wM < wS);
ok('夏季 北 < 中 < 南', sN < sM && sS >= sM);

console.log('=== 3. 季节梯度：同一地点冬天比夏天冷 ===');
ok('中部 冬 < 夏', wM < sM, `${wM} < ${sM}`);
ok('北境 冬 < 夏', wN < sN, `${wN} < ${sN}`);

console.log('=== 4. 庇护所必须成立（AGENTS.md 铁律：洞里不能冻死人）===');
for (const [name, y] of [['北境', Y.north], ['中部', Y.mid], ['南境', Y.south]]) {
  const cave = settle(Jan, y, { shelter: true });
  const open = settle(Jan, y, {});
  ok(`${name} 洞内 24h 高于危险线 30`, cave > 30, `洞内 ${cave} / 露天 ${open}`);
  ok(`${name} 洞内明显暖于露天（差 ≥ 20）`, cave - open >= 20, `差 ${cave - open}`);
}

console.log('=== 5. 寒冷必须是真威胁（严冬裸奔露天要掉下来）===');
ok('北境严冬露天裸奔 24h ≤ 30', wN <= 30, 'got ' + wN);
ok('中部严冬露天裸奔 24h ≤ 30', wM <= 30, 'got ' + wM);
// 物理模型注释的标定：裸奔 -16℃ 约 2h 从 55 掉到 30
const twoH = settle(Jan, Y.mid, { hours: 2 });
ok('中部严冬裸奔 2h 逼近危险线（20~40）', twoH >= 20 && twoH <= 40, 'got ' + twoH);

console.log('=== 6. 火与衣物的作用方向 ===');
ok('中部严冬：有火暖于无火',
  settle(Jan, Y.mid, { fire: true }) > settle(Jan, Y.mid, {}));
ok('北境严冬：皮衣不比裸奔更冷',
  settle(Jan, Y.north, { clothes: 70 }) >= settle(Jan, Y.north, {}));

console.log('=== 7. 托管策略读 config（AGENTS.md 铁律 6：不许写死）===');
const B = CONFIG.config.body;
const protectT = settle(Jan, Y.north, { shelter: false, policy: 'protect', clothes: 0 });
const sustainT = settle(Jan, Y.north, { shelter: false, policy: 'sustain', clothes: 0 });
// protect：opts.hosted 未传 → 并非免疫分支，这里验证的是"非托管下两档一致"，
// 真正的 protect 夹取由 hosted=true 触发，单独验：
const lp = life.createLifeState(); lp.temperature = 55; lp.lastTick = Jan;
life.tickLife(lp, DAY, { now: Jan, inShelter: false, yCoord: Y.north, hosted: true, policy: 'protect' });
const ls = life.createLifeState(); ls.temperature = 55; ls.lastTick = Jan;
life.tickLife(ls, DAY, { now: Jan, inShelter: false, yCoord: Y.north, hosted: true, policy: 'sustain' });
ok(`protect 档托管夹在 [${B.protectFloor}, ${B.protectCeil}]`,
  lp.temperature >= B.protectFloor && lp.temperature <= B.protectCeil, 'got ' + lp.temperature);
ok('sustain 档托管不享受保命（可冷透）', ls.temperature < B.protectFloor, 'got ' + ls.temperature);
ok('非托管下 protect/sustain 同权', protectT === sustainT, `${protectT} / ${sustainT}`);

console.log('=== 8. 可注入 now（模拟时钟，离线补算不能吃真实时钟）===');
const a1 = settle(Jan, Y.mid, {});
const a2 = settle(Jan, Y.mid, {});
ok('同一注入时刻结果稳定', a1 === a2, `${a1} / ${a2}`);
ok('注入严冬 ≠ 注入盛夏', a1 !== settle(Jul, Y.mid, {}));

console.log(fails === 0 ? 'RESULT: ALL OK' : `RESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
