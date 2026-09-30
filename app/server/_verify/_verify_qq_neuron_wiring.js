'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _qFs = require('fs');
const _qOs = require('os');
const _qPath = require('path');
const SANDBOX = _qFs.mkdtempSync(_qPath.join(_qOs.tmpdir(), 'mud-qq-wire-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _qFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_qq_neuron_wiring.js —— QQ-5：这条弧该响的念头，有没有真响？
// ---------------------------------------------------------------------------
// 【它防的是什么】本项目最贵的缺陷类是「写了没接线」：kind 注册了、实例建了、
//   信号喂了，写的人以为它在工作，可它**没有任何出口**（pickFor 返回 null ⇒
//   firing 完直接丢掉）或**永远进不了门**（门控键在另一条 feeder 上喂，它拿不到）。
//   两种情况都是"全部断言照样绿"的死静默。2026-09-26 本弧查出两个实例，本文件把它们钉死。
//
// 【三条断言线】
//   ① 出口线 —— 每条 kind firing 之后有地方接；本轮修的两个（trap_setter / meat_process）
//      必须真能发声，且文案不许谎报"替你动手了"（⛔ 只提点、不代劳）。
//   ② 喂线线 —— 权重/门控用到的每个键，在**这条 kind 实际会走到的 feeder**上有喂。
//      扫描逻辑复用 tools/qq_neuron_wiring_audit.js，避免两份算法各说各话。
//   ③ 白名单 —— 已知未接线的 (kind → 键) 清单；清单外的**新增**缺陷一律判红。
//      ⚠️ 修好一条就从 KNOWN_* 里删掉并补一条真修的断言，别让白名单变成遮羞布。
//
// 反向验证（2026-09-26）：把 meat_attract 的喂线注掉 ⇒ 第 2 组红；
//   把 KIND_TO_AXONS.trap_setter 删掉 ⇒ 第 1 组红。两条都验过再合入。
const world = require('../world');
const neuron = require('../neuron');
const constraints = require('../neuron/constraints');
const { AXONS, KIND_TO_AXONS, pickFor } = require('../neuron/axons');
const { DENDRITES } = require('../neuron/dendrites');
const audit = require('../../tools/qq_neuron_wiring_audit');
const { SCHEMES, registry, FED, KIND_SCOPE, feederOf } = audit;
// QQ-10：弧的 kind 清单唯一口径在 `server/neuron/arc.js`。
// ⚠️ 不从 audit.ARC_KINDS 取中转 —— 那样又多一层"导出面改了就静默失联"的死链。
const ARC_KINDS = require('../neuron/arc').KINDS;

// ★ 弧上的两个 neuron：喂线 + 出口，本轮一起补齐（详见各自注释）
const ARC_FIXED = ['trap_setter', 'meat_process'];

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

// ======================================================================
section('1. 出口线：firing 之后有没有地方接');
// ======================================================================
for (const kind of ARC_FIXED) {
  const allowed = KIND_TO_AXONS[kind] || [];
  ok(`KIND_TO_AXONS 登记了 ${kind}（${allowed.length} 条）`, allowed.length > 0);
  const axon = pickFor(kind, 90);
  ok(`${kind} 的 pickFor 非空（不再返回 null 静默失败）`, typeof axon === 'string' && axon.length > 0, String(axon));
}

// —— 端到端：真的 step 到 firing，再真的经过约束外壳拿到一段话 ——
const fakeCtxFor = (id) => ({
  world: { state: { players: new Map([[id, { id, name: '阿石', online: false, life: {} }]]) } },
  hostingPolicy: 'sustain',
});
// kind → core.js 里的工厂名（⛔ 别用名字模糊匹配：'meat_process' 在
//   `makeMeatProcessNeuron` 里根本不存在下划线，模糊匹配会静默返回 undefined）
const FACTORY = {
  meat_process: 'makeMeatProcessNeuron',
  trap_setter: 'makeTrapSetterNeuron',
};
function fireAndHandle(kind, signals) {
  const factory = require('../neuron/core');
  const mk = factory[FACTORY[kind]];
  const inst = mk('qqwire_' + kind, 'p_qqwire');
  inst.membrane = 0; inst.lastFireAt = null;
  inst.step(3600, signals);
  const fired = inst.checkFire(Date.now() + 3600 * 1000);
  if (!fired) return { fired: false };
  const axon = pickFor(kind, fired.strength);
  const res = axon ? constraints.handle(axon, inst, fakeCtxFor('p_qqwire')) : null;
  return { fired: true, axon, res };
}
{
  const mp = fireAndHandle('meat_process', {
    [DENDRITES.MEAT_ATTRACT]: 100, [DENDRITES.HOSTED]: 100,
    [DENDRITES.FIRE_NEAR]: 0, [DENDRITES.IN_SHELTER]: 0, [DENDRITES.FATIGUE]: 0,
  });
  ok('meat_process：喂足信号后真 firing', mp.fired, JSON.stringify(mp).slice(0, 120));
  ok('meat_process：firing 后经约束外壳拿到文案（不再哑掉）', !!(mp.res && mp.res.ok && mp.res.notice),
     mp.res ? JSON.stringify(mp.res).slice(0, 160) : 'no axon');
  const txt = (mp.res && mp.res.notice) || '';
  ok('meat_process：文案不谎报"替你加工了"（⛔ 只提点、不代劳）',
     !/替你|帮你|已经.*(熏|晾|冻|存好|处理好)/.test(txt), txt);

  const ts = fireAndHandle('trap_setter', {
    [DENDRITES.HERD_NEARBY]: 100, [DENDRITES.HOSTED]: 100,
    [DENDRITES.FATIGUE]: 0, [DENDRITES.IN_SHELTER]: 0,
  });
  ok('trap_setter：喂足信号后真 firing', ts.fired, JSON.stringify(ts).slice(0, 120));
  ok('trap_setter：firing 后经约束外壳拿到文案', !!(ts.res && ts.res.ok && ts.res.notice),
     ts.res ? JSON.stringify(ts.res).slice(0, 160) : 'no axon');
  const txt2 = (ts.res && ts.res.notice) || '';
  ok('trap_setter：文案不谎报"替你挖了坑"',
     !/替你|帮你|已经.*挖好|自动设/.test(txt2), txt2);
}

// —— 全库扫描：每条 kind 都该有出口（C3 已把 seed_curious/shelter_repair/medical_treat 补上 ⇒ 不应再有无出口）——
{
  const dead = registry.listKinds().filter(k => !audit.GLOBAL_KINDS.has(k) && !(KIND_TO_AXONS[k] || []).length);
  ok('全库无出口的 kind 已清零（C3 补过 seed_curious / shelter_repair / medical_treat）',
     dead.length === 0, '仍无出口：' + dead.join(', '));
}

// ======================================================================
section('1.5. C3 无出口补全：seed_curious / shelter_repair / medical_treat');
// ======================================================================
// 这 3 个 kind 注册 / 建实例 / 喂信号都齐，唯独缺 axon ⇒ firing 静默失败。
// 本轮补上出口（axon + 叙事 handler），并补上 medical_treat 缺失的 camp 喂线。
// 纪律同 N1/N2：只提点、不代劳（action 恒 null）。
const C3_FIXED = ['seed_curious', 'shelter_repair', 'medical_treat'];
const C3_FACTORY = {
  seed_curious: 'makeSeedCuriousNeuron',
  shelter_repair: 'makeShelterRepairNeuron',
  medical_treat: 'makeMedicalTreatNeuron',
};
for (const kind of C3_FIXED) {
  const allowed = KIND_TO_AXONS[kind] || [];
  ok(`C3 KIND_TO_AXONS 登记了 ${kind}（${allowed.length} 条）`, allowed.length > 0);
  const axon = pickFor(kind, 90);
  ok(`C3 ${kind} 的 pickFor 非空（不再返回 null 静默失败）`, typeof axon === 'string' && axon.length > 0, String(axon));
}

// 出口 handler：firing 后经约束外壳拿到一段叙事，且绝不代劳（action 必须为空）
function c3Ctx(shelterId) {
  const players = new Map();
  players.set('p_c3', { id: 'p_c3', name: '阿石', online: false, life: { inShelter: true, wounded: true, illness: false, health: 40 } });
  return {
    world: { state: { players } },
    hostingPolicy: 'sustain',
    defense: { getShelters: () => [], fortFor: () => ({ branches: [], stones: [] }) },
    hostedShelterPlayers: shelterId ? { [shelterId]: [] } : {},
  };
}
function fireC3(kind, signals) {
  const factory = require('../neuron/core');
  const inst = factory[C3_FACTORY[kind]]('c3_' + kind, 'p_c3');
  inst.membrane = 0; inst.lastFireAt = null;
  inst.step(3600, signals);
  const fired = inst.checkFire(Date.now() + 3600 * 1000);
  if (!fired) return { fired: false };
  const axon = pickFor(kind, fired.strength);
  const res = axon ? constraints.handle(axon, inst, c3Ctx('shelter_x')) : null;
  return { fired: true, axon, res };
}
for (const kind of C3_FIXED) {
  const axon = pickFor(kind, 90);
  const res = constraints.handle(axon, { kind, id: 'c3_' + kind, playerId: 'p_c3', shelterId: 'shelter_x' }, c3Ctx('shelter_x'));
  ok(`C3 ${kind}：约束外壳返回 ok（念头能发声）`, !!(res && res.ok), res ? JSON.stringify(res).slice(0, 160) : 'no axon');
  ok(`C3 ${kind}：handler 给出叙事文案`, !!(res && res.notice), res ? JSON.stringify(res).slice(0, 160) : 'no axon');
  ok(`C3 ${kind}：文案不谎报"替你动手了"（⛔ 只提点、不代劳）`, !!(res && res.action === null), res ? 'action=' + String(res.action) : 'no axon');
}

// 端到端：喂足信号后，camp 级俩 kind 真 firing 且经约束外壳拿到文案
{
  const sr = fireC3('shelter_repair', {
    [DENDRITES.OBSTACLE_GAP]: 100, [DENDRITES.FIRE_OUT]: 100,
    [DENDRITES.HOSTED_COUNT]: 100, [DENDRITES.HOSTED]: 100,
  });
  ok('C3 shelter_repair：喂足信号后真 firing', sr.fired, JSON.stringify(sr).slice(0, 120));
  ok('C3 shelter_repair：firing 后经约束外壳拿到文案（不再哑掉）', !!(sr.res && sr.res.ok && sr.res.notice),
     sr.res ? JSON.stringify(sr.res).slice(0, 160) : 'no axon');

  const mt = fireC3('medical_treat', {
    [DENDRITES.WOUNDED]: 100, [DENDRITES.ILLNESS]: 100, [DENDRITES.HEALTH]: 100,
    [DENDRITES.IN_SHELTER]: 100, [DENDRITES.HOSTED]: 100,
  });
  ok('C3 medical_treat：喂足信号后真 firing（此前因缺喂线永不 firing）', mt.fired, JSON.stringify(mt).slice(0, 120));
  ok('C3 medical_treat：firing 后经约束外壳拿到文案', !!(mt.res && mt.res.ok && mt.res.notice),
     mt.res ? JSON.stringify(mt.res).slice(0, 160) : 'no axon');
}

// 喂线线：C3 各 kind 的权重/门控键，在它实际会走到的 feeder 上必须全部有喂
{
  for (const kind of C3_FIXED) {
    const s = SCHEMES[kind] || {};
    const need = [...Object.keys(s.weights || {}), ...Object.keys(s.gates || {})];
    const feeder = feederOf(kind, s);   // 审计的 KIND_SCOPE：seed_curious→player / 另俩→camp
    const miss = need.filter(k => !FED[feeder].has(k));
    ok(`C3 ${kind}（走 ${feeder}）的 ${need.length} 个键全部有喂`, miss.length === 0, '缺：' + miss.join(', '));
  }
}

// ======================================================================
section('2. 喂线线：门控/权重用到的键，在这条 kind 会走到的 feeder 上有喂');
// ======================================================================
{
  const ALL_FED = new Set();
  for (const set of Object.values(FED)) for (const k of set) ALL_FED.add(k);

  // 本轮修的两条：必须**全键齐**，一条都不许缺。
  //   ⚠️ 这条静态检查只能证明"有喂线"，证明不了"喂的是有效值"——把 `sig[D.MEAT_ATTRACT]`
  //      改成硬编码 0，它照样绿（2026-09-26 反向验证实测：只有第 3 组那条端到端会红）。
  //      所以"值对不对"由第 3 组兜底，静态这层只负责防"键根本没人写"。
  for (const kind of ARC_FIXED) {
    const s = SCHEMES[kind] || {};
    const need = [...Object.keys(s.weights || {}), ...Object.keys(s.gates || {})];
    const feeder = feederOf(kind, s);
    const miss = need.filter(k => !FED[feeder].has(k));
    ok(`${kind}（走 ${feeder}）的 ${need.length} 个键全部有喂`, miss.length === 0, '缺：' + miss.join(', '));
  }

  // 全弧扫描：新的缺喂一律判红
  const KNOWN_MISSING = new Set([
    'forage_broaden|large_prey_scarcity', 'forage_broaden|small_prey_avail',
    'selective_hunt_hint|herd_fitness',
    'ecology_consensus|season_phase',
    'herd_migrate_pressure|migration_window', 'herd_migrate_pressure|prey_density', 'herd_migrate_pressure|temp_trend',
    'winter_scarcity|season_phase', 'winter_scarcity|prey_density', 'winter_scarcity|birth_rate_current',
    'predator_follow_prey|prey_density', 'predator_follow_prey|herd_fitness', 'predator_follow_prey|scavenger_attract',
    'scavenger_attracted|night', 'scavenger_attracted|season_phase', 'scavenger_attracted|corpse_exposed',
    'prey_flight_stress|night', 'prey_flight_stress|predator_near', 'prey_flight_stress|prey_density',
    'seasonal_breeder|breed_window', 'seasonal_breeder|birth_rate_current',
    'corpse_hygiene|corpse_exposed',
  ]);
  const fresh = [];
  for (const kind of ARC_KINDS) {
    const s = SCHEMES[kind] || {};
    const need = [...Object.keys(s.weights || {}), ...Object.keys(s.gates || {})];
    if (!need.length) continue;
    const feeder = feederOf(kind, s);
    for (const key of need) {
      if (FED[feeder].has(key)) continue;
      if (!KNOWN_MISSING.has(`${kind}|${key}`)) fresh.push(`${kind}|${key}（${feeder} 未喂）`);
    }
  }
  ok('没有白名单之外的新增缺喂（已知未接线的 21 条保持原样，修好一条就删一条）',
     fresh.length === 0, fresh.join(' ; '));
}

// ======================================================================
section('3. 端到端：脚下放着鲜肉时，meat_process 真的响过');
// ======================================================================
{
  world.init();
  const defense = require('../defense');
  const pid = 'p_qqwire_meat';
  const now = Date.now();
  // 站在主洞洞心（堆放点懒建在那儿）；⛔ **在线**——`world.command` 有在线门禁（§1.8），
  //   写成离线连"存窖"都发不出，堆放点永远建不起来（这条自己也踩过一次）。
  const cave = defense.getShelters().filter(s => !s.halfBuilt)[0];
  const p = {
    id: pid, name: '阿石',
    x: cave.x + (cave.width || 16) / 2, y: cave.y + (cave.height || 16) / 2,
    online: true, inShelter: true,
    life: { hunger: 50, thirst: 50, fatigue: 0, sleep: 80, dead: false },
    inventory: [{ type: 'food', kind: 'meat', portions: 2, storedAt: now }],
    tutorial: { done: true, completedSteps: [], currentStep: 1 },
  };
  world.state.players.clear();
  world.state.players.set(pid, p);
  // 存窖 ⇒ 懒建成洞内堆放点（与 meatAttraction 同一口径：脚下 60px 内的堆头）
  const rStore = world.command(pid, '存窖');
  ok('存窖把肉放进洞内堆放点', !!(rStore && rStore.ok), JSON.stringify(rStore).slice(0, 160));
  const store = world.storeAt(p).store;
  if (store) { store.items = store.items || []; }

  const attr = require('../defense').meatAttraction(p.x, p.y);
  ok('玩家身边的肉引力度被算出来（meat_attract 门会开）', !!(attr && (attr.stocked || attr.carcass)),
     JSON.stringify(attr));

  // 让 neuron.tick 走真实 getPlayerSignals 分支：跨过 20 分钟冷却与门槛
  let t = now;
  for (let i = 0; i < 4; i++) { t += 25 * 60 * 1000; world.tickDecay(t); }
  const inst = neuron.graph.get('meat_proc_' + pid);
  ok('meat_process 实例存在（ensurePlayerCareNeurons 挂上了）', !!inst);
  ok('★ 脚下有鲜肉 ⇒ meat_process 真的 firing 过（修复前门控恒关、永不 firing）',
     !!(inst && inst.totalFired > 0), inst ? 'totalFired=' + inst.totalFired : 'no instance');
}

console.log(`\n====== QQ 神经元接线验证结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
