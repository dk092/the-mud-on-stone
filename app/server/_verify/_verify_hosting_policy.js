'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_hosting_policy.js —— 三档托管策略（config.hosting.policy）
//   protect 离线免疫（旧基线）/ sustain 粮尽真死（当前默认）/ harsh 离线与在线同权
//   这一条把"下线逃避"从"免费保命"改成"要吃饭"——是本阶段最关键的一次规则级改动。
const world = require('../world');
const life = require('../life');
const larder = require('../larder');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_hosting_policy ==');
world.init();

const H = CONFIG.config.hosting;
const ORIGINAL_POLICY = H.policy;

// 【v0.7.21 用户定案】"游戏初期不设置公共粮仓" ⇒ `world.init()` 之后**一处储藏点都不该有**。
//   这是世界层的那一半断言（模块层那一半在 `_verify_larder.js` §0）。
ok('world.init() 之后一处储藏点都没有（系统不发仓）', larder.list().length === 0,
  'stores=' + JSON.stringify(larder.list().map(s => s.id)));

// 仓不再预置 ⇒ 本文件自己造一摊（`kind:'ground'`，语义与"洞里的堆放点"一致）。
//   `takeForNearest` 不设半径上限，故坐标随意；关键是"有人往这儿堆过东西"。
const STORE = larder.ensureStore({
  id: 'pile_verify_hosting', kind: 'ground', name: '验证洞·堆放点', x: 300, y: 300
});
/** 把这摊重置成 n 份鲜肉（返回重置后的用量），供各档复用 */
function fillStore(n) {
  STORE.items = [{ kind: 'meat', portions: n, storedAt: Date.now() }];
  return larder.usedCapacity(STORE);
}

/** 造一个离线角色放进世界（绕过 enterWorld，直接构造最小可用对象） */
function makeOffline(id, x = 300, y = 300) {
  const p = {
    id, name: id, role: 'scout', x, y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [], task: null, building: null, craft: null, carveAt: 0,
    online: false, socket: null, offlineSince: Date.now(), offlineSnapshot: null,
    caretaker: null, pendingConfirm: null, pendingNotices: [], tutorial: null,
    createdAt: Date.now(), lastSeen: Date.now()
  };
  world.state.players.clear();     // 只留本场景的角色，保证断言不被干扰
  world.state.players.set(id, p);
  return p;
}

/**
 * 逐小时推进（模拟真实主循环）：真实时间在测试里不流动，故手工把 lastTick 拨回 1 小时。
 * @returns {number} 第几小时死的；没死返回 -1
 */
function simulate(p, days) {
  const steps = days * 24;
  for (let i = 0; i < steps; i++) {
    p.life.lastTick = Date.now() - 3600 * 1000;
    world.tickLife();
    if (p.life.dead) return i;
  }
  return -1;
}

// ─────────────────────────────────────────────────────────────
// A) protect：离线免疫——没有一粒存粮，10 天照样活着
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'protect';
  const p = makeOffline('p_protect');
  const died = simulate(p, 10);
  ok('protect：空粮仓离线 10 天 → 活着', died === -1 && !p.life.dead);
  ok('protect：饥饿被托底（≥50）', p.life.hunger >= 50, 'hunger=' + p.life.hunger.toFixed(1));
  ok('protect：健康不降反升', p.life.health > 90, 'health=' + p.life.health.toFixed(1));
}

// ─────────────────────────────────────────────────────────────
// B) sustain（默认）：空粮仓 → 真会饿死
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'sustain';
  const p = makeOffline('p_sustain_empty');
  const died = simulate(p, 12);
  ok('sustain：空粮仓离线 → 真死（下线不再免费）', p.life.dead === true, 'diedAtHour=' + died);
  ok('sustain：死因是饥饿（starvation）', p.life.deathCause === 'starvation', 'cause=' + p.life.deathCause);
  ok('sustain：死得不算太快（给了几天的缓冲）', died > 24, 'diedAtHour=' + died);
}

