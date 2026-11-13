'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _eFs = require('fs');
const _eOs = require('os');
const _ePath = require('path');
const _eSandbox = _eFs.mkdtempSync(_ePath.join(_eOs.tmpdir(), 'mud-verify-demo-'));
process.env.MUD_DATA_DIR = _eSandbox;
process.on('exit', () => { try { _eFs.rmSync(_eSandbox, { recursive: true, force: true }); } catch {} });

// _verify_demo_cast.js —— 演示族人（2026-11-13）
// ---------------------------------------------------------------------------
// 被钉住的静默失效型不变量：
//   ① 四个人**都在主洞里站着**（`inCave` 为真）+ 彼此 ≤ `learn.sameSpotPx`（否则"禾教炎"当场不成立）。
//   ② 他们身上的状态是**真实字段**：引导进度走 `tutorial.completeStepById`、
//      "做成过"走 `learn.markMade`（唯一写入点）。⛔ 直接改 `craftState` = 绕过红线。
//   ③ 十二步每一步都至少有人走过（否则"整个流程都演示一遍"是空话）。
//   ④ **消耗走虚拟量**：`metabolismMul` 极低 + 掉线以下从自家储备补满；
//      ⛔ 不调 `harvest / fishAt / searchBush / gather` ⇒ 不吃世界资源库存。
//   ⑤ 会话（teaching / learning）**不落盘**（learn.js 的设计）⇒ tick 要能补回来。
//   ⑥ 他们**不是**"全技能虚拟族人"（那是 villager.js）：石只有前四步的技能，
//      溪才十二步齐 —— 这是"状态标本"与"强力族人"的区别。
const fs = require('fs');
const path = require('path');

const world = require('../world');
const demoCast = require('../demoCast');
const tutorial = require('../tutorial');
const learn = require('../learn');
const skills = require('../skills');
const elderSchool = require('../elderSchool');

world.init();
demoCast.attach(world);
const spawned = demoCast.ensureSpawned();

const SERVER_DIR = path.join(__dirname, '..');
const srcDemo = fs.readFileSync(path.join(SERVER_DIR, 'demoCast.js'), 'utf8');
const srcWorld = fs.readFileSync(path.join(SERVER_DIR, 'world.js'), 'utf8');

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
const codeDemo = stripComments(srcDemo);

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓', msg); }
  else { fail++; console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); }
}

// 可控时刻（与课表同一把尺子：本地钟点）
const D0 = new Date(2026, 10, 13, 0, 0, 0).getTime();
const at = (h, m = 0, d = 0) => D0 + d * 86400000 + h * 3600000 + m * 60000;

const byKey = k => spawned.find(p => p && p.demo && p.demo.key === k);
const inCave = p => {
  const sh = world.getShelter();
  return p.x >= sh.x && p.x <= sh.x + sh.width && p.y >= sh.y && p.y <= sh.y + sh.height;
};
const dist = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);

// ===========================================================================
console.log('== 1. 四个演示族人都在主洞里、各占一格 ==');
ok(spawned.length === demoCast.CAST.length, '名单上的人都建起来了', spawned.length + '/' + demoCast.CAST.length);
ok(demoCast.status().ready === true, '整体就绪');
for (const c of demoCast.CAST) {
  const p = byKey(c.key);
  ok(!!p, `「${c.name}」在世界里`, 'key=' + c.key);
  ok(!!p && p.online === true, `「${c.name}」在线（看得见、能被观察）`);
  ok(!!p && inCave(p), `「${c.name}」站在主洞里（不是荒原上的孤影）`,
    p ? `(${Math.round(p.x)},${Math.round(p.y)})` : '');
  ok(!!p && p.virtual === true && !!p.demo, `「${c.name}」带 virtual/demo 标记（名册里认得出是演示角色）`);
}
{
  const he = byKey('he'), yan = byKey('yan');
  ok(!!he && !!yan && dist(he, yan) <= 40, '「禾」与「炎」同处一站之地（≤40px，会话才成立）',
    he && yan ? Math.round(dist(he, yan)) + 'px' : '');
}

