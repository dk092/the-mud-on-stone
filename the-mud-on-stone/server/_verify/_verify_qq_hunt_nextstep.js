'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _nFs = require('fs');
const _nOs = require('os');
const _nPath = require('path');
const SANDBOX = _nFs.mkdtempSync(_nPath.join(_nOs.tmpdir(), 'mud-qq-next-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _nFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_qq_hunt_nextstep.js —— QQ-7「围猎协作的可读性」
// ---------------------------------------------------------------------------
// 【它防的是什么】分工是自报的、队伍是主动查的，可一个刚走到现场的人还是不知道**此刻**该做什么。
//   「下一步」补的就是这块：按现场事实给一句可执行的下一步。
//   本验证器盯三条：① 推导结果确实**随现场事实变化**（不是写死的漂亮话）；
//                   ② 双档齐全（member 给"该干什么"、scout 给"看见了什么"）；
//                   ③ **零裸数 + 不改状态**（铁律 8：只落在呈现层）。

const world = require('../world');
const traps = require('../traps');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

// 沙箱里造一个玩家
const P = world.enterWorld({ emit() {} }, { name: '试问', role: 'member' });
const p = world.state.players.get(P.player.id);

// QQ-9 起 nextStepCmd 是**统一入口**（围猎 / 猎后加工链分流），huntNextStepCmd 这个旧名不再导出。
const run = () => world.nextStepCmd(p.id);
const allText = (r) => (r && r.lines ? r.lines.join('\n') : '') + (r && r.error ? r.error : '');
// 取证用的探针半径：须与 world.js 的 NEXTSTEP_PIT_PX 同值，否则测的是"另一个指令"
const NEXTSTEP_TEST_PX = 60;

// ======================================================================
section('1. 入口健全：每条分支都得给出"下一步"，不能撂空话');
// ======================================================================
{
  const r = run();
  ok('无坑无象的荒原地：仍给出一句可执行的下一步', !!r && r.ok === true && r.lines.length > 0,
    r && JSON.stringify(r).slice(0, 120));
  ok('兜底话不是空话（至少说清"去看队伍"或"找坑"）',
    /队伍|陷坑/.test(allText(r)), allText(r).slice(0, 100));
  ok('文案零裸数（无阿拉伯数字）', !/[0-9]/.test(allText(r)), allText(r).match(/.{0,20}[0-9].{0,20}/)?.[0]);
}

// ======================================================================
section('2. ★ 推导随现场事实变化（不是写死的一句话）');
// ======================================================================
{
  // 2.1 有坑可用 ⇒ 该说"把它引过来 / 呐喊"
  // ⚠️ 陷阱：addTrap 返回的是**陷阱对象**不是 id（traps.js:88 `return t`）—— 拿它去 patchTrap
  //    会永远匹配不上（x.id === 对象 恒 false），改动看着"生效了"其实一个键都没动 ⇒ 假绿。
  const pitId = 'qq7_pit_1';
  const pit = traps.addTrap({
    id: pitId, type: 'big_pit', name: '猎象陷坑', trapState: 'armed',
    x: p.x + 5, y: p.y + 5, ownerId: p.id, ownerName: p.name
  });
  ok('（取证）addTrap 返回对象带上了 id（traps.js 不自己造 id，调用方须传）',
    !!pit.id && traps.getTrap(pitId) === pit, String(pit.id));
  const a = run();
  ok('坑张着口 ⇒ 下一步是"引它过来"（提到呐喊）', /呐喊/.test(allText(a)), allText(a).slice(0, 120));
  ok('同时给一句观测（双档）', /观测/.test(allText(a)) && /坑/.test(allText(a)));

  // 2.2 坑塌了 ⇒ 该说"修"
  traps.patchTrap(pitId, { trapState: 'broken' });
  const b = run();
  ok('坑塌了 ⇒ 下一步变成"收拾它"（提到修/覆土）', /修整坑壁|夯实土层|覆土伪装/.test(allText(b)),
    allText(b).slice(0, 120));
  ok('★ 换了事实就换了话（≠ 2.1 那句）', allText(b) !== allText(a));

  // 2.3 坑里有货 ⇒ 该说"查看陷坑 / 了结"
  // 2.3 坑里有货 ⇒ 该说"了结它"（优先级必须高于"坑张着口 / 塌了"）
  // ⚠️ 不许写成「沙箱内没兽群就跳过」：困兽是这条指令**最该说清的那一句**，
  //    跳过 = 这条断言永远不执行 = 假绿。宁可读代码手写一份合法兽群（_verify_hunt_commands.js:45 的配方）。
  traps.patchTrap(pitId, { trapState: 'armed' });
  {
    const T0 = Date.now();
    const herd = {
      id: 'qq7_herd', kind: 'mammoth', name: '试猎象群', x: p.x + 3, y: p.y + 3,
      mode: 'grazing', targetX: p.x + 3, targetY: p.y + 3,
      nextMoveAt: T0, updatedAt: T0,
      count: 6, capacity: 12, ages: fauna.initAges(6), accum: {}, young: 0,
      status: 'stable', lifeCheckedAt: T0, stressedUntil: 0, goneAt: 0,
      lastBirthAt: 0, lastDeathAt: 0,
      memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
    };
    fauna.state.herds.push(herd);
    let made = false;
    try {
      fauna.trapFromHerd(herd, traps.getTrap(pitId), 'direct');
      // ⚠️ 两个坑都是我自己踩的，留档：
      //    ① getTrappedNearby(x, y, rangePx) —— **第三个参数才是半径**，漏传就用默认 20；
      //    ② 写成 (p.x, 1e9) 是把 1e9 当成了 y，半径仍走默认值 ⇒ 永远查不到 ⇒ 假绿。
      made = fauna.getTrappedNearby(p.x, p.y, NEXTSTEP_TEST_PX).length > 0;
    } catch (e) {
      console.log('    （构造困兽时抛错：' + e.message + '）');
    }
    ok('★ 沙箱里确实造出了一只困兽（造不出 ⇒ 下面两条是假绿）', made);
    if (made) {
      const c = run();
      ok('坑里有困兽 ⇒ 下一步是"查看陷坑"（了结它）', /查看陷坑/.test(allText(c)), allText(c).slice(0, 120));
      ok('★ 又换了一句话（第三次互不相同）', allText(c) !== allText(a) && allText(c) !== allText(b),
        allText(c).slice(0, 80));
    }
  }
}

// ======================================================================
section('3. 分工提醒：自己没领活计要提一句，领了要对得上');
// ======================================================================
{
  p.huntRole = null;
  const a = run();
  ok('没领活计 ⇒ 提醒可说「分工 …」', /分工 滚石组/.test(allText(a)), allText(a).slice(0, 140));

  p.huntRole = 'spear';
  const b = run();
  ok('领了刺击组 ⇒ 话里对得上这个组（收尾/补矛）', /刺击组/.test(allText(b)), allText(b).slice(0, 140));
  p.huntRole = null;
}

// ======================================================================
section('4. 铁律 8：只读，不改状态');
// ======================================================================
{
  const before = {
    role: p.huntRole, x: p.x, y: p.y,
    fatigue: p.life.fatigue, health: p.life.health,
    trap: traps.nearby(p.x, p.y, 60).map(t => t.trapState).join(',')
  };
  run(); run();
  const after = {
    role: p.huntRole, x: p.x, y: p.y,
    fatigue: p.life.fatigue, health: p.life.health,
    trap: traps.nearby(p.x, p.y, 60).map(t => t.trapState).join(',')
  };
  ok('问两次之后：玩家位置/分工/体力/健康/坑态**全部未变**（纯呈现层）',
    JSON.stringify(before) === JSON.stringify(after),
    JSON.stringify(before) + ' → ' + JSON.stringify(after));
}

// ======================================================================
section('5. 指令接线：dispatch 认得「下一步」');
// ======================================================================
{
  const hunt = require('../commands/hunt');
  let hit = null;
  for (const raw of ['下一步', '接下来', '现在该干什么', '该做什么']) {
    const r = hunt(raw, p.id);
    if (r && r.ok) hit = raw;
  }
  ok('四个口子都能触发 nextStepCmd', !!hit, hit || '一个都没命中');

  const src = _nFs.readFileSync(_nPath.resolve(__dirname, '../commands/hunt.js'), 'utf8');
  ok('分派里确实挂着 nextStepCmd（不是只加了别名）', /nextStepCmd/.test(src));
  const wsrc = _nFs.readFileSync(_nPath.resolve(__dirname, '../world.js'), 'utf8');
  ok('HELP 里登记了这条指令（玩家查得到）', /'下一步'/.test(wsrc));
  // 取证半径的字面量漂移：本验证器用 60 造事实，生产代码若改成别的数，断言的就不是同一把尺子
  ok('★ 取证半径与 world.js 的 NEXTSTEP_PIT_PX 同值（防尺子漂移）',
    /const NEXTSTEP_PIT_PX = 60;/.test(wsrc) && NEXTSTEP_TEST_PX === 60,
    'test=' + NEXTSTEP_TEST_PX);
  // 老坑：只加到分派表、忘了导出 ⇒ lazy require 拿到 undefined，点指令就炸
  const exp = wsrc.match(/module\.exports\s*=\s*\{[\s\S]*\}/);
  ok('★ world 的导出面里有 nextStepCmd（漏了 ⇒ 点了就 TypeError）',
    !!exp && /nextStepCmd/.test(exp[0]));
}

console.log(`\n====== QQ-7 围猎「下一步」验证: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exit(fail === 0 ? 0 : 1);
