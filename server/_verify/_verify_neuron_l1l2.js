'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_neuron_l1l2.js —— L1/L2 完备化：籽与芽 + 3 个新 dendrite + seed_curious neuron
// 【为什么要有这份验证】沿用 2026-09-22 修 P0 时立的规矩：**断言"关系不变量"，不是断言"函数没报错"**。
//   这里最关键的一条不变量是——**没有芽的世界里 seed_curious 永不 firing**（农耕起源不能被凭空造出来）。
const CONFIG = require('../config');
const ecology = require('../ecology');
const life = require('../life');
const world = require('../world');
const neuron = require('../neuron');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { makeSeedCuriousNeuron } = require('../neuron/core');
const civilization = require('../civilization');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}

const DAY = 24 * 3600 * 1000;
const T0 = new Date(2026, 3, 1, 12, 0, 0).getTime();   // 春
const S = CONFIG.config.seed;

console.log('=== 1. L1：籽与芽的生命周期 ===');
ok('config.seed 存在且启用', S && S.enabled, `sproutChance=${S && S.sproutChance}`);

// 关掉随机性：把发芽概率设成 1（测机制，不测运气）
const origChance = S.sproutChance;
S.sproutChance = 1;

ok('初始没有芽', ecology.sprouts().length === 0);
ecology.dropSeed(500, 500, T0);
ok('掉落一颗籽（未到期）', ecology.sprouts().length === 0);
// 到期前推进：不该出芽
ecology.tickSprouts(T0 + (S.sproutDelayMinDays - 1) * DAY);
ok(`第 ${S.sproutDelayMinDays - 1} 天：还没出芽`, ecology.sprouts().length === 0);
// 到期后推进：必出
ecology.tickSprouts(T0 + (S.sproutDelayMaxDays + 1) * DAY);
ok(`第 ${S.sproutDelayMaxDays + 1} 天：出芽了`, ecology.sprouts().length === 1);
ok('第一次出芽的时刻已记录（编年史用）', ecology.firstSproutAt() > 0);

const sp = ecology.sprouts()[0];
// 枯死
ecology.tickSprouts(sp.withersAt + DAY);
ok(`出芽后 ${S.witherDays} 天无人照料 → 枯死`, ecology.sprouts().length === 0);
ok('firstSproutAt 不会被枯死清掉（历史事实）', ecology.firstSproutAt() > 0);

// 照料延长寿命
ecology.dropSeed(510, 510, T0);
ecology.tickSprouts(T0 + (S.sproutDelayMaxDays + 1) * DAY);
const sp2 = ecology.sprouts()[0];
const beforeWithers = sp2.withersAt;
const tend = ecology.tendSprout(sp2.id, T0 + (S.sproutDelayMaxDays + 1) * DAY);
ok('照料一株芽 → 枯死期延后', tend.ok && ecology.sprouts()[0].withersAt > beforeWithers,
  `+${((ecology.sprouts()[0].withersAt - beforeWithers) / DAY).toFixed(1)} 天`);

console.log('=== 2. 上限与容量（世界不堆芽）===');
S.sproutChance = 1;
for (let i = 0; i < (S.maxSprouts + 8); i++) ecology.dropSeed(600 + i, 600, T0);
ecology.tickSprouts(T0 + (S.sproutDelayMaxDays + 1) * DAY);
ok(`同时存在的芽不超过 maxSprouts=${S.maxSprouts}`, ecology.sprouts().length <= S.maxSprouts,
  'got ' + ecology.sprouts().length);

console.log('=== 3. 关闭开关后不再产生（config 单一入口）===');
const before = ecology.sprouts().length;
S.enabled = false;
const dropped = ecology.dropSeed(700, 700, T0);
ok('seed.enabled=false → dropSeed 不生效', dropped.ok === false);
S.enabled = true;
ok('恢复 enabled 后不丢既有数据', ecology.sprouts().length === before);

