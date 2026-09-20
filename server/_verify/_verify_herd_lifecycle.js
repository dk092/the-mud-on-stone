// _verify_herd_lifecycle.js
// 验证「象群生命周期 + 年龄结构（v0.4.9）」：
//   1) 默认种群数=12、承载力 K=12、状态 stable；
//   2) 年龄结构 = 稳定分布（幼2/少2/青2/成4/老2），可育（青年+成年）=6；
//   3) 满载(K)快进两年：密度封顶 → 不出生，种群不超承载力；
//   4) 低于承载力快进两年：繁殖回升（可育个体、密度依赖）；
//   5) 猎杀按"取用顺序"抽人——先壮年青年（繁殖核心），重猎后只剩老幼 → 年龄断层；
//   6) 断层派生：可育=0 → structureBroken、status=dwindling（即便还有头数也续不下去）；
//   7) 清空 → 灭绝（gone、goneAt、广播队列 herd_extinct）；
//   8) 持久化：save 后重载模块，年龄结构恢复。
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
// 固定 Math.random=0.5，使老化/出生/死亡的小数累加器确定性可复现。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const REAL_RANDOM = Math.random;
Math.random = () => 0.5;   // vari = 0.7 + 0.5*0.6 = 1.0；老化/死亡按概率均不触发，只剩确定性累加

const world = require(path.join(PROJ, 'world'));
const fauna = require(path.join(PROJ, 'fauna'));
world.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }
const MONTH = 30 * 24 * 3600 * 1000;

const H = fauna.state.herds.find(h => h.kind === 'mammoth');
assert(!!H, '世界存在猛犸象群');
assert(H.count === 12, '猛犸默认种群数 = 12');
assert(H.capacity === 12, '承载力 K = 12（地图≈9.9km² × ≈1.2头/km²）');
assert(H.status === 'stable', '默认状态 = stable');

// ===== 2) 稳定年龄分布 =====
assert(H.ages.calf === 2 && H.ages.juvenile === 2 && H.ages.adolescent === 2 && H.ages.adult === 4 && H.ages.elder === 2,
  `年龄结构 = 幼${H.ages.calf}/少${H.ages.juvenile}/青${H.ages.adolescent}/成${H.ages.adult}/老${H.ages.elder}（稳定分布）`);
assert(fauna.breedersOf(H) === 6, `可育个体（青年+成年）= ${fauna.breedersOf(H)}`);

// ===== 3) 满载快进两年：不超承载力 =====
H.count = 12; H.ages = fauna.initAges(12); H.accum = {}; H.status = 'stable'; H.goneAt = 0; H.stressedUntil = 0;
H.lifeCheckedAt = new Date(2026, 0, 1).getTime();
fauna.tickLifecycle(H, H.lifeCheckedAt + 24 * MONTH);
assert(H.count === 12, `满载(K=12)快进两年：种群仍为 ${H.count}（密度封顶，不出生）`);

// ===== 4) 低于承载力快进两年：回升 =====
H.count = 6; H.ages = fauna.initAges(6); H.accum = {}; H.status = 'stable'; H.goneAt = 0; H.stressedUntil = 0;
H.lifeCheckedAt = new Date(2026, 0, 1).getTime();
const lowBefore = H.count;
fauna.tickLifecycle(H, H.lifeCheckedAt + 24 * MONTH);
assert(H.count > lowBefore, `低于承载力(6)快进两年：种群回升至 ${H.count}（可育个体繁殖）`);
assert(H.count <= H.capacity, `回升不超过承载力（${H.count} ≤ ${H.capacity}）`);

// ===== 5) 猎杀按取用顺序抽人（先壮年青年） =====
H.count = 12; H.ages = fauna.initAges(12); H.accum = {}; H.status = 'stable'; H.goneAt = 0;
fauna.onHerdLoss(H.id, 2);
assert(H.ages.adult === 2, `猎杀 2 头：壮年象由 4 减至 ${H.ages.adult}（先取壮年）`);
assert(H.ages.adolescent === 2, '猎杀 2 头：青年象未被动到（取用顺序）');
assert(H.count === 10, `猎杀 2 头：种群 12→${H.count}`);

// ===== 6) 抽空繁殖核心 → 年龄断层 =====
fauna.onHerdLoss(H.id, 4);
assert(fauna.breedersOf(H) === 0, `再猎 4 头：壮年+青年被抽空，可育个体 = ${fauna.breedersOf(H)}`);
assert(fauna.structureBroken(H) === true, '年龄断层：可育=0 但仍有头数 → structureBroken');
assert(H.status === 'dwindling', `断层后状态 = ${H.status}（即便还有头数也续不下去）`);
assert(H.count === 6, `断层后剩余 ${H.count} 头（只剩老象与幼崽）`);

// ===== 7) 清空 → 灭绝 + 广播 =====
fauna.drainNotices();   // 清空历史队列
fauna.onHerdLoss(H.id, 10);
assert(H.count === 0, `再猎 10 头：种群归零（${H.count}）`);
assert(H.status === 'gone', '种群归零 → status gone（灭绝）');
assert(H.goneAt > 0, '灭绝 → goneAt 已记录时间戳');
assert(fauna.drainNotices().some(n => n.type === 'herd_extinct'), '灭绝事件进入广播队列（herd_extinct）');

// ===== 8) 持久化：年龄结构随存档恢复 =====
H.count = 7; H.ages = { calf: 1, juvenile: 2, adolescent: 1, adult: 2, elder: 1 }; H.accum = {};
H.status = 'stressed'; H.goneAt = 0;
fauna.save();
delete require.cache[require.resolve(path.join(PROJ, 'fauna'))];
const fauna2 = require(path.join(PROJ, 'fauna'));
fauna2.init();
const Hr = fauna2.state.herds.find(h => h.kind === 'mammoth');
assert(Hr && Hr.ages && Hr.ages.adult === 2 && Hr.ages.calf === 1 && Hr.ages.elder === 1,
  `重启后年龄结构由存档恢复（成${Hr && Hr.ages ? Hr.ages.adult : '?'}/幼${Hr && Hr.ages ? Hr.ages.calf : '?'}/老${Hr && Hr.ages ? Hr.ages.elder : '?'}）`);
assert(Hr && Hr.count === 7, `重启后种群数恢复为 ${Hr ? Hr.count : '?'}`);

Math.random = REAL_RANDOM;
if (process.exitCode) { console.log('\nHERD LIFECYCLE VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nHERD LIFECYCLE VERIFY: ALL OK ✅');
