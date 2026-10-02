'use strict';
// _verify_flush_bench.js —— P4 flush 成本压测（docs/00-定档与spec/P4）
// ===================================================================
// 【用途】合成 N 个"像真的"玩家，跑 R 轮 flushAllState，输出 p50/p95/max + 逐步拆解。
//   目标：先拿到实测数字，再决定要不要动代码——"别猜，先测"。
//
// 【隔离】MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
//   ⚠️ 测错存储介质等于没测——本脚本默认跑在本地；要测目标环境，
//      把 MUD_DATA_DIR 指向持久卷路径后再跑。
//
// 【合成玩家必须"像真的"】：inventory 有货、marks 有坐标、craftState 有进度、
//   记事簿有条目——测空档得到的数字乐观得毫无意义。
//
// 【用法】node server/_verify/_verify_flush_bench.js [players] [rounds]
//   默认 players=50, rounds=3
//   例：node _verify_flush_bench.js 100 3

// —— 隔离沙箱（必须在 require 任何业务模块之前设定）——
const _bFs = require('fs');
const _bOs = require('os');
const _bPath = require('path');
const _bSandbox = _bFs.mkdtempSync(_bPath.join(_bOs.tmpdir(), 'mud-flush-bench-'));
process.env.MUD_DATA_DIR = _bSandbox;
process.on('exit', () => { try { _bFs.rmSync(_bSandbox, { recursive: true, force: true }); } catch {} });

// —— 命令行参数 ——
const PLAYERS = Math.max(1, parseInt(process.argv[2] || '50', 10));
const ROUNDS = Math.max(1, parseInt(process.argv[3] || '3', 10));

console.log('╔══════════════════════════════════════════════════════════╗');
console.log('║  P4 flush 成本压测                                        ║');
console.log(`║  玩家数: ${PLAYERS}  轮次: ${ROUNDS}                              ║`);
console.log(`║  沙箱: ${_bSandbox}`);
console.log('╚══════════════════════════════════════════════════════════╝');

// —— 假时钟：避免 time-based decay 干扰 ——
let _fakeNow = 1_700_000_000_000;
const _realNow = Date.now;
Date.now = () => _fakeNow;

const path = require('path');
const PROJ = path.join(__dirname, '..');

// —— 启动 world（world.init() 会初始化各模块）——
const world = require(path.join(PROJ, 'world'));
world.init();
const state = world.state;

// —— 引入各持久化模块 ——
const fauna = require(path.join(PROJ, 'fauna'));
const carcass = require(path.join(PROJ, 'carcass'));
const larder = require(path.join(PROJ, 'larder'));
const smoke = require(path.join(PROJ, 'smoke'));
const traps = require(path.join(PROJ, 'traps'));
const transport = require(path.join(PROJ, 'transport'));
const haul = require(path.join(PROJ, 'haul'));
const defense = require(path.join(PROJ, 'defense'));
const identities = require(path.join(PROJ, 'identities'));
const notebook = require(path.join(PROJ, 'notebook'));
const knowledge = require(path.join(PROJ, 'knowledge'));
const civilization = require(path.join(PROJ, 'civilization'));
const eraAdvance = require(path.join(PROJ, 'eraAdvance'));
const ecology = require(path.join(PROJ, 'ecology'));
const neuron = require(path.join(PROJ, 'neuron'));
const naming = require(path.join(PROJ, 'naming'));
const nameSemantics = require(path.join(PROJ, 'nameSemantics'));
const lut = require(path.join(PROJ, 'lut'));
const audit = require(path.join(PROJ, 'audit'));

// ============ 合成"像真的"玩家 ============
// 确保玩家存档有实际体积——否则测的是空气

const _ITEMS = [
  { type: 'berry', qty: 8 }, { type: 'meat', qty: 5 }, { type: 'dried_meat', qty: 3 },
  { type: 'rope', qty: 2 }, { type: 'bark', qty: 4 }, { type: 'pebble', qty: 6 },
  { type: 'flint', qty: 3 }, { type: 'wood', qty: 12 }, { type: 'fat', qty: 2 },
  { type: 'sinew', qty: 1 }
];

