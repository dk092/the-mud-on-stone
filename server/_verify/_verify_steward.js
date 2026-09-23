'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _swFs = require('fs');
const _swOs = require('os');
const _swPath = require('path');
const _swSandbox = _swFs.mkdtempSync(_swPath.join(_swOs.tmpdir(), 'mud-verify-st-'));
process.env.MUD_DATA_DIR = _swSandbox;
process.on('exit', () => { try { _swFs.rmSync(_swSandbox, { recursive: true, force: true }); } catch {} });

// _verify_steward.js - 托管技能化（steward）与保护阶梯（报告 §5.4）
// ---------------------------------------------------------------------------
// 被钉住的不变量有两条，**两条都是静默失效型的**（错了不报错、只是玩家莫名其妙饿死）：
//
//   ① **引导完成 ⇒ 必有 steward**。
//      交付方式：`tutorial.js` 第 9 步 `grants`。
//      ⛔ 谁把那一行删掉，不会有人报警——直到某个引导早在旧版本就做完的老档角色
//         离线后被判成 `harsh`，在粮仓有粮的情况下活活饿死。
//
//   ② **`backfillTutorialGrants()` 必须早于 `settleOfflineLife` / `startCaretakerIfAllowed`**。
//      因为 `hostingPolicyFor` 读 `skills.steward`：补发晚一步，本轮离线补算就已经按
//      "没学会" 跑完了（而且重启补算**只跑一次**——错过就是永久错过）。
//      这条只能在源码里钉顺序，函数级测试测不到 → 见【3】的静态断言。
const fs = require('fs');
const path = require('path');

const world = require('../world');
const tutorial = require('../tutorial');
const skills = require('../skills');
const caretaker = require('../caretaker');
const CONFIG = require('../config');

world.init();

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// ===========================================================================
console.log('== 1) 引导交付 steward：完成即必授（唯一不变量①）==');
const step9 = tutorial.TUTORIAL_STEPS.find(s => s.id === 'hosting_intro');
ok(!!step9, '第 9 步 hosting_intro 存在');
const g9 = tutorial.grantForStep('hosting_intro');
ok(g9 && g9.type === 'skill' && g9.key === 'steward',
  '第 9 步授予 skill:steward（实际：' + JSON.stringify(g9) + '）',
  '托管保护网由引导授予 —— 删掉它，老档玩家会在粮仓有粮时饿死，且无任何验证器报警');
ok(skills.SKILLS.steward && skills.SKILLS.steward.label === '托付族里',
  '技能表里有 steward（叙事名：托付族里）');
ok(Array.isArray(skills.SKILLS.steward.cmd) && skills.SKILLS.steward.cmd.length === 0,
  'steward 不拦任何指令（cmd: []）—— 它是"可以托付"的资格，不是一条命令',
  'cmd: [] 是硬要求：填了词会让 requireSkill 把某条正常指令拦下来');
ok(skills.SKILLS.steward.neuron === null,
  'steward 不挂 neuron（挂上会经 NEURON_TO_STEP 劫持第 9 步，把双轨触发变成单轨）');

console.log('  -- 5 个观察技能仍在原位（别顺手挪动）--');
for (const [key, cmd] of [['observe', '观察'], ['survey', '踏勘'], ['track', '观察兽迹'], ['lookout', '瞭望'], ['findwater', '找水']]) {
  ok(skills.commandSkill(cmd) === key, cmd + ' → ' + key);
}
ok(skills.commandSkill('观察') !== 'steward' && skills.commandSkill('托付族里') !== 'steward',
  'steward 不在任何指令的归属表里（requireSkill 永远轮不到它）');

// ===========================================================================
console.log('\n== 2) 补齐：backfillTutorialGrants（存量老档的救命入口）==');
// 2.1 老档：引导在旧版本就做完了，存档里 skills / learnedCrafts 是空的
const oldSave = { id: 'old1', name: '老档甲', role: 'member', tutorial: tutorial.initTutorial() };
oldSave.tutorial.finished = true;
oldSave.tutorial.completedSteps = tutorial.TUTORIAL_STEPS.map(s => s.id);
const restored = skills.backfillTutorialGrants(oldSave);
ok(restored.length >= 7, '补齐了 ' + restored.length + ' 项：' + restored.join(', '));
ok(skills.hasSkill(oldSave, 'steward'), '★老档补齐后**必有 steward**（否则他离线就是 harsh）');
// 【辨食 · v0.7.21】同一条不变量的第二个落点：老档也必须有 `food_safety`。
//   失效同样是静默的 —— 他看不见自己那堆肉馊了，只会一份份吃下去、一份份闹肚子。
//   （`knowsFoodSafety` 的"消费端"断言在 `_verify_food_spoil.js` §0，此处只管**存量补齐**。）
ok(skills.hasSkill(oldSave, 'food_safety'),
  '★老档补齐后**必有 food_safety**（否则他看不见自己那堆肉馊了）',
  '引导第 7 步的授予被删 ⇒ 老档永远补不到，且没有函数级测试会察觉');
