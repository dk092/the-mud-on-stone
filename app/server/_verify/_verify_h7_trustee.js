'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_h7_trustee.js —— H7 狩猎侧托管补齐（S5）跨项契约验证
// ============================================================================
// 【为什么单独一份】三件托管（repair:trap / haul:stone_ball / butcher:allocate）
//   的细枝末节已分别由 _verify_trap_repair.js（§8 成链）、_verify_haul.js（§2 搬石 / §3 分肉）
//   钉死。本文件不重复那些，只钉 **跨项契约**——docs/13 §8.2 H7 的四条验收：
//
//     1. repair:trap 托管成链（多阶段）——STAGES 四道齐备 + hostRepair 起链 + tickRepairs 推进；
//     2. haul:stone_ball 托管可执行——hostHaul / haulTick / 离合门；
//     3. butcher:allocate 比例数值化、**与 H1 出肉口径一致**——shareTarget = floor(totalPortions × 成数 / 10)，
//        而 totalPortions 来自 carcass.EDIBLE_PORTIONS（H1 体重折算表），不是硬编码；
//     4. 与 H2 取肉打通——托管分肉走 carcass.carve（与手动「割肉」同一条路），
//        remaining 递减与 allocTaken 累加同此消彼长；
//     5. 三件均在 permit.CLUTCH（在线专属，离线恒不推进）；
//     6. 玩家可见文案零裸数（铁律 1：无阿拉伯数字、无裸"份"）。
// ============================================================================
const world = require('../world');
const carcass = require('../carcass');
const haul = require('../haul');
const trapRepair = require('../trap_repair');
const traps = require('../traps');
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
const pm = world.state.players.get(rm.player.id);
const PX = 500, PY = 400;
for (const p of [pm]) {
  p.x = PX; p.y = PY; p.task = null; p.life.fatigue = 0;
  p.inventory = p.inventory || []; p.life.dead = false;
  p.marks = p.marks || { confirmed: [], suspected: [], path: [] };
}

// ================================================================
// 1. repair:trap 托管成链：四道工序齐备 + hostRepair 起链
// ================================================================
console.log('== 1. repair:trap 托管成链（多阶段）==');
{
  // 1a 四道工序：修整坑壁 → 夯实土层 → 覆土伪装 → 试机关
  const ids = trapRepair.STAGES.map(s => s.id);
  assert(trapRepair.STAGES.length === 4,
    '1a：修复工序共四道（=' + trapRepair.STAGES.length + '，=' + ids.join('/') + '）');
  assert(ids[0] === 'resurface' && ids[1] === 'ram' && ids[2] === 'disguise' && ids[3] === 'test',
    '1a：阶段顺序 resurface→ram→disguise→test');
  // 前三道有时长（真实时间推进），末道 instant
  assert(trapRepair.STAGES.slice(0, 3).every(s => s.durationMs > 0),
    '1a：前三道均有 durationMs（真实时间推进）');
  assert(trapRepair.STAGES[3].instant === true, '1a：末道「试机关」即时');

  // 1b hostRepair：坑边起链；无破坑被拒
  let r = trapRepair.hostRepair(pm);
  // 场上没有破坑 → 拒（先清干净）
  for (const t of traps.allTraps()) traps.removeTrap(t.id);
  r = trapRepair.hostRepair(pm);
  assert(r.ok === false && /破坑/.test(r.error || ''), '1b：无破坑时 hostRepair 被拒');

  // 1c 造一口破坑在脚边 → hostRepair 落 repairTask
  traps.addTrap({ id: 'h7_pit1', type: 'big_pit', name: '猎象陷坑', x: PX, y: PY,
    ownerId: pm.id, ownerName: pm.name, trapState: 'broken', createdAt: Date.now() });
  r = trapRepair.hostRepair(pm);
  assert(r.ok === true, '1c：坑边 hostRepair 起链成功');
  assert(pm.repairTask != null, '1c：repairTask 标记落下');

  // 1d tickRepairs：在线 ⇒ 自动起第一道（成链第一步）
  const evs = world.tickTrapRepair([pm]);
  const t = traps.getTrap('h7_pit1');
  assert(t.repair && t.repair.stage === 0 && t.repair.stageStartedAt > 0,
    '1d：成链自动起第一道（stage=0 开工，byId=本玩家）');
  assert(t.repair.byId === pm.id, '1d：repair.byId 落在本玩家');
  trapRepair.stopRepairHosting(pm);
  traps.removeTrap('h7_pit1');
}

