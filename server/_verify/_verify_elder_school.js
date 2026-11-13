'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _eFs = require('fs');
const _eOs = require('os');
const _ePath = require('path');
const _eSandbox = _eFs.mkdtempSync(_ePath.join(_eOs.tmpdir(), 'mud-verify-school-'));
process.env.MUD_DATA_DIR = _eSandbox;
process.on('exit', () => { try { _eFs.rmSync(_eSandbox, { recursive: true, force: true }); } catch {} });

// _verify_elder_school.js —— 族长课表 + 新手"插班"（2026-11-13）
// ---------------------------------------------------------------------------
// 被钉住的静默失效型不变量：
//   ① 课表**只排时位、只引用 step.id**，讲什么由 `tutorial.TUTORIAL_STEPS` 说了算
//      （另写一份课程内容 ⇒ 两份清单迟早漂开）。
//   ② 一轮十二节，正好覆盖全部十二步，**每步只上一次**。
//   ③ 课堂只在上课时段开（错时必拒，并指向下一节）—— "随时能一口气刷完"就不叫课堂了。
//   ④ 插班**必须是乱序**：学掉第九节之后，当前步要指回**第一个还欠着的步**（不是第十步）；
//      否则玩家会卡在一个"已完成的当前步"上，点不出下一步，且没有任何验证器会报警。
//   ⑤ 听课与请教同一条红线：只给"被教过"这份知识，**不产物、不写 `madeCount`**。
//   ⑥ `听课` 这个词**不许**出现在任何引导步的 `triggers` 里 —— 进了就会在"听课"这一句里
//      顺带把某一步当成"自己敲指令走到了"，插班语义当场作废。
const fs = require('fs');
const path = require('path');

const world = require('../world');
const elder = require('../elder');
const elderSchool = require('../elderSchool');
const tutorial = require('../tutorial');
const skills = require('../skills');
const learn = require('../learn');

world.init();

const SERVER_DIR = path.join(__dirname, '..');
const srcSchool = fs.readFileSync(path.join(SERVER_DIR, 'elderSchool.js'), 'utf8');
const srcWorld = fs.readFileSync(path.join(SERVER_DIR, 'world.js'), 'utf8');
const srcCmd = fs.readFileSync(path.join(SERVER_DIR, 'commands', 'elder.js'), 'utf8');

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
const codeSchool = stripComments(srcSchool);
const codeWorld = stripComments(srcWorld);

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓', msg); }
  else { fail++; console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); }
}

// —— 可控时刻：本地时区构造（课表也是按本地钟点排的） ——
const D0 = new Date(2026, 10, 13, 0, 0, 0).getTime();   // 2026-11-13 00:00 本地
function at(h, m = 0, dayOffset = 0) { return D0 + dayOffset * 86400000 + h * 3600000 + m * 60000; }
/** 找某个课位（idx）明明落在课时内的一个时刻 */
function timeForIdx(want) {
  for (let d = 0; d < 3; d++) {
    for (const slot of elderSchool.SLOTS) {
      for (let mm = 0; mm < 120; mm += 15) {
        const t = at(slot.fromH, mm, d);
        const l = elderSchool.lessonAt(t);
        if (l && l.idx === want) return t;
      }
    }
  }
  return null;
}

const fake = () => ({ data: {}, emit() {} });
let _n = 0;
const POOL = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
function mk() {
  const name = POOL[_n % POOL.length] + POOL[Math.floor(_n++ / POOL.length) % POOL.length];
  const e = world.enterWorld(fake(), { name, role: 'member' });
  return world.state.players.get(e.player.id);
}
function standAtElder(p) {
  const pos = elder.position(world.getShelter());
  p.x = pos.x; p.y = pos.y;
  return p;
}

