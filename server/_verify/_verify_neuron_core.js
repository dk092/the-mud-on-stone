'use strict';
// ======================================================================
// 验证脚本：神经元核心引擎
// ----------------------------------------------------------------------
// 覆盖：Neuron 膜电位演化、RK4 精度、触发/冷却、确定性、归一化、篝火守卫
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { Neuron, NeuronGraph, makeFireGuardNeuron } = require('../neuron/core');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { AXONS, pickFor } = require('../neuron/axons');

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
console.log('\n[2] 膜电位演化 (无输入，仅衰减)');
const n1 = new Neuron({
  id: 'test1', kind: 'fire_guard',
  weights: { [DENDRITES.WOOD_LEFT]: 0 },  // 无驱动
  threshold: 70, decay: 0.02, restPotential: 0, cooldownMs: 0,
  membrane: 50,
});
// 100 秒后 E ≈ 50 * exp(-0.02*100) = 50 * 0.135 ≈ 6.76
n1.step(100, {});
check('100s 衰减到 ≈ 6-7', n1.membrane > 5 && n1.membrane < 9, `got ${n1.membrane.toFixed(2)}`);

console.log('\n[3] 驱动 + 衰减');
const n2 = new Neuron({
  id: 'test2', kind: 'fire_guard',
  weights: { [DENDRITES.FATIGUE]: 0.5 },
  threshold: 70, decay: 0.01, cooldownMs: 0,
  membrane: 0,
});
n2.step(10, { [DENDRITES.FATIGUE]: 50 });  // 疲劳 50，权重 0.5 → 25/s 驱动
// 平衡：E*0.01 = 0.5*50 = 25 → E=2500，但夹紧到 100
check('10s 内 E 被拉到 ≥ 90', n2.membrane >= 90, `got ${n2.membrane.toFixed(2)}`);

console.log('\n[4] 触发 & 冷却');
// 直接用 Neuron.step + checkFire 两步调用
const n3b = new Neuron({
  id: 'test3b', kind: 'fire_guard',
  weights: { [DENDRITES.FATIGUE]: 2.0 },
  threshold: 70, decay: 0.005, cooldownMs: 5000,
  membrane: 0,
});
n3b.step(3, { [DENDRITES.FATIGUE]: 50 });
const f1 = n3b.checkFire(1_000_000);
check('3s 触发', f1 !== null);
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
const events = g.tick(5, 1_000_000);
check('Graph.tick 触发事件', events.length === 1 && events[0].axon !== null, events.length ? events[0].axon : '无事件');

console.log('\n[7] pickFor 等级选择');
check('fire_guard strength 50 → FIRE_NEED_WOOD', pickFor('fire_guard', 50) === AXONS.FIRE_NEED_WOOD);
check('fire_guard strength 70 → FIRE_OUT_WARNING', pickFor('fire_guard', 70) === AXONS.FIRE_OUT_WARNING);
check('fire_guard strength 90 → FIRE_CRITICAL', pickFor('fire_guard', 90) === AXONS.FIRE_CRITICAL);

console.log('\n[8] makeFireGuardNeuron 完整模拟');
// 场景：玩家在篝火旁，柴堆 3 根，当前燃烧 300 秒（=8.3%剩余 → 紧张度 91.7%），疲劳 80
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

console.log(`\n====== 结果: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