// ================================================================
// 2. haul:stone_ball 托管可执行：hostHaul / haulTick / 离合门
// ================================================================
console.log('== 2. haul:stone_ball 托管可执行 ==');
{
  // 2a hostHaul：无堆边被拒
  haul.state.caches = [];
  let r = haul.hostHaul(pm);
  assert(r.ok === false && /石球堆/.test(r.error || ''), '2a：无堆边 hostHaul 被拒');

  // 2b 就地码一堆 → hostHaul 成功 + 背上有球时 haulTick 自动卸
  pm.inventory = [{ type: 'stone_ball', kind: 'stone_ball', quality: 'fair', edge: false }];
  haul.dump(pm);   // 把 1 个球码到脚下（空背包，但已建堆）
  pm.inventory = [{ type: 'stone_ball', kind: 'stone_ball', quality: 'fair', edge: false },
                  { type: 'stone_ball', kind: 'stone_ball', quality: 'fair', edge: false }];
  r = haul.hostHaul(pm);
  assert(r.ok === true, '2b：堆边 hostHaul 成功');
  assert(pm.ballHaulTask != null, '2b：ballHaulTask 标记落下');
  const cBefore = haul.nearest(PX, PY, haul.HAUL_PX);
  const nBefore = haul.countOf(cBefore);
  const evs = world.tickBallHaul([pm]);
  const cAfter = haul.nearest(PX, PY, haul.HAUL_PX);
  assert(haul.countOf(cAfter) >= nBefore + 1,
    '2b：haulTick 自动把背上的石球卸进堆（before=' + nBefore + ', after=' + haul.countOf(cAfter) + '）');
  assert((pm.inventory || []).every(i => i.type !== 'stone_ball'),
    '2b：卸完后背包石球清空');
  haul.stopHaul(pm);
  haul.state.caches = [];
}

// ================================================================
// 3. butcher:allocate 比例数值化，与 H1 出肉口径一致（本文件重点）
// ================================================================
console.log('== 3. butcher:allocate 比例数值化 × H1 EDIBLE_PORTIONS 口径 ==');
{
  // 3a H1 出肉表锚点：猛犸 7200 / 鹿 140（docs/13 §十 H1 行）
  assert(carcass.EDIBLE_PORTIONS.mammoth === 7200, '3a：EDIBLE_PORTIONS.mammoth=7200（H1 锚点）');
  assert(carcass.EDIBLE_PORTIONS.deer === 140, '3a：EDIBLE_PORTIONS.deer=140（H1 锚点）');
  assert(carcass.PER_PORTION_KG === 0.375, '3a：1 份≈0.375kg（H1 口径）');

  // 3b spawn() 按物种体重取总量——不是硬编码常数
  const mam = carcass.spawn({ kind: 'mammoth', x: PX + 10, y: PY + 10, source: 'hunt' });
  assert(mam.totalPortions === carcass.EDIBLE_PORTIONS.mammoth,
    '3b：猛犸 carcass.totalPortions = EDIBLE_PORTIONS.mammoth（=' + mam.totalPortions + '）');
  const der = carcass.spawn({ kind: 'deer', x: PX + 20, y: PY + 20, source: 'hunt' });
  assert(der.totalPortions === carcass.EDIBLE_PORTIONS.deer,
    '3b：鹿 carcass.totalPortions = EDIBLE_PORTIONS.deer（=' + der.totalPortions + '）');

  // 3c shareTarget = floor(totalPortions × 成数 / 10)——数值比例，与 H1 同源
  carcass.setShare(mam, '阿禾', 3);
  assert(carcass.shareTarget(mam, '阿禾') === Math.floor(7200 * 3 / 10),
    '3c：猛犸 3 成 = floor(7200×3/10)=' + Math.floor(7200 * 3 / 10) + '（实际=' + carcass.shareTarget(mam, '阿禾') + '）');
  carcass.setShare(der, '阿禾', 4);
  assert(carcass.shareTarget(der, '阿禾') === Math.floor(140 * 4 / 10),
    '3c：鹿 4 成 = floor(140×4/10)=' + Math.floor(140 * 4 / 10) + '（实际=' + carcass.shareTarget(der, '阿禾') + '）');

  // 3d 十成凑满 = 整头：两人 5:5 合起来等于 totalPortions
  carcass.clearShare(mam);
  carcass.setShare(mam, '阿禾', 5);
  carcass.setShare(mam, '阿甲', 5);
  assert(carcass.shareTarget(mam, '阿禾') + carcass.shareTarget(mam, '阿甲') === mam.totalPortions,
    '3d：5 成 + 5 成 = 整头 totalPortions（=' + mam.totalPortions + '）');

  // 3e 成数夹在 1..10
  carcass.setShare(mam, '阿丙', 99);
  assert(carcass.getShare(mam, '阿丙') === 10, '3e：成数 >10 夹到 10');
  carcass.setShare(mam, '阿丙', 0);
  assert(carcass.getShare(mam, '阿丙') === 1, '3e：成数 <1 夹到 1');
}

