'use strict';
// ai-host.js —— AI 托管宿主（Phase 3：契约 3 落地）
//   能力：决策入口（缓存→配额→熔断→LLM→约束校验→兜底）、缓存层（TTL 24h）、
//         配额（12 次/5min 滑窗）、熔断（超时/连败→cache-only）、行为日志埋点。
//   ⛔ 默认 enabled=false：**不调用任何外部 API，不产生费用**。
//     开启：`aiHost.enable({ llmFn, endpoint, apiKey, model })`（Phase 4 上线时再开）。
//   LLM 客户端（arkChat）用火山方舟标准端点写好，enabled=false 时永不执行。
'use strict';
const crypto = require('crypto');
const constraint = require('./constraint');

const CACHE_TTL_MS = 24 * 3600 * 1000;   // 缓存 24h（契约 3：同态决策不重复调 LLM）
const QUOTA_WINDOW_MS = 5 * 60 * 1000;   // 滑窗
const QUOTA_LIMIT = 12;                  // 12 次 / 5min（契约 3 §一）
const TIMEOUT_MS = 8000;                 // 单次超时 8s
const FAIL_THRESHOLD = 3;                // 连续 3 次失败 → cache-only
const CACHE_ONLY_MS = 10 * 60 * 1000;    // cache-only 持续 10min
const MAX_LOG = 500;                     // 日志内存上限（Phase 4 落盘）

/** 规则兜底动作（熔断/超时/未开启时用）：尽量延续当前生存逻辑，不做冒险决策 */
function fallbackAction(scout = {}, context = {}) {
  const self = scout.self || {};
  if (self.hungerBand === 'starving' || self.hungerBand === 'hungry') return { act: 'gather', resource: '浆果' };
  if (self.task && self.task.status === 'moving') return { act: 'observe' };
  return { act: 'observe' };
}

/**
 * 火山方舟 LLM 客户端（真实实现；enabled=false 时不会被调用）
 * 输出契约：模型必须返回一个动作原语 JSON 对象（如 {"act":"gather","resource":"浆果"}）。
 */
async function arkChat(endpoint, apiKey, model, scout, context, candidates) {
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: '你是石器时代一个原始人部落成员的行为决策器。只能输出一个 JSON 动作原语（无其他文字）。' },
        { role: 'user', content: JSON.stringify({ scout, candidates }) }
      ],
      temperature: 0.2
    })
  });
  if (!resp.ok) throw new Error('ark_http_' + resp.status);
  const data = await resp.json();
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new Error('ark_empty');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('ark_bad_json');
  return JSON.parse(m[0]);
}

