'use strict';
// ======================================================================
// golden-curator.js —— 金标半自动评审工具（docs/52 P3-③）
// ----------------------------------------------------------------------
// 定位：
//   金标样本集的「评审工作台」：把候选行为场景（人工编写 或 从真实日志
//   抽样）批量送入 soft-tag 管线获得 LLM 建议标签，再由作者/管理员逐条
//   确认（改 golden 字段 / 标记 reviewed），合并写回金标集。
//
// 工作流（三阶段，均可独立运行）：
//   1) suggestTags(input)      —— LLM 建议：输入候选动作序列+ctx，输出建议 soft tags；
//   2) mergeReviewedSamples()  —— 合并写回：把确认后的新样本并入金标 JSON；
//   3) validateGolden()        —— 校验：schema / 每类数量 / reviewed 比例 / 白名单键。
//
// 硬约束：
//   1. ★LLM 输出白名单过滤（复用 soft-tag.SOFT_TAG_ENUM），防幻觉造标签；
//   2. ★未配置 LLM 时降级：suggestTags 返回空数组并标注 source:'rules-fallback'，
//      不阻断评审流程（作者可手工填 golden）；
//   3. ★reviewed=false 的样本不参与 P/R 门槛统计（沿用 _verify_tag_soft_golden.js 口径）；
//   4. ★合并幂等：按 id 去重，已存在 id 不重复追加。
// ======================================================================

const fs = require('fs');
const path = require('path');

const softTag = require('./soft-tag');
const store = require('./store');   // 写盘一律走 store 原语（原子写 + 全库统一口径，_verify_store 盯着）
const GOLDEN_PATH = path.join(__dirname, '_verify', 'golden', 'tag_soft_golden.json');
const VALID_CATEGORIES = ['HINDSIGHT', 'SYSTEM_PLAN', 'MODERN_VALUE', 'RISK_PERCEPT'];

/** 读取金标集（不存在则返回空结构）。 */
function loadGolden(file = GOLDEN_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw) ? { samples: raw } : raw;
  } catch (e) {
    return { version: 1, samples: [] };
  }
}

/**
 * 阶段 1：对候选样本给出软标签建议。
 * @param {{actions:Array, ctx:Object}} candidate 候选场景（含动作序列与 ctx）
 * @returns {Promise<{suggested:string[], source:string}>}
 */
async function suggestTags(candidate) {
  if (!candidate || !Array.isArray(candidate.actions)) {
    return { suggested: [], source: 'bad-input' };
  }
  try {
    const res = await softTag.inferSoftTags({ actions: candidate.actions, ctx: candidate.ctx || {} });
    // inferSoftTags 返回 { softTags, source }
    const list = (res && res.softTags) || [];
    if (!Array.isArray(list) || list.length === 0) {
      return { suggested: [], source: res && res.source ? res.source : 'rules-fallback' };
    }
    // 二次白名单保险（与 soft-tag 内部一致，防绕过）
    const ALLOW = typeof softTag.enumTags === 'function' ? softTag.enumTags() : [];
    const filtered = list.filter(t => ALLOW.includes(t));
    return { suggested: filtered, source: 'llm' };
  } catch (e) {
    return { suggested: [], source: 'llm-error:' + String(e.message || e).slice(0, 80) };
  }
}

/**
 * 阶段 2：合并确认后的样本到金标集（幂等：按 id 去重）。
 * @param {Array<object>} newSamples 已确认样本（须含 id/category/reviewed/golden）
 * @param {string} [file] 金标路径（默认 golden 集）
 * @returns {{added:number, skipped:number, total:number}}
 */
function mergeReviewedSamples(newSamples, file = GOLDEN_PATH) {
  if (!Array.isArray(newSamples) || newSamples.length === 0) return { added: 0, skipped: 0, total: loadGolden(file).samples.length };
  const g = loadGolden(file);
  const existing = new Set(g.samples.map(s => s.id));
  let added = 0, skipped = 0;
  for (const s of newSamples) {
    if (!s || !s.id || existing.has(s.id)) { skipped++; continue; }
    g.samples.push(s);
    existing.add(s.id);
    added++;
  }
  g.updatedAt = Date.now();
  g.note = g.note || '金标样本集（docs五二 章节四·五）';   // 汉字段零裸数（_verify_digit_leak）
  store.writeJsonAtomic(file, g, '[golden-curator] 金标集写盘');
  return { added, skipped, total: g.samples.length };
}

/**
 * 阶段 3：金标集校验（供 _verify_tag_golden_expand.js 复用）。
 * @param {string} [file]
 * @returns {{ok:boolean, problems:string[], perCategory:Object}}
 */
function validateGolden(file = GOLDEN_PATH) {
  const g = loadGolden(file);
  const samples = Array.isArray(g.samples) ? g.samples : [];
  const problems = [];
  const perCategory = {};

  // schema 基础
  if (!Array.isArray(samples)) problems.push('samples 非数组');
  const ids = new Set();
  for (const s of samples) {
    if (!s.id) { problems.push('存在无 id 样本'); continue; }
    if (ids.has(s.id)) problems.push('id 重复: ' + s.id);
    ids.add(s.id);
    if (!VALID_CATEGORIES.includes(s.category)) problems.push('非法类别: ' + s.category + ' @' + s.id);
    if (typeof s.reviewed !== 'boolean') problems.push('reviewed 非布尔: ' + s.id);
    if (!s.scenario || typeof s.scenario !== 'string') problems.push('缺 scenario: ' + s.id);
    if (!Array.isArray(s.actions) || s.actions.length === 0) problems.push('缺 actions: ' + s.id);
    if (!s.golden || typeof s.golden !== 'object') problems.push('缺 golden: ' + s.id);
    // golden 键必须在软标签白名单内
    if (s.golden) {
      const ALLOW = typeof softTag.enumTags === 'function' ? softTag.enumTags() : [];
      for (const k of Object.keys(s.golden)) {
        if (!(k in (softTag.SOFT_TAG_CATEGORY ? flatten(softTag.SOFT_TAG_CATEGORY) : {})) &&
            !ALLOW.includes(k)) {
          problems.push('golden 含非法标签键: ' + k + ' @' + s.id);
        }
      }
    }
    perCategory[s.category] = (perCategory[s.category] || 0) + 1;
  }
  return { ok: problems.length === 0, problems, perCategory, total: samples.length };
}

function flatten(cat) {
  const o = {};
  for (const v of Object.values(cat)) for (const t of v) o[t] = true;
  return o;
}

module.exports = { suggestTags, mergeReviewedSamples, validateGolden, loadGolden, GOLDEN_PATH };
