// _verify_herd_population_model.js
// E1：兽群繁衍 / 自然死亡 / 种群衰减仿真（显式出生率 + 分档自然死亡率，K 与季节趋平衡）
//   覆盖验收清单：
//   1) 显式出生率 + 自然死亡率模型，年龄结构驱动（ages.sex.band 直接驱动），幼体存活率 < 成体；
//   2) 适中 K + 稳定季节输入下，种群长时间步进后保持在 K 附近的有界区间，不跌到 0（趋平衡不恒灭）；
//      同时过度猎杀路径仍可把种群推到灭绝（status='gone'）；
//   3) 猛犸灭绝判定 status='gone' 保留，observe（describeNearby）对绝群只放空迹叙事、不再报活体名——不回归；
//   5) 出生（幼崽进 calf 档）/ 分档自然死亡（幼体 > 成体）/ 猎杀后数量与年龄结构变化 / 灭绝路径；
//   6) 数字纪律：本验证器不产出玩家文案，只做模型断言。
// 用 MUD_DATA_DIR 指向临时沙箱；固定 Math.random=0.5 使累加器确定性可复现。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-pop-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const REAL_RANDOM = Math.random;
Math.random = () => 0.5;   // vari = 1.0；死亡/出生按小数累加器确定性触发

const world = require(path.join(PROJ, 'world'));
const fauna = require(path.join(PROJ, 'fauna'));
const ecology = require(path.join(PROJ, 'ecology'));
world.init();

