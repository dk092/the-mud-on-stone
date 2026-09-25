'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _veFs = require('fs');
const _veOs = require('os');
const _vePath = require('path');
const SANDBOX = _veFs.mkdtempSync(_vePath.join(_veOs.tmpdir(), 'mud-era-advance-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _veFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_era_advance.js —— B3 · 纪元推进机制与范式包下发契约
// ----------------------------------------------------------------------
// 钉住的契约（docs/19 §2.3/§2.4；D1/D3 开放决策点）：
//   ① 推进公式参数化：progress = timeProgress × (1 + activity × activityBoostMax)，
//      时间系数 / 活跃度系数都能从 config 改；默认 enabled=false，零副作用；
//   ② ready=true 也**不翻档**（autoAdvance=false 基调）——只记录，运营 setUnitStage 才生效；
//   ③ 范式包按文明单元下发：stage1 单元 eraGate=2 念头 dormant，stage3 单元激活；
//   ④ 老服到顶（stage=maxStage）→ atCeiling，ready=false；轮回计划 executable=false（D3 待拍板）；
//   ⑤ 评估记录落 era-advance.json（store.js），可恢复。

const CFG = require('../config');
const civ = require('../civilization');
const ea = require('../eraAdvance');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}

// 测试前把推进参数拧到"好算"：时间基线 1 天、满活跃翻倍、生态门开
CFG.config.eraAdvance.enabled = true;
CFG.config.eraAdvance.timeBaselineDays = 1;
CFG.config.eraAdvance.activityBoostMax = 1.0;
CFG.config.eraAdvance.activitySatPerDay = 16;
CFG.config.eraAdvance.requireEcologicalPressure = true;
CFG.config.eraAdvance.maxStage = 3;

const T0 = new Date(2026, 3, 1, 12, 0, 0).getTime();

// ======================================================================
console.log('=== 1. 默认关闭态：enabled=false 时 tick 零副作用 ===');
CFG.config.eraAdvance.enabled = false;
ok('关闭态 isEnabled()=false', ea.isEnabled() === false);
ok('关闭态 tick() 返回 null', ea.tick(T0, { onlinePlayers: 9 }) === null);
CFG.config.eraAdvance.enabled = true;

// ======================================================================
console.log('=== 2. 参数化评估：时间打底 + 活跃度加速，但 ready 也不翻档 ===');
// 造一个 stage=1 的单元，stageSince 从 T0 起算（createUnit 直接写入 stageSince）
civ.createUnit('evo', { stage: 1, stageSince: T0 });

// 2a. 刚进入（now=T0）：时间进度 0 → 不 ready
const r0 = ea.evaluateUnit('evo', { onlinePlayers: 16, populationPressure: 0.9, mammothDensity: 0.1 }, T0);
ok('刚进入本阶段 timeProgress=0', r0.timeProgress === 0, 'tp=' + r0.timeProgress);
ok('时间为 0 ⇒ 不 ready', r0.ready === false);
ok('⛔ 未翻档：stage 仍 =1', civ.unitStage('evo') === 1);

// 2b. 过去 2 个真实天（timeBaselineDays=1 → timeProgress=1），零活跃
const r1 = ea.evaluateUnit('evo', { onlinePlayers: 0, populationPressure: 0.9, mammothDensity: 0.1 }, T0 + 2 * 86400000);
ok('2 天流逝 timeProgress=1', r1.timeProgress === 1, 'tp=' + r1.timeProgress);
ok('零活跃 activity=0，progress=1', r1.activity === 0 && r1.progress === 1, 'p=' + r1.progress);
ok('生态达标 + 时间满 ⇒ ready=true', r1.ready === true);
ok('⛔ ready=true 仍不翻档（autoAdvance=false 基调）', civ.unitStage('evo') === 1, 'stage=' + civ.unitStage('evo'));

// 2c. 活跃度加速：同样 0.5 天，满活跃把进度顶满
const r2 = ea.evaluateUnit('evo', { onlinePlayers: 16, populationPressure: 0.9, mammothDensity: 0.1 }, T0 + 0.5 * 86400000);
ok('半天 + 满活跃：activity=1', r2.activity === 1, 'act=' + r2.activity);
ok('半天时间进度 0.5 × (1+1) = 1 → ready', r2.progress === 1 && r2.ready === true, 'p=' + r2.progress);

// 2d. 生态门：时间满了但生态不达标（兽群还很满）⇒ 不 ready
const r3 = ea.evaluateUnit('evo', { onlinePlayers: 16, populationPressure: 0.1, mammothDensity: 0.9 }, T0 + 5 * 86400000);
ok('生态不达标 ⇒ ecologicalMet=false', r3.ecologicalMet === false);
ok('生态不达标 ⇒ 即便时间满也不 ready', r3.ready === false);

// ======================================================================
console.log('=== 3. 范式包按文明单元下发：stage1 vs stage3 ===');
civ.createUnit('old-tribe', { stage: 1, stageSince: T0 });
civ.createUnit('agri-city', { stage: 3, stageSince: T0 });

const packOld = ea.getParadigmPack('old-tribe');
const packCity = ea.getParadigmPack('agri-city');

ok('stage1 单元 activeGates=[1]', packOld.activeGates.join() === '1', packOld.activeGates.join());
ok('stage1 单元 dormantGates=[2,3]', packOld.dormantGates.join() === '2,3', packOld.dormantGates.join());
ok('stage1 单元含 eraGate=2 的 dormant kind',
  packOld.dormantKinds.length > 0 && packOld.activeKinds.length >= 0,
  `active=${packOld.activeKinds.length} dormant=${packOld.dormantKinds.length}`);

ok('stage3 单元 activeGates=[1,2,3]', packCity.activeGates.join() === '1,2,3', packCity.activeGates.join());
ok('stage3 单元 dormantGates=[]', packCity.dormantGates.length === 0, packCity.dormantGates.join());
ok('stage3 单元 dormantKinds=[]（全激活）', packCity.dormantKinds.length === 0);
ok('两单元 activeKinds 并集一致（基座统一）',
  packOld.activeKinds.length + packOld.dormantKinds.length === packCity.activeKinds.length);

// 与 B1 门禁语义一致：同一 eraGate=2 对 old-tribe 关、对 agri-city 开
ok('门禁一致：old-tribe eraGate=2 关', civ.unitUnlocked('old-tribe', 2) === false);
ok('门禁一致：agri-city eraGate=2 开', civ.unitUnlocked('agri-city', 2) === true);

// ======================================================================
console.log('=== 4. 老服到顶：stage=maxStage → atCeiling，轮回计划待拍板 ===');
civ.createUnit('old-server', { stage: 3, stageSince: T0 });
const rCeil = ea.evaluateUnit('old-server', { onlinePlayers: 16, populationPressure: 0.9, mammothDensity: 0.0 }, T0 + 99 * 86400000);
ok('到顶单元 atCeiling=true', rCeil.atCeiling === true);
ok('到顶单元 ready=false（不再推进）', rCeil.ready === false);
ok('到顶单元 targetStage=null', rCeil.targetStage === null);

const plan = ea.planReincarnation('old-server');
ok('轮回计划 executable=false（D3 未拍板）', plan.executable === false);
ok('轮回目标 targetStage=1（新文明轮回）', plan.targetStage === 1);
ok('保留清单非空（玩家积累保留）', Array.isArray(plan.kept) && plan.kept.length >= 3, 'kept=' + plan.kept.length);
ok('含待拍板开放项', Array.isArray(plan.openDecisions) && plan.openDecisions.length >= 1);
ok('⛔ 轮回计划未改任何状态：old-server 仍 stage=3', civ.unitStage('old-server') === 3);

// ======================================================================
console.log('=== 5. 持久化：评估记录落 era-advance.json 且可恢复 ===');
// 保存前重新评估 evo（用达标信号），让断言确定
ea.evaluateUnit('evo', { onlinePlayers: 16, populationPressure: 0.9, mammothDensity: 0.1 }, T0 + 5 * 86400000);
ea.save();
const onDisk = JSON.parse(_veFs.readFileSync(ea.FILE, 'utf8'));
ok('落盘 schemaVersion=1', onDisk.schemaVersion === 1, 'v=' + onDisk.schemaVersion);
ok('落盘 records 含被评估过的 evo / old-server',
  onDisk.records['evo'] && onDisk.records['old-server'],
  Object.keys(onDisk.records).join(','));
ok('落盘 evo.ready=true（时间满 + 生态达标）', onDisk.records['evo'].ready === true);
ok('落盘 old-server.atCeiling=true', onDisk.records['old-server'].atCeiling === true);
ok('恢复后 getRecord 可读 evo.ready', ea.getRecord('evo').ready === true);

// ======================================================================
console.log('=== 6. 旧 API 回归：evaluateAll / describe 不炸 ===');
const all = ea.evaluateAll({ onlinePlayers: 5, populationPressure: 0.9, mammothDensity: 0.1 }, T0 + 3 * 86400000);
ok('evaluateAll 返回数组', Array.isArray(all) && all.length >= 4, 'n=' + all.length);
ok('describe 是字符串', typeof ea.describe() === 'string' && ea.describe().length > 0);

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
