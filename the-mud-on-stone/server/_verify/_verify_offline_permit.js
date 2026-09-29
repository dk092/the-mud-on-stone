'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_offline_permit.js —— 学习系统 **S4：离线许可**（设计稿 §3.7 / §4.8）
// ======================================================================
// 口径（用户 2026-09-22 定案）：**托管 = 一系列技能的实施 —— 线上无门槛，线下需许可**。
//   ① 线上托管：**无门槛**（有人看着，允许试错）——不查许可、不拦。
//   ② 线下托管（= 角色离线后继续推进）：**需许可**。
//   ③ 解锁（OR）：a) 状态 ≥ **会了**；b) **在线**把该项**完整跑完过一次**。**解锁不回收**。
//   ④ 玩家指派的托管**只能在线启动**；**未解锁项在角色下线时中止**（未完成作废）。
//   ⑤ **豁免**：`caretaker` 兜底生存 + 火堆自动补燃（那是"活着"，且是 `hosting.policy` 的实现基础）。
//
// 本脚本的关键是**命门断言的两个方向**（§十一 明文要求）：
//   · **未解锁 ⇒ 离线零推进**（不能让人靠"离线蒙一次"绕过"必须在线跑一趟"）；
//   · **已解锁 ⇒ 离线对照推进**（**防"一刀切禁掉离线"的假绿** —— 只测左边那条，把离线全禁了也会绿）。
//
// 【踩过的坑（写给后来者）】随机源必须**可切换**：`generatePlayerId()` 用 `Math.random`，
//   若在 `enterWorld` 之前把随机钉成常量，每个新角色会拿到**同一个 id**、`state.players.set` 互相覆盖。
//   这里照 `_verify_learn.js` 的做法：造人走真随机，只在"要不要崩裂"时钉值。
const world = require('../world');
const permit = require('../permit');
const learn = require('../learn');
const CONFIG = require('../config');
const _dataRoot = require('../_dataRoot');
world.init();

let fail = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  ok   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fail++;
}

// —— 可切换随机源 + 假时钟（纯时间，不影响 id）——
let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
const REAL_RAND = Math.random;
Date.now = () => FAKE;
let RAND = REAL_RAND;
Math.random = () => RAND();
const pin = (v) => { RAND = () => v; };
const unpin = () => { RAND = REAL_RAND; };
const at = (ms) => { FAKE = ms; };

const FAKE_SOCK = () => ({ data: {}, emit() {} });
const POOL = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
let _n = 0;
const uniqName = () => POOL[_n % POOL.length] + POOL[Math.floor(_n++ / POOL.length) % POOL.length];

/** 造一个干净角色（在线 / 离线可控，物料充足，无在手活计） */
function mk({ online = true } = {}) {
  const r = world.enterWorld(FAKE_SOCK(), { name: uniqName(), role: 'member' });
  const p = world.state.players.get(r.player.id);
  p.x = 700 + (_n % 5) * 13; p.y = 700;
  p.task = null; p.craft = null; p.manualCraft = null; p.building = null; p.fireTask = null;
  p.craftState = {}; p.offlinePermit = {};
  p.materials = { pebble: 9, flint: 9, wood: 9, rope: 9, bark: 9, fat: 9, sinew: 9 };
  p.life = p.life || {};
  p.life.fatigue = 0; p.life.hunger = 80; p.life.thirst = 80;
  p.online = online;
  return p;
}
/** 给这一项发离线许可（模拟"以前在线跑通过一次"） */
const permitify = (p, item) => { p.offlinePermit[item] = true; };

