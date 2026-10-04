'use strict';
// calendar.js —— 历法模块数据层（L1 · 历法·文明联合批次第一刀）
//   唯一数值权威：docs/02-时代规则/历法-19年置闰与十字架刻度几何-原理分析-2026-09-25.md
//   范围：常数写死 + 双时钟（民用轨·月圆计数 / 官方轨·斗柄回归）+ 漂移累积置闰判定
//         + 19 年绳表复算 + 刻度偏移方程 + 双轨校验信号。
//   ⛔ L1 只出数据，不产文案（叙事/观测界面 = L4/L5/L6/L7）。
//   游戏 1:1 现实时间：纪元锚 = world.worldEpoch（游戏元年），1 天 = 86400000ms。
'use strict';

// —— 唯一常数源（§1.1：写死不动，不散落）——
const DAY_MS = 86400000;
const Y = 365.2422;          // 回归年（官方轨·斗柄一圈）
const M = 29.5306;           // 朔望月（民用轨·月圆到月圆）
const DRIFT = 10.875;        // 年漂移 = Y − 12M（两轨每年错开）
const M12 = 354.3672;        // 12 朔望月（一"绳年"民用长度）
const LEAP_THRESHOLD = M;    // 漂移 ≥ 一朔望月 → 置闰
const BOUNDARY_EPS = 0.1;    // 边界年容差（天）：|漂移−整月| < 此值 → 数学不可裁决
const CHEN_DEG = 30;         // 一辰 = 30°（十字架 12 辰刻度）
const OMEGA = 360 / Y;       // 斗柄日推进角速（°/天）≈ 0.9856
const Y_MS = Y * DAY_MS;     // 回归年毫秒
const M_MS = M * DAY_MS;     // 朔望月毫秒

/** 纪元锚：优先 world.worldEpoch，缺省回退调用时刻（首个世界纪元由 ecology 落盘）。 */
function epochFor(worldEpoch, now = Date.now()) {
  return worldEpoch || now;
}

// —— 双时钟（§1.1/§四）——
/** 民用轨：自纪元起的满月序号（1-based，1 = 元年第一个月圆）。 */
function monthIndex(now, worldEpoch) {
  const e = epochFor(worldEpoch, now);
  return Math.floor((now - e) / M_MS) + 1;
}
/** 民用轨：当前朔望月内相位 [0,1)，0=新月、0.5≈满月（供 L4 双观测窗口）。 */
function lunarPhase(now, worldEpoch) {
  const e = epochFor(worldEpoch, now);
  return ((now - e) % M_MS) / M_MS;
}
/** 官方轨：自纪元起的回归年号（1-based）。 */
function yearIndex(now, worldEpoch) {
  const e = epochFor(worldEpoch, now);
  return Math.floor((now - e) / Y_MS) + 1;
}
/** 官方轨：年内进度 [0,1)（0=立春锚点）。 */
function yearFrac(now, worldEpoch) {
  const e = epochFor(worldEpoch, now);
  return ((now - e) % Y_MS) / Y_MS;
}

// —— 漂移累积与 19 年绳表（§2.1/§2.2：可复算）——
/** 第 year 年（1-based）累积漂移（天）：逐年代算，超一朔望月即减月（与 §2.1 表一致）。 */
function driftAtYear(year) {
  let acc = 0;
  for (let i = 1; i <= year; i++) {
    acc += DRIFT;
    if (acc >= LEAP_THRESHOLD) acc -= LEAP_THRESHOLD; // 该年置闰，累积复位
  }
  return acc;
}
/** 第 year 年是否置闰（发 13 绳）；返回 { leap, boundary, drift }。
 *  boundary = 边界年：当年累积差一步够不到置闰阈值（§2.2，第 19 年差 0.0892 天），
 *  数学不可裁决，必须走观测。 */
function leapAtYear(year) {
  let acc = 0;
  let leap = false;
  let boundary = false;
  for (let i = 1; i <= year; i++) {
    acc += DRIFT;
    if (acc >= LEAP_THRESHOLD) {
      if (i === year) {
        leap = true;
        if (Math.abs(acc - LEAP_THRESHOLD) < BOUNDARY_EPS) boundary = true;
      }
      acc -= LEAP_THRESHOLD;
    } else if (i === year && Math.abs(acc - LEAP_THRESHOLD) < BOUNDARY_EPS) {
      boundary = true; // 边界年：够不到阈值但差 < 0.1 天
    }
  }
  return { leap, boundary, drift: acc };
}
/**
 * 绳年查询（主入口）。
 * @returns { year, ropes(12|13), leap, boundary, drift }
 *   · ropes=13  ⇔ 置闰年；boundary=true ⇔ 第 19 年类边界（数学不可裁决，须走观测）。
 */
function ropeYear(now, worldEpoch) {
  const y = yearIndex(now, worldEpoch);
  const r = leapAtYear(y);
  return { year: y, ropes: r.leap ? 13 : 12, leap: r.leap, boundary: r.boundary, drift: r.drift };
}

// —— 十字架刻度：偏移量方程（§4/§5.2：后现代还原层，可复算）——
/**
 * 斗柄初昏方位角相对立春锚的角差 ΔA（度）。d = 距锚点天数（年内）。
 * A(t) = A₀ + ω·d；返回 ΔA ∈ [0,360)。
 */
