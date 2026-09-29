'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _qFs = require('fs');
const _qOs = require('os');
const _qPath = require('path');
const SANDBOX = _qFs.mkdtempSync(_qPath.join(_qOs.tmpdir(), 'mud-qq-midarc-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _qFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_qq_neuron_midarc_feed.js —— QQ 弧中段补全：C2 派生信号接线护栏
// ---------------------------------------------------------------------------
// 【它防的是什么】2026-09-26 中段弧补全里，6 个「无人喂」dendrite 键（prey_density /
//   herd_fitness / birth_rate_current / scavenger_attract / predator_near /
//   corpse_exposed）从 fauna/ecology/carcass 实时派生接进 worldTick 的 feeder。
//   这批派生是热路径新逻辑，最容易「写了没接对 feeder / 接了又被重构误删」——
//   届时全部断言照样绿、神经元静默失联。本文件用 tools/qq_neuron_wiring_audit.js
//   同一套扫描逻辑把它们钉死：
//     ① 整个弧的「喂线缺键」计数必须 = 0（C1 错位 + C2 无人喂 全清零）；
//     ② 6 个 C2 键逐一确认落在它们该去的 feeder（global / herd / player）；
//     ③ 白名单外的回归：一旦有新的弧 kind 出现喂线缺口，立即报红。
// 反向验证：把 worldTick 里任一处 D.PREY_DENSITY 喂线注掉 ⇒ ① 与 ② 红。
const audit = require('../../tools/qq_neuron_wiring_audit');
const { SCHEMES, FED, ARC_KINDS, feederOf } = audit;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

// ======================================================================
section('1. 弧级喂线缺口 = 0（C1 错位 + C2 无人喂 全清零）');
// ======================================================================
{
  let missKinds = 0;
  for (const kind of ARC_KINDS) {
    const scheme = SCHEMES[kind] || {};
    const need = new Set([...Object.keys(scheme.weights || {}), ...Object.keys(scheme.gates || {})]);
    if (!need.size) continue;
    const feeder = feederOf(kind, scheme);
    const miss = [...need].filter(k => !FED[feeder].has(k));
    if (miss.length) { missKinds++; console.log(`    ✗ ${kind}（${feeder}）缺喂：${miss.join(', ')}`); }
  }
  ok('整个弧无人喂 / 喂线错位计数 = 0', missKinds === 0, `仍有 ${missKinds} 个弧 kind 缺喂`);
}

// ======================================================================
section('2. 6 个 C2 派生键落到正确 feeder');
// ======================================================================
// 依据：schemes.js 的 scope + 审计 feederOf 的判定（herd 继承 global 超集，player 不继承）。
const expect = {
  prey_density:          ['getGlobalSignals'],                                   // 也走 getHerdSignals（继承）
  herd_fitness:          ['getGlobalSignals', 'getPlayerSignals'],               // player 级 selective_hunt_hint 需就近群
  birth_rate_current:    ['getGlobalSignals'],                                   // 也走 getHerdSignals（继承）
  scavenger_attract:     ['getGlobalSignals'],
  predator_near:         ['getHerdSignals'],                                     // 仅 herd 级 prey_flight_stress 用
  corpse_exposed:        ['getGlobalSignals', 'getPlayerSignals'],               // player 级 corpse_hygiene 需身边
};
for (const [key, feeders] of Object.entries(expect)) {
  for (const f of feeders) {
    ok(`${key} 已落在 ${f}`, FED[f].has(key));
  }
}

// ======================================================================
section('3. 喂线键总数 sanity（派生接入后不应凭空消失）');
// ======================================================================
{
  const total = [...FED.getGlobalSignals, ...FED.getPlayerSignals, ...FED.getHerdSignals]
    .filter((v, i, a) => a.indexOf(v) === i).length;
  ok('去重喂线键数 ≥ 40（基线约 39，C2 后 +6 派生键）', total >= 40, `实际 ${total}`);
}

// ======================================================================
section('结果');
// ======================================================================
console.log(`\n通过 ${pass} · 失败 ${fail}`);
if (fail > 0) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: ALL OK · 中段弧 6 个 C2 派生键全部接通');
