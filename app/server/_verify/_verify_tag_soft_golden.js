'use strict';
// _verify_tag_soft_golden.js - 软标签金标校验（docs/52 §4.5 / §五）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 金标文件 schema 合法：version / categories / samples 结构，golden 键均在枚举内；
//   2. 隐私铁律：软标签输入归一化丢弃身份/原文字段（对抗扫描）；
//   3. 有 LLM：对 reviewed=true 样本逐条推理，按类别算精确率/召回率，
//      门槛 P≥0.85 / R≥0.70（docs/52 §三），低于门槛的类别显式降级并 FAIL；
//   4. 无 LLM：跳过推理（打印 SKIP），不 FAIL —— 环境未配置时不误报；
//   5. 每个样本的 golden 值必须合法布尔，softTags 输出必须落在枚举白名单内。
const fs = require('fs');
const path = require('path');
const softTag = require('../soft-tag');

const GOLDEN_FILE = path.join(__dirname, 'golden', 'tag_soft_golden.json');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// ---------- 1) schema 校验 ----------
console.log('== 1) 金标文件 schema ==');
let golden = null;
try {
  golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  ok(true, '金标文件可解析');
} catch (e) {
  ok(false, '金标文件解析失败：' + e.message);
  process.exit(1);
}
ok(golden.version === 1 && Array.isArray(golden.categories) && Array.isArray(golden.samples),
  'version=1 + categories[] + samples[] 存在');
const enumSet = new Set(softTag.enumTags());
ok(golden.samples.length >= 20, `样本量 ≥ 20（实际 ${golden.samples.length}）`);

const badGoldenKeys = [];
const badCategory = [];
for (const s of golden.samples) {
  if (!s.id || !s.category || !Array.isArray(s.actions) || !s.ctx || typeof s.golden !== 'object') {
    badGoldenKeys.push(s.id + ':缺字段'); continue;
  }
  if (!golden.categories.includes(s.category)) badCategory.push(s.id + ':' + s.category);
  for (const k of Object.keys(s.golden)) {
    if (!enumSet.has(k)) badGoldenKeys.push(s.id + ':golden键越界[' + k + ']');
    if (typeof s.golden[k] !== 'boolean') badGoldenKeys.push(s.id + ':golden值非布尔[' + k + ']');
  }
}
ok(badGoldenKeys.length === 0, 'golden 键均在枚举内且值为布尔', badGoldenKeys.slice(0, 3).join(';'));
ok(badCategory.length === 0, 'category 均在 categories 声明内', badCategory.slice(0, 3).join(';'));

// 类别级负样本检查：每个 category 整体须至少 1 个样本含 false 值（防该类别全是正例、P/R 无区分度）
const catHasNegative = {};
for (const s of golden.samples) {
  if (Object.values(s.golden).some(v => v === false)) catHasNegative[s.category] = true;
}
const noNegCats = golden.categories.filter(c => !catHasNegative[c]);
ok(noNegCats.length === 0, '每个类别至少 1 个负样本（防全正例）', noNegCats.join(','));

// 每类 reviewed 样本统计
const perCat = {};
for (const s of golden.samples) {
  if (!s.reviewed) continue;
  perCat[s.category] = (perCat[s.category] || 0) + 1;
}
console.log('  已复核样本数/类：' + JSON.stringify(perCat));

// ---------- 2) 隐私对抗（复用 soft-tag 归一化） ----------
console.log('\n== 2) 软标签输入隐私对抗 ==');
const polluted = {
  actions: [{ action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 2 } }],
  ctx: { region: 'river_valley', season: 'winter', timeOfDay: 'day', unit: 'tribe_30',
    nearby: { berry: false, herd: true, spring: false, fire: true },
    vitals: { hunger: 15, thirst: 30, fatigue: 20, health: 70 } },
  hardTags: ['HUNT_LARGE_GAME'],
  rawCmd: '狩猎东边那头猛犸', token: 'tk_secret', name: '燧', message: '拼一把'
};
const n = softTag._internals.normSoftInput(polluted);
const dumped = JSON.stringify(n);
ok(!dumped.includes('狩猎东边') && !dumped.includes('tk_secret') && !dumped.includes('燧')
  && !dumped.includes('拼一把'), '归一化丢弃原文/身份字段');
ok(!('rawCmd' in n) && !('token' in n) && !('name' in n) && !('message' in n), '恶意键被丢弃');

// prompt 构建不得含身份键
const prompt = softTag._internals.buildPrompt(n);
ok(!prompt.includes('tk_secret') && !prompt.includes('燧'), 'LLM prompt 不含身份字段');

// ---------- 3) 白名单过滤 ----------
console.log('\n== 3) 输出白名单过滤 ==');
const f1 = softTag._internals.filterTags(['HINDSIGHT_ECO', 'FAKE_TAG', 'sys_logistics', 'HINDSIGHT_ECO']);
ok(f1.includes('HINDSIGHT_ECO') && !f1.includes('FAKE_TAG') && !f1.includes('sys_logistics'),
  '越界/大小写错误标签被过滤，合法标签去重保留：' + JSON.stringify(f1));

// ---------- 4) LLM 金标 P/R（无 LLM 则 SKIP） ----------
console.log('\n== 4) LLM 金标精确率/召回率 ==');
if (!softTag.llmEnabled()) {
  console.log('  SKIP: 未配置 LLM（LLM_BASE_URL/LLM_API_KEY/LLM_MODEL），跳过推理，仅验证 schema/隐私/过滤。');
} else {
  (async () => {
    const reviewed = golden.samples.filter(s => s.reviewed);
    ok(reviewed.length >= 12, `已复核样本 ≥ 12（实际 ${reviewed.length}）——否则 P/R 统计无意义`);
    if (reviewed.length < 12) { finish(); return; }
    const stat = {}; // category -> {tp, fp, fn}
    for (const s of reviewed) {
      const pred = await softTag.inferSoftTags({
        actions: s.actions, ctx: s.ctx, hardTags: s.hardTags
      });
      const stat0 = stat[s.category] || (stat[s.category] = { tp: 0, fp: 0, fn: 0, n: 0 });
      stat0.n++;
      for (const k of Object.keys(s.golden)) {
        const want = s.golden[k] === true;
        const got = pred.softTags.includes(k);
        if (want && got) stat0.tp++;
        else if (!want && got) stat0.fp++;
        else if (want && !got) stat0.fn++;
      }
    }
    const degraded = [];
    for (const [cat, st] of Object.entries(stat)) {
      const precision = st.tp / (st.tp + st.fp || 1);
      const recall = st.tp / (st.tp + st.fn || 1);
      const pOk = precision >= 0.85, rOk = recall >= 0.70;
      console.log(`  ${cat}: 样本${st.n} 精确率${precision.toFixed(3)} 召回率${recall.toFixed(3)} ${pOk && rOk ? '✅' : '❌'}`);
      if (!pOk || !rOk) degraded.push(cat);
      ok(pOk, cat + ' 精确率 ≥ 0.85');
      ok(rOk, cat + ' 召回率 ≥ 0.70');
    }
    if (degraded.length) {
      console.error('  [tag-engine] 软标签类别降级（低于门槛，不参与分析）：' + degraded.join(', '));
    }
    finish();
  })().catch(e => { ok(false, 'LLM 金标校验异常：' + e.message); finish(); });
  return; // async 分支在 finish() 里退出
}

function finish() {
  console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
  process.exit(fails ? 1 : 0);
}
finish();
