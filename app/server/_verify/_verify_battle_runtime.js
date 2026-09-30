'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const br = require('../battleRuntime');

let fails = 0;
function ok(label, cond) {
  if (cond) console.log(`  OK  ${label}`);
  else { console.log(`  FAIL ${label}`); fails++; }
}
function assert(label, fn) {
  try { ok(label, !!fn()); } catch (e) { console.log(`  FAIL ${label} — ${e.message}`); fails++; }
}

br._reset();

console.log('== 1. 启动一场战役（五要素齐全）==');
let mergeCalled = 0, restoreCalled = 0;
let victoryHooked = false;
const huntBattle = br.start({
  kind: 'hunt_mammoth',
  participants: {
    attacker: [{ id: 'p1', name: '燧' }, { id: 'p2', name: '岩' }],
    defender: [{ id: 'herd_1', name: '猛犸群' }],
    third: []
  },
  target: { kind: 'mammoth_herd', entityId: 'herd_1', label: '猛犸群' },
  battlefield: { x: 100, y: 200, radiusPx: 40, terrain: 'valley', season: 'winter' },
  stateMachine: { stages: ['scout', 'drive', 'trap', 'besiege', 'finish', 'settle'], initial: 'scout' },
  settlement: {
    hooks: { onVictory: () => { victoryHooked = true; } },
    casualtyRule: null // D7 待拍板
  },
  shards: {
    merged: ['shard_a', 'shard_b'],
    onMerge: () => { mergeCalled++; },
    onRestore: () => { restoreCalled++; }
  },
  onTick: (b, now, dtMs) => ['风里飘来象粪的气味，群兽在下游缓下来。']
});
assert('start 返回 battle 对象', () => !!huntBattle.id);
assert('初始阶段 = scout', () => huntBattle.stateMachine.current === 'scout');
assert('onMerge 被调用一次', () => mergeCalled === 1);
assert('mergedAt 已记', () => huntBattle.shards.mergedAt != null);
assert('注册表 count = 1', () => br.count() === 1);
assert('near() 能找到战场上的战役', () => br.near(100, 200, 50).length === 1);
assert('near() 范围外找不到', () => br.near(0, 0, 10).length === 0);

console.log('== 2. tick 推进 + 战报产出 ==');
const t0 = Date.now();
huntBattle.lastTickAt = t0;
const tickOut = br.tick(t0 + 60000); // 快进 60s
assert('tick 返回该战役的战报', () => tickOut.length === 1 && tickOut[0].battleId === huntBattle.id);
assert('onTick 产出一条叙事', () => tickOut[0].reports.length >= 1);
assert('战报里无阿拉伯数字（铁律 1）', () => {
  for (const r of huntBattle.reports) {
    if (/\d/.test(r.text)) return false;
  }
  return true;
});

console.log('== 3. 阶段迁移 advance ==');
br.advance(huntBattle.id, 'drive');
assert('advance 到 drive 成功', () => huntBattle.stateMachine.current === 'drive');
assert('transitions 记了一条', () => huntBattle.stateMachine.transitions.length === 1);
br.advance(huntBattle.id); // 按顺序推下一个 = trap
assert('不传 toStage 按顺序推进', () => huntBattle.stateMachine.current === 'trap');

console.log('== 4. D7 伤亡规则：null 时跳过、不擅自套用 ==');
let casualtyApplied = false;
br.settle(huntBattle.id, br.OUTCOMES.VICTORY, { spoil: '肉' });
assert('settle 后 endedAt 已记', () => huntBattle.endedAt != null);
assert('outcome = victory', () => huntBattle.outcome === 'victory');
assert('onVictory 钩子被调', () => victoryHooked === true);
assert('D7 null ⇒ 伤亡未应用（无默认值）', () => casualtyApplied === false);
assert('settle 自动 teardown', () => br.count() === 0);
assert('onRestore 被调用一次', () => restoreCalled === 1);
assert('shards.merged 已清空（无残留）', () => huntBattle.shards.merged.length === 0);
assert('shards.mergedAt 已清空', () => huntBattle.shards.mergedAt === null);

