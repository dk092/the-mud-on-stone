// defense.js - 营地防御骨架（docs/01-核心系统/stoneage-camp-food-defense.md §二/§三）
// ============================================================================
// 【定位】岩洞洞口工事（搬石头 / 堆枝堵洞）+ 夜间野兽侵扰判定 + 掩埋尸体（降低气味源）。
//   - 防御不靠数值面板：工事的多少只影响夜袭结算的走向，玩家看到的永远是处境叙事。
//   - 夜袭概率（服务端内部）：洞口火熄 / 附近有鲜肉（粮仓存货、未掩埋尸体）→ 升；
//     工事越多 → 降；一夜至多来一回（冷却 20h）。
//   - 在线有人守洞 → 文字决断事件（威慑 / 添加枯枝 / 躲避），无战斗数值、不致死；
//     没人在（全员离线）→ 直接结算：可能有仓里被叼走的肉（非致死），留一段"夜里有过响动"的痕迹，
//     归来后用「查看洞口」可见。
//   - 掩埋尸体：清走残骨血肉、压土掩埋 → 不再吸引野兽（尸体带 remaining>0 时拒绝，埋了可惜）。
//
// 【持久化】.data/world/defense.json：每个岩洞一份工事与夜袭记录（重启不丢）。
// 【铁律】无数值化 / 双档文案（scout 原始观测，member 直白结论）/ 不 require world（避免循环依赖）。
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const explore = require('./explore');
const life = require('./life');
const smoke = require('./smoke');
const larder = require('./larder');
const carcass = require('./carcass');
const { dataRoot } = require('./_dataRoot');
// D5：knowledge.emit 生产发射点——夜袭触发时发 threat_warning 知识项，
//   让 tribe_vigilant 神经元真正活起来（C3 知识反哺链路）。
let knowledgeMod = null;
try { knowledgeMod = require('./knowledge'); } catch (e) { /* knowledge 不可用不影响夜袭主流程 */ }

const WORLD_DIR = path.join(dataRoot(), 'world');
const DEFENSE_FILE = path.join(WORLD_DIR, 'defense.json');

// 内部量（玩家文案绝不出现）
const NEAR_PX         = 20;   // 离洞多近算"在洞口"
const RESOURCE_NEAR_PX = 30;  // 找石块/枯枝的半径
const BRANCH_HP       = 2;    // 枯枝堆：容易被扒开
const STONE_HP        = 3;    // 石堆：更结实
const RAID_COOLDOWN   = 20 * 3600 * 1000;  // 一夜至多一回
const RAID_BASE       = 0.0012;            // 每 5s 检查的基础概率（夜里仅火好、肉少、有工事时几乎不来）
const RAID_FIRE_OUT   = 0.002;             // 洞口火熄
const RAID_MEAT       = 0.0015;            // 附近有存货（粮仓/冻窖）
const RAID_CARCASS    = 0.0008;            // 附近有未掩埋的残尸
const RAID_OBSTACLE   = 0.0004;            // 每件工事的威慑折减
const RAID_CHECK_MS   = 5 * 60 * 1000;     // 夜袭检查节流（每 5 分钟 roll 一次）

const state = { forts: {} }; // shelterId → { branches, stones, lastRaidAt, lastNightText, lastNightAt }

function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

function load() {
  state.forts = {};
  if (!fs.existsSync(DEFENSE_FILE)) return;
  try {
    const data = persist.readJson(DEFENSE_FILE, '[defense] 营地防御') || {};
    if (data.forts && typeof data.forts === 'object') state.forts = data.forts;
  } catch (e) {
    console.error('[defense] 营地防御加载失败：', e.message);
  }
}

function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(DEFENSE_FILE, { savedAt: Date.now(), forts: state.forts }, '[defense] 营地防御');
  } catch (e) {
    console.error('[defense] 营地防御落盘失败：', e.message);
  }
}

function fortFor(shelterId) {
  if (!state.forts[shelterId]) {
    state.forts[shelterId] = { branches: [], stones: [], lastRaidAt: 0, lastNightText: null, lastNightAt: 0 };
  }
  return state.forts[shelterId];
}

