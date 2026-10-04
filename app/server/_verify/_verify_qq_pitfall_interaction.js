'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _nFs = require('fs');
const _nOs = require('os');
const _nPath = require('path');
const SANDBOX = _nFs.mkdtempSync(_nPath.join(_nOs.tmpdir(), 'mud-qq-pit-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _nFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_qq_pitfall_interaction.js —— QQ-8「落坑巨兽的交互与文本」
// ---------------------------------------------------------------------------
// 【它防的是什么】QQ-8 定的三件事，每件都能被"悄悄改回去"：
//   ① 落坑**不许**全服播报（作者定案：资源认知只来自玩家自己的侦查）→
//      最容易的退化是"又有人把返回值接回 io.emit"，且**副作用必须还在**。
//   ② approachRisk 双档 → 退化成只给 member 那句，或两档一句话。
//   ③ 空坑文案双档 → 退化成不分档那句"不知道是逃了还是已经被拖走了"。
// 另外盯一条：双档必须**同源**（同一次判定、同一个随机分支），
//   否则会出现"member 说安全、scout 却看到它在甩鼻子"的口径打架。

const world = require('../world');
const traps = require('../traps');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

const _read = (p) => _nFs.readFileSync(_nPath.resolve(__dirname, '..', p), 'utf8');

// ======================================================================
section('1. 落坑不再全服播报，但副作用照旧');
// ======================================================================
{
  const idx = _read('index.js');
  ok('★ index.js 里再没有 pitfall 这一路播报', !/type:\s*'pitfall'/.test(idx),
    (idx.match(/.*pitfall.*/g) || []).slice(0, 3).join(' / '));
  ok('★ 也没有把 pitEvents 接回广播', !/pitEvents/.test(idx));
  // 纯删广播、误删副作用的典型事故：checkHerdPitCollisions 一停，落坑就再也不发生了
  ok('★ 60s tick 里仍在调用 checkHerdPitCollisions（副作用没被跟着删掉）',
    /checkHerdPitCollisions\(\);/.test(idx));
  ok('★ 它已被"只取副作用"地调用（不接返回值播报）',
    /try\s*\{\s*world\.checkHerdPitCollisions\(\);\s*\}/.test(idx));

  const wsrc = _read('world.js');
  ok('world 的呐喊返回值里不再挂 pitEvents（有人接回去就会漏红）', !/pitEvents/.test(wsrc));
  const wcq = _read('worldCraftQuery.js');
  ok('滚石路径同样不挂 pitEvents', !/pitEvents/.test(wcq));

  // 契约面还在：这个函数仍返回事件数组（哪天改成返回 void，落坑这条链就没人看得见了）
  traps.addTrap({ id: 'qq8_pit', type: 'big_pit', name: '猎象陷坑', trapState: 'armed',
    x: 3000, y: 3000, ownerId: 'nobody', ownerName: '旁人' });
  let ret = null, threw = null;
  try { ret = world.checkHerdPitCollisions(); } catch (e) { threw = e.message; }
  ok('★ checkHerdPitCollisions 仍返回数组且不抛错（契约没被改坏）',
    !threw && Array.isArray(ret), threw || String(ret));
  traps.removeTrap('qq8_pit');
}

// ======================================================================
section('2. approachRisk 双档：同源、非空、互不相同');
// ======================================================================
{
  const mk = (over) => Object.assign({
    id: 'v1', stage: 'angry', strength: 100, health: 100,
    dead: false, escaped: false, x: 0, y: 0
  }, over || {});
  const life = { health: 100 };
  const lifeCopy = () => Object.assign({}, life);

  // ⚠️ 这条断言的坑：approachRisk 内部有 Math.random，**两次独立调用本就可能落在不同分支**，
  //    拿两次调用去比 safe/damage 必然错位。要验"同源"，得把随机**钉死**再跑：
  const withRandom = (fake, fn) => {
    const orig = Math.random;
    Math.random = () => fake;
    try { return fn(); } finally { Math.random = orig; }
  };
  const pairs = new Set();
  let sawEmptyScout = 0, sawSameText = 0, sawSafeInconsistent = 0, sawBranch = 0;
  for (const stage of ['angry', 'exhausted', 'dying']) {
    for (const fake of [0, 0.999]) {          // 0 = 必中受伤分支；0.999 = 必落安全分支
      const v = mk({ stage });
      const r = withRandom(fake, () => fauna.approachRisk(v, lifeCopy()));
      sawBranch++;
      // 复算代码里的那道判据（faunaTrapped.js approachRisk）：
      //   anger: Math.random() < 0.4 * strength/100；exhausted: < 0.08；dying: 永不
      // ⚠️ 别写 `!(三元)` —— ! 会作用在三元**整体**上，把极性翻反（本行就栽过）。
      const willInjure = stage === 'angry'
        ? fake < 0.4 * (v.strength / 100)
        : (stage === 'exhausted' ? fake < 0.08 : false);
      const wantSafe = !willInjure;
      if (r.safe !== wantSafe) sawSafeInconsistent++;
      if (!r.reasonScout) sawEmptyScout++;
      if (r.reason && r.reasonScout === r.reason) sawSameText++;
      pairs.add(r.safe ? r.reason : r.reason);
    }
  }
  ok('采样覆盖到多个分支（不是恒静息）', sawBranch >= 6, 'samples=' + sawBranch);
  ok('★ reasonScout 从不为空（少了 ⇒ scout 只能读到 member 那句）', sawEmptyScout === 0,
    'empty=' + sawEmptyScout);
  ok('★ 两档文本从不相同（相同 ⇒ 等于没分档）', sawSameText === 0, 'same=' + sawSameText);
  ok('★ safe 与所报案情一致（分支没写反）', sawSafeInconsistent === 0,
    'inconsistent=' + sawSafeInconsistent);
  ok('采样到多条风险文案', pairs.size >= 3, 'distinct=' + pairs.size);

  // 从源码取证：双档字段确实各写各的句子，且写着"别把两档写成一句"
  //   ⚠️ 取证范围要含函数**上方**的 jsdoc —— 那句"同源"就写在那里，只从 function 那行往后切会切掉。
  const fsrc = _read('faunaTrapped.js');
  ok('★ 源码里 reasonScout 与 reason 成对出现（≥ 3 对）',
    (fsrc.match(/reasonScout:/g) || []).length >= 3,
    'count=' + (fsrc.match(/reasonScout:/g) || []).length);
  ok('★ 注释里写明了"同源同一次判定"（防日后各改各的）', /同源同一次判定/.test(fsrc));
}

// ======================================================================
section('3. 两个调用点真的按 role 选档');
// ======================================================================
{
  // 造一头近旁的困兽：checkPitCmd 走 20px 那条分支（world.js:5718）
  const P = world.enterWorld({ emit() {} }, { name: '探坑', role: 'member' });
  const p = world.state.players.get(P.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）
  const T0 = Date.now();
  const herd = {
    id: 'qq8_herd', kind: 'mammoth', name: '试猎象群', x: 5000, y: 5000,
    mode: 'grazing', targetX: 5000, targetY: 5000, nextMoveAt: T0, updatedAt: T0,
    count: 6, capacity: 12, ages: fauna.initAges(6), accum: {}, young: 0,
    status: 'stable', lifeCheckedAt: T0, stressedUntil: 0, goneAt: 0,
    lastBirthAt: 0, lastDeathAt: 0,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
  fauna.state.herds.push(herd);
  const pitId = 'qq8_pit_near';
  traps.addTrap({ id: pitId, type: 'big_pit', name: '猎象陷坑', trapState: 'broken',
    x: p.x + 4, y: p.y + 4, ownerId: p.id, ownerName: p.name });
  fauna.trapFromHerd(herd, traps.getTrap(pitId), 'direct');

  const collect = (role) => {
    p.role = role;
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const r = world.checkPitCmd(p.id);
      const text = (r.lines || []).join('\n') + (r.error || '');
      for (const ln of text.split('\n')) if (ln.trim()) seen.add(ln.trim());
    }
    return seen;
  };
  const memberSeen = collect('member');
  const scoutSeen = collect('scout');

  ok('★ 两个角色都读到话（不是一边沉默一边说话）', memberSeen.size > 0 && scoutSeen.size > 0,
    'm=' + memberSeen.size + ' s=' + scoutSeen.size);
  // 若调用点写死用 risk.reason，两档输出会逐字相同 ⇒ 交集 = 全部 ⇒ 这条必红。
  //   「你受了伤，退了回来。」是两条路径共有的结构句，不参与双档，先剔掉。
  const STRUCTURAL = ['你受了伤，退了回来。'];
  const shared = [...memberSeen].filter(l => scoutSeen.has(l) && !STRUCTURAL.includes(l));
  ok('★ member 与 scout 的风险句**不是同一句**（剔掉共有结构句后交集应为空）', shared.length === 0,
    'shared=' + JSON.stringify(shared.slice(0, 2)));
  ok('★ 两条路径都真的用到了双档字段（源码取证）',
    /reasonScout \|\| risk\.reason/.test(_read('world.js')) &&
    /reasonScout \|\| approachRisk\.reason/.test(_read('world.js')));

  p.role = 'member';
}

// ======================================================================
section('4. 空坑文案：分档，且不再说"不知道是逃了还是已经被拖走"');
// ======================================================================
{
  const P = world.enterWorld({ emit() {} }, { name: '看坑', role: 'member' });
  const p = world.state.players.get(P.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）
  p.marks = { confirmed: [{ id: 'qq8_empty', name: '猎象陷坑', x: p.x + 3, y: p.y + 3 }] };

  const runAs = (role) => {
    p.role = role;
    const r = world.checkPitCmd(p.id);
    // ⚠️ 标题在 r.title 里、不在 r.lines 里 —— 只翻 lines 会以为它被打回了
    return { text: (r.lines || []).join(' '), title: r.title || '' };
  };
  const m = runAs('member');
  const s = runAs('scout');
  const mText = m.text + m.title, sText = s.text + s.title;

  ok('member 走到空坑分支（不是被"没看到陷坑"打回）', /空坑/.test(mText), mText.slice(0, 80));
  ok('★ 空坑文案分档（member/scout 不是同一句）', mText !== sText && !!mText && !!sText);
  ok('★ 不再说"不知道是逃了还是已经被拖走"（玩家亲手了结的那头，他不认得）',
    !/不知道是逃了还是已经被拖走/.test(mText + sText), (mText + sText).slice(0, 100));
  ok('member 档给的是判断（这坑废了 / 还能怎么办）', /废了|填回去|留着/.test(m.text), m.text.slice(0, 120));
  ok('scout 档给的是现场物证（刮痕 / 毛 / 蹄甲）', /刮痕|毛|蹄甲/.test(s.text), s.text.slice(0, 120));
}

// ======================================================================
section('5. 文案纪律：零裸数 + 双档都不带阿拉伯数字');
// ======================================================================
{
  const digitLeak = (t) => (t.match(/[0-9]/g) || []).length;
  ok('本轮新增的四条文案均无阿拉伯数字', digitLeak(
    '它还在狂性子上——这时候凑过去，八成要挨一鼻子。你退了回来。'
    + '坑里空了，壁上留着几道长鼻刮过的深痕。'
    + '坑底有一道新鲜的刮痕，边上散着几撮粗糙的毛和一块带泥的蹄甲。') === 0);

  // 事实记录：_verify_digit_leak 的出口体检**目前不覆盖「查看陷坑」**（2026-09-26 取证），
  //   所以那两处带数字的出行只能靠就近署名兜着 —— 署名一撤，裸数就再没人拦了。
  const wsrc = _read('world.js');
  const around = wsrc.split('\n');
  const idx1 = around.findIndex(l => /逼退状态：象群被惊走/.test(l));
  const idx2 = around.findIndex(l => /已经困了大约/.test(l));
  ok('★ 逼退倒计时那行就近有 digit-ok 署名', idx1 >= 0 && /digit-ok/.test(around[idx1]),
    idx1 >= 0 ? around[idx1] : 'line not found');
  ok('★ 「困了几个时辰」那行就近有 digit-ok 署名', idx2 >= 0 && /digit-ok/.test(around[idx2]),
    idx2 >= 0 ? around[idx2] : 'line not found');
  ok('（取证）_verify_digit_leak 的出口体检确实没覆盖本指令 —— 见文档，别假装它拦得住',
    !/查看陷坑|checkPitCmd/.test(_read('_verify/_verify_digit_leak.js')));
}

console.log(`\n====== QQ-8 落坑巨兽交互验证: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exit(fail === 0 ? 0 : 1);
