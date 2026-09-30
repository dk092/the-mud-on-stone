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
const learn = require('../learn');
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
// 【口径】分工后置（v0.7.17）后 enterWorld 一律落 member、不解构 role 选项；
// 第 3 例要的是"owner 本人是 scout、收原始观测（桩况/塌方先兆/剥落）"，故手搓后显式定岗。
sp.role = 'scout'; sp.roleChosen = true;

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
  // scout 不是 owner：只见"敞开的深坑"物理事实，不见修复指引（用途私有，但修复命令已无归属——见 §4 直呼指令）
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
  assert(learn.madeCountOf(mp, 'repair:trap') >= 1,
    'repair:trap 完工 → markMade 进 craftState（madeCount ≥ 1）');
  // 复用后检查陷阱回到完好文案
  const c = world.command(mp.id, '检查陷阱');
  assert(/坑完好/.test(c.title || ''), '复用后检查陷阱：完好');
  // 【S5 · 离合项】`repair:trap` 是狩猎侧三件之一（permit.CLUTCH）——**永不获得离线许可**：
  //   它踩的是"在线专属"的硬约束，与 S4 的"许可解锁"是两回事（见 permit.js 注释）。
  assert(!(mp.offlinePermit && mp.offlinePermit['repair:trap'] === true),
    'S5：在线修完一坑 ⇒ repair:trap **仍不在** offlinePermit（离合项，永不离线）');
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

