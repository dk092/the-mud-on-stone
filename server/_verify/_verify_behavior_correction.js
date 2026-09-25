'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _bcFs = require('fs');
const _bcOs = require('os');
const _bcPath = require('path');
const _bcSandbox = _bcFs.mkdtempSync(_bcPath.join(_bcOs.tmpdir(), 'mud-verify-bc-'));
process.env.MUD_DATA_DIR = _bcSandbox;
process.on('exit', () => { try { _bcFs.rmSync(_bcSandbox, { recursive: true, force: true }); } catch {} });

// _verify_behavior_correction.js - L4 知识校正层验证
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. EVIDENCE_TIERS / TIER_WEIGHT 正确，且 inferred 权重最高（作者主权）；
//   2. C1 markAligned 写日志，readCorrectionLog 能读到，字段完整；
//   3. C2 markDeviation 写日志，deviationDirection 为 above/below；
//   4. C3 checkEraGate 复用 CONFIG.eraUnlocked：stage=1 时 eraGate=1 解锁、eraGate=2 锁；
//      eraGate 为 null/undefined 时恒 true（无门禁）；
//   5. 滚动窗口 5000：写入 5001 条后只剩 5000；
//   6. ★铁律：markAligned/markDeviation 是只读校正日志——不 import neuron、不写权重；
//   7. 日志结构 {version:1, updatedAt, entries:[...]}，走 store.writeJsonAtomic 落盘。
const fs = require('fs');
const CONFIG = require('../config');
const correction = require('../behavior-correction');

const FILE = correction._internals._filePath;
const CAP = correction.CAP;

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// ===========================================================================
console.log('== 1) 证据三档枚举与权重（inferred 最高权威）==');
ok(correction.EVIDENCE_TIERS.DIRECT === 'direct'
  && correction.EVIDENCE_TIERS.SUPPORTED === 'supported'
  && correction.EVIDENCE_TIERS.INFERRED === 'inferred',
  'EVIDENCE_TIERS 三键就位：' + JSON.stringify(correction.EVIDENCE_TIERS));
ok(correction.TIER_WEIGHT.direct === 1.0
  && correction.TIER_WEIGHT.supported === 0.6
  && correction.TIER_WEIGHT.inferred === 1.2,
  'TIER_WEIGHT = {direct:1.0, supported:0.6, inferred:1.2}');
ok(correction.TIER_WEIGHT.inferred > correction.TIER_WEIGHT.direct
  && correction.TIER_WEIGHT.inferred > correction.TIER_WEIGHT.supported,
  '★inferred 权重最高（作者主权：' + correction.TIER_WEIGHT.inferred + ' > '
    + correction.TIER_WEIGHT.direct + ' / ' + correction.TIER_WEIGHT.supported + '）');

// ===========================================================================
console.log('\n== 2) C1 markAligned：写日志 + 字段完整 ==');
correction._internals._reset();
const r1 = correction.markAligned('p_alice', 'botany', 'knowledge_view', 'inferred');
ok(r1 && r1.ok === true, 'markAligned 返回 {ok:true}');
// evidenceTier 缺省应为 inferred
correction.markAligned('p_bob', 'physics', 'knowledge_view');

const log = correction.readCorrectionLog();
ok(log.version === 1 && Array.isArray(log.entries), 'readCorrectionLog 返回 {version:1, entries:[...]}');
ok(typeof log.updatedAt === 'number' && log.updatedAt > 0, 'updatedAt 为时间戳');
ok(log.entries.length === 2, '写入两条 aligned，entries=' + log.entries.length);

const a0 = log.entries[0];
ok(typeof a0.ts === 'number' && a0.type === 'aligned', 'entry.type=aligned 且 ts 为时间戳');
ok(a0.playerId === 'p_alice' && a0.subjectId === 'botany' && a0.action === 'knowledge_view',
  'C1 字段 {playerId,subjectId,action} 就位：' + JSON.stringify({ p: a0.playerId, s: a0.subjectId, a: a0.action }));
ok(a0.evidenceTier === 'inferred', '显式 evidenceTier=inferred');
ok(a0.deviationDirection === undefined && a0.consensusRate === undefined && a0.knowledgeBaseline === undefined,
  'aligned 记录不带 deviation/共识率/基线字段（结构干净）');

const a1 = log.entries[1];
ok(a1.evidenceTier === 'inferred', 'evidenceTier 缺省兜底为 inferred（实际：' + a1.evidenceTier + '）');

// 落盘文件确认
ok(fs.existsSync(FILE), '校正日志已落盘：' + _bcPath.basename(FILE));
const onDisk = JSON.parse(fs.readFileSync(FILE, 'utf8'));
ok(onDisk.entries.length === 2 && onDisk.entries[0].type === 'aligned', '落盘文件内容与内存态一致');

// ===========================================================================
console.log('\n== 3) C2 markDeviation：写日志 + deviationDirection 正确 ==');
correction.markDeviation('observe_sprout', { season: 'spring', terrain: 'river-meadow' },
  0.21, 0.6, 'inferred', 'below');