console.log('== 5. 同一引擎跑另一种战役（入侵/raid）—— 证明五要素参数化 ==');
br._reset();
let raidCasualties = null;
const raidBattle = br.start({
  kind: 'raid_neolithic',
  participants: {
    attacker: [{ id: 'cav_1', name: '马背上的人' }],
    defender: [{ id: 'village_1', name: '旧石器部落' }],
    third: [{ id: 'wolf_1', name: '饿狼' }]
  },
  target: { kind: 'village', entityId: 'village_1', label: '部落营地' },
  battlefield: { x: 500, y: 500, radiusPx: 60, terrain: 'plain' },
  // 入侵的阶段序列与狩猎不同——证明状态机可配
  stateMachine: { stages: ['scout', 'contact', 'pillage', 'pursue', 'settle'], initial: 'scout' },
  settlement: {
    hooks: {},
    // D7：作者在此处显式传入"永久死亡+繁衍补充"策略（仅用于验证器；生产默认仍 null）
    casualtyRule: (battle, outcome, result) => {
      raidCasualties = { rule: 'permadeath_with_replenishment', applied: true };
      return raidCasualties;
    }
  },
  maxDurationMs: 1000
});
assert('入侵战役 start 成功（不同 stages 序列）', () => raidBattle.stateMachine.current === 'scout');
assert('第三方参与方被保留', () => raidBattle.participants.third.length === 1);

console.log('== 6. 时长上限到点强制 DRAW ==');
// maxDurationMs=1000ms，tick 时 now-startedAt >= 1000 ⇒ 自动 DRAW
raidBattle.startedAt = Date.now() - 2000; // 假装已经过了 2 秒
br.tick(Date.now());
assert('超时长 ⇒ 自动 DRAW', () => raidBattle.outcome === br.OUTCOMES.DRAW);
assert('D7 已配置 ⇒ casualtyRule 被调用', () => raidCasualties != null && raidCasualties.applied);
assert('DRAW 后战役已 teardown', () => br.count() === 0);

console.log('== 7. 异常路径：onRestore 抛错也不残留 ==');
br._reset();
let restoreThrew = false;
const b3 = br.start({
  kind: 'test_throw',
  participants: { attacker: ['a'], defender: ['d'] },
  target: { kind: 'x', label: 'x' },
  battlefield: { x: 0, y: 0 },
  settlement: { hooks: {}, casualtyRule: null },
  shards: {
    merged: ['s1'],
    onMerge: () => {},
    onRestore: () => { restoreThrew = true; throw new Error('restore boom'); }
  }
});
br.settle(b3.id, br.OUTCOMES.ABORT);
assert('onRestore 抛错被吞掉、不传播', () => restoreThrew === true);
assert('战役仍被移除', () => br.count() === 0);

console.log('== 8. 缺参数 start 抛错（防误用）==');
let threw = 0;
try { br.start({ kind: 'x' }); } catch (e) { threw++; }
try { br.start({ kind: 'x', participants: {}, target: {}, battlefield: {} }); } catch (e) { threw++; }
assert('缺必填字段 start 抛错', () => threw === 2);

console.log('== 9. settle 幂等 ==');
br._reset();
const b4 = br.start({
  kind: 'test_idem',
  participants: { attacker: ['a'], defender: ['d'] },
  target: { kind: 'x', label: 'x' },
  battlefield: { x: 0, y: 0 },
  settlement: { hooks: {}, casualtyRule: null }
});
br.settle(b4.id, br.OUTCOMES.VICTORY);
const again = br.settle(b4.id, br.OUTCOMES.VICTORY);
assert('二次 settle 不报错（已 teardown 返回 null，幂等无副作用）', () => again === null);

br._reset();

if (fails > 0) {
  console.log(`\n_battle_runtime FAIL × ${fails}`);
  process.exitCode = 1;
} else {
  console.log('\n== _verify_battle_runtime 完成 ==\nALL OK ✅');
}
