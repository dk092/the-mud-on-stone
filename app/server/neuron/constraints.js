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
 * ★ 该角色的托管档位（protect / sustain / harsh）——**按人算**，不是全局标量。
 *
 * 判据的唯一来源 = `world.hostingPolicyFor(player)`（铁律 6，含 steward 阶梯）：
 *   会「托付族里」⇒ 运营配的那一档 · 老档/测试角色 ⇒ 兼容放行 · 引导中 ⇒ protect ·
 *   **引导完成却没学会 ⇒ harsh（没人替他张罗）**。
 *
 * ⛔ 历史 bug（2026-09-25 修）：这里曾直接读 `ctx.hostingPolicy`——那是
 *   `config.hosting.policy` 的**全局标量**，与按人阶梯无关 ⇒ 最后那类角色本该
 *   harsh（只提示、不代劳），神经元却照 sustain 替他自动清馊食/自动添柴，
 *   保护网静默落空，且没有任何验证器会报警（验证器手搓 ctx 是硬编码 sustain）。
 *
 * 兼容：手搓 ctx 的验证器只给 `hostingPolicy` 标量 ⇒ 退化用它（行为与改动前一致）；
 * 两者都缺 ⇒ 取 'harsh'（**fail-closed**：没有判据就不代劳）。
 * 新代码一律走 `policyFor(ctx, player)`，⛔ 不要直接读 ctx.hostingPolicy。
 */
function policyFor(ctx, player) {
  if (player && typeof ctx.hostingPolicyFor === 'function') {
    const v = ctx.hostingPolicyFor(player);
    if (v) return v;
  }
  return ctx.hostingPolicy || 'harsh';
}

