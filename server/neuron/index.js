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
const { NeuronGraph, makeFireGuardNeuron, makeWaterSeekerNeuron, makeFoodGatherNeuron, makePlayerSleepNeuron, makePlayerWarmthNeuron, makePlayerHealthNeuron, makeCampDefenseNeuron, makeHunterPressureNeuron, makeTrapSetterNeuron, makeMeatProcessNeuron, makeShelterRepairNeuron, makeMedicalTreatNeuron, makeSeedCuriousNeuron, makeFoodRotGuardNeuron, makeNameObserverNeuron } = require('./core');
const { DENDRITES, normalize } = require('./dendrites');
const constraints = require('./constraints');

const NEURON_FILE = path.join(dataRoot(), 'neurons.json');

/** 模块级单例：神经元图 */
const graph = new NeuronGraph();
let initialized = false;
let lastTick = null;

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
  // 1d. 确保全局 hunter_pressure 神经元存在（仅一个，绑服务器全局状态）
  ensureHunterPressureGlobal();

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

    } else if (neuron.kind === 'hunter_pressure' && deps.getGlobalSignals) {
      const rawSignals = deps.getGlobalSignals();
      for (const [k, raw] of Object.entries(rawSignals)) {
        // 全局 neuron 的信号也走 normalize（统一 [0,100]）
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
    // 全局神经元：不走约束外壳，直接根据膜电位强度选 notice 文案
    if (e.neuronKind === 'hunter_pressure') {
      const strength = e.strength || 50;
      const globalNotices = [
        { threshold: 30, text: '荒原上的猛犸好像没有以前多了。' },
        { threshold: 60, text: '这一季猎到的猛犸更少，荒原上的蹄印也稀了。' },
        { threshold: 80, text: '猛犸越来越难寻——最近几次出猎都是空手而归。' },
        { threshold: 95, text: '荒原上最后一群猛犸在往南边迁徙，走得很慢，像是在等谁。' },
      ];
      const noticeEntry = [...globalNotices].reverse().find(n => strength >= n.threshold) || globalNotices[0];
      notices.push({
        axon: 'HUNTER_WARNING',
        level: strength > 80 ? 'warning' : 'info',
        text: noticeEntry.text,
        ts: nowMs,
        neuronKind: 'hunter_pressure',
        global: true,  // 标记为全局 notice，world.js 要给全部在线玩家广播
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

module.exports = {
  init, restore, save, tick,
  graph, defaultFireSignals, defaultPlayerSignals,
  // world.js 用 neuron.DENDRITES.* 拼全局信号（曾漏导出 ⇒ 全局神经元每帧抛错、收不到任何信号）
  DENDRITES, normalize,
  ensurePlayerCareNeurons, ensureFireGuard, ensureCampDefenseNeurons,
  _internals: { NeuronGraph: graph, ensureFireGuard, ensurePlayerCareNeurons, ensureCampDefenseNeurons },
};