// 点到矩形（洞体）的最近距离；<=0 即在洞内
function distToRect(px, py, r) {
  const dx = Math.max(r.x - px, 0, px - (r.x + (r.width || 16)));
  const dy = Math.max(r.y - py, 0, py - (r.y + (r.height || 16)));
  return Math.hypot(dx, dy);
}

/** 找玩家身边的岩洞（含半成品——半成品洞也可以先堵上） */
// shelters 由 world 注入（避免 require world）：
let SHELTERS = [];
function setShelters(list) { SHELTERS = list || []; }
/**
 * 读回当前注入的 shelters。
 * 【为什么必须有】neuron/index.js 的 `ensureCampDefenseNeurons` 与 world.js 的 `getCampSignals`
 *   都依赖 `deps.defense.getShelters()`；本函数在 0a4ccd0 引入调用时**被漏实现**，
 *   于是 camp_defense / shelter_repair / medical_treat 三个 neuron 在生产里**从未注册**
 *   （`deps.defense.getShelters` 为 undefined，整个分支静默跳过）。2026-09-22 标定时发现，回归见 [2b]。
 */
function getShelters() { return SHELTERS; }
function findNearbyShelter(x, y, rangePx = NEAR_PX) {
  let best = null, bestD = Infinity;
  for (const s of SHELTERS) {
    const d = distToRect(x, y, s);
    if (d < bestD) { bestD = d; best = s; }
  }
  return bestD <= rangePx ? best : null;
}

function obstacleCount(fort) { return (fort.branches.length + fort.stones.length); }

// 资源中心点（width/height 缺省 16；与 trap_trigger/construction 口径一致）
function resCenter(r) {
  return { cx: r.x + (r.width || 16) / 2, cy: r.y + (r.height || 16) / 2 };
}

function findNearbyResource(x, y, resources, subtypes) {
  let best = null, bestD = Infinity;
  for (const r of (resources || [])) {
    if (!subtypes.includes(r.subtype)) continue;
    const { cx, cy } = resCenter(r);
    const d = Math.hypot(cx - x, cy - y);
    if (d < bestD) { bestD = d; best = r; }
  }
  return bestD <= RESOURCE_NEAR_PX ? best : null;
}

// ============ 气味源（鲜肉吸引）判定 ============
/** 附近有没有"会招野兽的东西"：粮仓/冻窖有存货、未掩埋的带肉残尸 */
function meatAttraction(x, y) {
  const stocked = larder.nearby(x, y, 60).some(s => larder.usedCapacity(s) > 0);
  const carcasses = carcass.nearbyWithMeat(x, y, 40).filter(c => !c.buried);
  return { stocked, carcass: carcasses.length > 0 ? carcasses[0] : null };
}

// ============ 指令 ============
const isScout = (p) => !!(p && p.role === 'scout');

/**
 * dispatch(raw, playerId, worldRef) → result|null（commands/index.js 调用口径）
 * worldRef 需要：state.players / state.resources / observe(pid) / savePlayer(p)
 */
function dispatch(raw, playerId, worldRef) {
  const w = worldRef;
  if (!['搬石头', '堆枝堵洞', '掩埋尸体', '查看洞口'].includes(raw)) return null;
  const player = w.state.players.get(playerId);
  if (!player) return null;
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再干这个。' };
  }

  if (raw === '查看洞口') return viewEntrance(player, w);
  if (raw === '掩埋尸体') return buryCarcass(player, w);
  return buildObstacle(player, raw, w);
}

