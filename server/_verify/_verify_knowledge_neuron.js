'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何 server 模块之前设定），与真实 .data 完全隔离 ——
const _knFs = require('fs');
const _knOs = require('os');
const _knPath = require('path');
const SANDBOX = _knFs.mkdtempSync(_knPath.join(_knOs.tmpdir(), 'mud-knowledge-neuron-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _knFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ============================================================================
// _verify_knowledge_neuron.js —— C3 · 知识反哺行为神经元
// ----------------------------------------------------------------------------
// 钉住 docs/19 §4.4「神经元读写知识」：有知识项 → 念头 → 行为（叙事/换道）；
//   无知识项 → 对应 kind 永不 firing（核心负例，同 seed_curious 无芽不 firing）。
//
// 覆盖：
//   [1] 树突归一化：KNOWLEDGE_TRAP / KNOWLEDGE_THREAT 空数组→0、有知识→60~100；
//   [2] 端到端·象群：fauna.recordDanger 落坑 ⇒ trap_location 知识 ⇒ herd_trap_avoid 起绕行念头；
//   [3] 负例·象群：本群无陷阱知识 ⇒ KNOWLEDGE_TRAP=0 ⇒ gates 关 ⇒ 长时间也零 firing；
//   [4] 端到端·部落：emit threat_warning 情报 ⇒ tribe_vigilant 起戒备念头；
//   [5] 负例·部落：玩家无威胁知识 ⇒ 长时间零 firing；
//   [6] 注册目录 / 轴突：两 kind 已登记、有 gates、pickFor 有输出。
// ============================================================================

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ FAIL: ' + label + (detail == null ? '' : ' — ' + detail)); }
}

const { DENDRITES, normalize } = require('../neuron/dendrites');
const { SCHEMES } = require('../neuron/schemes');
const { AXONS, pickFor } = require('../neuron/axons');
const registry = require('../neuron/registry');
const {
  makeHerdTrapAvoidNeuron, makeTribeVigilantNeuron,
} = require('../neuron/core');
const knowledge = require('../knowledge');

// 端到端部分需要 world+fauna 真实落坑产生 trap_location 知识
const world = require('../world');
const fauna = require('../fauna');
world.init();

console.log('\n====== C3 · 知识反哺行为神经元验证 ======');

// ------- [1] 树突归一化 -------
console.log('\n[1] 知识树突归一化');
check('KNOWLEDGE_TRAP 空数组 → 0（不知道有坑）', normalize(DENDRITES.KNOWLEDGE_TRAP, []) === 0);
check('KNOWLEDGE_TRAP null → 0', normalize(DENDRITES.KNOWLEDGE_TRAP, null) === 0);
check('KNOWLEDGE_THREAT 空数组 → 0', normalize(DENDRITES.KNOWLEDGE_THREAT, []) === 0);
{
  const one = normalize(DENDRITES.KNOWLEDGE_TRAP, [{ payload: { weight: 1 } }]);
  check('知道一处坑(weight=1) → 60（够开门+起念头）', one === 60, `got ${one}`);
}
{
  const two = normalize(DENDRITES.KNOWLEDGE_TRAP, [
    { payload: { weight: 1 } }, { payload: { weight: 2 } },
  ]);
  // 基数60 + 多一处10 + weight>=2 加15 = 85
  check('知道两处/吃过代价(weight=2) → 85', two === 85, `got ${two}`);
}

// ------- [2] 端到端·象群：落坑知识 → 绕行念头 -------
console.log('\n[2] 端到端：象群落坑知识 → herd_trap_avoid 绕行念头');
{
  const mammoths = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
  check('地图上有活着的猛犸象群', mammoths.length >= 1, mammoths.length + ' 群');
  const h = mammoths[0];
  fauna.drainNotices();
  const now = Date.now();
  fauna.recordDanger(h, h.x + 10, h.y + 10, now);   // C2：落坑 ⇒ emit trap_location
  const mine = knowledge.have({ kind: 'herd', id: h.id }, { kind: knowledge.KIND.TRAP_LOCATION });
  check('落坑后 knowledge.have(本群,TRAP_LOCATION) 非空（知识项已产生）', mine.length >= 1,
    `count=${mine.length}`);

  // 用本群真实知识数组喂神经元（同 worldTick.getHerdSignals 的喂法）
  const n = makeHerdTrapAvoidNeuron('herd_detour_verify', h.id);
  const sig = normalize(DENDRITES.KNOWLEDGE_TRAP, mine);
  check('喂给神经元的 KNOWLEDGE_TRAP 信号 >0（知道有坑）', sig > 0, `sig=${sig}`);
  // 生产频率每 900s 一步；连走几步让 E → E_inf
  for (let i = 0; i < 4; i++) n.step(300, { [DENDRITES.KNOWLEDGE_TRAP]: sig });
  const fired = n.checkFire(now + 4 * 300 * 1000);
  check('有陷阱知识 → 绕行念头 firing', fired !== null, `E=${n.membrane.toFixed(1)}`);
  check('轴突 = HERD_DETOUR', !!fired && pickFor('herd_trap_avoid', fired.strength) === AXONS.HERD_DETOUR,
    fired ? pickFor('herd_trap_avoid', fired.strength) : '未触发');
}

// ------- [3] 负例·象群：无陷阱知识 → 永不 firing -------
console.log('\n[3] 负例：本群无陷阱知识 → herd_trap_avoid 零 firing（核心断言）');
{
  // 选一个从没落过坑的群（或新建一个裸神经元，have() 恒空）
  const n = makeHerdTrapAvoidNeuron('herd_detour_neg', 'no-such-herd-xyz');
  const empty = knowledge.have({ kind: 'herd', id: 'no-such-herd-xyz' }, { kind: knowledge.KIND.TRAP_LOCATION });
  check('have() 空（该群不知道任何坑）', empty.length === 0);
  const sig = normalize(DENDRITES.KNOWLEDGE_TRAP, empty);
  check('KNOWLEDGE_TRAP 信号 = 0', sig === 0, `sig=${sig}`);
  // 长时间快进（模拟很久）：gate 关 ⇒ 膜电位回静息，永不 firing
  let firedOnce = false;
  for (let i = 0; i < 60; i++) {
    n.step(300, { [DENDRITES.KNOWLEDGE_TRAP]: sig });
    if (n.checkFire(1_000_000 + i * 300_000)) { firedOnce = true; break; }
  }
  check('无知识时长时间模拟仍零 firing（gate 关 → 静息）', !firedOnce && n.membrane < 1,
    `E=${n.membrane.toFixed(2)}`);
}

// ------- [4] 端到端·部落：威胁预警 → 戒备念头 -------
console.log('\n[4] 端到端：threat_warning 情报 → tribe_vigilant 戒备念头');
{
  knowledge.emit({
    kind: knowledge.KIND.THREAT_WARNING,
    topic: 'humans:near-watering-hole',
    payload: { note: '水洼边见过生人', weight: 1 },
    carriers: [{ kind: 'player', id: 'vig_probe_p' }],
    nowMs: Date.now(),
  });
  const mine = knowledge.have({ kind: 'player', id: 'vig_probe_p' }, { kind: knowledge.KIND.THREAT_WARNING });
  check('emit 后 have(本玩家,THREAT_WARNING) 非空', mine.length >= 1, `count=${mine.length}`);
  const n = makeTribeVigilantNeuron('tribe_vig_probe', 'vig_probe_p');
  const sig = normalize(DENDRITES.KNOWLEDGE_THREAT, mine);
  check('KNOWLEDGE_THREAT 信号 >0', sig > 0, `sig=${sig}`);
  for (let i = 0; i < 4; i++) n.step(300, { [DENDRITES.KNOWLEDGE_THREAT]: sig });
  const fired = n.checkFire(Date.now() + 4 * 300 * 1000);
  check('有威胁预警 → 戒备念头 firing', fired !== null, `E=${n.membrane.toFixed(1)}`);
  check('轴突 = TRIBE_VIGILANT', !!fired && pickFor('tribe_vigilant', fired.strength) === AXONS.TRIBE_VIGILANT,
    fired ? pickFor('tribe_vigilant', fired.strength) : '未触发');
}

// ------- [5] 负例·部落：无威胁知识 → 永不 firing -------
console.log('\n[5] 负例：玩家无威胁知识 → tribe_vigilant 零 firing');
{
  const n = makeTribeVigilantNeuron('tribe_vig_neg', 'no-threat-player');
  const empty = knowledge.have({ kind: 'player', id: 'no-threat-player' }, { kind: knowledge.KIND.THREAT_WARNING });
  const sig = normalize(DENDRITES.KNOWLEDGE_THREAT, empty);
  check('KNOWLEDGE_THREAT 信号 = 0', sig === 0);
  let firedOnce = false;
  for (let i = 0; i < 60; i++) {
    n.step(300, { [DENDRITES.KNOWLEDGE_THREAT]: sig });
    if (n.checkFire(2_000_000 + i * 300_000)) { firedOnce = true; break; }
  }
  check('无威胁知识时长时间仍零 firing', !firedOnce && n.membrane < 1, `E=${n.membrane.toFixed(2)}`);
}

// ------- [6] 注册目录 / 轴突 / gates 纪律 -------
console.log('\n[6] 注册目录与施工纪律');
const audit = registry.audit();
check('registry.audit() 通过（两新 kind 已登记）', audit.ok, audit.errors.join('; '));
for (const k of ['herd_trap_avoid', 'tribe_vigilant']) {
  check(`schemes.${k} 已注册`, !!SCHEMES[k]);
  check(`schemes.${k} 有 gates（前提条件）`, !!(SCHEMES[k] && SCHEMES[k].gates && Object.keys(SCHEMES[k].gates).length));
  check(`schemes.${k} 除知识 dendrite 外无其他正权重（防"没知识也被推过阈值"）`,
    SCHEMES[k] && Object.entries(SCHEMES[k].weights).filter(([_, w]) => w > 0).length === 1);
  check(`pickFor('${k}',50) 有轴突输出`, pickFor(k, 50) !== null);
}
// 族别：仍是 A（行为决策），domain=知识反哺
check('herd_trap_avoid 归 A 族·知识反哺域',
  registry.metaOf('herd_trap_avoid').family === 'A' && registry.metaOf('herd_trap_avoid').domain === '知识反哺');
check('tribe_vigilant 归 A 族·知识反哺域',
  registry.metaOf('tribe_vigilant').family === 'A' && registry.metaOf('tribe_vigilant').domain === '知识反哺');

console.log(`\n====== _verify_knowledge_neuron: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======`);
process.exit(fail ? 1 : 0);
