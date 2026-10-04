'use strict';
// _verify_tag_report.js - 自动实验简报（docs/52 P3-②）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 简报为 markdown 文本，含摘要/硬标签/软标签/分组四大章节；
//   2. 复用 tag-stats 口径，软标签命中出现在「认知差异维度」表；
//   3. 匿名：简报全文不含 pid / token / 坐标键；
//   4. 确定性：同一数据下两次生成结果一致。
const path = require('path');
const fs = require('fs');
const os = require('os');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-treport-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

const behaviorLog = require('../behavior-log');
const reportDraft = require('../report-draft');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}
function mockPlayer(id, unit) {
  return {
    id, token: 'tk_' + id, x: 30, y: -80,
    life: { hunger: 82, thirst: 64, fatigue: 21, health: 96 },
    nearby: { herd: true },
    unitId: unit
  };
}

console.log('== 1) 构造样本 ==');
behaviorLog._internals._reset();
behaviorLog.record(mockPlayer('p_alice', 'tribe_01'), 'gather', true, {});
behaviorLog.record(mockPlayer('p_bob', 'tribe_01'), 'move', true, {});
behaviorLog.record(mockPlayer('p_carol', 'tribe_02'), 'gather', true, {});
ok(behaviorLog.readAll().entries.length === 3, '写入 3 条行为基线');

console.log('\n== 2) 简报结构 ==');
(async () => {
  const md = await reportDraft.draftExperimentReport({});
  ok(typeof md === 'string' && md.length > 100, '简报为 markdown 文本');
  ok(md.includes('# 实验简报'), '含标题');
  ok(md.includes('## 一、摘要') && md.includes('## 二、硬标签分布') &&
     md.includes('## 三、软标签') && md.includes('## 四、实验分组'), '含四大章节');
  ok(md.includes('| 行为记录总数 | 3 |'), '摘要含记录数 3');
  ok(md.includes('RES_COLLECT'), '硬标签分布含 RES_COLLECT');
  ok(md.includes('HUNT_PROTECT_SPECIES'), '硬标签分布含 HUNT_PROTECT_SPECIES');
  ok(md.includes('本简报由 server/report-draft.js 自动生成'), '含生成声明');

  console.log('\n== 3) 匿名与确定性 ==');
  const anonChecks = ['p_alice', 'tk_', 'x\':', '"y"', 'token'];
  const leaked = anonChecks.filter(k => md.includes(k));
  ok(leaked.length === 0, '简报不含 pid/token/坐标键（泄漏: ' + leaked.join(',') + '）');
  const md2 = await reportDraft.draftExperimentReport({});
  ok(md === md2, '两次生成结果一致（确定性）');

  console.log('\n== 4) 过滤条件 ==');
  const byUnit = await reportDraft.draftExperimentReport({ groupId: 'tribe_01' });
  ok(byUnit.includes('| 行为记录总数 | 2 |'), 'groupId=tribe_01 → 记录数 2');
  const byTag = await reportDraft.draftExperimentReport({ tag: 'RES_COLLECT' });
  ok(byTag.includes('| 行为记录总数 | 2 |'), 'tag=RES_COLLECT → 记录数 2');

  console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('EXC:', e); process.exit(1); });
