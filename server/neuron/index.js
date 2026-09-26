'use strict';
// ======================================================================
// 神经中间件 · 模块入口
// ----------------------------------------------------------------------
// 单例模式（和 smoke.js 同级）：
//   init() / restore()   → 从 .data/neurons.json 恢复状态
//   tick(now, ctxBuilder) → 推进神经元 + 触发约束外壳
//   save()               → 持久化
// ctxBuilder 是回调，由 world.js 注入"信号填充逻辑"和"约束外壳依赖"
// ======================================================================

const fs = require('fs');
const path = require('path');
const persist = require('../store');
const { dataRoot } = require('../_dataRoot');
const { NeuronGraph, makeFireGuardNeuron, makeWaterSeekerNeuron, makeFoodGatherNeuron, makePlayerSleepNeuron, makePlayerWarmthNeuron, makePlayerHealthNeuron, makeCampDefenseNeuron, makeHunterPressureNeuron, makeTrapSetterNeuron, makeMeatProcessNeuron, makeShelterRepairNeuron, makeMedicalTreatNeuron, makeSeedCuriousNeuron, makeFoodRotGuardNeuron, makeNameObserverNeuron, makePredatorFollowPreyNeuron, makeScavengerAttractedNeuron, makeEcosystemCascadeNeuron, makeHerdMigratePressureNeuron, makeWinterScarcityNeuron, makeSeasonalBreederNeuron, makePreyFlightStressNeuron, makeHibernationSeekNeuron, makeOverhuntWarnNeuron, makeCorpseHygieneNeuron, makeForageBroadenNeuron, makeSelectiveHuntHintNeuron, makeTendSproutNeuron, makeDomesticationDriftNeuron, makeEcologyConsensusNeuron, makeKnowledgeSeekEcologyNeuron, makeHerdTrapAvoidNeuron, makeTribeVigilantNeuron } = require('./core');
const { DENDRITES, normalize } = require('./dendrites');
const constraints = require('./constraints');
const registry = require('./registry');
// 注意：civilization 不在此处 require——它加载期会覆写 CFG 的单元门禁 provider，
//   会改变 core.isDormant() 的读路（验证器 _verify_neuron_core [13] 用全局 stage provider 直测）。
//   单元级状态只在 adminSnapshot() 被运营后台调用时才惰性取（见下）。

// 全局/兽群级"世界的念头"kind：不走约束外壳，在事件循环里直接发 notice（同 hunter_pressure）。
// 这些是世界自己的行为倾向，不是玩家行为 ⇒ 没有 action、只有叙事。
const GLOBAL_ECOSYSTEM_KINDS = new Set([
  'hunter_pressure',
  'predator_follow_prey', 'scavenger_attracted', 'ecosystem_cascade',
  'herd_migrate_pressure', 'winter_scarcity',
  'seasonal_breeder', 'prey_flight_stress', 'hibernation_seek',
  'overhunt_warn', 'ecology_consensus',
  // C3 · 象群绕行念头（per-herd，但只发世界叙事，同 prey_flight_stress）
  'herd_trap_avoid',
]);

const NEURON_FILE = path.join(dataRoot(), 'neurons.json');

/** 模块级单例：神经元图 */
const graph = new NeuronGraph();
let initialized = false;
let lastTick = null;

// D1 CONSENSUS_BIAS：群体生态共识校正先验（0-100）。D1 ecology_consensus firing 时写入；
//   axon 语义="只调 dendrite 归一化、不改权重"。stage1 生态类键（PREY_DENSITY 等）尚未在
//   getGlobalSignals 喂线，故 bias 暂只落库、无数值作用对象。
//   TODO（后续生态信号喂线时）：在给 PREY_DENSITY / HERD_FITNESS 等生态键归一化后叠加本 bias
//   （同 dendrites.FIRST_SEED_TRY 的 consensusBotany 口径，满值最多 +10，不新增 dendrite 键）。
let _consensusBias = 0;
function getConsensusBias() { return _consensusBias; }

// ======================================================================
// 生命周期
// ======================================================================

function save() {
  try {
    persist.writeJsonAtomic(NEURON_FILE, {
      savedAt: Date.now(),
      neurons: graph.toState(),
    }, '[neuron] 神经元');
  } catch (e) { /* .data 目录可能不存在，第一次启动正常忽略 */ }
}

