'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：神经元注册目录（D3 · docs/15 §3.1）
// ----------------------------------------------------------------------
// 覆盖：
//   [1] kind 清单自动核对：SCHEMES ↔ KIND_REGISTRY 严格一致、family 合法、四族口径齐；
//   [2] 四族分类：catalog() 每条都能落到 A/B/C/D；现有全部 kind 归 A（B/C/D 预留）；
//   [3] 单元级激活/休眠（配合 B1 · 方案 X）：同服两单元不同纪元并存；
//       stage1 单元的战斗神经元 dormant——喂满信号也膜电位恒 0、永不 firing（铁律 8）；
//       单元翻档到 stage2 后同源念头激活；
//   [4] 生命周期手动休眠/唤醒（sleepNeuron / wakeNeuron）；
//   [5] admin 快照聚合：byFamily / dormant / unitReport 数量自洽。
// ======================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail ? '— ' + detail : ''}`); }
}

const { SCHEMES } = require('../neuron/schemes');
const registry = require('../neuron/registry');
const { NeuronGraph, ensureBattleUnitNeurons } = require('../neuron/core');
const { DENDRITES } = require('../neuron/dendrites');
const civilization = require('../civilization');
const neuronMod = require('../neuron/index');

console.log('\n====== 神经元注册目录验证 ======');

// ------- 1. kind 清单自动核对 -------
console.log('\n[1] SCHEMES ↔ KIND_REGISTRY 自动核对');
const audit = registry.audit();
check('registry.audit() 通过（无漏登/多登/非法族别）', audit.ok, audit.errors.join('; '));
check('已登记 kind 数 = SCHEMES kind 数（当前 37）', audit.count === Object.keys(SCHEMES).length,
  `count=${audit.count}, schemes=${Object.keys(SCHEMES).length}`);
// 显式核对：SCHEMES 每个 kind 都能在 catalog 里查到
const catalogKinds = new Set(registry.catalog().map(c => c.kind));
let allCataloged = true;
for (const k of Object.keys(SCHEMES)) if (!catalogKinds.has(k)) allCataloged = false;
check('SCHEMES 每个 kind 都出现在 catalog()', allCataloged);
// 反向：catalog 里的 kind 必须真实存在于 SCHEMES
let noGhost = true;
for (const c of registry.catalog()) if (!SCHEMES[c.kind]) noGhost = false;
check('catalog() 里没有 SCHEMES 不存在的幽灵 kind', noGhost);

// ------- 2. 四族分类 -------
console.log('\n[2] 四族分类（A 行为 / B 社交 / C 知识 / D 样本）');
const fams = Object.keys(registry.FAMILIES).sort().join('');
check('四族口径齐（A/B/C/D）', fams === 'ABCD', `got ${fams}`);
let allValidFamily = true, allA = true;
for (const c of registry.catalog()) {
  if (!registry.FAMILIES[c.family]) allValidFamily = false;
  if (c.family !== 'A') allA = false;
}
check('每条 catalog 的 family 都合法（∈ A/B/C/D）', allValidFamily);
check('现有全部 kind 归 A（行为决策）——B/C/D 族尚未落地，仅预留', allA);
// A2 六个战斗 kind 必须在目录里（不重复注册、不冲突）
const battleKinds = ['battle_scout', 'battle_alert', 'battle_attack', 'battle_pursue', 'battle_retreat', 'battle_rally'];
check('A2 六个战斗 kind 已并入注册目录', battleKinds.every(k => catalogKinds.has(k)));
check('战斗 kind 均标注 eraGate（≥2，时代门禁）',
  battleKinds.every(k => (SCHEMES[k] && SCHEMES[k].eraGate) >= 2));

// ------- 3. 单元级激活/休眠（配合 B1 · 方案 X）-------
console.log('\n[3] 单元级激活/休眠（同服双纪元并存）');
// 造两个单元：旧石器部落 stage1 / 新石器城邦 stage2
civilization.setUnitStage('tribe_old', 1, '验证器：旧石器单元');
civilization.setUnitStage('polis_new', 2, '验证器：新石器单元');
check('tribe_old 阶段 = 1', civilization.unitStage('tribe_old') === 1);
check('polis_new 阶段 = 2', civilization.unitStage('polis_new') === 2);

const g = new NeuronGraph();
ensureBattleUnitNeurons(g, 'tribe_old');
ensureBattleUnitNeurons(g, 'polis_new');
check('两个单元各注册了 6 个战斗神经元',
  g.neurons.size === 12, `size=${g.neurons.size}`);

