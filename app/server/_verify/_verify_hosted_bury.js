'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_hosted_bury.js —— Q1-C2：托管角色自动掩埋（corpse_hygiene 强档动作接线）
// ---------------------------------------------------------------------------
// 背景（2026-09-25 审查发现）：constraints.js 里早就写了
//   `action: () => { if (ctx.world.buryNearbyCarcass) ctx.world.buryNearbyCarcass(hosted); }`
// 但 **world 上根本没有 buryNearbyCarcass** ⇒ 钩子恒不成立 ⇒ 托管掩埋**永远静默空转**，
// 而且没有任何验证器会报警（同一类"写了没接线"的毛病，参考 `_verify_contract.js` ④）。
//
// 本文件的断言分成三层：
//   ① 接线层：world 真的导出了这个函数、worldTick 真的把它塞进了神经元 ctx；
//   ② 守卫层：**还有肉的尸体不埋**（与指令「掩埋尸体」同一套守卫，不许各写一套）；
//   ③ 叙事层：⛔ **不许谎报埋了**——埋不成时文案必须说"没埋"，且不带 action。
const world = require('../world');
const life = require('../life');
const carcass = require('../carcass');
const defense = require('../defense');
const skills = require('../skills');
const constraints = require('../neuron/constraints');
const { AXONS } = require('../neuron/axons');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_hosted_bury ==');
world.init();

// ─────────────────────────────────────────────────────────────
// 1) 接线层：函数存在 + 进了神经元 ctx + 守卫共用同一处
// ─────────────────────────────────────────────────────────────
{
  ok('1.1 world 导出 tryBuryNearbyCarcass', typeof world.tryBuryNearbyCarcass === 'function');
  ok('1.2 defense 导出 buryCarcassCore（指令与托管共用同一套守卫）',
    typeof defense.buryCarcassCore === 'function');

  const wSrc = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'world.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('1.3 world.js 的托管掩埋**调用** defense.buryCarcassCore（没另写一份判定）',
    /defense\.buryCarcassCore\(/.test(wSrc));
  ok('1.4 ⛔ 不再引用那个根本不存在的 ctx.world.buryNearbyCarcass',
    !/ctx\.world\.buryNearbyCarcass/.test(wSrc));

  const tSrc = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'worldTick.js'), 'utf8');
  ok('1.5 worldTick 把 tryBuryNearbyCarcass 塞进了神经元 ctx 的 world',
    /world:\s*\{[\s\S]*?tryBuryNearbyCarcass/.test(tSrc));
}

// ─────────────────────────────────────────────────────────────
// 2) 行为层
// ─────────────────────────────────────────────────────────────

/** 造一名离线（托管）角色；withSteward 决定是否"托付给族里"（false ⇒ harsh） */
function mkHosted(id, withSteward = true) {
  const p = {
    id, name: id, role: 'member', x: 300, y: 300,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [], task: null, building: null, craft: null, carveAt: 0,
    online: false, socket: null, offlineSince: Date.now(), offlineSnapshot: null,
    caretaker: null, pendingConfirm: null, pendingNotices: [],
    tutorial: { finished: true },            // 引导已完成
    createdAt: Date.now(), lastSeen: Date.now()
  };
  if (withSteward) skills.grantSkill(p, 'steward');   // ⇒ 走运营档位（非 harsh）
  world.state.players.clear();
  world.state.players.set(id, p);
  return p;
}
/** 清空尸体，保证各用例互不干扰 */
function clearCarcasses() { carcass.list().splice(0, carcass.list().length); }
/** 在角色脚边放一具尸体；remaining=0 表示"肉已割干净" */
function putCarcass(remaining) {
  const c = carcass.spawn({ x: 300, y: 300, kind: 'deer', portions: 4 });
  c.remaining = remaining;
  return c;
}
function ctxFor(p) {
  return {
    world: {
      state: { players: world.state.players },
      tryBuryNearbyCarcass: world.tryBuryNearbyCarcass,
    },
    hostingPolicyFor: world.hostingPolicyFor,
    hostingPolicy: CONFIG.config.hosting.policy,
  };
}
const call = p => constraints.handle(AXONS.BURY_SUGGEST, { playerId: p.id }, ctxFor(p));

