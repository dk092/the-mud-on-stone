// _verify_f8_terrain.js
// 验证「F8 地形/河道/栖息地修正」（docs/09 §一 建设海拔 + docs/10 栖息地修正）：
//   1) map.json regions 层已补数值海拔（四带 ASL：北境 1400–1650 / 中北 1100–1400 / 中南 800–1100 / 南境 400–800）
//   2) world.state.regions 映射出新字段 elevMmin/elevMmax（军事级地形数据入地图）
//   3) 海拔梯度符合"北高南低"（北境顶 > 中北顶 > 中南顶 > 南境顶）
//   4) 栖息地合规修正：披毛犀已北移（docs/10 §四）——兽群在北境带（y<480）、近北境岩泉，
//      南境不再有披毛犀（南境改野牛/鹿，野牛群已在 F9 上南境）
//   5) 北移后不与既有兽群重叠过近
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f8-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }

console.log('== F8 军事级地形：数值海拔入地图 ==');
world.init();
ok('regions 4 个分区', world.state.regions.length === 4, 'n=' + world.state.regions.length);
const byTag = {};
for (const r of world.state.regions) byTag[r.tag] = r;
const elev = {
  北境: [1400, 1650], 中北: [1100, 1400], 中南: [800, 1100], 南境: [400, 800]
};
for (const tag of Object.keys(elev)) {
  const r = byTag[tag];
  ok(`${tag} 有数值海拔`, !!r && typeof r.elevMmin === 'number' && typeof r.elevMmax === 'number',
    r ? `${r.elevMmin}–${r.elevMmax}m` : 'missing');
  ok(`${tag} 海拔=docs/09 建设值`, !!r && r.elevMmin === elev[tag][0] && r.elevMmax === elev[tag][1],
    r ? `${r.elevMmin}–${r.elevMmax}` : '');
}
ok('海拔梯度北高南低', byTag.北境.elevMmax > byTag.中北.elevMmax && byTag.中北.elevMmax > byTag.中南.elevMmax && byTag.中南.elevMmax > byTag.南境.elevMmax,
  `${byTag.北境.elevMmax}/${byTag.中北.elevMmax}/${byTag.中南.elevMmax}/${byTag.南境.elevMmax}`);

console.log('== F8 栖息地合规修正：披毛犀北移 ==');
fauna.init();
const rhinos = fauna.state.herds.filter(h => h.kind === 'rhino');
ok('披毛犀群存在', rhinos.length >= 1);
const rh = rhinos[0];
ok('披毛犀名=北境披毛犀群', rh.name === '北境披毛犀群', rh.name);
ok('披毛犀在北境带（y<480）', rh.y < 480, `y=${Math.round(rh.y)}`);
ok('披毛犀不在南境（无 y>992 的犀群）', rhinos.every(h => h.y < 744), rhinos.map(h => Math.round(h.y)).join(','));
const springRock = { x: 2100, y: 200 };   // 北境岩泉（docs/09/02）
ok('披毛犀近北境岩泉（≤150px）', dist(rh.x, rh.y, springRock.x, springRock.y) <= 150,
  `dist=${Math.round(dist(rh.x, rh.y, springRock.x, springRock.y))}px`);
let minD = Infinity;
for (const h of fauna.state.herds) {
  if (h.id === rh.id) continue;
  const d = dist(rh.x, rh.y, h.x, h.y);
  if (d < minD) minD = d;
}
ok('北移后不与既有兽群重叠过近（>60px）', minD > 60, `min=${Math.round(minD)}px`);
const aurochs = fauna.state.herds.find(h => h.kind === 'aurochs');
ok('南境有野牛群（替代披毛犀生态位）', !!aurochs && aurochs.y > 992, aurochs ? `y=${Math.round(aurochs.y)}` : 'missing');

console.log(`F8 地形/栖息地修正验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
