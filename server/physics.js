'use strict';
// physics.js —— 落石与石矛的物理对应（docs/13 H8）
// ============================================================================
// 【定位】把"滚石驱赶 / 投矛猎兽"从固定数值/纯叙事升级为真实物理（SI 单位）：
//   · 抛体弹道：解析解 + 数值积分（v += a·dt; x += v·dt，中点法）——"积分计算"
//   · 落石滚动：沿坡面匀加速 a = g(sinθ − μcosθ)，能量积分 v² = 2as，动能/动量
//   · 投掷初速：臂做功模型（E_arm = ½·m_eff·v²），品质 + 疲劳修正
//   · 冲击伤害：动能（J）→ 伤害档 × 目标穿透率（厚皮吸收；数值供 server 内部用，
//     玩家可见文案仍走叙事 + 铁律 1——不给裸数）
// 【无环】纯函数 + 常量；不 require 任何 server 模块（坡度由调用方从 layers 注入）。
// 【单位】SI：kg / m / s / J / N·s；地图 1px = 5m（调用方换算，本模块只吃米）。
// ============================================================================

const G = 9.81;               // 重力加速度 m/s²
const THROW_SPEED_BASE = 26;  // 成人投矛初速（m/s）：原始猎人实战 25–32，现代竞技纪录 ~40
const SPEAR_MASS_KG = 0.5;    // 石矛质量（直木柄 + 石尖 + 皮绳 ≈ 500g）
const BOULDER_MASS_KG = 600;  // 猎象滚石质量（上位坡可撬可滚的整块巨石）
const ROLL_FRICTION = 0.05;   // 圆石滚于土坡的滚动阻力系数
const BOULDER_RUN_LEN_M = 140; // 上位坡有效滚程（坡面倾角下滚至坡底）
const QUALITY_SPEED = { fine: 1.12, fair: 1.0, rough: 0.88 };
// 掷矛**致死线**（伤害档阈值）：= damageFromImpact(ke) × 0.6 —— 皮薄中型兽（鹿/马/驴/羚，pen 0.8）
//   打到 16 档 > 12 → 放倒；狼/鬣狗（pen 0.6）正好 12 临界；厚皮（猛犸 pen 0.12 → 2 档）只添伤。
const THROW_KILL_THRESHOLD = Math.round(20 * 0.6); // 12
// 目标体型 → 穿透率（投掷动能打到身上实际造成伤害的比例）：
//   皮薄中型兽（鹿/马/驴/羚/狼）大半动能入体；野牛厚皮减半；猛犸/披毛犀厚皮吸收，几乎无伤
const PENETRATION = {
  deer: 0.8, wild_horse: 0.8, wild_ass: 0.8, antelope: 0.8,
  wolf: 0.6, hyena: 0.6, lynx: 0.7,
  aurochs: 0.45,
  mammoth: 0.12, rhino: 0.12, cave_bear: 0.15,
};

function rad(d) { return d * Math.PI / 180; }

/**
 * 抛体解析解（无阻力，含起始高度）：射程/滞空/最高点。
 * range = [vx·(vy + √(vy²+2gh))] / g —— 对飞行全程解析积分
 */
function projectile({ v0, angleDeg, h0 = 0 }) {
  const a = rad(angleDeg);
  const vx = v0 * Math.cos(a), vy = v0 * Math.sin(a);
  const sq = Math.sqrt(vy * vy + 2 * G * h0);
  const tFlight = (vy + sq) / G;
  const range = vx * tFlight;
  const apex = h0 + vy * vy / (2 * G);
  return { range, tFlight, apex, vImpact: v0 }; // 无阻力：落底速率 = 初速
}

/**
 * 抛体数值积分（中点法，带阻力）——"积分计算"落地：
 *   每步：a = g + drag 分量；v += a·dt；x,y += v·dt；直到触地。
 * @param {object} p {v0, angleDeg, h0?, dragK?（空气阻力系数，默认 0）, dt?（默认 0.02s）, maxT?}
 */
function projectileIntegrate({ v0, angleDeg, h0 = 0, dragK = 0, dt = 0.02, maxT = 120, wind = null }) {
  const a = rad(angleDeg);
  const w = wind || { x: 0, y: 0 }; // 风场（m/s，世界级风向 fauna.windVector 注入）
  let vx = v0 * Math.cos(a), vy = v0 * Math.sin(a);
  let x = 0, y = h0, t = 0;
  let apex = h0, steps = 0;
  while (y >= 0 && t < maxT) {
    const v = Math.hypot(vx, vy) || 1e-9;
    // 中点法：先用整步加速度求半步速度（位移用半步速度推进），
    //         再把半步速度继续推满整步加速度，得到下时刻速度
    // 加速度 = 风场 + 重力 + 空气阻力（阻力和速度反向）
    const ax = w.x - dragK * vx * v;
    const ay = -G + w.y - dragK * vy * v;
    const mx = vx + ax * dt / 2;
    const my = vy + ay * dt / 2;
    x += mx * dt; y += my * dt;
    vx = mx + ax * dt / 2;
    vy = my + ay * dt / 2;
    t += dt; steps++;
    if (y > apex) apex = y;
  }
  return {
    range: x, tFlight: t, apex,
    vImpact: Math.hypot(vx, vy),
    steps,
    _dragK: dragK,
  };
}

/** 给定初速与目标距离，反推最佳仰角（45° 时射程最大）；超程返回 null */
function angleForRange(v0, rangeM) {
  if (rangeM <= 0) return null;
  const maxR = v0 * v0 / G;
  if (rangeM > maxR) return null;
  return (0.5 * Math.asin(Math.max(-1, Math.min(1, rangeM * G / (v0 * v0))))) * 180 / Math.PI;
}

