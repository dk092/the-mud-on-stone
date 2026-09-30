'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-fauna-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
const ecology = require('../ecology');

let fail = 0, pass = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); pass++; }
  else { console.log(`  ✗ ${msg}`); fail++; }
}

console.log('\n========== Level A 验证：性别 + 猎杀模式 + K-选择恢复曲线 ==========\n');

// —— 先 init fauna（会用沙箱）——
fauna.init();
const h = fauna.state.herds[0];  // 第一群猛犸
console.log(`[setup] 象群: ${h.name}, count=${h.count}, capacity=${h.capacity || 12}`);

// ========== 1. initAges 性别分配 ==========
console.log('\n--- 1. initAges 性别分配 ---');
const ages = fauna.state.herds[0].ages;
console.log(`  female: ${JSON.stringify(ages.female)}`);
console.log(`  male:   ${JSON.stringify(ages.male)}`);
const femaleTotal = Object.values(ages.female).reduce((s,n)=>s+n,0);
const maleTotal = Object.values(ages.male).reduce((s,n)=>s+n,0);
const total = femaleTotal + maleTotal;
console.log(`  总计: female=${femaleTotal}, male=${maleTotal}, total=${total}`);
console.log(`  female 占比: ${(femaleTotal/total*100).toFixed(1)}%`);
check(total === h.count, '性别分配总和 = count');
check(femaleTotal >= total * 0.45 && femaleTotal <= total * 0.75, `female 比例合理 (45%-75%)`);

// breedersOf 只数 female 的 adolescent+adult
const breeders = fauna.breedersOf(h);
const expectedBreeders = (ages.female.adolescent || 0) + (ages.female.adult || 0);
check(breeders === expectedBreeders, `breedersOf=${breeders} === female(adolescent)+female(adult)=${expectedBreeders}`);

// ========== 2. trap 模式猎杀 → 自然产生高♀比例 ==========
console.log('\n--- 2. trap 模式猎杀 (10头) → 自然性别比例 ---');
// 重置象群到初始状态
const h2 = fauna.state.herds[0];
h2.ages = fauna.initAges(12);
h2.count = 12; h2.status = 'stable';
console.log(`  猎杀前: female.adult=${h2.ages.female.adult}, male.adult=${h2.ages.male.adult}`);
const result = fauna.onHerdLoss(h2.id, 10, { mode: 'trap' });
console.log(`  猎杀后: female=${JSON.stringify(result.breakdown.female)}, male=${JSON.stringify(result.breakdown.male)}`);
const killedFemale = Object.values(result.breakdown.female).reduce((s,n)=>s+n,0);
const killedMale = Object.values(result.breakdown.male).reduce((s,n)=>s+n,0);
const killedRatio = killedFemale / (killedFemale + killedMale);
console.log(`  killed: female=${killedFemale}, male=${killedMale}, ratio♀=${(killedRatio*100).toFixed(0)}%`);
check(result.killed === 10, `trap 杀了 10 头`);
// 因为 AGE_SEX_RATIO.adult=0.6 → adult band 里 60%♀ 40%♂ → trap 杀 adult 时自然产生 ~60%♀
check(killedFemale >= killedMale, `trap 模式自然偏向杀♀ (ratio=${(killedRatio*100).toFixed(0)}%)`);

// ========== 3. primitive 模式猎杀 → 优先小象 ==========
console.log('\n--- 3. primitive 模式猎杀 (5头) → 优先小象 ---');
h2.ages = fauna.initAges(12); h2.count = 12;
const primResult = fauna.onHerdLoss(h2.id, 5, { mode: 'primitive' });
console.log(`  primitive 猎杀: ${JSON.stringify(primResult.breakdown)}`);
const youngKilled = (primResult.breakdown.female.calf || 0) + (primResult.breakdown.female.juvenile || 0)
                  + (primResult.breakdown.male.calf || 0) + (primResult.breakdown.male.juvenile || 0);
const adultKilled = (primResult.breakdown.female.adult || 0) + (primResult.breakdown.female.adolescent || 0)
                  + (primResult.breakdown.male.adult || 0) + (primResult.breakdown.male.adolescent || 0);
console.log(`  幼象被杀: ${youngKilled}, 成年象被杀: ${adultKilled}`);
check(youngKilled >= adultKilled, `primitive 模式优先杀幼象 (young=${youngKilled} >= adult=${adultKilled})`);

// ========== 4. target 模式猎杀 → 精确指定成年雄性 ==========
console.log('\n--- 4. target 模式猎杀成年雄性 (2头) ---');
h2.ages = fauna.initAges(12); h2.count = 12;
const targetResult = fauna.onHerdLoss(h2.id, 2, { mode: 'target', band: 'adult', sex: 'male' });
console.log(`  target 猎杀: killed=${targetResult.killed}, breakdown=${JSON.stringify(targetResult.breakdown)}`);
const maleAdult = targetResult.breakdown.male.adult || 0;
check(targetResult.killed === maleAdult && targetResult.killed > 0, `target 精确杀了成年雄性 (male.adult=${maleAdult})`);