function restore() {
  try {
    if (fs.existsSync(NEURON_FILE)) {
      const data = persist.readJson(NEURON_FILE, '[neuron] 神经元') || {};
      graph.restore(data.neurons || []);
      console.log(`[neuron] 神经元已恢复（${graph.size()} 个）`);
    }
    initialized = true;
  } catch (e) {
    console.warn('[neuron] 恢复失败，从零启动：', e.message);
    initialized = true;
  }
}

function init() {
  if (initialized) return;
  restore();
}

// ======================================================================
// 注册 & tick
// ======================================================================

/** 给一个 fire 实体注册守卫神经元（如果还没有） */
function ensureFireGuard(fireId) {
  if (graph.get(`fire_g_${fireId}`)) return;
  graph.add(makeFireGuardNeuron(`fire_g_${fireId}`, fireId));
}

/** 给一个 player 注册照料 + N1/N2 神经元（如果还没有） */
function ensurePlayerCareNeurons(playerId) {
  if (!graph.get(`water_seek_${playerId}`)) {
    graph.add(makeWaterSeekerNeuron(`water_seek_${playerId}`, playerId));
  }
  if (!graph.get(`food_gather_${playerId}`)) {
    graph.add(makeFoodGatherNeuron(`food_gather_${playerId}`, playerId));
  }
  if (!graph.get(`player_sleep_${playerId}`)) {
    graph.add(makePlayerSleepNeuron(`player_sleep_${playerId}`, playerId));
  }
  if (!graph.get(`player_warmth_${playerId}`)) {
    graph.add(makePlayerWarmthNeuron(`player_warmth_${playerId}`, playerId));
  }
  if (!graph.get(`player_health_${playerId}`)) {
    graph.add(makePlayerHealthNeuron(`player_health_${playerId}`, playerId));
  }
  // N1 trap_setter + N2 meat_process（托管自动化任务）
  if (!graph.get(`trap_set_${playerId}`)) {
    graph.add(makeTrapSetterNeuron(`trap_set_${playerId}`, playerId));
  }
  if (!graph.get(`meat_proc_${playerId}`)) {
    graph.add(makeMeatProcessNeuron(`meat_proc_${playerId}`, playerId));
  }
  // L1/L2 完备化：seed_curious（农耕起源的好奇心；没有芽时永不 firing）
  if (!graph.get(`seed_curi_${playerId}`)) {
    graph.add(makeSeedCuriousNeuron(`seed_curi_${playerId}`, playerId));
  }
  // N5 坏食管理（v0.7.21）：身边吃食快坏 → 在线提醒 / 托管自动清掉坏食
  if (!graph.get(`food_rot_${playerId}`)) {
    graph.add(makeFoodRotGuardNeuron(`food_rot_${playerId}`, playerId));
  }
  // 命名观察：附近有已被命名的族人、场景吻合时 → 想起他（轻量叙事，不打扰主循环）
  if (!graph.get(`name_obs_${playerId}`)) {
    graph.add(makeNameObserverNeuron(`name_obs_${playerId}`, playerId));
  }
  // —— 生态库 · 玩家级（M0.4）——
  // C2 弃尸掩埋念头：身边有没埋的尸体 → 提醒/托管自动埋
  if (!graph.get(`corpse_hyg_${playerId}`)) {
    graph.add(makeCorpseHygieneNeuron(`corpse_hyg_${playerId}`, playerId));
  }
  // C3 转广谱念头：大型兽不够 → 试试小动物/植物
  if (!graph.get(`forage_br_${playerId}`)) {
    graph.add(makeForageBroadenNeuron(`forage_br_${playerId}`, playerId));
  }
  // C4 带崽母兽克制念头（纯叙事，不强制）
  if (!graph.get(`cull_hint_${playerId}`)) {
    graph.add(makeSelectiveHuntHintNeuron(`cull_hint_${playerId}`, playerId));
  }
  // C5 照料芽（eraGate:2，stage1 恒 dormant）
  if (!graph.get(`tend_spr_${playerId}`)) {
    graph.add(makeTendSproutNeuron(`tend_spr_${playerId}`, playerId));
  }
  // C6 专采驯化惯性（eraGate:2，stage1 恒 dormant）
  if (!graph.get(`domest_dr_${playerId}`)) {
    graph.add(makeDomesticationDriftNeuron(`domest_dr_${playerId}`, playerId));
  }
  // D2 生态知识查阅念头：换季/异常 → 想去查生态学科
  if (!graph.get(`know_eco_${playerId}`)) {
    graph.add(makeKnowledgeSeekEcologyNeuron(`know_eco_${playerId}`, playerId));
  }
  // C3 部落戒备念头：手里攥着威胁/敌情预警知识 → 夜里多留个心眼（无知识永不 firing）
  if (!graph.get(`tribe_vig_${playerId}`)) {
    graph.add(makeTribeVigilantNeuron(`tribe_vig_${playerId}`, playerId));
  }
}

