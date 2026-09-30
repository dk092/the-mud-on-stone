'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_scoutGate.js —— S6 scoutGateState 门专项验证
// 覆盖：learn.scoutGateMadeRequired() / learn.passesScoutGate() / world.startCraft
// 断言口径：startScout 一律以 "【xxx记录】" 开头；startMember 一律以 "你" 开头（工序指导）
const world = require('../world');
const learn = require('../learn');
const CONFIG = require('../config');
const civilization = require('../civilization');
const skills = require('../skills');
world.init();

const fakeSocket = { data: {}, emit() {} };
let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

// —— 造玩家 ——
const rm = world.enterWorld(fakeSocket, { name: '阿禾', role: 'member' });
const rs = world.enterWorld(fakeSocket, { name: '察者', role: 'scout' });
const pm = world.state.players.get(rm.player.id);
const ps = world.state.players.get(rs.player.id);
const pmId = rm.player.id;
// 【口径】分工后置（v0.7.17）后 enterWorld 一律落 member、不解构 role 选项；
// 第 5 例要的是"一个真 scout 即便会了工序也仍收原始观测（不越权给指导）"，故手搓后显式定岗。
ps.role = 'scout'; ps.roleChosen = true;

function reset(player) {
  player.craftState = {};
  player.inventory = [];
  player.craft = null;       // 关键：清掉上一次 startCraft 挂的工序状态，让下一次 startCraft 能走分流
  player.materials = null;
  player.task = null;
}
function prepareInv(player, craftType) {
  reset(player);
  const cfg = world.CRAFTS[craftType];
  if (!cfg) return;
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  for (const k of ['pebble','flint','wood','rope','bark','fat','sinew']) {
    const need = cfg[k + 'Need'];
    if (need) player.materials[k] = need + 10;
  }
  if (cfg.inventoryNeed) {
    for (const req of cfg.inventoryNeed) {
      for (let i = 0; i < req.count; i++) player.inventory.push({ type: req.type, kind: req.kind });
    }
  }
  if (cfg.fromBag) {
    const fb = cfg.fromBag;
    player.inventory.push({ type: 'food', kind: fb.kind, portions: fb.portions });
  }
}
// startCraft 返回的 lines 是否属于 scout（原始观测）
function isScoutLines(r) {
  const first = (r.lines && r.lines[0]) || '';
  return first.startsWith('【') && first.includes('记录');
}
function isMemberLines(r) {
  const first = (r.lines && r.lines[0]) || '';
  return first.startsWith('你');
}

// ================================================================
// 一、learn.scoutGateMadeRequired / passesScoutGate：三态正确
// ================================================================
console.log('== 1. scoutGateState 三态映射 ==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  assert(learn.scoutGateMadeRequired() === learn.LEARNED_AT,
    "默认 'learned' → scoutGateMadeRequired() = 1");
  CONFIG.config.learn.scoutGateState = 'skilled';
  assert(learn.scoutGateMadeRequired() === learn.SKILLED_AT,
    "'skilled' → 需 2 次");
  CONFIG.config.learn.scoutGateState = 'unlearned';
  assert(learn.scoutGateMadeRequired() === 0,
    "'unlearned'（关门）→ 需 0 次（任何人都过）");
  CONFIG.config.learn.scoutGateState = 'wtf';
  assert(learn.scoutGateMadeRequired() === learn.LEARNED_AT,
    "未知值 → 默认 'learned'=1");
  CONFIG.config.learn.scoutGateState = 'learned';
}

console.log('== 2. passesScoutGate 对未会 / 会一次 / 会两次 的判定 ==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  reset(pm);
  assert(!learn.passesScoutGate(pm, 'stone_axe'),
    '未会（madeCount=0）→ 不通过 learned 门');
  learn.markMade(pm, 'stone_axe', Date.now());
  assert(learn.passesScoutGate(pm, 'stone_axe'),
    '会一次（madeCount=1）→ 通过 learned 门');

  CONFIG.config.learn.scoutGateState = 'skilled';
  assert(!learn.passesScoutGate(pm, 'stone_axe'),
    '会一次 → 不通过 skilled 门（需 2 次）');
  learn.markMade(pm, 'stone_axe', Date.now());
  assert(learn.passesScoutGate(pm, 'stone_axe'),
    '会两次 → 通过 skilled 门');

  assert(!learn.passesScoutGate(pm, 'stone_ball'),
    'stone_axe 会两次 ≠ stone_ball 会 → 独立 craftState');

  CONFIG.config.learn.scoutGateState = 'unlearned';
  reset(pm);
  assert(learn.passesScoutGate(pm, 'stone_axe'),
    'unlearned 门（关门）→ 未会也通过');

  CONFIG.config.learn.scoutGateState = 'learned';
}

