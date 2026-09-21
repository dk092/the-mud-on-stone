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
    case AXONS.PLAYER_SLEEP_NEAR:
    case AXONS.PLAYER_COLD:
    case AXONS.PLAYER_FATIGUED: {
      return { ok: false, reason: 'player_care 神经元尚未接入（P1）' };
    }

    default:
      return { ok: false, reason: `未知 axon: ${axon}` };
  }
}

/** 找火塘附近最近的托管玩家 */
function findNearestHostedPlayer(fire, ctx) {
  let best = null, bestD = Infinity;
  // 45px 火塘保温半径 + 15px 余量 = 60px
  const r2 = 60 * 60;
  for (const player of ctx.world.state.players.values()) {
    if (player.online) continue;            // 只看托管（离线）角色
    if (player.life && player.life.dead) continue;
    const d2 = (player.x - fire.x) ** 2 + (player.y - fire.y) ** 2;
    if (d2 <= r2 && d2 < bestD) { bestD = d2; best = player; }
  }
  return best;
}

module.exports = { handle };
