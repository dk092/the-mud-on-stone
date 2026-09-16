// caretaker.js - 离线角色托管（玩家下线，角色不下线）
//
// 规则（依用户定案 + docs/03-场景与托管/岩洞庇护区场景规范、野外场景托管规范）：
//   1. 玩家下线，角色留在共享世界继续真实生活（其他玩家仍可见其踪迹，兽群同样会被人惊动）
//   2. 留有托管任务 → 优先执行任务（由 world.tickTasks 推进，途中发现自动绕行）
//   3. 任务结束 / 无任务 → 自动归洞（4km/h 真实步速，1:1 真实时间）
//   4. 洞内休息：inShelter=true（疲劳恢复 x3、体温恒定、消耗减半，由 life.tickLife 处理）
//   5. 渴了/饿了 → 出洞前往"自己记录过的"泉眼/浆果丛补给，再回洞；没有记录过 → 忍着（非致死）
//   6. 全程写入 life.log（育婴日志），上线时由回归简报自动回放"洞穴生存日记"
//
// 职责边界：本模块只做"决策 + 移动"；吃喝动作由 world 注入（复用资源状态机与持久化），
// 避免循环依赖与重复实现。托管保证角色不死（v1 约束：非致死）。

const explore = require('./explore');
const life = require('./life');

// 岩洞（族群的"家"，每个族人心中刻死的方位）
const CAVE_CENTER = { x: 395, y: 415 };
const CAVE_AREA = { x: 330, y: 340, width: 130, height: 150 };

// 真实步速：4km/h = 1.111 m/s ÷ 5(px/m) ≈ 0.222 px/s
const PX_PER_SEC = explore.WALK_SPEED_MPS / explore.PX_PER_METER;

// 补给触发阈值（预留足够往返余量）与吃到饱的停止线
const THIRST_TRIGGER = 35;
const HUNGER_TRIGGER = 35;
const EAT_UNTIL = 70;
const CHECK_INTERVAL_MS = 60 * 1000;   // 洞内阈值检查频率（1 分钟）

function inCave(x, y) {
  return x >= CAVE_AREA.x && x <= CAVE_AREA.x + CAVE_AREA.width &&
         y >= CAVE_AREA.y && y <= CAVE_AREA.y + CAVE_AREA.height;
}

// 由 world 在加载地图后注入洞穴区域（单一数据源，覆盖默认常量）
function setCave(area) {
  if (!area) return;
  Object.assign(CAVE_AREA, area);
  CAVE_CENTER.x = area.x + area.width / 2;
  CAVE_CENTER.y = area.y + area.height / 2;
}

function log(player, type, desc) {
  life.recordLifeEvent(player.life, type, desc);
}

/**
 * 启动 / 重启托管（下线或服务重启后调用）
 * 优先级：执行遗留任务 > 归洞 > 洞内休息
 */
function start(player) {
  player.caretaker = {
    mode: player.task ? 'finish_task'
        : (inCave(player.x, player.y) ? 'resting' : 'returning'),
    seekType: null,     // 'water' | 'food'
    targetId: null,
    lastCheck: 0,
    warned: false
  };
  log(player, 'event', modeText(player.caretaker.mode));
  return player.caretaker;
}

function modeText(mode) {
  switch (mode) {
    case 'finish_task': return '族人闭眼睡去，手上的活计还在继续……';
    case 'returning':   return '族人闭眼睡去，凭着刻在心里的方位，独自往岩洞走。';
    case 'resting':     return '族人回到岩洞，蜷进火塘边休息。';
    case 'seek':        return '族人动身寻找补给。';
    default:            return '族人开始独自生活。';
  }
}

/**
 * 从"已确认经验地图"中挑选补给目标
 * 水 → 最近的已记录泉眼；食物 → 最近的一丛"成熟且有余量"的已记录浆果
 * 没有记录过就返回 null（忍着，非致死）
 */
function pickTarget(player, ctx, type) {
  let best = null, bestD = Infinity;
  for (const m of player.marks.confirmed) {
    const res = ctx.resources.find(r => r.id === m.id);
    if (!res) continue;
    if (type === 'water' && res.subtype !== 'spring') continue;
    if (type === 'food') {
      if (res.subtype !== 'berry') continue;
      if (!res.lifeCycle || res.lifeCycle.state !== 'ripe' || res.stock <= 0) continue;
    }
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d < bestD) { bestD = d; best = res; }
  }
  return best;
}

/**
 * 推进一个离线角色（world 每 5 秒调用一次；dtMs 可加大步长用于测试快进）
 * @param {object} player 离线角色（online=false）
 * @param {number} dtMs   距上次推进的真实毫秒
 * @param {object} ctx    world 注入：{ resources, drinkAt(playerId,resId), eatAt(playerId,resId) }
 */
