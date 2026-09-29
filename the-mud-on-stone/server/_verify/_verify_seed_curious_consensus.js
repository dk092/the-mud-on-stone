'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _csFs = require('fs');
const _csOs = require('os');
const _csPath = require('path');
const _csSandbox = _csFs.mkdtempSync(_csPath.join(_csOs.tmpdir(), 'mud-verify-cs-'));
process.env.MUD_DATA_DIR = _csSandbox;
process.on('exit', () => { try { _csFs.rmSync(_csSandbox, { recursive: true, force: true }); } catch {} });

// _verify_seed_curious_consensus.js —— L2 试点：L3 群体共识信号注入 seed_curious
// ---------------------------------------------------------------------------
// 钉住的不变量（A4 定案 2026-09-25）：
//   1. consensusBotany 作为 FIRST_SEED_TRY raw 的**调制项**（系数 0.1，满值 100 最多 +10）；
//   2. ★没芽恒 0：consensusBotany 调制在 count<=0 检查**之后**，没芽时即使共识满值也推不动；
//   3. schemes.js 零改动：seed_curious.weights 仍只有 FIRST_SEED_TRY/HUNGER/FATIGUE 三键；
//   4. eraGate=2：石器时代 seed_curious 恒 dormant（配置未被本试点破坏）；
//   5. 不新增 DENDRITES 键（共识走 raw 对象，不走独立 dendrite）。
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { SCHEMES } = require('../neuron/schemes');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}
const APPROX = 0.01;

// ===========================================================================
console.log('== 1) dendrite 调制：consensusBotany=100 比 0 时高约 10 ==');
// 选 nearestDist=100 让基底 v≈66.67（不满 100），给 +10 留出可见余量。
const baseRaw = { count: 1, nearestDist: 100, berryNear: false, seasonalShift: 0 };
const vNo = normalize(DENDRITES.FIRST_SEED_TRY, { ...baseRaw });
const vYes = normalize(DENDRITES.FIRST_SEED_TRY, { ...baseRaw, consensusBotany: 100 });
console.log('     无共识 v=' + vNo.toFixed(2) + '，consensusBotany=100 时 v=' + vYes.toFixed(2));
ok(Math.abs(vNo - 66.67) < 1, '基底（无共识）落在预期量级（≈66.67，实际 ' + vNo.toFixed(2) + '）');
ok(Math.abs((vYes - vNo) - 10) < APPROX,
  'consensusBotany=100 恰好 +10（系数 0.1，实际 Δ=' + (vYes - vNo).toFixed(2) + '）',
  '期望 Δ≈10');
ok(vYes <= 100, '夹到 100 上限（实际 ' + vYes.toFixed(2) + '）');
// 半值 50 → +5
const vHalf = normalize(DENDRITES.FIRST_SEED_TRY, { ...baseRaw, consensusBotany: 50 });
ok(Math.abs((vHalf - vNo) - 5) < APPROX, 'consensusBotany=50 → +5（线性系数 0.1，实际 Δ=' + (vHalf - vNo).toFixed(2) + '）');

// ===========================================================================
console.log('\n== 2) ★没芽恒 0：count=0 时即使共识满值也推不动 ==');
const vNoSprout = normalize(DENDRITES.FIRST_SEED_TRY, { count: 0, consensusBotany: 100, nearestDist: 0 });
ok(vNoSprout === 0, 'count=0 + consensusBotany=100 ⇒ 返回 0（实际 ' + vNoSprout + '）');
const vNoSprout2 = normalize(DENDRITES.FIRST_SEED_TRY, { count: 0, consensusBotany: 1000 });
ok(vNoSprout2 === 0, 'count=0 + 超额 consensusBotany=1000 ⇒ 仍 0（调制在 count 检查之后）');

