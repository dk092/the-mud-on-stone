'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-civ-unit-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_civilization_unit.js —— B1 · 文明单元状态容器（eraGate 降级到单元级）
// ----------------------------------------------------------------------
// 钉住的不变量（docs/19 §2.2 方案 X）：
//   ① 同服可并存 ≥2 个不同纪元的文明单元，互不干扰（翻档/评估只作用于目标单元）；
//   ② eraGate 查询从全局降到单元级：同一念头对旧石器部落 dormant、对新石器城邦激活；
//   ③ 旧全局文明阶段数据（v1 顶层 stage）平滑迁移进 units.default；
//   ④ autoAdvance=false 基调不变：单元评估只记 pending、不翻档。
//
// 注意：神经元实例级的"按单元绑定 dormant"是 D3/B3 的事（schemes 范式包按单元加载）；
//   本验证器只钉 B1 的容器与门禁查询本身。

// —— 先写一个 v1 老档（顶层 stage=2、无 units），测迁移 ——
const WORLD_DIR = _vdPath.join(SANDBOX, 'world');
_vdFs.mkdirSync(WORLD_DIR, { recursive: true });
_vdFs.writeFileSync(_vdPath.join(WORLD_DIR, 'civilization-level.json'), JSON.stringify({
  stage: 2,
  stageSince: 1700000000000,
  pending: null,
  history: [{ stage: 2, at: 1700000000000, reason: '老档：运营手动翻档' }]
}, null, 2), 'utf8');

const CFG = require('../config');
const civ = require('../civilization');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}
const T0 = new Date(2026, 3, 1, 12, 0, 0).getTime();

// ======================================================================
console.log('=== 1. v1 旧档兼容迁移：顶层 stage → units.default ===');
ok('迁移后默认单元 stage 继承老档 = 2', civ.stage() === 2, 'stage=' + civ.stage());
ok('listUnits 含 default', civ.listUnits().includes('default'), civ.listUnits().join(','));
ok('默认单元 history 保留老档记录', civ.unitHistory('default').length === 1);
ok('config.eraUnlocked(2) 读默认单元 = true', CFG.eraUnlocked(2) === true);
ok('config.eraUnlockedIn(默认,2) = true', CFG.eraUnlockedIn('default', 2) === true);

// ======================================================================
console.log('=== 2. 同服双纪元并存：旧石器部落 vs 农耕城邦，互不干扰 ===');
civ.createUnit('old-branch', { stage: 1, stageSince: T0 });   // 旧石器部落
civ.createUnit('new-city',   { stage: 3, stageSince: T0 });   // 农耕城邦

ok('三个单元并存', civ.listUnits().sort().join(',') === 'default,new-city,old-branch',
  civ.listUnits().sort().join(','));
ok('旧石器部落 stage=1', civ.unitStage('old-branch') === 1);
ok('农耕城邦 stage=3', civ.unitStage('new-city') === 3);
ok('默认单元仍是 2（未被波及）', civ.unitStage('default') === 2);

// —— 门禁隔离：eraGate=2 的念头（农耕/保存）对谁开、对谁关 ——
ok('门禁隔离：旧石器部落 eraGate=2 关（农耕念头 dormant）', civ.unitUnlocked('old-branch', 2) === false);
ok('门禁隔离：旧石器部落 eraGate=3 关', civ.unitUnlocked('old-branch', 3) === false);
ok('门禁隔离：农耕城邦 eraGate=2 开', civ.unitUnlocked('new-city', 2) === true);
ok('门禁隔离：农耕城邦 eraGate=3 开', civ.unitUnlocked('new-city', 3) === true);
ok('门禁隔离：默认单元 eraGate=2 开 / eraGate=3 关',
  civ.unitUnlocked('default', 2) === true && civ.unitUnlocked('default', 3) === false);

// —— config 层单元门禁 ——
ok('config.eraUnlockedIn(old,2)=false', CFG.eraUnlockedIn('old-branch', 2) === false);
ok('config.eraUnlockedIn(city,2)=true', CFG.eraUnlockedIn('new-city', 2) === true);
ok('config.eraUnlocked(city 无关,2) 仍读默认单元=true', CFG.eraUnlocked(2) === true);