console.log('=== 4. 三个新 dendrite 的归一化都落在 [0,100] ===');
const samples = [
  [DENDRITES.POPULATION_PRESSURE, 0], [DENDRITES.POPULATION_PRESSURE, 0.5],
  [DENDRITES.POPULATION_PRESSURE, 1], [DENDRITES.POPULATION_PRESSURE, 3],
  [DENDRITES.SEASONAL_SHIFT, 0], [DENDRITES.SEASONAL_SHIFT, 1], [DENDRITES.SEASONAL_SHIFT, 5],
  [DENDRITES.FIRST_SEED_TRY, 0], [DENDRITES.FIRST_SEED_TRY, { nearestDist: 0, count: 1 }],
  [DENDRITES.FIRST_SEED_TRY, { nearestDist: 120, count: 3, berryNear: true, seasonalShift: 80 }],
];
let allInRange = true, badRow = '';
for (const [k, raw] of samples) {
  const v = normalize(k, raw);
  if (!(v >= 0 && v <= 100)) { allInRange = false; badRow = `${k}=${JSON.stringify(raw)} → ${v}`; }
}
ok('全部归一化在 [0,100]', allInRange, badRow);
ok('没芽时 FIRST_SEED_TRY = 0（不是 40 之类）', normalize(DENDRITES.FIRST_SEED_TRY, 0) === 0);
ok('越近的芽值越大',
  normalize(DENDRITES.FIRST_SEED_TRY, { nearestDist: 0, count: 1 })
  > normalize(DENDRITES.FIRST_SEED_TRY, { nearestDist: 100, count: 1 }));

console.log('=== 5. POPULATION_PRESSURE 必须**会回落**（不是只增不减的累计量）===');
const fauna = require('../fauna');
fauna.init();
const herd = fauna.state.herds.find(h => h.kind === 'mammoth' && h.ages);
ok('找到猛犸群用于制造狩猎强度', !!herd);
if (herd) {
  fauna.onHerdLoss(herd.id, 5, { mode: 'trap', now: T0 });
  const pNow = fauna.recentHuntingPressure(T0);
  const pLater = fauna.recentHuntingPressure(T0 + 10 * CONFIG.config.extinction.lv.halfLifeDays * DAY);
  const impactNow = Math.min(1, pNow / CONFIG.config.extinction.lv.saturation);
  const impactLater = Math.min(1, pLater / CONFIG.config.extinction.lv.saturation);
  console.log(`   hunting: 此刻 ${pNow.toFixed(2)} → 10 个半衰期后 ${pLater.toFixed(4)}`);
  ok('刚猎完：强度高', impactNow > 0);
  ok('停猎很久：强度趋近 0（D2 恢复通道不被锁死）', impactLater < 0.01, impactLater.toFixed(5));
  ok('归一化后进 dendrite 也回落',
    normalize(DENDRITES.POPULATION_PRESSURE, impactLater) < normalize(DENDRITES.POPULATION_PRESSURE, impactNow));
}

console.log('=== 6. SEASONAL_SHIFT：换季大、季中平稳 ===');
const shift = (t, y) => world.seasonalShiftAt(y, t);
// 【口径】季节是按**月份离散划分**的（3-5 春 / 6-8 夏 / 9-10 秋 / 其余冬），
//   所以"未来 30 天会变多少"只在**距下一季边界不足 30 天**时才非 0。
//   ⇒ 不断言某个具体日期，而是扫全年找不变量：一年里既有换季高峰，也有平稳季中。
const shifts = [];
for (let m = 0; m < 12; m++) for (const d of [1, 10, 20]) shifts.push(shift(new Date(2026, m, d).getTime(), 240));
const maxS = Math.max(...shifts), minS = Math.min(...shifts);
// 跨季边界前 15 天：一定在换季
const Oct20 = new Date(2026, 9, 20).getTime();    // 秋末 → 前方是冬
const Feb10 = new Date(2026, 1, 10).getTime();    // 冬末 → 前方是春
const Jul15 = new Date(2026, 6, 15).getTime();    // 盛夏中段
console.log(`   中部：跨季前 ${shift(Oct20, 240).toFixed(2)} / 冬末 ${shift(Feb10, 240).toFixed(2)} / 盛夏中 ${shift(Jul15, 240).toFixed(2)}`
  + `　全年 max=${maxS.toFixed(2)} min=${minS.toFixed(2)}`);