function createAiHost(opts = {}) {
  const config = {
    enabled: !!opts.enabled,
    llmFn: opts.llmFn || null,
    endpoint: opts.endpoint || 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    apiKey: opts.apiKey || process.env.ARK_API_KEY || '',
    model: opts.model || 'doubao-seed-1-6-250615'
  };
  const cache = new Map();      // hash -> {action, at}
  const quota = new Map();      // playerId -> [timestamps]
  const fails = new Map();      // playerId -> 连败数
  const cacheOnly = { until: 0 };
  const logs = [];

  function writeLog(playerId, hash, action, source, latencyMs, costToken, deny) {
    logs.push({ ts: Date.now(), playerId, hash, action: action && action.act, source, latencyMs, costToken, deny: deny || null });
    if (logs.length > MAX_LOG) logs.splice(0, logs.length - MAX_LOG);
  }

  function scoutHash(scout, candidates) {
    return crypto.createHash('sha256')
      .update(JSON.stringify({ s: scout, c: candidates || null }))
      .digest('hex').slice(0, 16);
  }

  function hitCache(h) {
    const e = cache.get(h);
    if (!e) return null;
    if (Date.now() - e.at > CACHE_TTL_MS) { cache.delete(h); return null; }
    return e.action;
  }

  function quotaOk(playerId) {
    const now = Date.now();
    const arr = (quota.get(playerId) || []).filter(t => now - t < QUOTA_WINDOW_MS);
    if (arr.length >= QUOTA_LIMIT) return false;
    arr.push(now);
    quota.set(playerId, arr);
    return true;
  }

  /**
   * 决策入口（主路径）
   * @param {string} playerId
   * @param {object} scout 侦察图层（契约 1）
   * @param {object} context { self, group, unlocks }
   * @param {Array} [candidates] 候选动作（可空，LLM 参考用）
   */
  async function decide(playerId, scout, context = {}, candidates = null) {
    const h = scoutHash(scout, candidates);
    // 1. 缓存命中（写入时已过约束校验）——也是一笔决策，照常落日志（契约 3 §三）
    const cached = hitCache(h);
    if (cached) {
      writeLog(playerId, h, cached, 'cache', 0, 0);
      return { ok: true, source: 'cache', action: cached, hash: h };
    }

    // 2. 配额
    if (!quotaOk(playerId)) {
      writeLog(playerId, h, null, 'quota_exhausted', 0, 0);
      return { ok: false, source: 'quota_exhausted', reason: '配额耗尽' };
    }

    // 3. 熔断中（cache-only）→ 纯状态机兜底
    if (Date.now() < cacheOnly.until) {
      const fb = fallbackAction(scout, context);
      writeLog(playerId, h, fb, 'fallback_cache_only', 0, 0);
      return { ok: true, source: 'fallback', action: fb, reason: 'cache_only' };
    }

    // 4. 未开启 / 无 LLM 函数 → 规则兜底（⛔ 不触网）
    if (!config.enabled || !config.llmFn) {
      const fb = fallbackAction(scout, context);
      writeLog(playerId, h, fb, 'fallback', 0, 0);
      return { ok: true, source: 'fallback', action: fb, reason: config.enabled ? 'no_llm_fn' : 'disabled' };
    }

    // 5. 真调 LLM（超时保护）→ 约束校验 → 缓存
    const t0 = Date.now();
    try {
      const action = await Promise.race([
        Promise.resolve(config.llmFn(scout, context, candidates)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), TIMEOUT_MS))
      ]);
      const chk = constraint.checkAction(action, context);
      if (!chk.ok) {
        if (chk.soft) constraint.recordSoft(playerId, chk.ruleId);
        const fb = fallbackAction(scout, context);
        writeLog(playerId, h, fb, 'fallback_denied:' + chk.ruleId, Date.now() - t0, 0, chk.ruleId);
        return { ok: true, source: 'fallback', action: fb, denied: chk.ruleId, reason: chk.reason };
      }
      cache.set(h, { action, at: Date.now() });
      fails.set(playerId, 0);
      writeLog(playerId, h, action, 'llm', Date.now() - t0, 0);
      return { ok: true, source: 'llm', action, hash: h };
    } catch (e) {
      const n = (fails.get(playerId) || 0) + 1;
      fails.set(playerId, n);
      if (n >= FAIL_THRESHOLD) cacheOnly.until = Date.now() + CACHE_ONLY_MS;
      const fb = fallbackAction(scout, context);
      writeLog(playerId, h, fb, 'fallback_timeout', Date.now() - t0, 0, e.message);
      return { ok: true, source: 'fallback', action: fb, error: e.message };
    }
  }

  /** 开启 LLM（Phase 4 上线时调用；llmFn 可注入自定义实现/测试 mock） */
  function enable(cfg) {
    if (cfg && cfg.llmFn !== undefined) config.llmFn = cfg.llmFn;
    if (cfg && cfg.endpoint) config.endpoint = cfg.endpoint;
    if (cfg && cfg.apiKey) config.apiKey = cfg.apiKey;
    if (cfg && cfg.model) config.model = cfg.model;
    config.enabled = true;
    return { enabled: true };
  }
  function disable() { config.enabled = false; }
  function isEnabled() { return config.enabled; }
  function getLogs() { return logs.slice(); }
  function cacheSize() { return cache.size; }
  function _reset() { cache.clear(); quota.clear(); fails.clear(); cacheOnly.until = 0; logs.length = 0; }

  return { decide, enable, disable, isEnabled, getLogs, cacheSize, _reset, _internals: { config, fallbackAction } };
}

module.exports = { createAiHost, arkChat, fallbackAction };
