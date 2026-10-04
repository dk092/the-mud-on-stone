'use strict';
// ======================================================================
// report-draft.js —— 自动实验简报生成器（docs/52 P3-②）
// ----------------------------------------------------------------------
// 定位：
//   面向科研侧，把行为标签统计自动整理成一份 markdown 实验简报，输出
//   「现代人 vs 原始先民认知差异」观测窗口的核心结论，供人工审阅与归档。
//
// 硬约束：
//   1. ★只读匿名：只读 tag-query / tag-stats；不输出 pid / token / name / 坐标；
//   2. ★复用口径：标签计数全部来自 aggregateTagStats，不在本模块重算；
//   3. ★确定性：同一过滤条件下输出内容稳定（排序固定、无随机）。
// ======================================================================

const tagStats = require('./tag-stats');

/** 软标签 → 认知差异维度 的中文解释（简报可读性）。 */
const DIMENSION_NOTE = {
  HINDSIGHT_ECO: '后见之明·生态（预判长期生态后果）',
  HINDSIGHT_AGRI: '后见之明·农耕（预判定居/种植走向）',
  HINDSIGHT_WINTER: '后见之明·季节（预判寒冬生存危机）',
  SYS_LOGISTICS: '系统规划·物资调度（分工/台账）',
  SYS_STANDARD: '系统规划·标准化（统一流程/战术）',
  SYS_CALENDAR: '系统规划·历法（物候/天文计时）',
  MOD_EQUAL: '现代价值·平等分配',
  MOD_CONSERVATION: '现代价值·物种保护',
  MOD_INDIVIDUAL: '现代价值·个体优先',
  PERCEPT_LOW_DANGER: '风险感知·低估危险',
  PERCEPT_PRECAUTION: '风险感知·冗余预案'
};

/**
 * 生成实验简报（markdown 文本）。
 * @param {object} filter { tag?, groupId?, since?, until?, limit? }
 * @returns {Promise<string>}
 */
async function draftExperimentReport(filter = {}) {
  const st = await tagStats.aggregateTagStats(filter);

  // —— 头部 ——
  const t0 = filter.since ? new Date(filter.since).toISOString().slice(0, 16).replace('T', ' ') : '不限';
  const t1 = filter.until ? new Date(filter.until).toISOString().slice(0, 16).replace('T', ' ') : '不限';
  const lines = [];
  lines.push('# 实验简报 · 标签观测窗口');
  lines.push('');
  lines.push(`- 观测时间：${t0} ～ ${t1}`);
  lines.push(`- 过滤条件：${filter.groupId ? '部落/实验组=' + filter.groupId + '；' : ''}${filter.tag ? '标签=' + filter.tag + '；' : ''}不限`);

  // —— 摘要 ——
  lines.push('');
  lines.push('## 一、摘要');
  lines.push('');
  lines.push(`| 指标 | 数值 |`);
  lines.push('|---|---|');
  lines.push(`| 行为记录总数 | ${st.totalRecords} |`);
  lines.push(`| 抽样样本 | ${st.sampled} |`);
  lines.push(`| 含软标签样本 | ${st.withSoft} |`);

  // —— 硬标签分布 ——
  lines.push('');
  lines.push('## 二、硬标签分布（统计主干）');
  lines.push('');
  const hard = Object.entries(st.tagCounts)
    .filter(([k]) => !DIMENSION_NOTE[k])
    .sort((a, b) => b[1] - a[1]);
  if (!hard.length) {
    lines.push('（无）');
  } else {
    lines.push('| 硬标签 | 命中数 |');
    lines.push('|---|---|');
    for (const [k, c] of hard.slice(0, 15)) lines.push(`| ${k} | ${c} |`);
  }

  // —— 软标签（认知差异维度） ——
  lines.push('');
  lines.push('## 三、软标签 · 认知差异维度');
  lines.push('');
  lines.push('> 软标签为 LLM 情境推理补充，仅作科研解释，不单独下结论。');
  lines.push('');
  const soft = Object.entries(st.tagCounts)
    .filter(([k]) => DIMENSION_NOTE[k])
    .sort((a, b) => b[1] - a[1]);
  if (!soft.length) {
    lines.push('（无软标签命中；需 LLM 通道开启）');
  } else {
    lines.push('| 维度 | 命中数 | 含义 |');
    lines.push('|---|---|---|');
    for (const [k, c] of soft) lines.push(`| ${k} | ${c} | ${DIMENSION_NOTE[k]} |`);
  }

  // —— 实验分组对比 ——
  lines.push('');
  lines.push('## 四、实验分组 / 部落状态');
  lines.push('');
  const groups = st.experimentGroupCounts || {};
  const stages = st.worldStageCounts || {};
  if (Object.keys(groups).length || Object.keys(stages).length) {
    lines.push('| 维度 | 取值 | 样本数 |');
    lines.push('|---|---|---|');
    for (const [k, c] of Object.entries(groups).sort((a, b) => b[1] - a[1])) lines.push(`| 实验组 | ${k} | ${c} |`);
    for (const [k, c] of Object.entries(stages).sort((a, b) => b[1] - a[1])) lines.push(`| 部落状态 | ${k} | ${c} |`);
  } else {
    lines.push('（暂无元标签分组数据）');
  }

  // —— 尾部声明 ——
  lines.push('');
  lines.push('---');
  lines.push('*本简报由 server/report-draft.js 自动生成 · 数据只读匿名 · 不构成对玩家个体行为的判定*');
  return lines.join('\n');
}

module.exports = { draftExperimentReport, DIMENSION_NOTE };