// —— 搬石头 / 堆枝堵洞 ——
function buildObstacle(player, raw, w) {
  const sh = findNearbyShelter(player.x, player.y);
  if (!sh) {
    return { ok: false, error: '这里离哪个洞口都不挨着——工事得堆在洞口才挡得住夜里的东西。' };
  }
  if (raw === '搬石头') {
    if (player.life.fatigue > 80) {
      return { ok: false, error: '你累得胳膊都抬不起来，石头是搬不动的，先歇够了再来。' };
    }
    const rock = findNearbyResource(player.x, player.y, w.state.resources, ['rock', 'stone']);
    if (!rock) {
      return { ok: false, error: '附近没见着能搬的石块——去河滩、坡根找找大点的砾石再搬回来。' };
    }
    life.addFatigue(player.life, 8);
    life.refresh(player.life, { night: explore.isNight() });
    const fort = fortFor(sh.id);
    fort.stones.push({ hp: STONE_HP, addedAt: Date.now() });
    save();
    w.savePlayer(player);
    return {
      ok: true, action: 'scout', title: '【洞口工事】',
      lines: isScout(player)
        ? [
            '【搬石堵口】',
            `石源：${rock.name || '砾石堆'}，取可抱之石，往返搬运`,
            `落点：${sh.name} 洞口，沿门轴一侧叠放，留一人侧身缝`,
            '垒法：大石垫底、小石填缝，重心朝内不易被拱开',
            '> 洞口的石堆又高了些。'
          ]
        : [`你来回几趟，把几块大石头搬到${sh.name}的洞口，贴着门轴一侧码好——野兽想拱进来，得先费一番力气。`],
      ...w.observe(player.id)
    };
  }
  // 堆枝堵洞
  const wood = findNearbyResource(player.x, player.y, w.state.resources, ['wood', 'bush']);
  if (!wood) {
    return { ok: false, error: '附近没有枯枝柴草可收——找片灌木或枯木林再回来堆。' };
  }
  life.addFatigue(player.life, 4);
  life.refresh(player.life, { night: explore.isNight() });
  const fort = fortFor(sh.id);
  fort.branches.push({ hp: BRANCH_HP, addedAt: Date.now() });
  save();
  w.savePlayer(player);
  return {
    ok: true, action: 'scout', title: '【洞口工事】',
    lines: isScout(player)
      ? [
          '【堆枝堵洞】',
          `料源：${wood.name || '枯木/灌木'}，取带杈的硬枝`,
          `落点：${sh.name} 洞口，枝头朝外交错搭放`,
          '用法：枝杈交错成障，兽爪一拨就响——既是阻，也是警',
          '> 洞口的枝堆又厚了一层。'
        ]
      : [`你抱来一捆捆枯枝，枝头朝外交错着堆在${sh.name}的洞口——有什么东西夜里想进来，枝子会先响。`],
    ...w.observe(player.id)
  };
}

// —— 掩埋尸体 ——
/**
 * 掩埋的**核心动作**（判定 + 落状态 + 疲劳，**不含玩家报告**）。
 * 抽出来是为了让"指令路径"与"托管自动掩埋"共用**同一套守卫**，
 * ⛔ 别在 world.js 那边另写一份（两处各写一套迟早漂开）。
 * 守卫：① 附近得有残骸 ② 已埋过不重复 ③ **还有肉的不埋**（埋了可惜，先分割干净）。
 */
function buryCarcassCore(player) {
  const list = carcass.nearbyAny(player.x, player.y, 10);
  if (!list.length) {
    return { ok: false, error: '附近没有可掩埋的残骸——尸体旁再动手。' };
  }
  const c = list[0];
  if (c.buried) {
    return { ok: false, error: '这具残骸已经压土埋过了，气味压得住。' };
  }
  if (c.remaining > 0) {
    return { ok: false, error: '这具尸体上还有肉没割——埋了可惜，先分割干净，剩下的残骨血肉再来埋。' };
  }
  c.buried = true;
  c.buriedAt = Date.now();
  carcass.save();
  life.addFatigue(player.life, 5);
  life.refresh(player.life, { night: explore.isNight() });
  return { ok: true };
}

