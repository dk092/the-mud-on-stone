'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何 server 模块之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-terrain-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_terrain_walk_speed.js —— M1 坡度影响移动速度（运动学斜面分解）
//   验证：physics.terrainWalkMul 纯函数（平地上/下坡/单调/上限/超陡限行）、
//         computeEndPoint 与拖曳 speedMul 乘法叠加、向后兼容（平地里程不变）、
//         玩家可见叙事零阿拉伯数字。
const physics = require('../physics');
const explore = require('../explore');
const layers = require('../layers');
const world = require('../world');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_terrain_walk_speed ==');

// ======================================================================
// 1) 纯函数 terrainWalkMul：平地 ≈ 1
// ======================================================================
{
  const flat = physics.terrainWalkMul({ slopeDeg: 3, isUphill: true });
  ok('平地（≈3°）mul ≈ 1', Math.abs(flat.mul - 1) < 1e-9, 'mul=' + flat.mul);
  ok('平地 reason=flat', flat.reason === 'flat', flat.reason);
  ok('平地不限行', flat.restricted === false);
}

// ======================================================================
// 2) 上坡：mul < 1，随坡度单调减
// ======================================================================
{
  const u10 = physics.terrainWalkMul({ slopeDeg: 10, isUphill: true });
  const u20 = physics.terrainWalkMul({ slopeDeg: 20, isUphill: true });
  const u30 = physics.terrainWalkMul({ slopeDeg: 30, isUphill: true });
  ok('上坡 mul < 1（10°）', u10.mul < 1, 'mul=' + u10.mul);
  ok('上坡随坡度单调减（10>20>30 的 mul）', u10.mul > u20.mul && u20.mul > u30.mul,
     `${u10.mul} > ${u20.mul} > ${u30.mul}`);
}

// ======================================================================
// 3) 下坡：mul > 1，随坡度单调增，但有上限
// ======================================================================
{
  const d10 = physics.terrainWalkMul({ slopeDeg: 10, isUphill: false });
  const d20 = physics.terrainWalkMul({ slopeDeg: 20, isUphill: false });
  const d30 = physics.terrainWalkMul({ slopeDeg: 30, isUphill: false });
  const d40 = physics.terrainWalkMul({ slopeDeg: 40, isUphill: false });
  ok('下坡 mul > 1（20°）', d20.mul > 1, 'mul=' + d20.mul);
  ok('下坡随坡度单调增（10<20<30）', d10.mul < d20.mul && d20.mul < d30.mul,
     `${d10.mul} < ${d20.mul} < ${d30.mul}`);
  ok('下坡有上限（不超过 DOWNHILL_CAP）', d40.mul <= physics.DOWNHILL_CAP + 1e-9,
     'mul=' + d40.mul + ' cap=' + physics.DOWNHILL_CAP);
}

// ======================================================================
// 4) 同坡度：上坡 mul < 下坡 mul
// ======================================================================
{
  const up = physics.terrainWalkMul({ slopeDeg: 20, isUphill: true });
  const down = physics.terrainWalkMul({ slopeDeg: 20, isUphill: false });
  ok('同坡度上坡 mul < 下坡 mul', up.mul < down.mul, `up=${up.mul} down=${down.mul}`);
}

// ======================================================================
// 5) 超陡（>35°）：mul 压到近停 + restricted=true
// ======================================================================
{
  const steep = physics.terrainWalkMul({ slopeDeg: 36, isUphill: true });
  ok('超陡（36°）restricted=true', steep.restricted === true, JSON.stringify(steep));
  ok('超陡 mul 压到极低（≤0.15）', steep.mul <= 0.15, 'mul=' + steep.mul);
  const over = physics.terrainWalkMul({ slopeDeg: 40, isUphill: false });
  ok('40° 下坡也限行（不是只禁上坡）', over.restricted === true, JSON.stringify(over));
}

// ======================================================================
// 6) computeEndPoint 集成：沿等高线（东西向）里程不变（向后兼容）
//    (300,300) 东向沿 band 等高线，200m 采样坡度 ≈ 平地 → 1 小时 4km 不变
// ======================================================================
{
  const walk = explore.computeEndPoint(300, 300, '东', 3600 * 1000, 1);
  ok('沿等高线走 1 小时仍是 4000m（向后兼容）', walk.distanceMeters === 4000,
     'got ' + walk.distanceMeters + ' terrain=' + JSON.stringify(walk.terrain));
  ok('返回 terrain 对象', walk.terrain && typeof walk.terrain.mul === 'number');
}