/** 给一个完整洞注册防御 + N3/N4 神经元（半成品洞不需要） */
function ensureCampDefenseNeurons(shelterId) {
  if (!graph.get(`camp_def_${shelterId}`)) {
    graph.add(makeCampDefenseNeuron(`camp_def_${shelterId}`, shelterId));
  }
  // N3 shelter_repair + N4 medical_treat（camp 级托管自动化）
  if (!graph.get(`shelter_rep_${shelterId}`)) {
    graph.add(makeShelterRepairNeuron(`shelter_rep_${shelterId}`, shelterId));
  }
  if (!graph.get(`medical_trt_${shelterId}`)) {
    graph.add(makeMedicalTreatNeuron(`medical_trt_${shelterId}`, shelterId));
  }
}

/** 确保全局 hunter_pressure 神经元存在（仅一个，绑服务器全局状态）
 *  firing → notice 给全体玩家："荒原上的猛犸好像越来越少了"
 *  不走约束外壳（没有物理 action），直接发 notice */
function ensureHunterPressureGlobal() {
  const id = 'hunter_pressure_global';
  if (!graph.get(id)) {
    graph.add(makeHunterPressureNeuron(id));
  }
}

/** 确保全局生态神经元库单例存在（A 族 + C1 + D1，"世界的念头"）。
 *  这些神经元绑服务器全局生态状态，firing → 直接发全服/叙事 notice，不走约束外壳。 */
function ensureEcosystemGlobal() {
  const singletons = [
    makePredatorFollowPreyNeuron(),
    makeScavengerAttractedNeuron(),
    makeEcosystemCascadeNeuron(),
    makeHerdMigratePressureNeuron(),
    makeWinterScarcityNeuron(),
    makeOverhuntWarnNeuron(),
    makeEcologyConsensusNeuron(),
  ];
  for (const n of singletons) if (!graph.get(n.id)) graph.add(n);
}

/** 给一群兽注册 B 族行为神经元（繁殖/惊逃/冬眠）。
 *  herdId：兽群 id；species：物种名（洞熊才挂冬眠——当前 map 无 cave_bear spawn，恒静息）。
 *  M0 阶段：由 world tick 在 fauna herds 上调用；无 herds 时不注册（不报错）。 */
function ensureHerdNeurons(herdId, species) {
  if (!graph.get(`herd_br_${herdId}`)) {
    graph.add(makeSeasonalBreederNeuron(`herd_br_${herdId}`, herdId));
  }
  if (!graph.get(`herd_alert_${herdId}`)) {
    graph.add(makePreyFlightStressNeuron(`herd_alert_${herdId}`, herdId));
  }
  if (species === 'cave_bear' && !graph.get(`herd_hib_${herdId}`)) {
    graph.add(makeHibernationSeekNeuron(`herd_hib_${herdId}`, herdId));
  }
  // C3：象群绕行念头——本群是否持有陷阱位置知识（knowledge.have 喂线；没知识永不 firing）。
  //   任何有危险记忆的群都挂（mammoth 才有 trap 知识；其余群查 have() 恒空 ⇒ 恒静息）。
  if (!graph.get(`herd_detour_${herdId}`)) {
    graph.add(makeHerdTrapAvoidNeuron(`herd_detour_${herdId}`, herdId));
  }
}

/**
 * 主推进函数（world.js 在 tickDecay 里调用，smoke.tick 之后）
 * @param {number} nowMs 当前时间戳
 * @param {object} deps   { world, smoke, defense, hostingPolicy, explore }
 * @param {function} getFireSignals(fire) → { dendriteKey: value }
 * @param {function} getPlayerSignals(playerId) → { dendriteKey: value }
 * @param {function} getCampSignals(shelterId) → { dendriteKey: value }  【v0.7 P2 新增】
 * @returns {Array} notice 数组
 */
