'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vaFs = require('fs');
const _vaOs = require('os');
const _vaPath = require('path');
const SANDBOX = _vaFs.mkdtempSync(_vaPath.join(_vaOs.tmpdir(), 'mud-arc-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vaFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// 验证：QQ-10 神经元管理面 —— 「这条弧」的视角
// ----------------------------------------------------------------------
//  任务表原话：**这条弧涉及的 kind 能否被运营在面板上看到 / 解释 /（受限地）调节**，
//             验收口径 = **面板能看到弧上 kind 的激活态与 blurb**。
//
//  取证结论（2026-09-26，作者已拍板）：**不是从零建面板**。
//  面板、blurb、激活态、sleep/wake 全都在，缺的是"把这条弧串起来"，具体三处：
//    A. 弧的 kind 清单只活在 `tools/qq_neuron_wiring_audit.js` 的常量里 ——
//       server/neuron/ · server/admin.js · client/admin.js 零引用
//       ⇒ 面板看得见全量 39 条，答不出"这条弧在响吗"。【修：清单搬进 server/neuron/arc.js】
//    B. `registry.instanceRow()` 早就备好了 blurb（registry.js:169），
//       但运行实例表没渲染它（client/admin.js:249-260 只用了 kind/domain）
//       ⇒ **数据备好了、前端没接线** —— 与本项目最贵的缺陷类同构。【修：实例行渲染 blurb】
//    C. 运营看不到"为什么在响"：instanceRow 里没有 weights / gates。
//       【修：只增加只读呈现，⛔ 不引入任何可调参数（作者定案）】
//
// 【本验证器盯什么】
//   §1 弧清单本身得住得住（别混进幽灵 kind、别把某一段漏空）
//   §2 接线：弧视角真的进了 **admin 面板数据源**，且读到的是**真实实例**
//   §3 只读呈现：blurb / weights / gates 三样都在实例行里
//   §4 前端接线（源码级）：面板源码真的引用了 d.arc / n.blurb
//   §5 唯一口径：tools/ 与 _verify/ 不再各抄一份清单
//   §6 假绿哨兵
// ======================================================================

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log(`  + ${name}`); }
  else { fail++; console.log(`  ! ${name}${extra ? ' — ' + extra : ''}`); }
}

const arc = require('../neuron/arc');
const registry = require('../neuron/registry');
const { SCHEMES } = require('../neuron/schemes');
const { DENDRITES } = require('../neuron/dendrites');
const neuronMod = require('../neuron/index');
const auditTool = require('../../tools/qq_neuron_wiring_audit');   // 复用其 stripComments（唯一剥注释口径）

// —— 源码级断言的纪律：静态扫源码必须先剥注释，否则裸匹配会命中注释里的同名词 ⇒ 真假颠倒 ——
const fs = require('fs');
const cliSrc = fs.readFileSync(require.resolve('../../client/admin.js'), 'utf8');
const cliBare = auditTool.stripComments(cliSrc);          // 剥注释后的前端源码
const regBare = auditTool.stripComments(fs.readFileSync(require.resolve('../neuron/registry.js'), 'utf8'));
const arcBare = auditTool.stripComments(fs.readFileSync(require.resolve('../neuron/arc.js'), 'utf8'));

console.log('\n====== 神经元管理面 · 这条弧的视角（QQ-10） ======\n');

// -----------------------------------------------------------------
console.log('[1] 弧清单本身');
ok('arc.js 导出非空 kind 清单', Array.isArray(arc.KINDS) && arc.KINDS.length > 0,
  `len=${arc.KINDS && arc.KINDS.length}`);
const cc = arc.crossCheck(Object.keys(SCHEMES));
ok('弧清单 ↔ SCHEMES 交叉核对无幽灵 kind（面板不会列不存在的念头）', cc.ok, cc.ghosts.join('、'));
// 用真实目录（而非自己传的键）再核一遍：防止 crossCheck 传参与 catalog 不一致时假绿
const catKinds = new Set(registry.catalog().map(c => c.kind));
const ghost2 = arc.KINDS.filter(k => !catKinds.has(k));
ok('弧上每个 kind 都能在 registry.catalog() 里查到（真实目录口径）', ghost2.length === 0, ghost2.join('、'));
// 弧段不能出现"有段名没 kind"的空壳（面板会渲染出一段空白 ⇒ 运营以为漏数据了）
const segHasKind = arc.SEGMENTS.every(s => arc.KINDS.some(k => arc.KIND_SEGMENTS[k] === s.id));
ok('每个弧段都至少分到一个 kind（面板不会出现空段）', segHasKind);
ok('弧段 id 无重复（防止两个段共用 id 导致面板并列两行同名）',
  new Set(arc.SEGMENTS.map(s => s.id)).size === arc.SEGMENTS.length);
