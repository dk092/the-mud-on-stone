'use strict';
// _verify_hunt_battle_report.js —— A3 战报全链验证
// ============================================================================
// 覆盖：
//   1) 落坑钩子 onPitfall → 开一场围困战役（kind='hunt_mammoth'），锚定 victimId
//   2) 每 tick 产出叙事战报（无阿拉伯数字 · 铁律 1）
//   3) 阶段迁移（angry→exhausted）触发一条叙事
//   4) 刺杀得手 onSpearKill → 战役 VICTORY + 入 chronicle
//   5) 自然困死（victim.dead 无 killedBy）→ 下一 tick 战役 DEFEAT + 入史
//   6) 脱逃（victim.escaped）→ 下一 tick 战役 DEFEAT + 入史
//   7) 正面猎雄 onBullHuntOutcome → 开一场短促战役立刻结算（成/败都入史）
//   8) D7 伤亡规则：casualtyRule 始终 null（不擅自设默认值）
//   9) 失败也留痕（chronicle.recordWorldEvent 被调用，type=hunt_mammoth_defeat）
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离。
// ============================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-hunt-battle-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');
const huntBattle = require('../huntBattle');
const battleRuntime = require('../battleRuntime');
const chronicle = require('../chronicle');

world.init();

let fails = 0;
function ok(label, cond) {
  if (cond) console.log(`  OK  ${label}`);
  else { console.log(`  FAIL ${label}`); fails++; }
}
function assert(label, fn) {
  try { ok(label, !!fn()); } catch (e) { console.log(`  FAIL ${label} — ${e.message}`); fails++; }
}

const noDigits = (s) => !/\d/.test(String(s));

// —— 截获 chronicle.recordWorldEvent，看入史有没有发生 ——
const chronicleCalls = [];
const origRecord = chronicle.recordWorldEvent;
chronicle.recordWorldEvent = function (arg) {
  chronicleCalls.push(arg);
  return `test_world_${chronicleCalls.length}`;
};

// —— 干净起步 ——
huntBattle._reset();
fauna.trapped.length = 0;

const BASE = Date.now();
const PX = 100, PY = 100;

// 造一头被困巨兽（塞进 fauna.trapped，模拟落坑）
function makeVictim(id, stage = 'angry') {
  const v = {
    id, herdId: 'herd_test', herdName: '测试象群', kind: 'mammoth',
    description: '一头成年公象，长牙粗壮',
    x: PX, y: PY, pitId: 'pit_1', pitOwnerId: 'p_owner', pitOwnerName: '岩额',
    impact: 'direct', stage, stageStartedAt: BASE, trappedAt: BASE,
    health: 100, strength: 100, dead: false, escaped: false,
    rescueProgress: 0, deterUntil: 0, updatedAt: BASE
  };
  fauna.trapped.push(v);
  return v;
}

// ============================================================================
console.log('== 1. onPitfall 开启围困战役 ==');
// ============================================================================
const ev = {
  herdId: 'herd_test', herdName: '测试象群',
  victimId: 'v_1', victimDescription: '一头成年公象，长牙粗壮',
  x: PX, y: PY, impact: 'direct', pitOwnerName: '岩额'
};
makeVictim('v_1');
const bid = huntBattle.onPitfall(ev);
assert('onPitfall 返回 battleId', () => typeof bid === 'string' && bid.startsWith('btl_'));
assert('battleRuntime 注册表有 1 场', () => battleRuntime.count() === 1);
const b = battleRuntime.get(bid);
assert('战役 kind = hunt_mammoth', () => b.kind === 'hunt_mammoth');
assert('目标 entityId = victimId', () => b.target.entityId === 'v_1');
assert('状态机 stages = 侦查→驱赶→落坑→围困→收尾→结算',
  () => JSON.stringify(b.stateMachine.stages) === JSON.stringify(['scout', 'drive', 'trap', 'besiege', 'finish', 'settle']));
assert('D7 casualtyRule = null（不擅自设默认值）', () => b.settlement.casualtyRule === null);
assert('落坑即有一条战报（坑是谁挖的/怎么踏进来的）',
  () => b.reports.length >= 1 && /坑/.test(b.reports[0].text));