function tick(nowMs, deps, getFireSignals, getPlayerSignals, getCampSignals) {
  if (!initialized) init();
  if (lastTick == null) lastTick = nowMs;
  const dtSec = Math.max(0, Math.min(24 * 3600, (nowMs - lastTick) / 1000));
  lastTick = nowMs;
  const notices = [];

  // 1. 确保所有活动火塘都有守卫神经元
  for (const fire of deps.smoke.fires()) {
    ensureFireGuard(fire.id);
  }
  // 1b. 确保所有活跃玩家都有照料神经元
  for (const player of deps.world.state.players.values()) {
    if (player.life && player.life.dead) continue;
    ensurePlayerCareNeurons(player.id);
  }
  // 1c. 确保所有完整洞都有防御神经元（camp_defense）
  if (deps.defense && deps.defense.getShelters) {
    for (const sh of deps.defense.getShelters()) {
      if (sh.halfBuilt) continue; // 半成品洞不用
      ensureCampDefenseNeurons(sh.id);
    }
  }
  // 1d. 确保全局 hunter_pressure + 生态库全局单例存在
  ensureHunterPressureGlobal();
  ensureEcosystemGlobal();
  // 1e. 遍历兽群注册 B 族行为神经元（繁殖/惊逃/冬眠）。fauna 未注入时跳过（M0 不报错）。
  if (deps.fauna && typeof deps.fauna.allHerds === 'function') {
    for (const herd of deps.fauna.allHerds()) {
      if (!herd || !herd.id) continue;
      ensureHerdNeurons(herd.id, herd.species);
    }
  }

  // 2. 填充信号：fire_guard + player 照料 + camp_defense + 全局
  for (const neuron of graph.neurons.values()) {
    if (neuron.kind === 'fire_guard') {
      const fire = deps.smoke.get(neuron.fireId || neuron.id.replace('fire_g_', ''));
      if (!fire || !fire.burnLeftSec) {
        graph.setSignal(neuron.id, DENDRITES.WOOD_LEFT, 0);
        graph.setSignal(neuron.id, DENDRITES.BURN_URGENCY, 0);
        continue;
      }
      const signals = getFireSignals(fire);
      for (const [k, v] of Object.entries(signals)) graph.setSignal(neuron.id, k, v);

    } else if (getPlayerSignals && neuron.playerId) {
      // 玩家级神经元：所有带 playerId 的都走 getPlayerSignals（water_seeker/food_gather/
      // player_sleep/player_warmth/player_health/trap_setter/meat_process …）
      const signals = getPlayerSignals(neuron.playerId) || {};
      for (const [k, v] of Object.entries(signals)) graph.setSignal(neuron.id, k, v);

    } else if (getCampSignals && neuron.shelterId) {
      // camp 级神经元：所有带 shelterId 的都走 getCampSignals（camp_defense/shelter_repair/medical_treat …）
      const signals = getCampSignals(neuron.shelterId) || {};
      for (const [k, v] of Object.entries(signals)) graph.setSignal(neuron.id, k, v);

    } else if (neuron.herdId && deps.getHerdSignals) {
      // C3 · per-herd 信号：本群专属知识（KNOWLEDGE_TRAP）+ 复用全局生态信号。
      //   放在全局分支之前：带 herdId 的群念头走这里；worldTick 注入的 getHerdSignals
      //   = getGlobalSignals() + 本群 have() 知识数组（现有 B 族群神经元照拿全局信号，不回归）。
      const rawSignals = deps.getHerdSignals(neuron.herdId) || {};
      for (const [k, raw] of Object.entries(rawSignals)) graph.setSignal(neuron.id, k, normalize(k, raw));

    } else if (GLOBAL_ECOSYSTEM_KINDS.has(neuron.kind) && deps.getGlobalSignals) {
      // 全局/兽群级"世界的念头"（hunter_pressure + 生态库 A/B/C1/D1 族）：
      // 走 deps.getGlobalSignals 取世界生态信号，统一过 normalize 归一化。
      const rawSignals = deps.getGlobalSignals() || {};
      for (const [k, raw] of Object.entries(rawSignals)) {
        graph.setSignal(neuron.id, k, normalize(k, raw));
      }
    }
  }

  // 3. 推进神经元（G1 仲裁层：读 deps.worldSignals 传给 core.tick）
  const events = graph.tick(dtSec, nowMs, { worldSignals: deps.worldSignals });

  // 4. 约束外壳处理（ctx 里注入 defense + hostedShelterPlayers 给 camp_defense handler 用）
  const ctx = { ...deps };
  if (deps.defense && deps.world && deps.defense.getShelters) {
    ctx.hostedShelterPlayers = {};
    for (const sh of deps.defense.getShelters()) {
      if (sh.halfBuilt) continue;
      const cx = sh.x + (sh.width || 16) / 2;
      const cy = sh.y + (sh.height || 16) / 2;
      const hosted = [];
      for (const p of deps.world.state.players.values()) {
        if (p.online || (p.life && p.life.dead)) continue;
        if (p.life && !p.life.inShelter) continue;
        if (Math.hypot(p.x - cx, p.y - cy) < 120) hosted.push(p);
      }
      ctx.hostedShelterPlayers[sh.id] = hosted;
    }
  }

  for (const e of events) {
    // 全局/兽群级"世界的念头"：不走约束外壳，直接按 kind+strength 选叙事文案。
    // （hunter_pressure 与生态库 A/B/C1/D1 族；它们没有物理 action，只发世界叙事。）
    if (GLOBAL_ECOSYSTEM_KINDS.has(e.neuronKind)) {
      // D1 ecology_consensus：把群体共识强度落库成 CONSENSUS_BIAS 调制先验（见上方 _consensusBias 注释）。
      if (e.neuronKind === 'ecology_consensus') _consensusBias = e.strength || 50;
      const noticeEntry = ecosystemGlobalNotice(e.neuronKind, e.strength || 50, e.axon);
      notices.push({
        axon: noticeEntry.axon,
        level: noticeEntry.level,
        text: noticeEntry.text,
        ts: nowMs,
        neuronKind: e.neuronKind,
        global: true,   // 标记为全局 notice，world.js 广播给全部在线玩家
      });
      continue;
    }

    const result = constraints.handle(e.axon, { ...e }, ctx);
    if (result.ok && result.action) {
      try { result.action(); } catch (err) {
        console.error('[neuron] action 执行失败：', err.message);
      }
    }
    if (result.ok && result.notice) {
      notices.push({
        axon: e.axon,
        level: result.level,
        text: result.notice,
        ts: nowMs,
        neuronKind: e.neuronKind,
        shelterId: e.shelterId || e.neuronId?.replace('camp_def_', ''),
        playerId: e.playerId || null,   // 玩家级神经元带 playerId（定向分发用）
      });
    }
  }

  // 5. 持久化
  save();
  return notices;
}

