'use strict';
// ======================================================================
// 约束外壳：神经元轴突触发 → 真实操作前的终审
// ----------------------------------------------------------------------
// 核心铁律：神经元只触发事件，不能直接改状态；所有操作都必须过这里。
// 每个 handle 函数返回 { ok: boolean, reason?: string, action?: fn }。
// action 是副作用函数（只有当 ok=true 时才被调用）。
// ======================================================================

const { AXONS } = require('./axons');

/**
 * 核心处理器：把 axon 事件 + 上下文 → { ok, reason, action }。
 * ctx 由调用方（world.js）提供，包含完整依赖。
 * @param {string} axon  AXONS.xxx
 * @param {object} neuron  触发的神经元（含 kind / id / 触发的实体 fireId / playerId 等）
 * @param {object} ctx   { world, smoke, inventoryOf, dist, hostingPolicy, now }
 */
function handle(axon, neuron, ctx) {
  switch (axon) {
    // ============ 篝火守卫 ============

    case AXONS.FIRE_NEED_WOOD:
    case AXONS.FIRE_OUT_WARNING:
    case AXONS.FIRE_CRITICAL: {
      // neuron.fireId → 对应火塘实体
      // 三种级别都走同一条链路：找托管玩家 → 尝试自动添柴
      // 差别只在"对在线玩家推的文案严重程度"
      const fireId = neuron.fireId;
      const fire = ctx.smoke.get(fireId);
      if (!fire) return { ok: false, reason: '火塘已消失' };

      // 找最近的托管玩家（托管=caretaker 在管）
      const hostedPlayer = findNearestHostedPlayer(fire, ctx);

      if (hostedPlayer) {
        // 约束 1：托管玩家必须有枯木
        const wood = (hostedPlayer.inventory || []).find(i => i.kind === 'wood_dry' || i.kind === 'stick_dry');
        if (!wood) return { ok: false, reason: `托管玩家 ${hostedPlayer.name} 无枯木` };
        // 约束 2：托管策略允许
        if (ctx.hostingPolicy === 'harsh') {
          // harsh 模式下，托管角色不会"自作主张"添柴——行为受限
          return { ok: false, reason: 'harsh 托管策略下不自动添柴' };
        }
        // 约束 3：距离合理（45px 火塘半径 + 留 15px 余量）
        const r2 = 60 * 60;
        if ((hostedPlayer.x - fire.x) ** 2 + (hostedPlayer.y - fire.y) ** 2 > r2) {
          return { ok: false, reason: `托管玩家 ${hostedPlayer.name} 太远` };
        }
        // 全部通过
        return {
          ok: true,
          level: axon === AXONS.FIRE_CRITICAL ? 'critical'
              : axon === AXONS.FIRE_OUT_WARNING ? 'warning' : 'notice',
          action: () => {
            ctx.smoke.feed(fire);   // smoke.feed 期望 fire 对象本身（内部会改 .wood / .burnLeftSec）
            wood.portion = Math.max(0, (wood.portion || 1) - 1);
            if (wood.portion <= 0) {
              const idx = hostedPlayer.inventory.indexOf(wood);
              if (idx >= 0) hostedPlayer.inventory.splice(idx, 1);
            }
          },
          notice: `托管的 ${hostedPlayer.name} 闻风而动，取了根枯木添进了火塘。`,
        };
      }

      // 没托管玩家：对附近在线玩家只推文案提示
      return {
        ok: true,
        level: axon === AXONS.FIRE_CRITICAL ? 'critical'
            : axon === AXONS.FIRE_OUT_WARNING ? 'warning' : 'notice',
        action: null,  // 纯叙事，无副作用
        notice: axon === AXONS.FIRE_CRITICAL ? '火塘的柴堆见了底，炭层发白，热气薄得几乎感觉不到。'
              : axon === AXONS.FIRE_OUT_WARNING ? '炭层已经白了，火舌缩到巴掌大，得赶紧添柴。'
              : '火还旺着，但柴堆不多了。',
      };
    }

    // ============ 玩家行为（P1 阶段实现） ============
    case AXONS.WATER_SEEK_GO:
    case AXONS.FOOD_GATHER_GO:
    case AXONS.SLEEP_GO:
    case AXONS.WARMTH_SEEK_GO:
    case AXONS.HEALTH_SEEK_GO: {
      const handler = PLAYER_CARE_HANDLERS[axon];
      return handler ? handler(neuron, ctx) : { ok: false, reason: `无 handler for ${axon}` };
    }

    // ============ 坏食管理（v0.7.21 · food_rot_guard）============
    case AXONS.FOOD_ROT_GUARD: {
      return handleFoodRotGuard(neuron, ctx);
    }

    // —— v0.7 P2：营地防御（绑定 shelterId）
    case AXONS.CAMP_BARRICATE: {
      return handleCampBarricate(neuron, ctx);
    }

    // ============ 命名观察（name_observer）：想起附近那个有称呼的族人 ============
    case AXONS.NAME_REMINDER: {
      return handleNameReminder(neuron, ctx);
    }

    default:
      return { ok: false, reason: `未知 axon: ${axon}` };
  }
}

