'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_hosted_forage.js —— Q1-C3：托管角色自动转采（forage_broaden 强档动作接线）
// ---------------------------------------------------------------------------
// 背景：C3 forage_broaden 此前**只有叙事**（action: null）——念头说"该去采点别的了"，
// 托管角色却什么都不做。Q1 主线要求神经元从"会想"走到"会做"。
//
// 边界（AGENTS.md §1.6「托管服务狩猎，但狩猎本身不托管」）：
//   ✅ 可托管 = 采集（机械活）；⛔ 不托管 = 围猎 / 驱赶 / 近身刺杀。
//   本验证器只认"采植物/野果"，**不碰任何狩猎动作**。
//
// 断言分三层：① 接线层 ② 守卫层（成熟才采 / 皮囊满不采 / 不强吃可疑的果子）
//            ③ 叙事层（⛔ 不许谎报"采到了"；在线与 harsh 一律不代劳）
const world = require('../world');
const life = require('../life');
const skills = require('../skills');
const constraints = require('../neuron/constraints');
const { AXONS } = require('../neuron/axons');
const CONFIG = require('../config');

// —— ★ 消除假红（2026-09-26）：harvest 对浆果**每次都掷随机毒判定**
//     （`Math.random() < life.BERRY_POISON_CHANCE`，毒率 0.12）。本验证器断言的是
//     "管道通没通"，不是"毒不毒"（毒有专门断言 2.15，用显式 poisonous=true 驱动）。
//     不冻结随机数，2.4/2.5 会以 ~12% 概率假红（毒判定撞上 noPoison 拒绝 ⇒ bag=0、
//     stock 不减——动作执行了却像没执行）。定值 ≥ 毒率 ⇒ 永不判毒；
//     本验证器其他断言不依赖随机数（dropSeed 默认关闭）。
Math.random = () => 0.5;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_hosted_forage ==');
world.init();

// ─────────────────────────────────────────────────────────────
// 1) 接线层
// ─────────────────────────────────────────────────────────────
{
  ok('1.1 world 导出 tryForageNearby', typeof world.tryForageNearby === 'function');
  const wSrc = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'world.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('1.2 转采复用 ripeFoodNear（与指令「采集」同一查找口径，没另写一套循环）',
    /function tryForageNearby[\s\S]{0,400}?ripeFoodNear\(/.test(wSrc));
  ok('1.3 转采复用 harvest 结算（不另写一套扣存量/入袋逻辑）',
    /function tryForageNearby[\s\S]{0,600}?harvest\(player\.id/.test(wSrc));
  const tSrc = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'worldTick.js'), 'utf8');
  ok('1.4 worldTick 把 tryForageNearby 塞进了神经元 ctx 的 world',
    /world:\s*\{[\s\S]*?tryForageNearby/.test(tSrc));
}

// ─────────────────────────────────────────────────────────────
// 2) 行为层
// ─────────────────────────────────────────────────────────────
const BASE_X = 300, BASE_Y = 300;

function mkPlayer(id, { steward = true, online = false } = {}) {
  const p = {
    id, name: id, role: 'member', x: BASE_X, y: BASE_Y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [], task: null, building: null, craft: null, carveAt: 0,
    online, socket: null, offlineSince: Date.now(), offlineSnapshot: null,
    caretaker: null, pendingConfirm: null, pendingNotices: [],
    tutorial: { finished: true },
    createdAt: Date.now(), lastSeen: Date.now()
  };
  if (steward) skills.grantSkill(p, 'steward');
  world.state.players.clear();
  world.state.players.set(id, p);
  return p;
}
/** 清空并放置一处浆果丛（ripe=成熟 / 其它=未熟） */
function putBerry(state = 'ripe', stock = 5, poisonous = false) {
  world.state.resources.length = 0;
  const res = {
    id: 'res_berry_verify', subtype: 'berry', name: '验证·野果丛',
    x: BASE_X, y: BASE_Y, stock, poisonous,
    lifeCycle: { state, since: Date.now(), nextAt: Date.now() + 60000 },
  };
  world.state.resources.push(res);
  return res;
}
function ctxFor() {
  return {
    world: {
      state: { players: world.state.players, resources: world.state.resources },
      tryForageNearby: world.tryForageNearby,
    },
    hostingPolicyFor: world.hostingPolicyFor,
    hostingPolicy: CONFIG.config.hosting.policy,
  };
}
/** 皮囊里已有几份食物 */
const bagOf = p => (p.inventory || []).filter(i => i.type === 'food')
  .reduce((s, i) => s + (i.portions || 0), 0);

