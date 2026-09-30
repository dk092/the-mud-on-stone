'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证脚本：神经元核心引擎
// ----------------------------------------------------------------------
// 覆盖：树突归一化、率模型膜电位演化（tanh 饱和 + 一阶精确积分）、触发/冷却、
//       确定性、门控（gates）、强度生成端归一化、等效门槛、篝火守卫。
// 【2026-09-22 A 方案】原 RK4 版断言已按率模型重写 —— 时间语义变了：
//   decay 不再是"损失率"而是"时间常数(1/τ)"，短步长下 E 只走一小段，
//   必须用 ≥ 数个 τ 的步长才能观察到饱和（旧的 10s/3s/5s 断言不再成立）。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { Neuron, NeuronGraph, makeFireGuardNeuron,
  makeBattleAlertNeuron, makeBattleAttackNeuron, makeBattlePursueNeuron,
  makeBattleRetreatNeuron, makeBattleRallyNeuron, makeBattleScoutNeuron } = require('../neuron/core');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { AXONS, pickFor } = require('../neuron/axons');
const { SCHEMES } = require('../neuron/schemes');
const { defaultPlayerSignals } = require('../neuron/index');
const CFG = require('../config');

console.log('\n====== 神经元核心验证 ======');

// ------- 1. 归一化函数 -------
console.log('\n[1] 树突归一化');
check('WOOD_LEFT 0根 → 0', normalize(DENDRITES.WOOD_LEFT, 0) === 0);
check('WOOD_LEFT 10根 → ~50', Math.abs(normalize(DENDRITES.WOOD_LEFT, 10) - 50) < 1);
check('BURN_SEC_LEFT 1800s → 50', normalize(DENDRITES.BURN_SEC_LEFT, 1800, { perLog: 3600 }) === 50);
check('BURN_SEC_LEFT 0s → 0', normalize(DENDRITES.BURN_SEC_LEFT, 0, { perLog: 3600 }) === 0);
check('TEMP_ENV -30 → 0', normalize(DENDRITES.TEMP_ENV, -30) === 0);
check('TEMP_ENV 40 → 100', normalize(DENDRITES.TEMP_ENV, 40) === 100);
check('IN_SHELTER true → 100', normalize(DENDRITES.IN_SHELTER, true) === 100);
check('IN_SHELTER false → 0', normalize(DENDRITES.IN_SHELTER, false) === 0);

// ------- 2. 基本神经元 -------
console.log('\n[2] 膜电位演化 (无输入，仅回落)');
const n1 = new Neuron({
  id: 'test1', kind: 'fire_guard',
  weights: { [DENDRITES.WOOD_LEFT]: 0 },  // 无驱动 ⇒ 目标电位 = 0
  threshold: 70, decay: 0.02, restPotential: 0, cooldownMs: 0,
  membrane: 50,
});
// 目标电位 0，一阶趋近：E(t) = 0 + 50·exp(-0.02·100) = 50·0.1353 ≈ 6.76
n1.step(100, {});
check('100s 回落到 ≈ 6-7', n1.membrane > 5 && n1.membrane < 9, `got ${n1.membrane.toFixed(2)}`);

console.log('\n[3] 驱动 → 目标电位（率模型：tanh 饱和 + 一阶趋近）');
const n2 = new Neuron({
  id: 'test2', kind: 'k',
  weights: { [DENDRITES.FATIGUE]: 0.5 },
  threshold: 70, decay: 0.01, cooldownMs: 0,
  membrane: 0,
});
// driveScale 自动标定 = 正权和 0.5 × 35 = 17.5；信号 50 ⇒ drive 25
// E_inf = 100·tanh(25 / 17.5) = 100·tanh(1.4286) ≈ 89.1
check('driveScale 自动标定 = 0.5 × 35 = 17.5', Math.abs(n2.driveScale - 17.5) < 1e-9, `got ${n2.driveScale}`);
n2.step(10, { [DENDRITES.FATIGUE]: 50 });   // 10s 只是 τ=100s 的 1/10
check('10s 只走一小段（≈ 8.5，不再是旧式的"秒冲 100"）',
  n2.membrane > 7 && n2.membrane < 10, `got ${n2.membrane.toFixed(2)}`);
