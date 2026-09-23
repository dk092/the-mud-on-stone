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

// 4) 真实梯度：北境均坡 > 南境均坡（北高南低）
function avg(ys) {
  let sum = 0, n = 0;
  for (let x = 40; x < 2400; x += 240) { for (const y of ys) { sum += siteRules.slopeAt(x, y); n++; } }
  return sum / n;
}
const north = avg([60, 140, 260, 380]);   // 北境
const south = avg([1060, 1200, 1350, 1460]); // 南境
ok('北境均坡 > 南境均坡（真实地形）', north > south, `north=${north.toFixed(1)} south=${south.toFixed(1)}`);

// 5) 滚石可用：北境存在坡度 15–30 的选址点（滚石宜），南境均 <15（滚石不宜）
let northHasBoulder = false;
for (let x = 40; x < 2400; x += 240) { for (const y of [60, 140, 260]) { const s = siteRules.slopeAt(x, y); if (s >= 15 && s <= 30) northHasBoulder = true; } }
ok('北境有滚石可用选址（≥15°）', northHasBoulder);
ok('南境均坡 <15°（滚石不宜，真实低地）', south < 15, `south=${south.toFixed(1)}`);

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

console.log(`\n== result: pass ${pass} / fail ${fail} ==`);
process.exit(fail ? 1 : 0);
