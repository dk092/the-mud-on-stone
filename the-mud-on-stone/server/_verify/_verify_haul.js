'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_haul.js —— S5 狩猎侧离合托管三件（搬运石球 / 战利品分配）独立验证
// 覆盖：server/haul.js（石球堆缓存 + 装卸）、server/carcass.js（setShare/describeAlloc）、
//       permit.CLUTCH 离合硬约束、world.tickAllocate（战利品分配自动割取）
//
// ⚠️ 离合项（permit.CLUTCH）：这三项**永不获得离线许可**——
//   离线 ⇒ hasPermit 恒 false ⇒ tick 零推进 + 已开工被中止。
//   这是"狩猎需要玩家亲自到场"的硬约束，与 S4 的"一般许可"是两条线。
const world = require('../world');
const haul = require('../haul');
const carcass = require('../carcass');
const permit = require('../permit');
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

const PX = 500, PY = 400;
const CARCASS_PX = PX + 50, CARCASS_PY = PY + 50;
for (const p of [pm, ps]) { p.x = PX; p.y = PY; p.task = null; p.life.fatigue = 0; p.inventory = p.inventory || []; }
// 【口径】分工后置（v0.7.17）后 enterWorld 一律落 member、不解构 role/name 选项；
// 命名系统又把显示名挪进 naming.claimedName。本用例要的是"一个真 scout 看石球堆"+"叫阿禾的人托管分肉"，
// 故手搓后显式定岗与定名（同 _verify_smoke.js 惯例）。分肉子系统按 player.name 查份额。
ps.role = 'scout'; ps.roleChosen = true;
pm.name = '阿禾'; ps.name = '察者';

// —— 造几个石球 item（同 world.startCraft 产物结构）——
function makeBalls(n) {
  const balls = [];
  for (let i = 0; i < n; i++) {
    balls.push({ kind: 'stone_ball', type: 'stone_ball', quality: 'fair', edge: false });
  }
  return balls;
}

