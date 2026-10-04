'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_learn.js —— 学习系统 S1（状态机 + 面对面传授）+ S2（中断）+ S3（异步练习）独立验证
// ----------------------------------------------------------------------
// 设计稿：docs/01-核心系统/技能习得与一对多教学-2026-09-22.md（S1 / S2 / S3）
// 这套脚本断言的是**命门关系**，不是"函数没报错"：
//   ① 状态机：madeCount 0/1/2+ ⇒ 未会/会了/熟练；**单调递增、不遗忘**；落盘可回读
//   ② §3.6 传递层：**异地 / 离线 / 已比你熟**的学习者一律被拒（= 防隔屏转手）
//   ③ §4.1 **观摩不涨到"会了"**（只记"看过"，不记"做成"）
//   ④ §4.2 **各自独立**：试做委托真工序引擎；**完工才**记一次"亲手做成"
//   ⑤ §1.7 **同场人数不影响成败**（无人数上限、无收益衰减；一对一与多人场乘子逐位一致）
//   ⑥ §4.2 第 5 条「中断」（S2）：施教者**累垮 / 兽群突袭 / 火灭**都会让这一场散掉
//   ⑦ §4.3 **异步练习 `练`**（S3）：**未会者必被拒**（命门）；复用托管引擎；离线也走
//   ⑧ 源码/接口层：**不存在任何"设置 / 授予状态"的对外入口**；markMade 只在完工处收口
//   ⑨ 铁律 1：全部回话**无阿拉伯数字、无裸"份"**
//
// 【踩过的坑（写给后来者）】把 Math.random 钉成常量再 `enterWorld` ⇒ `generatePlayerId()` 对每个
//   新角色返回**同一个 id** ⇒ `state.players.set(id, …)` 互相覆盖，所有"造出来的人"其实是同一个对象。
//   ⇒ 随机源必须**可切换**：造人用真随机，只有驱动工序崩裂时才钉值。
const world = require('../world');
const learn = require('../learn');
const CONFIG = require('../config');
const _dataRoot = require('../_dataRoot');
world.init();

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}
function noDigitsNoPortions(name, res) {
  const t = [res && res.title, ...((res && res.lines) || []), (res && res.error) || '']
    .filter(Boolean).join(' ');
  ok(name, !/[0-9]/.test(t) && !/\d\s*份/.test(t), t.slice(0, 140));
}

// 假时钟（纯时间，不影响 id）+ **可切换**随机源
let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
const REAL_RAND = Math.random;
Date.now = () => FAKE;
let RAND = REAL_RAND;               // '造人' 走真随机；只有要在工序上做判定时才钉值
Math.random = () => RAND();
const pin = (v) => { RAND = () => v; };     // 钉住随机数
const unpin = () => { RAND = REAL_RAND; };  // 还原真随机

// —— 造人工具（名字用纯汉字，避免把数字带进断言）——
const POOL = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
let _n = 0;
function uniqName() {
  const i = _n++;
  return POOL[i % POOL.length] + POOL[Math.floor(i / POOL.length) % POOL.length];
}
const FAKE_SOCK = () => ({ data: {}, emit() {} });
function mkPlayer(name) {
  const r = world.enterWorld(FAKE_SOCK(), { name, role: 'member' });
  const P = world.state.players.get(r.player.id);
  P.task = null;   // 清除自动归家引导任务（startGoHome）
  return P;
}
/** 造一个"到场且物料充足"的角色 */
function at(x, y) {
  const p = mkPlayer(uniqName());
  p.x = (x != null ? x : 700); p.y = (y != null ? y : 700);
  p.craftState = {};
  p.inventory = [];
  p.materials = { pebble: 9, flint: 9, wood: 9, rope: 9, bark: 9, fat: 9, sinew: 9 };
  p.life.fatigue = 0;
  p.craft = null; p.manualCraft = null;
  p.teaching = null; p.learning = null;
  p.online = true;
  return p;
}
/** 快进到"已过工时"并 tick 一次（不依赖 TIME_SCALE） */
function runToDone(p) {
  FAKE = p.craft.startedAt + p.craft.durationMs + 1000;
  world.tickTasks();
}

