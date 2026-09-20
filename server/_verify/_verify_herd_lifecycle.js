// _verify_herd_lifecycle.js
// 验证「象群生命周期（v0.4.8 起步）」：
//   1) 猛犸默认种群数 = 12、状态 stable、幼崽 0；
//   2) 单步春季推演 → 出生（count 增、lastBirthAt 落窗内 = 有新生崽）；
//   3) 单步冬季推演 → 老象亡故（count 减）；
//   4) 平静生态快进一年净增长、且产出过幼崽；持续应激（stressedUntil）快进一年明显少于平静 → 应激抑制出生/抬升死亡；
//   5) 猎杀一头落坑巨兽 onHerdLoss → 种群减员、状态随阈值下移；
//   6) 种群跌破 0 → 灭绝（status='gone'、goneAt>0）；
//   7) 持久化：save 后重载模块，restore 恢复种群数与状态（重启不丢）。
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
// 固定 Math.random=0.5 使出生/死亡浮动可确定性复现。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// 固定随机，消除浮动（vari = 0.7 + 0.5*0.6 = 1.0）
const REAL_RANDOM = Math.random;
Math.random = () => 0.5;

const world = require(path.join(PROJ, 'world'));
const fauna = require(path.join(PROJ, 'fauna'));
world.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }
const MONTH = 30 * 24 * 3600 * 1000;

const H = fauna.state.herds.find(h => h.kind === 'mammoth');
assert(!!H, '世界存在猛犸象群');
assert(H.count === 12, '猛犸默认种群数 = 12');
assert(H.status === 'stable', '默认状态 = stable');
assert(H.young === 0, '默认幼崽数 = 0');

// ===== 2) 单步春季 → 出生 =====
H.count = 12; H.young = 0; H.status = 'stable'; H.stressedUntil = 0; H.lastBirthAt = 0; H.goneAt = 0;
H.lifeCheckedAt = new Date(2026, 2, 15).getTime(); // 2026-03-15
const springNow = H.lifeCheckedAt + MONTH;          // 步进到 2026-04-15（春季）
fauna.tickLifecycle(H, springNow);
assert(H.count === 13, `单步春季推演：种群由 12 增至 ${H.count}（出生）`);
assert(fauna.herdHasCalves ? fauna.herdHasCalves(H, springNow) : (H.lastBirthAt && springNow - H.lastBirthAt < 90 * 24 * 3600 * 1000), '单步春季推演：lastBirthAt 落窗口内 → 群里有新生崽');

// ===== 3) 单步冬季 → 老象亡故 =====
H.count = 12; H.young = 0; H.status = 'stable'; H.stressedUntil = 0; H.lastBirthAt = 0; H.goneAt = 0;
H.lifeCheckedAt = new Date(2026, 0, 15).getTime(); // 2026-01-15
const winterNow = H.lifeCheckedAt + MONTH;          // 步进到 2026-02-15（冬季）
fauna.tickLifecycle(H, winterNow);
assert(H.count === 11, `单步冬季推演：种群由 12 减至 ${H.count}（老象亡故）`);

// ===== 4) 平静 vs 应激：一年净变化方向 =====
// 平静
H.count = 12; H.young = 0; H.status = 'stable'; H.stressedUntil = 0; H.lastBirthAt = 0; H.goneAt = 0;
H.lifeCheckedAt = new Date(2026, 0, 1).getTime();
fauna.tickLifecycle(H, H.lifeCheckedAt + 12 * MONTH);
const calmEnd = H.count;
assert(calmEnd >= 11, `平静生态快进一年：种群 ${calmEnd}（未衰退）`);
assert(H.lastBirthAt > 0, '平静生态快进一年：期间产出过幼崽（lastBirthAt 已置）');

// 持续应激
H.count = 12; H.young = 0; H.status = 'stable'; H.stressedUntil = Date.now() + 1000 * 3600 * 24 * 365; H.lastBirthAt = 0; H.goneAt = 0;
H.lifeCheckedAt = new Date(2026, 0, 1).getTime();
fauna.tickLifecycle(H, H.lifeCheckedAt + 12 * MONTH);
const stressEnd = H.count;
assert(stressEnd <= 9, `持续应激快进一年：种群 ${stressEnd}（明显少于平静）`);
assert(calmEnd > stressEnd, `应激抑制出生/抬升死亡：平静(${calmEnd}) > 应激(${stressEnd})`);

// ===== 5) 猎杀一头落坑巨兽 → 减员 =====
H.count = 12; H.status = 'stable'; H.goneAt = 0;
fauna.onHerdLoss(H.id, 5);
assert(H.count === 7, `猎杀 5 头 → 种群由 12 减至 ${H.count}`);
assert(H.status === 'stressed', '种群跌至 7 → 状态降为 stressed（阈值下移）');

// ===== 6) 灭绝阈值 =====
H.count = 3; H.status = 'dwindling'; H.goneAt = 0;
fauna.onHerdLoss(H.id, 5);
assert(H.count === 0, `种群由 3 再减 5 → 归零（${H.count}）`);
assert(H.status === 'gone', '种群归零 → 状态 gone（灭绝）');
assert(H.goneAt > 0, '灭绝 → goneAt 已记录时间戳');

// ===== 7) 持久化：save 后重载模块，restore 恢复 =====
H.count = 7; H.status = 'dwindling'; H.young = 0; H.goneAt = 0; H.lastBirthAt = 0;
fauna.save();
// 模拟重启：丢弃模块缓存后重新加载 fauna（沿用同一沙箱数据根）
delete require.cache[require.resolve(path.join(PROJ, 'fauna'))];
const fauna2 = require(path.join(PROJ, 'fauna'));
fauna2.init();
const Hr = fauna2.state.herds.find(h => h.kind === 'mammoth');
assert(Hr && Hr.count === 7, `重启后种群数由存档恢复为 ${Hr ? Hr.count : '?'}（restore 持久化生效）`);
assert(Hr && Hr.status === 'dwindling', '重启后状态恢复为 dwindling');

Math.random = REAL_RANDOM;
if (process.exitCode) { console.log('\nHERD LIFECYCLE VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nHERD LIFECYCLE VERIFY: ALL OK ✅');
