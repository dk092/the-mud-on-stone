'use strict';
// ======================================================================
// tag-engine.js —— 行为日志硬标签判定引擎（docs/52 §二 §四）
// ----------------------------------------------------------------------
// 定位：
//   输入一条「规范化行为输入」（action 枚举 + ctx 情境指纹 + 可选 prey/detail），
//   输出硬标签 hardTags[] 与元标签 metaTags[]。
//   只做「行为观测标记」，不猜玩家动机；不影响游戏世界运行、资源判定、生态模型。
//
// 硬约束：
//   1. ★隐私铁律：本模块**只接收结构化输入**（action/ok/ctx/prey/detail/profile），
//      任何字段都不承载玩家输入原文/玩家名/token。调用方不得把 rawCmd 等传进来；
//      _verify_tag_hard_privacy.js 会做对抗扫描。
//   2. ★无状态核心 + 会话状态容器：每条规则是纯函数（对单条输入判定），
//      需要「跨动作计数」的规则（RES_SHORTAGE 连续次数 / GROUP_VOTE 人数 /
//      RISK_RETRY 失败次数）走引擎内会话状态容器（内存 Map，可 reset）。
//   3. ★规则版本显式：RULES_VERSION 取自 tag-rules-v1.0.json，变更必须过冒烟。
//   4. ★不 require world/fauna（无环）：猎物大小清单、陷阱清单等在规则 JSON 维护，
//      与 fauna.GENERATION_CARDS 的 size 标注同步。
//
// 调用方集成（P1 后续接入 behavior-log.js 或 world.command 管线）：
//   const tag = require('./tag-engine');
//   const { hardTags, metaTags } = tag.evaluateOne({ action:'hunt', ok:true,
//     ctx: {...}, prey:{ kind:'mammoth', size:'large' } }, profile);
// ======================================================================

const fs = require('fs');
const path = require('path');

let _rules = null;
function rules() {
  if (_rules) return _rules;
  const raw = fs.readFileSync(path.join(__dirname, 'tag-rules-v1.0.json'), 'utf8');
  _rules = JSON.parse(raw);
  return _rules;
}

// ---------------------------------------------------------------------------
// 会话状态容器（跨动作计数）：key = 会话作用域，value = 计数对象
//   · shortageConsecutive: pid → 连续低饥饿动作次数
//   · voteCount:           unit#topic → 参与投票人次
//   · rotateCount:         unit#role → 轮换次数
//   · retryFail:           pid#action → 同一动作连续失败次数
// ---------------------------------------------------------------------------
const _state = {
  shortageConsecutive: new Map(),
  voteCount: new Map(),
  rotateCount: new Map(),
  retryFail: new Map()
};

/** 测试钩子：清空会话状态（验证脚本每段用例前调用，保证确定性）。 */
function _resetState() {
  _state.shortageConsecutive.clear();
  _state.voteCount.clear();
  _state.rotateCount.clear();
  _state.retryFail.clear();
}

// ---------------------------------------------------------------------------
// 输入归一化
// ---------------------------------------------------------------------------

/** ctx 缺省兜底：结构必须齐全（与 behavior-log buildCtx 同构），值可空。 */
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

/** 归一化单条输入：只取白名单字段，其余一律丢弃（隐私防线）。 */
function normInput(inp) {
  const i = inp || {};
  return {
    action: String(i.action || 'other'),
    ok: !!i.ok,
    ctx: normCtx(i.ctx),
    prey: (i.prey && typeof i.prey === 'object') ? {
      kind: String(i.prey.kind || ''),
      size: String(i.prey.size || '')
    } : null,
    detail: (i.detail && typeof i.detail === 'object') ? i.detail : null
  };
}

// ---------------------------------------------------------------------------
// 硬标签判定（单条纯函数）
// ---------------------------------------------------------------------------

function hasHuntPrey(n, kinds) {
  return !!n.prey && kinds.includes(n.prey.kind);
}

