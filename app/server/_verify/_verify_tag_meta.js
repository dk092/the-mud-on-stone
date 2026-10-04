'use strict';
// _verify_tag_meta.js - 元标签分组正确性（docs/52 §4.6 M-01~M-08）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 游玩时长三档映射 EXP_NEW / EXP_LIGHT / EXP_HEAVY；
//   2. 部落状态三态映射；
//   3. 实验分组两态映射（free / guided）。
const tag = require('../tag-engine');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

function metaOf(p) { return tag.evaluateOne({ action: 'move', ok: true, ctx: {} }, p).metaTags; }

console.log('== M-01~M-03 · 游玩时长三档 ==');
ok(metaOf({ playHours: 0.5 }).includes('EXP_NEW'), 'M-01 时长<1h → EXP_NEW');
ok(!metaOf({ playHours: 0.5 }).includes('EXP_LIGHT'), 'M-01b 不误打 EXP_LIGHT');
ok(metaOf({ playHours: 5 }).includes('EXP_LIGHT'), 'M-02 1h≤时长<20h → EXP_LIGHT');
ok(!metaOf({ playHours: 5 }).includes('EXP_HEAVY'), 'M-02b 不误打 EXP_HEAVY');
ok(metaOf({ playHours: 30 }).includes('EXP_HEAVY'), 'M-03 时长≥20h → EXP_HEAVY');
ok(metaOf({ playSeconds: 71999 }).includes('EXP_LIGHT'), 'M-03b playSeconds=71999(<20h) → EXP_LIGHT（边界：未满 20h 不算 HEAVY）');
ok(metaOf({ playSeconds: 72000 }).includes('EXP_HEAVY'), 'M-03c playSeconds=72000(恰 20h) → EXP_HEAVY（≥20h 算 HEAVY）');

console.log('\n== M-04~M-06 · 部落状态三态 ==');
ok(metaOf({ tribeState: 'growing' }).includes('TRIB_GROWING'), 'M-04 人口增长 → TRIB_GROWING');
ok(metaOf({ tribeState: 'stable' }).includes('TRIB_STABLE'), 'M-05 人口稳定 → TRIB_STABLE');
ok(metaOf({ tribeState: 'collapse' }).includes('TRIB_COLLAPSE'), 'M-06 濒临覆灭 → TRIB_COLLAPSE');
const unknownTribe = metaOf({ tribeState: 'other' });
ok(!unknownTribe.some(t => t.startsWith('TRIB_')), 'M-06b 未知部落状态不产生任何 TRIB_ 标签');

console.log('\n== M-07/M-08 · 实验分组两态 ==');
ok(metaOf({ experimentGroup: 'free' }).includes('EXP_FREE'), 'M-07 对照组A → EXP_FREE');
ok(metaOf({ experimentGroup: 'guided' }).includes('EXP_GUIDED'), 'M-08 对照组B → EXP_GUIDED');
const unknownGroup = metaOf({ experimentGroup: 'x' });
ok(!unknownGroup.some(t => t.startsWith('EXP_') && t !== 'EXP_NEW' && t !== 'EXP_LIGHT' && t !== 'EXP_HEAVY'),
  'M-08b 未知实验分组不产生分组标签（仅时长档保留）');

console.log('\n== 缺省输入 ==');
const def = metaOf({});
ok(def.includes('EXP_NEW'), '缺省时长 → EXP_NEW（防 NaN）');

console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
process.exit(fails ? 1 : 0);