// ─────────────────────────────────────────────────────────────
// C) sustain + 有存粮 → 族人代食，活得下来（且真的在吃仓里的粮）
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'sustain';
  const p = makeOffline('p_sustain_fed', 300, 300);
  const before = fillStore(200);                    // 就在他"躺"的地方那摊上放 200 份熟肉
  const died = simulate(p, 10);
  const after = larder.usedCapacity(STORE);
  ok('sustain：仓有粮 → 活过 10 天', died === -1 && !p.life.dead, 'diedAtHour=' + died);
  ok('sustain：确实从粮仓里取了粮（减少了 ≥40 份）', before - after >= 40,
     `before=${before} after=${after} used=${before - after}`);
  ok('sustain：代食留下了"族人张罗过吃食"的痕迹', !!p.life.lastFedByKinAt);
}

// ─────────────────────────────────────────────────────────────
// D) harsh：离线与在线同权——粮仓再满也无人代劳
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'harsh';
  const p = makeOffline('p_harsh', 300, 300);
  const before = fillStore(200);
  const died = simulate(p, 12);
  const after = larder.usedCapacity(STORE);
  ok('harsh：离线 → 真死', p.life.dead === true, 'diedAtHour=' + died);
  ok('harsh：那摊里的肉一份没动（无人代食）', before === after, `before=${before} after=${after}`);
}

// ─────────────────────────────────────────────────────────────
// E) 重启补算：settleOfflineLife 必须**分段**——否则"仓里有粮人却饿死"
//    （这是本轮踩过的真实坑，专门留一条断言防回归）
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'sustain';
  const p = makeOffline('p_restart', 300, 300);
  fillStore(300);
  // 一次补算 5 天（模拟"服务器停了 5 天"）
  world.settleOfflineLife(p, 5 * 24 * 3600 * 1000);
  ok('重启补算（sustain，仓中有粮）→ 没饿死', !p.life.dead, 'health=' + p.life.health.toFixed(1));
  ok('重启补算分段推进：饥饿值合理（不是 0）', p.life.hunger > 0, 'hunger=' + p.life.hunger.toFixed(1));
  ok('重启补算期间也确实取用了那摊存的粮', larder.usedCapacity(STORE) < 300,
     'left=' + larder.usedCapacity(STORE));

  // 对照：同样 5 天，仓里没粮 → 该走完濒死窗口
  const p2 = makeOffline('p_restart_empty', 300, 300);
  fillStore(0);
  world.settleOfflineLife(p2, 5 * 24 * 3600 * 1000);
  ok('重启补算（sustain，空仓）→ 真死', p2.life.dead === true, 'stage=' + p2.life.stage);
}

// ─────────────────────────────────────────────────────────────
// F) 向后兼容：不传 policy 时 = protect（既有 _verify / 旧调用不受影响）
// ─────────────────────────────────────────────────────────────
{
  const l = life.createLifeState({});
  life.tickLife(l, 3 * 24 * 3600 * 1000, { hosted: true });   // 故意不传 policy
  ok('缺省 policy = protect（旧调用行为不变）', !l.dead && l.hunger >= 50, 'hunger=' + l.hunger.toFixed(1));
}

