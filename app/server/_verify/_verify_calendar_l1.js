'use strict';
// _verify_calendar_l1.js —— L1 历法模块数据层（docs/02-时代规则/历法-19年置闰与十字架刻度几何）
//   检查表（§6.3）：
//     1 常数写死（365.2422/29.5306/10.875）       6 偏移量方程 ΔA→Δd→Δm 可复算
//     2 漂移累积置闰判定可复算（19 年表）          7 双轨校验 Δp 输出叙事信号
//     3 边界年强制走观测（数学不可裁决）           8 纯函数（同输入同输出）
//     4 双时钟自洽（235 月 ≈ 19 回归年）           9 数字纪律（模块无中文文案）
//     5 绳年主入口 ropeYear 与表一致
const path = require('path');
const cal = require('../calendar');
const fs = require('fs');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}
const near = (a, b, eps) => Math.abs(a - b) <= eps;

console.log('== 1. 唯一常数源 ==');
{
  ok('Y = 365.2422', near(cal.Y, 365.2422, 1e-9));
  ok('M = 29.5306', near(cal.M, 29.5306, 1e-9));
  ok('年漂移 = 10.875', near(cal.DRIFT, 10.875, 1e-9));
  ok('12M = 354.3672', near(cal.M12, 354.3672, 1e-9));
}

console.log('== 2. 漂移累积置闰判定（19 年绳表复算）==');
{
  const rows = cal.ropeTable19();
  const leapYears = rows.filter(r => r.leap).map(r => r.year);
  ok('19 年内 6 个确定闰年 = [3,6,9,11,14,17]',
    JSON.stringify(leapYears) === JSON.stringify([3, 6, 9, 11, 14, 17]), '闰年=' + leapYears);
  ok('平年发 12 绳、闰年发 13 绳',
    rows.every(r => (r.leap && r.ropes === 13) || (!r.leap && r.ropes === 12)));
  // 逐年代算抽查：年 3 漂移 32.625→减月后 3.094（§2.1 表）
  const y3 = cal.driftAtYear(3);
  ok('年 3 结算后累积 ≈ 3.094', near(y3, 3.094, 0.01), 'y3=' + y3);
  // 年 19 边界：29.441（够不到 29.5306，差 0.0892）
  const y19 = cal.driftAtYear(19);
  ok('年 19 累积 ≈ 29.441（差 0.0892 够不到阈值）', near(y19, 29.441, 0.01), 'y19=' + y19);
}

console.log('== 3. 边界年数学不可裁决 ==');
{
  const r19 = cal.leapAtYear(19);
  ok('第 19 年 boundary=true（须走观测裁决）', r19.boundary === true, JSON.stringify(r19));
  const r18 = cal.leapAtYear(18);
  ok('第 18 年 boundary=false', r18.boundary === false);
  const r17 = cal.leapAtYear(17);
  ok('第 17 年是确定闰年且非边界', r17.leap === true && r17.boundary === false);
}

console.log('== 4. 双时钟自洽（235 月 ≈ 19 回归年）==');
{
  const nineteenYears = 19 * cal.Y;   // 6939.6018 天
  const twoThreeFive = 235 * cal.M;   // 6939.6910 天
  ok('235 月 − 19 年 < 0.1 天（≈2 小时）', near(nineteenYears, twoThreeFive, 0.1),
    '差=' + (twoThreeFive - nineteenYears).toFixed(4));
  // 每回归年含 12.368262 朔望月
  ok('Y/M = 12.368262…', near(cal.Y / cal.M, 12.368262, 1e-4), '=' + (cal.Y / cal.M).toFixed(6));
}

console.log('== 5. ropeYear 主入口与表一致 ==');
{
  const e0 = Date.now();
  // 元年内任意时刻 → year=1
  const r1 = cal.ropeYear(e0 + 1000, e0);
  ok('元年 → year=1、12 绳（平年）', r1.year === 1 && r1.ropes === 12, JSON.stringify(r1));
  // 第 3 年（2 个回归年后）→ 13 绳
  const t3 = e0 + 2 * cal.Y_MS + 1000;
  const r3 = cal.ropeYear(t3, e0);
  ok('第 3 年 → 13 绳（置闰）', r3.year === 3 && r3.ropes === 13, JSON.stringify(r3));
  // 第 19 年 → boundary
  const t19 = e0 + 18 * cal.Y_MS + 1000;
  const r19 = cal.ropeYear(t19, e0);
  ok('第 19 年 → boundary=true', r19.boundary === true, JSON.stringify(r19));
}

