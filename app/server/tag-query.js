'use strict';
// ======================================================================
// tag-query.js —— 科研侧标签查询后台（docs/52 P2-④）
// ----------------------------------------------------------------------
// 定位：
//   面向科研/运营的只读查询层：按 标签 / 部落(unit) / 时段 / 动作 筛选，
//   输出**匿名化**的标签统计与样本（不含玩家输入原文、不含坐标真值、不含身份字段）。
//
// 数据源：
//   · 硬标签 / 元标签：tag-engine.js（实时判定，不落盘）
//   · 行为基线：behavior-log.js entries（action/ok/ctx 五件套，天然匿名）
//   · 软标签：soft-tag.js（内存推理，不落盘；查询时对样本批量推理）
//
// 硬约束：
//   1. ★输出匿名：返回体绝不包含 pid / token / name / 坐标；pid 一律以 hash 摘要展示；
//   2. ★只读：本模块不写任何状态，不触发 LLM 之外的副作用；
//   3. ★口径一致：标签判定复用 tag-engine / soft-tag，不在此处重写规则；
//   4. ★容量护栏：actions 序列最多回看 20 条，返回样本最多 limit 条（默认 50，上限 200）。
//
// ★设计边界（可回溯性）：
//   行为日志 entry 只承载 {action, ok, ctx} 与白名单 extra（subject/err），**不承载 prey/detail**。
//   因此依赖猎物/细粒度工艺信息的硬标签（HUNT_LARGE_GAME / HUNT_SMALL / HUNT_TRAP_BUILD /
//   HUNT_RISKY / KNOW_OBSERVE_ASTRONOMY 等）**无法从日志回溯**，按这些 tag 查询恒为 0。
//   可回溯标签 = 仅由 {action, ok, ctx} 判定的（RES_COLLECT / HUNT_PROTECT_SPECIES /
//   RISK_AVOID 等）。后续 P3 若需全标签回溯，需扩展 behavior-log entry 承载 detail 白名单
//   （记录时透传 preyKind/craftKind 等粗粒度键，与 soft-tag normActions 同构）。
// ======================================================================

const behaviorLog = require('./behavior-log');
const tagEngine = require('./tag-engine');
const softTag = require('./soft-tag');
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// 匿名化
// ---------------------------------------------------------------------------

/** pid → 匿名短摘要（科研侧可关联同玩家，但不可反查身份）。 */
function anonPid(pid) {
  if (!pid) return 'unknown';
  return 'p_' + crypto.createHash('sha256').update(String(pid)).digest('hex').slice(0, 10);
}

// ---------------------------------------------------------------------------
// 硬标签 + 元标签（实时判定）
// ---------------------------------------------------------------------------

function tagEntry(entry, profile) {
  const r = tagEngine.evaluateOne(
    { action: entry.action, ok: entry.ok, ctx: entry.ctx },
    profile
  );
  return r;
}

/**
 * 查询：按标签 / unit / 时段 / 动作 筛选，返回匿名样本 + 分组统计。
 * @param {object} q { tag?, unit?, since?, until?, action?, limit?, includeSoft? }
 */
async function query(q) {
  const qp = q || {};
  const limit = Math.min(Number(qp.limit) || 50, 200);
  const since = Number(qp.since) || 0;
  const until = Number(qp.until) || Infinity;
  const all = behaviorLog.readAll().entries || [];

  const matched = [];
  for (const e of all) {
    if (e.ts < since || e.ts > until) continue;
    if (qp.unit && e.ctx && e.ctx.unit !== qp.unit) continue;
    if (qp.action && e.action !== qp.action) continue;
    // 标签筛选：构造 profile（部落状态/实验组缺省时不影响硬标签；元标签只影响时长档）
    const t = tagEntry(e, {});
    if (qp.tag && !t.hardTags.includes(qp.tag) && !t.metaTags.includes(qp.tag)) continue;
    matched.push({ e, t });
  }

  // 分组统计（按硬标签 × 动作）
  const stat = {};
  for (const { e, t } of matched) {
    const key = `${e.action}#${t.hardTags.join('+') || 'none'}`;
    stat[key] = (stat[key] || 0) + 1;
  }

  // 匿名样本（软标签可选附加）
  const samples = [];
  for (const { e, t } of matched.slice(0, limit)) {
    const s = {
      pid: anonPid(e.pid),
      ts: e.ts,
      action: e.action,
      ok: e.ok,
      ctx: e.ctx,            // 粗粒度情境（region/season/timeOfDay/unit/nearby/vitals）——不含坐标
      hardTags: t.hardTags,
      metaTags: t.metaTags
    };
    if (qp.includeSoft) {
      const soft = await softTag.inferSoftTags({
        actions: [{ action: e.action, ok: e.ok }],
        ctx: e.ctx,
        hardTags: t.hardTags
      });
      s.softTags = soft.softTags;
      s.softSource = soft.source;
    }
    samples.push(s);
  }

  return {
    ok: true,
    count: matched.length,
    limit,
    stat,
    samples,
    anon: true
  };
}

/** 可用标签清单（查询参数校验用）。 */
function availableTags() {
  return {
    hard: tagEngine.enumHard ? tagEngine.enumHard() : HARD_TAG_LIST,
    meta: ['EXP_NEW', 'EXP_LIGHT', 'EXP_HEAVY', 'TRIB_GROWING', 'TRIB_STABLE', 'TRIB_COLLAPSE', 'EXP_FREE', 'EXP_GUIDED'],
    soft: softTag.enumTags()
  };
}

// 硬标签枚举（与 tag-engine 的规则一致；tag-engine 若导出枚举则优先用导出）
const HARD_TAG_LIST = [
  'RES_COLLECT', 'RES_STORE', 'RES_SHORTAGE', 'RES_DISTRIBUTE', 'RES_TRADE',
  'HUNT_SMALL', 'HUNT_LARGE_GAME', 'HUNT_TRAP_BUILD', 'HUNT_QUOTA_SET',
  'HUNT_PROTECT_SPECIES', 'HUNT_RISKY',
  'GROUP_FORM', 'GROUP_ROLE_ASSIGN', 'GROUP_VOTE', 'GROUP_ROTATE',
  'GROUP_KNOWLEDGE_PASS', 'GROUP_CONFLICT', 'GROUP_ALLIANCE', 'GROUP_SECEDE',
  'KNOW_OBSERVE_ASTRONOMY', 'KNOW_CRAFT', 'KNOW_RECORD', 'KNOW_RESEARCH',
  'RISK_AVOID', 'RISK_SACRIFICE', 'RISK_RETRY'
];

module.exports = { query, availableTags, anonPid };