for (const k of ['observe', 'survey', 'track', 'lookout', 'findwater']) {
  ok(skills.hasSkill(oldSave, k), '老档补齐 ' + k);
}
ok(skills.hasCraftKnowledge(oldSave, 'water_skin'), '老档补齐末步工艺 water_skin');
ok(restored.indexOf('steward') >= 0, '返回值里能看见 steward（便于运维核对）');
ok(restored.indexOf('food_safety') >= 0, '返回值里能看见 food_safety（便于运维核对）');

// 2.2 幂等：再补一次不该重复写 / 不该报错
const again = skills.backfillTutorialGrants(oldSave);
ok(again.length === 0, '再补一次 = 0 项（幂等，不会重复授予）');

// 2.3 引导**没**做完 ⇒ 一项都不补（引导不可跳过 = 没做完就没学会）
const midSave = { id: 'mid1', name: '半途乙', role: 'member', tutorial: tutorial.initTutorial() };
const none = skills.backfillTutorialGrants(midSave);
ok(none.length === 0 && !skills.hasSkill(midSave, 'steward'),
  '引导进行中 ⇒ 不补发（保持"没学会"），这是对的：他还没走到那一步');

// 2.4 没有 tutorial 字段的角色（更老的档 / 测试角色）⇒ 不抛异常、不补
ok(skills.backfillTutorialGrants({ id: 'x', name: '无引导丙' }).length === 0,
  '无 tutorial 字段 ⇒ 安全返回 0（不抛）');

