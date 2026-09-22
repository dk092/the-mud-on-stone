'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_trap_repair.js - 大坑"触发→破损→修复→复用"状态机验证
// 覆盖 docs/trap-reuse-and-mammoth-memory.md §二：触发不报废转 broken、
// 修复四道指令按序推进、跳序/重复被拒、扰动累加、共享层与私有 mark 同步。
const world = require('../world');
const traps = require('../traps');
world.init();

const fakeSocket = { data: {}, emit() {} };
let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

// —— 造玩家：member + scout ——
const rm = world.enterWorld(fakeSocket, { name: '修坑人', role: 'member' });
const rs = world.enterWorld(fakeSocket, { name: '察坑人', role: 'scout' });
const mp = world.state.players.get(rm.player.id);
const sp = world.state.players.get(rs.player.id);

// —— 干净场地：把两人挪到同一片开阔地 ——
const PX = 400, PY = 300;
for (const p of [mp, sp]) { p.x = PX; p.y = PY; p.task = null; p.life.fatigue = 0; p.building = null; p.craft = null; }
mp.marks = mp.marks || { confirmed: [], suspected: [], path: [] };

// —— 造一口完好大坑（直接落共享层 + 私有 mark，不走跨日施工）——
const pitId = `trap_${mp.id}_repair`;
traps.addTrap({ id: pitId, type: 'big_pit', name: '猎象陷坑', x: PX, y: PY, ownerId: mp.id, ownerName: mp.name, trapState: 'armed', createdAt: Date.now() });
mp.marks.confirmed.push({ id: pitId, type: 'landmark', x: PX, y: PY, name: '猎象陷坑' });

console.log('== 1. 完好坑：检查陷阱给"坑完好"隐蔽确认 ==');
{
  const c = world.command(mp.id, '检查陷阱');
  assert(c.ok === true, '检查陷阱受理');
  assert(/坑完好/.test(c.title || ''), '完好坑标题：' + c.title);
  const txt = (c.lines || []).join('');
  assert(!/修整坑壁/.test(txt), '完好坑不引导修复');
}

console.log('== 2. 触发即破损（模拟 checkHerdPitCollisions 的落坑转换）==');
{
  // 直接按 world.checkHerdPitCollisions 落坑分支的语义打补丁：转 broken + uses++ + repair 清空
  traps.patchTrap(pitId, { trapState: 'broken', uses: 1, repair: null });
  mp.marks.confirmed.find(m => m.id === pitId).trapState = 'broken';
  const t = traps.getTrap(pitId);
  assert(t && t.trapState === 'broken', '共享层转 broken');
  assert(t.uses === 1, 'uses 累加为 1');
  assert(mp.marks.confirmed.some(m => m.id === pitId), '私有 mark 保留（不再删除）');
  const c = world.command(mp.id, '检查陷阱');
  assert(/坑破了/.test(c.title || ''), '检查陷阱：破损诊断标题 ' + c.title);
  assert(/修整坑壁/.test((c.lines || []).join('')), 'member 破损诊断引导第一步');
}

console.log('== 3. scout 视角：原始观测（塌方先兆/桩况）==');
{
  const c = world.command(sp.id, '检查陷阱');
  // scout 不是 owner：只见"敞开的深坑"物理事实，不见修复指引（知识私有）
  assert(c.ok === true, '非 owner 检查陷阱受理');
  assert(/敞开的深坑/.test(c.title || ''), '非 owner 只见物理事实 ' + c.title);
  assert(!/修整坑壁/.test((c.lines || []).join('')), '非 owner 不获修复指引');
  assert(((c.lines || []).join('')).indexOf(mp.name) < 0, '不暴露 owner 名字');
  // owner 是 scout 的场景：另造一口 scout 的破损坑
  const pit2 = `trap_${sp.id}_repair`;
  traps.addTrap({ id: pit2, type: 'big_pit', name: '猎象陷坑', x: PX + 4, y: PY + 4, ownerId: sp.id, ownerName: sp.name, trapState: 'broken', createdAt: Date.now() });
  sp.marks.confirmed.push({ id: pit2, type: 'landmark', x: PX + 4, y: PY + 4, name: '猎象陷坑', trapState: 'broken' });
  const c2 = world.command(sp.id, '检查陷阱');
  const t2 = (c2.lines || []).join('|');
  assert(/塌方|剥落|桩况/.test(t2), 'scout owner 得原始观测：' + t2.slice(0, 60) + '…');
  // 清理第二口坑，后面用第一口
  traps.removeTrap(pit2);
  sp.marks.confirmed = sp.marks.confirmed.filter(m => m.id !== pit2);
}