// ============ 玩家照料（water_seeker / food_gather / player_sleep） ============

function findNearestHostedPlayer(fire, ctx) {
  let best = null, bestD = Infinity;
  const r2 = 60 * 60;
  for (const player of ctx.world.state.players.values()) {
    if (player.online) continue;
    if (player.life && player.life.dead) continue;
    const d2 = (player.x - fire.x) ** 2 + (player.y - fire.y) ** 2;
    if (d2 <= r2 && d2 < bestD) { bestD = d2; best = player; }
  }
  return best;
}

/** 根据 axon + neuron.playerId 找对应的托管玩家 */
function getHostedPlayer(neuron, ctx) {
  const playerId = neuron.playerId || neuron.id.replace(/^(water_seek|food_gather|player_sleep)_/, '');
  const player = ctx.world.state.players.get(playerId);
  if (!player || player.online || (player.life && player.life.dead)) return null;
  return player;
}

/**
 * 注入玩家照料三个 axon 的 handler（和 fire_guard 同风格）
 * 这些函数被 handle() 内部调用，不在模块顶部 switch 里展开——
 * 因为照料类共享"托管玩家在线=推提示，离线=自动执行"的骨架
 */
const PLAYER_CARE_HANDLERS = {

  [AXONS.WATER_SEEK_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '有族人渴得难受，但得先托管上才好安排。' };
    // 约束：托管策略允许自动行为
    if (ctx.hostingPolicy === 'harsh') return { ok: true, notice: `${player.name} 舔了舔干裂的嘴唇，得自己想办法。` };
    return {
      ok: true, action: null,  // 找水是"移动指令"，由 caretaker 在后续 tick 里接管
      notice: `托管的 ${player.name} 闻着远处泉水味，脚步往西边挪了挪。`,
    };
  },

  [AXONS.FOOD_GATHER_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人饿了，但得先托管上才好安排。' };
    if (ctx.hostingPolicy === 'harsh') return { ok: true, notice: `${player.name} 肚子咕咕叫，得自己想办法。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 看见不远处有野果红了，摸过去摘几颗。`,
    };
  },

  [AXONS.SLEEP_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人困了，得先托管上才好安排。' };
    if (ctx.hostingPolicy === 'harsh') return { ok: true, notice: `${player.name} 打起哈欠，得自己找地方躺。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 摸回洞内角落，蜷起身子，没一会儿就打起了鼾。`,
    };
  },

  [AXONS.WARMTH_SEEK_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人冷了，得先托管上才好安排。' };
    if (ctx.hostingPolicy === 'harsh') return { ok: true, notice: `${player.name} 缩了缩脖子，得自己找火烤。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 往火塘挪了挪，把漏风的斗篷裹紧了些。`,
    };
  },

  [AXONS.HEALTH_SEEK_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人状态不好，得先托管上才好安排。' };
    if (ctx.hostingPolicy === 'harsh') return { ok: true, notice: `${player.name} 扶着额头喘了口气，得自己撑住。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 摸回洞内，靠着墙歇了半晌，才觉得呼吸平顺了些。`,
    };
  },
};

// ============ 坏食管理 handler（绑定 playerId，不是 shelterId） ============
/**
 * food_rot_guard 触发后：身边吃食快坏了。
 *  - 在线玩家：只提醒处置（不代劳——"把临期鲜肉送去晾干/烤干"是 #28 保存法的活，本版不做）。
 *  - 托管/离线玩家：把已经发馊的吃食清掉，免得回来误食闹肚子（"托管也不怕有问题"）。
 *  - harsh 策略：既不动手也不催促（与明火/照料同口径——原始人做不到才该拦，这里只是"不替你操心"）。
 * 门控（FOOD_SAFETY / FOOD_ROT≥50）已在神经元层把"不会辨食"和"还早着呢"挡在外面，
 * 进到这里时本念头已合法 ⇒ 只分"在线提醒 / 托管清理"两路。
 */
function handleFoodRotGuard(neuron, ctx) {
  if (ctx.hostingPolicy === 'harsh') {
    return { ok: true, level: 'notice',
      notice: '你腰间的吃食不耐放，得自己记得趁早吃掉或处理掉。' };
  }
  const player = getHostedPlayer(neuron, ctx);   // 离线(托管)玩家；在线 ⇒ null
  if (!player) {
    const p = ctx.world.state.players.get(neuron.playerId);
    const name = p ? p.name : '族人';
    return { ok: true, level: 'notice', action: null,
      notice: `${name} 腰间的兽肉已经发馊变味——趁早处置，别留着误了肚子。` };
  }
  // 离线托管：先盘有多少已经坏的（决定文案），真动手交给 action（index.js 里 try/catch 执行）
  const spoiled = ctx.world.countSpoiledFood ? ctx.world.countSpoiledFood(player, Date.now()) : 0;
  if (spoiled <= 0) {
    return { ok: true, level: 'notice', action: null,
      notice: `托管的 ${player.name} 翻了翻腰间与脚边的存粮，还都新鲜，便照旧歇着。` };
  }
  return {
    ok: true, level: 'notice',
    action: () => { if (ctx.world.clearSpoiledFood) ctx.world.clearSpoiledFood(player, Date.now()); },
    notice: `托管的 ${player.name} 把已经发馊的吃食清了出来，免得回来时误食闹肚子。`,
  };
}