// ===========================================================================
console.log('== 1. 课表结构：一轮三日、每日四节、十二节覆盖十二步 ==');
const tt = elderSchool.timetable();
ok(elderSchool.CYCLE_LEN === 12, '一轮十二节（= 引导十二步）');
ok(tt.length === elderSchool.CYCLE_LEN, '全表长度相符');
ok(elderSchool.SLOTS.length === 4, '每日四节（晨 / 午 / 暮 / 夜）');
ok(elderSchool.SLOTS.every((s, i, a) => i === 0 || a[i - 1].toH <= s.fromH), '四个时段互不重叠');
ok(tt.map(x => x.stepId).every(Boolean), '每一节都指到一步引导');
ok(new Set(tt.map(x => x.stepId)).size === 12, '十二节各讲不同的步（没有重复讲同一门）');
ok(tt.every((x, i) => x.stepId === tutorial.TUTORIAL_STEPS[i].id), '课程顺序 = 引导步顺序（只引用、不另写一份）');
ok(tt.filter(x => x.cycleDay === 0).length === 4 && tt.filter(x => x.cycleDay === 2).length === 4,
  '三日各排四节');

console.log('\n== 2. 时刻 → 课时（纯函数，可复算） ==');
const l7 = elderSchool.lessonAt(at(7));
ok(!!l7 && l7.slot.id === 'dawn', '天亮时 → 晨课', l7 && l7.slot.name);
ok(!!l7 && l7.idx === (((elderSchool.dayNo(at(7)) % 3) + 3) % 3) * 4,
  '课位 = 本轮第几日 × 四 + 时段序（算得出、不随机）');
ok(elderSchool.lessonAt(at(7)) && elderSchool.lessonAt(at(7)).idx === l7.idx, '同一时刻复算两次，结果一致');
ok(elderSchool.lessonAt(at(9, 30)) === null, '日头升高、课已散 → 不在课时');
ok(elderSchool.lessonAt(at(13, 30)) === null, '午课散场之后 → 不在课时');
const l12 = elderSchool.lessonAt(at(12));
ok(!!l12 && l12.slot.id === 'noon', '日头当顶 → 午课');
const nx = elderSchool.nextLesson(at(9, 30));
ok(!!nx && nx.at > at(9, 30), '散课后算得出下一节');
ok(!!nx && elderSchool.lessonAt(nx.at) && elderSchool.lessonAt(nx.at).idx === nx.idx, '下一节的开课时刻真落在那一节');
ok(!!nx && nx.slot.id === 'noon', '上午散课后的下一节是午课', nx && nx.slot.name);

console.log('\n== 3. 文案：他在讲什么 / 要等到什么时候 ==');
const inClass = elderSchool.describeNear(at(7));
ok(/听课/.test(inClass), '课时内 → 叫人敲「听课」', inClass);
ok(!/\d/.test(inClass), '课时内文案不含裸数字');
const offClass = elderSchool.describeNear(at(9, 30));
ok(/才讲|开讲|讲下一节/.test(offClass), '散课后 → 说清要等下一节', offClass);
ok(!/\d/.test(offClass), '散课后文案不含裸数字');
const sl = elderSchool.scheduleLines(at(9, 30));
ok(sl.some(l => /下一节/.test(l)), '「请教」清单里先给课表：下一节是哪一门');
ok(sl.some(l => /一轮三日/.test(l)), '「请教」清单里讲清一轮几日（玩家知道要等多久，但不给钟点）');
ok(sl.every(l => !/\d/.test(l)), '课表文案不含裸数字（铁律 1 / 裸数字防线）');