console.log('== 4. 修复工序：跳序被拒、按序推进（真实时间快进=回拨 stageStartedAt）==');
{
  // 跳序：未开工直接夯实 → 拒
  let r = world.command(mp.id, '夯实土层');
  assert(r.ok === false, '未开工先夯实被拒');
  assert(/修整坑壁/.test(r.error || ''), '提示先修整坑壁');
  // 未开工先试机关 → 拒
  r = world.command(mp.id, '试机关');
  assert(r.ok === false, '未修就试机关被拒');
  // 开工第一道
  r = world.command(mp.id, '修整坑壁');
  assert(r.ok === true, '修整坑壁开工');
  let t = traps.getTrap(pitId);
  assert(t.repair && t.repair.stage === 0 && t.repair.stageStartedAt > 0, 'repair 进度落共享层');
  assert(t.disturbance === 1, '开工扰动 +1（=' + t.disturbance + '）');
  // 重复喊 → 进行中叙事，不重开
  r = world.command(mp.id, '修整坑壁');
  assert(r.ok === true && /进行中/.test(r.title || ''), '重复喊同一道给进行中');
  // 快进：回拨 stageStartedAt 再 tick
  t.repair.stageStartedAt -= (2 * 3600 * 1000 + 1000);
  let evs = world.tickTrapRepair([mp]);
  assert(evs.length === 1, '第一道完成产生事件');
  assert(/修整坑壁·成了/.test(evs[0].title || ''), '完成标题：' + evs[0].title);
  t = traps.getTrap(pitId);
  assert(t.repair.stage === 1 && t.repair.stageStartedAt === null, '推进到待夯实（stage=1，待开工）');
  // 未到时点 tick 不推进
  world.command(mp.id, '夯实土层');
  t = traps.getTrap(pitId);
  evs = world.tickTrapRepair([mp]);
  assert(evs.length === 0, '未到时点不推进');
  t.repair.stageStartedAt -= (1.5 * 3600 * 1000 + 1000);
  evs = world.tickTrapRepair([mp]);
  assert(evs.length === 1 && t.repair.stage === 2, '夯实土层完成 → 待覆土');
  // 跳序：覆土未开工直接试机关 → 拒
  world.command(mp.id, '覆土伪装');
  t = traps.getTrap(pitId);
  t.repair.stageStartedAt -= (1 * 3600 * 1000 + 1000);
  evs = world.tickTrapRepair([mp]);
  assert(evs.length === 1 && t.repair.stage === 3, '覆土伪装完成 → 待试机关');
  const dBefore = t.disturbance;
  r = world.command(mp.id, '试机关');
  assert(r.ok === true, '试机关受理');
  t = traps.getTrap(pitId);
  assert(t.trapState === 'armed', '试机关后恢复 armed（复用）');
  assert(t.repair === null, 'repair 清空');
  assert(t.disturbance === dBefore + 1, '试机关扰动 +1（=' + t.disturbance + '）');
  const mk = mp.marks.confirmed.find(m => m.id === pitId);
  assert(mk && mk.trapState === 'armed', '私有 mark 同步回 armed');
  // 复用后检查陷阱回到完好文案
  const c = world.command(mp.id, '检查陷阱');
  assert(/坑完好/.test(c.title || ''), '复用后检查陷阱：完好');
  // 【S4 §3.7 第 4 条 b】在线把"破损→修复→复用"整个来回跑通一次 ⇒ 解锁 `repair:trap`
  //   （离线完成不解锁 —— 那道门写在 permit.grant 内部，见 _verify_offline_permit.js §5e）
  assert(mp.offlinePermit && mp.offlinePermit['repair:trap'] === true,
    'S4：在线修完一坑 ⇒ repair:trap 解锁（离线才轮到 caretaker 接着干）');
}

console.log('== 5. 守卫：building 冲突 / 赶路中 ==');
{
  // 再造一口破损坑
  traps.patchTrap(pitId, { trapState: 'broken', repair: null });
  mp.marks.confirmed.find(m => m.id === pitId).trapState = 'broken';
  mp.building = { type: 'big_pit', stageIndex: 1, stageStartedAt: 0, startedAtStage: 0, auto: false, planned: {}, fails: 0, mileIdx: 0 };
  let r = world.command(mp.id, '修整坑壁');
  assert(r.ok === false && /没干完的活/.test(r.error || ''), '有在建工程时修坑被拒');
  mp.building = null;
  mp.task = { status: 'moving' };
  r = world.command(mp.id, '修整坑壁');
  assert(r.ok === false && /赶路/.test(r.error || ''), '赶路中修坑被拒');
  mp.task = null;
  // 离开坑边 → 放行（返回 null → 落到别处，不误接管）
  mp.x = PX + 200; mp.y = PY + 200;
  r = world.command(mp.id, '修整坑壁');
  assert(r && r.ok === false && !/赶路|没干完/.test(r.error || ''), '远离坑边不接管（走到别处给普通施工提示）');
  mp.x = PX; mp.y = PY;
}

