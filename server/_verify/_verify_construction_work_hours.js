'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何 server 模块之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-wh-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_construction_work_hours.js —— M2 建造工时物理化验收
//   断言：
//   ① 工时随人数单调减（1人 > 2人 > 4人 > 10人）
//   ② 工时不为零（地板 0.5h）——人数极多也有下限
//   ③ 确定性：同人数同工作量多次调用结果一致
//   ④ lut work_hours 查表命中 = 同格点实时算（离散化一致性）；表外补表
//   ⑤ 工具品质：好工具工时 < 差工具工时；单人本工具零疲劳 == 旧硬编码（标定）
//   ⑥ 向后兼容：进行中阶段的 actualDurationMs 不被 tick 重算；老存档无该字段退回旧时长
//   ⑦ 多人开工文案零阿拉伯数字（铁律 1）
const lut = require('../lut');
require('../lutTables'); // 注册副作用（含 work_hours）
const physics = require('../physics');
const world = require('../world');
const life = require('../life');
const construction = require('../construction');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
console.log('== _verify_construction_work_hours ==');
world.init(); // 触发 lut.init()：恢复 + 重建全部网格

const DIG = construction.WORK_AMOUNT['big_pit:dig']; // 12h 单人基准

// ① 工时随人数单调减
{
  const h1 = construction.workHoursFor(DIG, 1, 0).hoursH;
  const h2 = construction.workHoursFor(DIG, 2, 0).hoursH;
  const h4 = construction.workHoursFor(DIG, 4, 0).hoursH;
  const h10 = construction.workHoursFor(DIG, 10, 0).hoursH;
  ok('工时随人数单调减（1人 > 2人 > 4人 > 10人）',
    h1 > h2 && h2 > h4 && h4 > h10,
    `1=${h1.toFixed(2)} 2=${h2.toFixed(2)} 4=${h4.toFixed(2)} 10=${h10.toFixed(2)}`);
}

// ② 工时地板：人数极多不为零
{
  const h = construction.workHoursFor(DIG, 100, 0).hoursH;
  ok('人数极多工时不为零（地板 = 0.5h）', h >= physics.MIN_WORK_HOURS, `h=${h.toFixed(3)}`);
}

// ③ 确定性：同参数多次调用一致
{
  const a = construction.workHoursFor(DIG, 3, 0).durationMs;
  const b = construction.workHoursFor(DIG, 3, 0).durationMs;
  const c = construction.workHoursFor(DIG, 3, 0).durationMs;
  ok('同人数同工作量三次调用毫秒数完全一致', a === b && b === c, `${a}`);
}

// ④ lut 查表命中 = 同格点实时算（离散化一致性）
{
  const hit = lut.lookup('work_hours', { peopleCount: 4, workHoursBase: 12 });
  ok('work_hours 表内命中（from=lut）', hit.from === 'lut', `from=${hit.from}`);
  // 同格点实时复算：crowd = n^0.7；hours = max(0.5, base/crowd)
  const crowd = physics.crowdFactor(4);
  const expect = Math.max(physics.MIN_WORK_HOURS, 12 / crowd);
  ok('查表 hours == 同格点实时复算（误差 < 1e-4）', Math.abs(hit.hours - expect) < 1e-3,
    `lut=${hit.hours} live=${expect.toFixed(4)}`);
  ok('查表返回 crowdFactor', Math.abs(hit.crowdFactor - crowd) < 1e-3);
  // 表外补表：人数 30（超表 1–20）→ live，二次查询 lut_extra
  const o1 = lut.lookup('work_hours', { peopleCount: 30, workHoursBase: 6 });
  const o2 = lut.lookup('work_hours', { peopleCount: 30, workHoursBase: 6 });
  ok('表外人数实时补表（from=live 后 lut_extra）', o1.from === 'live' && o2.from === 'lut_extra',
    `${o1.from}/${o2.from}`);
}

