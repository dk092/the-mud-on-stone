'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-site-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_siteRules.js —— 选址映射层：真实地形高程驱动坡度
//   设计结论：坡度从 detRand 伪随机改为「分区高程带 + 带内北高南低梯度 + 稳定微地形」；
//   北境陡（滚石宜）、南境缓（滚石不宜）、同坐标复测一致、无时间依赖。
const world = require('../world');
const siteRules = require('../siteRules');
const construction = require('../construction'); // 确认 siteRules 接入不破坏 construction 加载

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_siteRules ==');
world.init();

// 1) 确定性：同坐标恒同结果
const a = siteRules.slopeAt(1200, 600);
const b = siteRules.slopeAt(1200, 600);
ok('slopeAt 同坐标复测一致', a === b, `a=${a} b=${b}`);

// 2) 无时间依赖（slopeAt 不含小时/now）
const t1 = siteRules.slopeAt(600, 400);
ok('slopeAt 无时间依赖', t1 === siteRules.slopeAt(600, 400));

// 3) 坡度范围（应落在 [3, 28]，不越界）
let inRange = true, lo = 999, hi = -999;
for (let x = 40; x < 2400; x += 240) {
  for (let y = 20; y < 1488; y += 160) {
    const s = siteRules.slopeAt(x, y);
    if (s < 3 || s > 28) inRange = false;
    if (s < lo) lo = s; if (s > hi) hi = s;
  }
}
ok('坡度范围 3–28', inRange, `lo=${lo} hi=${hi}`);

// 4) 军事级梯度（docs/09 建设值）：北境高原面平坦（非上位坡）；陡坎带（北境南缘 y≈450–480）是上位坡带
function avg(ys) {
  let sum = 0, n = 0;
  for (let x = 40; x < 2400; x += 240) { for (const y of ys) { sum += siteRules.slopeAt(x, y); n++; } }
  return sum / n;
}
const north = avg([60, 140, 260, 380]);   // 北境高原内部
const south = avg([1060, 1200, 1350, 1460]); // 南境低地
ok('北境高原内部均坡 <15°（平坦冻原，非上位坡）', north < 15, `north=${north.toFixed(1)}`);
ok('南境均坡 <15°（低地，滚石不宜）', south < 15, `south=${south.toFixed(1)}`);
// 带内宏观梯度（docs/09 §一：北境 1650→1400 缓、中南 1100→800 急）——中南带均坡应 > 北境带均坡
const midS = avg([780, 860, 950]);
ok('中南带均坡 > 北境带均坡（docs/09 带内渐变建设值）', midS > north, `midS=${midS.toFixed(1)} north=${north.toFixed(1)}`);

// 5) 滚石可用：北境南缘陡坎带（docs/09 §二：上位坡理论分布带）存在坡度 15–30 的选址点
let northHasBoulder = false;
for (let x = 40; x < 2400; x += 240) { for (const y of [430, 455, 470, 485]) { const s = siteRules.slopeAt(x, y); if (s >= 15 && s <= 30) northHasBoulder = true; } }
ok('北境南缘陡坎带存在滚石可用选址（≥15°）', northHasBoulder);

// 6) 分区名
ok('regionLabel 北境', siteRules.regionLabel(200, 150) === '北境');
ok('regionLabel 南境', siteRules.regionLabel(1100, 1300) === '南境');

// 7) construction 加载正常（siteRules 接入不破坏）
ok('construction 加载正常', typeof construction.releaseBoulder === 'function');

// 8) P2-1（docs/07 方案A）：releaseBoulder 读共享 traps 实体，任意玩家可拉别人的滚石
{
  const traps = require('../traps');
  const player = world.state.players.get('p_seed_0001');
  const boulderId = 'verify_boulder_shared';
  traps.addTrap({ id: boulderId, type: 'boulder', name: '猎象滚石', x: player.x, y: player.y, ownerId: 'other_owner', ownerName: '别人', trapState: 'armed', createdAt: Date.now() });
  const r = construction.releaseBoulder(player, {});
  ok('releaseBoulder 可拉别人的滚石（无归属）', r.ok === true && r.released && r.released.id === boulderId, JSON.stringify(r));
  ok('释放后共享滚石已注销', !traps.allTraps().some(t => t.id === boulderId));
  ok('releaseBoulder 返回 warnedPath 字段（三级警告通道）', typeof r.warnedPath === 'boolean');
}


// 9) F2 新地形函数：确定性（同坐标复测一致，无时间依赖）
{
  const checks = [
    ['shadeAt', () => siteRules.shadeAt(1200, 460)],
    ['lowlandAt', () => siteRules.lowlandAt(1000, 540)],
    ['drynessAt', () => siteRules.drynessAt(1000, 540)],
    ['windExposure', () => siteRules.windExposureAt(1166, 480, false)],
  ];
  for (const [name, fn] of checks) {
    ok(name + ' 同坐标复测一致', fn() === fn(), 'v=' + fn());
  }
  // 值域 [0,1]
  ok('shadeAt 落在 [0,1]', siteRules.shadeAt(1200, 460) >= 0 && siteRules.shadeAt(1200, 460) <= 1);
  ok('lowlandAt 落在 [0,1]', siteRules.lowlandAt(1000, 540) >= 0 && siteRules.lowlandAt(1000, 540) <= 1);
  ok('drynessAt 落在 [0,1]', siteRules.drynessAt(1000, 540) >= 0 && siteRules.drynessAt(1000, 540) <= 1);

  // 10) 已知坐标合理：陡坎上位坡、北缘背阴、白骨河谷低洼、河滩潮润
  ok('陡坎带坡度大（≥15°上位坡）', siteRules.slopeAt(1200, 460) >= 15, 'slope=' + siteRules.slopeAt(1200, 460));
  ok('北缘比南缘更背阴（shade 北>南）', siteRules.shadeAt(200, 100) > siteRules.shadeAt(200, 420), '北=' + siteRules.shadeAt(200, 100).toFixed(2) + ' 南=' + siteRules.shadeAt(200, 420).toFixed(2));
  ok('白骨河谷低洼度高（>0.8）', siteRules.lowlandAt(1000, 540) > 0.8, 'lowland=' + siteRules.lowlandAt(1000, 540));
  ok('远离河谷比河滩更干燥', siteRules.drynessAt(1000, 540) > siteRules.drynessAt(1100, 1300), '远=' + siteRules.drynessAt(1000, 540).toFixed(2) + ' 河滩=' + siteRules.drynessAt(1100, 1300).toFixed(2));
  ok('有岩洞遮蔽风暴露低(=0.2)', siteRules.windExposureAt(1200, 460, true) === 0.2);
  ok('开阔地风暴露高于遮蔽', siteRules.windExposureAt(1166, 480, false) > 0.2, 'wind=' + siteRules.windExposureAt(1166, 480, false));
}

console.log(`\n== result: pass ${pass} / fail ${fail} ==`);
process.exit(fail ? 1 : 0);
