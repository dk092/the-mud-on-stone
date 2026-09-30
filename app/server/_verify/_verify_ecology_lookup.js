'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _fs = require('fs');
const _os = require('os');
const _path = require('path');
const _sandbox = _fs.mkdtempSync(_path.join(_os.tmpdir(), 'mud-verify-eco-'));
process.env.MUD_DATA_DIR = _sandbox;
process.on('exit', () => { try { _fs.rmSync(_sandbox, { recursive: true, force: true }); } catch {} });

// _verify_ecology_lookup.js — S3：生态知识查阅埋点验证
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 玩家在 workshop 查阅生态学科（ecology/botany/climate）时，L0 除记通用
//      knowledge_view 外，另记一条 'knowledge_seek_ecology'，subject 为生态子学科 id；
//   2. 查阅非生态学科（physics 等）→ 不记 knowledge_seek_ecology；
//   3. 事件格式与 behavior-log 现有 entry 一致（ts/pid/action/ok/ctx 五件套 + subject）；
//   4. 埋点非阻塞：knowledgeView 始终正常返回 ok，埋点失败不影响主流程；
//   5. L3 ecologySeekConsensus 把窗内生态查阅玩家占比归一化到 [0,100]，样本不足 → 0；
//   6. getConsensusSignals 透出 consensusEcology 信号。
const behaviorLog = require('../behavior-log');
const workshop = require('../workshop');
const consensus = require('../behavior-consensus');

const BEH_FILE = behaviorLog._internals._filePath;
const ECO_MAP = workshop.ECOLOGY_SUBJECT_MAP;

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

function mockPlayer(id) {
  return {
    id, token: 'tk_' + id, x: 30, y: -80,
    life: { hunger: 80, thirst: 60, fatigue: 20, health: 95 }
  };
}

// ===========================================================================
console.log('== 0) 生态学科映射表就位 ==');
ok(ECO_MAP && ECO_MAP.ecology === 'animal_behavior', 'ecology → animal_behavior');
ok(ECO_MAP && ECO_MAP.botany === 'plant_phenology', 'botany → plant_phenology');
ok(ECO_MAP && ECO_MAP.climate === 'season_climate', 'climate → season_climate');

// ===========================================================================
console.log('\n== 1) 生态学科查阅 → L0 同时记 knowledge_view 与 knowledge_seek_ecology ==');
behaviorLog._internals._reset();
const p = mockPlayer('p_eco');
const now = Date.now();

let r1 = workshop.knowledgeView(p, 'ecology', now);
ok(r1.ok === true, '查阅 ecology 主流程返回 ok=true（埋点不阻塞主流程）');
let r2 = workshop.knowledgeView(p, 'botany', now + 1000);
ok(r2.ok === true, '查阅 botany 主流程返回 ok=true');
let r3 = workshop.knowledgeView(p, 'climate', now + 2000);
ok(r3.ok === true, '查阅 climate 主流程返回 ok=true');

const entries = behaviorLog.readAll().entries;
const ecoHits = entries.filter(e => e.action === 'knowledge_seek_ecology');
ok(ecoHits.length === 3, '三次生态查阅各产生一条 knowledge_seek_ecology（实际 ' + ecoHits.length + '）', JSON.stringify(ecoHits.map(e => e.subject)));
ok(ecoHits[0].subject === 'animal_behavior', 'ecology 查阅 → subject=animal_behavior（实际 ' + ecoHits[0].subject + '）');
ok(ecoHits[1].subject === 'plant_phenology', 'botany 查阅 → subject=plant_phenology（实际 ' + ecoHits[1].subject + '）');
ok(ecoHits[2].subject === 'season_climate', 'climate 查阅 → subject=season_climate（实际 ' + ecoHits[2].subject + '）');
// 通用 knowledge_view 仍在（未被埋点顶替）
const views = entries.filter(e => e.action === 'knowledge_view');
ok(views.length === 3, '三次查阅也各有一条通用 knowledge_view（实际 ' + views.length + '）');

// ===========================================================================
console.log('\n== 2) 事件格式与 behavior-log 现有 entry 一致 ==');
const e = ecoHits[0];
ok(typeof e.ts === 'number' && e.ts > 0, 'entry.ts 为时间戳');
ok(e.pid === 'p_eco', 'entry.pid = 玩家 id（实际 ' + e.pid + '）');
ok(e.action === 'knowledge_seek_ecology', 'entry.action = knowledge_seek_ecology');
ok(e.ok === true, 'entry.ok = true');
ok(e.ctx && typeof e.ctx.region === 'string' && typeof e.ctx.season === 'string'
  && typeof e.ctx.timeOfDay === 'string' && e.ctx.nearby && e.ctx.vitals,
  'ctx 五件套结构完整（region/season/timeOfDay/nearby/vitals）');