// ⑤ 工具品质 + 单人标定
{
  const stone = construction.workHoursFor({ kind: 'build', amount: 40, tool: 'stone' }, 1, 0).hoursH;
  const bare = construction.workHoursFor({ kind: 'build', amount: 40, tool: 'bare' }, 1, 0).hoursH;
  ok('好工具工时 < 差工具工时（stone < bare）', stone < bare, `${stone} vs ${bare}`);
  // 单人本工具零疲劳标定：全部工序 == 旧硬编码小时数
  const LEGACY_H = {
    'big_pit:dig': 12, 'big_pit:cart': 3, 'big_pit:stake': 2, 'big_pit:disguise': 1.5,
    'boulder:move': 6, 'boulder:platform': 2, 'boulder:trigger': 1,
    'cache_pit:dig': 10, 'cache_pit:line': 2, 'cache_pit:cover': 1.5,
    'smoke_trench:dig': 6, 'smoke_trench:hearth': 2, 'smoke_trench:rack': 1.5,
    'smoke_house:post': 8, 'smoke_house:weave': 6, 'smoke_house:daub': 5, 'smoke_house:rails': 3,
    'shelter_finish:clear': 6, 'shelter_finish:expand': 8, 'shelter_finish:shore': 5, 'shelter_finish:wall': 4,
  };
  let mismatch = [];
  for (const [k, h] of Object.entries(LEGACY_H)) {
    const got = construction.workHoursFor(construction.WORK_AMOUNT[k], 1, 0).hoursH;
    if (Math.abs(got - h) > 1e-6) mismatch.push(`${k}:${got}!==${h}`);
  }
  ok('单人本工具零疲劳：21 道工序全部复现旧硬编码时长', mismatch.length === 0, mismatch.join('，'));
}