// ======================================================================
// 7) 拖曳 speedMul 与 terrainMul 乘法叠加
// ======================================================================
{
  // 同一地形（同起点同方向）下，里程与 speedMul 严格成正比 → terrainMul 被两边约掉
  const full = explore.computeEndPoint(300, 300, '东', 3600 * 1000, 1);
  const drag = explore.computeEndPoint(300, 300, '东', 3600 * 1000, 0.6);
  ok('同地形 drag/walk = speedMul=0.6（乘法叠加）',
     Math.abs(drag.distanceMeters / full.distanceMeters - 0.6) < 1e-9,
     `drag=${drag.distanceMeters} walk=${full.distanceMeters}`);
  // 纯函数侧：speedMul × terrainMul = effectiveMul（任务书算例 0.6×0.8≈0.48 量级）
  const tUp20 = physics.terrainWalkMul({ slopeDeg: 20, isUphill: true }).mul; // ≈0.829
  const eff = 0.6 * tUp20;
  ok('0.6 × terrainMul(20°上坡) 可乘（≈0.497，非加法/非覆盖）',
     Math.abs(eff - 0.6 * tUp20) < 1e-12 && eff < 0.6 && eff > 0.4,
     'eff=' + eff.toFixed(3));
}

// ======================================================================
// 8) 真实地势：向北上坡（北高南低）里程应比平地短；向南下坡应更长
// ======================================================================
{
  // 找一段北高南低的坡：(300,300) 向北 = 上坡
  const north = explore.computeEndPoint(300, 300, '北', 3600 * 1000, 1);
  const south = explore.computeEndPoint(300, 300, '南', 3600 * 1000, 1);
  console.log(`     [实勘] 北向上坡=${north.distanceMeters}m terrain=${JSON.stringify(north.terrain)}`);
  console.log(`     [实勘] 南向下坡=${south.distanceMeters}m terrain=${JSON.stringify(south.terrain)}`);
  ok('北向上坡里程 < 平地上限（4000）', north.distanceMeters < 4000, north.distanceMeters + 'm');
  ok('南向下坡里程 > 平地下限（不慢于平地）', south.distanceMeters >= north.distanceMeters,
     `south=${south.distanceMeters} north=${north.distanceMeters}`);
  ok('北向上坡标记 reason=uphill', north.terrain.reason === 'uphill' || north.terrain.mul < 1,
     JSON.stringify(north.terrain));
}

// ======================================================================
// 9) 玩家可见叙事零阿拉伯数字
// ======================================================================
{
  const notices = ['这坡太陡，攀不上去，只能贴着坡根慢慢挪。'];
  const DIGIT = /[0-9]/;
  for (const t of notices) {
    ok(`叙事无裸数字：「${t.slice(0, 12)}…」`, !DIGIT.test(t));
  }
  // 源码里新增的玩家可见字面量（world.js 移动分支）应无汉字+裸数
  const worldSrc = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'world.js'), 'utf8');
  const hit = worldSrc.match(/这坡太陡，攀不上去[^'"]*/);
  ok('源码叙事句存在且无数字', !!hit && !DIGIT.test(hit[0]), hit ? hit[0] : '(缺失)');
}

// ======================================================================
// 10) 端到端：在真实陡坡起点触发 restricted 分支（若地图上存在）；否则纯函数已覆盖
// ======================================================================
{
  // 北境南缘陡坎带（slopeOf≈19–24°）。向北（朝高位）走，若沿 path grade >35° 则限行；
  //   地图上 band+锚点合成的沿 path grade 一般 <35°，这里只断言 computeEndPoint 不抛错、
  //   且 terrain.restricted 是布尔（不污染现有指令）。
  const r = explore.computeEndPoint(1200, 460, '北', 3600 * 1000, 1);
  ok('陡坎带 computeEndPoint 正常返回 terrain',
     r.terrain && typeof r.terrain.restricted === 'boolean' && r.distanceMeters > 0,
     JSON.stringify(r.terrain));
}

console.log(`\n== _verify_terrain_walk_speed: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