/**
 * 核心处理器：把 axon 事件 + 上下文 → { ok, reason, action }。
 * ctx 由调用方（world.js）提供，包含完整依赖。
 * @param {string} axon  AXONS.xxx
 * @param {object} neuron  触发的神经元（含 kind / id / 触发的实体 fireId / playerId 等）
 * @param {object} ctx   { world, smoke, inventoryOf, dist,
 *                         hostingPolicyFor(player)->'protect'|'sustain'|'harsh',   ★ 按人判据（首选）
 *                         hostingPolicy,  // ⛔ 兼容用标量，新代码勿读（见 policyFor）
 *                         now }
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
        // 约束 2：托管策略允许（★ 按这名托管角色本人判定，不是全局档位）
        if (policyFor(ctx, hostedPlayer) === 'harsh') {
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

    // ============ N1/N2 托管照料（2026-09-26 补齐出口）============
    //   这两个 kind 缺了出口 ⇒ firing 后连一声都不出。现在补上的**只是出口**，
    //   动作仍是空的：设陷阱/加工肉要不要替玩家动手，是玩法决策，留待作者定夺。
    case AXONS.TRAP_SET_SUGGEST: {
      return handleTrapSetSuggest(neuron, ctx);
    }
    case AXONS.MEAT_PROCESS_NOW: {
      return handleMeatProcessNow(neuron, ctx);
    }

    // ============ C3 · 无出口补全（2026-09-26 · 只提点、不代劳）============
    //   这 3 个 kind 此前缺出口 ⇒ firing 后静默失败。现在补上的**只是出口**，
    //   动作仍是空的：自动修墙 / 自动采药 / 想种地要不要替玩家动手，是玩法决策，留待作者定夺
    //   （与 N1/N2 trap_setter/meat_process 同一纪律）。
    case AXONS.SEED_CURIOUS_GO:
      return handleSeedCurious(neuron, ctx);
    case AXONS.SHELTER_REPAIR_SUGGEST:
      return handleShelterRepair(neuron, ctx);
    case AXONS.MEDICAL_TREAT_SUGGEST:
      return handleMedicalTreat(neuron, ctx);

    // —— v0.7 P2：营地防御（绑定 shelterId）
    case AXONS.CAMP_BARRICATE: {
      return handleCampBarricate(neuron, ctx);
    }

    // ============ 命名观察（name_observer）：想起附近那个有称呼的族人 ============
    case AXONS.NAME_REMINDER: {
      return handleNameReminder(neuron, ctx);
    }

    // ============ 生态神经元库 · 玩家级 handler（M0.4）============
    // 全局/兽群级（A1-A5/B1-B3/C1/D1）是"世界的念头"，在 index.js 事件循环里直接发 notice，
    //   不走本约束外壳（同 hunter_pressure 模式）。这里只接绑 playerId 的念头。
    case AXONS.BURY_SUGGEST:
    case AXONS.HAUL_BACK: {
      return handleCorpseHygiene(neuron, ctx);
    }
    case AXONS.FORAGE_SMALL:
    case AXONS.TRY_PLANT: {
      return handleForageBroaden(neuron, ctx);
    }
    case AXONS.CULL_WARNING: {
      return handleSelectiveHuntHint(neuron, ctx);
    }
    case AXONS.TEND_SPROUT: {
      return handleTendSprout(neuron, ctx);
    }
    case AXONS.RETURN_TO_PATCH: {
      return handleReturnToPatch(neuron, ctx);
    }
    case AXONS.KNOWLEDGE_HINT: {
      return handleKnowledgeHint(neuron, ctx);
    }
    case AXONS.TRIBE_VIGILANT: {
      return handleTribeVigilant(neuron, ctx);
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
    if (policyFor(ctx, player) === 'harsh') return { ok: true, notice: `${player.name} 舔了舔干裂的嘴唇，得自己想办法。` };
    return {
      ok: true, action: null,  // 找水是"移动指令"，由 caretaker 在后续 tick 里接管
      notice: `托管的 ${player.name} 闻着远处泉水味，脚步往西边挪了挪。`,
    };
  },

  [AXONS.FOOD_GATHER_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人饿了，但得先托管上才好安排。' };
    if (policyFor(ctx, player) === 'harsh') return { ok: true, notice: `${player.name} 肚子咕咕叫，得自己想办法。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 看见不远处有野果红了，摸过去摘几颗。`,
    };
  },

  [AXONS.SLEEP_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人困了，得先托管上才好安排。' };
    if (policyFor(ctx, player) === 'harsh') return { ok: true, notice: `${player.name} 打起哈欠，得自己找地方躺。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 摸回洞内角落，蜷起身子，没一会儿就打起了鼾。`,
    };
  },

  [AXONS.WARMTH_SEEK_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人冷了，得先托管上才好安排。' };
    if (policyFor(ctx, player) === 'harsh') return { ok: true, notice: `${player.name} 缩了缩脖子，得自己找火烤。` };
    return {
      ok: true, action: null,
      notice: `托管的 ${player.name} 往火塘挪了挪，把漏风的斗篷裹紧了些。`,
    };
  },

  [AXONS.HEALTH_SEEK_GO]: (neuron, ctx) => {
    const player = getHostedPlayer(neuron, ctx);
    if (!player) return { ok: true, notice: '族人状态不好，得先托管上才好安排。' };
    if (policyFor(ctx, player) === 'harsh') return { ok: true, notice: `${player.name} 扶着额头喘了口气，得自己撑住。` };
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
  const ownerForPolicy = ctx.world.state.players.get(neuron.playerId);
  if (policyFor(ctx, ownerForPolicy) === 'harsh') {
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

// ============ N1/N2 托管照料（2026-09-26 补齐出口）============
//   ⚠️ 这两条 handler 刻意**只提点、不代劳**。原设计里它们本该"自动设坑 / 自动选保存方式"，
//      但那两件事都会替玩家产生实际收益（挖坑占地方、加工白得存粮），属于玩法决策——
//      在作者拍板前，先把"能发声"这条最低限度的接线补上，免得神经元继续哑着。
//      铁律 4（知识不跨角色）+ "NPC 不代工"在这里同样生效：替他操作 ≈ 替他学会一门本事。

/**
 * trap_setter 的出口：附近有兽群 ⇒ 提一句这一带可以挖坑。
 * ⛔ 不自动设坑：坑挖在哪、要不要挖，是玩家自己的判断。
 */
