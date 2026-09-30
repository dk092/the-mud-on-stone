// _verify_f6_materials.js
// 验证「F6 增强材料」（docs/08：拾贝/割草/取土/磨粉/和泥 + 材料账本 shell/lime/fiber/clay/mortar）：
//   1) 账本只加不改名：新键可读写，旧档缺键按 0（不崩、不改名）
//   2) 采集走世界坐标资源点：拾贝=近水(fish/spring/pebble≤30m)、割草=近草甸(bush)、取土=近缓坡黏地(clay_slope)
//   3) 越界/不近点产出 0（失败分支）
//   4) 冬季门：水面结冰摸不到贝、雪覆割不到草（seasonOf=winter）
//   5) 加工：磨粉=贝→钙粉（shell-2→lime+1）；粗磨判废（疲劳>75 磨废一只不产出）
//   6) 和泥三档组分校验：土泥(clay+水) < 草筋泥(+fiber) < 钙粉泥(+lime)；缺组分和不出对应档；档位覆盖式
//   7) 指令层接线：拾贝/和钙粉泥等 raw 经 command() 可达
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f6-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');
world.init();
fauna.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

// 假时钟：默认 2026-09（秋，非冬）；冬季测试切成 1 月
let FAKE = Date.UTC(2026, 8, 24);   // 9 月
const REAL_NOW = Date.now;
Date.now = () => FAKE;

const r = world.enterWorld({ name: '匠', role: 'member' });
const pid = r.player.id;
const p = world.state.players.get(pid);
p.online = true;

// 从世界资源里找测试坐标（程序化补点 + map.json 元素）
const res = world.state.resources;
const center = rr => ({ x: rr.x + (rr.width || 16) / 2, y: rr.y + (rr.height || 16) / 2 });
const findBy = subtype => res.filter(rr => rr.subtype === subtype).map(center)[0];
const fishPt = findBy('fish');
const bushPt = findBy('bush');
const clayPt = findBy('clay_slope');
const springPt = findBy('spring');

console.log('== 1 账本：只加不改名、老档缺键按 0 ==');
p.materials = { pebble: 3, flint: 1 };   // 模拟老档（无新键）
ok('旧档缺键读取为 0（不崩）', (p.materials.shell || 0) === 0 && (p.materials.lime || 0) === 0 && (p.materials.mortar || 0) === 0);
p.x = fishPt.x; p.y = fishPt.y;
let res1 = world.pickShell(pid);
ok('拾贝成功（老档也能加新键）', res1.ok === true && p.materials.shell === 2, `shell=${p.materials.shell}`);
ok('旧键未被改名/覆盖', p.materials.pebble === 3, `pebble=${p.materials.pebble}`);

console.log('== 2 采集走世界坐标资源点 ==');
p.materials = { shell: 0, fiber: 0, clay: 0 };
p.x = 60; p.y = 60;   // 远离任何资源（北境空地）
let rFar = world.pickShell(pid);
ok('离水太远摸不到贝（产出 0）', rFar.ok === false && (p.materials.shell || 0) === 0);
rFar = world.cutFiber(pid);
ok('离草甸太远割不到草（产出 0）', rFar.ok === false && (p.materials.fiber || 0) === 0);
rFar = world.pickClay(pid);
ok('离黏地太远取不到土（产出 0）', rFar.ok === false && (p.materials.clay || 0) === 0);
p.x = bushPt.x; p.y = bushPt.y;
res1 = world.cutFiber(pid);
ok('近草甸割草成功 fiber+2', res1.ok === true && p.materials.fiber === 2, `fiber=${p.materials.fiber}`);
p.x = clayPt.x; p.y = clayPt.y;
res1 = world.pickClay(pid);
ok('近缓坡黏地取土成功 clay+2', res1.ok === true && p.materials.clay === 2, `clay=${p.materials.clay}`);
p.x = springPt.x; p.y = springPt.y;
res1 = world.pickShell(pid);
ok('近泉摸贝成功 shell+2', res1.ok === true && p.materials.shell === 2, `shell=${p.materials.shell}`);