function buryCarcass(player, w) {
  const r = buryCarcassCore(player);
  if (!r.ok) return { ok: false, error: r.error };
  w.savePlayer(player);
  return {
    ok: true, action: 'scout', title: '【掩埋】',
    lines: isScout(player)
      ? [
          '【掩埋残骸】',
          '清场：残骨血肉归拢一处',
          '压土：覆土踩实，再压几块石片防扒',
          '气味：血腥渗土即断，远处的鼻子闻不到了',
          '> 气味源已除。'
        ]
      : ['你把残骨血肉归拢到一处，覆上土、踩实，再压了几块石片。风从上面刮过去，什么味道也带不走了。'],
    ...w.observe(player.id)
  };
}

// —— 查看洞口 ——
function viewEntrance(player, w) {
  const sh = findNearbyShelter(player.x, player.y);
  if (!sh) {
    return { ok: false, error: '先走到哪个洞口边上再看。' };
  }
  const cx = sh.x + (sh.width || 16) / 2, cy = sh.y + (sh.height || 16) / 2;
  const fort = fortFor(sh.id);
  const fire = smoke.litFireNear(cx, cy, 40);
  const att = meatAttraction(cx, cy);
  const lines = [];
  let title = '【洞口】';
  if (isScout(player)) {
    lines.push('【洞口观测】 ' + sh.name);
    lines.push(`工事：石堆${fort.stones.length ? '已成垒、叠放稳固' : '未见'}，枝堆${fort.branches.length ? '交错成障、枝头朝外' : '未见'}`);
    lines.push(`洞口火：${fire ? '燃着，烟往夜风里走' : '没火——黑黢黢一大片'}`);
    if (att.stocked) lines.push('气味：近处存着吃食，腥气盖不住');
    if (att.carcass) lines.push('气味：附近有未处理的残骸，血腥味顺风能飘出老远');
    if (fort.lastNightText && Date.now() - (fort.lastNightAt || 0) < 2 * 24 * 3600 * 1000) {
      lines.push('近期痕迹：' + fort.lastNightText);
    }
  } else {
    title = '【洞口】';
    let desc = '';
    if (fort.stones.length && fort.branches.length) desc = '洞口又压着石头又堆着枯枝，堵得严实';
    else if (fort.stones.length) desc = '洞口码着几块大石头';
    else if (fort.branches.length) desc = '洞口堆着枯枝，碰一下就响';
    else desc = '洞口空荡荡的，什么遮挡也没有';
    lines.push(`${sh.name}：${desc}。洞口的火${fire ? '燃着，烟味驱着夜里的东西' : '熄着——黑得很'}`);
    if (att.carcass) lines.push('附近的残骸还没埋，腥气顺风飘——夜里怕是要招东西。');
    if (fort.lastNightText && Date.now() - (fort.lastNightAt || 0) < 2 * 24 * 3600 * 1000) {
      lines.push(fort.lastNightText);
    }
  }
  return { ok: true, action: 'scout', title, lines, ...w.observe(player.id) };
}

// ============ 夜袭判定（index 每分钟调；内部再按 5 分钟节流） ============
/**
 * @param {number} now
 * @param {object} ctx { shelters, players, inCave(x,y), savePlayer(p) }
 * @returns {{ events: Array<{playerId, event}>, notices: Array<object> }}
 */