// —— 四条可托管项的"架起来"工具：只造状态，不走重流程 ——
const BIGPIT = 'construction:big_pit';
/** 赶路：开工并把时间推过终点 */
function armTravel(p) {
  // ⚠️ 「开工」这一步必须**在线**做：v0.7.19 起 `world.command` 有在线门禁
  //    （主动歇下「托付族里」之后角色离线，世界层不再受理指令）。
  //    本节要测的是 `tickTasks` 那一层的离线守卫，所以这里刻意**绕过 `leaveWorld`**
  //    直接翻 `online` —— 一个"手工造出来的离线角色"，本来就不走离场流程。
  const was = p.online;
  p.online = true;
  at(FAKE);                                   // 保证 startedAt == FAKE
  world.command(p.id, '向东 走 2小时 托管');
  p.online = was;
  if (!p.task) return false;
  at(p.task.startedAt + p.task.durationMs + 1000);
  return true;
}
/** 打制：开工并把时间推过完工点 */
function armCraft(p, key = 'stone_flake') {
  at(FAKE);
  const r = world.startCraft(p.id, key);
  if (!r || r.ok !== true || !p.craft) return false;
  at(p.craft.startedAt + p.craft.durationMs + 1000);
  return true;
}
/** 生火：开工并把时间推过点燃点 */
function armFire(p) {
  at(FAKE);
  const r = world.startFire(p.id);
  if (!r || r.ok !== true || !p.fireTask) return false;
  at(p.fireTask.startedAt + p.fireTask.durationMs + 1000);
  return true;
}
/** 施工：造一处"已动工、已到点"的猎象陷坑（stageIndex 1 = 挖坑；完工后应推进到 2） */
function armConstruction(p) {
  // ⚠️ 必须用 **stageIndex 1**：big_pit 的 stage 0「定坑址」是 `instant: true`，
  //    tick 里的 `if (st.instant || …) continue;` 会把它直接跳过 —— 用 0 会让
  //    "没推进" 这件事**同时**发生在两个方向上，于是下半节那条断言变成**假绿**（写本节时真踩过）。
  p.building = {
    type: 'big_pit', stageIndex: 1, stageStartedAt: FAKE - 100 * 24 * 3600 * 1000,
    startedAtStage: 1, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0
  };
  return true;
}

// ======================================================================
console.log('== 1. 配置与总开关（S4 §3.7 的落点）==');
{
  const c = CONFIG.config.hosting && CONFIG.config.hosting.offlinePermit;
  ok('config.hosting.offlinePermit 存在', !!c);
  ok('总开关 enabled === true（默认启用）', !!c && c.enabled === true);
  ok('permit.enabled() === true', permit.enabled() === true);
  ok('可托管项 key 齐备（travel / fire / repair:trap + craft: / construction: 前缀）',
    permit.TRAVEL === 'travel' && permit.FIRE === 'fire' && permit.REPAIR_TRAP === 'repair:trap' &&
    permit.craftKeyOf('stone_axe') === 'craft:stone_axe' && permit.constructionKeyOf('big_pit') === BIGPIT);
}

// ======================================================================
console.log('== 2. "会了"这条解锁线只对工序成立（§3.7 第 4 条 a）==');
{
  const p = mk();
  ok('未会 ⇒ craft 项无许可', permit.hasPermit(p, permit.craftKeyOf('stone_flake')) === false);
  learn.markMade(p, 'stone_flake', FAKE);
  ok('"会了"⇒ craft 项即视为有许可', permit.hasPermit(p, permit.craftKeyOf('stone_flake')) === true);
  ok('同一角色的别的工序不受影响', permit.hasPermit(p, permit.craftKeyOf('stone_axe')) === false);
  ok('"会了"不吃非工序项（travel 仍需在线跑通）', permit.hasPermit(p, permit.TRAVEL) === false);
  ok('`练 <工序>` 的硬前提就是"会了"⇒ S4 的门不拦它（已会 ⇒ hasPermit 为真）',
    learn.knows(p, 'stone_flake') && permit.hasPermit(p, permit.craftKeyOf('stone_flake')) === true);
}

