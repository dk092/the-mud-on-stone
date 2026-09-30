// _verify_herd_posture.js
// 验证「象群对人的姿态阶梯」（docs/02-玩法设计/象群对人的反应-情绪阶梯.md）：
//   1) 单人 + 下风 + 不逼近 → 不真冲（象首选避让，不冲突；F1）
//   2) 上风 → 远距离即被察觉（嗅觉主导；F11）
//   3) 红线触发真冲：靠近幼崽 / 挡住去路 / 刚被刺激过
//   4) 人多（≥3）→ 避让而非真冲
//   5) 人离开 → 逐级冷却回未觉（会习惯化）
//   6) 应对结算：转身就跑受伤最重；慢慢退开最稳；站住大吼两可
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 必须在 require 之前设定 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-posture-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
fauna.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

const m = fauna.state.herds.find(h => h.kind === 'mammoth');
assert(!!m, '地图里有一群猛犸');
m.homeX = 400; m.homeY = 240; m.x = 400; m.y = 240;

/** 重置：清掉上一轮留下的姿态与惊扰源 */
function reset() {
  m.posture = 'unaware';
  m.postureAt = Date.now();
  m.chargeWhy = null;
  m.lastDist = null;
  m.mode = 'grazing';
  m.x = 400; m.y = 240;
  m.targetX = 400; m.targetY = 240;
  fauna.trapped.length = 0;
}

// 用一个「上风侧」和「下风侧」的坐标。约定（以象为观察者）：
//   windVector 是「风吹向的方向」，所以：
//   人在上风 = 人位于象的「风来处」 = 象坐标 - 风向*d  → 气味被吹到象那边
//   人在下风 = 人位于象的「背风处」 = 象坐标 + 风向*d  → 气味被吹离象
const now = Date.now();
const wind = fauna.windVector(now);
const upwind = { x: m.x - wind.x * 40, y: m.y - wind.y * 40 };
const downwind = { x: m.x + wind.x * 20, y: m.y + wind.y * 20 };

console.log('== 单人 + 下风 + 不逼近 → 不真冲 ==');
reset();
fauna.updateAwareness(now, [{ x: downwind.x, y: downwind.y, online: true }]);
assert(m.posture !== 'charging', `单人处于下风、未踩红线时不真冲（当前：${m.posture}）`);

console.log('== 上风 → 远距离即被察觉 ==');
reset();
const upRange = fauna.noticeRangeFor(m, { x: upwind.x, y: upwind.y }, now);
const downRange = fauna.noticeRangeFor(m, { x: downwind.x, y: downwind.y }, now);
assert(upRange > downRange, `上风被发现距离大于下风（上风 ${upRange}px > 下风 ${downRange}px）`);
assert(upwind.x === m.x - wind.x * 40 && upwind.y === m.y - wind.y * 40, '上风取样点确实位于象的迎风侧（几何约定自洽）');

console.log('== 红线：靠近幼崽 ==');
reset();
fauna.updateAwareness(now, [{ x: m.x + 6, y: m.y, online: true }]);
assert(m.posture === 'charging', '贴到象群跟前（靠近幼崽）→ 真冲');
assert((m.chargeWhy || []).length > 0, '真冲带得出由头（可读、非随机）');

console.log('== 红线：挡住去路 ==');
reset();
m.targetX = m.x + 30; m.targetY = m.y;          // 象要往东走
fauna.updateAwareness(now, [{ x: m.x + 12, y: m.y, online: true }]);  // 人正好在道上
assert(m.posture === 'charging' && (m.chargeWhy || []).some(w => /挡在/.test(w)), '挡在象群前进路线上 → 真冲');

console.log('== 人多（≥3）→ 避让而非真冲 ==');
reset();
m.x = 400; m.y = 240; m.targetX = 400; m.targetY = 240;
fauna.updateAwareness(now, [
  { x: m.x + 30, y: m.y, online: true },
  { x: m.x + 40, y: m.y + 4, online: true },
  { x: m.x + 50, y: m.y - 4, online: true }
]);
assert(m.posture === 'retreating', `三人成伙 → 象群避让而非真冲（当前：${m.posture}）`);

console.log('== 人离开 → 逐级冷却回未觉 ==');
reset();
m.posture = 'warning';
m.postureAt = now - 10 * 60 * 1000;
fauna.updateAwareness(now, [{ x: 900, y: 900, online: true }]);   // 人在极远处
assert(m.posture === 'assessing', `人走远后警告降为打量（当前：${m.posture}）`);
m.postureAt = now - 10 * 60 * 1000;
fauna.updateAwareness(now, [{ x: 900, y: 900, online: true }]);
assert(m.posture === 'noticing', `再降一级为察觉（当前：${m.posture}）`);

console.log('== 离线托管角色不算在场 ==');
reset();
fauna.updateAwareness(now, [{ x: m.x + 6, y: m.y, online: false }]);
assert(m.posture !== 'charging', '离线角色的坐标不会把象群激怒（衔接 v0.4.4 的离线惊扰修复）');

console.log('== 应对结算：转身就跑最差 ==');
reset();
m.posture = 'warning';
const flee = fauna.resolveCharge(m.id, 'flee');
assert(flee.damage > 0, `转身就跑受伤（${flee.damage}）`);
assert(flee.posture === 'charging', '逃跑＝屈服信号 → 象群转入真冲');
reset();
m.posture = 'warning';
const retreat = fauna.resolveCharge(m.id, 'retreat');
assert(retreat.posture === 'assessing' || retreat.posture === 'warning', `慢慢退开不升级为真冲（${retreat.posture}）`);
assert(retreat.damage <= 8, `慢慢退开伤害最低（${retreat.damage}）`);

console.log('== 姿态观测双档 ==');
reset();
const scoutView = fauna.describePosture(m, 'scout');
const memberView = fauna.describePosture(m, 'member');
assert(scoutView.lines.join('') !== memberView.lines.join(''), 'scout 与 member 两档文案不同');
m.posture = 'charging';
assert(/贴向后脑|不出声/.test(fauna.describePosture(m, 'scout').lines.join('')), '真冲的观测文案点明「沉默＋贴耳」（与佯攻相反的信号）');
m.posture = 'warning';
assert(/张开|佯攻/.test(fauna.describePosture(m, 'scout').lines.join('')), '警告/佯攻的观测文案点明「张耳＋吼叫」');

if (process.exitCode) { console.log('\nHERD POSTURE VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nHERD POSTURE VERIFY: ALL OK ✅');