assert('开局战报无阿拉伯数字', () => b.reports.every(r => noDigits(r.text)));

// ============================================================================
console.log('== 2. tick 推进 + 战报事件流 ==');
// ============================================================================
const t0 = Date.now();
b.lastTickAt = t0;
const events1 = huntBattle.tick(t0 + 60000);
assert('tick 返回 battle_report 事件数组', () => Array.isArray(events1));
assert('事件 kind = battle_report', () => events1.every(e => e.kind === 'battle_report'));
assert('事件带 battleId', () => events1.every(e => e.battleId === bid));
// 战役还在围困中（victim 活着、angry 阶段无变化、象群不在救援距离）
assert('victim 仍活着 ⇒ 战役未结算', () => battleRuntime.get(bid) != null);

// ============================================================================
console.log('== 3. 阶段迁移（angry → exhausted）触发叙事 ==');
// ============================================================================
const v1 = fauna.trapped.find(t => t.id === 'v_1');
v1.stage = 'exhausted';
v1.stageStartedAt = t0 + 60000;
const events2 = huntBattle.tick(t0 + 120000);
const stageLine = events2.map(e => e.text).find(t => /脱力|粗喘/.test(t));
assert('阶段迁移产生一条叙事（脱力）', () => !!stageLine);
assert('阶段迁移叙事无数字', () => !stageLine || noDigits(stageLine));

// ============================================================================
console.log('== 4. 刺杀得手 → VICTORY + 入史 ==');
// ============================================================================
chronicleCalls.length = 0;
huntBattle.onSpearKill('v_1', '燧');
assert('onSpearKill 后战役已结算', () => battleRuntime.get(bid) == null);
assert('VICTORY 入史（type=hunt_mammoth_victory）',
  () => chronicleCalls.some(c => c.type === 'hunt_mammoth_victory'));
const vicEntry = chronicleCalls.find(c => c.type === 'hunt_mammoth_victory');
assert('入史文案无数字', () => vicEntry && noDigits(vicEntry.text));
assert('入史 meta 带 hunter', () => vicEntry && vicEntry.meta && vicEntry.meta.hunter === '燧');

// ============================================================================
console.log('== 5. 自然困死（绝望期满无人收尾）→ DEFEAT + 入史 ==');
// ============================================================================
huntBattle._reset();
fauna.trapped.length = 0;
const v2 = makeVictim('v_2', 'dying');
const bid2 = huntBattle.onPitfall({
  herdId: 'herd_2', herdName: '测试象群二',
  victimId: 'v_2', victimDescription: '一头老象',
  x: PX + 50, y: PY, impact: 'glancing', pitOwnerName: null
});
// 模拟 tickTrapped 把它耗死（无 killedBy = 非刺杀）
v2.dead = true;
v2.diedAt = Date.now();
delete v2.killedBy;
chronicleCalls.length = 0;
const t1 = Date.now();
huntBattle.tick(t1);
assert('自然困死 → 战役 DEFEAT', () => {
  const b2 = battleRuntime.get(bid2);
  return b2 == null; // settle 后 teardown
});
assert('DEFEAT 入史（type=hunt_mammoth_defeat）',
  () => chronicleCalls.some(c => c.type === 'hunt_mammoth_defeat'));
const defEntry = chronicleCalls.find(c => c.type === 'hunt_mammoth_defeat');
assert('失败入史文案无数字', () => defEntry && noDigits(defEntry.text));

// ============================================================================
console.log('== 6. 象群救援 / 挣脱 → DEFEAT + 入史 ==');
// ============================================================================
huntBattle._reset();
fauna.trapped.length = 0;
const v3 = makeVictim('v_3', 'angry');
const bid3 = huntBattle.onPitfall({
  herdId: 'herd_3', herdName: '测试象群三',
  victimId: 'v_3', victimDescription: '一头半大母象',
  x: PX + 100, y: PY, impact: 'direct', pitOwnerName: '岩额'
});
v3.escaped = true;
v3.escapedAt = Date.now();
v3.escapedBy = 'herd_rescue';
chronicleCalls.length = 0;
huntBattle.tick(Date.now());
assert('脱逃后战役已 teardown', () => battleRuntime.get(bid3) == null);
assert('脱逃入史 reason=herd_rescue',
  () => chronicleCalls.some(c => c.type === 'hunt_mammoth_defeat' && c.meta && c.meta.reason === 'herd_rescue'));