// —— 2.1 成熟果子 + 皮囊有空 ⇒ 真采到 ——
{
  const p = mkPlayer('p_forage_ok');
  const res = putBerry('ripe', 5);
  ok('2.1 成熟果子 ⇒ dryRun = ok', world.tryForageNearby(p, true) === 'ok',
    'state=' + world.tryForageNearby(p, true));
  const r = constraints.handle(AXONS.TRY_PLANT, { playerId: p.id, axon: AXONS.TRY_PLANT }, ctxFor());
  ok('2.2 强档念头带上了真动作（不再是只推叙事）', typeof r.action === 'function', JSON.stringify(r));
  ok('2.3 文案说"收进皮囊"（零裸数、无阿拉伯数字）',
    /皮囊/.test(r.notice || '') && !/[0-9]/.test(r.notice || ''), r.notice);
  r.action();
  ok('2.4 ★ 执行后皮囊里多了一份', bagOf(p) === 1, 'bag=' + bagOf(p));
  ok('2.5 ★ 那丛果子少了一份（走的是同一条采集管道）', res.stock === 4, 'stock=' + res.stock);
}

// —— 2.2 没成熟 / 已采空 ⇒ 不动手，且不谎报 ——
{
  const p = mkPlayer('p_forage_unripe');
  const res = putBerry('growing', 5);
  ok('2.6 未成熟 ⇒ dryRun = none', world.tryForageNearby(p, true) === 'none');
  const r = constraints.handle(AXONS.TRY_PLANT, { playerId: p.id, axon: AXONS.TRY_PLANT }, ctxFor());
  ok('2.7 ⛔ 未成熟 ⇒ 不带动作', !r.action, JSON.stringify(r));
  ok('2.8 ⛔ 文案不许谎报"摘了"，要说没得摘', !/摘了/.test(r.notice || '') && /没什么成熟|没得/.test(r.notice || ''),
    r.notice);
  ok('2.9 那丛果子一份没少', res.stock === 5);

  const p2 = mkPlayer('p_forage_empty');
  putBerry('depleted', 0);
  ok('2.10 已采空 ⇒ dryRun = none', world.tryForageNearby(p2, true) === 'none');
  ok('2.11 已采空 ⇒ 不带动作', !constraints.handle(AXONS.TRY_PLANT, { playerId: p2.id, axon: AXONS.TRY_PLANT }, ctxFor()).action);
}

// —— 2.3 皮囊塞满 ⇒ 不采（也不白扣资源）——
{
  const p = mkPlayer('p_forage_full');
  const res = putBerry('ripe', 5);
  p.inventory.push({ type: 'food', kind: 'berry', label: '野果', portions: 8, storedAt: Date.now() });
  ok('2.12 皮囊已满 ⇒ dryRun = bag_full', world.tryForageNearby(p, true) === 'bag_full',
    'state=' + world.tryForageNearby(p, true));
  const r = constraints.handle(AXONS.TRY_PLANT, { playerId: p.id, axon: AXONS.TRY_PLANT }, ctxFor());
  ok('2.13 皮囊满 ⇒ 不带动作', !r.action, JSON.stringify(r));
  ok('2.14 皮囊满 ⇒ 不白扣那丛果子（资源没动）', res.stock === 5, 'stock=' + res.stock);
}

// —— 2.4 不强吃可疑的果子（托管不该替玩家赌运气）——
{
  const p = mkPlayer('p_forage_poison');
  const res = putBerry('ripe', 5, true);   // poisonous = true
  const r = world.harvest(p.id, { carry: true, noPoison: true });
  ok('2.15 可疑果子 ⇒ 拒绝且不扣存量（noPoison 反悔时不白扣）',
    r && r.ok === false && res.stock === 5, JSON.stringify({ ok: r && r.ok, stock: res.stock }));
}

// —— 2.5 在线 / harsh / 弱档 ⇒ 一律不代劳 ——
{
  const pOn = mkPlayer('p_forage_online', { online: true });
  putBerry('ripe', 5);
  ok('2.16 在线角色 ⇒ 不代劳（只给念头，采不采他自己定）',
    !constraints.handle(AXONS.TRY_PLANT, { playerId: pOn.id, axon: AXONS.TRY_PLANT }, ctxFor()).action);

  const pHarsh = mkPlayer('p_forage_harsh', { steward: false });
  putBerry('ripe', 5);
  ok('2.17 没学会托付族里 ⇒ 判据 = harsh',
    world.hostingPolicyFor(pHarsh) === 'harsh', 'policy=' + world.hostingPolicyFor(pHarsh));
  ok('2.18 ★ harsh ⇒ 无人代劳（无 action）',
    !constraints.handle(AXONS.TRY_PLANT, { playerId: pHarsh.id, axon: AXONS.TRY_PLANT }, ctxFor()).action);

  const pWeak = mkPlayer('p_forage_weak');
  putBerry('ripe', 5);
  ok('2.19 弱档（转采念头，还没到真转）⇒ 只叙事、不真采',
    !constraints.handle(AXONS.FORAGE_SMALL, { playerId: pWeak.id, axon: AXONS.FORAGE_SMALL }, ctxFor()).action);
}

// —— 2.6 指令侧回归：harvest 没被抽坏 ——
{
  const p = mkPlayer('p_forage_cmd');
  const res = putBerry('ripe', 5);
  const r = world.harvest(p.id, {});
  ok('2.20 指令「采集」仍能采（ripeFoodNear 抽取没弄坏原路径）',
    r && r.ok === true && res.stock === 4, JSON.stringify({ ok: r && r.ok, stock: res.stock }));
}

world.state.resources.length = 0;
console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