// ======================================================================
// 默认信号构造器
// ======================================================================

function defaultFireSignals(fire, opts = {}) {
  const ctx = opts.perLog ? { perLog: opts.perLog } : undefined;
  return {
    [DENDRITES.WOOD_LEFT]:     normalize(DENDRITES.WOOD_LEFT, fire.wood ?? 0),
    [DENDRITES.BURN_URGENCY]:  normalize(DENDRITES.BURN_URGENCY, fire.burnLeftSec ?? 0, ctx),
    [DENDRITES.TEMP_GAP]:      opts.tempGap ?? 0,
    [DENDRITES.FATIGUE]:       opts.fatigue ?? 0,
    [DENDRITES.HOSTED]:        opts.hosted ?? 0,
  };
}

/** 默认玩家信号构造：从 player.life + 附近实体读归一化值
 *  world.js 里实际调用时会传入 getPlayerSignals 回调覆盖 */
function defaultPlayerSignals(player, opts = {}) {
  const life = player.life || {};
  const worldRef = opts.world;
  // 附近实体：泉眼距离 / 野果 / 兽群（由 world.js 传进来）
  const springDist = opts.springDist ?? 500;   // 默认远
  const berryNear  = opts.berryNear  ? 100 : 0;
  const herdNear   = opts.herdNear   ? 100 : 0;
  // 保暖/健康新增信号（world.js 传进来，自己算的话需要查 smoke/fire）
  const tempEnv       = opts.tempEnv       ?? life.temperature ?? 55;
  const fireNear      = opts.fireNear      ? 100 : 0;
  const clothesWarmth = opts.clothesWarmth ?? 0;
  const illness       = opts.illness       ? 100 : (life.illness ? 100 : 0);
  const wounded       = opts.wounded       ? 100 : (life.wounded ? 100 : 0);
  return {
    [DENDRITES.THIRST]:       normalize(DENDRITES.THIRST,      life.thirst ?? 50),
    [DENDRITES.HUNGER]:       normalize(DENDRITES.HUNGER,       life.hunger ?? 50),
    [DENDRITES.SLEEP]:        normalize(DENDRITES.SLEEP,        life.sleep  ?? 50),
    [DENDRITES.FATIGUE]:      normalize(DENDRITES.FATIGUE,     life.fatigue ?? 0),
    [DENDRITES.IN_SHELTER]:   player.inShelter ? 100 : 0,
    [DENDRITES.HOSTED]:       player.online ? 0 : 100,
    [DENDRITES.NIGHT]:        opts.isNight ? 100 : 0,
    [DENDRITES.SPRING_DIST]:  normalize(DENDRITES.SPRING_DIST,  springDist),
    [DENDRITES.BERRY_NEARBY]: berryNear,
    [DENDRITES.HERD_NEARBY]:  herdNear,
    // —— player_warmth 用
    [DENDRITES.TEMP_ENV]:     normalize(DENDRITES.TEMP_ENV, tempEnv),
    [DENDRITES.FIRE_NEAR]:    fireNear,
    [DENDRITES.CLOTHES_WARMTH]: clothesWarmth,
    // —— player_health 用
    [DENDRITES.ILLNESS]:      illness,
    [DENDRITES.WOUNDED]:      wounded,
    // 【2026-09-22 修】健康度此前**从未被喂过** ⇒ player_health(-0.4) /
    //   medical_treat(-0.3) 的 HEALTH 权重恒为 0（死权重，"健康差要养伤"从未生效）。
    //   normalize(HEALTH) 现输出需求度 = 100 − life.health（见 dendrites.js）。
    [DENDRITES.HEALTH]:       normalize(DENDRITES.HEALTH, life.health ?? 100),
  };
}

