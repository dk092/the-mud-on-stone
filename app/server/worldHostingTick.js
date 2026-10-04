'use strict';
// worldHostingTick.js —— 离线托管推进（5 秒 tick 那一档）
//   （自 world.js 第 3633–3860 行整段搬出；world.js 切分 · **第 3 刀**，2026-09-24）
//
// 【为什么切得动】这 8 个函数在 world.js 内**只出现 2 处**（定义 + 导出），零内部调用者；
//   调用方是 index.js 的 5s / 60s tick（world.tickCaretaker / world.flushOnlinePlayers 等）
//   以及 commands/hosting.js ⇒ 搬走不牵动 world.js 内部任何逻辑。
//
// 【依赖注入】本模块**不 require world**（会成环）。world.js 侧的 12 件注入进来。
//   ⚠️ stewardAllowed 定义在注入点之后的第 3906 行，但它是函数声明（已提升）⇒ 可以注入。
//   caretaker / defense / explore / fauna / life / smoke 是叶子模块，直接 require 无环。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const life = require('./life');
const explore = require('./explore');
const fauna = require('./fauna');
const caretaker = require('./caretaker');
const defense = require('./defense');
const smoke = require('./smoke');

/**
 * @param {object} deps  { state, BERRY_RECOVER_MS, TIME_SCALE, WOLF_EVENT_RATE,
 *                         drink, harvest, inCave, observe, recordNearby,
 *                         savePlayer, saveResources, stewardAllowed, emitItemDestroy }
 */
module.exports = function createWorldHostingTick(deps) {
  const { state, BERRY_RECOVER_MS, TIME_SCALE, WOLF_EVENT_RATE,
          drink, harvest, inCave, observe, recordNearby,
          savePlayer, saveResources, stewardAllowed, emitItemDestroy } = deps;

// ============ 离线托管推进（5 秒 tick） ============
/** 托管饮水回调：到达泉眼后补满润泽（写入育婴日志） */
function caretakerDrink(playerId, resId) {
  const player = state.players.get(playerId);
  const res = state.resources.find(r => r.id === resId);
  if (!player || !res || res.subtype !== 'spring') return;
  // 托管补给走食物表；hosted 状态下不是保命兜底，仅按需补水（泉水一次 +50，足够）
  life.applyFood(player.life, 'spring');
}

/** 托管采食回调：到达浆果丛后吃到七成饱或采空为止（规则与玩家采集一致） */
function caretakerEat(playerId, resId) {
  const player = state.players.get(playerId);
  const res = state.resources.find(r => r.id === resId);
  if (!player || !res || res.subtype !== 'berry') return;
  let guard = 0;
  while (player.life.hunger < 70 && res.stock > 0 && guard++ < 10) {
    res.stock--;
    // 托管只吃无毒浆果（保命，不冒险误食毒果）
    life.applyFood(player.life, 'berry');
    if (res.stock <= 0) {
      res.lifeCycle.state = 'depleted';
      res.lifeCycle.since = Date.now();
      res.lifeCycle.nextAt = Date.now() + BERRY_RECOVER_MS * TIME_SCALE;
      saveResources();
    }
  }
}

/** 每 5 秒推进所有离线托管角色 */
function tickCaretaker(dtMs = 5000) {
  const ctx = {
    get resources() { return state.resources; },
    drinkAt: caretakerDrink,
    eatAt: caretakerEat
  };
  for (const p of state.players.values()) {
    if (p.online) continue;
    // 【基础托管】没把家里的事托给族里 ⇒ 没人替他张罗：不归洞、不取粮、也不替他添柴。
    //   （跳过 = 留在原地、按真实时间消耗；代谢那一侧的 policy 由 hostingPolicyFor 同步为 harsh）
    if (!stewardAllowed(p)) continue;
    caretaker.step(p, dtMs, ctx);
    // ===== 托管专属：火堆自动补燃（每 ~30s 才检查一次，节流）=====
    tickAutoRefuel(p, dtMs);
  }
}

/** 托管专属火堆自动补燃。节流：累计到 30s 才检查一次。
 *  条件：洞中/近火 + 玩家 wood>0 + 附近有火且燃烧余量 < 3min → 自动添 1 根。
 *  在线玩家不自动补（防躺赢）。 */
function tickAutoRefuel(player, dtMs) {
  player._refuelAccum = (player._refuelAccum || 0) + dtMs;
  if (player._refuelAccum < 30000) return;
  player._refuelAccum = 0;
  // 只补离玩家最近的那堆火
  const fires = smoke.fires();
  if (!fires.length) return;
  let near = null, nearD = Infinity;
  for (const f of fires) {
    const d = Math.hypot(player.x - f.x, player.y - f.y);
    if (d < nearD) { nearD = d; near = f; }
  }
  if (!near || nearD > 400) return; // 太远，不管
  const secLeft = (near.burnLeftSec || 0) + (near.wood || 0) * smoke.fireSecPerWood;
  if (secLeft > 180) return; // 还够烧 3 分钟以上，先不添
  const materials = player.materials || (player.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 });
  if ((materials.wood || 0) < 1) return; // 没柴了
  materials.wood -= 1;
  smoke.feed(near, 1);
  savePlayer(player);
}