console.log('== 3 冬季门 ==');
FAKE = Date.UTC(2026, 0, 15);   // 1 月（冬）
p.x = fishPt.x; p.y = fishPt.y;
rFar = world.pickShell(pid);
ok('冬季水面结冰摸不到贝', rFar.ok === false && /冻/.test(rFar.error));
p.x = bushPt.x; p.y = bushPt.y;
rFar = world.cutFiber(pid);
ok('冬季雪覆割不到草', rFar.ok === false && /雪/.test(rFar.error));
FAKE = Date.UTC(2026, 8, 24);   // 回秋

console.log('== 4 磨粉：贝→钙粉 + 粗磨判废 ==');
p.materials = { shell: 1, lime: 0 };
p.x = fishPt.x; p.y = fishPt.y;
rFar = world.grindLime(pid);
ok('贝壳不足磨不了粉', rFar.ok === false && (p.materials.lime || 0) === 0);
p.materials = { shell: 2, lime: 0 };
res1 = world.grindLime(pid);
ok('磨粉成功 shell-2 → lime+1', res1.ok === true && p.materials.shell === 0 && p.materials.lime === 1, `shell=${p.materials.shell} lime=${p.materials.lime}`);
p.materials = { shell: 2, lime: 0 };
p.life.fatigue = 90;   // 粗磨判废门槛（>75）
rFar = world.grindLime(pid);
ok('疲劳>75 粗磨判废（耗一只贝、不产出）', rFar.ok === false && p.materials.shell === 1 && (p.materials.lime || 0) === 0, `shell=${p.materials.shell} lime=${p.materials.lime}`);
p.life.fatigue = 0;

console.log('== 5 和泥三档组分校验 ==');
p.materials = { clay: 0, fiber: 0, lime: 0, mortar: 0 };
p.x = springPt.x; p.y = springPt.y;
rFar = world.mixMortar(pid, 'mud');
ok('无黏土和不出泥', rFar.ok === false);
p.materials = { clay: 1, fiber: 0, lime: 0, mortar: 0 };
res1 = world.mixMortar(pid, 'mud');
ok('土泥：clay+水 → mortar+1', res1.ok === true && p.materials.mortar === 1 && p.materials.mortarGrade === '土泥', `mortar=${p.materials.mortar} grade=${p.materials.mortarGrade}`);
p.materials = { clay: 1, fiber: 0, lime: 0, mortar: 0 };
rFar = world.mixMortar(pid, 'straw');
ok('无草筋和不出草筋泥（组分校验）', rFar.ok === false);
p.materials = { clay: 1, fiber: 1, lime: 0, mortar: 0 };
res1 = world.mixMortar(pid, 'straw');
ok('草筋泥：+fiber → 草筋泥（fiber-1）', res1.ok === true && p.materials.fiber === 0 && p.materials.mortar === 1 && p.materials.mortarGrade === '草筋泥');
p.materials = { clay: 1, fiber: 0, lime: 0, mortar: 0 };
rFar = world.mixMortar(pid, 'lime');
ok('无钙粉和不出钙粉泥（组分校验）', rFar.ok === false);
p.materials = { clay: 1, fiber: 0, lime: 1, mortar: 0 };
res1 = world.mixMortar(pid, 'lime');
ok('钙粉泥：+lime → 钙粉泥·原始混凝土（lime-1）', res1.ok === true && p.materials.lime === 0 && p.materials.mortar === 1 && p.materials.mortarGrade === '钙粉泥', `grade=${p.materials.mortarGrade}`);
p.x = 60; p.y = 60;
p.materials = { clay: 1, lime: 1, mortar: 0 };
rFar = world.mixMortar(pid, 'lime');
ok('离水太远和不成泥（失败分支）', rFar.ok === false);

console.log('== 6 指令层接线 ==');
p.x = fishPt.x; p.y = fishPt.y;
p.materials = { shell: 0, fiber: 0, clay: 0, lime: 0, mortar: 0 };
let c = world.command(pid, '拾贝');
ok('「拾贝」经 command() 可达', c.ok === true && p.materials.shell === 2);
p.x = clayPt.x; p.y = clayPt.y;
c = world.command(pid, '取土');
ok('「取土」经 command() 可达', c.ok === true && p.materials.clay === 2);
p.materials = { shell: 0, fiber: 0, clay: 1, lime: 1, mortar: 0 };
c = world.command(pid, '和钙粉泥');
ok('「和钙粉泥」经 command() 可达', c.ok === true && p.materials.mortar === 1 && p.materials.mortarGrade === '钙粉泥');

Date.now = REAL_NOW;
console.log(`F6 增强材料验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