// ================================================================
// 4. 与 H2 取肉打通：托管分肉走 carcass.carve，remaining↓ == allocTaken↑
// ================================================================
console.log('== 4. 托管分肉与 H2 取肉同一条 carcass.carve 路 ==');
{
  // 造一具中等尸体（原牛 420 份），阿禾 6 成
  const c = carcass.spawn({ kind: 'aurochs', x: PX + 30, y: PY + 30, source: 'hunt' });
  carcass.setShare(c, '阿禾', 6);
  const target = carcass.shareTarget(c, '阿禾');   // floor(420*6/10)=252
  assert(target === 252, '4a：原牛 6 成 target=252（=' + target + '）');

  // 起托管分肉
  pm.x = c.x; pm.y = c.y;
  pm.carveAt = Date.now() - 3600 * 1000;   // 攒满 1h 割肉额度（carveAt=0 会被 || 当 falsy 回退成 now）
  pm.allocTask = { carcassId: c.id, startedAt: Date.now() };
  const remBefore = c.remaining;
  const evs = world.tickAllocate([pm]);
  const remAfter = c.remaining;
  const got = carcass.takenBy(c, '阿禾');
  assert(remBefore - remAfter > 0, '4b：一轮 tick 后 remaining 下降（' + remBefore + '→' + remAfter + '）');
  assert(got === remBefore - remAfter,
    '4b：allocTaken 增量 == remaining 减量（=' + got + '，同一条 carve 路）');
  // 托管把肉放进了背包（addFoodToBag）
  const foodInBag = (pm.inventory || []).some(i => i && i.type === 'food' && (i.portions || 0) > 0);
  assert(foodInBag, '4b：割下的肉进了 player.inventory（与手动取肉同路）');
  world.stopCurrentWork(pm.id);
}

// ================================================================
// 5. 三件均在 permit.CLUTCH（在线专属，离线恒不推进）
// ================================================================
console.log('== 5. permit.CLUTCH：三件在线专属 ==');
{
  assert(permit.isClutch(permit.REPAIR_TRAP), '5a：repair:trap ∈ CLUTCH');
  assert(permit.isClutch(permit.HAUL_STONE_BALL), '5a：haul:stone_ball ∈ CLUTCH');
  assert(permit.isClutch(permit.BUTCHER_ALLOCATE), '5a：butcher:allocate ∈ CLUTCH');
  // 在线 true / 离线 false（即便伪造存档许可）
  assert(permit.hasPermit({ online: true }, permit.REPAIR_TRAP) === true, '5b：在线 hasPermit=true');
  assert(permit.hasPermit({ online: false, offlinePermit: { 'repair:trap': true } }, permit.REPAIR_TRAP) === false,
    '5b：离线即便伪造许可，hasPermit=false（离合硬约束）');
}

// ================================================================
// 6. 玩家可见文案零裸数（铁律 1）：托管起头/推进文案无阿拉伯数字、无裸"份"
// ================================================================
console.log('== 6. 托管文案零裸数（铁律 1）==');
{
  // 6a 起托管三件文案
  haul.state.caches = [];
  pm.inventory = [];
  haul.dump(pm);
  const hostHaulTxt = (haul.hostHaul(pm).lines || []).join('');
  assert(!/\d/.test(hostHaulTxt), '6a：hostHaul 文案无阿拉伯数字');
  assert(!/份/.test(hostHaulTxt), '6a：hostHaul 文案无裸"份"');

  // 6b 分配约定文案（describeAlloc）
  const c = carcass.spawn({ kind: 'deer', x: PX + 40, y: PY + 40, source: 'hunt' });
  carcass.setShare(c, '阿禾', 3);
  const descTxt = carcass.describeAlloc(c, pm).join('');
  assert(!/份/.test(descTxt), '6b：describeAlloc 文案无裸"份"（=' + descTxt.slice(0, 40) + '…）');
  // 注意：成数是 §3.5 点名允许的数值（"三成"），用汉字，不出现阿拉伯数字
  assert(!/\d/.test(descTxt), '6b：describeAlloc 文案无阿拉伯数字（成数用汉字）');

  // 6c hostRepair 起头文案
  for (const t of traps.allTraps()) traps.removeTrap(t.id);
  traps.addTrap({ id: 'h7_pit2', type: 'big_pit', name: '猎象陷坑', x: PX, y: PY,
    ownerId: pm.id, ownerName: pm.name, trapState: 'broken', createdAt: Date.now() });
  const rr = trapRepair.hostRepair(pm);
  const repairTxt = (rr.lines || []).join('');
  assert(!/\d/.test(repairTxt), '6c：hostRepair 文案无阿拉伯数字');
  trapRepair.stopRepairHosting(pm);
  traps.removeTrap('h7_pit2');
  haul.state.caches = [];
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