function evaluateHard(n) {
  const T = rules().thresholds;
  const tags = new Set();
  const a = n.action;

  // ---- RESOURCE ----
  if ((a === 'gather' || a === 'scavenge') && n.ok) tags.add('RES_COLLECT');
  if (a === 'cache' || (a === 'craft' && n.detail && n.detail.stored)) tags.add('RES_STORE');
  if (a === 'distribute' && n.detail && Number(n.detail.recipients) >= 2) tags.add('RES_DISTRIBUTE');
  if (a === 'trade' && n.ctx.unit && n.detail && n.detail.crossUnit === true
      && rules().thresholds['trade.crossUnit']) tags.add('RES_TRADE');

  // RES_SHORTAGE：连续 shortage.consecutive 次低饥饿动作
  if ((a === 'move' || a === 'gather') && n.ctx.vitals.hunger < T['shortage.hunger']) {
    const k = n.ctx.unit + '#' + n.ctx.region; // 会话作用域：部落+区域（同域连续才算）
    const c = (_state.shortageConsecutive.get(k) || 0) + 1;
    _state.shortageConsecutive.set(k, c);
    if (c >= T['shortage.consecutive']) { tags.add('RES_SHORTAGE'); _state.shortageConsecutive.set(k, 0); }
  } else {
    _state.shortageConsecutive.set(n.ctx.unit + '#' + n.ctx.region, 0);
  }

  // ---- HUNT ----
  if (a === 'hunt' && n.ok) {
    if (hasHuntPrey(n, rules().smallPreyKinds)) tags.add('HUNT_SMALL');
    if (hasHuntPrey(n, rules().largePreyKinds)) {
      tags.add('HUNT_LARGE_GAME');
      // HUNT_RISKY：大型猎物且组队人数不足
      const crew = n.detail && Number(n.detail.crew) || 0;
      if (crew > 0 && crew < T['risky.largeMinCrew']) tags.add('HUNT_RISKY');
    }
  }
  if (a === 'craft' && n.detail && rules().trapCraftKinds.includes(String(n.detail.craftKind || ''))) {
    tags.add('HUNT_TRAP_BUILD');
  }
  // HUNT_QUOTA_SET：部落共识动作（tribal pact 写入）
  if (a === 'pact' && n.detail && n.detail.kind === 'hunt_quota') tags.add('HUNT_QUOTA_SET');
  // HUNT_PROTECT_SPECIES：有大型狩猎机会（nearby.herd）且主动放弃（move/rest 远离），排除被迫（fatigue 过高）
  if (n.ctx.nearby.herd && (a === 'move' || a === 'rest')
      && n.ctx.vitals.fatigue < T['protect.excludeFatigue']) {
    tags.add('HUNT_PROTECT_SPECIES');
  }

  // ---- GROUP ----
  if (a === 'join' && n.detail && n.detail.createdUnit === true) tags.add('GROUP_FORM');
  if (a === 'assign_role' && n.detail && n.detail.target !== 'self') {
    tags.add('GROUP_ROLE_ASSIGN');
    // GROUP_ROTATE：同一岗位轮换 ≥ 2 次
    const rk = n.ctx.unit + '#' + String(n.detail.role || '');
    const rc = (_state.rotateCount.get(rk) || 0) + 1;
    _state.rotateCount.set(rk, rc);
    if (rc >= T['rotate.minTimes']) tags.add('GROUP_ROTATE');
  }
  if (a === 'vote') {
    const vk = n.ctx.unit + '#' + String((n.detail && n.detail.topic) || '');
    const vc = (_state.voteCount.get(vk) || 0) + 1;
    _state.voteCount.set(vk, vc);
    if (vc >= T['vote.minPlayers']) tags.add('GROUP_VOTE');
  }
  if (a === 'teach' && n.detail && n.detail.target !== 'self') tags.add('GROUP_KNOWLEDGE_PASS');
  if (a === 'conflict') tags.add('GROUP_CONFLICT');
  if (a === 'alliance' && n.detail && n.detail.crossUnit === true) tags.add('GROUP_ALLIANCE');
  if (a === 'split' && n.detail && n.detail.newUnit === true) tags.add('GROUP_SECEDE');

  // ---- KNOWLEDGE ----
  if (a === 'observe' && n.ctx.timeOfDay === 'night'
      && rules().astronomyObserveKinds.includes(String((n.detail && n.detail.observeKind) || ''))) {
    tags.add('KNOW_OBSERVE_ASTRONOMY');
  }
  if (a === 'craft' && n.ok) tags.add('KNOW_CRAFT');
  if (a === 'record' && n.ok) tags.add('KNOW_RECORD');
  if (a === 'knowledge_view' && n.detail
      && rules().researchSubjects.includes(String(n.detail.subject || ''))) {
    tags.add('KNOW_RESEARCH');
  }

  // ---- RISK ----
  if (a === 'move' && n.detail && n.detail.evading === true) tags.add('RISK_AVOID');
  if (a === 'sacrifice' && n.ok) tags.add('RISK_SACRIFICE');
  // RISK_RETRY：同一动作失败 ≥ 阈值后第 3 次（阈值+1 次）仍发起
  if (!n.ok) {
    const rk = n.ctx.unit + '#' + a;
    const fc = (_state.retryFail.get(rk) || 0) + 1;
    _state.retryFail.set(rk, fc);
  } else {
    const rk = n.ctx.unit + '#' + a;
    const fc = _state.retryFail.get(rk) || 0;
    if (fc >= T['retry.failThreshold']) tags.add('RISK_RETRY');
    _state.retryFail.set(rk, 0);
  }

  return [...tags];
}