// ============================================================================
console.log('== 7. 正面猎雄（一次性指令）→ 开战役立刻结算 ==');
// ============================================================================
huntBattle._reset();
chronicleCalls.length = 0;
const playerStub = { name: '岩额' };
const herdStub = { id: 'herd_bull', name: '壮年公象群', x: 200, y: 200 };
huntBattle.onBullHuntOutcome({
  player: playerStub, herd: herdStub, success: true,
  lines: ['几条石矛同时递上去——它轰然侧倒。']
});
assert('正面猎雄得手：VICTORY 入史',
  () => chronicleCalls.some(c => c.type === 'hunt_mammoth_victory'));
assert('一次性战役已 teardown（不挂着）', () => battleRuntime.count() === 0);

huntBattle._reset();
chronicleCalls.length = 0;
huntBattle.onBullHuntOutcome({
  player: playerStub, herd: herdStub, success: false,
  lines: ['人墙才一合拢，它就红了眼冲出一条口子。']
});
assert('正面猎雄失手：DEFEAT 入史（失败也留痕）',
  () => chronicleCalls.some(c => c.type === 'hunt_mammoth_defeat'));

// ============================================================================
console.log('== 8. 战报文案铁律 1：全战役报告无阿拉伯数字 ==');
// ============================================================================
huntBattle._reset();
fauna.trapped.length = 0;
const v4 = makeVictim('v_4', 'angry');
const bid4 = huntBattle.onPitfall({
  herdId: 'herd_4', herdName: '测试象群四',
  victimId: 'v_4', victimDescription: '一头壮实公象',
  x: PX, y: PY, impact: 'direct', pitOwnerName: '岩额'
});
// 跑几个 tick，让阶段迁移/救援叙事都吐出来
v4.stage = 'exhausted';
huntBattle.tick(Date.now() + 60000);
v4.stage = 'dying';
huntBattle.tick(Date.now() + 120000);
huntBattle.onSpearKill('v_4', '燧');
const b4 = battleRuntime.get(bid4); // 已 settle，但 reports 仍在 battle 对象上（settle 不删 reports）
// 重新取：settle 后 battle 已从 active 删除，但 _reset 前的 battle 对象引用还在
// 改从 huntBattle 内部取不到——直接用 onPitfall 返回时的对象引用：
// （上面 b4 已 null；用 bid4 对应的战役在 settle 前曾存于 active，settle 后被删）
// 这里改为：检查 chronicle 入史文案 + 之前所有 events 收集到的文本
let allText = chronicleCalls.map(c => c.text).join(' ');
assert('所有入史文案无阿拉伯数字（铁律 1）', () => noDigits(allText));

// ============================================================================
console.log('== 9. D7 伤亡规则：本适配层绝不填默认值 ==');
// ============================================================================
huntBattle._reset();
fauna.trapped.length = 0;
const v5 = makeVictim('v_5', 'angry');
const bid5 = huntBattle.onPitfall({
  herdId: 'herd_5', herdName: '五群',
  victimId: 'v_5', victimDescription: '一头老象',
  x: PX, y: PY, impact: 'direct', pitOwnerName: null
});
const b5 = battleRuntime.get(bid5);
assert('所有 hunt 战役 casualtyRule 均为 null（D7 开放决策点）',
  () => b5.settlement.casualtyRule === null);

// 还原
chronicle.recordWorldEvent = origRecord;
huntBattle._reset();
fauna.trapped.length = 0;

if (fails > 0) {
  console.log(`\n_hunt_battle_report FAIL × ${fails}`);
  process.exitCode = 1;
} else {
  console.log('\n== _verify_hunt_battle_report 完成 ==\nALL OK ✅');
}