// ─────────────────────────────────────────────────────────────
// G) ★ 神经元层必须"按人"问托管档位（2026-09-25 修 · 门禁绕过回归）
//    背景：worldTick 曾把 `config.hosting.policy`（**全局标量**）喂给神经元 ctx，
//    于是"引导完成却没学会托付族里"的角色本该 harsh（无人代劳），神经元却照
//    sustain 替他自动清馊食 / 自动添柴 ⇒ 铁律 6 的保护网**静默落空**。
//    验证器之所以没报警：`_verify_neuron_integration` 手搓 ctx 是硬编码 sustain。
// ─────────────────────────────────────────────────────────────
{
  const fs = require('fs');
  const path = require('path');
  const constraints = require('../neuron/constraints');
  const { AXONS } = require('../neuron/axons');
  const skills = require('../skills');

  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  const cSrc = strip(read('neuron/constraints.js'));
  ok('G1 约束外壳不再直读 ctx.hostingPolicy 标量（一律 policyFor 按人判）',
    !/ctx\.hostingPolicy\s*===/.test(cSrc));

  const tSrc = strip(read('worldTick.js'));
  ok('G2 worldTick 从注入里取到 hostingPolicyFor',
    /const \{[\s\S]*?hostingPolicyFor[\s\S]*?\} = deps/.test(tSrc));
  ok('G3 worldTick 把 hostingPolicyFor 放进神经元 ctx', /hostingPolicyFor,/.test(tSrc));

  const wSrc = strip(read('world.js'));
  ok('G4 world.js 把权威判据 hostingPolicyFor 注入 worldTick',
    /require\('\.\/worldTick'\)\(\{[\s\S]*?hostingPolicyFor/.test(wSrc));

  // —— 行为：三种角色各自落到哪一档，且神经元按该档决定是否代劳 ——
  const mkP = (id, tutorial, withSteward) => {
    const p = makeOffline(id, 300, 300);
    p.tutorial = tutorial;
    if (withSteward) skills.grantSkill(p, 'steward');
    return p;
  };
  const ctxReal = () => ({
    world: { state: { players: world.state.players } },
    hostingPolicyFor: world.hostingPolicyFor,
    hostingPolicy: CONFIG.config.hosting.policy,
  });
  const call = p => constraints.handle(AXONS.FOOD_ROT_GUARD, { playerId: p.id }, ctxReal());
  const HARSH_TXT = '得自己记得';   // harsh 分支文案："……得自己记得趁早吃掉或处理掉"

  const pNoSteward = mkP('p_g_nosteward', { finished: true }, false);
  ok('G5 引导完成却没学会托付族里 ⇒ 权威判据 = harsh（无人代劳）',
    world.hostingPolicyFor(pNoSteward) === 'harsh', 'policy=' + world.hostingPolicyFor(pNoSteward));
  const r1 = call(pNoSteward);
  ok('G6 ★ 该角色的坏食念头**不代劳**（走 harsh 只提示分支、无 action）',
    !!r1.notice && r1.notice.includes(HARSH_TXT) && !r1.action, JSON.stringify(r1));

  const pSteward = mkP('p_g_steward', { finished: true }, true);
  ok('G7 学会了托付族里 ⇒ 走运营档位（非 harsh）',
    world.hostingPolicyFor(pSteward) !== 'harsh', 'policy=' + world.hostingPolicyFor(pSteward));
  ok('G8 该角色不被判 harsh ⇒ 不走"自己想办法"分支',
    !(call(pSteward).notice || '').includes(HARSH_TXT));

  const pTut = mkP('p_g_tutorial', { finished: false }, false);
  ok('G9 引导中 ⇒ protect（兜底，不 harsh）',
    world.hostingPolicyFor(pTut) === 'protect', 'policy=' + world.hostingPolicyFor(pTut));

  // —— 回归哨兵：手搓 ctx 只给标量时行为与改动前一致（验证器不因本次修复而失语）——
  const pLegacy = mkP('p_g_legacy', { finished: true }, false);
  const r2 = constraints.handle(AXONS.FOOD_ROT_GUARD, { playerId: pLegacy.id }, {
    world: { state: { players: world.state.players } }, hostingPolicy: 'sustain',
  });
  ok('G10 旧式手搓 ctx（只有标量）⇒ 行为不变（向后兼容）',
    !(r2.notice || '').includes(HARSH_TXT), JSON.stringify(r2));
}

H.policy = ORIGINAL_POLICY;   // 复原，避免影响同进程其他测试
console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