/**
 * 生兽皮腐败倒计时检查。
 * 每 tickTasks 推进：扫 inventory 里 type=hide, kind=raw_hide 且 spoilAt<=now 的条目 → 移除并叙事告知。
 * 鞣好的皮（tanned_hide）不走这里——鞣制后油脂吃进去了，能放很久（暂不设腐败）。
 * 注：flayHideCmd 设定的 spoilAt 是"剥取时刻的环境基线"（岩洞 72h / 露天 24h），
 *     目前不做动态速率调整（比如剥在洞里拿到露天腐败加速），简化处理。
 */
function tickHideSpoilage(player, now, events) {
  const inv = player.inventory || [];
  let changed = false;
  const spoiledHides = [];
  for (let i = inv.length - 1; i >= 0; i--) {
    const it = inv[i];
    if (it.type !== 'hide' || it.kind !== 'raw_hide') continue;
    if (it.spoilAt && it.spoilAt <= now) {
      spoiledHides.push(it);
      if (emitItemDestroy) emitItemDestroy(it);   // M02：生皮腐败弃置移除前 → token 失效
      inv.splice(i, 1);
      changed = true;
    }
  }
  if (!changed) return;
  // 清掉空条目
  player.inventory = inv.filter(i => (i.portions || 1) > 0);
  savePlayer(player);
  if (spoiledHides.length > 0) {
    const labels = spoiledHides.map(h => h.label || '生兽皮');
    const text = player.role === 'scout'
      ? `【腐败观测】你身上 ${labels.join('、')} 已过保鲜期——生皮发馊发黑，油脂渗出来糊满手指，不能再鞣了。弃置。`
      : `你翻了翻身上——${spoiledHides.length === 1 ? '那张生兽皮' : '几张生兽皮'}已经发馊发黑，油脂糊满手指，不能再鞣了。你叹气把它丢在地上。`;
    events.push({ player, type: 'system', title: '【生皮坏了】', lines: [text], ...observe(player.id) });
    life.recordLifeEvent(player.life, 'event', `生皮腐败，弃置。${spoiledHides.length} 张。`);
  }
}

/**（每分钟由 index.js 调用）：
 * 夜间在洞外的在线角色有概率触发警戒事件（文字事件，需玩家决断，无战斗数值）
 * @returns {Array<{playerId:string, event:object}>}
 */
function nightPatrol(now = Date.now()) {
  if (!explore.isNight(now)) return [];
  const events = [];
  for (const p of state.players.values()) {
    if (!p.online || p.pendingConfirm) continue;
    if (p.life.inShelter || inCave(p.x, p.y)) continue;  // 火塘旁安全
    if (Math.random() >= WOLF_EVENT_RATE) continue;
    p.pendingConfirm = { type: 'wolf' };
    events.push({
      playerId: p.id,
      event: {
        name: '黑暗中的低吠',
        subtype: 'wolf',
        hint: '低沉的吠声从黑暗中传来，几点绿光在视野边缘游移——洞狼群盯上了你。你的火把还剩半截。',
        choices: ['挥动火把驱离', '悄声退向岩洞']
      }
    });
  }
  return events;
}