let _lastCheckAt = 0;
function tickNight(now = Date.now(), ctx = {}) {
  const out = { events: [], notices: [] };
  if (!explore.isNight(now)) return out;
  if (now - _lastCheckAt < RAID_CHECK_MS) return out;
  _lastCheckAt = now;
  setShelters(ctx.shelters);

  for (const sh of SHELTERS) {
    if (sh.halfBuilt) continue; // 半成品洞没人当庇护所，野兽也懒得去
    const fort = fortFor(sh.id);
    if (now - (fort.lastRaidAt || 0) < RAID_COOLDOWN) continue;

    // 洞口火
    const cx = sh.x + (sh.width || 16) / 2, cy = sh.y + (sh.height || 16) / 2;
    const fire = smoke.litFireNear(cx, cy, 40);
    // 谁在里面（在线守洞 / 离线歇息）
    const occupants = (ctx.players || []).filter(p => p.life && (p.life.inShelter || (ctx.inCave && ctx.inCave(p.x, p.y)))
      && Math.hypot((p.x - cx), (p.y - cy)) < 120);
    if (!occupants.length) continue; // 空洞不袭（没肉没人，白跑）

    // 吸引与概率
    const att = meatAttraction(cx, cy);
    let chance = RAID_BASE;
    if (!fire) chance += RAID_FIRE_OUT;
    if (att.stocked) chance += RAID_MEAT;
    if (att.carcass) chance += RAID_CARCASS;
    chance -= obstacleCount(fort) * RAID_OBSTACLE;
    if (chance <= 0) continue;
    if (Math.random() >= chance) continue;

    // 来了
    fort.lastRaidAt = now;
    const online = occupants.filter(p => p.online);
    if (online.length) {
      // 在线：交给洞里的人决断（一人决断，全洞受益——无组队面板，靠"在场"）
      const watcher = online.find(p => !p.pendingConfirm) || online[0];
      watcher.pendingConfirm = { type: 'raid', shelterId: sh.id };
      if (ctx.savePlayer) ctx.savePlayer(watcher);
      out.events.push({
        playerId: watcher.id,
        event: {
          name: '洞口的响动',
          subtype: 'raid',
          hint: att.carcass || att.stocked
            ? `${sh.name}外传来窸窸窣窣的响动——有什么东西循着腥气摸到洞口了，枯枝被踩得咔咔作响。`
            : `${sh.name}外传来窸窸窣窣的响动——黑影在洞口外围徘徊， ${fire ? '火光把它的影子投在洞壁上' : '洞口没有火，只有它的眼睛反着光'}。`,
          choices: ['威慑', '添加枯枝', '躲避']
        }
      });
    } else {
      // 全员离线：直接结算——工事/火挡一挡，可能被叼走点存粮（非致死）
      out.notices.push(...resolveOfflineRaid(sh, fort, fire, att, now));
    }
    // D5：夜袭触发 ⇒ 发 threat_warning 知识项，洞里的人都是携带者。
    //   幂等：同 shelter 重复夜袭按 topic 合并载体，不重复建项。
    //   try/catch 兜底：知识账本登记失败不影响夜袭主流程。
    try {
      if (knowledgeMod && occupants.length) {
        knowledgeMod.emit({
          kind: knowledgeMod.KIND.THREAT_WARNING,
          topic: 'raid:' + sh.id,
          payload: { shelterId: sh.id, at: now },
          carriers: occupants.map(p => ({ kind: 'player', id: String(p.id) })),
          propagation: { scope: knowledgeMod.SCOPE.LOCAL, latencyMs: 0, trigger: knowledgeMod.TRIGGER.EVENT_SEEN },
          nowMs: now
        });
      }
    } catch (e) { /* 知识登记失败不影响夜袭 */ }
    save();
  }
  return out;
}

/** 离线营地夜袭结算：非致死；掉的是粮仓存货，塌的是工事 */
function resolveOfflineRaid(sh, fort, fire, att, now) {
  const notices = [];
  const obs = obstacleCount(fort);
  const defended = fire && obs >= 2;
  // 洞中心（粮仓/气味判定均以洞中心为锚，与 tickNight 的 meatAttraction 口径一致）
  const cx = sh.x + (sh.width || 16) / 2, cy = sh.y + (sh.height || 16) / 2;
  let took = false;
  if (att.stocked) {
    const store = larder.nearby(cx, cy, 60).find(s => larder.usedCapacity(s) > 0);
    if (store) {
      // 工事厚/火旺 → 多半只留下爪印；否则叼走一两份
      const stealN = defended ? 0 : (Math.random() < 0.5 ? 1 : 2);
      for (let i = 0; i < stealN; i++) {
        const r = larder.withdraw(store.id, 'meat', 1, now);
        if (r.ok) took = true;
        else break;
      }
    }
  }
  // 野兽扒开工事：折损一件
  if (!defended && obs > 0 && Math.random() < 0.6) damageObstacle(fort);

  fort.lastNightAt = now;
  if (took) {
    fort.lastNightText = '夜里有过响动——仓里的吃食少了一些，地上留着兽爪印。';
    notices.push({
      type: 'camp_raid', ts: now,
      text: `【夜半】${sh.name}里的人都睡得沉。有什么东西摸进了营地——${defended ? '洞口的火与石堆让它在原地转了半圈，只叼走了点边角料' : '洞口拦不住它，仓里的存粮被翻动过'}。`
    });
  } else if (defended) {
    fort.lastNightText = '夜里洞外有过爪印与响动，但火没断、工事没破——它没能进来。';
    notices.push({
      type: 'camp_raid', ts: now,
      text: `【夜半】${sh.name}外有黑影转悠了半宿——洞口的火一直燃着，石堆枝堆拦着，它终究没敢进来。`
    });
  } else {
    fort.lastNightText = '夜里洞外有过响动与爪印，似乎是什么东西来探过路。';
  }
  return notices;
}