// ======================================================================
// D3 · 注册目录 / 监控快照 / 生命周期手动操作（docs/15 §3.1–3.2 / §5）
// ----------------------------------------------------------------------
// adminSnapshot()：只读快照，喂运营后台「神经元」面板（目录 + 四族 + 单元级激活/休眠）。
// sleepNeuron / wakeNeuron：手动改 hibernated（CPU 休眠态），全部经 admin.js 的 audit 落日志；
//   ⚠️ 它们不动 eraGate（认知门禁）——dormant kind 永远不 firing 是 core.isDormant 的硬保证。
// ======================================================================
function adminSnapshot() {
  if (!initialized) init();
  // 惰性取文明单元容器（避免在模块加载期覆写 CFG provider，见上方注释）
  let civ = null;
  try { civ = require('../civilization'); } catch (e) {}
  return registry.snapshot(graph.neurons, { civilization: civ });
}

/** 手动休眠某神经元（hibernated=true）。返回是否真的动了。 */
function sleepNeuron(id) {
  const n = graph.get(id);
  if (!n) return { ok: false, error: `没有神经元 ${id}` };
  n.hibernated = true;
  return { ok: true, id, kind: n.kind };
}

/** 手动唤醒某神经元（hibernated=false）。 */
function wakeNeuron(id) {
  const n = graph.get(id);
  if (!n) return { ok: false, error: `没有神经元 ${id}` };
  n.hibernated = false;
  return { ok: true, id, kind: n.kind };
}

module.exports = {
  init, restore, save, tick,
  graph, defaultFireSignals, defaultPlayerSignals,
  // world.js 用 neuron.DENDRITES.* 拼全局信号（曾漏导出 ⇒ 全局神经元每帧抛错、收不到任何信号）
  DENDRITES, normalize,
  ensurePlayerCareNeurons, ensureFireGuard, ensureCampDefenseNeurons,
  ensureEcosystemGlobal, ensureHerdNeurons,
  getConsensusBias,
  // D3 · 注册目录 / 监控 / 生命周期
  registry, adminSnapshot, sleepNeuron, wakeNeuron,
  _internals: { NeuronGraph: graph, ensureFireGuard, ensurePlayerCareNeurons, ensureCampDefenseNeurons },
};

