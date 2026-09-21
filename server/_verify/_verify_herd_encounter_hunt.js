// _verify_herd_encounter_hunt.js —— 单人遭遇围猎接回（P4，README §十五 #3）
//   要证的几条：
//     ① 兽群遭遇的决策（confirmEvent 兽群分支）现在提供「盯住兽群」选项；选中后玩家停下脚步、
//        清空移动任务，并给出围猎指令指引（呐喊 / 投放滚石 / 刺杀）——即把围猎指令组接回遭遇决断。
//     ② 「继续」/「停止」行为保持（不回归）。
//     ③ 接回后玩家不再是"赶路中"，故围猎指令（呐喊）可直接使用；相反，仍在赶路时被「先停下来再喊」拦截。
//     ④ 途中兽群遭遇事件（tickTasks）真实带出「盯住兽群」选项。
//
//   用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 必须在 require 之前设定 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-enc-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const life = require('../life');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_herd_encounter_hunt ==');
world.init();

function mkPlayer(id, x, y) {
  const p = {
    id, name: id, role: 'member', x, y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 },
    inventory: [], task: null, building: null, craft: null,
    online: true, socket: null, pendingConfirm: null, pendingNotices: [],
    createdAt: Date.now(), lastSeen: Date.now()
  };
  p.life.fatigue = 0;   // 测试用：避免呐喊的疲劳门槛干扰
  world.state.players.set(id, p);
  return p;
}
function movingTask() {
  return {
    direction: '东', purpose: '试路', durationMs: 600000,
    startX: 500, startY: 500, endX: 600, endY: 500, distanceMeters: 500,
    dragging: false, loaded: false, startedAt: Date.now(), lastLogKey: -1,
    foundIds: [], status: 'moving'
  };
}
function pushHerd(id) {
  const h = { id, kind: 'deer', name: '鹿群', sizeText: '一小群',
    x: 500, y: 500, posture: 'grazing', mode: 'grazing', homeX: 500, homeY: 500,
    status: 'alive', mood: 'calm' };
  fauna.state.herds.push(h);
  return h;
}
function dropHerd(id) {
  const i = fauna.state.herds.findIndex(h => h.id === id);
  if (i >= 0) fauna.state.herds.splice(i, 1);
}

const HID = 'herd_enc_1';
pushHerd(HID);

console.log('== 决策分支：盯住兽群 接回围猎 ==');
const p1 = mkPlayer('p1', 500, 500);
p1.pendingConfirm = { herdId: HID };
const rEngage = world.confirmEvent(p1.id, '盯住兽群');
ok('盯住兽群：返回 ok', rEngage.ok === true);
ok('盯住兽群：文案指引围猎指令（呐喊 / 投放滚石 / 刺杀）',
   /呐喊/.test(rEngage.message || '') && /投放滚石/.test(rEngage.message || '') && /刺杀/.test(rEngage.message || ''),
   rEngage.message);
ok('盯住兽群：清空移动任务（停下脚步）', p1.task === null);
ok('盯住兽群：清空待决断', p1.pendingConfirm === null);

console.log('== 决策分支：继续 / 停止 不回归 ==');
const p2 = mkPlayer('p2', 500, 500);
p2.pendingConfirm = { herdId: HID };
p2.task = movingTask();
const rStop = world.confirmEvent(p2.id, '停止');
ok('停止：返回 ok', rStop.ok === true);
ok('停止：清空移动任务', p2.task === null);
ok('停止：清空待决断', p2.pendingConfirm === null);

const p3 = mkPlayer('p3', 500, 500);
p3.pendingConfirm = { herdId: HID };
p3.task = movingTask();
const rCont = world.confirmEvent(p3.id, '继续');
ok('继续：返回 ok', rCont.ok === true);
ok('继续：不清空移动任务（恢复 moving）', p3.task && p3.task.status === 'moving');
ok('继续：清空待决断', p3.pendingConfirm === null);

console.log('== 接回后围猎指令可用 / 赶路中仍被拦截 ==');
// p1 已「盯住兽群」停下，不再是移动中 → 呐喊不应被"先停下来"挡住
const shout = world.shoutCmd(p1.id);
ok('接回后呐喊指令可直接调用（越过移动中闸门）', shout && !(shout.error && /先停下来/.test(shout.error)),
   shout && shout.error);
ok('接回后呐喊给出驱赶反馈或合理门槛（非移动拦截）',
   (shout && shout.ok) || (shout && shout.error && !/先停下来/.test(shout.error)));
// p3 仍"继续"在赶路 → 呐喊应被"先停下来再喊"拦截（证明须先盯住/停止才能围猎）
const shoutMoving = world.shoutCmd(p3.id);
ok('仍在赶路时呐喊被「先停下来」拦截（须先盯住/停止才能围猎）',
   shoutMoving && shoutMoving.error && /先停下来/.test(shoutMoving.error),
   shoutMoving && shoutMoving.error);

console.log('== 途中遭遇事件带「盯住兽群」选项 ==');
// 先清掉 p1/p2/p3，避免它们也进 tickTasks 污染事件捕获
world.state.players.delete('p1');
world.state.players.delete('p2');
world.state.players.delete('p3');
pushHerd('herd_enc_2');
const p4 = mkPlayer('p4', 500, 500);
p4.pendingConfirm = null;
p4.task = movingTask();
const savedRes = world.state.resources;
world.state.resources = [];   // 隔离：本拍只验兽群分支，避免资源分支抢先
const encEvents = world.tickTasks();
world.state.resources = savedRes;
const herdEvt = encEvents.find(e => e.discovery && e.discovery.subtype === 'herd');
ok('途中兽群遭遇事件存在', !!herdEvt, herdEvt ? '' : '未捕获兽群事件');
ok('遭遇选项含「盯住兽群」', herdEvt && (herdEvt.discovery.choices || []).includes('盯住兽群'),
   herdEvt ? 'choices=' + JSON.stringify(herdEvt.discovery.choices) : '');
ok('遭遇事件已把玩家置为暂停请示（pendingConfirm 写入 herdId）', p4.pendingConfirm && !!p4.pendingConfirm.herdId);

// 清理
dropHerd(HID); dropHerd('herd_enc_2');
world.state.players.delete('p4');

console.log(`\nHERD ENCOUNTER HUNT VERIFY: ${fail === 0 ? 'ALL OK ✅' : 'FAIL ❌'}  (${pass} passed, ${fail} failed)`);
if (fail > 0) process.exitCode = 1;
