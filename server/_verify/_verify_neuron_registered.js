'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _rFs = require('fs');
const _rOs = require('os');
const _rPath = require('path');
const SANDBOX = _rFs.mkdtempSync(_rPath.join(_rOs.tmpdir(), 'mud-qq-reg-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _rFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_neuron_registered.js —— 「写了没接线」的**第三层：生产注册层**
// ---------------------------------------------------------------------------
// 【前两层是什么】
//   `_verify_qq_neuron_wiring.js` 盯的是「出口线」（firing 后有没有地方接）与
//   「喂线键」（用到的键在这条 feeder 上有没有喂）。
//   本文件盯的是更靠前的一层：**这条 kind 到底有没有被生产代码建出来**。
//   一个 kind 就算出口通、喂线足，只要没人调它的工厂函数，它就是恒静息的 ——
//   注册位占着、blurb 挂在名单里，看着像能玩，实际从没响过。
//
// 【为什么值得单独一层（2026-09-26 取证）】
//   全 39 个 kind 逐个查生产调用点，只有 6 个 `battle_*` 没有 ——
//   而它们**从未被生产代码调用过**（core.js 里的工厂函数写得整整齐齐，就是没人调）。
//   这不是 bug：对抗层（交战窗口/恶名/战果结算）整体仍停在纸面，死因管理也整体关闭，
//   现在接线只会得到一组"喂什么都不会响"的死神经元，比显式 dormant 更糟。
//   问题在于此前这件事**只写在 schemes.js 的注释里** —— 注释不是契约：
//   既拦不住手滑去接，也证不了它确实没接。于是本文件把它钉成双向契约。
//
// 【双向契约（漏哪一边都要红）】
//   ① 有生产调用点的 kind ⇒ registry 不许标 dormant
//      —— 否则有人接了线却忘了改台账，神经元悄悄活过来，绿洲变死水没人知道。★ 这条最关键
//   ② 无生产调用点的 kind ⇒ registry 必须标 dormant
//      —— 否则是新的漏接线（新增 kind 忘了接，或既有接线被误删）
const audit = require('../../tools/qq_neuron_wiring_audit');
const { SCHEMES, registry } = audit;
const coreSrc = _rFs.readFileSync(_rPath.resolve(__dirname, '../neuron/core.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

// ---------------------------------------------------------------------------
// 生产调用点取证：core.js 里 `function makeXxxNeuron(...)` 的调用形态。
//   定义行形如 `function makeBattleScoutNeuron(unitId, …)` —— 前置 `function ` ⇒ 用 lookbehind 排除。
//   调用行形如 `makeBattleScoutNeuron(shelterId)` —— 这才是"有生产调用点"。
//   扫描范围排除 `_verify/`（测试自己造实例不算接线）与 core.js 自身（那里是工厂定义）。
const SRC_FILES = [];
(function walk(d) {
  for (const e of _rFs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.data') continue;
    const p = _rPath.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) SRC_FILES.push(p);
  }
})(_rPath.resolve(__dirname, '..'));

// kind → core.js 里的工厂函数名
const FACTORY = {};
{
  const re = /^function\s+(make\w*Neuron)\([^)]*\)\s*\{[\s\S]*?makeNeuronFromScheme\(\s*'([\w]+)'/gm;
  for (const one of coreSrc.match(re) || []) {
    FACTORY[one.match(/makeNeuronFromScheme\(\s*'([\w]+)'/)[1]] = one.match(/^function\s+(\w+)/)[1];
  }
}

const callPoint = {};   // kind → [生产文件…]
for (const kind of Object.keys(SCHEMES)) {
  const fn = FACTORY[kind];
  if (!fn) { callPoint[kind] = []; continue; }
  const re = new RegExp('(?<!function\\s)\\b' + fn + '\\s*\\(');
  const hit = [];
  for (const f of SRC_FILES) {
    const rel = _rPath.relative(_rPath.resolve(__dirname, '..'), f).replace(/\\/g, '/');
    if (/^_verify\//.test(rel) || /(^|\/)core\.js$/.test(rel)) continue;
    if (re.test(_rFs.readFileSync(f, 'utf8'))) hit.push(rel);
  }
  callPoint[kind] = hit;
}

const hasCall = (k) => callPoint[k].length > 0;
// ⚠️ listKinds() 返回的是**键名数组**，不是 kind→条目 的映射 —— 条目要按 metaOf 另取（已踩）。
const metaOf = (k) => registry.metaOf(k) || {};
const DORMANT = new Set(
  Object.keys(SCHEMES).filter((k) => metaOf(k).dormant === true)
);

// ======================================================================
section('1. 台账覆盖：每个 kind 都被登记过（漏登记说明新 kind 没走完流程）');
// ======================================================================
{
  const all = Object.keys(SCHEMES);
  const noEntry = all.filter((k) => !metaOf(k).family);
  ok(`SCHEMES 的 ${all.length} 个 kind 全在 registry 有条目`, noEntry.length === 0, noEntry.join(', '));
  ok('FACTORY 表覆盖每个 kind（缺工厂 ⇒ 无从接线）',
    all.every((k) => FACTORY[k]), all.filter((k) => !FACTORY[k]).join(', '));
}

// ======================================================================
section('2. 双向契约：dormant ⇔ 无生产调用点');
// ======================================================================
{
  // ① 接了线的不许还标 dormant ★ 最关键：防"悄悄活过来"
  const wrongLive = [...DORMANT].filter((k) => hasCall(k));
  ok('★ 标了 dormant 的 kind 确实没有生产调用点（接了线就回来改台账）',
    wrongLive.length === 0, wrongLive.map((k) => `${k} ← ${callPoint[k].join(',')}`).join(' ; '));

  // ② 没接线的必须标 dormant —— 新增 kind 忘了接 ⇒ 这里红
  const ghost = Object.keys(SCHEMES).filter((k) => !hasCall(k) && !DORMANT.has(k));
  ok('★ 没有生产调用点的 kind 全部标了 dormant（防新的漏接线）',
    ghost.length === 0, ghost.join(', '));

  // 比例哨兵：漂移的方向从来不是"多接一条"，而是"悄悄多标几条 dormant 来躲接线"。
  //   ⚠️ 这条不是凑数 —— 本项目已经有过"白名单越加越长"的教训（另一份验证器里就有，
  //      白名单最后成了遮羞布）。dormant 台账同样会漂移，所以这里设一道闸。
  const live = Object.keys(SCHEMES).filter(hasCall);
  const ratio = DORMANT.size / Math.max(1, Object.keys(SCHEMES).length);
  ok(`dormant 占比 ${(ratio * 100).toFixed(0)}%（${DORMANT.size}/${Object.keys(SCHEMES).length}）≤ 20% —— 超了说明有人在拿 dormant 躲接线`,
    ratio <= 0.2, `live ${live.length} 条 / dormant ${DORMANT.size} 条`);
}

// ======================================================================
section('3. 已知 dormant 族的现状（battle_* · 对抗层未落地，整族有意冻结）');
// ======================================================================
{
  const BATTLE = Object.keys(SCHEMES).filter((k) => /^battle_/.test(k));
  ok(`战斗族确实是那 6 条（${BATTLE.length} 条）`, BATTLE.length === 6, BATTLE.join(', '));
  ok('战斗族整族都标了 dormant', BATTLE.every((k) => DORMANT.has(k)),
    BATTLE.filter((k) => !DORMANT.has(k)).join(', '));
  ok('战斗族整族都无生产调用点（对抗层仍停在纸面，接线 = 造死神经元）',
    BATTLE.every((k) => !hasCall(k)), BATTLE.filter(hasCall).join(', '));
  ok('战斗族整族 eraGate:2（旧石器部落脑子里没有"有组织地打另一群人"）',
    BATTLE.every((k) => (SCHEMES[k] || {}).eraGate === 2),
    BATTLE.filter((k) => (SCHEMES[k] || {}).eraGate !== 2).join(', '));

  // 其余 33 条必须都活着 —— 这是"防复发"的主断言
  const others = Object.keys(SCHEMES).filter((k) => !/^battle_/.test(k));
  const dead = others.filter((k) => !hasCall(k));
  ok(`非战斗族 ${others.length} 条全部有生产调用点（漏一条就是新的漏接线）`,
    dead.length === 0, dead.join(', '));
}

// ======================================================================
section('4. 接线台账的可读性：dormant 得说清为什么冻着');
// ======================================================================
{
  const noReason = [...DORMANT].filter((k) => !metaOf(k).dormantReason);
  ok(`dormant 的 ${DORMANT.size} 条都写了 dormantReason（纯标记没解释 = 过不久就没人敢碰）`,
    noReason.length === 0, noReason.join(', '));
}

console.log(`\n====== 神经元生产注册台账验证: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exit(fail === 0 ? 0 : 1);