console.log('\n== 4. 插班：学掉靠后的一节，当前步要指回**第一个还欠着的步** ==');
const tut = tutorial.initTutorial();
const step9 = tutorial.TUTORIAL_STEPS[8];          // 第九步（课堂里听的一节）
const step1 = tutorial.TUTORIAL_STEPS[0];
const r9 = tutorial.completeStepById(tut, step9.id, 'school');
ok(r9.ok && !r9.alreadyDone, '第九节被记为完成', JSON.stringify(r9.alreadyDone));
ok(tut.completedSteps.includes(step9.id), '完成记录里有第九步');
ok(Array.isArray(tut.schoolSteps) && tut.schoolSteps.includes(step9.id), '记下"这一节是课堂听的"');
ok(tut.currentStep === 0, '★当前步**没有被推到第十步**，而是指回第一步（插班不是"跳过前面"）', 'currentStep=' + tut.currentStep);
ok(tut.finished === false, '十二节没听全，引导不算走完');
const r1 = tutorial.completeStepById(tut, step1.id, 'school');
ok(r1.ok && tut.currentStep === 1, '补上第一步之后，当前步才挪到第二步', 'currentStep=' + tut.currentStep);
const r9again = tutorial.completeStepById(tut, step9.id, 'school');
ok(r9again.ok && r9again.alreadyDone === true, '同一节再听 → 只说"听过了"，不重复记账');
ok(tut.completedSteps.filter(x => x === step9.id).length === 1, '完成记录里没有重复项');

const tutAll = tutorial.initTutorial();
for (let i = tutorial.TUTORIAL_STEPS.length - 1; i >= 0; i--) {
  const r = tutorial.completeStepById(tutAll, tutorial.TUTORIAL_STEPS[i].id, 'school');
  if (i === 0) ok(r.allDone === true, '★十二节从后往前走完 → 引导收尾', JSON.stringify(r.allDone));
}
ok(tutAll.finished === true && tutAll.currentStep === 12, '收尾状态正确（finished / currentStep）');

console.log('\n== 5. world.attendClass：人得在跟前、得正开讲、得是这一节 ==');
{
  const p = mk();
  p.tutorial = tutorial.initTutorial();
  // ① 不在跟前
  p.x = 60; p.y = 60;
  const far = world.attendClass(p.id, at(7));
  ok(far.ok === false && /跟前/.test(far.error), '远隔荒原听课 → 被拒（他不是随身面板）', far.error);
  // ② 在跟前但没开课
  standAtElder(p);
  const off = world.attendClass(p.id, at(9, 30));
  ok(off.ok === false && /开讲|才开口/.test(off.error), '散课后听课 → 被拒，并指向下一节', off.error);
  ok(off.ok === false && /下一节/.test(off.error), '拒绝的话里给了"下一节是哪一门"');
  // ③ 正开课 → 受理
  const lessonNow = elderSchool.lessonAt(at(7));
  const r = world.attendClass(p.id, at(7));
  ok(r.ok === true && r.action === 'tutorial_step', '课时内、跟前听课 → 受理并推进引导', JSON.stringify(r.error || r.action));
  ok(p.tutorial.completedSteps.includes(lessonNow.step.id), '受理后这一节真记进引导');
  ok(r.lines && r.lines.length >= 2, '给回话（不只改状态）');
  ok(r.lines.join('').indexOf('听课') >= 0 || /讲到/.test(r.lines.join('')), '回话讲清"就着这一节接着听"');
  // ④ 这一节有 grants 时，真落定
  const g = tutorial.grantForStep(lessonNow.step.id);
  if (g && g.type === 'skill') {
    ok(!!(p.skills || {})[g.key], '这一节声明的技能真落定（' + g.key + '）');
    ok(p.skills[g.key].taughtBy === elder.NAME, '署名是长者（不是"系统"）', p.skills[g.key].taughtBy);
  } else {
    ok(true, '这一节不声明授予（只指路）—— 跳过授予断言');
  }
  // ⑤ 不产物、不写 madeCount
  const invBefore = JSON.stringify(p.inventory || []);
  const r2 = world.attendClass(p.id, at(7));
  ok(JSON.stringify(p.inventory || []) === invBefore, '听课前后背包一件不多（他不代工、不送东西）');
  ok(r2.ok === true && /听过/.test((r2.lines || []).join('')), '同一节再听 → 只说"听过了"', (r2.lines || []).join(''));
  ok(learn.madeCountOf(p, g && g.key ? g.key : 'steward') === 0, '★听课不写 madeCount（"会做"仍得自己动手）');

  // ⑥ "一起听的人"：洞里还坐着谁（新手任务所需的人的另一半）
  {
    const mate = mk(); standAtElder(mate);           // 也在洞里（课表教学是一对多，不限额）
    const fresh = mk(); fresh.tutorial = tutorial.initTutorial(); standAtElder(fresh);
    const r3 = world.attendClass(fresh.id, at(7));
    ok(r3.ok === true, '第二个新人同时坐进来 → 也能听（一对多，不设名额）');
    ok((r3.lines || []).some(l => /还坐着/.test(l)), '★回话里点出"洞里还坐着谁"（课堂不是一对一的私塾）', (r3.lines || []).join(' / '));
    ok((r3.lines || []).every(l => !/\d/.test(l)), '同席那句话不含裸数字（不点名册、不报人数）');
  }
}