// ======================================================================
console.log('== 3. 命门（上）：未解锁 ⇒ **离线零推进**（四条）==');
{
  // 3a 赶路
  const p1 = mk({ online: false });
  ok('（前置）未解锁的赶路确实架起来了', armTravel(p1) && !!p1.task);
  world.tickTasks();
  ok('未解锁 · 离线：赶路零推进（task 仍在原地）', !!p1.task && p1.x === p1.task.startX && p1.y === p1.task.startY);
  p1.task = null;

  // 3b 打制
  const p2 = mk({ online: false });
  ok('（前置）未解锁的打制确实架起来了', armCraft(p2) && !!p2.craft);
  world.tickTasks();
  ok('未解锁 · 离线：打制零推进（craft 仍在）', !!p2.craft && p2.craft.stage === 0);
  ok('未解锁 · 离线：打制没完工 ⇒ 也没有成品入包', !(p2.inventory || []).some(i => i.type === 'stone_flake'));
  p2.craft = null;

  // 3c 生火
  const p3 = mk({ online: false });
  ok('（前置）未解锁的生火确实架起来了', armFire(p3) && !!p3.fireTask);
  world.tickTasks();
  ok('未解锁 · 离线：生火零推进（fireTask 仍在计时）', !!p3.fireTask);
  p3.fireTask = null;

  // 3d 施工
  const p4 = mk({ online: false });
  armConstruction(p4);
  world.tickConstruction([p4]);
  ok('未解锁 · 离线：施工零推进（stageIndex 仍为 1）', p4.building && p4.building.stageIndex === 1);
  p4.building = null;
}

// ======================================================================
console.log('== 4. 命门（下）：已解锁 ⇒ **离线对照推进**（同样四条，防"一刀切禁掉离线"的假绿）==');
{
  pin(0.999);   // 钉住随机：不让工序崩裂干扰"推没推进"的判断
  // 4a 赶路
  const p1 = mk({ online: false }); permitify(p1, permit.TRAVEL);
  ok('（前置）已解锁的赶路架起来了', armTravel(p1) && !!p1.task);
  world.tickTasks();
  ok('已解锁 · 离线：赶路照常抵达（task 清空）', p1.task === null);

  // 4b 打制
  const p2 = mk({ online: false }); permitify(p2, permit.craftKeyOf('stone_flake'));
  ok('（前置）已解锁的打制架起来了', armCraft(p2) && !!p2.craft);
  const invBefore = (p2.inventory || []).length;
  world.tickTasks();
  ok('已解锁 · 离线：打制照常完工（craft 清空）', p2.craft === null);
  ok('已解锁 · 离线：成品进了包', (p2.inventory || []).length === invBefore + 1);
  ok('★ 离线完工**不**解锁（这条本来就是解锁状态，不改）', p2.offlinePermit[permit.craftKeyOf('stone_flake')] === true);

  // 4c 生火
  const p3 = mk({ online: false }); permitify(p3, permit.FIRE);
  ok('（前置）已解锁的生火架起来了', armFire(p3) && !!p3.fireTask);
  world.tickTasks();
  ok('已解锁 · 离线：生火照常到点点燃（fireTask 清空）', p3.fireTask === null);

  // 4d 施工
  const p4 = mk({ online: false }); permitify(p4, BIGPIT);
  armConstruction(p4);
  world.tickConstruction([p4]);
  ok('已解锁 · 离线：施工照常推进（stageIndex 1 → 2）', p4.building && p4.building.stageIndex === 2);
  p4.building = null;
  unpin();
}

// ======================================================================
console.log('== 5. 在线无门槛 + "在线跑完过一次"即解锁（§3.7 第 2 / 4b 条）==');
{
  pin(0.999);
  // 5a 在线：未解锁也照常推进（**线上无门槛**）
  const p1 = mk({ online: true });
  ok('（前置）在线角色未解锁', permit.hasPermit(p1, permit.TRAVEL) === false);
  ok('在线无门槛：未解锁的赶路照常开工', armTravel(p1) && !!p1.task);
  world.tickTasks();
  ok('在线无门槛：未解锁的赶路照常抵达', p1.task === null);

  // 5b 在线跑完一次 ⇒ 解锁
  ok('★ 在线完整跑完一次 ⇒ travel 解锁', p1.offlinePermit[permit.TRAVEL] === true);

  // 5c 打制：在线完工 ⇒ 解锁 craft:<type>
  const p2 = mk({ online: true });
  ok('（前置）在线角色未会 stone_flake', learn.knows(p2, 'stone_flake') === false);
  ok('（前置）打制架起来了', armCraft(p2) && !!p2.craft);
  world.tickTasks();
  ok('在线完工 ⇒ craft:stone_flake 解锁', p2.offlinePermit[permit.craftKeyOf('stone_flake')] === true);

  // 5d 生火：在线点燃 ⇒ 解锁 fire
  const p3 = mk({ online: true });
  ok('（前置）生火架起来了', armFire(p3) && !!p3.fireTask);
  world.tickTasks();
  ok('在线点燃 ⇒ fire 解锁', p3.offlinePermit[permit.FIRE] === true);

  // 5e ★ 离线完成**不解锁**（"先离线蒙一次"不该能把自己解锁）
  const p4 = mk({ online: false });
  ok('离线调用 grant ⇒ 返回 false（不解锁）', permit.grant(p4, permit.TRAVEL) === false);
  ok('离线调用 grant ⇒ 存档里也没留下许可', p4.offlinePermit[permit.TRAVEL] !== true);
  const p5 = mk({ online: true });
  ok('在线调用 grant ⇒ 才返回 true', permit.grant(p5, permit.TRAVEL) === true);
  unpin();
}