/** 工事折损：先折枯枝（好扒），再折石头；耗尽即除名 */
function damageObstacle(fort) {
  if (fort.branches.length) {
    const b = fort.branches[0];
    b.hp -= 1;
    if (b.hp <= 0) fort.branches.shift();
    return true;
  }
  if (fort.stones.length) {
    const s = fort.stones[0];
    s.hp -= 1;
    if (s.hp <= 0) fort.stones.shift();
    return true;
  }
  return false;
}

// ============ 夜袭决断（world.confirmEvent 转发；pendingConfirm.type==='raid'） ============
/**
 * @param {object} player 决断者
 * @param {string} choice '威慑' | '添加枯枝' | '躲避'
 * @param {object} ctx { shelters, savePlayer(p), now? }
 *   — `now` 可注入：本模块其余函数（tickNight / resolveOfflineRaid）都吃传入的时钟，
 *     此处若擅自用 Date.now() 会把 lastRaidAt 戳到真实时钟上，冷却判定随之失真
 *     （离线补算 / 验证脚本都传模拟时钟）。不传则退回 Date.now()，线上行为不变。
 * @returns {{ message: string }}
 */
function resolveRaid(player, choice, ctx = {}) {
  const now = ctx.now || Date.now();
  setShelters(ctx.shelters);
  const sh = SHELTERS.find(s => s.id === player.pendingConfirm?.shelterId)
    || findNearbyShelter(player.x, player.y)
    || SHELTERS[0];
  const fort = sh ? fortFor(sh.id) : { branches: [], stones: [] };
  const cx = sh ? sh.x + (sh.width || 16) / 2 : player.x;
  const cy = sh ? sh.y + (sh.height || 16) / 2 : player.y;
  const fire = smoke.litFireNear(cx, cy, 40);
  const att = meatAttraction(cx, cy);
  const obs = obstacleCount(fort);
  fort.lastRaidAt = now;
  let message = '';

  if (choice === '威慑') {
    const good = fire || obs >= 1;
    if (good && Math.random() < 0.75 + Math.min(0.2, obs * 0.07)) {
      damageObstacle(fort); // 它撞过一道工事才退
      message = '你冲到洞口放开嗓子吼，火光里你的影子被拉得老长——那黑影僵了僵，枯枝哗啦一响，退回夜色里去了。'
        + (obs ? '洞口的工事被它扒乱了一角。' : '');
    } else {
      damageObstacle(fort);
      const r = stealFromLarder(cx, cy, 1, now);
      life.addFatigue(player.life, 4);
      message = '你吼了几声，黑影退开几步又绕回来——趁你换气的空当，它从仓边叼了点东西就跑。'
        + (r ? '洞口的工事也被扒坏了一处。' : '');
    }
  } else if (choice === '添加枯枝') {
    life.addFatigue(player.life, 2);
    if (fire) {
      message = '你抓起枯枝往火上一压，火苗腾地蹿高，烟味猛地浓了——洞口那圈黑影晃了晃，慢慢退进了黑暗里。';
    } else {
      message = '洞里没有现成的火，你把枯枝堆到洞口又压上石片——黑影在外围转了两圈，没讨到便宜，走了。';
    }
  } else {
    // 躲避：人不动，让它翻——非致死，可能损粮
    life.addFatigue(player.life, 1);
    const r = stealFromLarder(cx, cy, 2, now);
    if (r) {
      damageObstacle(fort);
      message = '你缩在洞内最深的阴影里，屏住呼吸。外面窸窣了半晌，翻动了什么，最后拖着东西走了。洞口的工事被扒坏了一处。';
    } else {
      message = '你缩在洞内最深的阴影里，屏住呼吸。外面窸窣了半晌——洞口的枯枝响了又响，它什么也没捞着，走了。';
    }
  }
  fort.lastNightText = '昨夜有野兽摸到过洞口——' + (obs ? '工事被扒坏过一角。' : '没有工事，它来去自如。');
  save();
  if (ctx.savePlayer) ctx.savePlayer(player);
  return { message };
}

