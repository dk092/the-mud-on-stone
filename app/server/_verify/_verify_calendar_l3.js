'use strict';
// _verify_calendar_l3.js —— L3：12/13 绳年判定 + 缓冲绳机制（docs/02 原理分析 §3.3 / 准则七）
//   ① ropeYear12/13 与 ropeYear 一致 · ② 缓冲绳机制（置闰+耕种侧→extra）· ③ 冬长叙事信号
//   ④ 19 年绳表+缓冲绳标注 · ⑤ 纯函数 · ⑥ 数字纪律（字符串无中文）
const path = require('path');
const cal = require('../calendar');
const fs = require('fs');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

console.log('== 1. ropeYear12/13 与 ropeYear 一致 ==');
{
  const e0 = Date.now();
  const t1 = e0 + 1000;                      // 元年（平年）
  const t3 = e0 + 2 * cal.Y_MS + 1000;       // 第 3 年（置闰）
  const t17 = e0 + 16 * cal.Y_MS + 1000;     // 第 17 年（置闰）
  ok('元年 → ropeYear12=true', cal.ropeYear12(t1, e0) === true && cal.ropeYear(t1, e0).ropes === 12);
  ok('第 3 年 → ropeYear13=true', cal.ropeYear13(t3, e0) === true && cal.ropeYear(t3, e0).ropes === 13);
  ok('第 17 年 → ropeYear13=true', cal.ropeYear13(t17, e0) === true);
  ok('两接口互斥（12 ⇔ !13）', cal.ropeYear12(t3, e0) === false && cal.ropeYear13(t1, e0) === false);
}

console.log('== 2. 缓冲绳机制（§3.3）==');
{
  const e0 = Date.now();
  // 平年：无缓冲绳
  const flat = cal.bufferedRope(e0 + 1000, e0);
  ok('平年 → extra=false, side=none', flat.leap === false && flat.extra === false && flat.side === 'none', JSON.stringify(flat));
  // 置闰年：落耕种侧 → 多挂 1 根无小结缓冲绳；落不耕种侧 → 冬长叙事（不增绳）
  const r3 = cal.bufferedRope(e0 + 2 * cal.Y_MS + 1000, e0);
  ok('第 3 年置闰 → side 明确且 extra 与 side 自洽',
    r3.leap === true && (r3.side === 'planting' || r3.side === 'winter') && r3.extra === (r3.side === 'planting'), JSON.stringify(r3));
  // extra=true 时 leap 必真
  ok('extra=true ⇒ 置闰年', r3.extra === false || r3.leap === true);
}

console.log('== 3. 冬长叙事信号（winterDrift）==');
{
  const e0 = Date.now();
  const d1 = cal.winterDrift(e0 + 1000, e0);
  ok('元年漂移 = 10.875（冬比往年长）', Math.abs(d1 - 10.875) < 1e-9, d1);
  const d3 = cal.winterDrift(e0 + 2 * cal.Y_MS + 1000, e0);
  ok('第 3 年结算后漂移 ≈ 3.094（置闰吞掉一朔望月）', Math.abs(d3 - 3.094) < 0.01, d3);
  // 19 年累计漂移恒 < 一朔望月（漂移被置闰循环吸收）
  let maxDrift = 0;
  for (let y = 1; y <= 100; y++) {
    const d = cal.driftAtYear(y);
    if (d > maxDrift) maxDrift = d;
  }
  ok('漂移累积永不突破一朔望月（29.53 天内）', maxDrift < cal.M, 'max=' + maxDrift.toFixed(3));
}

console.log('== 4. 19 年绳表 + 缓冲绳标注（准则七）==');
{
  const rows = cal.ropePattern19();
  ok('19 行', rows.length === 19);
  const leapRows = rows.filter(r => r.leap);
  ok('6 个置闰年全部带 side（planting/winter）', leapRows.length === 6 && leapRows.every(r => r.side === 'planting' || r.side === 'winter'));
  ok('平年 side=none', rows.filter(r => !r.leap).every(r => r.side === 'none'));
  const extras = leapRows.filter(r => r.extra).length;
  ok('缓冲绳年数 ≤ 置闰年数（且 ≤6）', extras >= 0 && extras <= 6, '缓冲绳年=' + extras);
  ok('边界年第 19 年保持 boundary 标注', rows[18].year === 19 && rows[18].boundary === true);
  // 全年份 ropeYear 抽查与表一致
  const e0 = Date.now();
  const allMatch = rows.every(r => {
    const mid = e0 + (r.year - 0.5) * cal.Y_MS;
    return cal.ropeYear(mid, e0).ropes === r.ropes;
  });
  ok('任意年中点 ropeYear 与绳表一致', allMatch);
}

console.log('== 5. 纯函数 ==');
{
  const e0 = Date.now();
  ok('bufferedRope 同输入同输出', JSON.stringify(cal.bufferedRope(e0 + 123456, e0)) === JSON.stringify(cal.bufferedRope(e0 + 123456, e0)));
  ok('winterDrift 同输入同输出', cal.winterDrift(e0 + 123456, e0) === cal.winterDrift(e0 + 123456, e0));
}

console.log('== 6. 数字纪律（字符串无中文）==');
{
  let src = fs.readFileSync(path.join(__dirname, '..', 'calendar.js'), 'utf8');
  src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const cnStr = src.match(/['"][^'"\n]*[\u4e00-\u9fff][^'"\n]*['"]/g) || [];
  ok('字符串字面量无中文（纯数据层）', cnStr.length === 0, cnStr.join(','));
}

console.log(fails ? `\nCALENDAR_L3: ${fails} FAILED ❌` : '\nCALENDAR_L3: ALL PASS ✅');
process.exit(fails ? 1 : 0);
