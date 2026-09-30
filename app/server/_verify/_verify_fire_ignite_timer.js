'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_fire_ignite_timer.js - 生火工序化：指令触发→计时→到点才点燃；移动取消
// 对应需求：生火不做成"即时改状态"，而是给一段工序时间（约 10 分钟）后才真正点燃柴堆。
const world = require('../world');
const CONFIG = require('../config');
world.init();

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

const fakeSocket = { data: {}, emit() {} };
const r = world.enterWorld(fakeSocket, { name: '取火人', role: 'member' });
const p = world.state.players.get(r.player.id);
// 干净场地：偏远坐标、无火、有柴、无进行中任务
p.x = 60; p.y = 60; p.task = null; p.fireTask = null; p.life.fatigue = 0; p.craft = null;
p.materials = { pebble: 0, flint: 0, wood: 5, rope: 0 };

const dur = CONFIG.config.smoke.fireIgniteMs || 10 * 60 * 1000;

console.log('== 1. 生火指令：进入计时，但当时不点燃 ==');
{
  const c = world.command(p.id, '生火');
  assert(c && c.ok === true, '生火指令受理');
  assert(p.fireTask && p.fireTask.durationMs === dur, '已设置 fireTask（durationMs = ' + dur + '）');
  assert(p.materials.wood === 4, '生火即时扣 1 根柴（余 ' + p.materials.wood + '）');
  assert(world.smoke.fires().length === 0, '此刻世界还没有火塘（未到点不点燃）');
}

console.log('== 2. 时间内：火仍不点燃 ==');
{
  // 推进一小段时间（远不到 durationMs）——用真实 tick 不影响未到点的 fireTask
  world.tickTasks();
  assert(world.smoke.fires().length === 0, '未到点，火塘仍为空');
  assert(p.fireTask != null, 'fireTask 仍在计时');
}

console.log('== 3. 到点：tickTasks 点燃柴堆 ==');
{
  // 把计时起点退到 durationMs 之前，模拟"已经磨了十来分钟"
  p.fireTask.startedAt = Date.now() - (dur + 5000);
  world.tickTasks();
  assert(p.fireTask == null, 'fireTask 已清空（计时结束）');
  const f = world.smoke.nearby(p.x, p.y, 12, ['fire']);
  assert(f && world.smoke.isLit(f), '柴堆已真正点燃（脚边有明火）');
}

console.log('== 4. 移动取消正在进行的生火 ==');
{
  world.smoke.state.points = [];   // 清掉上一组测试点着的火，避免"脚边有火"干扰
  p.x = 60; p.y = 60; p.task = null; p.fireTask = null; p.materials.wood = 5;
  const c = world.command(p.id, '生火');
  assert(c && c.ok === true && p.fireTask, '再次进入生火计时');
  const mv = world.command(p.id, '向东 走 1小时 托管');
  assert(p.fireTask == null, '走远后 fireTask 被取消（放弃柴堆）');
}

console.log('== 5. 无柴不能生火 ==');
{
  p.x = 60; p.y = 60; p.task = null; p.fireTask = null; p.materials.wood = 0;
  const c = world.command(p.id, '生火');
  assert(c && c.ok === false, '无柴生火被拒');
  assert(p.fireTask == null, '无柴时不进入计时');
}

console.log('== 6. 已在生火时重复指令被拒 ==');
{
  p.materials.wood = 5;
  const c1 = world.command(p.id, '生火');
  assert(c1 && c1.ok === true, '第一次生火受理');
  const c2 = world.command(p.id, '生火');
  assert(c2 && c2.ok === false, '重复生火被拒（已在拢柴）');
}

console.log('== 7. 人走开了：柴堆散掉、火不点着、人不会被拽回柴堆 ==');
{
  world.smoke.state.points = [];
  p.x = 60; p.y = 60; p.task = null; p.fireTask = null; p.materials.wood = 5;
  const c = world.command(p.id, '生火');
  assert(c && c.ok === true && p.fireTask, '又拢起一堆柴');
  // 绕过 command 的移动取消（模拟托管/其它路径把人挪走），只让工序到点
  p.x = 400; p.y = 400;
  p.fireTask.startedAt = Date.now() - (dur + 5000);
  world.tickTasks();
  assert(p.fireTask == null, '工序到点时 fireTask 结算并清空');
  assert(world.smoke.nearby(400, 400, 12, ['fire']) === null, '新位置上没有凭空生出火塘');
  assert(world.smoke.nearby(60, 60, 12, ['fire']) === null, '柴堆原址也没点着（人走了火星没引着）');
  assert(p.x === 400 && p.y === 400, '人不会被拽回柴堆原址（不瞬移）');
}

console.log(fail === 0 ? 'RESULT: ALL OK' : ('FAIL count = ' + fail));
process.exitCode = fail === 0 ? 0 : 1;
