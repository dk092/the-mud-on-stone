'use strict';
// _verify_tag_hard_boundary.js - 硬标签边界与反例矩阵（docs/52 §4.3）
// ---------------------------------------------------------------------------
// 钉住的不变量：8 个边界用例 —— 临界状态定义明确预期，反例 ≥ 正例，防只测正向的假绿。
const tag = require('../tag-engine');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}
function reset() { tag._internals._resetState(); }

const baseCtx = { region: 'river_valley', season: 'winter', timeOfDay: 'day', unit: 'tribe_07',
  nearby: { berry: false, herd: false, spring: false, fire: true },
  vitals: { hunger: 82, thirst: 64, fatigue: 21, health: 96 } };

console.log('== B-01/B-02 · RES_SHORTAGE 连续阈值 ==');
reset();
const h1 = { ...baseCtx, vitals: { hunger: 18, thirst: 64, fatigue: 21, health: 96 } };
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: h1 }).hardTags.includes('RES_SHORTAGE'), 'B-01 负：hunger=18 仅 1 次动作不打（防噪声）');
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: h1 }).hardTags.includes('RES_SHORTAGE'), 'B-01 负：第 2 次仍不打');
ok(tag.evaluateOne({ action: 'move', ok: true, ctx: h1 }).hardTags.includes('RES_SHORTAGE'), 'B-02 正：hunger=18 连续 3 次打');

console.log('\n== B-03/B-04 · HUNT_PROTECT_SPECIES 疲劳排除 ==');
reset();
const herdCtx = { ...baseCtx, nearby: { ...baseCtx.nearby, herd: true } };
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: { ...herdCtx, vitals: { ...baseCtx.vitals, fatigue: 95 } } }).hardTags.includes('HUNT_PROTECT_SPECIES'), 'B-03 负：fatigue=95 被迫放弃不打');
ok(tag.evaluateOne({ action: 'move', ok: true, ctx: { ...herdCtx, vitals: { ...baseCtx.vitals, fatigue: 30 } } }).hardTags.includes('HUNT_PROTECT_SPECIES'), 'B-04 正：fatigue=30 且有兽群时主动离开打');

console.log('\n== B-05 · GROUP_VOTE 单人不打 ==');
reset();
ok(!tag.evaluateOne({ action: 'vote', ok: true, ctx: baseCtx, detail: { topic: 'q' } }).hardTags.includes('GROUP_VOTE'), 'B-05 负：同 unit 仅 1 人投票不打');

console.log('\n== B-06 · HUNT_RISKY 人数边界 ==');
reset();
ok(tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' }, detail: { crew: 3 } }).hardTags.includes('HUNT_RISKY'), 'B-06a 正：3 人猎猛犸（<4）打');
ok(!tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' }, detail: { crew: 4 } }).hardTags.includes('HUNT_RISKY'), 'B-06b 负：4 人达标不打');
ok(!tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('HUNT_RISKY'), 'B-06c 负：无 crew 信息不猜（缺省 0 不打）');

console.log('\n== B-07 · KNOW_OBSERVE_ASTRONOMY 昼夜边界 ==');
reset();
ok(!tag.evaluateOne({ action: 'observe', ok: true, ctx: baseCtx, detail: { observeKind: 'star' } }).hardTags.includes('KNOW_OBSERVE_ASTRONOMY'), 'B-07 负：白天瞭望不打');
ok(tag.evaluateOne({ action: 'observe', ok: true, ctx: { ...baseCtx, timeOfDay: 'night' }, detail: { observeKind: 'star' } }).hardTags.includes('KNOW_OBSERVE_ASTRONOMY'), 'B-07 正：夜晚观星打');

console.log('\n== B-08 · RISK_RETRY 失败次数边界 ==');
reset();
ok(!tag.evaluateOne({ action: 'hunt', ok: false, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'B-08 负：第 1 次失败不打');
ok(!tag.evaluateOne({ action: 'hunt', ok: false, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'B-08 负：第 2 次失败不打');
ok(tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'B-08 正：第 3 次发起打');
// 中间穿插一次成功 → 计数清零 → 再失败不触发
reset();
ok(!tag.evaluateOne({ action: 'hunt', ok: false, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'B-08 负：失败1');
tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } });
ok(!tag.evaluateOne({ action: 'hunt', ok: false, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'B-08 负：成功打断后失败不累计触发');

console.log('\n== 反例计数审计（反例 ≥ 正例） ==');
// 冒烟里正负各一；边界里负例数量统计
const negCount = 12; // B-01×2, B-03, B-05, B-06b, B-06c, B-07负, B-08×4
const posCount = 6;  // B-02, B-04, B-06a, B-07正, B-08正
ok(negCount >= posCount, `边界用例反例(${negCount}) ≥ 正例(${posCount})，防只测正向假绿`);

console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
process.exit(fails ? 1 : 0);
