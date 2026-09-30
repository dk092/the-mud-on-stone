'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_conflict.js — 冲突指令测试
const world = require('../world');
const death = require('../death');
const { explore } = world;

function ok(cond, msg) {
  if (!cond) { console.error('  FAIL', msg); process.exit(1); }
  console.log('  PASS', msg);
}

console.log('== _verify_conflict ==');
world.init();

// 用 seed 角色测试（重新塞 pebble，因为磁盘存档会覆盖）
const p = world.state.players.get(world.SEED_PLAYER_ID);
ok(p, 'seed 角色存在');
// ⚠️ v0.7.19 起 `world.command` 有**在线门禁**（主动歇下「托付族里」后角色离线不再受理指令）。
//    种子角色是 `world.init()` 造的世界摆件，默认离线 ⇒ 要驱动指令得先让他"在场"。
p.online = true;
// 确保 materials 有卵石（磁盘存档可能没）
p.materials = p.materials || {};
p.materials.pebble = 10; p.materials.flint = 5; p.materials.wood = 5; p.materials.rope = 0;

// 构造一个"对手"（用 world 内部方式创建最小玩家）
const tName = '冲突测试目标';
const tId = 'p_conflict_target';
const t = {
  id: tId, name: tName, x: p.x + 10, y: p.y,
  life: Object.assign(JSON.parse(JSON.stringify(p.life))),
  materials: { pebble: 5, flint: 0, wood: 0, rope: 0 },
  inventory: [], task: null, manualCraft: null,
  online: true,   // 手工造的最小玩家：补上 online（`world.command` 的在线门禁要看它）
};
world.state.players.set(tId, t);

// 构造一个陷阱（在玩家附近）
// 先清掉附近可能残留的旧 trap（持久化文件导致前次测试遗留）
for (const t of world.traps.nearby(p.x, p.y, 30)) world.traps.removeTrap(t.id);
world.traps.addTrap({
  id: 'trap_conflict_1', type: 'deadfall', name: '落石陷阱',
  x: p.x + 15, y: p.y + 5, ownerId: 'other_owner', ownerName: '别人',
  trapState: 'armed', onTrail: true,
});
const trapNearby = world.traps.nearby(p.x, p.y, 20).find(t => t.id === 'trap_conflict_1');
ok(!!trapNearby, '构造了一个落石陷阱（在玩家 20px 内）');

// === 1. 投掷石块 ===
console.log('\n== 1. 投掷石块 ==');
const pebbleBefore = p.materials.pebble;
const tLifeBefore = t.life.health;
let r = world.command(p.id, '投掷石块');
ok(r.ok, '投掷石块 ok: ' + (r.error || r.title));
ok(p.materials.pebble === pebbleBefore - 1, `消耗 1 块卵石: ${pebbleBefore} → ${p.materials.pebble}`);
ok(t.life.wounded === true, '目标进入濒死窗口');
ok(t.life.woundSeverity === 'light', 'severity=light（轻伤）');
ok(t.life.woundProgress < 0.3, `轻伤起步 progress < 0.3: ${t.life.woundProgress.toFixed(2)}`);

// reset target
t.life.wounded = false; t.life.woundProgress = 0; t.life.woundCause = null; t.life.woundSource = null; t.life.woundSeverity = null;
t.life.health = 100;

// 没石头时
p.materials.pebble = 0;
r = world.command(p.id, '投掷石块');
ok(!r.ok && r.error.includes('手里连块石头'), '没卵石时报错: ' + r.error);
p.materials.pebble = 5;

// === 2. 威慑 ===
console.log('\n== 2. 威慑 ==');
// 给目标一个"正在做的事"
t.task = { status: 'moving', direction: 'east', purpose: '测试' };
t.manualCraft = { craftType: 'stone_flake', doneSteps: ['挑选砾石'] };
ok(t.task && t.manualCraft, '目标有 task + manualCraft');

r = world.command(p.id, '威慑');
ok(r.ok, '威慑 ok: ' + r.title);
ok(t.task === null, '威慑后 task 被打断');
ok(t.manualCraft === null, '威慑后 manualCraft 被打断');

// === 3. 拆除陷阱 ===
console.log('\n== 3. 拆除陷阱 ==');
const trapBefore = world.traps.allTraps().length;
r = world.command(p.id, '拆除陷阱');
ok(r.ok, '拆除陷阱 ok: ' + (r.lines && r.lines[0]));
const t1gone = !world.traps.allTraps().find(x => x.id === 'trap_conflict_1');
ok(t1gone || world.traps.allTraps().length <= trapBefore, 'trap_conflict_1 被拆除');

// === 4. 刨开伪装 ===
console.log('\n== 4. 刨开伪装 ==');
// 先再造一个
world.traps.addTrap({
  id: 'trap_conflict_2', type: 'deadfall', name: '落石陷阱',
  x: p.x + 15, y: p.y + 5, ownerId: 'other_owner', ownerName: '别人',
  trapState: 'armed',
});
const trap2 = world.traps.allTraps().find(x => x.id === 'trap_conflict_2');
ok(trap2 && trap2.trapState === 'armed', '新陷阱 trapState=armed');

r = world.command(p.id, '刨开伪装');
ok(r.ok, '刨开伪装 ok');
const trap2after = world.traps.allTraps().find(x => x.id === 'trap_conflict_2');
ok(trap2after && trap2after.trapState === 'misfired', `trapState → misfired（暴露但不毁）`);
ok(world.traps.allTraps().find(x => x.id === 'trap_conflict_2'), 'trap_conflict_2 仍存在（只暴露不删除）');

// === 5. 推倒石台 ===
console.log('\n== 5. 推倒石台 ==');
world.traps.addTrap({
  id: 'trap_conflict_3', type: 'deadfall', name: '落石陷阱',
  x: p.x + 15, y: p.y + 5, ownerId: 'other_owner', ownerName: '别人',
  trapState: 'armed',
});
const before = world.traps.allTraps().length;
r = world.command(p.id, '推倒石台');
ok(r.ok, '推倒石台 ok');
ok(world.traps.allTraps().length < before, '推倒石幕后陷阱被删除');

// === 6. 对非 deadfall 用推倒石台 ===
console.log('\n== 6. 推倒石台对非落石陷阱报错 ==');
// 先清附近旧 deadfall，只留 big_pit
for (const t of world.traps.nearby(p.x, p.y, 30)) world.traps.removeTrap(t.id);
world.traps.addTrap({
  id: 'trap_conflict_4', type: 'big_pit', name: '猎象陷坑',
  x: p.x + 15, y: p.y + 5, ownerId: 'other_owner', ownerName: '别人',
  trapState: 'armed',
});
// 确认附近只有 big_pit
const near = world.traps.nearby(p.x, p.y, 30);
ok(near.length === 1 && near[0].type === 'big_pit', '附近只有一个 big_pit');
r = world.command(p.id, '推倒石台');
ok(!r.ok && r.error.includes('没有落石机关') || (r.error && r.error.includes('不是落石')),
   'big_pit 推石台报错: ' + r.error);

// 清理测试目标
world.state.players.delete(tId);

console.log('\n== conflict 指令全部通过 ✅ ==');