// —— 评估隔离：给旧部落(stage=1)喂生态压力，pending 只落在旧部落 ——
const th2 = CFG.config.civilization.thresholds.toStage2;
civ.evaluateUnit('old-branch',
  { populationPressure: th2.populationPressure, mammothDensity: 0.1, herdsGone: false }, T0);
ok('旧部落达标 → 自己记 pending(toStage=2)',
  civ.unitPending('old-branch') && civ.unitPending('old-branch').toStage === 2);
ok('城邦 pending 仍为 null（隔离）', civ.unitPending('new-city') === null);
ok('默认单元 pending 仍为 null（隔离）', civ.unitPending('default') === null);
ok('autoAdvance=false ⇒ 旧部落虽达标也不翻档', civ.unitStage('old-branch') === 1);

// 压力从旧部落撤走 → 只清旧部落的 pending
civ.evaluateUnit('old-branch', { populationPressure: 0.05, mammothDensity: 0.95 }, T0 + 86400000);
ok('旧部落压力回落 → 自己的 pending 清零', civ.unitPending('old-branch') === null);

// —— 翻档隔离：动旧部落，不影响城邦与默认单元 ——
civ.setUnitStage('old-branch', 2, 'verify: 旧部落萌芽', T0);
ok('旧部落翻到 2', civ.unitStage('old-branch') === 2);
ok('城邦仍是 3（未被波及）', civ.unitStage('new-city') === 3);
ok('默认单元仍是 2（未被波及）', civ.unitStage('default') === 2);
ok('旧部落 history 记了原因', civ.unitHistory('old-branch').slice(-1)[0].reason.includes('旧部落萌芽'));

// ======================================================================
console.log('=== 3. 读路径优雅降级：未归属/未知单元按默认阶段算 ===');
ok('未知单元读阶段 → config 默认(1)', civ.unitStage('no-such-unit') === 1);
ok('未知单元 eraGate=1 恒开', civ.unitUnlocked('no-such-unit', 1) === true);
ok('未知单元 eraGate=2 关（按默认 1）', civ.unitUnlocked('no-such-unit', 2) === false);
ok('未知单元 getUnit 返回 null', civ.getUnit('no-such-unit') === null);

// ======================================================================
console.log('=== 4. 落盘：units 容器 + 默认单元投影，旧字段仍可读 ===');
// 翻一下默认单元档，让 save 写出 v2 全量
civ.setUnitStage('default', 2, 'verify: 保持默认 stage=2', T0);
const onDisk = JSON.parse(_vdFs.readFileSync(civ.FILE, 'utf8'));
ok('落盘 schemaVersion = 3（v3 + playerLegacy/eraFrozenAt）', onDisk.schemaVersion === 3, 'v=' + onDisk.schemaVersion);
ok('落盘 units 容器含三个单元',
  onDisk.units && onDisk.units['old-branch'] && onDisk.units['new-city'] && onDisk.units['default']);
ok('落盘 units.new-city.stage = 3', onDisk.units['new-city'].stage === 3);
ok('顶层 stage 投影 = 默认单元(2)（旧读者兼容）', onDisk.stage === 2, 'stage=' + onDisk.stage);
ok('顶层 history 投影为数组（旧读者兼容）', Array.isArray(onDisk.history) && onDisk.history.length > 0);

// ======================================================================
console.log('=== 5. 旧全局 API 形状未变（回归保护）===');
ok('stage()/since()/pending()/history() 仍可调',
  typeof civ.stage() === 'number' && civ.since() != null &&
  (civ.pending() === null || typeof civ.pending() === 'object') &&
  Array.isArray(civ.history()));
ok('evaluate()/setStage() 旧签名仍作用于默认单元',
  (() => { const b = civ.stage(); civ.setStage(1, 'verify-还原', T0); const ok1 = civ.stage() === 1; civ.setStage(2, 'verify-还原2', T0); return ok1 && civ.stage() === 2; })());

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