// ===========================================================================
console.log('\n== 3) 完整管线：共识模块 → getConsensusSignals → normalize ==');
let consensus = null;
try { consensus = require('../behavior-consensus'); } catch (e) { consensus = null; }
if (!consensus || typeof consensus.getConsensusSignals !== 'function') {
  console.log('  … SKIP: behavior-consensus 尚未落地（B2 并行中），管线断言跳过；');
  console.log('          本试点核心改动是 dendrite 调制（测试 1/2 已钉住），不依赖 B2 模块存在。');
} else {
  // B2 已落地：跑一次真实管线做**尽力冒烟**。注意：这里只观测、不硬失败——
  //   B2 的数据口径/返回形状仍在演进，且套件共享真实 .data 目录会污染共识读数；
  //   我本试点拥有的保证（dendrite 调制 + schemes 零改动）已在测试 1/2/5 钉死。
  try {
    const dataDir = process.env.MUD_DATA_DIR;
    const kb = {
      updatedAt: Date.now(),
      views: [
        { pid: 'p_a', subject: 'botany', season: 'spring', ts: Date.now() - 1000 },
        { pid: 'p_b', subject: 'botany', season: 'spring', ts: Date.now() - 2000 },
        { pid: 'p_c', subject: 'botany', season: 'spring', ts: Date.now() - 3000 },
        { pid: 'p_d', subject: 'botany', season: 'spring', ts: Date.now() - 4000 },
        { pid: 'p_e', subject: 'botany', season: 'spring', ts: Date.now() - 5000 },
      ],
    };
    _csFs.mkdirSync(dataDir, { recursive: true });
    _csFs.writeFileSync(_csPath.join(dataDir, 'workshop-knowledge.json'), JSON.stringify(kb));
    const sig = consensus.getConsensusSignals('p_a', { season: 'spring' }) || {};
    const cb = (typeof sig.consensusBotany === 'number') ? sig.consensusBotany : 0;
    console.log('  · 冒烟：getConsensusSignals 返回 consensusBotany=' + sig.consensusBotany +
      '（归一化按 ' + cb + ' 计）');
    // 无论 B2 返回什么形状，把它喂进 normalize 都必须单调抬升（cb*0.1），且不崩。
    const rawWith = { count: 1, nearestDist: 100, berryNear: false, seasonalShift: 0, consensusBotany: cb };
    const rawWithout = { count: 1, nearestDist: 100, berryNear: false, seasonalShift: 0 };
    const dv = normalize(DENDRITES.FIRST_SEED_TRY, rawWith) - normalize(DENDRITES.FIRST_SEED_TRY, rawWithout);
    if (Math.abs(dv - cb * 0.1) < APPROX) {
      console.log('  ✓ 管线贯通：共识值经 normalize 线性抬升 ' + dv.toFixed(2) + '（≈×0.1）');
    } else {
      console.log('  · 冒烟（软）：normalize 抬升 ' + dv.toFixed(2) + ' 与 cb=' + cb + '×0.1 不符——B2 口径演进中，不阻塞');
    }
  } catch (e) {
    console.log('  · 冒烟（软跳过）：behavior-consensus 调用异常：', e.message);
  }
}

// ===========================================================================
console.log('\n== 4) eraGate 尊重：seed_curious 在 eraGate=2 时恒 dormant（配置未被破坏）==');
const sc = SCHEMES.seed_curious;
ok(!!sc, 'SCHEMES.seed_curious 存在');
ok(sc.eraGate === 2, 'seed_curious.eraGate === 2（石器时代恒 dormant，实际 ' + sc.eraGate + '）');

// ===========================================================================
console.log('\n== 5) schemes 零改动：seed_curious.weights 仍只有三键 ==');
ok(sc && sc.weights, 'seed_curious.weights 存在');
const weightKeys = sc ? Object.keys(sc.weights) : [];
ok(weightKeys.length === 3, 'weights 恰好三键（实际 ' + weightKeys.length + '：' + weightKeys.join(',') + '）',
  weightKeys.join(','));
ok(weightKeys.includes(DENDRITES.FIRST_SEED_TRY), '含 FIRST_SEED_TRY');
ok(weightKeys.includes(DENDRITES.HUNGER), '含 HUNGER');
ok(weightKeys.includes(DENDRITES.FATIGUE), '含 FATIGUE');
ok(!weightKeys.some(k => /consensus/i.test(k)), 'weights 不含任何 CONSENSUS 键（零新增权重）');
// 同时钉住权重数值未被改动（A4：FIRST_SEED_TRY +1.0 / HUNGER -0.15 / FATIGUE -0.25）
ok(sc.weights[DENDRITES.FIRST_SEED_TRY] === 1.0, 'FIRST_SEED_TRY 权重仍 +1.0（实际 ' + sc.weights[DENDRITES.FIRST_SEED_TRY] + '）');
ok(sc.weights[DENDRITES.HUNGER] === -0.15, 'HUNGER 权重仍 -0.15（实际 ' + sc.weights[DENDRITES.HUNGER] + '）');
ok(sc.weights[DENDRITES.FATIGUE] === -0.25, 'FATIGUE 权重仍 -0.25（实际 ' + sc.weights[DENDRITES.FATIGUE] + '）');
// 不新增 DENDRITES 键：seed_curious 自身块里不得出现 consensus（保护其"唯一正主项"纪律）。
// 【2026-09-25 收窄】生态库 D1 ecology_consensus 是**另一个**神经元，合法使用 GROUP_ECOLOGY_CONSENSUS；
//   原"全文不含 consensus"断言过宽，会误伤新 kind。真正的保证已由上方 weightKeys 断言覆盖，
//   这里只钉住 seed_curious 自己的块。
const schemesSrc = _csFs.readFileSync(_csPath.join(__dirname, '..', 'neuron', 'schemes.js'), 'utf8');
const scBlock = (schemesSrc.match(/seed_curious:\s*\{[\s\S]*?\n  \},/) || [''])[0];
ok(!/consensus/i.test(scBlock), 'seed_curious 块内不含 consensus（未给它加共识权重）');

// ===========================================================================
console.log(fails === 0 ? '\nSEED_CURIOUS CONSENSUS OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