// —— 2.1 肉已割干净 ⇒ dryRun 'ok' ⇒ 真埋了 ——
{
  clearCarcasses();
  const p = mkHosted('p_bury_ok');
  const c = putCarcass(0);
  ok('2.1 割干净的尸体 ⇒ dryRun = ok',
    world.tryBuryNearbyCarcass(p, true) === 'ok', 'state=' + world.tryBuryNearbyCarcass(p, true));
  const r = call(p);
  ok('2.2 托管掩埋念头带上了真动作（不再是静默空转）', typeof r.action === 'function',
    JSON.stringify(r));
  ok('2.3 文案说"埋了"（零裸数、无数字）', /埋了/.test(r.notice || '') && !/\d/.test(r.notice || ''),
    r.notice);
  r.action();
  ok('2.4 ★ 执行后那具尸体真的被埋了', c.buried === true, 'buried=' + c.buried);
}

// —— 2.2 还有肉 ⇒ 不埋，且不许谎报 ——
{
  clearCarcasses();
  const p = mkHosted('p_bury_meat');
  const c = putCarcass(4);
  ok('2.5 还有肉 ⇒ dryRun = has_meat（守卫：埋了可惜）',
    world.tryBuryNearbyCarcass(p, true) === 'has_meat');
  const r = call(p);
  ok('2.6 ⛔ 还有肉 ⇒ **不带动作**（不会去埋）', !r.action, JSON.stringify(r));
  // 判据用"完工文案"的特征串（'腥气这才散了'），不能只查"埋了"二字——
  //   "埋了可惜"里也带这两个字，但那是**没埋**的说法。
  ok('2.7 ⛔ 文案不许谎报埋了：说"没动手 + 还有肉"，且不带完工特征串',
    /没动手/.test(r.notice || '') && /还有肉/.test(r.notice || '')
    && !/腥气这才散了/.test(r.notice || ''), r.notice);
  ok('2.8 那具尸体确实没被埋', c.buried !== true && c.remaining === 4);
}

// —— 2.3 已埋过 / 压根没有 ⇒ 也不动手 ——
{
  clearCarcasses();
  const p = mkHosted('p_bury_done');
  const c = putCarcass(0);
  c.buried = true;
  ok('2.9 已埋过 ⇒ dryRun = buried', world.tryBuryNearbyCarcass(p, true) === 'buried');
  ok('2.10 已埋过 ⇒ 不带动作', !call(p).action);

  clearCarcasses();
  const p2 = mkHosted('p_bury_none');
  ok('2.11 附近没有 ⇒ dryRun = none', world.tryBuryNearbyCarcass(p2, true) === 'none');
  ok('2.12 附近没有 ⇒ 不带动作', !call(p2).action);
}

// —— 2.4 判据层：没学会托付族里 ⇒ harsh ⇒ 只提示、不代劳 ——
{
  clearCarcasses();
  const p = mkHosted('p_bury_harsh', false);   // 引导完成但没 steward
  putCarcass(0);
  ok('2.13 引导完成却没学会托付族里 ⇒ 判据 = harsh（无人代劳）',
    world.hostingPolicyFor(p) === 'harsh', 'policy=' + world.hostingPolicyFor(p));
  const r = call(p);
  ok('2.14 ★ harsh ⇒ 不代劳（只提示"自己动手"，无 action）',
    /自己动手/.test(r.notice || '') && !r.action, JSON.stringify(r));
}

// —— 2.5 降级：ctx 没给这个函数 ⇒ 不许谎报埋了 ——
{
  clearCarcasses();
  const p = mkHosted('p_bury_noctx');
  putCarcass(0);
  const r = constraints.handle(AXONS.BURY_SUGGEST, { playerId: p.id }, {
    world: { state: { players: world.state.players } },   // 故意不给 tryBuryNearbyCarcass
    hostingPolicyFor: world.hostingPolicyFor,
    hostingPolicy: CONFIG.config.hosting.policy,
  });
  ok('2.15 ctx 缺函数 ⇒ 安全降级：不谎报埋了、也不动手',
    !/埋了/.test(r.notice || '') && !r.action, JSON.stringify(r));
}

// —— 2.6 指令侧回归：守卫共用没把「掩埋尸体」弄坏（走真实指令 dispatch 路径）——
{
  clearCarcasses();
  const p = mkHosted('p_bury_cmd');
  const c = putCarcass(4);
  const w = { state: { players: world.state.players }, savePlayer() {}, observe() { return {}; } };
  const rejected = defense.dispatch('掩埋尸体', p.id, w);
  ok('2.16 指令「掩埋尸体」对还有肉的尸体仍然拒绝（守卫未被抽坏）',
    rejected && rejected.ok === false && /还有肉/.test(rejected.error || ''), JSON.stringify(rejected));
  c.remaining = 0;
  const done = defense.dispatch('掩埋尸体', p.id, w);
  ok('2.17 割干净后指令仍然能埋（核心动作没被抽坏）',
    done && done.ok === true && c.buried === true, JSON.stringify(done && { ok: done.ok }));
}

clearCarcasses();
console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