// ================================================================
// 二、world.startCraft：未会 member → startScout（铁律 8）
// ================================================================
console.log('== 3. startCraft：未会 member 走 startScout（不给工序指导）==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  prepareInv(pm, 'stone_axe');
  const r = world.startCraft(pmId, 'stone_axe');
  assert(r.ok === true, '3a：startCraft stone_axe ok');
  assert(isScoutLines(r),
    '3a：未会 member → startScout（【xxx记录】原始观测）');
}

console.log('== 4. startCraft：会了 member → startMember（给工序指导）==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  prepareInv(pm, 'stone_axe');
  learn.markMade(pm, 'stone_axe', Date.now());
  const r = world.startCraft(pmId, 'stone_axe');
  assert(r.ok === true, '4a：startCraft ok');
  assert(isMemberLines(r),
    '4a：会了 member → startMember（"你..."工序指导）');
}

console.log('== 5. startCraft：会了 scout → 还是 startScout（铁律 3 双档不变）==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  prepareInv(ps, 'stone_axe');
  learn.markMade(ps, 'stone_axe', Date.now());
  const r = world.startCraft(ps.id, 'stone_axe');
  assert(r.ok === true, '5a：startCraft ok');
  assert(isScoutLines(r),
    '5a：会了的 scout 仍走 startScout（原始观测，不越权）');
}

console.log('== 6. scoutGateState=skilled：会一次 member → startScout，会两次 → startMember ==');
{
  CONFIG.config.learn.scoutGateState = 'skilled';
  prepareInv(pm, 'stone_axe');
  learn.markMade(pm, 'stone_axe', Date.now());     // 1 次
  let r = world.startCraft(pmId, 'stone_axe');
  assert(isScoutLines(r),
    '6a：skilled 门会一次 → 仍走 startScout');

  prepareInv(pm, 'stone_axe');
  learn.markMade(pm, 'stone_axe', Date.now());     // 2 次
  learn.markMade(pm, 'stone_axe', Date.now());
  r = world.startCraft(pmId, 'stone_axe');
  assert(isMemberLines(r),
    '6b：skilled 门会两次 → startMember');
  CONFIG.config.learn.scoutGateState = 'learned';
}

console.log('== 7. scoutGateState=unlearned（关门）：未会 member 也走 startMember ==');
{
  CONFIG.config.learn.scoutGateState = 'unlearned';
  prepareInv(pm, 'stone_axe');
  const r = world.startCraft(pmId, 'stone_axe');
  assert(isMemberLines(r),
    '7a：unlearned 门（关门）= 未会也能看 startMember');
  CONFIG.config.learn.scoutGateState = 'learned';
}

console.log('== 8. 另一个 CRAFTS 工序（dried_meat）同样适用 ==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  // #28：dried_meat 现为「需被教 + 文明门禁」工艺；解锁后才能走到 scoutGate 分流
  civilization.setStage(2, 'verify');
  skills.setCraftTaught(pm, 'dried_meat');
  prepareInv(pm, 'dried_meat');
  let r = world.startCraft(pmId, 'dried_meat');
  assert(isScoutLines(r),
    '8a：dried_meat 未会 member → startScout');

  prepareInv(pm, 'dried_meat');
  learn.markMade(pm, 'dried_meat', Date.now());
  r = world.startCraft(pmId, 'dried_meat');
  assert(isMemberLines(r),
    '8b：dried_meat 会了 member → startMember');
}

console.log('== 9. 第三道工序（stone_ball）也适用 ==');
{
  CONFIG.config.learn.scoutGateState = 'learned';
  prepareInv(pm, 'stone_ball');
  let r = world.startCraft(pmId, 'stone_ball');
  assert(isScoutLines(r),
    '9a：stone_ball 未会 member → startScout');

  prepareInv(pm, 'stone_ball');
  learn.markMade(pm, 'stone_ball', Date.now());
  r = world.startCraft(pmId, 'stone_ball');
  assert(isMemberLines(r),
    '9b：stone_ball 会了 member → startMember');
}

console.log('== 10. markMade 单调递增 + 不遗忘 ==');
{
  reset(pm);
  learn.markMade(pm, 'big_pit', Date.now());
  learn.markMade(pm, 'big_pit', Date.now());
  learn.markMade(pm, 'big_pit', Date.now());
  assert(learn.stateOf(pm, 'big_pit') === 'skilled',
    '10a：markMade ×3 → skilled（不遗忘）');
  assert(learn.madeCountOf(pm, 'big_pit') === 3,
    '10b：madeCount = 3');
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
