'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱 ——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-pressure-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');

let fail = 0, pass = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); pass++; }
  else { console.log(`  ✗ ${msg}`); fail++; }
}

console.log('\n========== Level C: 全局压力 + 灭绝归因 + exportForOffline ==========\n');

fauna.init();

// ========== 1. state.global 初始化 ==========
console.log('--- 1. state.global 初始化 ---');
check(fauna.state.global != null, 'state.global 存在');
check(typeof fauna.state.global.pressure.human === 'number', 'pressure.human 初始为数字');
check(typeof fauna.state.global.pressure.climate === 'number', 'pressure.climate 初始为数字');
check(fauna.state.global.pressure.human === 0, 'pressure.human 初始 = 0');
check(fauna.state.global.pressure.climate === 0, 'pressure.climate 初始 = 0');
check(fauna.state.global.extinctAttribution == null, 'extinctAttribution 初始 = null');

// ========== 2. onHerdLoss 累加 human pressure（三种 mode 权重）==========
console.log('\n--- 2. onHerdLoss 累加 human pressure ---');
const beforeHuman = fauna.state.global.pressure.human;

const h = fauna.state.herds[0];
if (h && h.ages) {
  // trap mode: 3 头
  const r1 = fauna.onHerdLoss(h.id, 3, { mode: 'trap' });
  check(r1 != null && r1.killed === 3, `trap mode 杀了 3 头`);

  // primitive mode: 2 头
  const r2 = fauna.onHerdLoss(h.id, 2, { mode: 'primitive' });
  check(r2 != null && r2.killed === 2, `primitive mode 杀了 2 头`);

  const afterHuman = fauna.state.global.pressure.human;
  // 3×1.0 + 2×1.2 = 3 + 2.4 = 5.4
  check(afterHuman >= beforeHuman + 5.3 && afterHuman <= beforeHuman + 5.5,
    `human pressure 累加正确: trap(3×1.0) + primitive(2×1.2) = 5.4, 实际 +${(afterHuman - beforeHuman).toFixed(1)}`);
}

// ========== 3. exportForOffline 只读导出 ==========
console.log('\n--- 3. exportForOffline 只读导出 ---');
const snap = fauna.exportForOffline();
check(snap.summary != null, 'snap.summary 存在');
check(typeof snap.summary.totalMammothAlive === 'number', 'totalMammothAlive 是数字');
check(typeof snap.summary.humanPressure === 'number', 'humanPressure 是数字');
check(typeof snap.summary.climatePressure === 'number', 'climatePressure 是数字');
check(Array.isArray(snap.herds), 'herds 是数组');
check(!('ages' in (snap.herds[0] || {})), 'herd 快照**不含 ages**（防止线下运营手改）');
check('attribution' in snap.extinction, 'extinction.attribution 字段存在');

// ========== 4. evaluateLifecycleStep 累加 climate pressure ==========
console.log('\n--- 4. evaluateLifecycleStep 累加 climate pressure ---');
const beforeClimate = fauna.state.global.pressure.climate;
const h2 = fauna.state.herds[0];
if (h2) {
  const springDate = new Date(2026, 3, 1).getTime(); // 4月 spring
  fauna.evaluateLifecycleStep(h2, springDate);
  const afterClimate = fauna.state.global.pressure.climate;
  check(afterClimate >= beforeClimate, `climate pressure 累加 (before=${beforeClimate.toFixed(2)}, after=${afterClimate.toFixed(2)})`);
}

// ========== 5. 灭绝归因（模拟全灭）==========
console.log('\n--- 5. 灭绝归因 ---');
// 把所有**猛犸**群设为 count=1（不能直接设 status='gone'，否则 onHerdLoss 返回 null）
// 鹿群不管——灭绝归因只看 mammoth
const mammothHerds = fauna.state.herds.filter(h => h.kind === 'mammoth');
for (const h of mammothHerds) {
  h.ages = fauna.initAges(1);
  h.count = 1;
  h.status = 'dwindling';
}
// 杀最后一头猛犸（让它 deriveStatus → gone → recordExtinction → 归因）
// 逐个杀光所有 mammoth（让每个都 deriveStatus → gone → 最后一个触发归因）
for (const mh of mammothHerds) {
  fauna.onHerdLoss(mh.id, 99, { mode: 'target' });
}

check(fauna.state.global.extinctAt > 0, 'extinctAt 已设置');
check(fauna.state.global.extinctAttribution != null, 'extinctAttribution 已生成');
if (fauna.state.global.extinctAttribution) {
  const a = fauna.state.global.extinctAttribution;
  check(typeof a.human === 'number' && typeof a.climate === 'number', `attribution 是 {human,climate}`);
  check(a.human + a.climate === 100, `human + climate = 100`);
  console.log(`   灭绝归因: human=${a.human}%, climate=${a.climate}%`);
}

// 检查 notice 里有最终叙事
const notices = fauna.drainNotices();
const worldEvent = notices.find(n => n.type === 'world_event');
check(worldEvent != null, '有 world_event 类型的最终叙事 notice');
if (worldEvent) {
  const hasNumbers = /\d+%/.test(worldEvent.text);
  check(!hasNumbers, `最终叙事文案**无数字** (无数值化铁律) —— "${worldEvent.text}"`);
  check('attribution' in worldEvent && worldEvent.attribution != null, 'notice metadata 里挂 attribution 供线下运营用');
}

// ========== 总结 ==========
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;