const MONTH = 30 * 24 * 3600 * 1000;
let pass = 0, fail = 0;
function check(cond, msg) {
  if (cond) { console.log('  ✓ ' + msg); pass++; }
  else { console.log('  ✗ FAIL: ' + msg); fail++; }
}
function bandTotal(ages, band) {
  if (!ages) return 0;
  if (ages.female) return (ages.female[band] || 0) + (ages.male[band] || 0);
  return ages[band] || 0;
}
/** 造一个独立实验象群（仅用于直接 evaluateLifecycleStep，不进 state.herds） */
function makeHerd(id, count) {
  return {
    id, kind: 'mammoth', name: '实验象群' + id, x: 120, y: 120,
    mode: 'grazing', targetX: 120, targetY: 120,
    nextMoveAt: Date.now(), updatedAt: Date.now(),
    count, capacity: count,
    ages: fauna.initAges(count),
    accum: {}, young: 0, status: 'stable',
    lifeCheckedAt: Date.now(), stressedUntil: 0, goneAt: 0,
    lastBirthAt: 0, lastDeathAt: 0,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
}

// 钉住 grasslandRatio=1.0：把游戏元年设为基准，使 h.capacity 不受长期气候收缩干扰
ecology.setWorldEpoch(new Date(2026, 0, 1).getTime());
// 用世界首群做"经 onHerdLoss / describeNearby"的测试（它们查 state.herds）
const H = fauna.state.herds.find(h => h.kind === 'mammoth');
function resetWorldHerd(count) {
  H.count = count; H.ages = fauna.initAges(count); H.accum = {};
  H.status = 'stable'; H.goneAt = 0; H.stressedUntil = 0; H.irrecoverable = false;
  H.capacity = 12; H.lastBirthAt = 0; H.lastDeathAt = 0;
}

// ========== 1. 结构常量：幼体死亡率 > 成体；冬缩春升 ==========
console.log('\n== 1. 模型常量（幼体存活率 < 成体；季节承载冬缩春升）==');
const mortCalm = fauna.HERD_NATURAL_MORT.calm;
check(mortCalm.calf > mortCalm.juvenile, `calf 月死亡率(${mortCalm.calf}) > juvenile(${mortCalm.juvenile})`);
check(mortCalm.juvenile > mortCalm.adult, `juvenile(${mortCalm.juvenile}) > adult(${mortCalm.adult})`);
check(mortCalm.calf > mortCalm.adult, `幼体(calf)自然死亡率 > 成体(adult)（${mortCalm.calf} > ${mortCalm.adult}）`);
check(Math.abs(mortCalm.elder - 1 / 300) < 1e-9, `elder 月死亡率 == 原 ELDER_MORT.calm(1/300)（${mortCalm.elder}）`);
check(fauna.SEASON_CAPACITY_MULT.winter < fauna.SEASON_CAPACITY_MULT.spring,
  `冬季承载系数(${fauna.SEASON_CAPACITY_MULT.winter}) < 春季(${fauna.SEASON_CAPACITY_MULT.spring})`);
check(fauna.SEASON_CAPACITY_MULT.spring === 1.0, '春季承载系数=1.0（满 K 不出生口径不变）');

// ========== 2. 出生：幼崽进 calf 档 ==========
console.log('\n== 2. 显式出生率：可育雌性繁殖，幼崽进 calf 档 ==');
{
  const h = makeHerd('birth', 4);
  h.capacity = 12;   // 留足空间让密度反馈放开
  const springApr = new Date(2026, 3, 1).getTime();  // 4 月 = spring
  const calfBefore = bandTotal(h.ages, 'calf');
  let born = 0;
  for (let i = 0; i < 15 && born === 0; i++) {
    const r = fauna.evaluateLifecycleStep(h, springApr);
    born += r.births;
  }
  const calfAfter = bandTotal(h.ages, 'calf');
  check(born > 0, `春季步进 15 次内有繁殖发生（累计出生 ${born} 头）`);
  check(calfAfter > calfBefore, `幼崽进 calf 档（${calfBefore} → ${calfAfter}）`);
  check(h.lastBirthAt > 0, 'lastBirthAt 已记录（"今年有新生崽"叙事窗点亮）');
}

// ========== 3. 分档自然死亡：幼体 > 成体，且成体也会自然死亡 ==========
console.log('\n== 3. 分档自然死亡率：calf 死得比 adult 多（幼体存活率 < 成体）==');
{
  // 纯死亡探针：固定在深冬（season=winter → 不繁殖），female.adult>0（不触发失哺饿毙）
  const h = makeHerd('mort', 800);
  h.ages = {
    female: { calf: 200, juvenile: 0, adolescent: 0, adult: 200, elder: 0 },
    male:   { calf: 200, juvenile: 0, adolescent: 0, adult: 200, elder: 0 }
  };
  h.count = fauna.agesTotal(h.ages);
  const winterDec = new Date(2026, 11, 1).getTime();  // 12 月 = winter（不繁殖）
  let calfD = 0, adultD = 0, totalD = 0;
  for (let i = 0; i < 10; i++) {
    const r = fauna.evaluateLifecycleStep(h, winterDec);
    calfD += r.mortByBand.calf;
    adultD += r.mortByBand.adult;
    totalD += r.deaths;
  }
  check(totalD > 0, `10 个冬步内有自然死亡发生（合计 ${totalD} 头）`);
  check(adultD >= 1, `成体(adult)也会自然死亡（${adultD} 头）——背景死亡不再只杀老象`);
  check(calfD > adultD, `幼体(calf)自然死亡(${calfD}) > 成体(adult)(${adultD})——幼体存活率 < 成体`);
}

// ========== 4. 猎杀后数量与年龄结构变化（走世界首群，经 onHerdLoss）==========
console.log('\n== 4. 猎杀：count 与年龄结构同步变化 ==');
{
  resetWorldHerd(12);
  const adultBefore = bandTotal(H.ages, 'adult');
  const r = fauna.onHerdLoss(H.id, 2, { mode: 'trap' });
  check(r && r.killed === 2, `trap 猎杀 2 头（killed=${r && r.killed}）`);
  check(H.count === 10, `种群 12 → ${H.count}`);
  check(bandTotal(H.ages, 'adult') === adultBefore - 2,
    `先取壮年：adult ${adultBefore} → ${bandTotal(H.ages, 'adult')}`);
}

// ========== 5. 灭绝路径：status='gone' + observe 过滤不回归（走世界首群）==========
console.log('\n== 5. 灭绝路径：status=gone，observe 不再报活体名（空迹叙事）==');
{
  resetWorldHerd(6);
  const hx = H.x, hy = H.y, hName = H.name;
  fauna.drainNotices();
  fauna.onHerdLoss(H.id, 10, { mode: 'trap' });   // 过度猎杀 → 推到灭绝
  check(H.status === 'gone', `猎杀清零 → status='gone'（实际 ${H.status}）`);
  check(H.goneAt > 0, 'goneAt 已落时间戳');
  check(fauna.onHerdLoss(H.id, 1, {}) === null, '绝群后再猎杀 → onHerdLoss 返回 null（不再减员）');
  check(fauna.drainNotices().some(n => n.type === 'herd_extinct'), '绝群进入广播队列（herd_extinct）');
  // observe 不回归：describeNearby 在绝群位置只放空迹叙事，不报活体名
  const desc = fauna.describeNearby(hx, hy);
  const text = (desc.tactical || []).join(' ');
  check(!text.includes(hName), `observe 不再出现绝群活体名「${hName}」（只留空迹叙事）`);
  check(/不见了|空荡/.test(text), '绝群位置 → 空迹叙事（兽道还在、象群不见了）');
  // tickLifecycle 不复活绝群
  fauna.tickLifecycle(H, Date.now());
  check(H.status === 'gone', 'tickLifecycle 不复活绝群（仍 gone）');
}

// ========== 6. 趋平衡：适中 K + 稳定季节 → 有界振荡，不跌到 0 ==========
console.log('\n== 6. K 与季节联动：种群在 K 附近有界振荡，不恒灭 ==');
{
  const h = makeHerd('eq', 12);
  h.capacity = 12;   // 钉住适中 K
  let t = new Date(2026, 0, 1).getTime();
  let minC = 1e9, maxC = -1, hitZero = false;
  for (let i = 0; i < 240; i++) {   // 20 年 = 240 个月月步
    t += MONTH;
    fauna.evaluateLifecycleStep(h, t);
    if (h.count <= 0) hitZero = true;
    minC = Math.min(minC, h.count);
    maxC = Math.max(maxC, h.count);
  }
  check(!hitZero && h.count > 0, `20 年季节循环后种群未归零（最终 ${h.count} 头）`);
  check(h.status !== 'gone', `未被判灭绝（status=${h.status}）——趋平衡而非恒灭`);
  check(minC >= 4, `全程数量在 K=12 附近的有界区间（min=${minC} ≥ 4，未崩）`);
  check(maxC <= 14, `全程不超承载力太多（max=${maxC} ≤ 14，密度反馈封顶）`);
  check(minC > 0 && maxC > 0, `有界区间 [${minC}, ${maxC}] 内振荡（≈ K=12）`);
}

// ========== 总结 ==========
Math.random = REAL_RANDOM;
console.log(`\n== _verify_herd_population_model: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
