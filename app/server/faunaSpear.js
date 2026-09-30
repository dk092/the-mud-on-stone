'use strict';
// faunaSpear.js —— 刺杀（近身弱点收尾）：三部位 腹 / 肌腱 / 腋下 + 出肉估算
//   （自 fauna.js 第 1777-1866 行整段搬出；fauna.js 切分 · 第 3 刀，2026-09-24）
//
// 【为什么切得动】attemptSpear / estimateMeat 在 fauna.js 内**零内部调用者**
//   ——各只出现 2 次（定义 + 导出表）；调用方走 fauna.attemptSpear 这些，导出面一个字段都没变。
//
// 【依赖注入】本模块**不 require fauna**（会成环）。4 件由 fauna.js 注入，都在注入点之前声明：
//   onHerdLoss(984 fn) / saveTrapped(1704 fn) / SPEAR_TARGETS(1737 const) /
//   exactLossOpts（精确减员口径，与 faunaTrapped 共用一份——不各写一把尺子）。
//   ⚠️ saveTrapped 是「被困个体」唯一的写盘入口（faunaTrapped 也注入了同一个）
//      —— 注入的是同一个函数引用，不存在两份写盘逻辑。


module.exports = function createFaunaSpear(deps) {
  const { onHerdLoss, saveTrapped, SPEAR_TARGETS, exactLossOpts } = deps;
/**
 * 执行一次刺击。
 * @param {object} [opts]  可选开关：
 *   opts.guaranteedHit —— 【QQ-3 拍②保底】强制判中（CONFIG.config.hunt.firstSpearGuarantee）。
 *     ⛔ 只顶掉那次**命中骰**，不越过上面愤怒期的硬挡（"还没凑近就被横扫"是位置问题、
 *        不是运气问题），也不保证致命——致命与否照旧看伤害结算。
 *     调用方（world.spearKillCmd）只在该玩家"还没扎过第一矛"时传 true。
 */
function attemptSpear(victim, target, spearQuality, opts) {
  const t = SPEAR_TARGETS[target];
  if (!t) return { hit: false, damage: 0, killed: false, counterAttack: false, counterDamage: 0, reason: '你不知道该往哪儿扎。', debuff: false };

  // 愤怒期基本不能近身（腋下/腹直接0；肌腱极低，且反扑概率高）
  if (victim.stage === 'angry' && (target === 'belly' || target === 'armpit')) {
    return { hit: false, damage: 0, killed: false, counterAttack: true, counterDamage: 25, reason: '你还没凑近，象鼻子就横扫过来——你举矛去挡，整个人被抽得倒飞出去。', debuff: false };
  }

  // 基础命中
  let hitChance = t.hitByStage[victim.stage] ?? 0;
  // 石矛品质加成
  const qualityMod = { fine: 1.15, fair: 1.0, rough: 0.8 }[spearQuality] || 1.0;
  hitChance = Math.min(0.95, hitChance * qualityMod);

  // 体力越低越容易命中（挣扎越弱）
  const strengthFactor = 1 - victim.strength / 200; // 0.5~1.0
  hitChance = Math.min(0.95, hitChance * (1 + strengthFactor * 0.3));

  let hit = Math.random() < hitChance;
  // 【QQ-3 拍②保底】第一次挥矛必定扎中——不把新手的第一次交给骰子（见首部 opts 注释）。
  // 下面所有"没扎中"的分支（偏了 / 被反扑）因此整块跳过，直接落进命中结算。
  if (!hit && opts && opts.guaranteedHit) hit = true;

  if (!hit) {
    // 未命中 → 可能反扑
    const counterChance = victim.stage === 'angry' ? 0.6 : (victim.stage === 'exhausted' ? 0.2 : 0.02);
    if (Math.random() < counterChance * t.reaction) {
      const dmg = Math.round(8 + victim.strength / 10);
      return { hit: false, damage: 0, killed: false, counterAttack: true, counterDamage: dmg, reason: '矛尖擦着皮滑了过去——它猛地一甩头，你被撞得胸口发闷。', debuff: false };
    }
    return { hit: false, damage: 0, killed: false, counterAttack: false, counterDamage: 0, reason: '矛尖扎偏了，蹭着厚皮滑了开去。它闷哼一声，动了动身子。', debuff: false };
  }

  // 命中！计算伤害
  let damage = t.baseDamage;
  // 品质加成
  damage *= qualityMod;
  // 随机浮动
  damage *= 0.85 + Math.random() * 0.3;
  damage = Math.round(damage);
  victim.health = Math.max(0, victim.health - damage);

  // 肌腱：额外减体力
  let debuff = false;
  if (target === 'tendon' && t.debuffStrength) {
    victim.strength = Math.max(0, victim.strength - t.debuffStrength);
    debuff = true;
  }

  const killed = victim.health <= 0;
  if (killed) {
    victim.dead = true;
    victim.diedAt = Date.now();
    victim.killedBy = 'spear_' + target;
    // 精确减员：死在账上的就是**这一头**（抽到母象不能记成公象）；老档无身份 ⇒ 退回 trap 口径。
    try { onHerdLoss(victim.herdId, 1, exactLossOpts(victim)); } catch (e) {}
  }

  // 命中后反扑（未死才反扑；越愤怒反扑越猛）
  let counterAttack = false;
  let counterDamage = 0;
  if (!killed) {
    const counterChance = victim.stage === 'angry' ? 0.8 : (victim.stage === 'exhausted' ? 0.3 : 0.05);
    if (Math.random() < counterChance * t.reaction) {
      counterDamage = Math.round(5 + victim.strength / 8);
      counterAttack = true;
    }
  }

  saveTrapped();
  return {
    hit: true,
    damage,
    killed,
    counterAttack,
    counterDamage,
    debuff,
    reason: ''
  };
}

/**
 * 估算一头巨兽能出多少份肉（按个体体量，部位加成）
 * 【口径】与 carcass.EDIBLE_PORTIONS 同源：1 份 ≈ 0.375kg 肉，按物种体重折算
 *   （猛犸数千份、披毛犀千份级、野牛数百份、鹿/马/驴/羚百余份）。
 *   carcass.yieldFor 是落尸时的权威表；此处保持一致，供旧围猎/陷阱取肉调用点回归。
 */
function estimateMeat(victim, target) {
  const t = SPEAR_TARGETS[target] || { meatMultiplier: 1 };
  // 按真实体重折算（1 份 ≈ 0.375 kg 肉）：
  //   成年猛犸 6t、可食 45–50% → ≈2.7t → ≈7200 份；披毛犀 ≈2t → ≈2800 份；
  //   野牛数百份、鹿/马/驴/羚百余份。部位加成：腋下/腹好肉多，肌腱（筋腱为主）少。
  const MEAT_BASE = {
    mammoth: 7200, rhino: 2800, aurochs: 420,
    deer: 140, wild_horse: 130, wild_ass: 120, antelope: 110
  };
  const base = MEAT_BASE[victim.kind] || 40;
  return Math.round(base * t.meatMultiplier);
}
  return { attemptSpear, estimateMeat };
};