/** 最大射程（45° 平射，无高度差） */
function maxRange(v0) { return v0 * v0 / G; }

/**
 * 落石滚动（能量积分，解析）：沿坡面匀加速
 *   a = g·(sinθ − μ·cosθ)；v = √(2as)；E = ½mv²；p = mv；t = √(2s/a)
 */
function rollOnSlope({ slopeDeg, massKg = BOULDER_MASS_KG, pathLenM = BOULDER_RUN_LEN_M, friction = ROLL_FRICTION }) {
  const th = rad(slopeDeg);
  const a = G * (Math.sin(th) - friction * Math.cos(th));
  if (a <= 0) return { motion: false, reason: 'slope_too_shallow', slopeDeg, pathLenM };
  const vFinal = Math.sqrt(2 * a * pathLenM);
  const ke = 0.5 * massKg * vFinal * vFinal;
  return {
    motion: true, a, vFinal, ke, momentum: massKg * vFinal,
    tRoll: Math.sqrt(2 * pathLenM / a),
    massKg, pathLenM, slopeDeg,
  };
}

/**
 * 落石多段坡面数值积分（v += a·dt; s += v·dt）—— 用于分段真实地形。
 * @param {Array<{slopeDeg, lenM}>} profile 自上而下的坡面分段
 */
function rollIntegrate(profile, massKg = BOULDER_MASS_KG, dt = 0.05) {
  let v = 0, s = 0, t = 0;
  for (const seg of profile) {
    const th = rad(seg.slopeDeg);
    const a = G * (Math.sin(th) - ROLL_FRICTION * Math.cos(th));
    let segS = 0, guard = 0;
    while (segS < seg.lenM && guard++ < 20000) {
      v += (a > 0 ? a : 0) * dt;
      const ds = v * dt;
      segS += ds;
      s += ds;
      t += dt;
    }
  }
  const ke = 0.5 * massKg * v * v;
  return { vFinal: v, s, t, ke, momentum: massKg * v };
}

/**
 * 投掷初速（m/s）：臂做功模型 E_arm = ½·m_eff·v²（m_eff ≈ 2kg 臂有效质量，
 * fair 26m/s → E ≈ 676J）；品质升/降速，疲劳降速（>95 抬不起胳膊 → 0）。
 */
function throwSpeed({ quality = 'fair', fatigue = 0 } = {}) {
  if (fatigue > 95) return 0;
  const base = THROW_SPEED_BASE * (QUALITY_SPEED[quality] ?? 1.0);
  const fatigueFactor = Math.max(0.75, 1 - fatigue / 500); // 85 疲劳 → 0.83
  return +(base * fatigueFactor).toFixed(1);
}

/** 石矛动能（J）：½·m·v² */
function spearKinetic(v) { return 0.5 * SPEAR_MASS_KG * v * v; }

/** 动能 → 冲击伤害档（对齐近身刺杀量纲：belly 55 / tendon 25 / armpit 90） */
function damageFromImpact(keJ) {
  const BASE_J = 169; // fair 石矛 ½·0.5·26² ≈ 169J → 基准 20
  return Math.max(1, Math.round(20 * (keJ / BASE_J)));
}

/** 投掷伤害：动能伤害 × 目标穿透率（厚皮吸收） */
function throwDamage(v0, kind) {
  const ke = spearKinetic(v0);
  const pen = PENETRATION[kind] ?? 0.5;
  return Math.max(0, Math.round(damageFromImpact(ke) * pen));
}

/**
 * 声强球面扩散衰减（1/r² 近似）：s_eff = s / (1 + (d/r0)²)
 *   r0 = 近场半径：d<r0 时近乎满强度，d>>r0 时按 1/d² 衰减（远场球面扩散）
 *   用于惊扰源强度随距离的物理传播（fauna.triggerStampede）
 */
function soundAttenuation(strength, dM, r0M) {
  const r = Math.max(0.01, r0M || 1);
  const dd = Math.max(0, dM) / r;
  return strength / (1 + dd * dd);
}

/** 滚石撞击人的伤害档（动能分摊经验式：ke/1.5e4 → 重创级；钳 1–40） */
function personHitDamage(keJ) {
  return Math.max(1, Math.min(40, Math.round(keJ / 15000)));
}

/** 抛体飞行时间 → 去现代词（叙事/教学用；秒是调试单位，玩家只见词） */
function flightTimeWord(tS) {
  const t = Number(tS) || 0;
  if (t < 0.3) return '眨眼功夫';
  if (t < 1.2) return '半息';
  if (t < 2.5) return '一息';
  return '两息开外';
}

/**
 * 惊扰强度（0.3 弱 ~ 1.2 强，对齐 fauna.triggerStampede 量纲）：
 *   落石由动能映射（越大越响越震），呐喊/火把类由调用方固定。
 */
function scareStrengthFromKe(keJ, min = 0.3, max = 1.2) {
  const s = min + (keJ / 3e5) * (max - min); // 600kg @20° 140m ≈ 277kJ → ≈1.11
  return Math.max(min, Math.min(max, +s.toFixed(2)));
}

module.exports = {
  G, THROW_SPEED_BASE, SPEAR_MASS_KG, BOULDER_MASS_KG, ROLL_FRICTION, BOULDER_RUN_LEN_M,
  THROW_KILL_THRESHOLD, PENETRATION,
  projectile, projectileIntegrate, angleForRange, maxRange,
  rollOnSlope, rollIntegrate, throwSpeed, spearKinetic, damageFromImpact, throwDamage,
  scareStrengthFromKe,
  soundAttenuation, personHitDamage, flightTimeWord,
};