// 3a. 旧石器单元：战斗念头全 dormant——喂满驱动也膜电位恒 0、永不 firing（铁律 8）
let tribeDormant = true;
for (const n of g.neurons.values()) {
  if (n.unitId !== 'tribe_old') continue;
  n.step(3000, { [DENDRITES.ENEMY_NEAR]: 100, [DENDRITES.NIGHT]: 100, [DENDRITES.ENEMY_WEAKNESS]: 100 });
  if (!n.isDormant() || n.membrane !== 0 || n.checkFire(1_000_000) !== null) tribeDormant = false;
}
check('tribe_old(stage1)：战斗神经元 dormant，喂满信号膜电位恒 0、永不 firing（铁律 8）', tribeDormant);

// 3b. 新石器单元：同源念头激活（isDormant=false）
let polisActive = true;
for (const n of g.neurons.values()) {
  if (n.unitId !== 'polis_new') continue;
  if (n.isDormant()) polisActive = false;
}
check('polis_new(stage2)：战斗神经元不再 dormant（方案 X 同服并存）', polisActive);

// 3c. 单元翻档：旧石器部落推进到 stage2 后，其战斗念头激活
civilization.setUnitStage('tribe_old', 2, '验证器：翻档后激活');
let tribeNowActive = true;
for (const n of g.neurons.values()) {
  if (n.unitId !== 'tribe_old') continue;
  if (n.isDormant()) tribeNowActive = false;
}
check('tribe_old 翻档到 stage2 后：同源战斗念头激活（单元级门禁生效）', tribeNowActive);

// 3d. graph.tick 层断言：dormant 神经元绝不产出 notice 事件
const g2 = new NeuronGraph();
civilization.createUnit('village_still1', { stage: 1 });   // 旧石器单元（默认未翻档）
ensureBattleUnitNeurons(g2, 'village_still1');   // stage1 默认
for (const n of g2.neurons.values()) {
  g2.setSignal(n.id, DENDRITES.ENEMY_NEAR, 100);
  g2.setSignal(n.id, DENDRITES.NIGHT, 100);
}
const events = g2.tick(300, 1_000_000);
check('stage1 单元战斗神经元过 graph.tick 零事件（dormant 不推 notice）', events.length === 0,
  `events=${events.length}`);

// ------- 4. 生命周期手动休眠/唤醒 -------
console.log('\n[4] 生命周期手动休眠/唤醒');
const probe = require('../neuron/core').makeNeuronFromScheme('water_seeker', 'lifecycle_probe_1', { playerId: 'probe_p' });
neuronMod.graph.add(probe);
check('sleepNeuron 置 hibernated=true',
  neuronMod.sleepNeuron('lifecycle_probe_1').ok && probe.hibernated === true);
check('wakeNeuron 置 hibernated=false',
  neuronMod.wakeNeuron('lifecycle_probe_1').ok && probe.hibernated === false);
check('sleepNeuron 对不存在 id 报错不抛',
  neuronMod.sleepNeuron('nope').ok === false);
neuronMod.graph.neurons.delete('lifecycle_probe_1');

// ------- 5. admin 快照聚合自洽 -------
console.log('\n[5] admin 快照聚合');
const snap = registry.snapshot(g.neurons, { civilization });
check('快照 total = 实例数', snap.total === g.neurons.size, `total=${snap.total}`);
check('快照含 catalog / families / units / audit',
  Array.isArray(snap.catalog) && snap.families && Array.isArray(snap.units) && snap.audit);
check('快照 audit.ok（监控面板数据源一致）', snap.audit.ok);
// unitReport 能看到 tribe_old / polis_new 两个单元
const unitIds = snap.units.map(u => u.unitId);
check('unitReport 聚合到文明单元（tribe_old / polis_new）',
  ['tribe_old', 'polis_new'].every(u => unitIds.includes(u)),
  unitIds.join(','));
// tribe_old 已翻档到 stage2 ⇒ 其绑定战斗念头 active；village_still1 仍 dormant
const vSnap = registry.snapshot(g2.neurons, { civilization });
const v = vSnap.units.find(u => u.unitId === 'village_still1');
check('village_still1(stage1) 绑定念头全 dormant', !!v && v.bound === 6 && v.dormant === 6,
  v ? `bound=${v.bound}, dormant=${v.dormant}` : '缺单元');

console.log(`\n====== 结果: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