function step(player, dtMs, ctx) {
  const c = player.caretaker;
  if (!c) { start(player); return; }
  if (player.life.dead) { c.mode = 'gone'; return; } // 已长眠，不再行动
  if (c.mode === 'finish_task') return; // 遗留任务由 world.tickTasks 推进

  const stepPx = PX_PER_SEC * dtMs / 1000;

  // 真实步速移动；露天时体温跟随区域、累积疲劳（速率与在线托管一致）
  const moveToward = (tx, ty) => {
    player.life.inShelter = false;
    life.addFatigue(player.life, 0.05 * (dtMs / 5000));
    life.updateTemperature(player.life, player.y);
    const dx = tx - player.x, dy = ty - player.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= Math.max(stepPx, 2)) { player.x = tx; player.y = ty; return true; }
    player.x += dx / d * stepPx;
    player.y += dy / d * stepPx;
    return false;
  };

  // ===== 洞内休息：每分钟检查渴/饿 =====
  if (c.mode === 'resting') {
    player.life.inShelter = true;
    c.lastCheck += dtMs;
    if (c.lastCheck < CHECK_INTERVAL_MS) return;
    c.lastCheck = 0;
    if (player.life.thirst < THIRST_TRIGGER) {
      const t = pickTarget(player, ctx, 'water');
      if (t) {
        c.mode = 'seek'; c.seekType = 'water'; c.targetId = t.id; c.warned = false;
        log(player, 'event', `渴意难忍，独自出洞，前往记忆中的「${t.name}」饮水。`);
        return;
      }
    }
    if (player.life.hunger < HUNGER_TRIGGER) {
      const t = pickTarget(player, ctx, 'food');
      if (t) {
        c.mode = 'seek'; c.seekType = 'food'; c.targetId = t.id; c.warned = false;
        log(player, 'event', `饥肠辘辘，独自出洞，前往记忆中的「${t.name}」采食。`);
        return;
      }
    }
    // 没记录过任何水源/食物：只能忍着（非致死，状态描述会变差）
    if ((player.life.thirst < THIRST_TRIGGER || player.life.hunger < HUNGER_TRIGGER) && !c.warned) {
      c.warned = true;
      log(player, 'warning', '族群记忆里找不到能去的水源或食物，族人只能咬牙忍着。');
    }
    return;
  }

  // ===== 归洞 =====
  if (c.mode === 'returning') {
    if (moveToward(CAVE_CENTER.x, CAVE_CENTER.y)) {
      c.mode = 'resting';
      c.lastCheck = 0; c.warned = false;
      player.life.inShelter = true;
      log(player, 'rest', '回到岩洞，蜷进火塘边休息。');
    }
    return;
  }

  // ===== 出洞补给 =====
  if (c.mode === 'seek') {
    const res = ctx.resources.find(r => r.id === c.targetId);
    // 目标失效（被啃食/腐烂/采空/标记丢失）→ 重新决策
    const bad = !res || (c.seekType === 'food' && (!res.lifeCycle || res.lifeCycle.state !== 'ripe' || res.stock <= 0));
    if (bad) {
      log(player, 'event', `赶到「${res ? res.name : '记忆中的地方'}」，却发现来晚了，只得重新打算。`);
      start(player);
      player.caretaker.mode = inCave(player.x, player.y) ? 'resting' : 'returning';
      return;
    }
    if (moveToward(res.x + 8, res.y + 8)) {
      if (c.seekType === 'water') ctx.drinkAt(player.id, res.id);
      else ctx.eatAt(player.id, res.id);
      log(player, 'event', '补给完毕，踏上归途。');
      c.mode = 'returning';
      c.targetId = null;
    }
  }
}

/**
 * 遗留任务完成钩子（world.tickTasks 在离线角色到达终点时调用）
 */
function onTaskDone(player) {
  const c = player.caretaker;
  if (!c || c.mode !== 'finish_task') return;
  c.mode = inCave(player.x, player.y) ? 'resting' : 'returning';
  c.lastCheck = 0; c.warned = false;
  log(player, 'event', c.mode === 'resting' ? '手上的活计干完了，回火塘边休息。' : '手上的活计干完了，动身返回岩洞。');
}

/**
 * 服务重启后恢复托管：所有离线角色按当前位置/遗留任务重新决策
 */
function resumeAll(players) {
  for (const p of players) {
    if (!p.online) start(p);
  }
}

module.exports = {
  start,
  step,
  onTaskDone,
  resumeAll,
  inCave,
  setCave,
  CAVE_CENTER,
  CAVE_AREA
};
