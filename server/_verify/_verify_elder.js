'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _eFs = require('fs');
const _eOs = require('os');
const _ePath = require('path');
const _eSandbox = _eFs.mkdtempSync(_ePath.join(_eOs.tmpdir(), 'mud-verify-el-'));
process.env.MUD_DATA_DIR = _eSandbox;
process.on('exit', () => { try { _eFs.rmSync(_eSandbox, { recursive: true, force: true }); } catch {} });

// _verify_elder.js —— 族中长者：**布景而非角色** + 「请教」教学入口（v0.7.19）
// ---------------------------------------------------------------------------
// 被钉住的静默失效型不变量：
//
//   ① **他不进 `state.players`**（用户定案 b 案：有位置、不可杀）。
//      一进去，`roster()` 会广播他、`tickLife()` 会饿死他、`trapTrigger` 会打他、
//      `savePlayer` 会给他写存档 —— 四件事**都不会报错**。
//   ② **他不动、不吃、不落盘**：位置由主洞矩形现算（`position(shelter)`）。
//   ③ **他"不代工"**：`askElder` 前后背包 / 材料 / 在手活计**一个都不许变**。
//      这条最容易被"顺手"破坏 —— 比如有人为了"教会你"就把成品塞进背包。
//   ④ **`请教` 不写 `madeCount`**：`learn.js` 的红线是"`markMade` 是唯一写入点、
//      只由 CRAFTS 完工调用"。长者给的是**知识**（被教过），不是"你会做了"。
//   ⑤ **教什么 = 引导授予的那一份（表驱动）**，外加"已解锁的时代门禁项"——
//      这样将来时代推进时，新东西走的是**同一个门**，不必再挖一条新入口。
const fs = require('fs');
const path = require('path');

const world = require('../world');
const elder = require('../elder');
const skills = require('../skills');
const tutorial = require('../tutorial');
const learn = require('../learn');
const civilization = require('../civilization');

world.init();

const SERVER_DIR = path.join(__dirname, '..');
const CLIENT_DIR = path.join(SERVER_DIR, '..', 'client');
const srcElder = fs.readFileSync(path.join(SERVER_DIR, 'elder.js'), 'utf8');
const srcWorld = fs.readFileSync(path.join(SERVER_DIR, 'world.js'), 'utf8');
const srcIndex = fs.readFileSync(path.join(SERVER_DIR, 'index.js'), 'utf8');
const srcCmd = fs.readFileSync(path.join(SERVER_DIR, 'commands', 'elder.js'), 'utf8');
const srcCmdIndex = fs.readFileSync(path.join(SERVER_DIR, 'commands', 'index.js'), 'utf8');
const srcReadme = fs.readFileSync(path.join(SERVER_DIR, '..', 'README.md'), 'utf8');

/** 剥注释（静态断言扫源码前必做：注释里的反向文字会让断言真假颠倒） */
function stripComments(src) {
  let out = '', i = 0, mode = 'code';
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i += 2; continue; }
      if (c === "'" || c === '"' || c === '`') { out += c; mode = c; i++; continue; }
      out += c; i++; continue;
    }
    if (mode === 'line') { if (c === '\n') { out += c; mode = 'code'; } i++; continue; }
    if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i += 2; } else i++; continue; }
    if (c === '\\') { out += c + (n || ''); i += 2; continue; }
    if (c === mode) { out += c; mode = 'code'; i++; continue; }
    out += c; i++;
  }
  return out;
}
const codeElder = stripComments(srcElder);
const codeWorld = stripComments(srcWorld);

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

const fake = () => ({ data: {}, emit() {} });
let _n = 0;
const POOL = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
function mk() {
  const name = POOL[_n % POOL.length] + POOL[Math.floor(_n++ / POOL.length) % POOL.length];
  const e = world.enterWorld(fake(), { name, role: 'member' });
  return world.state.players.get(e.player.id);
}
/** 把玩家挪到长者跟前 / 挪远 */
function standAtElder(p) {
  const pos = elder.position(world.getShelter());
  p.x = pos.x; p.y = pos.y;
  return p;
}