n2.step(5000, { [DENDRITES.FATIGUE]: 50 }); // 数个 τ ⇒ 收敛
check('长积分收敛到 E_inf ≈ 89.1（有界饱和，而非夹断在 100）',
  Math.abs(n2.membrane - 89.1) < 0.5, `got ${n2.membrane.toFixed(2)}`);

console.log('\n[4] 触发 & 冷却');
const n3b = new Neuron({
  id: 'test3b', kind: 'k',
  weights: { [DENDRITES.FATIGUE]: 2.0 },
  threshold: 70, decay: 0.005, cooldownMs: 5000,
  membrane: 0,
});
// driveScale = 2.0×35 = 70；信号 50 ⇒ drive 100 ⇒ E_inf = 100·tanh(100/70) ≈ 89.1
// 越过 threshold 70 需 dt ≳ 308s
n3b.step(400, { [DENDRITES.FATIGUE]: 50 });
const f1 = n3b.checkFire(1_000_000);
check('400s 后越过 70 触发', f1 !== null, `膜电位 ${n3b.membrane.toFixed(2)}`);
n3b.step(1, { [DENDRITES.FATIGUE]: 50 });
const f2 = n3b.checkFire(1_000_001);
check('冷却内不触发', f2 === null);
n3b.step(1, { [DENDRITES.FATIGUE]: 50 });
// 冷却 5000ms，上次触发 1_000_000 → 1_005_000 才过；用 1_005_001 保证过
const f3 = n3b.checkFire(1_005_001);
check('冷却后再触发', f3 !== null);

console.log('\n[5] 确定性（同输入多次跑同结果）');
const nA = new Neuron({ id: 'A', kind: 'k', weights: { [DENDRITES.HUNGER]: 0.3 }, decay: 0.01, membrane: 10 });
const nB = new Neuron({ id: 'B', kind: 'k', weights: { [DENDRITES.HUNGER]: 0.3 }, decay: 0.01, membrane: 10 });
nA.step(60, { [DENDRITES.HUNGER]: 80 });
nB.step(60, { [DENDRITES.HUNGER]: 80 });
check('两实例膜电位相等', Math.abs(nA.membrane - nB.membrane) < 0.0001, `A=${nA.membrane.toFixed(4)}, B=${nB.membrane.toFixed(4)}`);

console.log('\n[6] NeuronGraph 基础');
const g = new NeuronGraph();
const neuronX = new Neuron({ id: 'X', kind: 'fire_guard', weights: { [DENDRITES.HUNGER]: 3.0 }, threshold: 60, decay: 0.01, cooldownMs: 0, membrane: 0 });
g.add(neuronX);
g.setSignal('X', DENDRITES.HUNGER, 50);
const events = g.tick(300, 1_000_000);
check('Graph.tick 触发事件', events.length === 1 && events[0].axon !== null, events.length ? events[0].axon : '无事件');

console.log('\n[7] pickFor 等级选择');
check('fire_guard strength 50 → FIRE_NEED_WOOD', pickFor('fire_guard', 50) === AXONS.FIRE_NEED_WOOD);
check('fire_guard strength 70 → FIRE_OUT_WARNING', pickFor('fire_guard', 70) === AXONS.FIRE_OUT_WARNING);
check('fire_guard strength 90 → FIRE_CRITICAL', pickFor('fire_guard', 90) === AXONS.FIRE_CRITICAL);