console.log('== 6. 离线许可（S4 §3.7）：未解锁 ⇒ 离线零推进 + 该道中止；已解锁 ⇒ 对照照常推进 ==');
{
  // ⚠️ 本节在 v0.7.10（S4）**改写了断言**：旧版只断言"离线照常推进"，那正是 S4 要改掉的行为。
  //    现在必须**两个方向都断言**——只测"未解锁不推进"会漏掉"顺手把离线一刀切禁掉"的假绿（§十一 命门断言）。
  const mkOffline = (id, permitFlag) => ({
    id, name: '离线坑主', role: 'member', online: false,
    x: PX, y: PY, life: { hunger: 50, thirst: 50, fatigue: 0 },
    craftState: {},                                   // 会没会（本节与这条线无关：repair:trap 不靠"会了"解锁）
    offlinePermit: permitFlag ? { 'repair:trap': true } : {},
    marks: { confirmed: [{ id: 'trap_off_1', type: 'landmark', x: PX, y: PY, name: '猎象陷坑', trapState: 'broken' }], suspected: [], path: [] }
  });
  const armOfflinePit = (owner) => {
    traps.removeTrap('trap_off_1');
    traps.addTrap({ id: 'trap_off_1', type: 'big_pit', name: '猎象陷坑', x: PX, y: PY, ownerId: owner.id, ownerName: owner.name, trapState: 'broken', createdAt: Date.now() });
    // 直接在共享层模拟"已开工、且已到点"（离线不能喊指令）
    traps.patchTrap('trap_off_1', { repair: { stage: 0, stageStartedAt: Date.now() - (2 * 3600 * 1000 + 1000) } });
  };

  // —— 6a 未解锁（默认）：离线零推进，且"已开工未干完"的那一道被中止 ——
  const offA = mkOffline('offline_repair_a', false);
  world.state.players.set(offA.id, offA);
  armOfflinePit(offA);
  const evsA = world.tickTrapRepair([offA]);
  assert(evsA.length === 0, '未解锁：离线零推进（一个事件都不发）');
  const tA = traps.getTrap('trap_off_1');
  assert(!!tA.repair && tA.repair.stage === 0 && tA.repair.stageStartedAt === null,
    '未解锁：该道被**中止**（退回"可开工但未动工"，进度不白送）');
  assert((offA.life.lifeLog || []).some(e => /停在了半道/.test(e.desc || '')),
    '未解锁：中止写进育婴日志（回归简报里玩家能看到，不是静默丢弃）');

  // —— 6b 已解锁（对照）：离线照常推进 ——（防"把离线一刀切禁掉"的假绿）
  const offB = mkOffline('offline_repair_b', true);
  world.state.players.set(offB.id, offB);
  armOfflinePit(offB);
  const evsB = world.tickTrapRepair([offB]);
  assert(evsB.length === 1, '已解锁（对照）：离线照常推进');
  const tB = traps.getTrap('trap_off_1');
  assert(!!tB.repair && tB.repair.stage === 1, '已解锁（对照）：推进到 stage=1');

  traps.removeTrap('trap_off_1');
  world.state.players.delete(offA.id);
  world.state.players.delete(offB.id);
}

console.log('== 7. 持久化：repair/uses/disturbance 随 traps.json 落盘 ==');
{
  traps.patchTrap(pitId, { repair: { stage: 2, stageStartedAt: Date.now() }, uses: 3, disturbance: 7 });
  const raw = JSON.parse(_vdFs.readFileSync(traps.FILE, 'utf8'));
  const saved = raw.traps.find(x => x.id === pitId);
  assert(saved && saved.repair && saved.repair.stage === 2, 'repair 落盘');
  assert(saved.uses === 3 && saved.disturbance === 7, 'uses/disturbance 落盘');
  // 重新 load 能还原（模拟重启）
  traps.load();
  const reloaded = traps.getTrap(pitId);
  assert(reloaded && reloaded.repair && reloaded.repair.stage === 2 && reloaded.uses === 3, 'load() 还原修复进度');
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
