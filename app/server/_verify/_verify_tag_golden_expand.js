'use strict';
// _verify_tag_golden_expand.js - 金标扩充与半自动评审（docs/52 P3-③）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 金标集每类 ≥30 条（HINDSIGHT / SYSTEM_PLAN / MODERN_VALUE / RISK_PERCEPT）；
//   2. 全部样本 reviewed=true（作者已确认，才可参与 P/R 门槛）；
//   3. schema 合法：id 唯一 / category 白名单 / golden 键在软标签白名单内；
//   4. 半自动评审工具 golden-curator 可用：suggestTags 降级不报错、merge 幂等。
const path = require('path');
const fs = require('fs');
const os = require('os');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-tgolden-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

const curator = require('../golden-curator');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

console.log('== 1) 金标集规模（每类 ≥30） ==');
const v = curator.validateGolden();
ok(v.ok, 'validateGolden 通过' + (v.problems.length ? '：' + v.problems.slice(0, 3).join('; ') : ''));
for (const cat of ['HINDSIGHT', 'SYSTEM_PLAN', 'MODERN_VALUE', 'RISK_PERCEPT']) {
  const n = v.perCategory[cat] || 0;
  ok(n >= 30, cat + ' ≥30 条（实际 ' + n + '）');
}
ok(v.total >= 120, '总样本 ≥120（实际 ' + v.total + '）');

console.log('\n== 2) 全部 reviewed + id 唯一 ==');
const g = curator.loadGolden();
const ids = new Set();
let allReviewed = true;
for (const s of g.samples) {
  if (!s.reviewed) allReviewed = false;
  ids.add(s.id);
}
ok(allReviewed, '全部样本 reviewed=true');
ok(ids.size === g.samples.length, 'id 唯一（' + ids.size + '/' + g.samples.length + '）');

console.log('\n== 3) 正负样本覆盖（每类既有 true 也有 false） ==');
for (const cat of ['HINDSIGHT', 'SYSTEM_PLAN', 'MODERN_VALUE', 'RISK_PERCEPT']) {
  const list = g.samples.filter(s => s.category === cat);
  const hasTrue = list.some(s => Object.values(s.golden).some(Boolean));
  const hasFalse = list.some(s => Object.values(s.golden).some(x => x === false));
  ok(hasTrue && hasFalse, cat + ' 同时含正/负样本');
}

console.log('\n== 4) 半自动评审工具 ==');
(async () => {
  // suggestTags：无 LLM 时降级返回 source 标记，不抛错
  const sug = await curator.suggestTags({ actions: [{ action: 'pact', ok: true }], ctx: { region: 'river_valley' } });
  ok(Array.isArray(sug.suggested) && typeof sug.source === 'string', 'suggestTags 返回 {suggested[], source}（无LLM降级不报错）');
  // merge 幂等：重复合并同 id 不重复追加
  const dup = [{ id: 'h99', category: 'HINDSIGHT', reviewed: true, scenario: '幂等测试', actions: [{ action: 'gather', ok: true }], ctx: {}, hardTags: [], golden: { HINDSIGHT_ECO: false } }];
  const r1 = curator.mergeReviewedSamples(dup, curator.GOLDEN_PATH);
  const r2 = curator.mergeReviewedSamples(dup, curator.GOLDEN_PATH);
  ok(r1.added === 1 && r2.added === 0, 'merge 幂等：首次新增 1，重复运行新增 0');
  // 清理测试样本 h99
  const g2 = curator.loadGolden();
  g2.samples = g2.samples.filter(s => s.id !== 'h99');
  fs.writeFileSync(curator.GOLDEN_PATH, JSON.stringify(g2, null, 2) + '\n', 'utf8');
  const v2 = curator.validateGolden();
  ok(v2.total === 120, '清理后恢复 120 条');

  console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('EXC:', e); process.exit(1); });