console.log('\n[8] makeFireGuardNeuron 完整模拟');
// 场景：玩家在篝火旁，柴堆 3 根，当前燃烧 300 秒（剩余 8.3% → 紧张度 91.7%），极冷，疲劳 80
const fg = makeFireGuardNeuron('fire_g_1', 'fire_x');
const signals = {
  [DENDRITES.WOOD_LEFT]:    normalize(DENDRITES.WOOD_LEFT, 3),
  [DENDRITES.BURN_URGENCY]: normalize(DENDRITES.BURN_URGENCY, 300, { perLog: 3600 }),
  [DENDRITES.TEMP_GAP]:     normalize(DENDRITES.TEMP_GAP, -20, { body: 40 }),
  [DENDRITES.FATIGUE]:      80,
  [DENDRITES.HOSTED]:       0,
};
console.log('  输入 signals:', JSON.stringify(signals, (k,v) => typeof v === 'number' ? Math.round(v*10)/10 : v));
fg.step(300, signals);  // 模拟 5 分钟
console.log('  300s 后膜电位:', fg.membrane.toFixed(2));
check('5 分钟后膜电位 > 40', fg.membrane > 40, `got ${fg.membrane.toFixed(2)}`);
// 现在再过 5 分钟（燃烧更紧张）
const signals2 = { ...signals };
fg.step(300, signals2);
console.log('  再 300s 后膜电位:', fg.membrane.toFixed(2));
const fired = fg.checkFire(1_000_000);
check('紧张态 → 触发', fired !== null, fired ? '' : `膜电位 ${fg.membrane.toFixed(2)}`);
if (fired) {
  check('触发级别合理',
    [AXONS.FIRE_NEED_WOOD, AXONS.FIRE_OUT_WARNING, AXONS.FIRE_CRITICAL].includes(pickFor('fire_guard', fired.strength)),
    pickFor('fire_guard', fired.strength));
}

// ------- 9. 生成端：strength 按可用余量归一化 ⇒ 分档可达（A 方案修 N3a）-------
// 【为什么要在这里断言】上面的 [7] 是拿**人造 strength**（50/70/90）直测 pickFor 映射表，
//   恰好绕过"strength 生成端到底能不能取到这些值"。这个 bug 藏了一整版没人发现。
// 【N3a 旧况】膜电位夹紧在 100 ⇒ strength = min(100, 膜电位 − θ + 10) 封顶 = 110 − θ，
//   fire_guard 上限 45，而 axon 要求 60(警告)/85(危急) ⇒ 那两档**永久不可达**。
// 【A 方案】strength = (E − θ) / (100 − θ) × 100 ⇒ E→100 时 →100，分档全部可达。
console.log('\n[9] strength 生成端：按可用余量归一化（A 方案修 N3a）');
const fgTop = makeFireGuardNeuron('fire_g_probe', 'fire_probe');
const topSignals = {
  [DENDRITES.WOOD_LEFT]:    0,     // 柴尽了
  [DENDRITES.BURN_URGENCY]: 100,   // 火要灭
  [DENDRITES.TEMP_GAP]:     100,   // 极冷
  [DENDRITES.FATIGUE]:      0,
  [DENDRITES.HOSTED]:       0,
};
// 生产里 fire_guard 每 5 分钟一步；连跑 3 步（15 分钟）让 E → E_inf ≈ 98
for (let i = 0; i < 3; i++) fgTop.step(300, topSignals);
const topFire = fgTop.checkFire(1_000_000);
console.log(`  极紧张 15 分钟后膜电位: ${fgTop.membrane.toFixed(1)}`);
check('极紧张态确实 firing', topFire !== null, `膜电位 ${fgTop.membrane.toFixed(1)}`);
check('strength 突破旧的 110 − θ = 45 上限（归一化生效）',
  !!topFire && topFire.strength > 45, topFire ? `got ${topFire.strength.toFixed(1)}` : '未触发');
check('⇒ 最轻档 FIRE_NEED_WOOD 可达',
  !!topFire && pickFor('fire_guard', topFire.strength) !== null);
check('⇒ 警告档 FIRE_OUT_WARNING（需 60）可达',
  !!topFire && topFire.strength >= 60, topFire ? `st=${topFire.strength.toFixed(1)}` : '未触发');