function createFakePlayer(idx) {
  const r = world.enterWorld({ name: `测${idx}`, role: 'member' });
  const p = state.players.get(r.player.id);
  if (!p) return null;

  // 1. inventory —— 给点货
  p.inventory = _ITEMS.map(it => ({
    type: it.type, qty: it.qty,
    addedAt: _fakeNow - Math.floor(Math.random() * 86400000)
  }));

  // 2. materials —— 也给点
  p.materials = { pebble: 3, flint: 2, wood: 8, rope: 1, bark: 2, fat: 1, sinew: 1 };

  // 3. marks —— 1-5 个地标
  const markCount = 1 + Math.floor(Math.random() * 5);
  p.marks = [];
  for (let i = 0; i < markCount; i++) {
    p.marks.push({
      id: `m_${idx}_${i}`,
      type: ['spring', 'fruit', 'beast'][i % 3],
      x: Math.random() * 2000, y: Math.random() * 1500,
      label: `地标${idx}-${i}`,
      addedAt: _fakeNow - Math.floor(Math.random() * 7 * 86400000)
    });
  }

  // 4. craftState —— 有一两个打制进度
  p.craftState = {
    stone_flake: { madeCount: 2, lastMadeAt: _fakeNow - 3600000 },
    stone_ball: { madeCount: 1, lastMadeAt: _fakeNow - 7200000 },
    bark_fiber: { madeCount: 3, lastMadeAt: _fakeNow - 1800000 }
  };
  p.marksN = p.marks.length;

  // 5. notebook —— 几条记事
  // notebook 存储在 state.notebook / _bc_ensureNotebook
  if (!state.notebook) state.notebook = {};
  state.notebook[p.id] = [
    { text: '发现一处野果林，坐标大概在西北方向', ts: _fakeNow - 86400000 },
    { text: '昨天在河边看到象群脚印', ts: _fakeNow - 3600000 },
    { text: '石斧崩了刃，需要重磨', ts: _fakeNow - 1800000 }
  ];

  // 6. fireTask —— 有的在拢柴
  if (idx % 3 === 0) {
    p.fireTask = { woodTarget: 15, woodHave: 8, startedAt: _fakeNow - 3600000 };
  }

  world.savePlayer(p);  // 先存一次建立存档

  return p;
}

console.log(`\n— 创建 ${PLAYERS} 个合成玩家 —`);
const _players = [];
for (let i = 0; i < PLAYERS; i++) {
  const p = createFakePlayer(i);
  if (p) _players.push(p);
}
console.log(`  创建完成：${_players.length} 个玩家`);

// ============ flush 步骤定义（和 index.js flushAllState 一致）============
// 我们直接调各模块 save，绕开 index.js 的服务器启动
const _STEPS = [
  ['角色', () => { for (const p of state.players.values()) world.savePlayer(p); }],
  ['全局资源', () => world.saveResources()],
  ['已完成洞', () => world.saveCompletedShelters()],
  ['兽群', () => fauna.save()],
  ['被困个体', () => fauna.saveTrapped()],
  ['尸体', () => carcass.save()],
  ['储藏点', () => larder.save()],
  ['火塘/熏沟', () => smoke.save()],
  ['共享陷阱', () => traps.save()],
  ['拖架', () => transport.save()],
  ['石球堆', () => haul.save()],
  ['营地防御', () => defense.save()],
  ['身份层', () => identities.save()],
  ['玩家记事簿', () => notebook.save()],
  ['统一知识层', () => knowledge.save()],
  ['文明阶段', () => civilization.save()],
  ['纪元推进评估', () => eraAdvance.save()],
  ['全局生态', () => ecology.save()],
  ['神经元', () => neuron.save()],
  ['称呼语义样本', () => { naming.save(); nameSemantics.save(); }],
  ['离散度查表', () => lut.save()],
  ['指令审计', () => audit.flush()]
];

// ============ 跑压测 ============
// 每轮：逐步计时 → 汇总输出