// ======================================================================
// 全局生态族叙事文案（M0.4）
// ----------------------------------------------------------------------
// 【铁律1】所有文案零裸数（不弹概率/密度/百分比）；按 strength 分档。
//   全局 kind 没有物理 action（predator.reducePopulation=false ⇒ A1/A2 只发叙事，不减种群）。
// ======================================================================
function ecosystemGlobalNotice(kind, strength, axon) {
  // 通用：按 strength 从高到低选第一档命中的文案
  const pick = (tiers) => [...tiers].reverse().find(t => strength >= t[0]) || tiers[0];
  switch (kind) {
    case 'hunter_pressure': {
      const [, text] = pick([
        [30, '荒原上的猛犸好像没有以前多了。'],
        [60, '这一季猎到的猛犸更少，荒原上的蹄印也稀了。'],
        [80, '猛犸越来越难寻——最近几次出猎都是空手而归。'],
        [95, '荒原上最后一群猛犸在往南边迁徙，走得很慢，像是在等谁。'],
      ]);
      return { axon: 'HUNTER_WARNING', level: strength > 80 ? 'warning' : 'info', text };
    }
    case 'predator_follow_prey': {
      // reducePopulation=false：只发叙事，不真减种群（保住夜袭玩法）。
      const strong = axon === 'predator_migrate';
      return {
        axon: axon || 'predator_wander', level: strong ? 'warning' : 'info',
        text: strong
          ? '远处的狼群鬣狗像是耐不住饿，成群往南边去了——这一带的野味，它们也找得少了。'
          : '夜里听得见远处狼嚎，比前些日子多绕了几圈，像是在找吃的。',
      };
    }
    case 'scavenger_attracted': {
      const strong = axon === 'scavenger_feast';
      return {
        axon: axon || 'scavenger_circle', level: strong ? 'warning' : 'info',
        text: strong
          ? '营地外的腥气引来了不速之客——好几双眼睛在黑地里晃，像是在守着那具尸首。'
          : '腥气飘得远——夜里有东西在营地外转悠，像是闻着了尸味。',
      };
    }
    case 'ecosystem_cascade':
      return {
        axon: axon || 'cascade_shift', level: 'info',
        text: '这几年草甸的模样在悄悄变，草深的地方小兽多了起来，大家伙却少见了。',
      };
    case 'herd_migrate_pressure':
      return {
        axon: axon || 'herd_migrate', level: 'info',
        text: '草上的兽群蹄印连成了线，像是正往南边水草还厚的地方挪。',
      };
    case 'winter_scarcity':
      return {
        axon: axon || 'winter_hard', level: strength > 75 ? 'warning' : 'info',
        text: '雪压得厚，林子里静得反常——连惯常的鸟兽声都稀了，这个冬怕是不好熬。',
      };
    case 'seasonal_breeder':
      return {
        axon: axon || 'herd_calve', level: 'info',
        text: '向阳的坡地上，头一批幼兽跟着母兽颤巍巍站了起来。',
      };
    case 'prey_flight_stress': {
      const strong = axon === 'herd_stampede';
      return {
        axon: axon || 'herd_alert', level: strong ? 'warning' : 'info',
        text: strong
          ? '远处的兽群忽然炸了窝，蹄声轰隆地往坡下奔去——是有东西撵上了它们。'
          : '远处的兽群忽然齐齐抬头，耳尖朝着同一个方向转了过去。',
      };
    }
    case 'hibernation_seek':
      return {
        axon: axon || 'hibernate', level: 'info',
        text: '那头洞熊蜷进了背风的洞，胸口随呼吸沉沉起伏，鼾声低沉——它这一冬都不会挪窝了。',
      };
    case 'herd_trap_avoid':
      // C3：象群记得那处吞过同伴的洼地 → 远远绕开。实际换道路径仍在 fauna.js 既有管道
      //   （mem.abandonedWater / abandonWaterFor）；这里只把"念头"叙事出来。
      return {
        axon: axon || 'herd_detour', level: 'info',
        text: '象群在那片洼地前停了停，领头的母象长鼻一卷，领着群绕了个大弯，再不肯走近那处地方。',
      };
    case 'overhunt_warn': {
      const [, text] = pick([
        [55, '荒原上能猎的大家伙一天比一天少，蹄印也浅了。'],
        [80, '出猎的人回来时皮囊多半是空的——它们像是真的回不来了。'],
        [95, '最后一群也散了。老人们望着南边，久久没说话。'],
      ]);
      return { axon: axon || 'overhunt_notice', level: strength > 80 ? 'warning' : 'info', text };
    }
    case 'ecology_consensus':
      return {
        axon: axon || 'consensus_bias', level: 'info',
        text: '族里这些日子嘴上念叨的，多半还是那些鸟兽和果子——大伙心里都在掂量。',
      };
    default:
      return { axon: axon || 'ecology_event', level: 'info', text: '荒原上有些不一样了。' };
  }
}