ok('全年恒在 [0,1]', shifts.every(v => v >= 0 && v <= 1));
ok('秋末（前方要入冬）强度高', shift(Oct20, 240) > 0.6, shift(Oct20, 240).toFixed(2));
ok('盛夏中段（气温平稳）强度低', shift(Jul15, 240) < 0.2, shift(Jul15, 240).toFixed(2));
ok('一年里存在换季高峰', maxS > 0.6, maxS.toFixed(2));
ok('一年里也存在平稳期（不制造虚假紧张）', minS < 0.05, minS.toFixed(2));
ok('换季高峰与平稳期拉开', maxS - minS > 0.5, (maxS - minS).toFixed(2));

console.log('=== 7. seed_curious：没有芽就永不 firing（农耕起源不能凭空造）===');
/** 推进一个 neuron 到静默（drive ≤ 0 时膜电位不再上升） */
function drive(weights, signals) {
  let d = 0;
  for (const [k, w] of Object.entries(weights)) d += w * (signals[k] ?? 0);
  return d;
}
function settleMembrane(n, signals, seconds) {
  n.membrane = 0;
  n.step(seconds, signals);
  return n.membrane;
}
const nSeed = makeSeedCuriousNeuron('test_seed_curi', 'p1');
const baseSig = (fst, hunger, fatigue) => ({
  [DENDRITES.FIRST_SEED_TRY]: normalize(DENDRITES.FIRST_SEED_TRY, fst),
  [DENDRITES.HUNGER]: hunger,
  [DENDRITES.FATIGUE]: fatigue,
});

// 场景 B：没芽
const sigNoSprout = baseSig(0, 70, 10);
ok('没芽：drive ≤ 0', drive(nSeed.weights, sigNoSprout) <= 0, drive(nSeed.weights, sigNoSprout).toFixed(2));
ok('没芽：推 2 小时也不 firing', settleMembrane(nSeed, sigNoSprout, 7200) < nSeed.threshold,
  'membrane=' + nSeed.membrane.toFixed(1));

// 场景 C：没芽 + 饿到 0 + 一点不累（负权重全部失效的边界）
const sigEdge = baseSig(0, 0, 0);
ok('边界（没芽 + 饿 + 不累）：drive = 0，不 firing',
  Math.abs(drive(nSeed.weights, sigEdge)) < 1e-9 && settleMembrane(nSeed, sigEdge, 7200) < nSeed.threshold,
  'drive=' + drive(nSeed.weights, sigEdge).toFixed(3));

// 场景 A：脚边有芽
// 【认知边界 2026-09-22 · AGENTS.md 铁律 8】石器时代：哪怕脚边就有芽，也**不许**冒出"想种点什么"的念头
//   ——需求（饥饿）对角色真实存在，但"种植"这个行为不在他的认知里：没学会、社会未进化、周围没有例子。
const sigSprout = baseSig({ nearestDist: 0, count: 1, berryNear: true, seasonalShift: 30 }, 70, 10);
ok('脚边有芽：drive > 0（权重本身是对的）', drive(nSeed.weights, sigSprout) > 0, drive(nSeed.weights, sigSprout).toFixed(2));
ok('石器时代（stage 1）：有芽也 dormant', nSeed.isDormant(), 'eraGate=' + nSeed.eraGate);
const mA1 = settleMembrane(nSeed, sigSprout, 7200);
ok('石器时代：有芽推 2 小时仍**不** firing（禁项 1.3）', mA1 < nSeed.threshold, 'membrane=' + mA1.toFixed(1));

// 文明阶段推进到 2（前农耕萌芽）后，同一颗芽才配让人动念
civilization.setStage(2, 'verify: 检查门禁解锁', T0);
ok('stage 2：seed_curious 解锁', !nSeed.isDormant());
const mA2 = settleMembrane(nSeed, sigSprout, 7200);
ok('前农耕萌芽：脚边有芽 → firing', mA2 >= nSeed.threshold, 'membrane=' + mA2.toFixed(1));
ok('有芽 vs 没芽 膜电位拉开', mA2 - settleMembrane(nSeed, sigNoSprout, 7200) > 50);