// ======================================================================
console.log('=== 1. 状态机：0=未会 / 1=会了 / 2+=熟练；单调、不遗忘 ===');
{
  const s = at();
  ok('新角色 craftState 是空对象', s.craftState && typeof s.craftState === 'object' && Object.keys(s.craftState).length === 0);
  ok('未会：madeCount=0 / state=unlearned / knows=false / isSkilled=false',
    learn.madeCountOf(s, 'stone_axe') === 0 &&
    learn.stateOf(s, 'stone_axe') === 'unlearned' &&
    !learn.knows(s, 'stone_axe') && !learn.isSkilled(s, 'stone_axe'));

  learn.markMade(s, 'stone_axe', FAKE);
  ok('做成一次 ⇒ 会了', learn.stateOf(s, 'stone_axe') === 'learned' && learn.knows(s, 'stone_axe'));
  learn.markMade(s, 'stone_axe', FAKE);
  ok('做成两次 ⇒ 熟练（"做过两次就算熟练"）', learn.stateOf(s, 'stone_axe') === 'skilled' && learn.isSkilled(s, 'stone_axe'));
  learn.markMade(s, 'stone_axe', FAKE);
  ok('再做仍是熟练（无第四档，也绝不回退）', learn.stateOf(s, 'stone_axe') === 'skilled');
  ok('计数单调递增到 3', learn.madeCountOf(s, 'stone_axe') === 3);
  ok('不遗忘：模块不导出任何"减少 / 回退 / 遗忘"函数',
    typeof learn.forget === 'undefined' && typeof learn.revoke === 'undefined' &&
    typeof learn.decrease === 'undefined' && typeof learn.decay === 'undefined');

  // 落盘可回读
  world.savePlayer(s);
  const file = _vdPath.join(_dataRoot.dataRoot(), 'world', 'players', s.id.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
  const disk = JSON.parse(_vdFs.readFileSync(file, 'utf8'));
  ok('craftState 落盘（madeCount=3 可回读）', !!(disk.craftState && disk.craftState.stone_axe && disk.craftState.stone_axe.madeCount === 3));
}

// ======================================================================
console.log('=== 2. 教 · 拒绝分支（这就是"防隔屏转手"的落点）===');
{
  // 2a 施教者自己没做成过
  let T = at(), L = at();
  let r = world.command(T.id, `教 石斧 给 ${L.name}`);
  ok('拒绝：施教者自己没亲手做成过', r && r.ok === false && /亲手做成/.test(r.error), r && r.error);

  // 2b 现场没备齐示范物资
  T = at(); L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  T.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  r = world.command(T.id, `教 石斧 给 ${L.name}`);
  ok('拒绝：现场没备齐示范物资（"教什么，现场就得有什么"）', r && r.ok === false && /手边得先有/.test(r.error), r && r.error);

  // 2c 学习者异地
  T = at(700, 700); L = at(2000, 700);
  learn.markMade(T, 'stone_axe', FAKE);
  r = world.command(T.id, `教 石斧 给 ${L.name}`);
  ok('拒绝：学习者不在跟前（异地）', r && r.ok === false && /离得远/.test(r.error), r && r.error);

  // 2d 学习者离线
  T = at(); L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  L.online = false;
  r = world.command(T.id, `教 石斧 给 ${L.name}`);
  ok('拒绝：学习者离线（隔着荒原教不了）', r && r.ok === false && /不在场/.test(r.error), r && r.error);
  L.online = true;

  // 2e 学习者已比你熟
  T = at(); L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  learn.markMade(L, 'stone_axe', FAKE); learn.markMade(L, 'stone_axe', FAKE);
  r = world.command(T.id, `教 石斧 给 ${L.name}`);
  ok('拒绝：学习者已比你熟（状态 < 熟练才收）', r && r.ok === false && /稳当/.test(r.error), r && r.error);

  // 2f 查无此人
  T = at();
  learn.markMade(T, 'stone_axe', FAKE);
  r = world.command(T.id, '教 石斧 给 查无此人');
  ok('拒绝：荒原上没找见这个人', r && r.ok === false && /没找见/.test(r.error), r && r.error);

  // 2g 【用户定案】不设人数上限：一场带多人**必须开成**（§1.7：不靠"教得慢"挡文明进度）
  T = at(); const A = at(), B = at();
  learn.markMade(T, 'stone_axe', FAKE);
  r = world.command(T.id, `教 石斧 给 ${A.name}、${B.name}`);
  ok('一对多当场开成（**无人数上限**）', !!(r && r.ok === true), r && r.error);
  ok('三个人的会话同时建立（无名额限制）',
    !!T.teaching && T.teaching.learnerIds.length === 2 && !!A.learning && !!B.learning,
    T.teaching && String(T.teaching.learnerIds.length));
  world.command(T.id, '停止教学');

  // 2g2 同一个名字重复写，只算一次（笔误不该把名单撑大）
  T = at(); const A2 = at();
  learn.markMade(T, 'stone_axe', FAKE);
  r = world.command(T.id, `教 石斧 给 ${A2.name}、${A2.name}`);
  ok('名单去重：同名重复只收一次', !!(r && r.ok === true) && !!T.teaching && T.teaching.learnerIds.length === 1,
    T.teaching && String(T.teaching.learnerIds.length));
  world.command(T.id, '停止教学');

  // 2h 工序名解析不出
  r = world.command(T.id, `教 阿拉丁神灯 给 ${A.name}`);
  ok('拒绝：没听说过这门活计', r && r.ok === false && /没听说过/.test(r.error), r && r.error);

  ok('（对照）造出来的人确实互不相同（防"同 id 覆盖"的假绿）',
    new Set([T.id, A.id, B.id, L.id]).size === 4, [T.id, A.id, B.id, L.id].join(','));
  ok('（对照）名字互不相同', new Set([T.name, A.name, B.name, L.name]).size === 4);
}

// ======================================================================
console.log('=== 3. 教 · 开场成功 + 观摩（观摩不涨到"会了"）===');
{
  const T = at(), L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  const r = world.command(T.id, `教 石斧 给 ${L.name}`);
  ok('教学开场成功', !!(r && r.ok === true && r.action === 'scout'), r && r.error);
  ok('会话建立（teaching / learning 对得上，尚未观摩）',
    !!T.teaching && T.teaching.craftKey === 'stone_axe' &&
    !!L.learning && L.learning.teacherId === T.id && L.learning.observed === false);
  noDigitsNoPortions('开场回话无数字、无裸份', r);

  const before = learn.madeCountOf(L, 'stone_axe');
  const o = world.command(L.id, '观摩');
  ok('观摩成功', !!(o && o.ok === true) && L.learning.observed === true, o && o.error);
  ok('观摩不涨到"会了"（madeCount 仍为 0）', before === 0 && learn.madeCountOf(L, 'stone_axe') === 0);
  ok('观摩后仍是 unlearned（只记"看过"，不记"做成"）', learn.stateOf(L, 'stone_axe') === 'unlearned');
  noDigitsNoPortions('观摩回话无数字、无裸份', o);

  const again = world.command(L.id, '观摩');
  ok('重复观摩被挡（别光看）', again && again.ok === false);
}

// ======================================================================
console.log('=== 4. 试做 · 前置 + 独立判定 + 完工才记数 ===');
{
  // 4a 未观摩不许试做
  let T = at(), L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  world.command(T.id, `教 石斧 给 ${L.name}`);
  let r = world.command(L.id, '试做 石斧');
  ok('未观摩不许试做', r && r.ok === false && /先站在旁边看/.test(r.error), r && r.error);

  // 4b 试做别的工序被拒
  world.command(L.id, '观摩');
  r = world.command(L.id, '试做 石矛');
  ok('试做别的工序被拒', r && r.ok === false && /眼下教的是/.test(r.error), r && r.error);

  // 4c 缺料被拒（由真工序引擎挡）
  L.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  r = world.command(L.id, '试做 石斧');
  ok('试做缺料被拒（委托 startCraft 挡）', r && r.ok === false && !L.craft, r && r.error);
  // N5 收口：缺料提示里**不许出现阿拉伯数字**（铁律 1）；物料量走 quant.cnNum 的汉字数
  ok('缺料回话无阿拉伯数字（N5 收口：物料量走 quant.cnNum）',
    !/[0-9]/.test((r && r.error) || ''), r && r.error);

  // 4d 给齐 → 开工；快进完工 ⇒ 会了，且记下施教者
  L.materials = { pebble: 5, flint: 5, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  r = world.command(L.id, '试做 石斧');
  ok('试做开工成功', !!(r && r.ok === true) && !!L.craft && L.craft.type === 'stone_axe', r && r.error);
  ok('教学乘子已挂上 player.craft.failMul（>0）', !!L.craft && L.craft.failMul > 0, L.craft && String(L.craft.failMul));
  ok('记下了"在谁教下做成的"', !!L.craft && L.craft.taughtBy === T.name);
  noDigitsNoPortions('试做开工回话无数字、无裸份', r);

  pin(0.99);          // 远超 failChance ⇒ 不崩刃
  runToDone(L);
  unpin();
  ok('完工 ⇒ madeCount=1 ⇒ 会了', learn.madeCountOf(L, 'stone_axe') === 1 && learn.knows(L, 'stone_axe'));
  ok('完工 ⇒ 状态条目记下施教者', learn.entryOf(L, 'stone_axe').taughtBy === T.name);
  ok('完工 ⇒ 成品入背包（试做是"真做"，不是"演练"）', (L.inventory || []).some(i => i.type === 'stone_axe'));
}

// ======================================================================
console.log('=== 5. 会话只在"同坐标 + 同时在线"下成立；人一走就散 ===');
{
  // 5a 施教者离线
  let T = at(), L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  world.command(T.id, `教 石斧 给 ${L.name}`);
  world.command(L.id, '观摩');
  T.online = false;
  let r = world.command(L.id, '试做 石斧');
  ok('施教者一走，试做被拒', r && r.ok === false && /走开了/.test(r.error), r && r.error);
  ok('会话随即清空（不留"已获资格"的余温）', L.learning === null);
  T.online = true;

  // 5b 学习者走远
  T = at(700, 700); L = at(700, 700);
  learn.markMade(T, 'stone_axe', FAKE);
  world.command(T.id, `教 石斧 给 ${L.name}`);
  world.command(L.id, '观摩');
  L.x = 1400;   // 走开
  r = world.command(L.id, '试做 石斧');
  ok('学习者走远 ⇒ 会话不再成立', r && r.ok === false && /走开了/.test(r.error), r && r.error);

  // 5c 下线即散（world.leaveWorld → learn.onLeave）
  T = at(); L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  world.command(T.id, `教 石斧 给 ${L.name}`);
  world.leaveWorld(L.id);
  ok('下线即散：学习者清场', L.learning === null);
  ok('下线即散：施教者名册里也移除了他', !T.teaching || T.teaching.learnerIds.indexOf(L.id) < 0);
}

// ======================================================================
console.log('=== 6. 停止教学（施教者收场 / 学习者退出）===');
{
  const T = at(), L = at();
  learn.markMade(T, 'stone_axe', FAKE);
  world.command(T.id, `教 石斧 给 ${L.name}`);
  let r = world.command(T.id, '停止教学');
  ok('停止教学收场', r && r.ok === true && T.teaching === null && L.learning === null);
  noDigitsNoPortions('收场回话无数字、无裸份', r);
  r = world.command(T.id, '停止教学');
  ok('没在教时"停止教学"被拒', r && r.ok === false);

  // 学习者自己敲 = 退出这一场
  const T2 = at(), L2 = at();
  learn.markMade(T2, 'stone_axe', FAKE);
  world.command(T2.id, `教 石斧 给 ${L2.name}`);
  r = world.command(L2.id, '停止教学');
  ok('学习者敲"停止教学"= 退出这一场', r && r.ok === true && L2.learning === null && (!T2.teaching || T2.teaching.learnerIds.length === 0));
}

// ======================================================================
console.log('=== 7. 无会话时 观摩 / 试做 一律被拒 ===');
{
  const P = at();
  ok('没会话时"观摩"被拒', world.command(P.id, '观摩').ok === false);
  ok('没会话时"试做"被拒', world.command(P.id, '试做 石斧').ok === false);
  ok('没会话时不落任何 craft', P.craft === null);
}

// ======================================================================
console.log('=== 8. 【用户定案】不设人数上限、也不做收益衰减：同场人数不影响试做成败 ===');
{
  ok('learn 已不再导出人数乘子（crowdFailMul / attemptFailMul 已删）',
    !('crowdFailMul' in learn) && !('attemptFailMul' in learn));
  ok('config.learn 里不再有 maxStudents / teachDecay',
    !('maxStudents' in CONFIG.config.learn) && !('teachDecay' in CONFIG.config.learn));

  const F = world.CRAFTS.stone_flake.failChance;   // 0.25
  const RANDV = F * 1.05;                          // learned ⇒ 状态乘子 1.0 ⇒ 不崩

  // —— 一对一：learned（状态乘子 1）⇒ 不崩 —— //
  const t1 = at(), a1 = at();
  learn.markMade(t1, 'stone_flake', FAKE);
  a1.craftState = { stone_flake: { madeCount: 1, lastMadeAt: 0, lastTaughtAt: 0, taughtBy: null } };
  a1.materials = { pebble: 1, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  world.command(t1.id, `教 石片 给 ${a1.name}`);
  world.command(a1.id, '观摩');
  let r1 = world.command(a1.id, '试做 石片');
  ok('一对一：试做开工', !!(r1 && r1.ok === true) && !!a1.craft, r1 && r1.error);
  const M1 = a1.craft && a1.craft.failMul;
  ok('一对一：乘子 = 状态乘子（learned ⇒ 1）', M1 === 1, String(M1));
  pin(RANDV);
  runToDone(a1);
  unpin();
  ok('一对一：成（成品入背包）', a1.craft === null && (a1.inventory || []).some(i => i.type === 'stone_flake'));

  // —— 一对五：一场带五人（**无上限**），乘子必须与一对一逐位一致 —— //
  const t2 = at();
  learn.markMade(t2, 'stone_flake', FAKE);
  const lf = () => ({ madeCount: 1, lastMadeAt: 0, lastTaughtAt: 0, taughtBy: null });
  const crew = [];
  for (let i = 0; i < 5; i++) { const x = at(); x.craftState = { stone_flake: lf() }; crew.push(x); }
  crew[0].materials = { pebble: 1, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  const rt = world.command(t2.id, `教 石片 给 ${crew.map(c => c.name).join('、')}`);
  ok('一场带五人开成（**无人数上限**）',
    !!(rt && rt.ok === true) && !!t2.teaching && t2.teaching.learnerIds.length === 5, rt && rt.error);
  world.command(crew[0].id, '观摩');
  let r2 = world.command(crew[0].id, '试做 石片');
  ok('一对五：试做开工', !!(r2 && r2.ok === true) && !!crew[0].craft, r2 && r2.error);
  ok('一对五：乘子与一对一**逐位一致**（无收益衰减）',
    !!crew[0].craft && crew[0].craft.failMul === M1, `${M1} vs ${crew[0].craft && crew[0].craft.failMul}`);
  ok('同场其余四人未被牵连（各自手上仍是空的）',
    crew.slice(1).every(c => c.craft === null && c.manualCraft === null));
  pin(RANDV);
  runToDone(crew[0]);
  unpin();
  ok('一对五：同一个随机数下同样成（人数不改变成败）',
    crew[0].craft === null && (crew[0].inventory || []).some(i => i.type === 'stone_flake'));
}

// ======================================================================
console.log('=== 9. S2 三类中断：施教者累垮 / 兽群突袭 / 火灭（§4.2 第 5 条）===');
{
  const SMOKE = require('../smoke');
  const FBREAK = CONFIG.config.learn.teacherFatigueBreak;

  // —— 9a 施教者累垮：当场散场，理由说的是"撑不住" —— //
  {
    const T = at(), L = at();
    learn.markMade(T, 'stone_axe', FAKE);
    world.command(T.id, `教 石斧 给 ${L.name}`);
    world.command(L.id, '观摩');
    ok('（前置）开场正常：两边会话都在', !!T.teaching && !!L.learning);
    T.life.fatigue = FBREAK;                       // 施教者撑不住了
    const r = world.command(L.id, '试做 石斧');
    ok('施教者累垮 ⇒ 试做被拒', !!(r && r.ok === false), r && r.error);
    ok('理由是"撑不住"，不是"走开了"（措辞分得清）', !!(r && /撑不住/.test(r.error || '')), r && r.error);
    ok('这一场已经散掉（两边都清场）', T.teaching === null && L.learning === null);
    noDigitsNoPortions('累垮回话无数字、无裸份', r);
  }

  // —— 9b 累垮的人开不了新场（同一条线的"开场版"）—— //
  {
    const T = at(), L = at();
    learn.markMade(T, 'stone_axe', FAKE);
    T.life.fatigue = FBREAK;
    const r = world.command(T.id, `教 石斧 给 ${L.name}`);
    ok('累垮的施教者开不了新场', !!(r && r.ok === false && /歇口气/.test(r.error || '')), r && r.error);
    ok('被拒时不落会话（两边都是空的）', T.teaching === null && L.learning === null);
  }

  // —— 9c 兽群突袭：洞口响动 / 夜遇洞狼；**资源发现不算** —— //
  {
    for (const [label, pc] of [['洞口响动', { type: 'raid', shelterId: 'sh_x' }], ['夜遇洞狼', { type: 'wolf' }]]) {
      const T = at(), L = at();
      learn.markMade(T, 'stone_axe', FAKE);
      world.command(T.id, `教 石斧 给 ${L.name}`);
      world.command(L.id, '观摩');
      T.pendingConfirm = { ...pc };
      const r = world.command(L.id, '试做 石斧');
      ok(`兽群突袭 · ${label} ⇒ 这一场散了`, !!(r && r.ok === false && /响动|人心/.test(r.error || '')), r && r.error);
      ok(`兽群突袭 · ${label} ⇒ 两边清场`, T.teaching === null && L.learning === null);
    }
    // 反面：pendingConfirm 也可能是"路上看见一丛浆果"——那不算突袭
    const T = at(), L = at();
    learn.markMade(T, 'stone_axe', FAKE);
    world.command(T.id, `教 石斧 给 ${L.name}`);
    world.command(L.id, '观摩');
    T.pendingConfirm = { resourceId: 'res_x' };
    ok('（反面）资源发现不算突袭：断因仍为空', learn.breakReason(T, L) === null);
    const r0 = world.command(L.id, '试做 石斧');
    ok('（反面）资源发现时试做照常开工', !!(r0 && r0.ok === true) && !!L.craft, r0 && r0.error);
  }

  // —— 9d 火灭：**只对"开场时就在火塘边"的场子生效** —— //
  {
    const T = at(), L = at();
    learn.markMade(T, 'stone_axe', FAKE);
    const fire = SMOKE.ignite(T, FAKE);            // 施教者脚下生一堆火
    const r0 = world.command(T.id, `教 石斧 给 ${L.name}`);
    ok('火塘边开场：teaching 记下 fireAtStart=true',
      !!(r0 && r0.ok === true) && !!T.teaching && T.teaching.fireAtStart === true, r0 && r0.error);
    world.command(L.id, '观摩');
    fire.burnLeftSec = 0; fire.wood = 0;           // 火灭了
    const r = world.command(L.id, '试做 石斧');
    ok('火灭 ⇒ 试做被拒', !!(r && r.ok === false && /火塘灭了/.test(r.error || '')), r && r.error);
    ok('火灭 ⇒ 两边清场', T.teaching === null && L.learning === null);

    // 反面：本就没火的露天场子，**不受**火灭影响（§1.7：不给玩家加无谓干扰）
    const T2 = at(1200, 1200), L2 = at(1200, 1200);
    learn.markMade(T2, 'stone_axe', FAKE);
    const r2 = world.command(T2.id, `教 石斧 给 ${L2.name}`);
    ok('（反面）露天开场：fireAtStart=false',
      !!(r2 && r2.ok === true) && !!T2.teaching && T2.teaching.fireAtStart === false, r2 && r2.error);
    ok('（反面）露天场子断因恒为空（火不火与它无关）', learn.breakReason(T2, L2) === null);
  }

  // —— 9e 主动扫描：tickSessions 不等玩家再敲指令，当场解散并捎话 —— //
  {
    const T = at(), L = at();
    learn.markMade(T, 'stone_axe', FAKE);
    world.command(T.id, `教 石斧 给 ${L.name}`);
    T.life.fatigue = FBREAK;
    const evs = [];
    learn.tickSessions(evs);
    ok('tickSessions 当场解散（不等下一次指令）', T.teaching === null && L.learning === null);
    const toL = evs.find(e => e.type === 'learn' && e.player === L);
    const toT = evs.find(e => e.type === 'learn' && e.player === T);
    ok('给学习者捎了话（scout 面板形状：title + lines）',
      !!toL && !!toL.title && Array.isArray(toL.lines) && toL.lines.length > 0);
    ok('给施教者捎了话（整场散尽时，别还当自己在教）', !!toT);
    const text = evs.map(e => [e.title, ...((e.lines) || [])].join(' ')).join(' ');
    ok('捎的话里没有阿拉伯数字（铁律 1）', !/[0-9]/.test(text), text.slice(0, 120));
    const evs2 = [];
    learn.tickSessions(evs2);
    ok('再扫一遍不重复捎话（幂等）', evs2.length === 0, 'events=' + evs2.length);
  }

  // —— 9f 未完成的"试做"作废；**已得状态保留** —— //
  {
    const T = at(), L = at();
    learn.markMade(T, 'stone_axe', FAKE);
    world.command(T.id, `教 石斧 给 ${L.name}`);
    world.command(L.id, '观摩');
    const r = world.command(L.id, '试做 石斧');
    ok('（前置）试做已开工', !!(r && r.ok === true) && !!L.craft, r && r.error);
    const madeBefore = learn.madeCountOf(L, 'stone_axe');
    T.pendingConfirm = { type: 'wolf' };           // 狼来了
    learn.tickSessions([]);
    ok('未完成的试做作废（手上那件没了）', L.craft === null);
    ok('已得状态保留（madeCount 不变）', learn.madeCountOf(L, 'stone_axe') === madeBefore);
  }
}

// ======================================================================
console.log('=== 10. S3 异步练习 `练 <工序>`：硬前提"会了"，复用托管（§4.3）===');
{
  const PFAIL = CONFIG.config.learn.practiceFailMul;
  const mulOf = (st) => (CONFIG.config.learn.stateFailMul || {})[st];
  const SAFE_RAND = 0.99;        // 钉住随机数 ⇒ 怎么打都不崩（远大于 failChance × failMul）

  // —— 10a ★命门：未会者 `练` 必被拒（且不留痕）—— //
  {
    const U = at();
    const r = world.command(U.id, '练 石斧');
    ok('★命门：未会者 `练 石斧` 被拒', !!(r && r.ok === false), r && r.error);
    ok('★命门：理由是"还没亲手做成过"（不是"没听说过"）',
      !!(r && /亲手做成/.test(r.error || '')), r && r.error);
    ok('★命门：被拒时不留痕（没开工、状态仍空）',
      U.craft === null && U.manualCraft === null && !learn.knows(U, 'stone_axe'));
    noDigitsNoPortions('命门回话无数字、无裸份', r);
  }

  // —— 10b 会了的人可以练：走上托管引擎，且带**叠乘**乘子 —— //
  {
    const P = at();
    learn.markMade(P, 'stone_axe', FAKE);          // "当着面教 + 自己亲手做成过一次"的结果
    const r = world.command(P.id, '练 石斧');
    ok('会了的人 `练 石斧` 开工（走上了托管引擎）', !!(r && r.ok === true) && !!P.craft, r && r.error);
    const expect = mulOf('learned') * PFAIL;
    ok('乘子 = 状态乘子 × 练习乘子（**叠乘**）',
      !!P.craft && Math.abs(P.craft.failMul - expect) < 1e-9, P.craft && `${P.craft.failMul} vs ${expect}`);
    ok('练 比 当面试做 更易崩（无人纠错：practiceFailMul>1）',
      PFAIL > 1 && expect > mulOf('learned'));
    ok('标记 practice=true（这一件是独自练的）', !!P.craft && P.craft.practice === true);
    ok('`练` 不需要教学会话（learning / teaching 都空）', P.learning === null && P.teaching === null);
    ok('回话是 scout 面板（title + lines）',
      !!(r && r.title) && Array.isArray(r.lines) && r.lines.length > 0);
    noDigitsNoPortions('练开工回话无数字、无裸份', r);
  }

  // —— 10c 熟练者练起来更稳：状态乘子仍进判定 —— //
  {
    const S = at();
    learn.markMade(S, 'stone_axe', FAKE);
    learn.markMade(S, 'stone_axe', FAKE);          // 熟练
    const r = world.command(S.id, '练 石斧');
    ok('（前置）熟练者 `练` 开成', !!(r && r.ok === true) && !!S.craft, r && r.error);
    const expS = mulOf('skilled') * PFAIL, expL = mulOf('learned') * PFAIL;
    ok('熟练者的练习乘子**低于**会了的人（状态没被练习绕开）',
      !!S.craft && Math.abs(S.craft.failMul - expS) < 1e-9 && expS < expL,
      S.craft && `${S.craft.failMul} vs ${expL}`);
  }

  // —— 10d 练成的照样算数：完工记一次"亲手做成"（1 → 2 ⇒ 熟练）—— //
  {
    const D = at();
    learn.markMade(D, 'stone_axe', FAKE);
    world.command(D.id, '练 石斧');
    const before = learn.madeCountOf(D, 'stone_axe');
    pin(SAFE_RAND);
    runToDone(D);
    unpin();
    ok('练完 ⇒ 记一次"亲手做成"（练的也算数）', learn.madeCountOf(D, 'stone_axe') === before + 1);
    ok('练第二次 ⇒ 熟练（"做过两次就算熟练"）', learn.isSkilled(D, 'stone_axe'));
    ok('练完手上那件清空、成品入行囊',
      D.craft === null && (D.inventory || []).some(i => i.type === 'stone_axe'));
  }

  // —— 10e 离线也继续（§4.3）：`练` 自身就满足 §3.7 的离线许可 ⇒ 离线照走 —— //
  {
    const F = at();
    learn.markMade(F, 'stone_axe', FAKE);
    world.command(F.id, '练 石斧');
    ok('（前置）练已开工', !!F.craft);
    const c0 = learn.madeCountOf(F, 'stone_axe');
    F.online = false;                              // 人下地了
    pin(SAFE_RAND);
    runToDone(F);
    unpin();
    ok('人不在，`练` 照旧走完（§4.3「离线也继续」）',
      F.craft === null && learn.madeCountOf(F, 'stone_axe') === c0 + 1);
  }

  // —— 10f 手上正忙 / 已在学 ⇒ 被拒（不叠开第二条路）—— //
  {
    const B = at();
    learn.markMade(B, 'stone_axe', FAKE);
    world.command(B.id, '练 石斧');
    const r2 = world.command(B.id, '练 石斧');
    ok('手上还练着一件 ⇒ 再敲被拒（不叠开）', !!(r2 && r2.ok === false), r2 && r2.error);
    ok('被拒时原来那件仍在跑（没被冲掉）', !!B.craft && B.craft.type === 'stone_axe');
  }
  {
    const L = at(), T = at();
    learn.markMade(T, 'stone_axe', FAKE);
    learn.markMade(L, 'stone_axe', FAKE);
    world.command(T.id, `教 石斧 给 ${L.name}`);
    const r = world.command(L.id, '练 石斧');
    ok('正跟着人学 ⇒ `练` 被拒（先把这一场走完）',
      !!(r && r.ok === false && /走完/.test(r.error || '')), r && r.error);
  }

  // —— 10g 不认识的工序名 ⇒ 被拒 —— //
  {
    const X = at();
    learn.markMade(X, 'stone_axe', FAKE);
    const r = world.command(X.id, '练 木头自行车');
    ok('`练 <不存在的工序>` 被拒', !!(r && r.ok === false), r && r.error);
    ok('未知工序被拒时不留痕', X.craft === null);
    noDigitsNoPortions('未知工序回话无数字、无裸份', r);
  }

  // —— 10h 会了但缺料 ⇒ 被拒，且提示里没有阿拉伯数字（N5 收口）—— //
  {
    const M = at();
    learn.markMade(M, 'stone_axe', FAKE);
    M.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
    const r = world.command(M.id, '练 石斧');
    ok('会了但缺料 ⇒ `练` 被拒（由真工序引擎挡）', !!(r && r.ok === false) && M.craft === null, r && r.error);
    ok('缺料回话无阿拉伯数字（物料量走 quant.cnNum）',
      !/[0-9]/.test((r && r.error) || ''), r && r.error);
  }
}

// ======================================================================
console.log('=== 11. 源码 / 接口层：不存在任何"设置 / 授予状态"的对外入口 ===');
{
  const serverDir = _vdPath.join(__dirname, '..');
  const exported = Object.keys(learn);
  const forbidden = exported.filter(k => /grant|award|set|give|授予/i.test(k));
  ok('learn 导出面里没有"授予 / 设置"类接口', forbidden.length === 0, forbidden.join(','));
  ok('learn 唯一的写入点是 markMade（且不含任何 setState 类入口）',
    exported.indexOf('markMade') >= 0 && exported.indexOf('setState') < 0 && exported.indexOf('setCraftState') < 0);

  // markMade 只应在"完工"处被调用（finishCraft + 分步打制最终步）
  const worldSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'world.js'), 'utf8');
  const callSites = (worldSrc.match(/learn\.markMade\(/g) || []).length;
  ok('world.js 里 markMade 只有两处调用（两处都是"完工收口"）', callSites === 2, 'calls=' + callSites);

  // commands 层不得直接写状态 / 不得有授予入口
  const cmdLearnSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'commands', 'learn.js'), 'utf8');
  ok('commands/learn.js 不直接写状态（无 craftState）', !/craftState/.test(cmdLearnSrc));
  const leaks = [];
  for (const f of _vdFs.readdirSync(_vdPath.join(serverDir, 'commands'))) {
    if (!f.endsWith('.js')) continue;
    const src = _vdFs.readFileSync(_vdPath.join(serverDir, 'commands', f), 'utf8');
    if (/craftState/.test(src) || /grantSkill|awardSkill|setCraftState|授予技能|授予状态/.test(src)) leaks.push(f);
  }
  ok('commands/ 下没有任何"授予技能 / 直接改状态"的入口', leaks.length === 0, leaks.join(','));

  // 学习/教学不接神经元（§3.8）：learn.js 不 require neuron
  const learnSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'learn.js'), 'utf8');
  ok('learn.js 不接神经元（不 require neuron）', !/require\(['"]\.\/neuron/.test(learnSrc));
  // 不做记录物 / 不做"工序文本"载体（§4.7）：不导出任何"导入工序"的接口
  ok('learn 导出面里没有"导入 / 读写工序文本"的接口',
    !exported.some(k => /import|read.*craft|load.*craft|file/i.test(k)));

  // S3：`练` 在命令层只是个字头，工序实现仍然只有 CRAFTS 引擎一条路
  ok('commands/learn.js 有 `练` 字头且委托 learn.practice（命令层不实现工序）',
    /练/.test(cmdLearnSrc) && /learn\.practice\(/.test(cmdLearnSrc));
  ok('learn.js 的 `练` 委托 world.startCraft（自己不实现工序）', /w\.startCraft\(/.test(learnSrc));
}

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
Date.now = REAL_NOW;
unpin();
if (fails) process.exitCode = 1;