// ===========================================================================
console.log('\n== 3) ★静态顺序：补发必须早于离线补算（唯一不变量②）==');
const worldSrc = fs.readFileSync(path.join(__dirname, '..', 'world.js'), 'utf8');
// 只取两个函数体：从 `function X(` 到下一个顶层 `function `
function bodyOf(name) {
  const i = worldSrc.indexOf('function ' + name + '(');
  if (i < 0) return '';
  const j = worldSrc.indexOf('\nfunction ', i + 1);
  return worldSrc.slice(i, j < 0 ? worldSrc.length : j);
}
for (const fn of ['loadAllPlayers', 'enterWorld']) {
  const body = bodyOf(fn);
  ok(body.length > 0, fn + ' 函数体已取到（' + body.length + ' 字符）');
  // ⚠️ 必须匹配**调用语法**（`名字(`），不能只 `indexOf('名字')`：
  //   源码里有"这几行必须在 settleOfflineLife / caretaker.start 之前"这样的**注释**，
  //   裸 indexOf 会命中注释 ⇒ 断言真假颠倒。这正是本项目那句"判据要打在生成端"的同一类坑。
  const callAt = (name) => body.search(new RegExp('\\b' + name + '\\s*\\('));
  const iGrant = callAt('backfillTutorialGrants');
  const iSettle = callAt('settleOfflineLife');
  ok(iGrant >= 0, fn + ' 里调用了 backfillTutorialGrants（存量补齐不能漏）');
  ok(iSettle >= 0 && iGrant < iSettle,
    fn + '：补发的**调用**早于 settleOfflineLife 的**调用**（' + iGrant + ' < ' + iSettle + '）',
    '晚一步 ⇒ 本轮离线补算已按"没学会"判完，而重启补算只跑一次 ⇒ 永久错过');
}
// `loadAllPlayers` 还多一条：重启后仍离线的角色要接管托管 —— 也必须在补发之后
{
  const body = bodyOf('loadAllPlayers');
  const iGrant = body.search(/backfillTutorialGrants\s*\(/);
  const iCare = body.search(/startCaretakerIfAllowed\s*\(/);
  ok(iCare >= 0 && iGrant < iCare,
    'loadAllPlayers：补发早于 startCaretakerIfAllowed（' + iGrant + ' < ' + iCare + '）',
    '晚一步 ⇒ 托管起不来（判 harsh），人留在原地按真实时间消耗');
}
// `enterWorld` 是**在线回归**路径，不负责起托管（回来的人已经在线了）——只走离线补算
ok(!/startCaretakerIfAllowed\s*\(/.test(bodyOf('enterWorld')),
  'enterWorld 不起托管（在线回归路径，托管由 leaveWorld / loadAllPlayers 负责）');
// 顺序错了会怎样：手工复现一次"先判后补"
{
  const p = { id: 'ord1', name: '顺序丙', tutorial: { finished: true, completedSteps: [] }, skills: {} };
  const wrong = world.hostingPolicyFor(p);   // 先判
  skills.backfillTutorialGrants(p);          // 后补
  ok(wrong === 'harsh', '复现：先判后补 ⇒ 当场判成 harsh（policy=' + wrong + '）');
  ok(world.hostingPolicyFor(p) === CONFIG.config.hosting.policy,
    '补完之后再判 ⇒ 回到运营配置那一档（' + world.hostingPolicyFor(p) + '）',
    '这就是为什么顺序是硬要求：判定本身没变，只是"什么时候判"决定了对错');
}

// ===========================================================================
console.log('\n== 4) 保护阶梯逐档穷举（hostingPolicyFor / stewardAllowed）==');
const base = CONFIG.config.hosting.policy;
ok(base === 'sustain' || base === 'protect' || base === 'harsh', '运营配置的基准档位：' + base);
function mk(skillKeys, tutorialState) {
  const p = { id: 'ladder', name: '阶梯丁', skills: {}, learnedCrafts: {} };
  for (const k of (skillKeys || [])) p.skills[k] = { at: 0, by: 'test' };
  if (tutorialState !== undefined) p.tutorial = tutorialState;
  return p;
}
ok(world.hostingPolicyFor(mk(['steward'], { finished: true })) === base,
  '① 会了（steward）⇒ 照运营配的那一档（' + base + '）');
ok(world.hostingPolicyFor(mk([], undefined)) === base,
  '② 没有 tutorial 字段（更老的档 / 测试角色）⇒ 兼容放行，不罚（' + base + '）');
ok(world.hostingPolicyFor(mk([], { finished: false })) === 'protect',
  '③ 引导进行中 ⇒ 兜底 protect（新手不能被自己的离线补算打死）');
ok(world.hostingPolicyFor(mk([], { finished: true })) === 'harsh',
  '④ 引导做完了却**没有** steward ⇒ 无人替他张罗（harsh）',
  '这一档只可能在①不变量被破坏时出现 —— 也就是【1】与【2】正在守着的那种局面');
ok(world.hostingPolicyFor(null) === base, '⑤ 空对象 ⇒ 不抛，回基准档');

console.log('  -- stewardAllowed 与 hostingPolicyFor 用同一把尺子 --');
ok(world.stewardAllowed(mk(['steward'], { finished: true })) === true, '会了 ⇒ 托管可起');
ok(world.stewardAllowed(mk([], { finished: false })) === true, '引导中（protect）⇒ 托管可起');
ok(world.stewardAllowed(mk([], { finished: true })) === false, '没学会 ⇒ 托管**不许**起',
  '⛔ 这是有意的，不是 bug（报告 §5.4 末段）：别三个月后当 bug"修"掉');

// ===========================================================================
console.log('\n== 5) 托管启动口：不成立就留在原地（且不抛）==');
const noSteward = mk([], { finished: true });
const r1 = world.startCaretakerIfAllowed(noSteward);
ok(r1 === null && noSteward.caretaker === null,
  '没学会 ⇒ startCaretakerIfAllowed 回 null 且把 caretaker 清空（不半启动）');
const yesSteward = mk(['steward'], { finished: true });
yesSteward.name = '会托付戊'; yesSteward.x = 100; yesSteward.y = 100; yesSteward.id = 'st_1';
const r2 = world.startCaretakerIfAllowed(yesSteward);
ok(!!r2 && !!yesSteward.caretaker, '会了 ⇒ 托管真的起来了（caretaker 非空）');
ok(!caretaker.resumeAll, '⛔ caretaker.resumeAll 已删除（它是个绕过 steward 门禁的后门，全仓 0 处调用）',
  '谁把 resumeAll 接回来，保护机制就静默失效 —— 恢复托管统一走 world.loadAllPlayers');

// ===========================================================================
console.log('\n== 6) 存档必须带上 skills / learnedCrafts（另一处静默失效）==');
// 这是本轮顺带挖出的 P0：savePlayer 原先不存 skills ⇒ 一次发版重启后，
//   所有做完引导的玩家**永久**失去观察类技能（而引导已完成 ⇒ 也再学不回来）。
{
  const token = 'tk_stew_' + Date.now();
  const sock = { data: {}, emits: [], emit(ev, payload) { this.emits.push({ ev, payload }); } };
  const r = world.enterWorld(sock, { token, name: '存档己' + Date.now(), role: 'member' });
  ok(r.ok && r.isNew, '建号成功：' + r.player.id);
  const p = world.state.players.get(r.player.id);
  // ⚠️ `world.enterWorld` **不**建引导（那是 index.js 的 socket 层干的，见 player:enter 分支）
  //    ⇒ 这里要自己初始化，否则 p.tutorial 是 null。
  p.tutorial = tutorial.initTutorial();
  p.tutorial.finished = true;
  p.tutorial.completedSteps = tutorial.TUTORIAL_STEPS.map(s => s.id);
  skills.backfillTutorialGrants(p);
  world.savePlayer(p);
  const playersDir = path.join(process.env.MUD_DATA_DIR, 'world', 'players');
  const f = path.join(playersDir, p.id + '.json');
  ok(fs.existsSync(f), '角色档已写出：' + path.basename(f));
  const disk = JSON.parse(fs.readFileSync(f, 'utf8'));
  ok(!!disk.skills && disk.skills.steward,
    '★存档里有 skills.steward（重启后不会丢托管资格）',
    'savePlayer 曾经完全不存 skills —— 发版一次 = 全体永久失技');
  ok(!!disk.learnedCrafts && disk.learnedCrafts.water_skin,
    '存档里有 learnedCrafts.water_skin（同一处漏，一起补）');
}

console.log(fails === 0 ? '\nSTEWARD OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