check('⇒ 危急档 FIRE_CRITICAL（需 85）可达（旧 N3a 下不可达）',
  !!topFire && pickFor('fire_guard', topFire.strength) === AXONS.FIRE_CRITICAL,
  topFire ? `pickFor(${topFire.strength.toFixed(1)}) = ${pickFor('fire_guard', topFire.strength)}` : '未触发');

// ------- 10. 生成端：等效门槛 = atanh(θ/100) × driveScale（A 方案）-------
// 率模型下 E 有界于 (−100,100)，firing 需 E 持续 ≥ θ ⇒ 真正的门槛落在 **drive** 上：
//   firing ⟺ drive ≥ atanh(θ/100) × driveScale
// fire_guard：atanh(0.65) × 33.25 = 25.8（旧 RK4 式下是 θ×decay = 0.325，几乎"有驱动就触发"）。
console.log('\n[10] 生成端：等效门槛 = atanh(θ/100) × driveScale（A 方案）');
const need = Math.atanh(65 / 100) * 33.25;
check('fire_guard 等效门槛 ≈ 25.8', Math.abs(need - 25.8) < 0.3, `got ${need.toFixed(2)}`);
const mkK = () => new Neuron({
  id: 'k', kind: 'k', weights: { X: 1.0 }, driveScale: 33.25,
  threshold: 65, decay: 0.005, cooldownMs: 0, membrane: 0,
});
const thrLow = mkK();
for (let i = 0; i < 200; i++) thrLow.step(60, { X: 24 });   // drive 24 < 25.8
check(`drive 24（低于门槛 ${need.toFixed(1)}）跑 200 分钟仍不 firing`,
  thrLow.checkFire(1_000_000) === null, `E=${thrLow.membrane.toFixed(2)}`);
const thrHigh = mkK();
for (let i = 0; i < 200; i++) thrHigh.step(60, { X: 28 });  // drive 28 > 25.8
check(`drive 28（高于门槛 ${need.toFixed(1)}）会 firing`,
  thrHigh.checkFire(1_000_000) !== null, `E=${thrHigh.membrane.toFixed(2)}`);

// ------- 11. 门控（gates）：前提不成立 ⇒ 不可能 firing -------
// 【为什么】线性 drive 会把"许可"（托管中/附近有兽群/洞口有肉）当成"需求"，
//   ⇒ "一个不渴的被托管者"也会去喝水（A 方案标定实测 E74）。
//   gates 把前提条件从 drive 里拆出来：任一门未开 ⇒ 目标电位回静息。
console.log('\n[11] 门控（gates）');
const mkGate = () => new Neuron({
  id: 'gate', kind: 'k',
  weights: { [DENDRITES.HERD_NEARBY]: +0.5, [DENDRITES.HOSTED]: +0.2 },
  gates: { [DENDRITES.HERD_NEARBY]: 1 },
  threshold: 65, decay: 0.005, cooldownMs: 0, membrane: 0,
});
const gateClosed = mkGate();
gateClosed.step(3000, { [DENDRITES.HERD_NEARBY]: 0, [DENDRITES.HOSTED]: 100 });
check('门控输入 0 < 门限 ⇒ 目标电位归静息、不触发',
  gateClosed.checkFire(1_000_000) === null && gateClosed.membrane < 1, `E=${gateClosed.membrane.toFixed(2)}`);
const gateOpen = mkGate();
gateOpen.step(3000, { [DENDRITES.HERD_NEARBY]: 100, [DENDRITES.HOSTED]: 100 });
check('门控开启 + 主驱动满 ⇒ 触发',
  gateOpen.checkFire(1_000_000) !== null, `E=${gateOpen.membrane.toFixed(2)}`);
check('schemes.water_seeker 配了 THIRST 门控（不渴不找水）',
  !!SCHEMES.water_seeker.gates && SCHEMES.water_seeker.gates[DENDRITES.THIRST] >= 1);