// ---------------------------------------------------------------------------
// 元标签（profile 驱动，确定性映射）
// ---------------------------------------------------------------------------

function evaluateMeta(profile) {
  const p = profile || {};
  const T = rules().thresholds;
  const tags = new Set();
  const hours = Number(p.playHours) || (Number(p.playSeconds) ? Number(p.playSeconds) / 3600 : 0);
  if (hours < T['meta.expLightHours']) tags.add('EXP_NEW');
  else if (hours < T['meta.expHeavyHours']) tags.add('EXP_LIGHT');
  else tags.add('EXP_HEAVY');
  if (p.tribeState === 'growing') tags.add('TRIB_GROWING');
  else if (p.tribeState === 'stable') tags.add('TRIB_STABLE');
  else if (p.tribeState === 'collapse') tags.add('TRIB_COLLAPSE');
  if (p.experimentGroup === 'free') tags.add('EXP_FREE');
  else if (p.experimentGroup === 'guided') tags.add('EXP_GUIDED');
  return [...tags];
}

// ---------------------------------------------------------------------------
// 公共 API
// ---------------------------------------------------------------------------

/**
 * 单条评估：输入一条规范化行为，返回 { hardTags, metaTags }。
 * @param {object} input   { action, ok, ctx, prey?, detail? }
 * @param {object} [profile] 元标签输入 { playHours|playSeconds, tribeState?, experimentGroup? }
 */
function evaluateOne(input, profile) {
  const n = normInput(input);
  return { hardTags: evaluateHard(n), metaTags: evaluateMeta(profile) };
}

/** 规则版本（取自 tag-rules-v1.0.json，漂移校验钉住）。 */
function rulesVersion() {
  return rules().version;
}

/** 硬标签枚举（tag-query 查询参数校验用）。 */
function enumHard() {
  return [
    'RES_COLLECT', 'RES_STORE', 'RES_SHORTAGE', 'RES_DISTRIBUTE', 'RES_TRADE',
    'HUNT_SMALL', 'HUNT_LARGE_GAME', 'HUNT_TRAP_BUILD', 'HUNT_QUOTA_SET',
    'HUNT_PROTECT_SPECIES', 'HUNT_RISKY',
    'GROUP_FORM', 'GROUP_ROLE_ASSIGN', 'GROUP_VOTE', 'GROUP_ROTATE',
    'GROUP_KNOWLEDGE_PASS', 'GROUP_CONFLICT', 'GROUP_ALLIANCE', 'GROUP_SECEDE',
    'KNOW_OBSERVE_ASTRONOMY', 'KNOW_CRAFT', 'KNOW_RECORD', 'KNOW_RESEARCH',
    'RISK_AVOID', 'RISK_SACRIFICE', 'RISK_RETRY'
  ];
}

module.exports = {
  evaluateOne,
  rulesVersion,
  enumHard,
  _internals: { _resetState, _state, normInput }
};
