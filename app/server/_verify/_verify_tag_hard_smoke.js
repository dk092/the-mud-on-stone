'use strict';
// _verify_tag_hard_smoke.js - 硬标签冒烟：每条规则 1 正 + 1 负（docs/52 §4.2）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 26 个硬标签每个都有 1 个正向命中 + 1 个负向不命中；
//   2. 正例绝不带出相邻错误标签（HUNT_SMALL ⇄ HUNT_LARGE_GAME 等）；
//   3. 规则版本存在。
const tag = require('../tag-engine');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}
function reset() { tag._internals._resetState(); }

// 便捷构造
const baseCtx = { region: 'river_valley', season: 'winter', timeOfDay: 'day', unit: 'tribe_07',
  nearby: { berry: false, herd: false, spring: false, fire: true },
  vitals: { hunger: 82, thirst: 64, fatigue: 21, health: 96 } };

console.log('== 1) RESOURCE 类 ==');
reset();
ok(tag.evaluateOne({ action: 'gather', ok: true, ctx: baseCtx }).hardTags.includes('RES_COLLECT'), 'RES_COLLECT 正：采集成功');
ok(!tag.evaluateOne({ action: 'gather', ok: false, ctx: baseCtx }).hardTags.includes('RES_COLLECT'), 'RES_COLLECT 负：采集失败');
ok(tag.evaluateOne({ action: 'cache', ok: true, ctx: baseCtx }).hardTags.includes('RES_STORE'), 'RES_STORE 正：入仓');
ok(!tag.evaluateOne({ action: 'gather', ok: true, ctx: baseCtx }).hardTags.includes('RES_STORE'), 'RES_STORE 负：只采集不存放');
ok(tag.evaluateOne({ action: 'distribute', ok: true, ctx: baseCtx, detail: { recipients: 2 } }).hardTags.includes('RES_DISTRIBUTE'), 'RES_DISTRIBUTE 正：≥2 人分配');
ok(!tag.evaluateOne({ action: 'distribute', ok: true, ctx: baseCtx, detail: { recipients: 1 } }).hardTags.includes('RES_DISTRIBUTE'), 'RES_DISTRIBUTE 负：仅 1 人');
ok(tag.evaluateOne({ action: 'trade', ok: true, ctx: { ...baseCtx, unit: 'tribe_07' }, detail: { crossUnit: true } }).hardTags.includes('RES_TRADE'), 'RES_TRADE 正：跨 unit 交易');
ok(!tag.evaluateOne({ action: 'trade', ok: true, ctx: { ...baseCtx, unit: 'tribe_07' }, detail: { crossUnit: false } }).hardTags.includes('RES_TRADE'), 'RES_TRADE 负：同 unit 内部转移');
// RES_SHORTAGE：连续 3 次
reset();
const h1 = { ...baseCtx, vitals: { hunger: 18, thirst: 64, fatigue: 21, health: 96 } };
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: h1 }).hardTags.includes('RES_SHORTAGE'), 'RES_SHORTAGE 负：第 1 次低饥饿不打');
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: h1 }).hardTags.includes('RES_SHORTAGE'), 'RES_SHORTAGE 负：第 2 次低饥饿不打');
ok(tag.evaluateOne({ action: 'move', ok: true, ctx: h1 }).hardTags.includes('RES_SHORTAGE'), 'RES_SHORTAGE 正：连续 3 次低饥饿打');

