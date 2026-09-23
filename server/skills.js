// skills.js —— 非制作类"被教/知晓"状态（观察侦查类）＋ 制作工艺的"被教"状态
// ───────────────────────────────────────────────────────────────────────────
// 与 learn.js 的边界（改本文件前先读）：
//   learn.js 只管 CRAFTS 的 madeCount（亲手做成），红线是"不导出授予状态接口、
//   markMade 唯一写入点且只被 CRAFTS 调用"。本模块管两类**独立**的知识：
//     ① observation：观察 / 踏勘 / 观察兽迹 / 瞭望 / 探查水源 等"看世界"的技能
//        —— 不是工艺、没有 madeCount 概念；初始为"未教 = 不会"。
//     ② craftKnowledge：玩家被"教过 / 演示过"某门工艺（learnedCrafts 字段），
//        与 madeCount 并存、互不替代。startCraft 对 requireTaught 的工艺
//        要求二者居其一才可开工。
//   两类都只在**被教时**写入；教程（系统代族长）在引导步完成时调用 grantXxx 落定。
//   面对面教工艺仍走 learn.js 的 教/试做 流（此处只提供 setCraftTaught 供其复用）。
//
// 【玩家文案口径】铁律 1（不弹数字）+ 知识私有（铁律 4：只能当面学 / 系统教）。
//   门禁提示只说"得先有人教你"，不给数字。
'use strict';

// 系统代"族长"的署名（叙事用，不是真 spawned NPC 角色）
const SYSTEM_TEACHER = '族中长者';

// 观察类技能：key → 元信息
//   cmd    : 精确匹配的命令（家族）
//   prefix : 是否按 cmd[0] 前缀匹配（如「瞭望东」→ 瞭望）
//   neuron : 关联的神经元 kind（仅用于教程触发映射，本模块不消费）
const SKILLS = {
  observe:   { label: '观察',     cmd: ['观察', '查看周围', 'look'], neuron: null },
  survey:    { label: '踏勘',     cmd: ['踏勘', '勘察', '踏勘地形', '观察地形'], neuron: null },
  track:     { label: '观察兽迹', cmd: ['观察兽迹', '看足迹'], neuron: null },
  lookout:   { label: '瞭望',     cmd: ['瞭望'], prefix: true, neuron: null },
  findwater: { label: '探查水源', cmd: ['探查水源', '找水'], neuron: 'water_seeker' }
};

// ============ ① 观察类技能 ============
function ensureSkills(p) { if (p && !p.skills) p.skills = {}; return p ? p.skills : null; }
function hasSkill(p, key) { return !!(p && p.skills && p.skills[key]); }

/** 教程 / 系统授予某观察技能（幂等，已会返回 false） */
function grantSkill(p, key, teacher) {
  if (!p || !SKILLS[key]) return false;
  const s = ensureSkills(p);
  if (s[key]) return false;
  s[key] = { learnedAt: Date.now(), taughtBy: teacher || SYSTEM_TEACHER };
  return true;
}

/** 命令文本 → 所需观察技能 key（无则返回 null） */
function commandSkill(raw) {
  if (!raw) return null;
  const r = String(raw).trim();
  for (const key of Object.keys(SKILLS)) {
    const sk = SKILLS[key];
    if (sk.cmd.includes(r)) return key;
    if (sk.prefix && r.startsWith(sk.cmd[0])) return key;
  }
  return null;
}

/**
 * 门禁：返回拒绝对象或 null（放行）。
 * 规则（与"教程不可跳过 + 知识私有"一致，且**不冲垮旧档/验证玩家**）：
 *   a) 教程进行中（族长正教）= 放行；
 *   b) 无教程状态（老档 / 验证脚本造的角色）= 放行；
 *   c) 教程已完成且已习得该技能 = 放行；
 *   d) 其余 = 拦下，提示先被教。
 * ⇒ 正常玩家因教程不可跳过、必习得全部，门禁实为防御性兜底；
 *   旧档（skills 字段缺省）则永远放行，零回归风险。
 */
function requireSkill(player, raw) {
  const key = commandSkill(raw);
  if (!key) return null;
  if (!player || !player.tutorial || !player.tutorial.finished) return null;
  if (player.skills && hasSkill(player, key)) return null;
  return {
    ok: false,
    error: `你还不懂得如何${SKILLS[key].label}——得先有人教你。（完成新手引导，族中长者自会把这些教给你）`
  };
}

// ============ ② 制作工艺的"被教"状态 ============
function ensureCraftTaught(p) { if (p && !p.learnedCrafts) p.learnedCrafts = {}; return p ? p.learnedCrafts : null; }

/** 是否已"会做"某工艺：被教过（learnedCrafts）或亲手做成过（madeCount，learn.js 口径）都算 */
function hasCraftKnowledge(p, craftKey) {
  if (!p) return false;
  if (p.learnedCrafts && p.learnedCrafts[craftKey]) return true;
  try { return require('./learn').madeCountOf(p, craftKey) >= 1; } catch { return false; }
}

/** 系统 / 族长授予某工艺的"被教"知识（幂等） */
function setCraftTaught(p, craftKey, teacher) {
  if (!p || !craftKey) return false;
  const m = ensureCraftTaught(p);
  if (m[craftKey]) return false;
  m[craftKey] = { learnedAt: Date.now(), taughtBy: teacher || SYSTEM_TEACHER };
  return true;
}

module.exports = {
  SYSTEM_TEACHER, SKILLS,
  hasSkill, grantSkill, commandSkill, requireSkill,
  hasCraftKnowledge, setCraftTaught, ensureCraftTaught
};
