'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _nFs = require('fs');
const _nOs = require('os');
const _nPath = require('path');
const SANDBOX = _nFs.mkdtempSync(_nPath.join(_nOs.tmpdir(), 'mud-qq-harvest-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _nFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_qq_harvest_close.js —— QQ-9「猎后冬储闭环：第一次收获的落点」
// ---------------------------------------------------------------------------
// 【它防的是什么】取证（docs/42 §五之十）显示：尸体 → 屠宰 → 分肉 → 存窖 四环**全是通的**，
//   一条工艺都没少。真正断的是两处：
//     ① 新手走到这一步没有人告诉他往哪儿走（tutorial.js 对 存窖/冻窖/拖架/肉干/屠宰 **零命中**）；
//     ② 保存工艺挂了 eraGate:2，而文明阶段恒为 1 且不自动翻档 ⇒ 现网永远开不了。
// 【它钉什么】
//   ① 「下一步」是**一个**入口，围猎有得可指时说围猎、收了猎才说肉往哪儿存（领域分流，不许互相挤掉）；
//   ② 猎后那一支**随事实变化**（五种情形五句话，不是写死的漂亮话）；
//   ③ 双档齐全（member 给"该干什么"、scout 给"你看见了什么"）；
//   ④ 只读（铁律 8：连问两次状态不变）；
//   ⑤ 洞内堆放点存鲜肉要说破"存不住"（QQ-9-C，**数值一个没动**）；
//   ⑥ 保存工艺的 eraGate 已降到可用（QQ-9-A）。
//
// 【本验证器的纪律】凡是"造事实"的调用，半径与生产常量**同源化**，并加前置断言
//   "确实造出来了（造不出 ⇒ 下面的是假绿）" —— QQ-7 两条假绿的教训。

const world = require('../world');
const carcass = require('../carcass');
const larder = require('../larder');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

// —— 沙箱玩家 ——
const P = world.enterWorld({ emit() {} }, { name: '收', role: 'member' });
const p = world.state.players.get(P.player.id);
p.life.fatigue = 0;

const run = () => world.nextStepCmd(p.id);
const allText = (r) => ((r && r.lines) ? r.lines.join('\n') : '') + (r && r.error ? r.error : '');
// 取证半径须与 world.js 的 NEXTSTEP_HARVEST_PX 同值，否则测的是"另一个指令"
const HARVEST_TEST_PX = 40;

// —— 造事实的四个开关 ——
const HX = 500, HY = 500;              // 玩家站的地方
function moveTo(x, y) { p.x = x; p.y = y; }
function reset() {
  carcass.state.carcasses.length = 0;
  larder.state.stores.length = 0;
  p.inventory = [];
  p.craft = null;
  p.huntRole = null;
  p.x = HX; p.y = HY;
}
const giveMeat = (n) => { p.inventory.push({ type: 'food', kind: 'meat', label: '兽肉', portions: n, storedAt: Date.now() }); };
const addCarcass = (dx, dy, portions) => {
  const c = carcass.spawn({ kind: 'mammoth', x: HX + dx, y: HY + dy, portions: portions || 30 });
  c.desc = '一头倒毙的巨象';
  return c;
};
const addStore = (kind, dx, dy) => {
  const s = kind === 'cache'
    ? larder.registerCache('qq9_cache', HX + dx, HY + dy, '冻窖')
    : larder.ensureStore({ id: 'qq9_pile', kind: 'ground', name: '洞内堆放点', x: HX + dx, y: HY + dy });
  return s;
};

// ======================================================================
section('1. 领域分流：「下一步」是一个入口，围猎仍归围猎');
// ======================================================================
{
  reset();
  // 1.1 手上什么都没有 ⇒ 不该硬答猎后的话，得落回围猎那一支（否则就是抢话）
  const empty = run();
  ok('无坑无象无肉无尸：仍答围猎（不抢话）', /队伍|陷坑/.test(allText(empty)), allText(empty).slice(0, 80));

  // 1.2 手里有肉 ⇒ 该答"往哪儿存"
  reset();
  giveMeat(6);
  const withMeat = run();
  ok('★ 皮囊里有鲜肉 ⇒ 改答猎后（说 晾肉/冻窖/堆放点）', /晾肉|冻窖|堆放点/.test(allText(withMeat)),
    allText(withMeat).slice(0, 100));

  // 1.3 围猎现场还有事 ⇒ 围猎优先，不许被猎后挤掉
  reset();
  giveMeat(6);
  addCarcass(3, 3);
  const both = run();      // 近旁有尸体 + 有肉
  ok('★ 近旁有尸体 + 皮囊有肉 ⇒ 说了结它（屠宰优先于"存哪去"）', /屠宰/.test(allText(both)),
    allText(both).slice(0, 100));
  ok('  且仍带一句观测（双档没丢）', /观测/.test(allText(both)));
}

// ======================================================================
section('2. ★ 猎后那一支随事实变化（五种情形五句话）');
// ======================================================================
{
  const cases = [
    ['手上活没完（加工中）', () => { p.craft = { type: 'air_dry', startedAt: Date.now() }; }],
    ['近旁有尸体没收拾', () => { addCarcass(5, 5); }],
    ['有肉 + 冻窖在手边', () => { giveMeat(6); addStore('cache', 4, 4); }],
    ['有肉 + 只有一个洞内堆放点', () => { giveMeat(6); addStore('ground', 4, 4); }],
    ['有肉 + 附近什么都没有', () => { giveMeat(6); }]
  ];
  const texts = [];
  for (const [name, setup] of cases) {
    reset();
    setup();
    const r = run();
    const t = allText(r);
    texts.push(t);
    ok(`情形「${name}」⇒ 给得出一句下一步`, !!r && r.ok === true && t.length > 0, t.slice(0, 90));
  }
  // 造假绿哨兵：上方若退化成一句，这三条会红
  ok('★ 五种情形五种说法（互为不同，防"写死的漂亮话"）',
    new Set(texts).size === cases.length, '唯一值 ' + new Set(texts).size + '/' + cases.length);

  // 前置断言：造的事都造出来了（否则上面五条是假绿）
  reset(); giveMeat(6); addStore('cache', 4, 4);
  ok('★ 取证半径与 world.js 的 NEXTSTEP_HARVEST_PX 同值（防尺子漂移）', HARVEST_TEST_PX === 40);
  ok('★ 沙箱里确实造得出冻窖（造不出 ⇒ 上面几条是假绿）',
    larder.nearby(p.x, p.y, HARVEST_TEST_PX).some(s => s.kind === 'cache'));
  reset(); addCarcass(5, 5);
  const made = carcass.nearbyWithMeat(p.x, p.y, HARVEST_TEST_PX).length > 0;
  ok('★ 沙箱里确实造得出"手边的尸体"（造不出 ⇒ 上面几条是假绿）', made);
}

// ======================================================================
section('3. 双档：member 说"该干什么"，scout 说"你看见了什么"');
// ======================================================================
{
  reset(); giveMeat(6); addStore('ground', 4, 4);
  const m = run();
  p.role = 'scout';
  const s = run();
  p.role = 'member';
  ok('member 见到"该干什么"那句', /堆放点|晾肉|冻窖|恒温/.test(allText(m)), allText(m).slice(0, 100));
  ok('scout 见到"观测"那句且含原始现象', /观测/.test(allText(s)) && /潮|黏|阴凉|不发光|角落/.test(allText(s)),
    allText(s).slice(0, 100));
  ok('★ 两档说的不是同一句（口径没打架）', allText(m) !== allText(s));
  ok('两档都无裸数（无阿拉伯数字）', !/[0-9]/.test(allText(m)) && !/[0-9]/.test(allText(s)),
    (allText(m) + allText(s)).match(/.{0,20}[0-9].{0,20}/)?.[0]);
}

// ======================================================================
section('4. 铁律 8：只读，不改状态');
// ======================================================================
{
  reset();
  giveMeat(6); addStore('ground', 4, 4); addCarcass(6, 6);
  const snap = () => JSON.stringify({
    x: p.x, y: p.y, role: p.role, huntRole: p.huntRole,
    fatigue: p.life.fatigue, health: p.life.health,
    meat: (p.inventory || []).reduce((s, i) => s + (i.portions || 0), 0),
    craft: p.craft ? p.craft.type : null,
    carcasses: carcass.state.carcasses.length,
    stores: larder.state.stores.length
  });
  const before = snap();
  run(); run();
  ok('★ 连问两次之后：位置/分工/体力/健康/皮囊/在手活/尸体数/储藏点数**全部未变**',
    snap() === before, before + '\n     → ' + snap());
}

// ======================================================================
section('5. QQ-9-C：洞内堆放点存鲜肉要说破"存不住"（数值没动，只加呈现）');
// ======================================================================
{
  // ⚠️ 走**玩家真实指令路径**（world.command → 分派表 → worldHide），不走工厂函数：
  //   worldHide 是 `createWorldHide(deps)` 工厂，直接 require 拿到的是函数、不是接口；
  //   绕过分派表断言，就是本项目最贵的缺陷类"写了没接线"的温床。
  // 5.1 存入：member 档
  reset(); addStore('ground', 0, 0); giveMeat(6);
  let r = world.command(p.id, '存窖');
  ok('存窖（member）：说清"这地方恒温/要挖冻窖或晾干"', r && r.ok && /恒温|冻窖|晾成肉干/.test(allText(r)),
    allText(r).slice(0, 140));

  // 5.2 存入：scout 档
  reset(); addStore('ground', 0, 0); giveMeat(6);
  p.role = 'scout';
  const rs = world.command(p.id, '存窖');
  p.role = 'member';
  ok('存窖（scout）：报原始现象（潮气 / 发黏）', rs && rs.ok && /潮|黏/.test(allText(rs)), allText(rs).slice(0, 140));
  ok('★ 存窖双档不是同一句（口径没打架）', allText(rs) !== allText(r), allText(rs).slice(0, 80));

  // 5.3 查看堆放点：也得说（存的时候说过，看的时候不说等于没说）
  reset(); addStore('ground', 0, 0);
  r = world.command(p.id, '查看粮仓');
  ok('查看堆放点：同样说破"存不住鲜肉"', r && r.ok && /恒温|冻窖|晾成肉干/.test(allText(r)), allText(r).slice(0, 140));

  // 5.4 冻窖不该被塞进这条提示（它靠气温，是过冬的正解）
  reset(); addStore('cache', 0, 0);
  r = world.command(p.id, '查看粮仓');
  ok('冻窖（cache）：不套用"恒温存不住"这句', !(r && r.ok && /恒温/.test(allText(r))), allText(r).slice(0, 140));

  // 5.5 ★ 纪律：数值一个没动（改了这条会红 —— 洞内恒温是设计，不是欠债）
  const lsrc = _nFs.readFileSync(_nPath.resolve(__dirname, '../larder.js'), 'utf8');
  ok('★ larder.js 的 CAVE_TEMP_C 仍是 2（本轮**只加呈现，没动数值**）', /const CAVE_TEMP_C = 2;/.test(lsrc));
  // 存窖时的温度判据（下面 §5 六条全绿的前提）没被本轮挪动
  ok('  冻窖仍取环境气温、堆放点仍取恒温（storeTempC 语义没变）',
    /function storeTempC[\s\S]{0,200}ambientTempC/.test(lsrc) && /return CAVE_TEMP_C;/.test(lsrc));
  // ⚠️ 防"写了没接线"：提示函数必须真的被存/看两个入口调用，否则玩家照样看不到
  const hsrc = _nFs.readFileSync(_nPath.resolve(__dirname, '../worldHide.js'), 'utf8');
  ok('  ★ worldHide.js 里有 larderKeepAdvice 这个提示', /function larderKeepAdvice/.test(hsrc));
  ok('  ★ 存窖入口调用了它（不调用 ⇒ 玩家永远看不到这句）',
    /function storeToLarderCmd[\s\S]{0,4000}?larderKeepAdvice\(/.test(hsrc));
  ok('  ★ 盘点入口也调用了它（只看不存的人也该知道）',
    /function inspectLarderCmd[\s\S]{0,2000}?larderKeepAdvice\(/.test(hsrc));
}

// ======================================================================
section('6. QQ-9-A：保存工艺的 eraGate 已降到可用');
// ======================================================================
{
  const wsrc = _nFs.readFileSync(_nPath.resolve(__dirname, '../world.js'), 'utf8');
  ok('★ 火制肉干 eraGate 降到 1（挂 2 等于现网永远开不了）',
    /eraGate: 1,/.test(wsrc) || /eraGate:\s*1,/.test(wsrc), '没找到 eraGate: 1');
  // 反向钉：旧口径（eraGate: 2）不许再出现在任何一条保存工艺上
  ok('  两条保存工艺都不再是 eraGate: 2', !/dried_meat[\s\S]{0,600}?eraGate: 2/.test(wsrc) &&
    !/air_dry[\s\S]{0,900}?eraGate: 2/.test(wsrc));
  ok('  config.civilization 段留了"阶段性/暂时"的备注（作者定案要留口子做混合模式）',
    /暂时/.test(wsrc) || /暂时/.test(_nFs.readFileSync(_nPath.resolve(__dirname, '../config.js'), 'utf8')));
}

// ======================================================================
section('7. 接线：分派 + HELP + 导出面');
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
  ok('★ 取证半径与生产的 NEXTSTEP_HARVEST_PX 同值（防尺子漂移）',
    /const NEXTSTEP_HARVEST_PX = 40;/.test(wsrc) && HARVEST_TEST_PX === 40, 'test=' + HARVEST_TEST_PX);
  const exp = wsrc.match(/module\.exports\s*=\s*\{[\s\S]*\}/);
  ok('★ world 的导出面里有 nextStepCmd（漏了 ⇒ 点了就 TypeError）', !!exp && /nextStepCmd/.test(exp[0]));
}

console.log(`\n====== QQ-9 猎后冬储闭环验证: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exit(fail === 0 ? 0 : 1);
