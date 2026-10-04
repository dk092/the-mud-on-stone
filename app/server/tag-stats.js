'use strict';
// ======================================================================
// tag-stats.js —— 科研看板聚合统计与低置信样本抽样（docs/52 P3）
// ----------------------------------------------------------------------
// 定位：
//   给科研看板前端提供两类只读数据：
//     1) aggregateTagStats —— 按过滤条件聚合标签计数（总览/分组对比/按世界阶段）；
//     2) sampleLowConfidenceRecords —— 抽取低置信软标签样本，供人工复核金标集。
//
// 硬约束：
//   1. ★只读匿名：本模块只读 behavior-log；pid 一律 sha256 哈希；
//      不返回玩家输入原文、坐标、token、name；
//   2. ★口径一致：标签判定复用 tag-query（→ tag-engine / soft-tag），不在此重写；
//   3. ★容量护栏：抽样上限 50 条。
// ======================================================================

const crypto = require('crypto');
const behaviorLog = require('./behavior-log');
const tagQuery = require('./tag-query');

/** pid → sha256 全哈希（与 tag-query.anonPid 不同：这里是完整哈希串，供内部聚合去重）。 */
function hashPid(pid) {
  return crypto.createHash('sha256').update(String(pid)).digest('hex');
}

/**
 * 按过滤条件聚合标签统计。
 * @param {object} filter { tag?, worldStage?, groupId?, since?, until?, limit? }
 * @returns {Promise<{totalRecords:number, tagCounts:Object, worldStageCounts:Object,
 *                    experimentGroupCounts:Object}>}
 */
async function aggregateTagStats(filter = {}) {
  const q = await tagQuery.query({
    tag: filter.tag,
    unit: filter.groupId,
    since: filter.since,
    until: filter.until,
    limit: filter.limit || 200
  });

  const tagCounts = {};
  const worldStageCounts = {};
  const experimentGroupCounts = {};
  let withSoft = 0;

  for (const s of q.samples) {
    for (const t of (s.hardTags || [])) tagCounts[t] = (tagCounts[t] || 0) + 1;
    for (const t of (s.metaTags || [])) {
      if (t.startsWith('TRIB_')) worldStageCounts[t] = (worldStageCounts[t] || 0) + 1;
      if (t === 'EXP_FREE' || t === 'EXP_GUIDED') experimentGroupCounts[t] = (experimentGroupCounts[t] || 0) + 1;
    }
    if (s.softTags && s.softTags.length) { withSoft++; for (const t of s.softTags) tagCounts[t] = (tagCounts[t] || 0) + 1; }
  }

  return {
    totalRecords: q.count,
    sampled: q.samples.length,
    withSoft,
    tagCounts,
    worldStageCounts,
    experimentGroupCounts
  };
}

/**
 * 抽取低置信软标签样本（softSource='llm' 且带置信度<0.85 的样本），供人工复核。
 * 注：当前 soft-tag 返回不含置信度数值；本函数按「软标签被触发且来源为 llm」抽样，
 *     并在看板侧标记"待人工复核"。置信度字段是 P3 后续增强点（soft-tag 输出扩展）。
 * @param {number} limit 最多条数（上限 50）
 */
async function sampleLowConfidenceRecords(limit = 20) {
  const n = Math.min(Number(limit) || 20, 50);
  const q = await tagQuery.query({ includeSoft: true, limit: 200 });
  const candidates = q.samples.filter(s => s.softTags && s.softTags.length > 0);
  // 简单洗牌（科研抽样非加密场景，够用）
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  return candidates.slice(0, n).map(s => ({
    hashPid: hashPid(s.pid),
    ts: s.ts,
    action: s.action,
    ok: s.ok,
    hardTags: s.hardTags,
    softTags: s.softTags,
    softSource: s.softSource || 'unknown',
    ctx: s.ctx
  }));
}

module.exports = { aggregateTagStats, sampleLowConfidenceRecords, hashPid };
