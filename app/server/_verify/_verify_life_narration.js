'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_life_narration.js —— 进食 / 饮水叙事文案体检（v0.6.3 · P2）
// 覆盖：① 水用"饮"不用"吃"（"吃了些泉水"是错话）
//       ② 状态没跨档就不写"（饥饿 → 饥饿）"这种废话
//       ③ 玩家文案按食物形态给动词与感受（泉水不该"也顶了些饥"）
//       ④ feed() / drink() 两处托管日志同样体检 ⑤ 全链路无裸数字
const life = require('../life');

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

/** 造一个"此刻状态已对齐"的角色（lastTick=now ⇒ refresh 不会额外推进） */
function fresh(hunger, thirst) {
  const l = life.createLifeState({});
  l.hunger = hunger; l.thirst = thirst;
  l.lifeLog = [];
  return l;
}
/** 取最后一条进食/饮水日志的文本 */
function lastLog(l) {
  const arr = (l.lifeLog || []).filter(e => e.type === 'feed' || e.type === 'drink');
  return arr.length ? arr[arr.length - 1].desc : '';
}

console.log('== 1. 水只能"饮"，不能"吃" ==');
{
  const l = fresh(60, 10); // 渴不可耐(<20)
  const r = life.applyFood(l, 'spring');
  const log = lastLog(l);
  assert(/饮下些泉水/.test(log), '托管日志：' + log);
  assert(!/吃了些泉水|吃下泉水/.test(log), '不再出现"吃了些泉水"');
  assert(/你饮下泉水/.test(r.text), '玩家文案：' + r.text);
  assert(!/顶了些饥/.test(r.text), '泉水不顶饿 —— 不该写"也顶了些饥"');
}

console.log('== 2. 果肉用"吃" ==');
{
  const l = fresh(10, 60); // 饥饿难忍
  const r = life.applyFood(l, 'meat');
  assert(/吃了些兽肉/.test(lastLog(l)), '兽肉：' + lastLog(l));
  assert(/你吃下兽肉/.test(r.text), '玩家文案：' + r.text);
  // 浆果既解渴又顶饿 → 仍算"吃"，且可以说顶饥
  const l2 = fresh(10, 30);
  const r2 = life.applyFood(l2, 'berry_juicy');
  assert(/吃了些浆果/.test(lastLog(l2)), '浆果：' + lastLog(l2));
  assert(/顶了些饥/.test(r2.text), '多汁浆果可以说顶饥：' + r2.text);
}

console.log('== 3. 状态没跨档 → 整段不写（无"→"） ==');
{
  const l = fresh(50, 60); // 微饿(40~70)
  life.applyFood(l, 'berry'); // +18 → 68，仍"微饿"
  const log = lastLog(l);
  assert(!/→/.test(log), '同档内进食不写"X → X"：' + log);
  assert(/吃了些野果/.test(log), '动词与食物仍在：' + log);
  assert(!/[0-9]/.test(log), '日志无裸数字');
}

console.log('== 4. 状态跨档 → 才写推进段 ==');
{
  const l = fresh(15, 60); // 饥饿难忍(<20)
  life.applyFood(l, 'meat'); // +45 → 60，"微饿"
  const log = lastLog(l);
  assert(/饥饿难忍 → 微饿/.test(log), '跨档写出推进：' + log);
}

console.log('== 5. feed() / drink()：无变化不写"→" ==');
{
  const l1 = fresh(50, 60);
  life.feed(l1, 5); // 50 → 55，仍微饿
  const t1 = lastLog(l1);
  assert(/腹中如故/.test(t1) && !/→/.test(t1), 'feed 无变化：' + t1);

  const l2 = fresh(15, 60);
  life.feed(l2, 40); // 15 → 55，跨两档
  const t2 = lastLog(l2);
  assert(/→/.test(t2) && /饥饿感稍解/.test(t2), 'feed 有变化：' + t2);

  const l3 = fresh(60, 50); // 微渴(40~70)
  life.drink(l3, 5);        // 50 → 55，仍微渴
  const t3 = lastLog(l3);
  assert(/口舌如故/.test(t3) && !/→/.test(t3), 'drink 无变化：' + t3);

  const l4 = fresh(60, 15); // 渴不可耐
  life.drink(l4, 40);
  const t4 = lastLog(l4);
  assert(/→/.test(t4) && /口舌渐润/.test(t4), 'drink 有变化：' + t4);
}

console.log('== 6. 毒果路径不受影响 ==');
{
  const l = fresh(50, 50);
  const r = life.applyFood(l, 'berry_poison');
  assert(r.ok === true && r.poisonous === true, '毒果判定为真');
  assert(/误食/.test(l.lifeLog.map(e => e.desc).join('|')), '毒果走 warning 文案');
}

console.log('== 7. 玩家文案无裸数字（全食物表遍历） ==');
{
  const ids = ['berry', 'berry_juicy', 'egg', 'fish', 'meat', 'rabbit', 'badger', 'dried_meat', 'half_dried', 'spring'];
  let bad = [];
  for (const id of ids) {
    const l = fresh(20, 20);
    const r = life.applyFood(l, id);
    if (/[0-9]/.test(r.text)) bad.push(id + ':' + r.text);
    if (/吃了些泉水|吃下泉水|饮下些兽肉|饮下兽肉/.test(r.text + lastLog(l))) bad.push(id + ':动词错配');
  }
  assert(bad.length === 0, '十种食物的玩家文案与动词均无问题' + (bad.length ? '：' + bad.join(' / ') : ''));
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
if (fail) process.exitCode = 1;