check('schemes.trap_setter 配了 HERD_NEARBY 门控（没兽群不设陷阱）',
  !!SCHEMES.trap_setter.gates && SCHEMES.trap_setter.gates[DENDRITES.HERD_NEARBY] >= 1);
check('schemes.meat_process 配了 MEAT_ATTRACT 门控（无肉不加工）',
  !!SCHEMES.meat_process.gates && SCHEMES.meat_process.gates[DENDRITES.MEAT_ATTRACT] >= 1);

// ------- 12. N1 同类翻正：SLEEP / HEALTH 输出"需求度" -------
// 【为什么】负权只能抑制、不能驱动 ⇒ "睡得少 / 健康差"本身推不动。
//   翻正为 100 − 满足度，配正权（与 HUNGER/THIRST 同一修法）。
console.log('\n[12] N1 同类翻正：SLEEP / HEALTH 需求度');
check('normalize(SLEEP, 100) → 0（睡饱了没需求）', normalize(DENDRITES.SLEEP, 100) === 0);
check('normalize(SLEEP, 20) → 80（缺觉）', normalize(DENDRITES.SLEEP, 20) === 80);
check('normalize(HEALTH, 100) → 0（健康没需求）', normalize(DENDRITES.HEALTH, 100) === 0);
check('normalize(HEALTH, 20) → 80（健康差需求高）', normalize(DENDRITES.HEALTH, 20) === 80);
check('schemes.player_sleep.SLEEP 权重为正（否则只抑制不驱动）',
  SCHEMES.player_sleep.weights[DENDRITES.SLEEP] > 0);
check('schemes.player_health.HEALTH 权重为正',
  SCHEMES.player_health.weights[DENDRITES.HEALTH] > 0);
check('defaultPlayerSignals 会喂 HEALTH（此前漏发 ⇒ 死权重）',
  DENDRITES.HEALTH in defaultPlayerSignals({}, {}));

// ------- 13. A2 战斗神经元族：注册 + gates + 生成端 firing（§1.5 纪律：验证打在生成端）-------
// 【为什么在这里断言】战斗神经元整族 eraGate:2，stage1 恒 dormant。必须同时验：
//   ① 六个 kind 都在 schemes 注册、各有 gates（"无敌人不警戒"这类许可写成 gates 不是正权）；
//   ② eraGate:2 在 stage1 真的 dormant（膜电位恒 0、永不 firing）；
//   ③ 解锁后，gate 关 → 静息；gate 开 + 主驱动满 → 真的 firing、strength 够得着分档。
console.log('\n[13] A2 战斗神经元族（eraGate:2）');
const BATTLE_KINDS = ['battle_scout', 'battle_alert', 'battle_attack', 'battle_pursue', 'battle_retreat', 'battle_rally'];
for (const k of BATTLE_KINDS) {
  check(`schemes.${k} 已注册`, !!SCHEMES[k]);
  check(`schemes.${k} 有 gates（前提条件非空）`, !!(SCHEMES[k] && SCHEMES[k].gates && Object.keys(SCHEMES[k].gates).length > 0));
  check(`schemes.${k} eraGate=2（旧石器时代不存在此念头）`, SCHEMES[k] && SCHEMES[k].eraGate === 2);
}

// 13a. stage1（默认）下整族 dormant：喂满驱动也不 firing
const stageBefore = CFG.civilizationStage();
CFG.setStageProvider(() => 1);   // 强制 stage1
const alertDormant = makeBattleAlertNeuron('unit_x', 'btl_alert_probe');
alertDormant.step(3000, { [DENDRITES.ENEMY_NEAR]: 100, [DENDRITES.NIGHT]: 100 });
check('stage1：battle_alert 喂满敌近信号仍 dormant（膜电位恒 0、不触发）',
  alertDormant.membrane === 0 && alertDormant.checkFire(1_000_000) === null,
  `E=${alertDormant.membrane.toFixed(1)}`);