function dipperDeltaDeg(now, worldEpoch) {
  const e = epochFor(worldEpoch, now);
  const d = ((now - e) % Y_MS) / DAY_MS;
  return (OMEGA * d) % 360;
}
/** 偏移读数（§5.2）：ΔA → Δd(天) → Δm(月)。 */
function offsetReading(deltaDeg) {
  const dd = (deltaDeg * Y) / 360;          // 偏移天数
  const dm = dd / M;                        // 偏移月数
  return { deltaDeg, offsetDays: dd, offsetMonths: dm };
}
/** 辰刻度（1–12）：ΔA 落在哪一辰（每辰 30°）。 */
function chenIndex(deltaDeg) {
  return Math.floor((deltaDeg % 360) / CHEN_DEG) + 1;
}

// —— 双轨校验（§5.3：叙事信号源，L7 授时权用）——
/**
 * Δp = p_月 − p_辰：
 *   · Δp≈0 两轨对齐；Δp>0 月亮轨领先（漂移累积中，伏羲知道要准备 13 绳年）；
 *   · |Δp| 接近 ±1 且斗柄落两辰之间 → 边界年观测裁决。
 */
function dualCheck(now, worldEpoch) {
  const e = epochFor(worldEpoch, now);
  const d = ((now - e) % Y_MS) / DAY_MS;
  const pMoon = Math.floor(d / M) + 1;               // 立春后满月序号（1,2,…,6）
  const pChen = chenIndex(dipperDeltaDeg(now, worldEpoch)); // 斗柄辰刻度
  const dp = pMoon - pChen;
  return { pMoon, pChen, delta: dp, boundary: Math.abs(dp) >= 1 };
}

/** 置闰月落侧（§3.3 缓冲绳机制，L3 用）：以当年闰月相位估算落耕种侧(右)/不耕种侧(左)。 */
function leapSide(now, worldEpoch) {
  const y = yearIndex(now, worldEpoch);
  const r = leapAtYear(y);
  if (!r.leap) return 'none';
  // 简化模型：闰月相位 = 当年漂移起点 / 回归年（0~1），>0.5 视为落耕半年（右 6）
  const frac = (r.drift / Y) % 1;
  return frac > 0.5 ? 'planting' : 'winter';
}

// —— L3：12/13 绳年判定 + 缓冲绳机制（§3.3 / 准则七）——
/** 该年是否发 12 绳（平年）。 */
function ropeYear12(now, worldEpoch) { return ropeYear(now, worldEpoch).ropes === 12; }
/** 该年是否发 13 绳（置闰年）。 */
function ropeYear13(now, worldEpoch) { return ropeYear(now, worldEpoch).ropes === 13; }
/**
 * 缓冲绳判定（§3.3）：
 *   · 置闰月落耕种侧 → 多挂 1 根无小结缓冲绳（解完即止，无任务）——extra=true, side='planting'
 *   · 置闰月落不耕种侧 → 冬长叙事（13 个月全在冬季"堆掉"，农民无感）——extra=false, side='winter'
 *   · 平年 → extra=false, side='none'
 * @returns {{ year:number, extra:boolean, side:'planting'|'winter'|'none', leap:boolean }}
 */
function bufferedRope(now, worldEpoch) {
  const y = yearIndex(now, worldEpoch);
  const r = leapAtYear(y);
  const side = leapSide(now, worldEpoch);
  return { year: y, leap: r.leap, side, extra: r.leap && side === 'planting' };
}
/**
 * 当年漂移累积（天）——"今年冬长"叙事信号数值（§3.3：历法漂移在冬季被吞掉；
 * >0 即冬季比往年长）。只出数字，文案归上层（L7）。
 */
function winterDrift(now, worldEpoch) {
  const y = yearIndex(now, worldEpoch);
  return driftAtYear(y);
}
/**
 * 19 年绳表 + 缓冲绳标注（准则七：模型输出即数值权威）。
 * @returns [{ year, ropes, leap, boundary, side, extra }]
 */
function ropePattern19(worldEpoch) {
  const rows = ropeTable19();
  const e = worldEpoch || Date.now();
  return rows.map(r => {
    const y = r.year;
    // 用"该年正中间"判定侧位（避开年界模糊）
    const mid = e + (y - 0.5) * Y_MS;
    const side = r.leap ? leapSide(mid, e) : 'none';
    return { ...r, side, extra: r.leap && side === 'planting' };
  });
}

// —— 19 年绳表（§2.1 全表复算，验证用）——
function ropeTable19() {
  const rows = [];
  let acc = 0;
  for (let y = 1; y <= 19; y++) {
    acc += DRIFT;
    const leap = acc >= LEAP_THRESHOLD;
    if (leap) acc -= LEAP_THRESHOLD;
    rows.push({ year: y, ropes: leap ? 13 : 12, leap, driftBefore: acc, boundary: Math.abs(acc - LEAP_THRESHOLD) < BOUNDARY_EPS });
  }
  return rows;
}

module.exports = {
  DAY_MS, Y, M, DRIFT, M12, LEAP_THRESHOLD, BOUNDARY_EPS, CHEN_DEG, OMEGA, Y_MS, M_MS,
  epochFor, monthIndex, lunarPhase, yearIndex, yearFrac,
  driftAtYear, leapAtYear, ropeYear,
  dipperDeltaDeg, offsetReading, chenIndex, dualCheck, leapSide, ropeTable19,
  // L3：绳年判定 + 缓冲绳
  ropeYear12, ropeYear13, bufferedRope, winterDrift, ropePattern19
};