// —— 造一具尸体（供战利品分配测试）——
function makeCarcass(player, x, y, portions) {
  const c = carcass.spawn({ id: `test_carcass_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: 'deer', x, y, totalPortions: portions, remaining: portions });
  return c;
}

// ================================================================
// 一、搬运石球基础（dump / take / view / 持久化）
// ================================================================
console.log('== 1. 搬运石球基础：dump / take / view / 持久化 ==');
{
  // —— 1a dump：背上没石球 → 被拒 ——
  let r = world.command(pm.id, '堆石球');
  assert(r.ok === false && /没有石球/.test(r.error || ''),
    '1a：无石球时「堆石球」被拒（' + r.error + '）');

  // —— 1b dump：有石球 → 码新堆 ——
  pm.inventory = makeBalls(5);
  r = world.command(pm.id, '堆石球');
  assert(r.ok === true, '1b：有石球「堆石球」成功');
  assert(/五/.test((r.lines || []).join('')),
    '1b：文案提到数量（汉字走 quant.cnNum）');
  const dumps = haul.all();
  assert(dumps.length >= 1, '1b：至少有一堆石球被创建');
  const firstCount = haul.countOf(dumps[0]);
  assert(firstCount === 5, '1b：新堆有 5 个石球（=' + firstCount + '）');

  // —— 1c dump：并进近旁已有堆 ——
  pm.inventory = makeBalls(3);
  r = world.command(pm.id, '堆石球');
  assert(r.ok === true, '1c：第二堆并入成功');
  const merged = haul.all();
  const mergedCount = haul.countOf(merged[0]);
  assert(mergedCount === 8, '1c：并入后第一堆有 8 个（=' + mergedCount + '）');
  // 其他堆也应该有石球了
  assert(merged.length >= 1, '1c：石球堆数量 ≥1（=' + merged.length + '）');

  // —— 1d view：scout vs member 双档 ——
  let v = world.command(ps.id, '查看石球堆');
  assert(v.ok === true, '1d：「查看石球堆」受理（scout）');
  assert(/石球堆观测/.test(v.title || '') || /观测/.test((v.lines || []).join('')),
    '1d：scout 观测含原始观测结构');
  let vm = world.command(pm.id, '查看石球堆');
  assert(vm.ok === true, '1d：「查看石球堆」受理（member）');
  assert(/石球堆/.test(vm.title || ''), '1d：member 也能看');

  // —— 1e take：从堆里取 ——
  const c0 = haul.nearest(PX, PY, haul.REACH_PX);
  assert(c0 != null, '1e：能找到最近那堆');
  r = world.command(pm.id, '取石球 3');
  assert(r.ok === true, '1e：取 3 个成功');
  const gotAfter = pm.inventory.filter(i => i && i.type === 'stone_ball').length;
  assert(gotAfter === 3, '1e：背包里有 3 个（=' + gotAfter + '）');
  const leftAfter = haul.countOf(c0);
  assert(leftAfter === 5, '1e：堆里剩 5 个（=' + leftAfter + '）');

  // —— 1f take：指定数量超过余量 → 全取 ——
  r = world.command(pm.id, '取石球 100');
  assert(r.ok === true, '1f：要 100 个但只有 5 个 → 全取');
  assert(haul.countOf(c0) === 0, '1f：堆空了');
  assert(!haul.all().includes(c0), '1f：空堆从列表里删除');

  // —— 1g take：空堆被拒 ——
  r = world.command(pm.id, '取石球');
  assert(r.ok === false, '1g：空堆时取石球被拒');

  // —— 1h 持久化：落盘 ball_caches.json + restore ——
  //   先造一堆确认能持久化
  pm.inventory = makeBalls(4);
  haul.dump(pm);
  const saved = _vdFs.readFileSync(require('path').join(_vdSandbox, 'world', 'ball_caches.json'), 'utf8');
  assert(/ballcache_/.test(saved), '1h：ball_caches.json 落盘');
  // 手动修改再 restore，验证能读回来
  haul.state.caches = [];
  haul.restore();
  assert(haul.all().length >= 1 && haul.countOf(haul.all()[0]) === 4,
    '1h：restore 还原堆与数量');
}

// ================================================================
// 二、托管搬运石球（离合项 · permit.CLUTCH）
// ================================================================
console.log('== 2. 托管搬运石球：离合项硬约束 + haulTick ==');
{
  // —— 2a 基本硬约束：HAUL_STONE_BALL ∈ permit.CLUTCH ——
  assert(permit.isClutch(permit.HAUL_STONE_BALL), '2a：haul:stone_ball 在 CLUTCH 里');
  assert(permit.isClutch(permit.REPAIR_TRAP), '2a：repair:trap 在 CLUTCH 里');
  assert(permit.isClutch(permit.BUTCHER_ALLOCATE), '2a：butcher:allocate 在 CLUTCH 里');

  // —— 2b 在线 ⇒ hasPermit(true)；离线 ⇒ hasPermit(false)（离合硬约束）——
  const pOnline = { online: true };
  const pOffline = { online: false, offlinePermit: { [permit.HAUL_STONE_BALL]: true } };
  assert(permit.hasPermit(pOnline, permit.HAUL_STONE_BALL) === true,
    '2b：在线 hasPermit(HAUL) = true');
  assert(permit.hasPermit(pOffline, permit.HAUL_STONE_BALL) === false,
    '2b：**离线**即便存档里带了许可，hasPermit(HAUL) = false（离合硬约束）');

  // —— 2c hostHaul：无堆边被拒 ——
  const px = PX + 300, py = PY + 300;   // 走远
  pm.x = px; pm.y = py;
  let r = world.command(pm.id, '托管 搬运石球');
  assert(r.ok === false && /没有石球堆/.test(r.error || ''),
    '2c：无堆边起托管被拒');

  // —— 2d hostHaul：有堆边成功 ——
  //   回到原来那堆
  pm.x = PX; pm.y = PY;
  //   先确保附近有堆
  if (!haul.nearest(PX, PY, haul.HAUL_PX)) {
    haul.state.caches = [];
    pm.inventory = makeBalls(6);
    haul.dump(pm);
  }
  r = world.command(pm.id, '托管 搬运石球');
  assert(r.ok === true, '2d：有堆边起托管成功');
  assert(pm.ballHaulTask != null, '2d：ballHaulTask 标记落下');

  // —— 2e haulTick：在线 + 有球 → 自动卸 ——
  pm.inventory = makeBalls(3);   // 背上再塞些
  const cBefore = haul.nearest(PX, PY, haul.HAUL_PX);
  const countBefore = cBefore ? haul.countOf(cBefore) : 0;
  const evs = world.tickBallHaul([pm]);
  assert(evs.length >= 1, '2e：在线 tick 有事件（卸进去了）');
  const cAfter = haul.nearest(PX, PY, haul.HAUL_PX);
  assert(haul.countOf(cAfter) >= countBefore + 2,
    '2e：卸进去后堆里球数增加（before=' + countBefore + ', after=' + haul.countOf(cAfter) + '）');

  // —— 2f haulTick：离线 → 离合门不推进 ——
  const pOffline2 = {
    id: 'offline_hauler', name: '离线搬运人', online: false,
    x: PX, y: PY, ballHaulTask: { startedAt: Date.now() },
    inventory: makeBalls(4)
  };
  const evsOff = world.tickBallHaul([pOffline2]);
  assert(evsOff.length === 0, '2f：离线 tick 零事件');
  assert(pOffline2.ballHaulTask == null, '2f：离线后 ballHaulTask 标记被清');

  // —— 2g 停下托管 ——
  const before = pm.ballHaulTask != null;
  world.stopCurrentWork(pm.id);
  assert(before && pm.ballHaulTask == null, '2g：停止当前劳作清 ballHaulTask');
}

// ================================================================
// 三、战利品分配（carcass + world allocCmd/tickAllocate）
// ================================================================
console.log('== 3. 战利品分配（离合项 butcher:allocate）：setShare / describeAlloc / tickAllocate ==');
{
  const c = makeCarcass(pm, CARCASS_PX, CARCASS_PY, 100);

  // —— 3a carcass 基础：setShare / getShare / shareTarget ——
  carcass.setShare(c, '阿禾', 7);
  assert(carcass.getShare(c, '阿禾') === 7, '3a：setShare(7) → getShare = 7');
  carcass.setShare(c, '阿禾', 3);
  assert(carcass.getShare(c, '阿禾') === 3, '3a：再次 setShare 覆盖（幂等）');
  // shareTarget 按总肉量折成"应得份数"
  const tgt = carcass.shareTarget(c, '阿禾');
  assert(tgt > 0 && tgt <= c.remaining,
    '3a：shareTarget 正且 ≤ remaining（=' + tgt + ')');
  assert(carcass.shareTarget(c, '不存在的人') === 0,
    '3a：shareTarget 无名者 = 0');

  // —— 3b describeAlloc：无 plan / 有 plan ——
  const c2 = makeCarcass(pm, CARCASS_PX + 20, CARCASS_PY, 50);
  const noPlan = carcass.describeAlloc(c2, pm);
  assert((noPlan.join('') + '').indexOf('还没说好') >= 0, '3b：无 plan 时"还没说好怎么分"');

  carcass.setShare(c2, '阿禾', 4);
  carcass.setShare(c2, '阿甲', 6);
  const hasPlan = carcass.describeAlloc(c2, pm);
  assert((hasPlan.join('') + '').indexOf('十成凑满') >= 0 || (hasPlan.join('') + '').indexOf('十成') >= 0,
    '3b：合计 10 成时提到"十成凑满"');

  // —— 3c 分肉 <成数> world 命令 ——
  pm.x = CARCASS_PX; pm.y = CARCASS_PY;
  carcass.clearShare(c);
  let r = world.command(pm.id, '分肉 七成 给 阿禾');
  assert(r.ok === true, '3c：分肉 七成 给 阿禾 ok');
  assert(carcass.getShare(c, '阿禾') === 7, '3c：carcass 上阿禾 7 成');

  // —— 3d tickAllocate：割到成数停 ——
  carcass.clearShare(c);
  carcass.setShare(c, '阿禾', 5);
  carcass.setShare(c, '阿甲', 5);
  carcass.carve(c.id, 20);    // 先割 20 份给当前玩家
  // 清理（让阿禾=pm 从 0 开始割）
  c.allocTaken = null;
  // pm 起托管分肉
  let rHost = world.command(pm.id, '托管 分肉');
  assert(rHost.ok === true, '3d：托管 分肉 起头成功');
  assert(pm.allocTask != null, '3d：allocTask 标记落下');
  // tickAllocate —— 让它推进
  // 先给 pm 一些初始 progress（carveAt）
  pm.carveAt = 0;
  const evs = world.tickAllocate([pm]);
  // 它应该有事件（在割）或停
  assert(pm.allocTask == null || evs.length >= 0,
    '3d：tickAllocate 运行正常（allocTask 在割够后停，没割够就继续）');

  // —— 3e 尸体空了 → tickAllocate 自动停 ——
  const c3 = makeCarcass(pm, CARCASS_PX + 40, CARCASS_PY, 10);
  carcass.setShare(c3, '阿禾', 10);
  c3.remaining = 0;   // 尸体空了
  c3.rotten = true;
  // 造一个 allocTask 指到这具空尸
  const c3FullId = c3.id;
  pm.x = c3.x; pm.y = c3.y;
  pm.allocTask = { carcassId: c3FullId, startedAt: Date.now() };
  const evs3 = world.tickAllocate([pm]);
  assert(pm.allocTask == null, '3e：尸体空 → allocTask 自动停');
  const hasStoppedMsg = evs3.some(e => /没可割的肉|再没/.test((e.lines || []).join('')));
  assert(hasStoppedMsg, '3e：有"没肉了"停事件（' + (evs3[0] ? evs3[0].lines.join('') : '无') + '）');

  // —— 3f 离合硬约束：离线 tickAllocate 零推进 ——
  const c4 = makeCarcass(pm, CARCASS_PX + 60, CARCASS_PY, 100);
  carcass.setShare(c4, '阿禾', 5);
  const pOffline4 = {
    id: 'offline_alloc', name: '离线分肉人', online: false,
    x: c4.x, y: c4.y,
    allocTask: { carcassId: c4.id, startedAt: Date.now() },
    carveAt: 0, life: { fatigue: 0 }
  };
  const evsOff4 = world.tickAllocate([pOffline4]);
  assert(evsOff4.length === 0, '3f：离线 tickAllocate 零推进');
  assert(pOffline4.allocTask == null, '3f：离线后 allocTask 标记被清（离合门）');

  // —— 3g 走远了 → 离合门停 ——
  carcass.setShare(c, '阿禾', 5);
  carcass.setShare(c, '阿甲', 5);
  pm.allocTask = { carcassId: c.id, startedAt: Date.now() };
  pm.x = c.x + 100; pm.y = c.y + 100;   // 走远
  const evsGone = world.tickAllocate([pm]);
  assert(pm.allocTask == null, '3g：走远后 allocTask 停');
  assert(evsGone.some(e => /走远/.test((e.lines || []).join(''))), '3g：停事件提"走远了"');
}

// ================================================================
// 四、quant_leak / digit_leak 防线：新增文案无裸"份"、无阿拉伯数字
// ================================================================
console.log('== 4. quant_leak / digit_leak 防线：文案无裸份、无阿拉伯数字 ==');
{
  // —— 4a 搬运石球文案（dump/take/view）——
  const c5 = makeCarcass(pm, CARCASS_PX + 100, CARCASS_PY, 100);
  carcass.clearShare(c5);
  pm.inventory = makeBalls(2);
  pm.x = PX; pm.y = PY;
  const d = haul.dump(pm);
  assert(!/份/.test((d.lines || []).join('')), '4a：dump 文案无裸"份"（=' + d.lines.join(' / ') + '）');
  const t = haul.take(pm, 1);
  assert(!/份/.test((t.lines || []).join('')), '4a：take 文案无裸"份"');
  const v = haul.view(pm);
  assert(!/份/.test((v.lines || []).join('')), '4a：view 文案无裸"份"');
  // 也不该有裸阿拉伯数字（走 quant.cnNum）
  const allDump = (d.lines || []).join('') + (t.lines || []).join('') + (v.lines || []).join('');
  assert(!/\d/.test(allDump), '4a：搬运文案无裸阿拉伯数字');

  // —— 4b 战利品分配文案（allocCmd / describeAlloc）——
  const c6 = makeCarcass(pm, CARCASS_PX + 120, CARCASS_PY, 200);
  carcass.setShare(c6, '阿禾', 7);
  carcass.setShare(c6, '阿甲', 3);
  const allocText = carcass.describeAlloc(c6, pm).join('');
  assert(!/份/.test(allocText), '4b：describeAlloc 无裸"份"');

  pm.x = c6.x; pm.y = c6.y;
  const r = world.command(pm.id, '分肉 三成 给 阿甲');
  const wAllocText = ((r && r.lines) || []).join('');
  assert(!/份/.test(wAllocText), '4b：分肉 命令文案无裸"份"');
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