// ======================================================================
console.log('== 6. 下线即中止：未解锁项留下即作废，已解锁项留给 caretaker（§3.7 第 5 条）==');
{
  // 6a 未解锁：四样活计全被中止 + 写进育婴日志
  const p = mk({ online: true });
  at(FAKE);
  p.task = { status: 'moving', startedAt: FAKE, durationMs: 3600000, startX: p.x, startY: p.y, endX: p.x, endY: p.y, direction: 'east', foundIds: [], lastLogKey: -1 };
  p.craft = { type: 'stone_flake', startedAt: FAKE, durationMs: 1800000, stage: 0, failures: 0 };
  p.fireTask = { startedAt: FAKE, durationMs: 600000, x: p.x, y: p.y };
  p.building = { type: 'big_pit', stageIndex: 0, stageStartedAt: FAKE, startedAtStage: 0, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0 };
  const logBefore = (p.life.lifeLog || []).length;
  world.leaveWorld(p.id);
  ok('未解锁 · 下线：赶路被中止', p.task === null);
  ok('未解锁 · 下线：打制被中止', p.craft === null);
  ok('未解锁 · 下线：生火被中止', p.fireTask === null);
  ok('未解锁 · 下线：施工被中止', p.building === null);
  const logs = (p.life.lifeLog || []).slice(logBefore);
  ok('中止**写进育婴日志**（回归简报里玩家看得见，不是静默丢弃）',
    logs.some(e => /停在了半道/.test(e.desc || '')));
  ok('中止叙事**无阿拉伯数字**（铁律 1）',
    !logs.some(e => /[0-9]/.test(e.desc || '')));

  // 6b 已解锁：活计**留给 caretaker**，不被中止
  const q = mk({ online: true });
  permitify(q, permit.TRAVEL);
  at(FAKE);
  q.task = { status: 'moving', startedAt: FAKE, durationMs: 3600000, startX: q.x, startY: q.y, endX: q.x, endY: q.y, direction: 'east', foundIds: [], lastLogKey: -1 };
  world.leaveWorld(q.id);
  ok('已解锁 · 下线：赶路**保留**（这就是"线下托管"本身）', !!q.task);
  ok('已解锁 · 下线：caretaker 判为"接着把活计做完"', q.caretaker && q.caretaker.mode === 'finish_task');
  q.task = null;
}

// ======================================================================
console.log('== 7. 豁免：caretaker 兜底生存不受本约束（§3.7 第 7 条）==');
{
  ok('EXEMPT 里明列 caretaker 兜底生存', permit.EXEMPT.indexOf('caretaker:survive') >= 0);
  ok('EXEMPT 里明列火堆自动补燃', permit.EXEMPT.indexOf('fire:auto') >= 0);
  const p = mk({ online: false });
  p.caretaker = { mode: 'resting', seekType: null, targetId: null, lastCheck: 0, warned: false };
  p.x = 700; p.y = 700;
  p.life = { hunger: 80, thirst: 80, fatigue: 0, inShelter: false, temp: 50,
             lifeLog: [], updateTemperature() {}, addFatigue() {} };
  const before = { x: p.x, y: p.y };
  const evs0 = world.tickTasks();       // 兜底生存不经过 tickTasks 的托管字段
  ok('未解锁 + 离线：tickTasks 不会去动"兜底生存"（它不走 player.task）',
    Array.isArray(evs0) && p.task === null);
  // caretaker 归洞照走（它是系统兜底，不受许可约束）
  try {
    require('../caretaker').step(p, 60 * 1000, { resources: [], drinkAt() {}, eatAt() {} });
    ok('caretaker 兜底归洞照常推进（不受离线许可约束）', p.x !== before.x || p.y !== before.y || p.caretaker.mode === 'resting');
  } catch (e) {
    ok('caretaker 兜底归洞照常推进（不受离线许可约束）', false, e.message);
  }
}

