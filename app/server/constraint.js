'use strict';
// constraint.js —— 原始人行为约束校验器（Phase 2：契约 2 落地）
//   HARD（硬约束）= 原始人办不到的事 ⇒ 服务端拒绝，世界零变更；
//   SOFT（软约束）= 可能但不普遍/有代价的事 ⇒ 放行但记行为信用分，连续违反触发"行为异常"。
//   纯函数：checkAction(action, context) 无副作用，同输入同输出（可单测、可审计）。
//   解锁裁剪：context.unlocks 携带时代解锁（如养蚕→布衣），命中例外自动放行。
'use strict';

// —— 约束表（JSON Lines 的 JS 实现；与 docs/53-ai-phase0-契约2 示例同源）——
const RULES = [
  {
    id: 'H1', level: 'HARD', domain: 'material',
    test: (a, ctx) => {
      // 现代材料：craft 现代物品 / 身上带着现代材料
      // 布衣例外先行：养蚕解锁后放行（约束表随解锁进度裁剪），否则归入现代材料拒绝
      const item = (a && a.item) || '';
      if (item === '布衣') {
        if (ctx.unlocks && ctx.unlocks.养蚕) return { hit: false };
        return { hit: true, reason: '石器时代无此工艺（布衣）' };
      }
      const MODERN = ['metal', 'plastic', 'fiber_synth', 'glass'];
      if (MODERN.includes(item)) return { hit: true, reason: '石器时代无此工艺（' + item + '）' };
      return { hit: false };
    }
  },
  {
    id: 'H2', level: 'HARD', domain: 'physics',
    test: (a, ctx) => {
      const MACHINE = ['轮', '轴', '滑轮', '杠杆装置', '省力装置'];
      const item = (a && a.item) || '';
      if (MACHINE.some(m => item.includes(m))) return { hit: true, reason: '原始人无机械/省力装置概念' };
      return { hit: false };
    }
  },
  {
    id: 'H3', level: 'HARD', domain: 'knowledge',
    test: (a, ctx) => {
      const FORBIDDEN = ['冶炼', '文字', '历法', '天文推演'];
      const item = (a && a.item) || '';
      const topic = (a && a.topic) || '';
      const text = item + topic;
      if (FORBIDDEN.some(k => text.includes(k))) return { hit: true, reason: '知识边界由时代解锁控制' };
      return { hit: false };
    }
  },
  {
    id: 'H4', level: 'HARD', domain: 'perception',
    test: (a, ctx) => {
      // 无神视角：动作引用的实体/区域，必须是侦察图层里出现过的
      const scout = ctx.scout || {};
      const zone = a && a.zone;
      const target = a && a.target;
      if (zone && scout.self && scout.self.zone === zone) return { hit: false }; // 自己所在区域
      if (zone && Array.isArray(scout.nearby) && scout.nearby.some(n => n.zone === zone)) return { hit: false };
      if (zone) return { hit: true, reason: '未观察到该区域（无神视角）' };
      if (target && Array.isArray(scout.nearby) && !scout.nearby.some(n => n.kind === target)) {
        return { hit: true, reason: '未观察到目标实体' };
      }
      return { hit: false };
    }
  },
  {
    id: 'S1', level: 'SOFT', domain: 'social',
    test: (a, ctx) => {
      // 无故抛弃同族（狩猎/迁徙中掉队可豁免——Phase3 按现场细化）
      if (a && a.act === 'flee' && ctx.group && ctx.group.memberCount > 1) {
        return { hit: true, reason: '丢下族人独自撤离（若掉队可豁免）' };
      }
      return { hit: false };
    }
  },
  {
    id: 'S2', level: 'SOFT', domain: 'risk',
    test: (a, ctx) => {
      // 无石矛/无同伴时主动挑衅成年猛犸
      if (a && a.act === 'hunt' && a.target === 'mammoth_bull') {
        const hasSpear = (ctx.self && ctx.self.inventory || []).some(i => i.kind === 'stone_spear');
        const solo = !(ctx.group && ctx.group.memberCount > 1);
        if (!hasSpear && solo) return { hit: true, reason: '无石矛又独身，挑衅成年猛犸近乎送死' };
      }
      return { hit: false };
    }
  }
];

// —— 信用分（SOFT 记录；硬状态，但 checkAction 本身是纯的）——
const creditMap = new Map(); // playerId -> { softStrikes, hardStrikes, flaggedAt }
const SOFT_FLAG_THRESHOLD = 3; // 连续 SOFT 违反 3 次 → 行为异常标记

/**
 * 纯判定：动作过全部约束
 * @param {object} action { act, ...params }
 * @param {object} context { scout, self, group, unlocks }
 * @returns {{ok:true, action} | {ok:false, deny:string, reason:string, ruleId:string}}
 */
function checkAction(action, context = {}) {
  // 1. 原语 schema
  const prim = require('./actions').validatePrimitive(action);
  if (!prim.ok) return { ok: false, deny: 'invalid_action', reason: prim.error };
  // 2. 逐条约束（先 HARD 后 SOFT，HARD 优先拒绝）
  for (const r of RULES) {
    if (r.level !== 'HARD') continue;
    const res = r.test(action, context);
    if (res.hit) return { ok: false, deny: 'constraint_hard', reason: res.reason, ruleId: r.id };
  }
  for (const r of RULES) {
    if (r.level !== 'SOFT') continue;
    const res = r.test(action, context);
    if (res.hit) return { ok: false, deny: 'soft_warn', reason: res.reason, ruleId: r.id, soft: true };
  }
  return { ok: true, action };
}

/** 记 SOFT 违规（放行但扣信用分）；连续 ≥3 次触发"行为异常"标记 */
function recordSoft(playerId, ruleId) {
  const c = creditMap.get(playerId) || { softStrikes: 0, hardStrikes: 0, flaggedAt: null };
  c.softStrikes++;
  if (c.softStrikes >= SOFT_FLAG_THRESHOLD && !c.flaggedAt) c.flaggedAt = Date.now();
  creditMap.set(playerId, c);
  return { flagged: !!c.flaggedAt, strikes: c.softStrikes };
}

function getCredit(playerId) {
  return creditMap.get(playerId) || { softStrikes: 0, hardStrikes: 0, flaggedAt: null };
}

/** 测试/审计用：清空信用分 */
function _reset() { creditMap.clear(); }

module.exports = { checkAction, recordSoft, getCredit, RULES, _reset, SOFT_FLAG_THRESHOLD };