// ===========================================================================
console.log('== 1. 他是**布景**而非角色：有位置、不可杀、不动、不落盘 ==');
ok(elder.NAME === skills.SYSTEM_TEACHER,
  '长者署名与引导卡片同源（elder.NAME === skills.SYSTEM_TEACHER）', elder.NAME);
ok(!/require\(\s*['"]\.\/world['"]\s*\)/.test(codeElder),
  'elder.js 不 require world（避免与 world 顶层 require 成环）');
ok(!/\bstate\.players\b/.test(codeElder), 'elder.js 不碰 state.players');
{
  const pos = elder.position(world.getShelter());
  ok(!!pos && typeof pos.x === 'number' && typeof pos.y === 'number', '有位置（主洞矩形的中心）', JSON.stringify(pos));
  ok(world.inCave(pos.x, pos.y), '★那个点在主洞之内（玩家走得到，且是庇护区）');
  ok(elder.position(null) === null, '没有洞时位置为 null（旧地图兼容，不抛）');
  ok(elder.position(world.getShelter()).x === pos.x, '位置可重复算（不落盘、不随机）');
}
{
  const names = [...world.state.players.values()].map(p => p.name);
  ok(names.indexOf(elder.NAME) < 0, '★他不在 state.players 里（不在 ⇒ 不可杀、不进名册、不饥饿、不落盘）',
    names.slice(0, 4).join(','));
  ok(!/players\.set\([^)]*elder/i.test(codeWorld), 'world.js 从不把长者塞进 state.players');
  ok(!/savePlayer\(\s*elder/i.test(codeWorld), 'world.js 从不给长者写存档');
  // ⚠️ 这条断言原来是 `/elder[\s\S]{0,40}savePlayer\s*\(/` —— **写法是错的**（假阳性）：
  //    askElder 里 `skills.grantSkill(player, hit.key, elder.NAME);` 后面紧跟 `savePlayer(player);`，
  //    中间只有十几个字符，于是**正当的**"给玩家存档"被判成"给长者存档"。
  //    ⇒ 改成只认"被保存的那个对象"是不是长者（这是真正要防的），并额外钉住 elder.js 不提供
  //      "把长者变角色"的接口 —— 那才是"绕一圈写他存档"唯一可能的入口。
  ok(!/savePlayer\s*\(\s*[^)]*elder/i.test(codeWorld), 'savePlayer 的参数里从不出现长者（他永远不进存档）');
  ok(!/elder\s*\.\s*(asPlayer|toPlayer|toCharacter|asCharacter)\s*\(/.test(codeWorld),
    'world.js 也不走"把长者当角色"的旁路');
  ok(!/function\s+(asPlayer|toPlayer|toCharacter|asCharacter)\b/.test(codeElder),
    '★elder.js 根本不提供"把长者变成角色"的接口（有这个入口，迟早有人调）');
}

// ===========================================================================
console.log('== 2. 观察得到他（走进洞里才看得见）==');
{
  const p = mk();
  standAtElder(p);
  const obs = world.observe(p.id);
  ok(obs.report.tactical.some(l => l === elder.NEAR_LINE), '站在跟前 → 观察到长者（就在火塘边那句）');
  // 洞内的另一头：仍应看得见
  const q = mk();
  const pos = elder.position(world.getShelter());
  q.x = pos.x + elder.SEE_PX - 2; q.y = pos.y;
  const obs2 = world.observe(q.id);
  ok(obs2.report.tactical.some(l => l === elder.FAR_LINE || l === elder.NEAR_LINE),
    '洞内稍远 → 依然看得见（洞是封闭空间，**不按荒原的可见距离收窄**）');
  // ★ 入夜也不该"看不见同处一洞的人"：这正是"拿 rangePx 量洞内"会踩的坑
  const n = mk();
  n.x = pos.x + elder.SEE_PX - 2; n.y = pos.y;
  n.life.inShelter = true;
  const obsN = world.observe(n.id);
  ok(obsN.report.tactical.some(l => l === elder.FAR_LINE || l === elder.NEAR_LINE),
    '★夜间洞内照样看得见他（判据是"人在不在洞里"，不是可视半径）');
  const r = mk();
  r.x = 40; r.y = 40;
  const obs3 = world.observe(r.id);
  ok(!obs3.report.tactical.some(l => l === elder.NEAR_LINE || l === elder.FAR_LINE),
    '远在天边 → 看不见他（不是"全图广播"）');
}
{
  // 静态：observe 传的必须是"人在不在洞里"那个布尔，不是 rangePx
  ok(/elder\.describeNear\(player\.x,\s*player\.y,\s*state\.shelter,\s*shelter\)/.test(codeWorld),
    '★observe() 给 describeNear 传的是 `shelter`（洞内布尔），不是 `rangePx`');
  ok(!/describeNear\s*\([^)]*rangePx/.test(codeWorld), '没有任何一处拿 rangePx 去量他');
}

// ===========================================================================
console.log('== 3. 请教的前置：走到他跟前 ==');
{
  const far = mk();
  far.x = 40; far.y = 40;
  const r1 = world.command(far.id, '请教 踏勘');
  ok(r1.ok === false && /跟前/.test(r1.error), '远隔荒原请教 → 被拒（"他不是一块能随身带走的面板"）', r1.error);
  const near = mk();
  standAtElder(near);
  const r2 = world.command(near.id, '请教 踏勘');
  ok(r2.ok === true, '走到跟前请教 → 受理', JSON.stringify(r2.error || r2.title));
  ok(r2.lines && r2.lines.length, '受理时给了回话');
}

// ===========================================================================
console.log('== 4. 他教什么：引导授予的那一份（表驱动）==');
{
  // 表驱动：教什么**不是**在 askElder 里另写一份清单，而是读引导的 grants
  const grantKeys = [];
  for (const s of tutorial.TUTORIAL_STEPS) {
    if (!s.grants) continue;
    grantKeys.push(s.grants.type + ':' + s.grants.key);
  }
  ok(grantKeys.length >= 6, '引导声明了 ' + grantKeys.length + ' 项授予（教学清单的数据源）');
  ok(grantKeys.indexOf('skill:survey') >= 0 && grantKeys.indexOf('craft:water_skin') >= 0,
    '清单里同时有技能与工艺');
  // 【辨食 · v0.7.21】新增的授予**自动**进长者清单 —— 因为清单是表驱动的（`TUTORIAL_STEPS[].grants`），
  //   ⛔ 谁在 askElder 里另写一份"可教清单"，这条就会红：两处清单迟早漂开（"菜单写了、代码没接"的病）。
  ok(grantKeys.indexOf('skill:food_safety') >= 0,
    '第 7 步的 skill:food_safety 自动进了他的名目表（表驱动，不必手改清单）');
}
{
  const p = mk(); standAtElder(p);
  const before = { inv: JSON.stringify(p.inventory || []), mat: JSON.stringify(p.materials || {}), craft: p.craft, building: p.building, skin: JSON.stringify(p._sessionEvents || []) };
  const r = world.command(p.id, '请教 踏勘');
  ok(r.ok === true && !!p.skills.survey, '「请教 踏勘」→ 真的学会了 survey', JSON.stringify(r.error || ''));
  ok(p.skills.survey.taughtBy === elder.NAME, '署名是长者（不是"系统"这种出戏的字眼）', p.skills.survey.taughtBy);
  ok(p.skills.survey.learnedAt > 0, '记了学到的时间戳');
  const r2 = world.command(p.id, '请教 踏勘');
  ok(r2.ok === true && /已经会/.test(r2.lines.join('')), '再请教一次 → 说"你已经会了"（幂等，不重复播报"教了你"）');
  ok(JSON.stringify(p.inventory || []) === before.inv
    && JSON.stringify(p.materials || {}) === before.mat
    && p.craft === before.craft && p.building === before.building,
    '★他不代工：背包 / 材料 / 在手活计**一个都没变**');
}
{
  // 【辨食 · v0.7.21】用户定案："进引导 + **长者补教**"。这一块钉的是**补教那一半**。
  //   引导第 7 步当然会授（见 `_verify_tutorial_neuron.js` [1c]），可**老档玩家**引导早在旧版本
  //   就走完了 ⇒ 除非长者这儿能教，他们永远补不到。失效是静默的：他看不见自己那堆肉馊了，
  //   只会一份份吃下去、一份份闹肚子（`skills.knowsFoodSafety` 恒 false）。
  // ⚠️ `mk()` 走 `world.enterWorld`，而**引导是 socket 层建的**（`index.js` 的 player:enter）
  //    ⇒ 这里要自己补上，否则 `p.tutorial` 是 null，落进"老档兼容"分支（视为认得），前提断言失真。
  const p = mk(); standAtElder(p);
  p.tutorial = tutorial.initTutorial();
  ok(skills.knowsFoodSafety(p) === false, '前提：这名角色还不会辨食（引导进行中）');
  const r = world.command(p.id, '请教 辨食');
  ok(r.ok === true && !!p.skills.food_safety, '「请教 辨食」→ 长者补教成功', JSON.stringify(r.error || ''));
  ok(p.skills.food_safety.taughtBy === elder.NAME, '署名是长者（不是"系统"）', p.skills.food_safety.taughtBy);
  ok(skills.knowsFoodSafety(p) === true, '★补教之后**认得出**吃食坏没坏（"补教"这一半真的接上了）');
  ok(learn.madeCountOf(p, 'food_safety') === 0,
    '★辨食没有 madeCount —— 它不是工艺，是"看得出坏没坏"（learn.js 红线未被碰到）');
}
{
  const p = mk(); standAtElder(p);
  const r = world.command(p.id, '请教 皮囊');
  ok(r.ok === true && !!(p.learnedCrafts || {}).water_skin, '「请教 皮囊」→ 学会（learnedCrafts 落定）');
  ok(learn.madeCountOf(p, 'water_skin') === 0,
    '★没有写 madeCount —— 长者给的是"被教过"，不是"你会做了"（learn.js 的唯一写入点红线）');
  ok(r.lines.join('').indexOf('自己') >= 0 || r.lines.join('').indexOf('动手') >= 0,
    '话里点明"得你自己动手做一遍"（知识可传、能力不可传）');
}
{
  const p = mk(); standAtElder(p);
  const r = world.command(p.id, '请教 石斧');
  ok(r.ok === false && /当面|跟族里|学/.test(r.error),
    '★非入门项（石斧）→ 长者不教，指回"跟族里会做的人当面学"', r.error);
  ok(learn.madeCountOf(p, 'stone_axe') === 0 && !(p.learnedCrafts || {}).stone_axe,
    '被拒之后没有偷偷给他知识');
}
{
  const p = mk(); standAtElder(p);
  const r0 = world.command(p.id, '请教 没这东西');
  ok(r0.ok === false && /没听过|什么东西/.test(r0.error), '请教一个不存在的名目 → 分得清"没有这门手艺"');
}
{
  // 时代门禁：`eraGate` 未解锁 ⇒ 教不了；解锁 ⇒ 走**同一入口**（未来时代不必再挖新入口）
  const p = mk(); standAtElder(p);
  world.CRAFTS.stone_axe.eraGate = 2;
  const r1 = world.command(p.id, '请教 石斧');
  ok(r1.ok === false && /年月/.test(r1.error), '入门清单外的项挂了 eraGate：stage 未到 ⇒ 拒', r1.error);
  civilization.setStage(2);
  const r2 = world.command(p.id, '请教 石斧');
  ok(r2.ok === true && !!(p.learnedCrafts || {}).stone_axe,
    '★时代推进后，同一句「请教」就能学到它（同一个门，不必新挖入口）', JSON.stringify(r2.error || ''));
  civilization.setStage(1);
  delete world.CRAFTS.stone_axe.eraGate;
}

// ===========================================================================
console.log('== 5. 「请教 引导」：引导永久可重走 ==');
{
  const p = mk(); standAtElder(p);
  // 5a 引导进行中：不重置（进度不能丢）
  p.tutorial = tutorial.initTutorial();
  p.tutorial.currentStep = 3;
  p.tutorial.completedSteps = [1, 2, 3];
  const r1 = world.command(p.id, '请教 引导');
  ok(r1.ok === true && r1.action === 'tutorial_restart', '「请教 引导」→ action=tutorial_restart');
  ok(p.tutorial.currentStep === 3 && p.tutorial.completedSteps.length === 3,
    '★走到一半请教引导 ⇒ **不重置**（进度保住，只是接着往下走）');
  // 5b 引导已完成：整段重走
  p.tutorial.finished = true;
  p.tutorial.completedSteps = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  for (const k of ['observe', 'survey', 'track', 'lookout', 'findwater', 'steward']) skills.grantSkill(p, k, '族中长者');
  const learnedAt = p.skills.survey.learnedAt;
  const r2 = world.command(p.id, '请教 引导');
  ok(r2.ok === true && p.tutorial.finished === false && p.tutorial.currentStep === 0,
    '★已完成引导再请教 ⇒ 整段重走（finished=false / 回到第一步）');
  ok(p.skills.survey.learnedAt === learnedAt,
    '★重走**不重复授予**（已会的仍记着原来的时间，不是"又教了一遍"）');
  // 5c 老档没有 tutorial 也能起来
  const q = mk(); standAtElder(q);
  q.tutorial = null;
  const r3 = world.command(q.id, '请教 引导');
  ok(r3.ok === true && q.tutorial && q.tutorial.finished === false, '老档（无 tutorial）请教引导 ⇒ 从第一步起');
}
{
  // 重走引导不得再弹分工选择（已经定过活计的人不该被再问一次）
  ok(/roleChosen/.test(srcIndex), '★index.js 用 roleChosen 守住"收尾再弹分工"（重走引导不该再问一次）');
}

// ===========================================================================
console.log('== 6. 入口：不带宾语时列出"他还能教你什么" ==');
{
  const p = mk(); standAtElder(p);
  const r = world.command(p.id, '请教');
  ok(r.ok === true && r.lines.length > 0, '光敲「请教」→ 给出一份清单（不靠猜指令）');
  const t = r.lines.join(' ');
  ok(/引导/.test(t), '清单里含「引导」（新手引导永久可重走）');
  ok(/踏勘|观察/.test(t), '清单里含还没学会的入门技能');
  // 学会之后清单里就该少一项
  world.command(p.id, '请教 踏勘');
  const r2 = world.command(p.id, '请教');
  ok(r2.lines.join(' ').indexOf(elder.NAME) >= 0, '清单仍以长者口吻说话');
  ok(!/踏勘/.test(r2.lines.join(' ').split('已经会')[0] || ''), '已经学会的项从"还能教你什么"里消失');
}

// ===========================================================================
console.log('== 7. 接线：指令模块 / 菜单 / 事件 ==');
ok(/require\('\.\/elder'\)/.test(srcCmdIndex) && /elder/.test(srcCmdIndex), 'commands/index.js 注册了 elder 模块');
ok(/w\.askElder\(/.test(srcCmd), 'commands/elder.js 委托 world.askElder');
{
  const keys = [];
  for (const g of world.HELP_MENU) for (const c of g.commands) for (const k of c.keys) keys.push(k);
  ok(keys.indexOf('请教') >= 0, '《帮助》菜单里有「请教」（不带宾语那条是原子指令，防线第④层会真驱动它）');
  ok(keys.some(k => /^请教\s/.test(k)), '菜单里也写了带宾语的用法示例');
  ok(/请教/.test(world.HELP_TEXT), '纯文本兜底指南里也写了');
}
ok(/'tutorial_restart'/.test(srcIndex), 'index.js 接了 tutorial_restart（否则"重走引导"只改了服务端状态，卡片不动）');
ok(/askElder\s*[:,]/.test(codeWorld) || /askElder,/.test(codeWorld), 'world.js 导出了 askElder');
ok(/elder\.describeNear/.test(codeWorld), 'observe() 把长者接进了观察报告');

console.log('');
if (fails) { console.error(`_verify_elder: ${fails} FAILED`); process.exit(1); }
console.log('ELDER OK');
process.exit(0);