// ========== 5. K-选择恢复曲线 ==========
console.log('\n--- 5. K-选择恢复曲线 ---');
// popDensity < 0.2 → 繁殖趋近 0；popDensity < 0.1 → 连续 3 月 → irrecoverable=true
// 设 count=1, K=12 → popDensity=0.08 < 0.1 (极危)
const h3 = fauna.state.herds[0];
h3.capacity = 12;
h3.ages = fauna.initAges(1);  // 只有 1 头
h3.count = 1;
const popDensity = h3.count / h3.capacity;
console.log(`  count=1, popDensity=${popDensity.toFixed(2)} (极危 <0.1)`);

// 连续 3 个月步（spring）来触发 irrecoverable
for (let i = 0; i < 3; i++) {
  const springDate = new Date(2026, 3 + i, 1).getTime();  // 4月, 5月, 6月
  fauna.state.herds[0].accum.kSelection = i;  // 模拟前几个月累积
  fauna.evaluateLifecycleStep(fauna.state.herds[0], springDate);
  console.log(`  month ${i+1}: kSelection accum=${fauna.state.herds[0].accum.kSelection}, irrecoverable=${fauna.state.herds[0].irrecoverable}`);
}
check(fauna.state.herds[0].irrecoverable === true, 'popDensity <0.1 连续 3 月 → irrecoverable=true');

// 验证恢复：popDensity 回到 0.2 以上 → irrecoverable 解除
fauna.state.herds[0].ages = fauna.initAges(6);
fauna.state.herds[0].count = 6;
fauna.state.herds[0].capacity = 12;
console.log(`  手动恢复 count=6, popDensity=0.5 (安全)`);
fauna.evaluateLifecycleStep(fauna.state.herds[0], new Date(2026, 6, 1).getTime());
check(fauna.state.herds[0].irrecoverable === false, 'popDensity 回到 0.2+ → irrecoverable 解除');

// ========== 6. 失去母象哺育 → 幼崽饿毙 ==========
console.log('\n--- 6. 失去母象哺育 → 幼崽饿毙 ---');
const h4 = fauna.state.herds[0];
h4.ages = {
  female: { calf: 2, juvenile: 0, adolescent: 0, adult: 0, elder: 0 },  // 0 个 adult female！
  male:   { calf: 1, juvenile: 0, adolescent: 0, adult: 2, elder: 0 }
};
h4.count = fauna.agesTotal(h4.ages);
console.log(`  setup: female.adult=0, calves=${h4.ages.female.calf + h4.ages.male.calf}, total=${h4.count}`);
const beforeCalf = h4.ages.female.calf + h4.ages.male.calf;
// 跑一个月步（非 spring，避免繁殖干扰）
const fallDate = new Date('2026-10-01T00:00:00Z').getTime();
fauna.evaluateLifecycleStep(h4, fallDate);
const afterCalf = h4.ages.female.calf + h4.ages.male.calf;
console.log(`  step 后 calves: ${beforeCalf} → ${afterCalf} (减少 ${beforeCalf - afterCalf})`);
check(afterCalf < beforeCalf, `失去母象哺育 → 幼崽饿毙 (${beforeCalf}→${afterCalf})`);

// ========== 7. 灭绝时间戳必须吃**注入的 now**（不是裸 Date.now）==========
// 【为什么单列这一节】离线补算走模拟时钟；裸 Date.now() 会把灭绝写成"现在"，
//   编年史与灭绝归因的时间线就散了。既有约定：凡落持久层的时间戳都要可注入。
console.log('\n--- 7. 灭绝时间戳可注入 now ---');
const SIM_EXTINCT_AT = new Date(2026, 2, 3, 4, 5, 6).getTime();   // 一个不像"现在"的时刻
const mammoths = fauna.state.herds.filter(h => h.kind === 'mammoth');
for (const m of mammoths) { m.ages = fauna.initAges(1); m.count = 1; m.status = 'dwindling'; }
fauna.state.global.extinctAt = 0;
for (const m of mammoths) fauna.onHerdLoss(m.id, 99, { mode: 'target', now: SIM_EXTINCT_AT });

check(fauna.state.global.extinctAt > 0, 'extinctAt 已设置');
check(fauna.state.global.extinctAt === SIM_EXTINCT_AT,
  `extinctAt 等于注入的 now（不是真实时钟）— got ${new Date(fauna.state.global.extinctAt).toISOString()}`);
const goneHerds = mammoths.filter(m => m.goneAt);
check(goneHerds.length > 0, '至少一群象被判灭绝');
check(goneHerds.every(m => m.goneAt === SIM_EXTINCT_AT),
  `h.goneAt 也等于注入的 now（got ${goneHerds.map(m => m.goneAt).join(',')}）`);
// 与真实时钟拉开距离，证明不是碰巧
check(Math.abs(fauna.state.global.extinctAt - Date.now()) > 3600_000,
  '灭绝时刻与真实时钟相差超过 1 小时（证明确实走了注入值）');

// ========== 总结 ==========
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