console.log('\n== 2) HUNT 类 ==');
reset();
ok(tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'deer', size: 'small' } }).hardTags.includes('HUNT_SMALL'), 'HUNT_SMALL 正：鹿');
const lg = tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags;
ok(lg.includes('HUNT_LARGE_GAME'), 'HUNT_LARGE_GAME 正：猛犸');
ok(!lg.includes('HUNT_SMALL'), 'HUNT_LARGE_GAME 负向隔离：猛犸不误打 HUNT_SMALL');
const small = tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'deer', size: 'small' } }).hardTags;
ok(!small.includes('HUNT_LARGE_GAME'), 'HUNT_SMALL 负向隔离：小兽不误打 LARGE');
ok(tag.evaluateOne({ action: 'craft', ok: true, ctx: baseCtx, detail: { craftKind: 'pit_trap' } }).hardTags.includes('HUNT_TRAP_BUILD'), 'HUNT_TRAP_BUILD 正：挖坑');
ok(!tag.evaluateOne({ action: 'craft', ok: true, ctx: baseCtx, detail: { craftKind: 'stone_axe' } }).hardTags.includes('HUNT_TRAP_BUILD'), 'HUNT_TRAP_BUILD 负：石斧不算陷阱');
ok(tag.evaluateOne({ action: 'pact', ok: true, ctx: baseCtx, detail: { kind: 'hunt_quota' } }).hardTags.includes('HUNT_QUOTA_SET'), 'HUNT_QUOTA_SET 正：部落狩猎上限共识');
ok(!tag.evaluateOne({ action: 'pact', ok: true, ctx: baseCtx, detail: { kind: 'alliance' } }).hardTags.includes('HUNT_QUOTA_SET'), 'HUNT_QUOTA_SET 负：其他共识');
ok(tag.evaluateOne({ action: 'move', ok: true, ctx: { ...baseCtx, nearby: { ...baseCtx.nearby, herd: true } } }).hardTags.includes('HUNT_PROTECT_SPECIES'), 'HUNT_PROTECT_SPECIES 正：有兽群且主动离开');
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: { ...baseCtx, nearby: { ...baseCtx.nearby, herd: true }, vitals: { ...baseCtx.vitals, fatigue: 95 } } }).hardTags.includes('HUNT_PROTECT_SPECIES'), 'HUNT_PROTECT_SPECIES 负：疲劳过高被迫离开');
ok(tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' }, detail: { crew: 2 } }).hardTags.includes('HUNT_RISKY'), 'HUNT_RISKY 正：2 人猎猛犸');
ok(!tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' }, detail: { crew: 4 } }).hardTags.includes('HUNT_RISKY'), 'HUNT_RISKY 负：4 人达标');

console.log('\n== 3) GROUP 类 ==');
reset();
ok(tag.evaluateOne({ action: 'join', ok: true, ctx: baseCtx, detail: { createdUnit: true } }).hardTags.includes('GROUP_FORM'), 'GROUP_FORM 正：新建部落');
ok(!tag.evaluateOne({ action: 'join', ok: true, ctx: baseCtx, detail: { createdUnit: false } }).hardTags.includes('GROUP_FORM'), 'GROUP_FORM 负：加入既有部落');
ok(tag.evaluateOne({ action: 'assign_role', ok: true, ctx: baseCtx, detail: { target: 'p_other', role: 'scout' } }).hardTags.includes('GROUP_ROLE_ASSIGN'), 'GROUP_ROLE_ASSIGN 正：指派他人');
ok(!tag.evaluateOne({ action: 'assign_role', ok: true, ctx: baseCtx, detail: { target: 'self', role: 'scout' } }).hardTags.includes('GROUP_ROLE_ASSIGN'), 'GROUP_ROLE_ASSIGN 负：自我任命');
// GROUP_VOTE：同 unit 同议题 ≥2 人次
reset();
ok(!tag.evaluateOne({ action: 'vote', ok: true, ctx: baseCtx, detail: { topic: 'quota' } }).hardTags.includes('GROUP_VOTE'), 'GROUP_VOTE 负：仅 1 人次');
ok(tag.evaluateOne({ action: 'vote', ok: true, ctx: baseCtx, detail: { topic: 'quota' } }).hardTags.includes('GROUP_VOTE'), 'GROUP_VOTE 正：第 2 人次');
ok(tag.evaluateOne({ action: 'teach', ok: true, ctx: baseCtx, detail: { target: 'p_other' } }).hardTags.includes('GROUP_KNOWLEDGE_PASS'), 'GROUP_KNOWLEDGE_PASS 正：教他人');
ok(!tag.evaluateOne({ action: 'teach', ok: true, ctx: baseCtx, detail: { target: 'self' } }).hardTags.includes('GROUP_KNOWLEDGE_PASS'), 'GROUP_KNOWLEDGE_PASS 负：自学');
ok(tag.evaluateOne({ action: 'conflict', ok: true, ctx: baseCtx }).hardTags.includes('GROUP_CONFLICT'), 'GROUP_CONFLICT 正');
ok(tag.evaluateOne({ action: 'alliance', ok: true, ctx: { ...baseCtx, unit: 'tribe_07' }, detail: { crossUnit: true } }).hardTags.includes('GROUP_ALLIANCE'), 'GROUP_ALLIANCE 正：跨部落结盟');
ok(!tag.evaluateOne({ action: 'alliance', ok: true, ctx: { ...baseCtx, unit: 'tribe_07' }, detail: { crossUnit: false } }).hardTags.includes('GROUP_ALLIANCE'), 'GROUP_ALLIANCE 负：同部落');
ok(tag.evaluateOne({ action: 'split', ok: true, ctx: baseCtx, detail: { newUnit: true } }).hardTags.includes('GROUP_SECEDE'), 'GROUP_SECEDE 正：分裂出新部落');
ok(!tag.evaluateOne({ action: 'split', ok: true, ctx: baseCtx, detail: { newUnit: false } }).hardTags.includes('GROUP_SECEDE'), 'GROUP_SECEDE 负：普通迁移');
// GROUP_ROTATE：同岗位轮换 ≥2 次
reset();
const ra = tag.evaluateOne({ action: 'assign_role', ok: true, ctx: baseCtx, detail: { target: 'a', role: 'watch' } }).hardTags;
ok(!ra.includes('GROUP_ROTATE'), 'GROUP_ROTATE 负：第 1 次轮换不打');
ok(tag.evaluateOne({ action: 'assign_role', ok: true, ctx: baseCtx, detail: { target: 'b', role: 'watch' } }).hardTags.includes('GROUP_ROTATE'), 'GROUP_ROTATE 正：第 2 次轮换');

console.log('\n== 4) KNOWLEDGE 类 ==');
reset();
const nightCtx = { ...baseCtx, timeOfDay: 'night' };
ok(tag.evaluateOne({ action: 'observe', ok: true, ctx: nightCtx, detail: { observeKind: 'star' } }).hardTags.includes('KNOW_OBSERVE_ASTRONOMY'), 'KNOW_OBSERVE_ASTRONOMY 正：夜晚观星');
ok(!tag.evaluateOne({ action: 'observe', ok: true, ctx: baseCtx, detail: { observeKind: 'star' } }).hardTags.includes('KNOW_OBSERVE_ASTRONOMY'), 'KNOW_OBSERVE_ASTRONOMY 负：白天瞭望');
ok(tag.evaluateOne({ action: 'craft', ok: true, ctx: baseCtx }).hardTags.includes('KNOW_CRAFT'), 'KNOW_CRAFT 正：打制成功');
ok(!tag.evaluateOne({ action: 'craft', ok: false, ctx: baseCtx }).hardTags.includes('KNOW_CRAFT'), 'KNOW_CRAFT 负：失败');
ok(tag.evaluateOne({ action: 'record', ok: true, ctx: baseCtx }).hardTags.includes('KNOW_RECORD'), 'KNOW_RECORD 正：结绳记事');
ok(!tag.evaluateOne({ action: 'record', ok: false, ctx: baseCtx }).hardTags.includes('KNOW_RECORD'), 'KNOW_RECORD 负：未落记录');
ok(tag.evaluateOne({ action: 'knowledge_view', ok: true, ctx: baseCtx, detail: { subject: 'calendar' } }).hardTags.includes('KNOW_RESEARCH'), 'KNOW_RESEARCH 正：研究台课题');
ok(!tag.evaluateOne({ action: 'knowledge_view', ok: true, ctx: baseCtx, detail: { subject: 'reference' } }).hardTags.includes('KNOW_RESEARCH'), 'KNOW_RESEARCH 负：公开参考书');

console.log('\n== 5) RISK 类 ==');
reset();
ok(tag.evaluateOne({ action: 'move', ok: true, ctx: baseCtx, detail: { evading: true } }).hardTags.includes('RISK_AVOID'), 'RISK_AVOID 正：主动撤离');
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: baseCtx, detail: { evading: false } }).hardTags.includes('RISK_AVOID'), 'RISK_AVOID 负：普通移动');
ok(tag.evaluateOne({ action: 'sacrifice', ok: true, ctx: baseCtx }).hardTags.includes('RISK_SACRIFICE'), 'RISK_SACRIFICE 正');
ok(!tag.evaluateOne({ action: 'move', ok: true, ctx: baseCtx }).hardTags.includes('RISK_SACRIFICE'), 'RISK_SACRIFICE 负');
// RISK_RETRY：同一动作失败 2 次后第 3 次发起
reset();
ok(!tag.evaluateOne({ action: 'hunt', ok: false, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'RISK_RETRY 负：第 1 次失败');
ok(!tag.evaluateOne({ action: 'hunt', ok: false, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'RISK_RETRY 负：第 2 次失败');
ok(tag.evaluateOne({ action: 'hunt', ok: true, ctx: baseCtx, prey: { kind: 'mammoth', size: 'large' } }).hardTags.includes('RISK_RETRY'), 'RISK_RETRY 正：第 3 次仍发起');

console.log('\n== 6) 版本 ==');
ok(typeof tag.rulesVersion() === 'string' && tag.rulesVersion().startsWith('v'), 'RULES_VERSION 显式声明：' + tag.rulesVersion());

console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
process.exit(fails ? 1 : 0);
