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
//   cmd    : 精确匹配的命令（家族）；**留空数组 = 这个技能不拦任何指令**（见下 steward）
//   prefix : 是否按 cmd[0] 前缀匹配（如「瞭望东」→ 瞭望）
//   neuron : 关联的神经元 kind（仅用于教程触发映射，本模块不消费）
//   icon   : 新手技能图标（emoji）—— 客户端技能列表/引导进度徽章中显示
const SKILLS = {
  observe:   { label: '观察',     icon: '👁', cmd: ['观察', '查看周围', 'look'], neuron: null },
  survey:    { label: '踏勘',     icon: '🧭', cmd: ['踏勘', '勘察', '踏勘地形', '观察地形'], neuron: null },
  track:     { label: '观察兽迹', icon: '🐾', cmd: ['观察兽迹', '看足迹'], neuron: null },
  lookout:   { label: '瞭望',     icon: '🔭', cmd: ['瞭望'], prefix: true, neuron: null },
  findwater: { label: '探查水源', icon: '💧', cmd: ['探查水源', '找水'], neuron: 'water_seeker' },
  // ⚠️ steward 与其他五项**不同类**：它不是一条指令，而是一份**社会知识**——
  //    "要出远门时，把家里的事托给族里"（报告 §5.4 / §11.1）。
  //    ⇒ `cmd: []`：**不拦任何指令**（`commandSkill` 对它永远返回 null）。
  //      在线打「托管」照旧无门槛；它管的是**角色离线后**由谁替他张罗（见 world.hostingPolicyFor）。
  steward:   { label: '托付族里', icon: '🏠', cmd: [], neuron: null },
  // ⚠️ food_safety 同上：**不是指令，是一门"看"的学问**（v0.7.21 用户定案）。
  //    它不拦任何指令，只决定**角色认不认得出吃食坏了**（呈现层，见 knowsFoodSafety）。
  food_safety: { label: '辨食',   icon: '🍖', cmd: [], neuron: null }
};

// ============ ① 观察类技能 ============
function ensureSkills(p) { if (p && !p.skills) p.skills = {}; return p ? p.skills : null; }
function hasSkill(p, key) { return !!(p && p.skills && p.skills[key]); }

/**
 * 这名角色**认不认得出**吃食坏了？（技能 `food_safety`「辨食」；v0.7.21 用户定案）
 * ---------------------------------------------------------------------------
 * 【为什么它是一门"学问"，而不是一个自动提示】铁律 8 的第一类：**真实但不被认知**。
 *   腐坏在**后端照实算**（`life.isFoodSpoiled` 处处在跑），可"一眼看出这肉馊了"是**学来的**：
 *   没学过的人，看那堆肉跟好肉没两样 —— 他要到**咽下去**才知道（`eatFromBag` 的腐坏分支：
 *   不补饥 + 染病 + 扣健康）。用户原话："肉类坏掉不能食用的问题，需要增加一个判断食物是否可吃的技能，
 *   这样托管也不怕有问题。"
 * 【判据只用在"呈现"上】**绝不**用在 `isFoodSpoiled` 的**结算**处：
 *   ⛔ 若有人写出 `if (!knowsFoodSafety(p) && isFoodSpoiled(...)) return false`（"不会辨食就吃不坏"），
 *   那是把认知边界**反着用**——后端的真必须照真，被限制的只有"说给玩家听的部分"。
 * 【兼容老档 / 验证角色】没有 `tutorial` 字段（引导系统之前的老档、验证器手搓的角色）⇒ 视为认得。
 *   有 `tutorial` 就必须**真学过**（新玩家在引导第 7 步「找点吃的」被教）。
 *   这与 `requireSkill` 的"无引导状态一律放行"同一种兼容取向。
 * @param {object} p
 * @returns {boolean}
 */
function knowsFoodSafety(p) {
  if (!p) return false;
  if (hasSkill(p, 'food_safety')) return true;
  return !p.tutorial;
}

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

// ============ ③ 补齐"引导本来必授、存档里却没有"的知识 ============
/**
 * 按 `TUTORIAL_STEPS` 补齐该角色应得的全部授予（幂等）。
 *
 * 【为什么必须有这个函数】v0.7.18 之前 `world.savePlayer` **没有把 `skills` /
 *   `learnedCrafts` 写进存档**。后果是一条 P0：
 *     `requireSkill` 的判据是"**引导已完成且未授予** ⇒ 拦下" ⇒ 存档一丢技能，
 *     引导已完成的玩家就被永久拦在「观察 / 踏勘 / 观察兽迹 / 瞭望 / 探查水源」门外，
 *     **而且永远学不回来**——引导已经走完，不会再授予第二次。
 *     即"发版重启一次，全体玩家失明"。
 *
 * 【为什么补齐是合法的，而不是"凭空发知识"】
 *   依据是已经立住的**引导不可跳过**（v0.7.17）＋ **本步必授**（`step.grants`）：
 *   `tutorial.finished === true` **蕴含**"这些步骤的授予全都发生过"。
 *   ⇒ 补齐只是把不变量**恢复**到它本该在的样子，不新增任何知识来源、不开任何新授予通道。
 *   ⛔ 这只对本模块拥有写入权的两类知识成立（观察类 + 被教过的工艺）。
 *      **`learn.js` 的 `madeCount` 绝不在此补齐**——那是"亲手做成过"，没有存档就是真的没有。
 *
 * ⚠️ 本函数**只应在载入存档时调用**（`world.loadAllPlayers` / `world.enterWorld`）。
 * @param {object} p
 * @returns {string[]} 本次补回来的 key（空数组 = 本就齐）
 */
function backfillTutorialGrants(p) {
  if (!p || !p.tutorial || p.tutorial.finished !== true) return [];
  const tut = require('./tutorial');   // 延迟 require：tutorial 顶层不 require 本模块，不成环
  const restored = [];
  ensureSkills(p);
  ensureCraftTaught(p);
  for (const step of tut.TUTORIAL_STEPS) {
    const g = step.grants;
    if (!g || !g.key) continue;
    if (g.type === 'skill') {
      if (!hasSkill(p, g.key) && grantSkill(p, g.key, SYSTEM_TEACHER)) restored.push(g.key);
    } else if (g.type === 'craft') {
      if (!p.learnedCrafts[g.key] && setCraftTaught(p, g.key, SYSTEM_TEACHER)) restored.push(g.key);
    }
  }
  return restored;
}

module.exports = {
  SYSTEM_TEACHER, SKILLS,
  hasSkill, grantSkill, commandSkill, requireSkill, knowsFoodSafety,
  hasCraftKnowledge, setCraftTaught, ensureCraftTaught,
  backfillTutorialGrants
};