// 13b. 解锁到 stage2 后：gate 关 → 静息；gate 开 + 主驱动满 → firing、strength 可达
CFG.setStageProvider(() => 2);   // 解锁 eraGate:2
// 警戒：无敌人（ENEMY_NEAR=0）即便夜再黑、火再熄，gate 关 → 静息
const alertNoEnemy = makeBattleAlertNeuron('unit_x', 'btl_alert_noenemy');
alertNoEnemy.step(3000, { [DENDRITES.ENEMY_NEAR]: 0, [DENDRITES.NIGHT]: 100, [DENDRITES.FIRE_OUT]: 100 });
check('battle_alert 无敌人不警戒（ENEMY_NEAR gate 关 → 静息）',
  alertNoEnemy.checkFire(1_000_000) === null && alertNoEnemy.membrane < 1, `E=${alertNoEnemy.membrane.toFixed(2)}`);
// 警戒：敌贴脸 + 夜 + 火熄 → firing
const alertOn = makeBattleAlertNeuron('unit_x', 'btl_alert_on');
for (let i = 0; i < 5; i++) alertOn.step(300, { [DENDRITES.ENEMY_NEAR]: 100, [DENDRITES.NIGHT]: 100, [DENDRITES.FIRE_OUT]: 100 });
const alertFire = alertOn.checkFire(1_000_000);
check('battle_alert 敌贴脸 → firing（生成端真能触发）', alertFire !== null, `E=${alertOn.membrane.toFixed(1)}`);
check('battle_alert 分档可达（strength>0）', !!alertFire && alertFire.strength > 0, alertFire ? `st=${alertFire.strength.toFixed(1)}` : '未触发');

// 13c. 撤退 gate：小挫不撤（OUR_LOSSES<40 → 静息）；重创伤 → firing
const retreatSmall = makeBattleRetreatNeuron('unit_x', 'btl_retreat_small');
retreatSmall.step(3000, { [DENDRITES.OUR_LOSSES]: 20, [DENDRITES.ENEMY_OVERWHELM]: 100 });
check('battle_retreat 小挫(20<40)不撤（gate 关 → 静息）',
  retreatSmall.checkFire(1_000_000) === null, `E=${retreatSmall.membrane.toFixed(2)}`);
const retreatHard = makeBattleRetreatNeuron('unit_x', 'btl_retreat_hard');
retreatHard.step(3000, { [DENDRITES.OUR_LOSSES]: 100, [DENDRITES.ENEMY_OVERWHELM]: 100, [DENDRITES.WOUNDED]: 100 });
check('battle_retreat 重创伤 → firing', retreatHard.checkFire(1_000_000) !== null, `E=${retreatHard.membrane.toFixed(1)}`);

// 13d. 追击 gate：敌未溃不追
const pursueNotRouted = makeBattlePursueNeuron('unit_x', 'btl_pursue_nr');
pursueNotRouted.step(3000, { [DENDRITES.ENEMY_ROUTED]: 0, [DENDRITES.CAVALRY_PURSUIT]: 100 });
check('battle_pursue 敌未溃不追（gate 关 → 静息）', pursueNotRouted.checkFire(1_000_000) === null);

// 13e. 集结 gate：无号不聚
const rallyNoSignal = makeBattleRallyNeuron('unit_x', 'btl_rally_ns');
rallyNoSignal.step(3000, { [DENDRITES.MUSTER_SIGNAL]: 0, [DENDRITES.ALLY_SCATTERED]: 100 });
check('battle_rally 无号不聚（gate 关 → 静息）', rallyNoSignal.checkFire(1_000_000) === null);

// 13f. axons 注册一致：六个 kind 在 KIND_TO_AXONS 都有轴突
for (const k of BATTLE_KINDS) {
  check(`pickFor('${k}',50) 有轴突输出`, pickFor(k, 50) !== null);
}

// 还原 stage provider（避免污染后续用例）
CFG.setStageProvider(typeof stageBefore === 'function' ? null : null);

console.log(`\n====== 结果: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