// ★隐私铁律：落盘不含输入原文
const rawText = _fs.readFileSync(BEH_FILE, 'utf8');
for (const bad of ['rawCmd', '"text"', 'message', '"args"']) {
  ok(!rawText.includes(bad), '落盘不含「' + bad + '」');
}

// ===========================================================================
console.log('\n== 3) 非生态学科查阅 → 不记 knowledge_seek_ecology ==');
const beforeNonEco = behaviorLog.readAll().entries.length;
const rPhysics = workshop.knowledgeView(mockPlayer('p_normal'), 'physics', Date.now());
ok(rPhysics.ok === true, '查阅 physics 主流程正常');
const afterNonEco = behaviorLog.readAll().entries;
const newEco = afterNonEco.filter((_, i) => i >= beforeNonEco && afterNonEco[i].action === 'knowledge_seek_ecology');
ok(newEco.length === 0, 'physics 查阅不产生 knowledge_seek_ecology（实际新增 ' + newEco.length + ' 条）');
// physics 仍记通用 knowledge_view
const newView = afterNonEco.filter((_, i) => i >= beforeNonEco && afterNonEco[i].action === 'knowledge_view');
ok(newView.length === 1 && newView[0].subject === 'physics', 'physics 查阅仍记通用 knowledge_view(subject=physics)');

// ===========================================================================
console.log('\n== 4) L3 群体共识：窗内生态查阅玩家占比归一化到 [0,100] ==');
behaviorLog._internals._reset();
// 4 个玩家做 knowledge_seek_ecology，另 1 个玩家只做无关行为 → 4/5 = 80
const NOW = Date.now();
// 直接走 L0 采集写盘（保证格式真实），再补一个无关行为玩家
for (const pid of ['g1', 'g2', 'g3', 'g4']) {
  behaviorLog.record({ id: pid, x: 0, y: 0, life: {} }, 'knowledge_seek_ecology', true, { subject: 'animal_behavior' });
}
behaviorLog.record({ id: 'g5', x: 0, y: 0, life: {} }, 'gather', true, {});

const BIG_WIN = 400 * 24 * 3600 * 1000;
const val = consensus.ecologySeekConsensus(null, BIG_WIN);
ok(val === 80, 'ecologySeekConsensus 4/5 = 80（实际 ' + val + '）');
ok(val >= 0 && val <= 100, '值在 [0,100]');

// 样本不足：仅 2 个玩家 → 0
behaviorLog._internals._reset();
behaviorLog.record({ id: 's1', x: 0, y: 0, life: {} }, 'knowledge_seek_ecology', true, { subject: 'botany' });
behaviorLog.record({ id: 's2', x: 0, y: 0, life: {} }, 'knowledge_seek_ecology', true, { subject: 'botany' });
behaviorLog.record({ id: 's3', x: 0, y: 0, life: {} }, 'hunt', true, {});
const low = consensus.ecologySeekConsensus(null, BIG_WIN);
ok(low === 0, '分子=2 < 3 样本不足 → 0（实际 ' + low + '）');

// 空数据 → 0
behaviorLog._internals._reset();
const empty = consensus.ecologySeekConsensus(null, BIG_WIN);
ok(empty === 0, '空行为日志 → 0（实际 ' + empty + '）');

// ===========================================================================
console.log('\n== 5) getConsensusSignals 透出 consensusEcology ==');
// 4 生态查阅 + 1 无关（同 §4 第一组）
behaviorLog._internals._reset();
for (const pid of ['g1', 'g2', 'g3', 'g4']) {
  behaviorLog.record({ id: pid, x: 0, y: 0, life: {} }, 'knowledge_seek_ecology', true, { subject: 'animal_behavior' });
}
behaviorLog.record({ id: 'g5', x: 0, y: 0, life: {} }, 'gather', true, {});
// knowledge 文件也写一份 botany，让 consensusBotany 非空
const store = require('../store');
const knowledgeFile = _path.join(_sandbox, 'world', 'workshop-knowledge.json');
store.writeJsonAtomic(knowledgeFile, { views: [
  { playerId: 'g1', subjectId: 'botany', at: NOW },
  { playerId: 'g2', subjectId: 'botany', at: NOW },
  { playerId: 'g3', subjectId: 'botany', at: NOW },
  { playerId: 'g4', subjectId: 'botany', at: NOW }
] }, '[verify] knowledge');
const sig = consensus.getConsensusSignals('p_anyone', {});
ok(typeof sig.consensusEcology === 'number' && sig.consensusEcology >= 0 && sig.consensusEcology <= 100,
  'getConsensusSignals 含 consensusEcology（实际 ' + sig.consensusEcology + '）');
ok(typeof sig.consensusBotany === 'number', '既有 consensusBotany 仍在（实际 ' + sig.consensusBotany + '）');

// ===========================================================================
console.log(fails === 0 ? '\nECOLOGY LOOKUP OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