console.log('\n== 2. 十二步都有人在过（并集覆盖全程） ==');
const allIds = tutorial.TUTORIAL_STEPS.map(s => s.id);
const union = new Set();
for (const c of demoCast.CAST) {
  const p = byKey(c.key);
  const done = (p && p.tutorial && p.tutorial.completedSteps) || [];
  ok(done.length === c.steps, `「${c.name}」引导走到第 ${c.steps} 步`, '实数=' + done.length);
  done.forEach(id => union.add(id));
}
ok(union.size === allIds.length, '十二步每一步都至少有一个族人走过（不能有空档）',
  [...allIds].filter(id => !union.has(id)).join(',') || '全覆盖');
{
  const xi = byKey('xi');
  ok(!!xi && xi.tutorial.finished === true, '「溪」十二步全走完（finished）');
  const shi = byKey('shi');
  ok(!!shi && shi.tutorial.finished === false, '「石」没走完（她是"正在学"的那一个，不是"学全了"）');
}

console.log('\n== 3. 四种阶段同时在洞里（听课 / 试做 / 初步学会 / 学全） ==');
{
  const he = byKey('he'), yan = byKey('yan');
  // ③-1 听课：石的标签由课表算出来
  demoCast.tick(5000, at(7));            // 晨课
  const shiIn = demoCast.describe(byKey('shi')) || '';
  ok(/听「/.test(shiIn), '课时内「石」在跟着长者听课', shiIn);
  demoCast.tick(5000, at(9, 30));        // 散课
  const shiOff = demoCast.describe(byKey('shi')) || '';
  ok(/等开讲|下一节/.test(shiOff), '散课后「石」改成"守着等开讲"（她的状态跟着课表走）', shiOff);
  ok(shiIn !== shiOff, '两种状态真的不一样（不是一句写死的文案）');
  // ③-2 试做：炎 learning 成立、已观摩
  ok(!!yan && !!yan.learning, '「炎」有一场正在学的会话');
  ok(!!yan && yan.learning.craftKey === 'water_skin', '学的是皮囊');
  ok(!!yan && yan.learning.observed === true, '已经看过一遍（正自己动手那一档）');
  ok(!!yan && yan.learning.teacherId === he.id, '教他的是「禾」');
  // ③-3 初步学会：禾
  ok(learn.madeCountOf(he, 'water_skin') === 1, '「禾」亲手做成过一次皮囊（刚好"会了"、还没到熟练）',
    String(learn.madeCountOf(he, 'water_skin')));
  ok(learn.stateOf(he, 'water_skin') === 'learned', '状态是"会了"这一档');
  ok(!!he.teaching && he.teaching.craftKey === 'water_skin', '「禾」手上正教一场');
  ok(!!he.teaching && he.teaching.learnerIds.indexOf(yan.id) >= 0, '学徒名单里有「炎」');
  // ③-4 学全：溪
  const xi = byKey('xi');
  ok(learn.madeCountOf(xi, 'water_skin') === 2, '「溪」皮囊做过两次（熟练）');
  ok(learn.stateOf(xi, 'water_skin') === 'skilled', '状态是"熟练"');
  ok(learn.madeCountOf(xi, 'stone_flake') === 1, '「溪」还会打燧石片（另一门手艺"会了"）');
}

console.log('\n== 4. 他们不是"全技能虚拟族人"（各有各的进度） ==');
{
  const shi = byKey('shi'), xi = byKey('xi');
  const nShi = Object.keys(shi.skills || {}).length;
  const nXi = Object.keys(xi.skills || {}).length;
  ok(nShi < nXi, '「石」会的技能比「溪」少（状态标本 ≠ 全技能）', nShi + ' vs ' + nXi);
  ok(nXi === Object.keys(skills.SKILLS).length, '「溪」技能齐（走完全程的人该齐）', nXi);
}

