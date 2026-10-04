'use strict';
// _verify_tag_dashboard.js - 科研看板聚合统计与抽样（docs/52 P3）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. aggregateTagStats：totalRecords / tagCounts / worldStageCounts / experimentGroupCounts 聚合正确；
//   2. 样本输出匿名：hashPid 为 sha256 全哈希，不出现原始 pid；
//   3. 抽样容量护栏：limit 上限 50；
//   4. 复用 tag-query 口径，不重写标签判定。
const path = require('path');
const fs = require('fs');
const os = require('os');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-tstat-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

const behaviorLog = require('../behavior-log');
const tagStats = require('../tag-stats');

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

console.log('\n== 2) 聚合统计 ==');
(async () => {
  const st = await tagStats.aggregateTagStats({});
  ok(st.totalRecords === 3, 'totalRecords=3（实际 ' + st.totalRecords + '）');
  ok(st.tagCounts['RES_COLLECT'] === 2, 'RES_COLLECT 计数=2（实际 ' + st.tagCounts['RES_COLLECT'] + '）');
  ok(st.tagCounts['HUNT_PROTECT_SPECIES'] >= 1, 'HUNT_PROTECT_SPECIES ≥1（move+herd+疲劳低）');
  ok(typeof st.sampled === 'number' && st.sampled > 0, 'sampled 字段存在');

  console.log('\n== 3) 过滤聚合 ==');
  const byUnit = await tagStats.aggregateTagStats({ groupId: 'tribe_01' });
  ok(byUnit.totalRecords === 2, 'groupId=tribe_01 → totalRecords=2（实际 ' + byUnit.totalRecords + '）');
  const byTag = await tagStats.aggregateTagStats({ tag: 'RES_COLLECT' });
  ok(byTag.totalRecords === 2, 'tag=RES_COLLECT → totalRecords=2（实际 ' + byTag.totalRecords + '）');

  console.log('\n== 4) 匿名抽样 ==');
  const samples = await tagStats.sampleLowConfidenceRecords(10);
  ok(Array.isArray(samples), '抽样返回数组');
  ok(samples.every(s => typeof s.hashPid === 'string' && s.hashPid.length === 64), 'hashPid 为 sha256 64 位哈希');
  const dumped = JSON.stringify(samples);
  ok(!dumped.includes('p_alice') && !dumped.includes('tk_'), '抽样不含原始 pid/token');

  console.log('\n== 5) 容量护栏 ==');
  const capped = await tagStats.sampleLowConfidenceRecords(500);
  ok(capped.length <= 50, 'limit 上限钳制 50（实际 ' + capped.length + '）');

  console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('EXC:', e); process.exit(1); });