// 场景 D：芽在可见半径边缘（120px）也应值得一去（仍在 stage 2 下验）
const sigFar = baseSig({ nearestDist: 120, count: 1 }, 70, 10);
ok('芽在 120px 外：仍然 firing（值得跑一趟）',
  settleMembrane(nSeed, sigFar, 7200) >= nSeed.threshold, 'membrane=' + settleMembrane(nSeed, sigFar, 7200).toFixed(1));
// 验完还原（别把后续/其他脚本的文明阶段带歪）
civilization.setStage(1, 'verify: 还原', T0);
ok('还原回 stage 1 后重新 dormant', nSeed.isDormant());

console.log('=== 8. 注册与 scope ===');
ok('scheme 已注册 seed_curious', require('../neuron/schemes').SCHEMES.seed_curious != null);
ok('scope 是 player（绑人，不是绑洞）', require('../neuron/schemes').SCHEMES.seed_curious.scope === 'player');
neuron.init();
neuron.ensurePlayerCareNeurons('p_verify_1');
ok('ensurePlayerCareNeurons 会挂上 seed_curious', !!neuron.graph.get('seed_curi_p_verify_1'));

console.log('=== 9. N1 回归：HUNGER/THIRST dendrite 语义翻正（越饱越不觅食）===');
// 【N1 · 2026-09-22】此前 normalize(HUNGER, life.hunger) 把"饱腹度"原样透传，
//   food_gather/water_seeker 配 +0.4 正权后变成"越饱越想去觅食/找水"。翻正后 dendrite 输出
//   "需求度"=100−饱腹度。关键不变量：**同一个方案，玩家饿着时 drive 必须 > 吃饱时**。
const N1schemes = require('../neuron/schemes');
const wFood = N1schemes.SCHEMES.food_gather.weights;
const wWater = N1schemes.SCHEMES.water_seeker.weights;
// 其余信号全部取 0（berry/herd/shelter/hosted/fatigue 在 raw=0 都归一化到 0），
// 只让 HUNGER / THIRST 一项随"饱腹度/润泽度"变化，从而隔离出饥饿项的净效应。
const N1sig = (fullnessHunger, fullnessThirst) => ({
  [DENDRITES.HUNGER]: normalize(DENDRITES.HUNGER, fullnessHunger),
  [DENDRITES.THIRST]: normalize(DENDRITES.THIRST, fullnessThirst),
  [DENDRITES.BERRY_NEARBY]: 0, [DENDRITES.HERD_NEARBY]: 0,
  [DENDRITES.IN_SHELTER]: 0, [DENDRITES.HOSTED]: 0,
  [DENDRITES.FATIGUE]: 0, [DENDRITES.SPRING_DIST]: 0,
});
ok('N1-dendrite：饱腹度 100 → 需求度 0', normalize(DENDRITES.HUNGER, 100) === 0);
ok('N1-dendrite：饱腹度 0 → 需求度 100', normalize(DENDRITES.HUNGER, 0) === 100);
ok('N1-dendrite：润泽度 100 → 需求度 0', normalize(DENDRITES.THIRST, 100) === 0);
ok('N1-dendrite：润泽度 0 → 需求度 100', normalize(DENDRITES.THIRST, 0) === 100);
const dFoodFull = drive(wFood, N1sig(100, 100));   // 吃饱喝足
const dFoodHungry = drive(wFood, N1sig(0, 100));   // 饿着、喝足
const dWaterFull = drive(wWater, N1sig(100, 100)); // 吃饱喝足
const dWaterThirsty = drive(wWater, N1sig(100, 0)); // 渴着、吃饱
ok('N1-food：饿着比吃饱 drive 高（核心不变量）', dFoodHungry > dFoodFull,
  `hungry=${dFoodHungry.toFixed(1)} full=${dFoodFull.toFixed(1)}`);
ok('N1-food：吃饱时饥饿项不制造虚假觅食欲', dFoodFull === 0, dFoodFull.toFixed(2));
ok('N1-water：渴着比喝足 drive 高（同语义）', dWaterThirsty > dWaterFull,
  `thirsty=${dWaterThirsty.toFixed(1)} full=${dWaterFull.toFixed(1)}`);

S.sproutChance = origChance;
console.log(fails === 0 ? 'RESULT: ALL OK' : `RESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
