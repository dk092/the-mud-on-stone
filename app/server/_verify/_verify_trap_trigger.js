'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_trap_trigger.js - 落石陷阱触发与捕获状态机验证（原 _tmp_trap_trigger_test.js 提升）
const world = require('../world');
world.init();

const fakeSocket = { data: {}, emit() {} };
let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

// 找一个 bush 资源点，把陷阱 mark 摆在它旁边（保证附近有小猎物活跃度）
const bush = world.state.resources.find(r => r.subtype === 'bush');
const bx = bush.x + 8, by = bush.y + 8;
console.log('选用 bush 资源点:', bush.name, '-> mark 落点', bx, by);

function pushArmed(p, suffix) {
  const m = {
    id: `trap_test_${p.id}_${suffix}_${Date.now()}_${Math.random().toString(36).slice(2,6)}`,
    type: 'landmark', x: bx, y: by, name: '落石陷阱', trapState: 'armed'
  };
  p.marks.confirmed.push(m);
  return m;
}

// 脚本化 Math.random：按队列出数
let q = [];
Math.random = () => (q.length ? q.shift() : 0.999);

console.log('== 1. 捕获结局（prey，member 视角，雪兔）==');
{
  const r = world.enterWorld(fakeSocket, { name: '测落主', role: 'member' });
  const p = world.state.players.get(r.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）
  p.x = bx; p.y = by;
  const m = pushArmed(p, 'prey');
  const hungerBefore = p.life.hunger;
  q = [0, 0.5, 0.0]; // call#1 触发, call#2=0.5<0.6 prey, call#3=0<0.5 hare
  const evs = world.tickDeadfall([p]);
  assert(evs.length === 1, '触发产生 1 条事件');
  assert(evs[0].player === p, '事件归建造者本人');
  assert(m.trapState === 'prey', 'mark.trapState -> prey');
  assert(m.preyKind === 'hare', '压着的是雪兔');
  console.log('  触发 member 文案:', evs[0].lines[0]);
  // 检查陷阱（member 有货）
  const c = world.command(p.id, '检查陷阱');
  assert(c.ok === true && c.action === 'scout', '检查陷阱受理');
  console.log('  checkTrap 有货 member:', c.lines.join(' / '));
  assert(/雪兔/.test(c.lines.join('')), 'member 文案提到雪兔');
  // 收陷阱（先把饱腹调低，避免新角色默认满胃导致 feed 被封顶）
  p.life.hunger = 40;
  const hungerBeforeCollect = p.life.hunger;
  const col = world.command(p.id, '收陷阱');
  assert(col.ok === true, '收陷阱受理');
  assert(Array.isArray(col.lines), '收陷阱 lines 为数组');
  assert(p.life.hunger > hungerBeforeCollect, '收猎物后饱腹上升');
  assert(!p.marks.confirmed.some(x => x.id === m.id), '收后 trap mark 已删');
  console.log('  collectTrap member:', col.lines.join(' / '));
}

console.log('== 2. 误触发结局（misfired，scout 视角）==');
{
  const r = world.enterWorld(fakeSocket, { name: '测落追', role: 'scout' });
  const p = world.state.players.get(r.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）
  p.x = bx; p.y = by;
  const m = pushArmed(p, 'mis');
  q = [0, 0.7]; // call#1 触发, call#2=0.7 in [0.6,0.8) misfired
  const evs = world.tickDeadfall([p]);
  assert(m.trapState === 'misfired', 'mark.trapState -> misfired');
  console.log('  触发 scout 文案:', evs[0].lines.join(' / '));
  const c = world.command(p.id, '检查陷阱');
  assert(/绊线|缠/.test(c.lines.join('')), 'scout 检查误响给原始观测');
  console.log('  checkTrap misfired scout:', c.lines.join(' / '));
  const col = world.command(p.id, '收陷阱');
  assert(!p.marks.confirmed.some(x => x.id === m.id), '回收后 misfired mark 已删');
  console.log('  collectTrap scout:', col.lines.join(' / '));
}

console.log('== 3. 受伤逃脱结局（wounded，member 视角，血迹 mark 保留）==');
{
  const r = world.enterWorld(fakeSocket, { name: '测落伤', role: 'member' });
  const p = world.state.players.get(r.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）
  p.x = bx; p.y = by;
  const m = pushArmed(p, 'wnd');
  q = [0, 0.9]; // call#1 触发, call#2=0.9>=0.8 wounded
  const evs = world.tickDeadfall([p]);
  assert(m.trapState === 'wounded', 'mark.trapState -> wounded');
  const blood = p.marks.confirmed.find(x => x.name === '血迹拖痕');
  assert(!!blood, '已 push 一条"血迹拖痕"私有 mark');
  console.log('  触发 member 文案:', evs[0].lines.join(' / '));
  const c = world.command(p.id, '检查陷阱');
  assert(/血/.test(c.lines.join('')), '检查提到血');
  console.log('  checkTrap wounded member:', c.lines.join(' / '));
  // 回收：trap mark 删除，但血迹 mark 保留
  const col = world.command(p.id, '收陷阱');
  assert(!p.marks.confirmed.some(x => x.id === m.id), '回收后 trap mark 已删');
  assert(p.marks.confirmed.some(x => x.name === '血迹拖痕'), '血迹拖痕 mark 保留可循');
  console.log('  collectTrap wounded member:', col.lines.join(' / '));
}

console.log('== 4. armed 未触发：检查=空，收=劝留 ==');
{
  const r = world.enterWorld(fakeSocket, { name: '测落备', role: 'member' });
  const p = world.state.players.get(r.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）
  p.x = bx; p.y = by;
  const m = pushArmed(p, 'arm');
  // 这一拍不触发：Math.random 恒 0.999 >= triggerP
  q = [0.999];
  const evs = world.tickDeadfall([p]);
  assert(evs.length === 0, '高概率随机下未触发');
  assert(m.trapState === 'armed', '仍 armed');
  const c = world.command(p.id, '检查陷阱');
  assert(/架在肘节|绷得笔直|待发/.test(c.lines.join('')), 'armed 检查文案=空、机关还架着');
  console.log('  checkTrap armed member:', c.lines.join(' / '));
  const col = world.command(p.id, '收陷阱');
  assert(p.marks.confirmed.some(x => x.id === m.id), 'armed 不收，mark 保留');
  console.log('  collectTrap armed member:', col.lines.join(' / '));
}

console.log('== 5. 附近无陷阱：检查/收 都被拒 ==');
{
  const r = world.enterWorld(fakeSocket, { name: '测落空', role: 'member' });
  const p = world.state.players.get(r.player.id);
  p.x = 500; p.y = 400; // 离陷阱远
  const c = world.command(p.id, '检查陷阱');
  assert(c.ok === false, '附近无机关时检查被拒');
  const col = world.command(p.id, '收陷阱');
  assert(col.ok === false, '附近无机关时收被拒');
  console.log('  拒绝文案:', c.error, '/', col.error);
}

console.log('\nRESULT: ' + (fail === 0 ? 'ALL OK' : fail + ' FAILED'));
process.exit(fail === 0 ? 0 : 1);