// ============ 营地防御 handler（绑定 shelterId，不是 playerId） ============

function handleCampBarricate(neuron, ctx) {
  // C1 决策：本 handler 只做行为编排，不做概率判定（defense.js 仍管 RAID_COOLDOWN 等）
  const shelterId = neuron.shelterId || neuron.id.replace('camp_def_', '');
  const defense = ctx.defense;
  if (!defense) return { ok: false, reason: 'defense 模块未注入 ctx' };

  const fort = defense.fortFor(shelterId);
  const total = (fort.branches || []).length + (fort.stones || []).length;

  // 找洞内托管族人（ctx 里有 hostedShelterPlayers[shelterId]）
  const hostedPlayers = (ctx.hostedShelterPlayers && ctx.hostedShelterPlayers[shelterId]) || [];

  // 约束：harsh 策略下不自动执行（玩家得自己守）
  if (ctx.hostingPolicy === 'harsh') {
    return {
      ok: true, notice: `洞口空荡荡的，你得自己去搬枯枝堵一堵——夜里野兽会来。`,
      level: 'warn',
    };
  }

  if (!hostedPlayers.length) {
    return {
      ok: true, notice: '洞口空荡荡的，但洞里没人守着——得有人先托管上才能干活。',
      level: 'warn',
    };
  }

  // 自动加固：搬 1 根枯枝 + 1 块石头（如果还没满）
  const noticeParts = [];
  let addedAction = null;

  const player = hostedPlayers[0]; // 选第一个托管族人干活
  if (fort.branches.length < 3) {
    addedAction = () => {
      // 用 defense 的模块接口（实际在 world.js tickDecay 里我们传进来）
      if (defense.addBranches) defense.addBranches(player, shelterId, { world: ctx.world });
    };
    noticeParts.push(`托管的 ${player.name} 摸出洞，抱了几根枯枝堵在洞口`);
  }
  if (fort.stones.length < 3) {
    addedAction = () => {
      if (defense.addStones) defense.addStones(player, shelterId, { world: ctx.world });
    };
    noticeParts.push(`又抱了块石头压在上面`);
  }

  return {
    ok: true,
    action: addedAction,
    notice: noticeParts.length
      ? noticeParts.join('，') + '。'
      : `洞口已经堵得严实（${total} 块工事），暂时不用再加固。`,
    level: 'warn',
  };
}

// ============ 命名观察 handler（绑定 playerId）============
/**
 * name_observer firing：附近有个已被族群认领称呼的族人，且当前场景与称呼语义吻合。
 * 纯叙事提醒——不做任何动作，只给一句"想起他"的轻话。
 * 文案里带上那个族人称呼和他称呼里的特征，让记忆落到具体的人。
 */
function handleNameReminder(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  if (!self) return { ok: false, reason: '观察者不在世上' };
  // 找最近的、有称呼的、在线的、非自己的族人（60px 内）
  let nearest = null, bestD = Infinity;
  for (const p of ctx.world.state.players.values()) {
    if (p.id === self.id) continue;
    if (!p.online || (p.life && p.life.dead)) continue;
    const nm = p.naming;
    if (!nm || !nm.claimedName) continue;
    const d = (p.x - self.x) ** 2 + (p.y - self.y) ** 2;
    if (d < 60 * 60 && d < bestD) { bestD = d; nearest = p; }
  }
  if (!nearest) return { ok: false, reason: '附近没有有称呼的族人' };
  const who = nearest.naming.claimedName;
  const feat = nearest.naming.semanticSlots && nearest.naming.semanticSlots.slots
    ? nearest.naming.semanticSlots.slots.feature
    : '';
  // 根据特征字挑一句"他总在……"的回忆
  let memory = '他常在这一带出没。';
  if (feat) {
    if (feat.includes('磨')) memory = '他总在这溪边磨石片。';
    else if (feat.includes('望') || feat.includes('守')) memory = '他总站在高处四下望风。';
    else if (feat.includes('猎') || feat.includes('追')) memory = '他追起兽来不要命。';
    else if (feat.includes('火')) memory = '他拢的火最耐久。';
    else if (feat.includes('采')) memory = '他认得哪丛果子最甜。';
  }
  return {
    ok: true,
    level: 'notice',
    action: null,
    notice: `你想起了族人『${who}』——${memory}`,
  };
}

// 把照料 handler 注入 handle() 的 switch——用 monkey patch 替换 default
// （handle 是闭包内函数，这里直接改源码的 switch 更清晰）
// → 改源码见下方 switch 补充

module.exports = { handle };
