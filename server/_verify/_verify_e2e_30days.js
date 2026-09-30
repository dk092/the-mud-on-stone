'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱 ——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-e2e-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
const ecology = require('../ecology');
const chronicle = require('../chronicle');

let fail = 0, pass = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); pass++; }
  else { console.log(`  ✗ ${msg}`); fail++; }
}

console.log('\n========== Level D-4: 端到端快进验证（30 天） ==========\n');

// 初始化
chronicle.init();
fauna.init();
ecology.init && ecology.init();  // ecology 可能没有 init

// 找到所有 mammoth 群
const mammoths = fauna.state.herds.filter(h => h.kind === 'mammoth');
console.log(`初始猛犸群: ${mammoths.length}`);
for (const h of mammoths) {
  console.log(`  ${h.name}: count=${h.count} status=${h.status}`);
}

// 记录初始 grasslandRatio
const START_MS = Date.now();
const startRatio = ecology.grasslandRatio(START_MS);
console.log(`\n初始 grasslandRatio: ${startRatio.toFixed(2)}`);

// —— 模拟 30 天 ——
console.log('\n--- 快进 30 天，每天 tick + 模拟玩家狩猎 ---');
const ONE_DAY = 86400000;  // 24h
const TOTAL_DAYS = 180;

// 模拟"中等强度狩猎"：每天每个象群被猎 1-3 头
let totalHunted = 0;
for (let day = 1; day <= TOTAL_DAYS; day++) {
  const nowMs = START_MS + day * ONE_DAY;

  // tick 推进生命周期（让出生率/死亡率/自然减员自然发生）
  fauna.tick(nowMs);

  // 模拟玩家狩猎（每天猎 1-2 个群，每个群 1-2 头）
  for (const h of mammoths) {
    if (h.status === 'gone' || h.count <= 0) continue;
    const chance = Math.random();
    if (chance < 0.5) {  // 50% 的日子有狩猎
      const killCount = Math.min(h.count, Math.floor(Math.random() * 2) + 1);
      const r = fauna.onHerdLoss(h.id, killCount, { mode: Math.random() < 0.3 ? 'target' : 'trap' });
      if (r) totalHunted += r.killed;
    }
  }
}

const END_MS = START_MS + TOTAL_DAYS * ONE_DAY;
const endRatio = ecology.grasslandRatio(END_MS);

// —— 验证 ——
console.log(`\n--- 30 天后快照 ---`);
const aliveMammoths = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
const finalCount = aliveMammoths.reduce((s, h) => s + h.count, 0);
const humanP = fauna.state.global.pressure.human;
const climateP = fauna.state.global.pressure.climate;
const snap = fauna.exportForOffline({ nowMs: END_MS });

console.log(`剩余猛犸: ${finalCount} / 初始约 ${mammoths.length * 12}`);
console.log(`玩家总共猎杀: ${totalHunted}`);
console.log(`global.pressure.human: ${humanP.toFixed(2)}`);
console.log(`global.pressure.climate: ${climateP.toFixed(4)}`);
console.log(`grasslandRatio: ${startRatio.toFixed(2)} → ${endRatio.toFixed(2)}`);
console.log(`extinctAt: ${fauna.state.global.extinctAt || '(未灭绝)'}`);
console.log(`extinctAttribution: ${JSON.stringify(fauna.state.global.extinctAttribution)}`);

// 核心断言
console.log(`\n--- 核心断言 ---`);

check(startRatio >= 0.9 && startRatio <= 1.0, `初始 grasslandRatio ≈ 1.0 (实际 ${startRatio.toFixed(2)})`);
check(endRatio < startRatio, `30 天后 grasslandRatio 下降了 (${startRatio.toFixed(2)} → ${endRatio.toFixed(2)})`);
check(humanP > 0, `pressure.human > 0 (玩家确实猎了)`);
check(climateP > 0, `pressure.climate > 0 (气候压力确实累了)`);
check(snap.summary.totalMammothAlive === finalCount, `exportForOffline 快照与实际一致 (${snap.summary.totalMammothAlive} vs ${finalCount})`);

// 如果灭绝了，验证归因 + chronicle
if (fauna.state.global.extinctAt > 0) {
  console.log(`\n--- 灭绝事件验证 ---`);
  const attr = fauna.state.global.extinctAttribution;
  check(attr != null, `extinctAttribution 存在`);
  check(attr.human + attr.climate === 100, `human + climate = 100%`);
  check(attr.human >= 0 && attr.human <= 100, `human 在 [0, 100]`);

  const allEntries = chronicle.listEntries();
  const worldEvents = allEntries.filter(e => e.kind === 'world_event');
  check(worldEvents.length >= 1, `chronicle 里至少有 1 条 world_event (实际 ${worldEvents.length})`);
  if (worldEvents.length >= 1) {
    const last = worldEvents[0];  // 最新
    check(last.type === 'mammoth_extinct', `world_event.type = mammoth_extinct (实际 ${last.type})`);
    check(last.meta != null && last.meta.attribution != null, `chronicle 条目挂了 attribution meta`);
  }

  // 检查 notice 文案无数字（无数值化铁律）
  const notices = fauna.drainNotices();
  const worldNotice = notices.find(n => n.type === 'world_event');
  if (worldNotice) {
    const hasNumbers = /\d+%/.test(worldNotice.text);
    check(!hasNumbers, `灭绝 notice 文案无数值化 (实际: "${worldNotice.text}")`);
  }
} else {
  console.log(`\n--- 未灭绝（种群还撑得住）---`);
  check(finalCount > 0, `种群还没归零 (count=${finalCount})`);
  console.log(`  💡 30 天快进没导致灭绝是正常的——Level C/D 只是搭了压力累计和归因框架，
     要灭绝需要更长时间或更强狩猎。把 TOTAL_DAYS 调到 120 或每天猎杀加倍就会触发灭绝。`);
}

// tribePolicy 钩子验证
console.log(`\n--- tribePolicy 钩子验证 ---`);
fauna.setTribePolicy({ huntBoost: 0 });
const beforeZeroBoost = fauna.state.global.pressure.human;
fauna.onHerdLoss(mammoths[0].id, 5, { mode: 'trap' });
check(fauna.state.global.pressure.human === beforeZeroBoost, `huntBoost=0 → 狩猎完全不计入压力`);
fauna.setTribePolicy(null);  // 恢复

// exportForOffline 检查
console.log(`\n--- exportForOffline 只读接口 ---`);
check(typeof snap.summary.totalMammothAlive === 'number', `summary.totalMammothAlive 是数字`);
check(typeof snap.summary.humanPressure === 'number', `summary.humanPressure 是数字`);
check(Array.isArray(snap.herds), `herds 是数组`);
if (snap.herds[0]) {
  check(!('ages' in snap.herds[0]), `herd 快照不含 ages (防运营手改)`);
}

// ========== 总结 ==========
console.log(`\n========== D4 e2e 快进结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;

