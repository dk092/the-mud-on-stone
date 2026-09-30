'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// Level B（低风险部分）验证：grasslandRatio 动态曲线 + 承载量 K 动态化
// 不涉及：外来象群刷新 / netPlayerGrowth 联动（按决策单列，D2/D4 定版）
const ecology = require('../ecology');
const fauna = require('../fauna');

let failures = 0;
function check(cond, msg) {
  if (cond) {
    console.log('  ✓ ' + msg);
  } else {
    console.log('  ✗ FAIL: ' + msg);
    failures++;
  }
}
function approx(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }

const BASE = Date.now();
const MONTH = 30 * 24 * 3600 * 1000;

// —— 1) grasslandRatio 曲线插值 ——
ecology.setWorldEpoch(BASE);
const curve = [
  [0, 1.0], [3, 0.9], [6, 0.7], [9, 0.4], [12, 0.2], [15, 0.1]
];
console.log('== 1. grasslandRatio 曲线插值 ==');
for (const [m, expect] of curve) {
  const r = ecology.grasslandRatio(BASE + m * MONTH);
  check(approx(r, expect), `第 ${m} 月 草原比例 = ${expect}（实测 ${r.toFixed(4)}）`);
}
// 超过 15 月应封底到 minRatio 0.1
check(approx(ecology.grasslandRatio(BASE + 30 * MONTH), 0.1), '第 30 月 封底到 0.1');

// —— 2) 承载量 K 随 grasslandRatio 缩放 ——
console.log('== 2. 承载量 K 动态化 ==');
function makeHerd(id, count = 12) {
  return {
    id, kind: 'mammoth', name: '测试象群', x: 100, y: 100,
    mode: 'grazing', targetX: 100, targetY: 100,
    nextMoveAt: BASE, updatedAt: BASE,
    count, capacity: count,
    ages: fauna.initAges(count),   // 关键：ages 总头数必须等于 count，否则会被 agesTotal 覆盖
    accum: {}, young: 0, status: 'stable',
    lifeCheckedAt: BASE, stressedUntil: 0, goneAt: 0,
    lastBirthAt: 0, lastDeathAt: 0,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
}

// 默认（元年，ratio=1.0）→ K=12
ecology.setWorldEpoch(BASE);
const h0 = makeHerd('k-fresh');
fauna.tickLifecycle(h0, BASE + 0 * MONTH);
check(approx(h0.capacity, 12, 1e-9), `元年 K=12（实测 ${h0.capacity}）`);

// 第 6 月（ratio=0.7）→ K=8.4
const h6 = makeHerd('k-6m');
fauna.tickLifecycle(h6, BASE + 6 * MONTH);
check(approx(h6.capacity, 12 * 0.7, 1e-9), `第 6 月 K=12*0.7=8.4（实测 ${h6.capacity}）`);

// 第 15 月（ratio=0.1）→ K=1.2
const h15 = makeHerd('k-15m');
fauna.tickLifecycle(h15, BASE + 15 * MONTH);
check(approx(h15.capacity, 12 * 0.1, 1e-9), `第 15 月 K=12*0.1=1.2（实测 ${h15.capacity}）`);

// —— 3) 承载量 K 门控出生：满草场能繁殖回升，收缩草场被封顶 ——
console.log('== 3. K 门控出生（收缩草场停止增长）==');
// 满草场（ratio=1.0, K=12）：低种群应繁殖回升
ecology.setWorldEpoch(BASE + 30 * MONTH);
const hFull = makeHerd('k-full', 8);
hFull.lifeCheckedAt = BASE;
fauna.tickLifecycle(hFull, BASE + 30 * MONTH);
check(hFull.count > 8, `满草场(K=12)低种群快进：繁殖回升（count=${hFull.count} > 8）`);

// 收缩草场（ratio=0.1, K=1.2）：出生被封顶，种群不增长（只可能自然死亡回落）
ecology.setWorldEpoch(BASE);
const hShrink = makeHerd('k-shrink', 8);
hShrink.lifeCheckedAt = BASE;
fauna.tickLifecycle(hShrink, BASE + 30 * MONTH);
check(approx(hShrink.capacity, 1.2, 1e-9), `收缩草场 K 塌到 1.2（实测 ${hShrink.capacity}）`);
check(hShrink.count <= 8, `收缩草场(K=1.2)低种群：出生封顶，不增长（count=${hShrink.count} ≤ 8）`);

if (failures === 0) {
  console.log('RESULT: ALL OK');
} else {
  console.log(`RESULT: ${failures} FAILED`);
  process.exitCode = 1;
}