correction.markDeviation('observe_sprout', { season: 'spring' },
  0.85, 0.6, 'direct', 'above');

const devLog = correction.readCorrectionLog();
ok(devLog.entries.length === 4, '追加两条 deviation，entries=' + devLog.entries.length);
const d0 = devLog.entries[2];
ok(d0.type === 'deviation', 'entry.type=deviation');
ok(d0.deviationDirection === 'below', 'deviationDirection=below（共识 0.21 < 基线 0.6）');
ok(d0.consensusRate === 0.21 && d0.knowledgeBaseline === 0.6 && d0.evidenceTier === 'inferred',
  'C2 字段 {consensusRate, knowledgeBaseline, evidenceTier} 就位');
ok(d0.context && d0.context.season === 'spring' && d0.context.terrain === 'river-meadow',
  'context 情境指纹透传：' + JSON.stringify(d0.context));
ok(d0.playerId === undefined && d0.subjectId === undefined,
  'deviation 是群体信号，不带 playerId/subjectId');

const d1 = devLog.entries[3];
ok(d1.deviationDirection === 'above' && d1.evidenceTier === 'direct',
  '第二条 deviation direction=above, tier=direct（' + d1.deviationDirection + '/' + d1.evidenceTier + '）');

// ===========================================================================
console.log('\n== 4) C3 checkEraGate：复用 CONFIG.eraUnlocked（stage=' + CONFIG.config.civilization.stage + '）==');
ok(CONFIG.config.civilization.stage === 1, '前置：当前 civilization.stage=1（石器时代）');
ok(correction.checkEraGate(1) === true, 'eraGate=1 在 stage=1 已解锁 → true');
ok(correction.checkEraGate(2) === false, 'eraGate=2（seed_curious/前农耕）在 stage=1 未解锁 → false');
ok(correction.checkEraGate(null) === true, 'eraGate=null → 无门禁，恒 true');
ok(correction.checkEraGate(undefined) === true, 'eraGate=undefined → 无门禁，恒 true');
// 与底层 CONFIG.eraUnlocked 行为一致（零新代码）
ok(correction.checkEraGate(3) === CONFIG.eraUnlocked(3),
  'eraGate=3 与 CONFIG.eraUnlocked 行为一致（false）');

// ===========================================================================
console.log('\n== 5) 滚动窗口：写入 5001 条后只剩 5000 ==');
correction._internals._reset();
for (let i = 0; i < CAP + 1; i++) {
  correction.markDeviation('stress_' + (i % 2), null, i / 100, 0.5, 'supported', i % 2 === 0 ? 'above' : 'below');
}
const rolled = correction.readCorrectionLog();
ok(rolled.entries.length === CAP, '写入 ' + (CAP + 1) + ' 条后只剩 ' + CAP + ' 条（实际：' + rolled.entries.length + '）');
ok(rolled.entries[0].action === 'stress_1', '最旧的那条被顶掉（首条 action=' + rolled.entries[0].action + '）');
ok(rolled.entries[rolled.entries.length - 1].action === 'stress_0', '最新一条保留在末尾');
const onDiskRolled = JSON.parse(fs.readFileSync(FILE, 'utf8'));
ok(onDiskRolled.entries.length === CAP, '落盘文件里也是 ' + CAP + ' 条（slice 已写进盘）');

// ===========================================================================
console.log('\n== 6) ★铁律：校正只写日志，不碰神经元权重（只读校正日志）==');
// 6a) 模块源码不得 require neuron、不得出现任何权重写入调用
const src = fs.readFileSync(_bcPath.join(__dirname, '..', 'behavior-correction.js'), 'utf8');
ok(!/require\s*\(\s*['"]\.\/neuron/.test(src), '源码不 require ./neuron（不反向依赖神经元引擎）');
ok(!/writeWeight|setWeight|updateWeight|adjustWeight|dendrite.*weight|membrane\s*=/.test(src),
  '源码不出现任何权重/膜电位写入调用（在线不改神经元状态）');
// 6b) require 本模块前后，neuron 相关模块不应被拉进 require 缓存
const neuronKeysBefore = Object.keys(require.cache).filter(k => k.includes(pathSepNeuron(k))).length;
function pathSepNeuron(p) { return p.split(require('path').sep).includes('neuron'); }
// 6c) markAligned/markDeviation 调用前后，校正日志之外不产生任何副作用文件
correction._internals._reset();
correction.markAligned('p_x', 'math', 'knowledge_view', 'inferred');
correction.markDeviation('act_y', null, 0.5, 0.5, 'direct', 'below');
const worldDir = _bcPath.join(_bcSandbox, 'world');
const worldFiles = _bcFs.readdirSync(worldDir);
ok(worldFiles.length === 1 && worldFiles[0] === 'correction-log.json',
  '沙箱 world/ 下只产生 correction-log.json 一个文件（不碰其它状态）：' + worldFiles.join(','));
ok(neuronKeysBefore === 0, 'require 链未把 neuron/ 目录模块拉进缓存（实际 neuron 模块数=' + neuronKeysBefore + '）');

console.log(fails === 0 ? '\nBEHAVIOR CORRECTION OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