console.log('\n== 6. 工艺类课时：只给"知道"，不给"会做" ==');
{
  const craftIdx = tt.findIndex(x => x.stepId === 'carry_water');
  const tCraft = timeForIdx(craftIdx);
  ok(!!tCraft, '找得到「皮囊」那一节的课时（课表算得出来）');
  if (tCraft) {
    const p = mk();
    p.tutorial = tutorial.initTutorial();
    std(p);
    const r = world.attendClass(p.id, tCraft);
    ok(r.ok === true && !!(p.learnedCrafts || {}).water_skin, '「请教/听课」类课时 → learnedCrafts 落定', JSON.stringify(r.error || ''));
    ok(learn.madeCountOf(p, 'water_skin') === 0, '★madeCount 仍为零（做不做得成是玩家自己的事）');
  }
}
function std(p) { const pos = elder.position(world.getShelter()); p.x = pos.x; p.y = pos.y; return p; }

console.log('\n== 7. 源码防线 ==');
ok(!/require\(\s*['"]\.\/world['"]\s*\)/.test(codeSchool), 'elderSchool.js 不 require world（不成环）');
ok(!/\bstate\.players\b/.test(codeSchool), 'elderSchool.js 不碰 state.players');
ok(!/\bsavePlayer\b|\bwriteJsonAtomic\b|\bfs\./.test(codeSchool), '课表不落盘（纯函数：给个时刻就能算出讲哪一节）');
ok(/require\(\s*['"]\.\/tutorial['"]\s*\)/.test(codeSchool), '唯一数据源是 tutorial（只排时位，不另写课程内容）');
ok(/elderSchool\.describeNear\(/.test(codeWorld), 'world.js 的「观察」接了课表（玩家看得到他在讲什么）');
ok(/elderSchool\.scheduleLines\(/.test(codeWorld), 'world.js 的「请教」清单接了课表');
ok(!tutorial.TUTORIAL_STEPS.some(s => (s.triggers || []).includes('听课')),
  '★「听课」不在任何一步的 triggers 里（否则自走会把某一步当成"敲指令走到的"）');
ok(/w\.attendClass\(/.test(srcCmd), 'commands/elder.js 委托 world.attendClass');
ok(/听课/.test(srcCmd), 'commands/elder.js 认「听课」这个指令');
{
  // 指令链路：world.command('听课') 必须真被派发到课堂（不是"没听懂"）
  const pc = standAtElder(mk());
  pc.tutorial = tutorial.initTutorial();
  const r = world.command(pc.id, '听课');
  const txt = JSON.stringify(r);
  ok(r.error !== 'unknown_command' && /长者|开讲|跟前|火塘/.test(txt),
    '★「听课」指令真被派发到 `attendClass`（不落成"没听懂"）', txt.slice(0, 120));
}
ok(/听课/.test(world.HELP_TEXT) && /错过就等这一轮转回来/.test(world.HELP_TEXT),
  '《帮助》纯文本里有「听课」，且说清"错过要等下一轮"');
ok((world.HELP_MENU || []).some(g => (g.commands || []).some(c => (c.keys || []).includes('听课'))),
  '《帮助》菜单里有「听课」（发现入口不靠猜指令）');

console.log(`\n== _verify_elder_school: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