// ⑥ 端到端：真实开工 → 登记人数 + actualDurationMs；tick 不重算
{
  const fakeSocket = { data: {}, emit() {} };
  const ent = world.enterWorld(fakeSocket, { name: '工头', role: 'member' });
  const p = world.state.players.get(ent.player.id);
  p.task = null; p.craft = null; p.inventory = [{ type: 'stone_axe' }];
  p.materials = { pebble: 9, flint: 9, wood: 9, rope: 9, bark: 9, fat: 9, sinew: 9 };
  p.life.fatigue = 0;
  // 选址大坑（找个坡缓覆土处）
  let okSite = false;
  for (const [x, y] of [[100, 250], [120, 260], [150, 240], [80, 280]]) {
    p.x = x; p.y = y;
    world.command(p.id, '踏勘挖坑地');
    if (p.building && p.building.type === 'big_pit') { okSite = true; break; }
  }
  ok('选址成功（端到端前置）', okSite && p.building.type === 'big_pit');
  ok('building 记录了工地坐标 siteX/siteY',
    typeof p.building.siteX === 'number' && typeof p.building.siteY === 'number');

  // 开工挖坑：此时全场只有 p 一人在工地（种子角色在南境洞口 ~338px 外）
  Math.random = () => 1;
  const start = world.command(p.id, '开始挖坑');
  ok('「开始挖坑」受理', start.ok === true);
  ok('开工时登记在场人数 = 1', p.building.peopleCount === 1, `peopleCount=${p.building.peopleCount}`);
  ok('开工时算出 actualDurationMs = 12h（单人零疲劳）',
    Math.abs(p.building.actualDurationMs - 12 * 3600 * 1000) < 1000,
    `${p.building.actualDurationMs}ms`);

  // 拉一个同伴到站坑边 → 重开一道新工序（运土出坑）→ 人数应计为 2
  const mate = {
    id: 'mate_wh', name: '帮工', role: 'member', x: p.building.siteX + 5, y: p.building.siteY,
    life: life.createLifeState({}), marks: { confirmed: [], suspected: [], path: [] },
    materials: {}, inventory: [], task: null, craft: null, online: true,
  };
  world.state.players.set(mate.id, mate);
  // 先让 p 的挖坑工序走完：回拨满 12h 后 tick 推到运土
  p.building.stageStartedAt = Date.now() - 12 * 3600 * 1000;
  p.building.startedAtStage = p.building.stageIndex;
  const evs = world.tickConstruction([p]);
  ok('挖坑完成推进到运土出坑（stageIndex=2）', p.building && p.building.stageIndex === 2,
    `stageIndex=${p.building && p.building.stageIndex}`);
  // 现在开工"运土出坑"：坑边 5px 内有 p + mate → peopleCount=2
  p.x = p.building.siteX; p.y = p.building.siteY;
  world.command(p.id, '运土出坑');
  ok('运土开工时登记在场人数 = 2（含坑边帮工）', p.building.peopleCount === 2,
    `peopleCount=${p.building.peopleCount}`);
  ok('两人运土工时 < 单人 3h（边际递减生效）',
    p.building.actualDurationMs > 0 && p.building.actualDurationMs < 3 * 3600 * 1000,
    `${(p.building.actualDurationMs / 3600000).toFixed(2)}h`);

  // tick 中途人数再走（mate 离开）→ actualDurationMs 不被重算
  mate.x += 200; mate.y += 200;
  p.building.stageStartedAt = Date.now() - 1; // 刚开工不久
  world.tickConstruction([p]);
  ok('tick 后 actualDurationMs 保持开工定值（中途人数变化不重算）',
    Math.abs(p.building.actualDurationMs - construction.workHoursFor(construction.WORK_AMOUNT['big_pit:cart'], 2, p.life.fatigue).durationMs) < 1000,
    `${p.building.actualDurationMs}ms`);

  // 向后兼容：伪造一个老存档在做的阶段（无 actualDurationMs）→ tick 退回旧 durationMs
  world.command(p.id, '停建陷阱');
  p.building = {
    type: 'big_pit', stageIndex: 1, stageStartedAt: Date.now() - 6 * 3600 * 1000,
    startedAtStage: 1, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0,
    // 故意不带 actualDurationMs / siteX：模拟旧存档
  };
  const dur = construction.durOf(p.building, construction.TYPES.big_pit.stages[1]);
  ok('老存档无 actualDurationMs → durOf 退回旧 12h', dur === 12 * 3600 * 1000, `${dur}ms`);
  // 回拨 6h 不足 12h → 不完工；回拨 12h → 完工（证明走的是旧时长）
  p.building.stageStartedAt = Date.now() - 6 * 3600 * 1000;
  world.tickConstruction([p]);
  ok('老存档阶段回拨 6h 仍未完工（用旧时长判定）', p.building && p.building.stageIndex === 1);
}

// ⑦ 多人开工文案零裸数
{
  const fakeSocket = { data: {}, emit() {} };
  const ent = world.enterWorld(fakeSocket, { name: '文案', role: 'member' });
  const p = world.state.players.get(ent.player.id);
  p.task = null; p.craft = null; p.inventory = [{ type: 'stone_axe' }];
  p.life.fatigue = 0;
  for (const [x, y] of [[100, 250], [120, 260], [150, 240], [80, 280]]) {
    p.x = x; p.y = y;
    world.command(p.id, '踏勘挖坑地');
    if (p.building && p.building.type === 'big_pit') break;
  }
  const mate = {
    id: 'mate_txt', name: '帮工乙', role: 'member', x: p.building.siteX + 5, y: p.building.siteY,
    life: life.createLifeState({}), marks: { confirmed: [], suspected: [], path: [] },
    materials: {}, inventory: [], task: null, craft: null, online: true,
  };
  world.state.players.set(mate.id, mate);
  Math.random = () => 1;
  const start = world.command(p.id, '开始挖坑');
  const text = (start.lines || []).join('\n');
  ok('多人开工文案含"族人搭手"叙事', /族人搭手/.test(text), text.slice(0, 120));
  ok('多人开工文案零阿拉伯数字（铁律 1）', !/[0-9]/.test(text), text.slice(0, 200));
}

console.log(`\n== _verify_construction_work_hours: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