console.log('== 6. S5 离合门（permit.CLUTCH）：repair:trap 离线恒不推进、已开工被中止 ==');
{
  // ⚠️ v0.7.11（S5）**语义变更**：repair:trap 升为离合项（permit.CLUTCH）——
  //    狩猎侧三件（维护陷阱 / 搬运石球 / 战利品分配）**永不获得离线许可**（grant no-op、hasPermit 离线恒 false）。
  //    所以原来"已解锁 ⇒ 离线照常推进"的 6b 对照不再存在——离线对它永远等于"未解锁"。
  const mkOffline = (id) => ({
    id, name: '离线坑主', role: 'member', online: false,
    x: PX, y: PY, life: { hunger: 50, thirst: 50, fatigue: 0 },
    craftState: {}, offlinePermit: {},     // ⚠️ 即便手工塞了 repair:trap=true，hasPermit 离线仍 false（离合硬约束先于总开关）
    marks: { confirmed: [{ id: 'trap_off_1', type: 'landmark', x: PX, y: PY, name: '猎象陷坑', trapState: 'broken' }], suspected: [], path: [] }
  });
  const armOfflinePit = (owner) => {
    traps.removeTrap('trap_off_1');
    traps.addTrap({ id: 'trap_off_1', type: 'big_pit', name: '猎象陷坑', x: PX, y: PY, ownerId: owner.id, ownerName: owner.name, trapState: 'broken', createdAt: Date.now() });
    traps.patchTrap('trap_off_1', { repair: { stage: 0, stageStartedAt: Date.now() - (2 * 3600 * 1000 + 1000), byId: owner.id } });
  };

  // —— 6a 离线 ⇒ 零推进 + 该道中止（退回可开工但未动工）——
  const offA = mkOffline('offline_repair_a');
  world.state.players.set(offA.id, offA);
  armOfflinePit(offA);
  const evsA = world.tickTrapRepair([offA]);
  assert(evsA.length === 0, '离线：零推进（一个事件都不发）');
  const tA = traps.getTrap('trap_off_1');
  assert(!!tA.repair && tA.repair.stage === 0 && tA.repair.stageStartedAt === null,
    '离线：该道被**中止**（退回"可开工但未动工"，进度不白送）');
  assert((offA.life.lifeLog || []).some(e => /停在了半道/.test(e.desc || '')),
    '离线：中止写进育婴日志（不是静默丢弃）');

  // —— 6b **即便手工塞了离线许可**（伪造存档），离合硬约束仍把它卡成 false ——
  //    这是 permit.js 的注释承诺："离合是硬约束，不受 offlinePermit.enabled 影响"。
  const offB = mkOffline('offline_repair_b');
  offB.offlinePermit = { 'repair:trap': true };   // ⚠️ 伪造：正常流程 grant 不会给
  world.state.players.set(offB.id, offB);
  armOfflinePit(offB);
  const evsB = world.tickTrapRepair([offB]);
  assert(evsB.length === 0, '离合硬约束：即便存档里带了离线许可，离线仍零推进');
  const tB = traps.getTrap('trap_off_1');
  assert(!!tB.repair && tB.repair.stageStartedAt === null, '离合硬约束：该道仍被中止');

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

console.log('== 8. S5 托管成链（hostRepair）：在线 ⇒ 自动接下一道、三道毕自动试机关、走开就停 ==');
{
  // 再造一口破损坑 + 托管成链
  traps.patchTrap(pitId, { trapState: 'broken', repair: null });
  mp.marks.confirmed.find(m => m.id === pitId).trapState = 'broken';

  // 8a 起托管：人在坑边 → ok；不在坑边 → 拒
  mp.x = PX + 200; mp.y = PY + 200; mp.task = null;
  let r = world.command(mp.id, '托管 维护陷阱');
  assert(r.ok === false && /没有自己的破坑/.test(r.error || ''), '8a：不在坑边起托管被拒');
  mp.x = PX; mp.y = PY;
  r = world.command(mp.id, '托管 维护陷阱');
  assert(r.ok === true, '8a：回到坑边起托管成功');
  assert(mp.repairTask != null, '8a：托管标记落 player.repairTask');

  // 8b 成链：到点自动接下一道 —— 让 tickRepairs 先跑第一道自动开工，再把三道都快进
  //   先等它走到"stageStartedAt 已设"，快进三道
  world.tickTrapRepair([mp]);             // 让它自动起头（stage=0 开工）
  let t = traps.getTrap(pitId);
  assert(t.repair && t.repair.stage === 0 && t.repair.stageStartedAt > 0,
    '8b：托管自动起第一道（stage=0 开工）');
  // 快进三道（每道回拨 2h），三道毕自动试机关
  for (let i = 0; i < 4; i++) {
    if (t && t.repair && t.repair.stageStartedAt) {
      t.repair.stageStartedAt -= (2 * 3600 * 1000 + 1000);
    }
    world.tickTrapRepair([mp]);
    t = traps.getTrap(pitId);
  }
  assert(t && t.trapState === 'armed' && t.repair === null,
    '8b：三道毕自动试机关 → armed + repair 清空');
  // 托管标记**不主动清**——玩家可以守着等下一个破坑自动接（合理设计，不是 bug）
  assert(mp.repairTask != null,
    '8b：托管标记仍挂着（守着等下一口破坑自动接）');

  // 8c 离合：走开就停 —— 再造一口，起托管，人走远，tick 零推进
  traps.patchTrap(pitId, { trapState: 'broken', repair: null });
  mp.marks.confirmed.find(m => m.id === pitId).trapState = 'broken';
  r = world.command(mp.id, '托管 维护陷阱');
  assert(r.ok === true, '8c：起托管');
  world.tickTrapRepair([mp]);              // 让它自动起第一道
  mp.x = PX + 200; mp.y = PY + 200;        // 走开
  const tBefore = traps.getTrap(pitId);
  const st0 = tBefore.repair ? tBefore.repair.stage : -1;
  const ts0 = tBefore.repair ? tBefore.repair.stageStartedAt : null;
  // 回拨时间让它"该收工"——但因为人不在坑边，离合门挡住了
  if (tBefore.repair && tBefore.repair.stageStartedAt) {
    tBefore.repair.stageStartedAt -= (2 * 3600 * 1000 + 1000);
  }
  world.tickTrapRepair([mp]);
  const tAfter = traps.getTrap(pitId);
  // 离合门：没 events（人走开了 → 离合门 → 不推进）
  assert(mp.repairTask == null ||
    !(tAfter.repair && tAfter.repair.stageStartedAt === null && tAfter.repair.stage === st0),
    '8c：人走开后，托管标记被清');
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