// ★ 取证抓到的内容缺口：点火段的 fire_guard 原先不在弧清单里。
//   这条断言钉住取证结论 —— 若哪天有人"顺手"把它删了，这里立刻红。
ok('弧清单含 fire_guard（点火段；取证时发现原 22 条清单漏了这一段）', arc.isArcKind('fire_guard'));
// 弧上 kind 必须在注册表里有动力学实现（有清单没 scheme = 幽灵念头）
const noScheme = arc.KINDS.filter(k => !SCHEMES[k]);
ok('弧上每个 kind 都在 SCHEMES 里有动力学（不是只写在清单里的空名）', noScheme.length === 0, noScheme.join('、'));

// -----------------------------------------------------------------
console.log('\n[2] 接线：弧视角进了 admin 面板数据源');
ok('registry.snapshot() 返回 arc 字段（断点 A 已接）',
  !!registry.snapshot(new Map(), {}).arc);
// ★ 关键：弧视角读到的必须是**真实实例**，不能是自己造的静态表。
const g = new (require('../neuron/core').NeuronGraph)();
const probe = require('../neuron/core').makeNeuronFromScheme('water_seeker', 'arc_probe_1', { playerId: 'arc_p' });
g.add(probe);
g.setSignal('arc_probe_1', DENDRITES.THIRST, 100);
// ⚠️ 两条踩过的坑（实测得出，别再踩）：
//   ① 率模型是渐近的：dt=300s 只推到 66.85 < 阈值 70，看着像"喂线不够"，其实是步长不够；
//      dt=600s 到 86.99 ⇒ 单步 600 秒就够。
//   ② B2 频率机制（minIntervalMs=900_000）会把"现在时刻 - 上次推进 < 15 分钟"的 tick 直接跳过，
//      所以 nowMs 必须按 >1_000_000 递增，否则后面循环全空转（第一跑就是这么红的）。
//  下面走 **graph.tick 真实派发**，⛔ 不手动调 checkFire 造触发 —— 否则验的是自己造的状态。
let firedOnce = false;
let evCnt = 0;
for (let i = 0; i < 6 && !firedOnce; i++) {
  g.tick(600, (i + 1) * 1_000_000);
  evCnt = probe.totalFired || 0;
  if (evCnt > 0) firedOnce = true;
}
ok('探针神经元在真实 tick 下越过阈值并 firing（下面的 totalFired 断言才有意义）',
  firedOnce && probe.totalFired > 0, `m=${Math.round(probe.membrane * 10) / 10}, th=${probe.threshold}, fired=${probe.totalFired}`);
const snap = registry.snapshot(g.neurons, {});
const wrow = (snap.arc.segments || []).flatMap(s => s.kinds || []).find(k => k.kind === 'water_seeker');
!!wrow && ok('弧视角里 water_seeker 有实例（读到的是真实实例，不是写死的表）', wrow.instances === 1,
  wrow ? `instances=${wrow.instances}` : '缺该 kind');
// ★ 强断言：真实触发过 ⇒ 弧视角必须把它算作"已响应"
!!wrow && ok('弧视角把真实触发过的 kind 记为已响应（totalFired 读的是真值）',
  wrow.totalFired > 0, wrow ? `totalFired=${wrow.totalFired}` : '缺该 kind');
// 弧视角的 fired / totalKinds 必须与清单自洽
const arcKindCount = (snap.arc.segments || []).reduce((s, seg) => s + (seg.kinds || []).length, 0);
ok('弧视角铺出的 kind 数 = arc.KINDS（一个不丢）', arcKindCount === arc.KINDS.length,
  `rows=${arcKindCount}, kinds=${arc.KINDS.length}`);
// admin 面板的真实入口（打 admin 模块，不是绕过它直接调 registry —— 见下方纪律注）
const adminMod = require('../admin');
ok('admin.neuronView() 的返回带 arc（管理面板数据源口径）',
  !!adminMod.neuronView().arc);
ok('admin.neuronView() 的返回带 arcCheck（幽灵 kind 会在面板上报警）',
  !!adminMod.neuronView().arcCheck);

// -----------------------------------------------------------------
console.log('\n[3] 实例行的只读呈现（QQ-10 作者定案：受限调节 = 只读，参数一律不可调）');
const ir = registry.instanceRow(probe);
ok('instanceRow 带 blurb（面板能解释这个念头是什么）', typeof ir.blurb === 'string' && ir.blurb.length > 0);
ok('instanceRow 带 weights（驱动力只读呈现）', !!ir.weights && typeof ir.weights === 'object');
ok('instanceRow 带 gates（前提条件只读呈现）', !!ir.gates && typeof ir.gates === 'object');
ok('权重逐键与 Neuron 一致（只读呈现不得改数值）',
  Object.keys(probe.weights).every(k => ir.weights[k] === probe.weights[k]));