function handleTrapSetSuggest(neuron, ctx) {
  const player = getHostedPlayer(neuron, ctx);
  if (!player) {                       // 在线：只是"记下了"，动作归他自己
    const p = ctx.world.state.players.get(neuron.playerId);
    const name = p ? p.name : '族人';
    return { ok: true, level: 'notice', action: null,
      notice: `${name} 记下了这一带有兽群踩点的痕迹。坑要他自己挖。` };
  }
  if (policyFor(ctx, player) === 'harsh') {
    return { ok: true, level: 'notice', action: null,
      notice: `托管的 ${player.name} 盯着蹄印看了会儿：这一带常有兽群过来——坑得自己动手，谁也替不了。` };
  }
  return { ok: true, level: 'notice', action: null,
    notice: `托管的 ${player.name} 蹲下量了量蹄印，抬头朝回指了指：坑挖在道上，往后省一场追。` };
}

/**
 * meat_process 的出口：身边堆着鲜肉 ⇒ 提一句趁鲜处理。
 * ⛔ 不自动熏/晾/冻：那门工艺要被教过才算会（知识私有），替他加工等于替他学会了。
 */
function handleMeatProcessNow(neuron, ctx) {
  const player = getHostedPlayer(neuron, ctx);
  if (!player) {
    const p = ctx.world.state.players.get(neuron.playerId);
    const name = p ? p.name : '族人';
    return { ok: true, level: 'notice', action: null,
      notice: `${name} 身边堆着几份还带着热的肉。趁鲜处理，别等它发味。` };
  }
  if (policyFor(ctx, player) === 'harsh') {
    return { ok: true, level: 'notice', action: null,
      notice: `托管的 ${player.name} 就没有动那几份肉：怎么存、存不成什么样，得他自己拿主意。` };
  }
  return { ok: true, level: 'notice', action: null,
    notice: `托管的 ${player.name} 把那几份肉挨个翻了一遍，挑出背阴的地方码好——要干成什么样，回头得他自己议定。` };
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

  // 约束：harsh 策略下不自动执行（玩家得自己守）——★ 按"要去干活的那名族人"判定
  if (policyFor(ctx, hostedPlayers[0]) === 'harsh') {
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

// ============ 生态库 · 玩家级 handler（M0.4）============
// 【统一口径】在线玩家只推叙事（不代劳——原始人得自己拿主意）；托管/离线玩家可自动做安全动作；
//   harsh 策略不自动执行（与 fire_guard/food_rot_guard 同口径）。文案零裸数（铁律1）。

/** C2 corpse_hygiene：身边有没埋的尸体 → 想掩埋/拖回。 */
function handleCorpseHygiene(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  if (policyFor(ctx, self) === 'harsh') {
    return { ok: true, level: 'notice',
      notice: `你脚边还摊着没埋的尸首——夜里招东西，得自己动手埋了。` };
  }
  const hosted = getHostedPlayer(neuron, ctx);   // 离线托管玩家；在线 ⇒ null
  if (!hosted) {
    return { ok: true, level: 'notice', action: null,
      notice: `${name} 闻着风里的腥气，皱了皱眉——那具尸首该拖去埋了，不然夜里不太平。` };
  }
  // 托管：自动掩埋。**先 dryRun 问一次能不能埋**，再决定文案——
  //   ⛔ 不能"先发'埋好了'再动手"：还有肉的尸体按守卫是不埋的，谎报等于叙事骗人。
  const bury = ctx.world.tryBuryNearbyCarcass;
  const canBury = typeof bury === 'function' ? bury(hosted, true) : 'none';
  if (canBury !== 'ok') {
    const why = canBury === 'has_meat'
      ? `托管的 ${hosted.name} 在尸首边转了转，终究没动手——那上头还有肉没割干净，埋了可惜。`
      : `托管的 ${hosted.name} 闻着风里的腥气，皱了皱眉——这会儿没什么可埋的。`;
    return { ok: true, level: 'notice', action: null, notice: why };
  }
  return {
    ok: true, level: 'notice',
    action: () => { try { bury(hosted, false); } catch (_) { /* 热路径：掩埋失败不拖垮 tick */ } },
    notice: `托管的 ${hosted.name} 捏着鼻子，把脚边那具尸首拖到远处埋了，腥气这才散了些。`,
  };
}

/** C3 forage_broaden：大型兽不够了 → 试试小动物/植物。纯叙事。 */
function handleForageBroaden(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  const strong = neuron.axon === AXONS.TRY_PLANT;

  const hosted = getHostedPlayer(neuron, ctx);   // 离线托管玩家；在线 ⇒ null
  // 在线 ⇒ 只是"念头"（玩家自己去不去采是他的事），绝不代劳。
  if (!hosted) {
    return {
      ok: true, level: 'notice', action: null,
      notice: strong
        ? `${name} 这几日连大兽的影子都少见，只好把目光投向草丛里的小兽和挂着果的灌木。`
        : `${name} 摸了摸空了一半的皮囊，寻思着明儿不如往草深的地方走走，碰碰小兽和野果。`,
    };
  }

  // 托管：harsh ⇒ 无人代劳（与照料/掩埋同口径），只提示。
  if (policyFor(ctx, hosted) === 'harsh') {
    return {
      ok: true, level: 'notice', action: null,
      notice: `托管的 ${hosted.name} 望着空落落的草场，得自己想法子换换口粮。`,
    };
  }

  // 弱档（FORAGE_SMALL）只是"寻思"，不真动手——转采是强档（TRY_PLANT）才做的事。
  if (!strong) {
    return {
      ok: true, level: 'notice', action: null,
      notice: `托管的 ${hosted.name} 摸了摸空了一半的皮囊，寻思着明儿不如往草深的地方走走，碰碰小兽和野果。`,
    };
  }

  // 强档：先 dryRun 问一次能不能采，再决定文案（⛔ 不许先说"采到了"再动手）。
  const forage = ctx.world.tryForageNearby;
  const canForage = typeof forage === 'function' ? forage(hosted, true) : 'none';
  if (canForage !== 'ok') {
    const why = canForage === 'bag_full'
      ? `托管的 ${hosted.name} 摘了野果想往皮囊里塞，可腰间已经鼓鼓囊囊——先吃掉一些再说。`
      : `托管的 ${hosted.name} 在近旁转了一圈，这会儿没什么成熟的果子可摘。`;
    return { ok: true, level: 'notice', action: null, notice: why };
  }
  return {
    ok: true, level: 'notice',
    action: () => { try { forage(hosted, false); } catch (_) { /* 热路径：采集失败不拖垮 tick */ } },
    notice: `托管的 ${hosted.name} 连日不见大兽，索性在近旁的灌木里摘了些野果，用树叶包好收进皮囊。`,
  };
}

/** C4 selective_hunt_hint：见带崽母兽 → 克制念头。纯叙事，不强制。 */
function handleSelectiveHuntHint(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  return {
    ok: true, level: 'notice', action: null,
    notice: `${name} 望着那头护着崽的母兽，弓弦松了松——杀了它，这季怕是再难见着成群的影子。`,
  };
}

/** C5 tend_sprout：去照看那株芽（eraGate:2，stage1 恒 dormant，handler 仅在苏醒后用）。 */
function handleTendSprout(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  return {
    ok: true, level: 'notice', action: null,
    notice: `${name} 想起脚边那株冒头的嫩芽，顺手给它培了把土、浇了口泉水。`,
  };
}

/** C6 domestication_drift：老去那几丛专采的植物（eraGate:2）。 */
function handleReturnToPatch(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  return {
    ok: true, level: 'notice', action: null,
    notice: `${name} 脚底下熟门熟路，又往那几丛年年结果的植物走去——像是认得它们似的。`,
  };
}

/** D2 knowledge_seek_ecology：换季/异常 → 想去查生态学科。
 *  【托管纪律（铁律 1.6）】求知是**主动行为**——只给**在线**玩家递一句叙事提示；
 *    托管/离线不代劳（托管只做机械活，翻典籍得本人起念头，托管不会替他翻皮子）。
 *    离线 firing ⇒ notice 为空（index.js 见 result.notice 为空就不推送）。
 *  文案零裸数（铁律 1）：用处境词，不出现温度数字/百分比。 */
function handleKnowledgeHint(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  if (!self || !self.online || (self.life && self.life.dead)) {
    return { ok: true, level: 'notice', action: null, notice: null };
  }
  return {
    ok: true, level: 'notice', action: null,
    notice: '这阵子天时鸟兽都有些异样——回头去工作室翻翻那些记着鸟兽习性的皮子？',
  };
}

/** C3 tribe_vigilant：手里攥着一条威胁/敌情预警知识 → 夜里多留个心眼。
 *  纯叙事念头——不代劳、不改工事（工事加固是 camp_defense 的活）。
 *  门控（KNOWLEDGE_THREAT≥1）已在神经元层把"没听说过威胁"挡在外面，进来时念头已合法。 */
function handleTribeVigilant(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  return {
    ok: true, level: 'notice', action: null,
    notice: `${name} 想起前阵子听来的动静，夜里把火拨亮了些，临睡前又往洞口多瞧了两眼。`,
  };
}

// ============ C3 · 无出口补全（2026-09-26 · 只提点、不代劳）============
//  ⚠️ 这 3 个 handler 刻意**只提点、不代劳**。原设计里它们本该"自动修墙 / 自动采药 / 想种地"，
//    但那三件事都会替玩家产生实际收益，属于玩法决策——
//    在作者拍板前，先把"能发声"这条最低限度的接线补上，免得神经元继续哑着。
//    铁律 4（知识不跨角色）+ "NPC 不代工"在这里同样生效：替他操作 ≈ 替他学会一门本事。

/** C3 seed_curious：脚边冒出从没见过的芽 → 想试试能不能种。eraGate:2 当前恒 dormant。
 *  纯叙事念头——不代劳、不解锁种植（石器时代禁项 1.3 农业畜牧零解锁）。 */
function handleSeedCurious(neuron, ctx) {
  const self = ctx.world.state.players.get(neuron.playerId);
  const name = self ? self.name : '族人';
  return {
    ok: true, level: 'notice', action: null,
    notice: `${name} 蹲下身，盯着脚边那株从没见过的嫩芽看了好一会儿——这东西，能不能试着种种看？`,
  };
}

/** C3 shelter_repair：洞口工事缺口大 → 该补了。纯叙事，⛔ 不代动手。
 *  （托管自动加固是 camp_defense 的活；是否真替玩家搬枝搬石是玩法决策，先只把话说明白。） */
function handleShelterRepair(neuron, ctx) {
  const shelterId = neuron.shelterId || (neuron.id || '').replace('shelter_rep_', '');
  let total = 0;
  try {
    const fort = ctx.defense && ctx.defense.fortFor ? ctx.defense.fortFor(shelterId) : null;
    total = fort ? (fort.branches || []).length + (fort.stones || []).length : 0;
  } catch (_) { /* 热路径：查不到洞就当 0 块工事，不阻塞 */ }
  return {
    ok: true, level: 'notice', action: null,
    notice: `洞口空荡荡的——${total} 块工事撑着，风直往里灌，该找些枯枝石头补一补了。`,
  };
}

/** C3 medical_treat：洞里有伤员/病人 → 该采药敷药了。纯叙事，⛔ 不代治。
 *  只把"洞里有人撑不住了"说清楚，真动手采药敷药是玩家自己的事（知识私有，替他治≈替他学会）。 */
function handleMedicalTreat(neuron, ctx) {
  const shelterId = neuron.shelterId || (neuron.id || '').replace('medical_trt_', '');
  let who = '族人';
  try {
    const sh = ctx.defense && ctx.defense.getShelters
      ? ctx.defense.getShelters().find(s => s.id === shelterId) : null;
    if (sh) {
      const cx = sh.x + (sh.width || 16) / 2, cy = sh.y + (sh.height || 16) / 2;
      for (const p of ctx.world.state.players.values()) {
        if (p.life && p.life.dead) continue;
        if (p.life && !p.life.inShelter) continue;
        if (Math.hypot(p.x - cx, p.y - cy) > 120) continue;
        if (p.life && (p.life.wounded || p.life.illness)) { who = p.name || '族人'; break; }
      }
    }
  } catch (_) { /* 热路径：查不到洞就报"族人"，不阻塞 */ }
  return {
    ok: true, level: 'notice', action: null,
    notice: `洞里有人撑不住了——${who} 脸色发白，得找些草药、替他敷一敷伤口了。`,
  };
}

module.exports = { handle };