function runFlushRound() {
  const stepTimings = _STEPS.map(() => 0);
  const failed = [];
  const t0 = _realNow();

  for (let i = 0; i < _STEPS.length; i++) {
    const [name, fn] = _STEPS[i];
    const st = _realNow();
    try { fn(); } catch (e) { failed.push(`${name}(${e.message})`); }
    stepTimings[i] = _realNow() - st;
  }

  const total = _realNow() - t0;
  return { total, stepTimings, failed };
}

// 预热 1 轮（JIT / fsync cache 热身）
console.log('\n— 预热 1 轮 —');
runFlushRound();

console.log(`\n— 正式压测 ${ROUNDS} 轮 —`);
const rounds = [];
for (let r = 0; r < ROUNDS; r++) {
  _fakeNow += 60000;  // 时间推移，模拟真实场景
  const res = runFlushRound();
  rounds.push(res);
  console.log(`  第 ${r + 1} 轮：总计 ${res.total}ms`);
}

// ============ 输出统计 ============
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.floor(sorted.length * p);
  return sorted[Math.min(idx, sorted.length - 1)];
}

// 每轮总计
const totals = rounds.map(r => r.total).sort((a, b) => a - b);
const p50 = percentile(totals, 0.50);
const p95 = percentile(totals, 0.95);
const max = totals[totals.length - 1];
const min = totals[0];

console.log('\n══════════════════════════════════════════════════════════');
console.log('  flushAllState 总计耗时分布（ms）');
console.log('══════════════════════════════════════════════════════════');
console.log(`  玩家数: ${PLAYERS}  轮次: ${ROUNDS}`);
console.log(`  min:  ${min}ms`);
console.log(`  p50:  ${p50}ms`);
console.log(`  p95:  ${p95}ms`);
console.log(`  max:  ${max}ms`);

// 逐步拆解（跨轮平均）
console.log('\n══════════════════════════════════════════════════════════');
console.log('  逐步拆解（跨轮平均，≥1ms 才列）');
console.log('══════════════════════════════════════════════════════════');

const stepNames = _STEPS.map(s => s[0]);
const stepAvg = stepNames.map((name, i) => {
  const vals = rounds.map(r => r.stepTimings[i]).sort((a, b) => a - b);
  const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
  return { name, avg, p95: percentile(vals, 0.95), max: vals[vals.length - 1], min: vals[0] };
});

stepAvg.sort((a, b) => b.avg - a.avg);
for (const s of stepAvg) {
  if (s.avg >= 1) {
    console.log(`  ${s.name.padEnd(12)}  avg=${s.avg.toFixed(1).padStart(6)}ms  p95=${s.p95.toString().padStart(5)}ms  max=${s.max}ms`);
  }
}

// 总玩家 vs 单玩家平均值
const perPlayerAvg = p50 / PLAYERS;
console.log(`\n  p50 / 玩家数 ≈ ${perPlayerAvg.toFixed(2)}ms/玩家`);

// ============ 判据提示 ============
console.log('\n══════════════════════════════════════════════════════════');
console.log('  P4 判据（docs/00-定档与spec/P4 §3.4）');
console.log('══════════════════════════════════════════════════════════');
let verdict;
if (p95 < 200) verdict = '✅ p95 < 200ms → 不用动，归档继续盯日志';
else if (p95 <= 1000) verdict = '⚠️  p95 在 200ms~1s → 观察；准备异步化/错峰方案';
else verdict = '⛔  p95 > 1s → 必须改！会真的卡住事件循环';
if (max > 3000) verdict += '（max > 3s 尖峰）';
console.log(`  ${verdict}`);

if (rounds.some(r => r.failed.length)) {
  console.log('\n  ⚠️  有模块保存失败：');
  for (const r of rounds) for (const f of r.failed) console.log(`    ${f}`);
}

console.log(`\n  沙箱已清理：${_bSandbox}`);
console.log('  提示：生产环境跑时，把 MUD_DATA_DIR 指向目标持久卷路径。');
console.log('══════════════════════════════════════════════════════════\n');
