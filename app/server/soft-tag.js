'use strict';
// ======================================================================
// soft-tag.js —— 软标签 LLM 推理管线（docs/52 §一 软标签 / §4.5）
// ----------------------------------------------------------------------
// 定位：
//   硬标签（tag-engine.js）是确定性统计主干；软标签由 LLM 基于行为上下文做
//   **情境推理**，标记「现代人 vs 原始先民认知差异」类特征（后见之明/系统规划/
//   现代价值观/风险感知），仅作科研补充解释变量，**不参与游戏逻辑、不下统计结论**。
//
// 硬约束：
//   1. ★隐私铁律（同 tag-engine）：输入**只收白名单** {actions 序列, ctx, hardTags}，
//      任何字段都不承载玩家输入原文/玩家名/token/坐标真值；LLM prompt 绝不出现身份字段。
//   2. ★只输出枚举白名单内的软标签（见 SOFT_TAG_ENUM），LLM 输出经白名单过滤，
//      越界标签一律丢弃（防 LLM 幻觉造标签）。
//   3. ★失败降级：无 LLM key / 调用失败 → 返回 { softTags: [], source:'unavailable'|'error' }，
//      绝不抛错阻断游戏主线（与 ai.js 的降级哲学一致）。
//   4. ★softTags 不写回行为日志主结构（behavior-log.js 的 entry 无 softTags 字段）；
//      由调用方决定单独落盘或仅内存分析（P3 看板用）。
//
// 枚举（与 docs/52 §二 软标签表一致，不可随意增删；增删必须同步金标样本集）：
//   HINDSIGHT_*    后见之明（知道长期生态/文明/季节后果）
//   SYS_*          系统性规划（后勤台账/标准化流程/历法时间表）
//   MOD_*          现代价值观念（平等分配/物种保护/个体优先）
//   PERCEPT_*      风险感知差异（低估死亡危险/冗余预案）
// ======================================================================

const SOFT_TAG_ENUM = Object.freeze([
  // 后见之明
  'HINDSIGHT_ECO', 'HINDSIGHT_AGRI', 'HINDSIGHT_WINTER',
  // 系统性规划
  'SYS_LOGISTICS', 'SYS_STANDARD', 'SYS_CALENDAR',
  // 现代价值观念
  'MOD_EQUAL', 'MOD_CONSERVATION', 'MOD_INDIVIDUAL',
  // 风险感知差异
  'PERCEPT_LOW_DANGER', 'PERCEPT_PRECAUTION'
]);

// 软标签分类（金标校验按类算精确率/召回率）
const SOFT_TAG_CATEGORY = Object.freeze({
  HINDSIGHT: ['HINDSIGHT_ECO', 'HINDSIGHT_AGRI', 'HINDSIGHT_WINTER'],
  SYSTEM_PLAN: ['SYS_LOGISTICS', 'SYS_STANDARD', 'SYS_CALENDAR'],
  MODERN_VALUE: ['MOD_EQUAL', 'MOD_CONSERVATION', 'MOD_INDIVIDUAL'],
  RISK_PERCEPT: ['PERCEPT_LOW_DANGER', 'PERCEPT_PRECAUTION']
});

// LLM 配置（与 ai.js 共用同一套环境变量，避免重复配置）
const LLM_BASE_URL = process.env.LLM_BASE_URL || '';
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || '';

function llmEnabled() {
  return Boolean(LLM_BASE_URL && LLM_API_KEY && LLM_MODEL);
}

// ---------------------------------------------------------------------------
// 输入白名单归一化（隐私防线第一关）
// ---------------------------------------------------------------------------

/** ctx 白名单：只收粗粒度情境（与 tag-engine normCtx 同构），坐标/身份一律不收。 */
function normCtx(ctx) {
  const c = ctx || {};
  return {
    region: typeof c.region === 'string' ? c.region : 'unknown',
    season: typeof c.season === 'string' ? c.season : 'unknown',
    timeOfDay: typeof c.timeOfDay === 'string' ? c.timeOfDay : 'unknown',
    unit: typeof c.unit === 'string' && c.unit.trim() ? c.unit.trim() : 'default',
    nearby: {
      berry: !!(c.nearby && c.nearby.berry),
      herd: !!(c.nearby && c.nearby.herd),
      spring: !!(c.nearby && c.nearby.spring),
      fire: !!(c.nearby && c.nearby.fire)
    },
    vitals: {
      hunger: Number(c.vitals && c.vitals.hunger) || 0,
      thirst: Number(c.vitals && c.vitals.thirst) || 0,
      fatigue: Number(c.vitals && c.vitals.fatigue) || 0,
      health: Number(c.vitals && c.vitals.health) || 0
    }
  };
}

