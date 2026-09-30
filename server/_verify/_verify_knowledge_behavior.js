'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何 server 模块之前设定），与真实 .data 完全隔离（docs/27 §3.3）——
const _vbFs = require('fs');
const _vbOs = require('os');
const _vbPath = require('path');
const SANDBOX = _vbFs.mkdtempSync(_vbPath.join(_vbOs.tmpdir(), 'mud-knowledge-behavior-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vbFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ============================================================================
// _verify_knowledge_behavior.js —— H1 · 知识驱动行为读口切换（docs/39）
// ----------------------------------------------------------------------------
// C2 此前只是"镜像写"：落坑 → knowledge.emit 登记 trap_location 账本，但象群实际避让/换道
//   仍读 fauna 本地 h.memory.dangers。本验证器钉住 H1 把**避让读口**切到由知识项驱动：
//
//   [1] 端到端·正向：落坑 → trap_location 知识项产生 →
//         ① herdDangerList 非空（避让读口吃到知识项）② dangerRefusal 真拒行（实际绕开）
//         ③ 二次落坑 weight≥2 → abandonWaterFor 真被触发（实际换道）
//         ④ herd_trap_avoid 绕行念头 firing（念头与走道同读一个账本，闭环）。
//   [2] 负例·无知识：本地有记险点但知识账本里**没有**本群 trap_location 项 ⇒
//         herdDangerList 空 ⇒ dangerRefusal=null ⇒ 象群照常走旧道、不绕行（C3 负例 / 铁律 8）。
//   [3] 开关回退：config.knowledge.driveHerdDetour=false ⇒ 无视账本，退回旧 h.memory.dangers 管道，
//         行为与切换前逐字节一致。
//   [4] 铁律 4：群全灭 recordExtinction → onCarrierDead 摘挂 ⇒ have() 空，陷阱知识不跨代继承。
// ============================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ FAIL: ' + label + (detail == null ? '' : ' — ' + detail)); }
}

const world = require('../world');
const fauna = require('../fauna');
const knowledge = require('../knowledge');
const CONFIG = require('../config');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { makeHerdTrapAvoidNeuron } = require('../neuron/core');
world.init();

console.log('\n====== H1 · 知识驱动象群绕行读口切换验证 ======');

// 开关真值保存（[3] 测完恢复）
const _origSwitch = CONFIG.config.knowledge && CONFIG.config.knowledge.driveHerdDetour;

// ---------- [1] 端到端·正向 ----------
console.log('\n[1] 端到端：落坑 → 知识项 → 绕行念头 firing + 实际拒行/换道');
{
  const mammoths = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
  check('地图上有活着的猛犸象群', mammoths.length >= 1, mammoths.length + ' 群');
  const h = mammoths[0];
  const water = h.circuitWater;
  check('该象群有兽道水源（落靶点）', !!water, water && water.name || '?');
  fauna.drainNotices();
  const now = Date.now();

  // 首次落坑（weight=1）：recordDanger 写本地记忆 + 镜像 emit trap_location
  fauna.recordDanger(h, water.x, water.y, now);
  const mine = knowledge.have({ kind: 'herd', id: h.id }, { kind: knowledge.KIND.TRAP_LOCATION });
  check('落坑后 knowledge.have(本群,TRAP_LOCATION) 非空（知识项已产生）', mine.length >= 1, `count=${mine.length}`);

  // ① 避让读口吃到知识项
  const list = fauna.herdDangerList(h, now);
  check('herdDangerList 非空（避让读口由知识项驱动，含落靶点）',
    list.length >= 1 && list.some(dg => Math.abs(dg.x - water.x) <= 15 && Math.abs(dg.y - water.y) <= 15),
    `len=${list.length}`);

  // ② 实际拒行：下一站若是落靶点 → 拒绝前进（绕开）
  const refused = fauna.dangerRefusal(h, { x: water.x + 5, y: water.y + 5 }, now);
  check('dangerRefusal(落靶点旁) 命中 → 象群会拒绝前进/绕开', !!refused, refused ? '命中' : '未拒行');

  // ④ 绕行念头 firing（与避让读口同读 knowledge.have，闭环）
  const n = makeHerdTrapAvoidNeuron('herd_detour_h1', h.id);
  const sig = normalize(DENDRITES.KNOWLEDGE_TRAP, mine);
  check('喂给神经元的 KNOWLEDGE_TRAP 信号 >0', sig > 0, `sig=${sig}`);
  for (let i = 0; i < 4; i++) n.step(300, { [DENDRITES.KNOWLEDGE_TRAP]: sig });
  const fired = n.checkFire(now + 4 * 300 * 1000);
  check('有陷阱知识 → herd_trap_avoid 绕行念头 firing', fired !== null, `E=${n.membrane.toFixed(1)}`);

  // ③ 二次落坑（同地反复损失）→ weight≥2 永久记险 → abandonWaterFor 真被触发（实际换道）
  fauna.drainNotices();
  const hadWaterBefore = !!(h.memory && h.memory.abandonedWater);
  fauna.recordDanger(h, water.x, water.y, Date.now());
  const notices = fauna.drainNotices();
  check('二次落坑后 abandonWaterFor 被触发（mem.abandonedWater 记下弃水点）',
    !!h.memory.abandonedWater, h.memory.abandonedWater ? '已记弃水' : '未触发换道');
  check('有"换道/再不肯走老路"广播',
    notices.some(x => x.type === 'herd_memory' && /换|老路/.test(x.text)),
    notices.map(x => x.text).join('|'));
  check('换道不广播现代词/数字',
    notices.every(x => !/[0-9]/.test(x.text.replace(/【荒原】/, ''))));
}

// ---------- [2] 负例·无知识 ----------
console.log('\n[2] 负例：本地有记险点但知识账本无本群 trap_location 项 → 不绕行（照常走旧道）');
{
  const synth = {
    id: 'herd_h1_no_knowledge', mapId: 99991, kind: 'mammoth', name: '合成无知识群', sizeText: '十余头',
    x: 600, y: 300, homeX: 600, homeY: 300, roamRadius: 130, mode: 'grazing',
    targetX: 600, targetY: 300, nextMoveAt: Date.now() + 3600e3, updatedAt: Date.now(),
    count: 3, capacity: 12, ages: { female: { elder: 2 }, male: { elder: 1 } },
    circuitWater: null, circuit: null, circuitIdx: 0, circuitTravel: false,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
  fauna.state.herds.push(synth);
  // 手动塞一条本地永久记险点，但**不**调 recordDanger ⇒ 知识账本里没有它的 trap_location 项
  synth.memory.dangers.push({ x: 500, y: 200, weight: 2, lastSeenAt: Date.now(), permanent: true });
  const known = knowledge.have({ kind: 'herd', id: synth.id }, { kind: knowledge.KIND.TRAP_LOCATION });
  check('前置：知识账本里本群确实没有 trap_location 项（have 空）', known.length === 0, `count=${known.length}`);

  CONFIG.config.knowledge.driveHerdDetour = true; // 确保新管道
  const list = fauna.herdDangerList(synth, Date.now());
  check('driveHerdDetour=true：本地记险点因无知识项被 gate 掉 ⇒ herdDangerList 空',
    list.length === 0, `len=${list.length}`);
  const refused = fauna.dangerRefusal(synth, { x: 505, y: 205 }, Date.now());
  check('无知识项 ⇒ dangerRefusal=null（象群照常走旧道、不绕行）', refused === null,
    refused ? '竟拒行了' : '放行旧道');
  // 清理
  const i = fauna.state.herds.indexOf(synth); if (i >= 0) fauna.state.herds.splice(i, 1);
}

// ---------- [3] 开关回退 ----------
console.log('\n[3] 开关回退：driveHerdDetour=false ⇒ 走旧 h.memory.dangers 管道');
{
  const synth = {
    id: 'herd_h1_rollback', mapId: 99992, kind: 'mammoth', name: '合成回退群', sizeText: '十余头',
    x: 600, y: 300, homeX: 600, homeY: 300, roamRadius: 130, mode: 'grazing',
    targetX: 600, targetY: 300, nextMoveAt: Date.now() + 3600e3, updatedAt: Date.now(),
    count: 3, capacity: 12, ages: { female: { elder: 2 }, male: { elder: 1 } },
    circuitWater: null, circuit: null, circuitIdx: 0, circuitTravel: false,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
  fauna.state.herds.push(synth);
  synth.memory.dangers.push({ x: 500, y: 200, weight: 2, lastSeenAt: Date.now(), permanent: true });
  const known = knowledge.have({ kind: 'herd', id: synth.id }, { kind: knowledge.KIND.TRAP_LOCATION });
  check('前置：本群同样没有知识项（have 空）', known.length === 0);

  // 关开关：旧管道——本地记忆 alone 就该避让
  CONFIG.config.knowledge.driveHerdDetour = false;
  const list = fauna.herdDangerList(synth, Date.now());
  check('driveHerdDetour=false：herdDangerList 原样返回本地 mem.dangers（旧管道）',
    list.length === 1 && list[0].x === 500, `len=${list.length}`);
  const refused = fauna.dangerRefusal(synth, { x: 510, y: 200 }, Date.now());
  check('关开关 ⇒ dangerRefusal 命中（旧管道照常拒行，行为与切换前一致）', !!refused,
    refused ? '命中' : '未拒行');

  // 恢复新管道，并再确认 [2] 结论一致
  CONFIG.config.knowledge.driveHerdDetour = true;
  check('恢复开关=true 后再次 herdDangerList 空（gate 重新生效）',
    fauna.herdDangerList(synth, Date.now()).length === 0);
  const i = fauna.state.herds.indexOf(synth); if (i >= 0) fauna.state.herds.splice(i, 1);
}

// ---------- [4] 铁律 4：群灭知识灭失、不跨代 ----------
console.log('\n[4] 铁律 4：群全灭摘挂 ⇒ have() 空，陷阱知识不跨代继承');
{
  const synth = {
    id: 'herd_h1_extinct', mapId: 99993, kind: 'mammoth', name: '合成将灭群', sizeText: '十余头',
    x: 600, y: 300, homeX: 600, homeY: 300, roamRadius: 130, mode: 'grazing',
    targetX: 600, targetY: 300, nextMoveAt: Date.now() + 3600e3, updatedAt: Date.now(),
    count: 3, capacity: 12, ages: { female: { elder: 2 }, male: { elder: 1 } },
    circuitWater: null, circuit: null, circuitIdx: 0, circuitTravel: false,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 },
    status: 'stable', goneAt: 0
  };
  fauna.state.herds.push(synth);
  const now = Date.now();
  fauna.recordDanger(synth, 480, 220, now);
  check('落坑后 have(本群) 非空（群活着时知道这处坑）',
    knowledge.have({ kind: 'herd', id: synth.id }, { kind: knowledge.KIND.TRAP_LOCATION }).length >= 1);
  // 群全灭（recordExtinction 内部即调 knowledge.onCarrierDead；此处直接调同一入口）
  synth.status = 'gone';
  knowledge.onCarrierDead({ kind: 'herd', id: synth.id });
  check('群全灭后 have(本群) 空（知识随群灭失，不借尸还魂）',
    knowledge.have({ kind: 'herd', id: synth.id }, { kind: knowledge.KIND.TRAP_LOCATION }).length === 0);
  // 新群不是载体：同坐标再被别群发现 = 新 kid，旧墓碑不复活
  const i = fauna.state.herds.indexOf(synth); if (i >= 0) fauna.state.herds.splice(i, 1);
}

// 还原开关真值
if (CONFIG.config.knowledge) CONFIG.config.knowledge.driveHerdDetour = _origSwitch;

console.log(`\n====== _verify_knowledge_behavior: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======`);
process.exit(fail ? 1 : 0);