/**
 * 途中发现的决断（继续 / 记录 / 采集 / 饮水 / 停止 / 洞狼应对）
 */
function confirmEvent(playerId, choice, opts = {}) {
  // `opts.now` 可注入：夜袭决断会把 lastRaidAt 落进防御层，须与 tickNight 同一时钟口径
  const now = opts.now || Date.now();
  const player = state.players.get(playerId);
  if (!player?.pendingConfirm) return { ok: false, error: '没有待决断的发现。' };

  // 洞狼夜间警戒：文字事件，无战斗数值（轻度 debuff，不致死）
  if (player.pendingConfirm.type === 'wolf') {
    player.pendingConfirm = null;
    let message;
    if (choice === '挥动火把驱离') {
      if (Math.random() < 0.8) {
        life.addFatigue(player.life, 2);
        message = '你把火把抡得呼呼作响，亮圈猛地扩大——黑暗中的绿眼睛迟疑了一下，低吠着退回了夜色深处。';
      } else {
        life.addFatigue(player.life, 5);
        life.recordLifeEvent(player.life, 'warning', '夜遇洞狼，贴身擦过，险些受伤。');
        message = '火光撕开的缺口太小，一头洞狼贴着你擦了过去，爪尖勾破了皮袄。它没有回头——但你的心还在狂跳。';
      }
    } else {
      life.addFatigue(player.life, 1);
      message = '你压低身子，悄声退出狼群的视线。身后传来爪子刨雪的声音——它们守住了那片林子。';
    }
    savePlayer(player);
    return { ok: true, message, ...observe(playerId) };
  }

  // 洞口夜袭：营地防御决断（威慑 / 添加枯枝 / 躲避；无战斗数值、非致死）
  if (player.pendingConfirm.type === 'raid') {
    const r = defense.resolveRaid(player, choice, { shelters: state.shelters, savePlayer: (pp) => savePlayer(pp), now });
    player.pendingConfirm = null;
    savePlayer(player);
    return { ok: true, message: r.message, ...observe(playerId) };
  }

  // 兽群遭遇：单人可继续/停止/试探逼近（围猎下一轮接回；minParty=4 铁律，单人不围猎）
  if (player.pendingConfirm.herdId) {
    const h = fauna.state.herds.find(x => x.id === player.pendingConfirm.herdId);
    let message;
    if (choice === '停止') {
      player.task = null;
      message = '你伏低身体停在原地，不再逼近兽群。';
    } else if (choice === '试探逼近') {
      // 单人试探：仅推高象群警觉（姿态前推一档），不围猎、不削减数量、不触发落坑
      if (h) fauna.probeHerd(h.id, { now });
      const react = h ? fauna.describePosture(h).lines.join('') : '';
      message = '你压低身形，试探着往前凑了凑。' + react;
    } else {
      message = `你记下${h ? h.name : '兽群'}的方位与风向，放轻脚步继续前行。`;
    }
    player.pendingConfirm = null;
    if (player.task && choice !== '停止') player.task.status = 'moving';
    savePlayer(player);
    return { ok: true, message, ...observe(playerId) };
  }

  const res = state.resources.find(r => r.id === player.pendingConfirm.resourceId);
  let message = '';
  switch (choice) {
    case '采集': {
      const r = harvest(playerId);
      if (r.ok) message = r.message;
      break;
    }
    case '饮水': {
      const r = drink(playerId);
      if (r.ok) message = r.message;
      break;
    }
    case '记录': {
      const r = recordNearby(playerId);
      if (r.ok) message = r.message;
      break;
    }
    case '停止':
      player.task = null;
      message = '你停下脚步，原地观察。';
      break;
    case '继续':
    default:
      message = '你记下方位，继续前行。';
      break;
  }
  player.pendingConfirm = null;
  if (player.task && choice !== '停止') player.task.status = 'moving';
  savePlayer(player);
  return { ok: true, message, ...observe(playerId) };
}

// 每分钟保存所有在线玩家
function flushOnlinePlayers() {
  for (const p of state.players.values()) savePlayer(p);
}


  return {
    caretakerDrink, caretakerEat, tickCaretaker, tickAutoRefuel,
    tickHideSpoilage, nightPatrol, confirmEvent, flushOnlinePlayers
  };
};
