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

// ===========================================================================
// D2 闭环扩展（2026-09-25）：单元打标 + 单元聚合报告 + C1 知识项桥
console.log('\n== 7) D2 · opts.unit 文明单元打标（缺省兜底 default）==');
correction._internals._reset();
correction.markAligned('p_u1', 'botany', 'knowledge_view', 'inferred', { unit: 'tribe-river' });
correction.markDeviation('observe_sprout', { season: 'spring' }, 0.21, 0.6, 'inferred', 'below', { unit: 'tribe-river' });
correction.markDeviation('gather', null, 0.8, 0.5, 'direct', 'above', { unit: 'tribe-hill' });
// 不带 opts.unit 的历史记录 → 归 'default'
correction.markAligned('p_legacy', 'physics', 'knowledge_view');

const tagged = correction.readCorrectionLog().entries;
ok(tagged[0].unit === 'tribe-river' && tagged[1].unit === 'tribe-river',
  'markAligned/markDeviation 的 opts.unit 透传进 entry.unit');
ok(tagged[3].unit === undefined, '不带 opts.unit 的旧调用不写 unit 字段（向后兼容）');

// ===========================================================================
console.log('\n== 8) D2 · unitReport / unitReports：按文明单元聚合校正结论 ==');
const repRiver = correction.unitReport('tribe-river');
ok(repRiver.unit === 'tribe-river' && repRiver.total === 2,
  'tribe-river 报告 total=2（实际 ' + repRiver.total + '）');
ok(repRiver.aligned === 1 && repRiver.deviation === 1, 'aligned=1 / deviation=1');
ok(repRiver.byAction['observe_sprout'] && repRiver.byAction['observe_sprout'].deviation === 1,
  'byAction 分组：observe_sprout.deviation=1');
ok(repRiver.deviationDir.below === 1 && repRiver.deviationDir.above === 0,
  'deviationDir：below=1 / above=0');
ok(repRiver.byTier.inferred === 2, 'byTier：inferred=2（对齐+偏离同档）');
ok(Array.isArray(repRiver.recent) && repRiver.recent.length === 1
  && repRiver.recent[0].action === 'observe_sprout',
  'recent 只收 deviation 且时间倒序（首条=observe_sprout）');

const repHill = correction.unitReport('tribe-hill');
ok(repHill.total === 1 && repHill.deviation === 1 && repHill.deviationDir.above === 1,
  'tribe-hill 隔离统计：total=1/deviation=1/above=1（' + JSON.stringify({ t: repHill.total, a: repHill.deviationDir.above }) + '）');

const repDefault = correction.unitReport('default');
ok(repDefault.total === 1 && repDefault.aligned === 1,
  '历史无 unit 记录归入 default：total=1/aligned=1');

const all = correction.unitReports();
ok(Object.keys(all).sort().join(',') === 'default,tribe-hill,tribe-river',
  'unitReports 铺开全部出现过的单元：' + Object.keys(all).sort().join(','));
ok(all['tribe-river'].recent.length === 1, 'unitReports 内嵌报告与 unitReport 一致');

// ===========================================================================
console.log('\n== 9) D2 · 桥：校正 deviation 样本 → C1 知识项（接口级，不改 knowledge.js 核心）==');
const bridge = require('../behavior-correction-bridge');
const knowledge = require('../knowledge');
knowledge.load();   // 沙箱全新，空壳

const devEntry = correction.readCorrectionLog().entries[1]; // tribe-river / observe_sprout / below
const item = bridge.sampleToKnowledge(devEntry, 'tribe-river');
ok(item && item.kind === bridge.CORRECTION_KIND && item.topic === 'correction:tribe-river:observe_sprout:below',
  'sampleToKnowledge 产出 kind=' + bridge.CORRECTION_KIND + ' / topic 幂等键就位');
ok(item.carriers.some(c => c.kind === 'unit' && c.id === 'tribe-river'),
  '载体=文明单元弱引用 {kind:unit,id:tribe-river}：' + JSON.stringify(item.carriers));
ok(item.payload && item.payload.source === 'l4_correction' && item.payload.direction === 'below',
  'payload 黑盒带 source/direction/baseline（仅服务端可见）');
ok(item.propagation.scope === knowledge.SCOPE.CULTURAL, '传播=文化级（代际共享）');

// 幂等：同单元同 action+direction 再导一次 → 合并载体，不新增 kid
const kidBefore = item.kid;
const item2 = bridge.sampleToKnowledge(devEntry, 'tribe-river');
ok(item2 && item2.kid === kidBefore, '重复导出同 deviation ⇒ 同 kind+topic 幂等合并（kid 不变）');

// 反查：该单元知道的校正样本知识项
const known = bridge.unitKnowledgeSamples('tribe-river');
ok(known.length === 1 && known[0].kid === kidBefore,
  'unitKnowledgeSamples(tribe-river) 反查到 1 条校正样本知识项');
ok(bridge.unitKnowledgeSamples('tribe-hill').length === 0,
  'tribe-hill 未导出过 ⇒ 0 条（隔离）');

// 非 deviation 入参 ⇒ null（不建知识项）
ok(bridge.sampleToKnowledge(correction.readCorrectionLog().entries[0], 'tribe-river') === null,
  'aligned 记录不登记知识项（只有 deviation 才是"偏离样本"）');

// 桥不碰神经元权重：源码不 require neuron
const bridgeSrc = fs.readFileSync(_bcPath.join(__dirname, '..', 'behavior-correction-bridge.js'), 'utf8');
ok(!/require\s*\(\s*['"]\.\/neuron/.test(bridgeSrc), '桥源码不 require ./neuron（在线不改神经元）');

console.log(fails === 0 ? '\nBEHAVIOR CORRECTION OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