console.log('\n== 5. 消耗走虚拟量（不吃世界库存、不饿死） ==');
demoCast.tick(5000, at(12));
{
  const p = byKey('yan');
  const before = { h: p.life.hunger, t: p.life.thirst };
  // 模拟"跑了很久"：直接把饿渴压到线下，再 tick 一拍
  p.life.hunger = 12; p.life.thirst = 8;
  demoCast.tick(5000, at(12));
  ok(p.life.hunger >= 40 && p.life.thirst >= 40, '掉到线下就**从自家虚拟储备补回来**',
    `${Math.round(p.life.hunger)}/${Math.round(p.life.thirst)}`);
  ok(typeof p.life.metabolismMul === 'number' && p.life.metabolismMul < 0.1,
    '代谢倍率极低（几乎不动，不吃世界那份）', String(p.life.metabolismMul));
  ok(p.life.fatigue <= 30, '疲劳封顶（不演出累垮，也撞不断教学会话）', String(p.life.fatigue));
  ok(!p.life.dead, '没被饿死渴死');
}
ok(!/\bW\.harvest\b|\bW\.fishAt\b|\bW\.searchBush\b|\bworld\.harvest\b/.test(codeDemo),
  '★演示族人**不调**采集/捕鱼/搜灌木（那些会扣世界资源库存）');
ok(/metabolismMul/.test(codeDemo) && /REFILL_BELOW/.test(codeDemo), '虚拟口粮那条线在源码里明写');

console.log('\n== 6. 状态是真实字段，不是贴上去的文案 ==');
ok(!/\bcraftState\s*\[/.test(codeDemo) && !/\bcraftState\s*=/.test(codeDemo),
  '★不直接改 craftState（"做成过几次"只能走 learn.markMade）');
ok(/tutorial\.completeStepById\(/.test(codeDemo), '引导进度走 `tutorial.completeStepById`（与「听课」同一条路）');
ok(/skills\.grantSkill\(/.test(codeDemo) && /skills\.setCraftTaught\(/.test(codeDemo), '技能/被教过的工艺走 skills 的正式入口');
ok(/persist\.writeJsonAtomic\(/.test(codeDemo), '落盘走唯一入口 writeJsonAtomic');
ok(!/fs\.writeFileSync/.test(codeDemo), '不直写文件');

console.log('\n== 6b. 认领条形状 / 重启不重建（真踩过的坑） ==');
{
  const recPath = path.join(process.env.MUD_DATA_DIR, 'world', 'demo-cast.json');
  const rec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
  ok(!!rec && !!rec.ids && typeof rec.ids.shi === 'string',
    '认领条是**平表**（`ids.shi` 就是那个 id）', JSON.stringify(rec).slice(0, 120));
  ok(!(rec.ids && rec.ids.ids), '★认领条没有嵌套（嵌套过 ⇒ 重启认不回来 ⇒ 建出一排 石_2）');
  const before = world.state.players.size;
  demoCast.ensureSpawned();       // 模拟"再重启一次"
  ok(world.state.players.size === before, '再跑一次 ensureSpawned 不会新建角色（幂等）',
    before + ' → ' + world.state.players.size);
  ok(![...world.state.players.values()].some(p => /_2$/.test(p.name || '')),
    '★没有 _2 重名角色（认领条坏了也不能靠再建一个兜底）');
  ok(/virtual: !!player\.virtual/.test(srcWorld),
    '★savePlayer 白名单落了 virtual（漏了它，重启后兜底认不回来）');
  ok(/demo: player\.demo/.test(srcWorld), 'savePlayer 白名单落了 demo（演示身份）');
}

console.log('\n== 7. 玩家「观察」看得见他们各自在干什么 ==');
{
  const fake = { data: {}, emit() {} };
  const e = world.enterWorld(fake, { name: '戌', role: 'member' });
  const p = world.state.players.get(e.player.id);
  const sh = world.getShelter();
  p.x = sh.x + sh.width / 2; p.y = sh.y + sh.height / 2;   // 站到火塘边（四个人都在 40px 内）
  demoCast.tick(5000, at(12));
  const ob = world.observe(p.id);
  const all = JSON.stringify(ob);
  ok(/石/.test(all) || /炎/.test(all) || /禾/.test(all) || /溪/.test(all), '观察里点出了在场族人的名字', all.slice(0, 160));
  ok(/石/.test(all) && /炎/.test(all) && /禾/.test(all) && /溪/.test(all),
    '★四个人**都被看见**（含靠洞口那个"学全了"的，别被距离判据漏掉）', all.slice(0, 200));
  ok(/听|学|教|做|晾|等开讲/.test(all), '并且说了他们在**干什么**（不是只报"有人"）');
  ok(!/\d+\s*人/.test(all), '不报人数（铁律 1：叙事不出数）');
}

console.log(`\n== _verify_demo_cast: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