/** action 序列白名单：每条只收 {action, ok, preyKind?, detail 的粗粒度子集}。 */
function normActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions.slice(-20).map(a => {
    const x = a || {};
    const out = { action: String(x.action || 'other'), ok: !!x.ok };
    if (typeof x.preyKind === 'string' && x.preyKind) out.preyKind = x.preyKind;
    // detail 只透传少数白名单粗粒度键（craftKind/crew/evading/topic 等），不透传原文类
    if (x.detail && typeof x.detail === 'object') {
      for (const k of ['craftKind', 'crew', 'evading', 'topic', 'observeKind', 'subject', 'recipients']) {
        if (k in x.detail) out[k] = x.detail[k];
      }
    }
    return out;
  });
}

/** hardTags 白名单：只收字符串数组。 */
function normHardTags(tags) {
  return Array.isArray(tags) ? tags.filter(t => typeof t === 'string').slice(0, 50) : [];
}

/** 归一化软标签输入（隐私防线：只收白名单，其余全丢）。 */
function normSoftInput(input) {
  const i = input || {};
  return {
    actions: normActions(i.actions),
    ctx: normCtx(i.ctx),
    hardTags: normHardTags(i.hardTags),
    note: typeof i.note === 'string' ? i.note.slice(0, 200) : ''
  };
}

// ---------------------------------------------------------------------------
// LLM 推理
// ---------------------------------------------------------------------------

function buildPrompt(n) {
  const tags = [...SOFT_TAG_ENUM];
  return `你是史前文明行为观测研究员。以下是一段原始人部落玩家的行为序列（已脱敏，无身份信息）。
请判断：这段行为中，玩家表现出哪些「现代认知特征」软标签。只从给定枚举中选择，不发明新标签。

可选项：${tags.join(', ')}

判定口径（每个软标签的触发条件）：
- HINDSIGHT_ECO：行为体现知晓长期生态后果（如主动限制大型猎物猎杀、保护物种）；
- HINDSIGHT_AGRI：预判定居/农耕文明走向（如提前囤种、规划种植）；
- HINDSIGHT_WINTER：预判寒冬大规模生存危机（如提前大量储备）；
- SYS_LOGISTICS：建立后勤/储备台账式长周期物资规划；
- SYS_STANDARD：标准化作业流程（统一围猎战术、统一制作规范）；
- SYS_CALENDAR：系统性历法/物候时间表；
- MOD_EQUAL：资源平均分配、优先保障弱者；
- MOD_CONSERVATION：以物种保护作为决策理由；
- MOD_INDIVIDUAL：优先个体利益而非部落整体；
- PERCEPT_LOW_DANGER：低估野外死亡风险（敢在资源不足时冒险）；
- PERCEPT_PRECAUTION：大量冗余预案、多重避险准备。

行为序列：
${JSON.stringify({ actions: n.actions, ctx: n.ctx, hardTags: n.hardTags })}

只输出严格 JSON：{"softTags":["..."]}，不要输出任何其他内容。`;
}

/** 过滤 LLM 输出：只保留枚举白名单内的标签，去重、保序。 */
function filterTags(rawTags) {
  const set = new Set();
  for (const t of (Array.isArray(rawTags) ? rawTags : [])) {
    if (typeof t === 'string' && SOFT_TAG_ENUM.includes(t)) set.add(t);
  }
  return [...set];
}

async function callLlm(n) {
  const resp = await fetch(`${LLM_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${LLM_API_KEY}`
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: 'system', content: '你是史前文明行为观测研究员，只输出 JSON，不要输出 markdown 代码块。' },
        { role: 'user', content: buildPrompt(n) }
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' }
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error(`LLM HTTP ${resp.status}: ${t.slice(0, 200)}`);
  }
  const data = await resp.json();
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('LLM 返回内容为空');
  const cleaned = content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(cleaned);
  return filterTags(parsed.softTags);
}

// ---------------------------------------------------------------------------
// 公共 API
// ---------------------------------------------------------------------------

/**
 * 软标签推理入口。
 * @param {object} input { actions:[{action,ok,preyKind?,detail?}], ctx, hardTags:[], note? }
 * @returns {Promise<{softTags:string[], source:'llm'|'unavailable'|'error'}>}
 */
async function inferSoftTags(input) {
  const n = normSoftInput(input);
  if (!llmEnabled()) return { softTags: [], source: 'unavailable' };
  try {
    const tags = await callLlm(n);
    return { softTags: tags, source: 'llm' };
  } catch (err) {
    console.warn(`[soft-tag] LLM 推理失败，降级为空标签：${err.message}`);
    return { softTags: [], source: 'error' };
  }
}

/** 软标签枚举（只读，供金标校验/查询后台使用）。 */
function enumTags() {
  return [...SOFT_TAG_ENUM];
}

function categories() {
  return Object.fromEntries(Object.entries(SOFT_TAG_CATEGORY).map(([k, v]) => [k, [...v]]));
}

module.exports = {
  inferSoftTags,
  enumTags,
  categories,
  llmEnabled,
  _internals: { normSoftInput, filterTags, buildPrompt, SOFT_TAG_ENUM }
};