console.log('== 6. 偏移量方程（§5.2：ΔA→Δd→Δm）==');
{
  const oneChen = cal.offsetReading(30);
  ok('偏 1 辰（30°）→ 偏移 ≈ 30.44 天', near(oneChen.offsetDays, 30.4369, 0.01), oneChen.offsetDays);
  ok('偏 1 辰 → ≈ 1.03 月', near(oneChen.offsetMonths, 1.0306, 0.01), oneChen.offsetMonths);
  const drift = cal.offsetReading(10.719);
  ok('偏 0.357 辰（10.72°）→ ≈ 10.875 天（一年漂移）', near(drift.offsetDays, 10.875, 0.05), drift.offsetDays);
  const full19 = cal.offsetReading(203.7);
  ok('偏 6.79 辰（203.7°）→ ≈ 6.997 月（19 年置闰总量）', near(full19.offsetMonths, 6.997, 0.02), full19.offsetMonths);
  // 斗柄日推进 0.9856°/天
  ok('ω = 360/Y ≈ 0.9856', near(cal.OMEGA, 0.9856, 0.0001));
  // 一辰 ≈ 一朔望月 + 0.9063 天
  ok('一辰 − 一朔望月 ≈ 0.9063 天', near(30 / cal.OMEGA - cal.M, 0.9063, 0.01), 30 / cal.OMEGA - cal.M);
}

console.log('== 7. 双轨校验（§5.3：Δp 叙事信号）==');
{
  const e0 = Date.now();
  // 年内早期（立春后不久）：p_月=1，p_辰=1 → Δp=0
  const early = cal.dualCheck(e0 + 5 * 86400000, e0);
  ok('年内早期两轨对齐（Δp=0）', early.delta === 0, JSON.stringify(early));
  // 年内后期（约 11.5 个月）：p_月=12、p_辰 应接近 12
  const late = cal.dualCheck(e0 + Math.floor(11.5 * cal.M * 86400000), e0);
  ok('年内后期 Δp 接近 0（两轨同速漂移内）', Math.abs(late.delta) <= 1, JSON.stringify(late));
  // 第 19 年（边界年）：应输出边界信号
  const b19 = cal.ropeYear(e0 + 18 * cal.Y_MS + 1000, e0);
  ok('第 19 年 ropeYear.boundary=true（观测裁决入口）', b19.boundary === true);
  // 置闰月侧（L3 缓冲绳前置）：闰年必给侧位
  const side = cal.leapSide(e0 + 2 * cal.Y_MS + 1000, e0);
  ok('第 3 年置闰月给侧位（planting/winter）', side === 'planting' || side === 'winter', side);
  const sideN = cal.leapSide(e0 + 1000, e0);
  ok('平年置闰月侧=none', sideN === 'none');
}

console.log('== 8. 纯函数 ==');
{
  const e0 = Date.now();
  const a = cal.ropeYear(e0 + 1234567, e0);
  const b = cal.ropeYear(e0 + 1234567, e0);
  ok('同输入同输出（ropeYear）', JSON.stringify(a) === JSON.stringify(b));
  const c1 = cal.offsetReading(45.5);
  const c2 = cal.offsetReading(45.5);
  ok('同输入同输出（offsetReading）', JSON.stringify(c1) === JSON.stringify(c2));
}

console.log('== 9. 数字纪律（模块无中文文案输出）==');
{
  let src = fs.readFileSync(path.join(__dirname, '..', 'calendar.js'), 'utf8');
  // 剥注释（块注释 + 行注释）后再查字符串字面量；数据层不应输出中文文案
  src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const cnStr = src.match(/['"][^'"\n]*[\u4e00-\u9fff][^'"\n]*['"]/g) || [];
  ok('字符串字面量无中文（纯数据层，文案归上层）', cnStr.length === 0, '含中文串=' + cnStr.join(','));
}

console.log(fails ? `\nCALENDAR_L1: ${fails} FAILED ❌` : '\nCALENDAR_L1: ALL PASS ✅');
process.exit(fails ? 1 : 0);