ok('门控逐键与 Neuron 一致', Object.keys(probe.gates).every(k => ir.gates[k] === probe.gates[k]));
// ★ 引用泄漏哨兵：若是浅拷贝，上游改了 weights 会静默改到快照上 —— 那就不叫"只读呈现"了
ir.weights.ARC_SENTINEL = 1;
ok('weights 是拷贝而非原引用（快照读到上游改动会是假只读）', probe.weights.ARC_SENTINEL === undefined);
delete ir.weights.ARC_SENTINEL;
// weights 不能是全空的壳（否则"只读呈现"实际什么都没呈现）
let anyWeights = false;
for (const n of g.neurons.values()) if (Object.keys(registry.instanceRow(n).weights).length) anyWeights = true;
ok('探针 kind（water_seeker）确实带权重键（呈现有内容，不是空表）', anyWeights);

// -----------------------------------------------------------------
console.log('\n[4] 前端接线（源码级；剥注释后匹配，防裸匹配命中注释 ⇒ 假绿）');
ok('面板源码引用 d.arc（弧卡片真的吃快照数据）', cliBare.includes('d.arc'));
ok('面板源码引用 d.arcCheck（幽灵 kind 会报警）', cliBare.includes('d.arcCheck'));
// ★ 断点 B 的复发哨兵：instanceRow 早就备好 blurb，实例表却没取 —— 这里是那道闸
ok('面板实例行渲染了 n.blurb（几处漏取都会红）', cliBare.includes('n.blurb'));
ok('面板渲染了弧段表（弧视角的段/实例数/累计触发）',
  cliBare.includes('arcSegRows') || (cliBare.includes('累计触发') && cliBare.includes('弧段')));
ok('面板弧卡片提到了「这条弧」与「已响应」（激活态说得是人话）',
  cliBare.includes('这条弧') && cliBare.includes('已响应'));
// 反向：弧模块不许回 require registry（会成环）
ok('arc.js 不 require registry（单向依赖，防循环 require）',
  !/require\(\s*['"][^'"]*registry['"]\s*\)/.test(arcBare));

// -----------------------------------------------------------------
console.log('\n[5] 唯一口径（⛔ 别让"这条弧"有两份清单，否则两份各说各话）');
const auditBare = auditTool.stripComments(fs.readFileSync(require.resolve('../../tools/qq_neuron_wiring_audit.js'), 'utf8'));
ok('tools/ 的取证脚本从 server/neuron/arc.js 取清单（不再自己写死一份）',
  auditBare.includes('neuron/arc') && !/const ARC_KINDS = \[/.test(auditBare));
const wiringSrc = auditTool.stripComments(fs.readFileSync(require.resolve('./_verify_qq_neuron_wiring.js'), 'utf8'));
ok('接线验证器的 ARC_KINDS 直接来自 arc.js（不经 tools 中转，防导出面一改就静默失联）',
  /neuron\/arc/.test(wiringSrc) && /ARC_KINDS = require/.test(wiringSrc));
// 交叉：tools 与 _verify 两份 ARC_KINDS 必须同口径
ok('取证脚本与验证器拿到的是同一份清单', auditTool.ARC_KINDS.join(',') === arc.KINDS.join(','));

// -----------------------------------------------------------------
console.log('\n[6] 假绿哨兵');
const emptySnap = arc.arcSnapshot([]);
ok('空实例集不崩，且段结构完整（此时"未响应"是正确结论，不是缺数据）',
  Array.isArray(emptySnap.segments) && emptySnap.fired === 0);
ok('空实例集不报恒静息（没实例 ≠ 恒定息，别制造噪音）', emptySnap.silent.length === 0);
ok('stateOf 对 dormant 判为门禁休眠（判词不得越过 core.isDormant 的语义）',
  arc.stateOf({ dormant: true, hibernated: false, membrane: 90, threshold: 50 }).key === 'dormant');
ok('stateOf 对有电位未达阈值的实例判"蓄势"（只读判词不许引入新动力学）',
  arc.stateOf({ dormant: false, hibernated: false, membrane: 10, threshold: 50 }).key === 'primed');
ok('stateOf 对零电位的实例判"静息"',
  arc.stateOf({ dormant: false, hibernated: false, membrane: 0, threshold: 50 }).key === 'idle');
ok('stateOf 对 CPU 休眠的实例判"CPU 休眠"（休眠态不得被当成"在响"）',
  arc.stateOf({ dormant: false, hibernated: true, membrane: 90, threshold: 50 }).key === 'hibernated');
// 反向哨兵：把弧清单塞一个不存在的 kind，交叉核对必须红（否则面板会列幽灵念头）
ok('crossCheck 对幽灵 kind 会红（反向验证：这条断言不是在假绿）',
  arc.crossCheck(['water_seeker']).ok === false);

console.log(`\n====== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