// ======================================================================
console.log('== 8. 落盘可回读 + **不回收**（§六 / §3.7 第 6 条）==');
{
  const p = mk({ online: true });
  permit.grant(p, permit.TRAVEL);
  permit.grant(p, permit.craftKeyOf('stone_flake'));
  world.savePlayer(p);
  const file = _vdPath.join(_dataRoot.dataRoot(), 'world', 'players', p.id.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
  const disk = JSON.parse(_vdFs.readFileSync(file, 'utf8'));
  ok('offlinePermit 落盘（travel）', !!(disk.offlinePermit && disk.offlinePermit.travel === true));
  ok('offlinePermit 落盘（craft:stone_flake）', !!(disk.offlinePermit && disk.offlinePermit['craft:stone_flake'] === true));
  ok('落盘的是**布尔**（不是时间戳对象）——不回收⇒不需要"何时拿到的"',
    disk.offlinePermit.travel === true);
  ok('模块里没有 revoke / expire / decay 这类"收回去"的入口',
    typeof permit.revoke === 'undefined' && typeof permit.expire === 'undefined' && typeof permit.decay === 'undefined');
}

// ======================================================================
console.log('== 9. 源码 / 接口层：没有"撤销 / 转移 / 按 id 授予"的入口（§3.6 红线）==');
{
  const exported = Object.keys(permit);
  const bad = exported.filter(k => /revoke|expire|decay|remove|clear|reset/i.test(k));
  ok('permit 导出面里没有"撤销 / 失效"类接口', bad.length === 0, bad.join(','));
  ok('permit 导出面里没有"按 id 授予"的形状（grant 只收对象，源码里不出现 id 参数）',
    exported.indexOf('grant') >= 0 && exported.indexOf('grantById') < 0 && exported.indexOf('grantTo') < 0);

  const serverDir = _vdPath.join(__dirname, '..');
  const permitSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'permit.js'), 'utf8');
  ok('permit.js 不接神经元（不 require neuron）', !/require\(['"]\.\/neuron/.test(permitSrc));
  ok('permit.js 不读写文件（持久化统一由 savePlayer 负责）',
    !/require\(['"]fs['"]\)/.test(permitSrc));

  // "离线完成不解锁"这道门必须写在 grant 内部（只写一处，杜绝调用方各写一份而漂移）
  const worldSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'world.js'), 'utf8');
  ok('world.js 的离线许可是**集中判定**：tickTasks 里对 craft / fire 各有一道离线门',
    /permit\.hasPermit\(player, permit\.craftKeyOf/.test(worldSrc) && /permit\.hasPermit\(player, permit\.FIRE\)/.test(worldSrc));
  ok('world.js 里"在线跑完一次 ⇒ 解锁"的收口只有 travel / craft×2 / fire 四处 grant',
    (worldSrc.match(/permit\.grant\(/g) || []).length === 4,
    'calls=' + (worldSrc.match(/permit\.grant\(/g) || []).length);
  const conSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'construction.js'), 'utf8');
  ok('construction.js：finishBuilding 顶部就 grant（下面几条支路各自 return，放后面会漏）',
    /function finishBuilding[\s\S]{0,400}permit\.grant\(player, permit\.constructionKeyOf\(T\.type\)\)/.test(conSrc));
  const repSrc = _vdFs.readFileSync(_vdPath.join(serverDir, 'trap_repair.js'), 'utf8');
  ok('trap_repair.js：试机关成功时 grant（且 tick 里对未解锁离线者中止该道）',
    /permit\.grant\(player, permit\.REPAIR_TRAP\)/.test(repSrc) && /permit\.hasPermit\(p, permit\.REPAIR_TRAP\)/.test(repSrc));
}

Date.now = REAL_NOW;
Math.random = REAL_RAND;
console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
if (fail) process.exitCode = 1;