/** 从最近仓里叼走 n 份肉（有存货才成功） */
function stealFromLarder(x, y, n, now = Date.now()) {
  const store = larder.nearby(x, y, 60).find(s => larder.usedCapacity(s) > 0);
  if (!store) return false;
  for (let i = 0; i < n; i++) {
    const r = larder.withdraw(store.id, 'meat', 1, now);
    if (!r.ok) return i > 0;
  }
  return true;
}

// ============ 程序化加固接口（neuron/constraints.js 自动加固用）============
//  ⚠️ 与指令路径 `buildObstacle` 的区别：
//    - 不找资源（神经元是"托管族人摸出洞抱柴"的叙事，不再走"附近有没有枯木"的判定）
//    - 不返回叙事文案（notice 由 constraints.js 拼好）
//    - 不做疲劳上限检查（神经元触发时已经过 camp_defense 的 gate，
//      且托管角色的疲劳由 tickLife 自然恢复；这里只做轻量扣减）
//    - ⛔ 仍然扣疲劳、仍然落盘——和手动堆枝/搬石头是同一份工事账本
/**
 * 给指定洞口加一件枯枝工事（neuron 自动加固）。
 * @param {object} player 干活的托管族人
 * @param {string} shelterId 岩洞 id
 * @param {object} [ctx] { world? } — world.savePlayer(p) 可选
 */
function addBranches(player, shelterId, ctx = {}) {
  if (!player || !shelterId) return false;
  const fort = fortFor(shelterId);
  fort.branches.push({ hp: BRANCH_HP, addedAt: Date.now() });
  life.addFatigue(player.life, 2);  // 比手动(4)轻：托管摸黑抱柴，不往返
  life.refresh(player.life, { night: explore.isNight() });
  save();
  if (ctx.world && ctx.world.savePlayer) ctx.world.savePlayer(player);
  return true;
}

/**
 * 给指定洞口加一件石头工事（neuron 自动加固）。
 * @param {object} player 干活的托管族人
 * @param {string} shelterId 岩洞 id
 * @param {object} [ctx] { world? } — world.savePlayer(p) 可选
 */
function addStones(player, shelterId, ctx = {}) {
  if (!player || !shelterId) return false;
  const fort = fortFor(shelterId);
  fort.stones.push({ hp: STONE_HP, addedAt: Date.now() });
  life.addFatigue(player.life, 4);  // 比手动(8)轻
  life.refresh(player.life, { night: explore.isNight() });
  save();
  if (ctx.world && ctx.world.savePlayer) ctx.world.savePlayer(player);
  return true;
}

module.exports = {
  dispatch, tickNight, resolveRaid,
  setShelters, getShelters, findNearbyShelter, fortFor, meatAttraction,
  load, save,
  // 掩埋核心（托管自动掩埋与指令 `掩埋尸体` 共用同一套守卫）
  buryCarcassCore,
  // 程序化加固接口（neuron/constraints.js 自动加固用）
  addBranches, addStones,
  FILE: DEFENSE_FILE
};
