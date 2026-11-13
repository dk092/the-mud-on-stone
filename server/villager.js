'use strict';
// villager.js —— 虚拟族人（系统操控的"另一个原始人"）
// ============================================================================
// 【为什么要有这个东西】世界要看得见"有人在自己过日子"，而不是只有玩家一个人站在荒原上。
//   这名角色没有真人对面坐着：他没有 socket 背后的手，行为由本模块逐 tick 驱动。
//
// 【三条设定】（用户 2026-11-13 定案）
//   ① 全技能：观察五技 + 托付族里 + 辨食，全部由族中长者教过；工艺（CRAFTS）全部"被演示过"。
//      —— 只在建档那一刻一次性给齐，之后按普通角色生活，不会自己长出新本事。
//   ② 低消耗：`life.metabolismMul = 0.4`（见 server/life.js 那一行注释）。
//      只调他一个人的饿/渴节奏，不碰任何全局数值。
//   ③ 自己找吃喝：渴了下泉，饿了摘熟浆果，走的是真实步速（≈4km/h）；路上照样耗疲劳、受寒。
//      ⛔ 不复用 `caretaker`（那是"玩家下线托管"的通道，语义是替不在场的人活命）；
//         这名角色**始终在场**（online=true），他的行为是本人行为，不该借托管的名义。
//
// 【他要做的事】把 `res_1008 中南石坳洞（半成品）` 修成能住的家：
//   定洞址 → 清碎石 → 扩洞膛 → 支顶加固 → 封挡风墙 → 验收（SHELTER_FINISH 六道工序）。
//   施工推进仍由 `construction.tickConstruction` 负责——本模块**只负责走到洞边、
//   把活接下来（「勘洞」）、以及在该歇的时候把活放下**，绝不自己改工序时长、不跳过工序。
//   ⚠️ 工序按真实时间走（1:1）。本模块提供一个 **演示倍速**（`VILLAGER_BOOST`，默认 60）：
//      每 tick 把他手里那道工序的开工时刻往前拨一点，使二十几个钟头的活在一顿饭的工夫里走完。
//      `VILLAGER_BOOST=1` 即完全按真实时间跑。⚠️ 倍速**只作用于这名虚拟族人**手里的工序，
//      不改 `construction.js` 的任何常量，也不影响任何真人玩家的工期。
//
// 【工地疲劳这条坑】`tickConstruction` 每 5 秒给工地上的角色 +0.05 疲劳：
//   一道六小时的工序会顶到满格（100），于是**下一道工序开工必被 `fatigueMax: 85` 拒掉**，
//   而 `startStage` 一旦判"太累"就会把 `b.auto` 关掉 ⇒ 从那一刻起工地永远停在那里。
//   ⇒ 本模块的做法：发现 `b.auto === false`（被拒）就把 `building` **摘下来存着**、
//     回洞歇到力气回来，再原样挂回去并置 `auto=true, startedAtStage=-1` —— 下一拍
//     `tickConstruction` 的自动续作分支就会重新开工。工序下标不丢，进度不倒退。
// ============================================================================

const life = require('./life');
const explore = require('./explore');
const skills = require('./skills');
const persist = require('./store');       // 全项目唯一落盘入口（禁止 fs.writeFileSync 直写 JSON）
const fs = require('fs');
const path = require('path');
const { dataRoot } = require('./_dataRoot');

const ID = 'p_villager_0001';                 // 期望的 id（实际 id 由 world.enterWorld 生成，见下面 RECORD）
const RECORD = () => path.join(dataRoot(), 'world', 'villager.json');   // 这名角色的 id 认领条
const HOME_SHELTER_ID = 'res_1008';           // 中南石坳洞（半成品）——他自己的家
const HOME_CENTER = { x: 584, y: 824 };       // 洞中心（Tiled 左上角 + 半宽半高）
const STAND = { x: 584, y: 854 };              // 洞外一臂：落在 nearHalfBuilt 的 20px 判据内
const WALK_PX_PER_SEC = 0.22;                 // ≈4km/h（与 caretaker 同一口径：1px=5m）
const METABOLISM_MUL = 0.4;                   // 「低消耗」——只按在他一个人身上
const THIRST_GO = 35;                         // 渴到这份上就动身（与托管的触发线同档）
const HUNGER_GO = 35;                         // 饿到这份上就动身
const RESUME_FATIGUE = 25;                    // 歇到这份力气才重新上工
const DRINK_NEAR_PX = 6;                      // 站到泉水近旁多少算"够得着"
const FILL_UNTIL = 70;                        // 吃饱喝足到这份上（与托管同一口径）

let W = null;                                 // world 注入（避免 require 环）
const S = {
  ready: false,
  mode: 'idle',        // idle | drink | food | go_home | build | rest | home
  stash: null,         // 因太累被摘下来的 building（原样存着，进度不丢）
  boost: 60,           // 工序演示倍速
  lastSaid: 0,         // 叙事节流
  avoid: new Set(),    // 这一处不去动（果子看着不对 / 鱼群散了 / 灌木刚翻过）
  calls: 0,            // tick 次数
  debug: /^(1|true|yes)$/i.test(String(process.env.VILLAGER_DEBUG || '')),  // 打一行心跳（每分钟一次）
  errors: []           // 最近几次被拒的原因（调试用，不进玩家视野）
};

// ============================================================================
// 一、装配
// ============================================================================
function readBoost() {
  const raw = Number(process.env.VILLAGER_BOOST);
  return (Number.isFinite(raw) && raw > 0) ? raw : 60;
}

function attach(world) {
  W = world;
  S.boost = readBoost();
  return S.boost;
}

/** 需要 socket 的 enterWorld：给一个"哑连接"——只用来让这名角色在世界里立住，不对外广播任何东西 */
function dummySocket() {
  return {
    id: 'villager:dummy',
    connected: true,
    data: { playerId: ID },
    emit() {}, on() {}, join() {}, leave() {}, to() { return this; }
  };
}

/** 建档那一刻把「全技能 / 一把石斧 / 低消耗」按上去（幂等，重启后照样补齐） */
function kit(p) {
  if (!p) return p;
  p.virtual = true;   // 系统操控的虚拟族人（roster 里据此区分呈现；不是真人角色）
  // ① 观察类技能 + 托付族里 + 辨食：全都会
  for (const key of Object.keys(skills.SKILLS)) skills.grantSkill(p, key, skills.SYSTEM_TEACHER);
  // ①b 工艺：全部"被演示过"（走 setCraftTaught，**不碰** learn.js 的 madeCount —— 那是"亲手做成过"）
  try {
    const crafts = (W && W.CRAFTS) || require('./world').CRAFTS || {};
    for (const key of Object.keys(crafts)) skills.setCraftTaught(p, key, skills.SYSTEM_TEACHER);
  } catch (e) { S.errors.push('crafts: ' + e.message); }
  // ② 低消耗
  if (p.life) p.life.metabolismMul = METABOLISM_MUL;
  // ③ 腰间一把石斧（支顶加固那道工序要它；不给就被拒，工地会停）
  p.inventory = p.inventory || [];
  if (!p.inventory.some(i => i && i.type === 'stone_axe')) {
    p.inventory.push({ type: 'stone_axe', kind: 'stone_axe', material: 'stone', durability: 100, name: '石斧' });
  }
  // ④ 自己的家在记忆里（观察/报告里翻得到）
  p.marks = p.marks || { confirmed: [], suspected: [], path: [], seenSpecies: [] };
  p.marks.confirmed = p.marks.confirmed || [];
  if (!p.marks.confirmed.some(m => m.id === HOME_SHELTER_ID)) {
    const sh = findHome();
    if (sh) {
      p.marks.confirmed.push({
        id: sh.id, type: 'cave', x: sh.x, y: sh.y, name: sh.name,
        foodState: null, recordedAt: Date.now()
      });
    }
  }
  return p;
}

/** 建人：世界里没有就建一个（出生后立刻挪到自己的洞口外）；有就只补设定 */
function ensureSpawned() {
  if (!W) return null;
  // ① 先按认领条找他（world.enterWorld 给新角色生成的 id 是随机的，不能靠常量找）
  const rec = readRecord();
  if (rec && rec.id) {
    const p = W.state.players.get(rec.id);
    if (p && !p.life.dead) { kit(p); S.ready = true; return p; }
  }
  // ② 再兜底扫一遍（认领条丢了、但人还在世界里 —— virtual 标记是 kit 打的）
  for (const p of W.state.players.values()) {
    if (p.virtual && p.life && !p.life.dead) { writeRecord(p.id); kit(p); S.ready = true; return p; }
  }
  // ③ 都没有：建一个（挡在 enterWorld 前面没有别的办法 —— 世界的建档路径必须走它）
  const r = W.enterWorld(dummySocket(), { playerId: ID, avatar: 'walker', gender: 'male', silent: true });
  if (!r || !r.ok) { S.errors.push('enter: ' + JSON.stringify((r && r.error) || r)); return null; }
  const p = W.state.players.get((r.player && r.player.id) || ID);
  if (!p) { S.errors.push('enter: player 未落到世界态'); return null; }
  writeRecord(p.id);

  // 出生点是"离群者在半成品洞附近随机落脚"——但这个人有自己认下的洞，
  //   落地后就站到自家洞口外一臂处（不在洞里，也不离远）。
  p.x = STAND.x;
  p.y = STAND.y;
  p.facing = '南';
  if (p.life) { p.life.inShelter = false; p.life.lastTick = Date.now(); }
  kit(p);
  S.ready = true;
  say(p, 'event', '他在一处塌了半边的石坳前站住，把洞口上下打量了一遍。');
  // 建档时 world 已经替他写过一次存档（那时还在随机出生点）。挪到自家洞口之后必须**再落一次**，
  //   否则重启会从"落在别人家附近"的存档位置醒来，白走一两个钟头。
  try { if (W.flushOnlinePlayers) W.flushOnlinePlayers(); } catch {}
  return p;
}

function readRecord() {
  try {
    const f = RECORD();
    if (!fs.existsSync(f)) return null;
    return persist.readJson(f, '[villager] 认领条');
  } catch { return null; }
}

function writeRecord(id) {
  try {
    fs.mkdirSync(path.dirname(RECORD()), { recursive: true });   // writeJsonAtomic 要求目录已存在
    persist.writeJsonAtomic(RECORD(), { id, at: Date.now() }, '[villager] 认领条');
  } catch (e) { S.errors.push('record: ' + e.message); }
}

// ============================================================================
// 二、看他此刻缺什么
// ============================================================================
function findHome() {
  if (!W) return null;
  const all = W.state.shelters || [];
  return all.find(s => s.id === HOME_SHELTER_ID) || null;
}

function nearSquare(sh, x, y) {
  const dx = Math.max(sh.x - x, 0, x - (sh.x + sh.width));
  const dy = Math.max(sh.y - y, 0, y - (sh.y + sh.height));
  return Math.sqrt(dx * dx + dy * dy);
}

function nearestRes(p, subtype, predicate) {
  let best = null, bestD = Infinity;
  for (const r of W.state.resources || []) {
    if (r.subtype !== subtype) continue;
    if (predicate && !predicate(r)) continue;
    const d = explore.distancePx(p.x, p.y, r.x + 8, r.y + 8);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best;
}

function nearestSpring(p) { return nearestRes(p, 'spring'); }
function nearestBerry(p) {
  return nearestRes(p, 'berry', r => r.lifeCycle && r.lifeCycle.state === 'ripe' && r.stock > 0);
}

/**
 * 他这一顿打算去哪儿找吃的（按"手边有什么"排序，不是按偏好排）：
 *   ① 熟了的浆果（走到就能摘） ② 鱼群回来了的水湾 ③ 还有活物可翻的灌木丛
 *   —— 三样都没有，就忍着，回去接着干活（不额外编一个"凭空得到食物"的口径）。
 * ⚠️ 这三条对应世界导出的三个正式入口：`harvest` / `fishAt` / `searchBush`。
 */
function pickFood(p) {
  const skip = r => S.avoid.has(r.id);
  const berry = nearestRes(p, 'berry', r => !skip(r) && r.lifeCycle && r.lifeCycle.state === 'ripe' && r.stock > 0);
  if (berry) return { kind: 'berry', res: berry };
  const fish = nearestRes(p, 'fish', r => !skip(r) && r.lifeCycle && r.lifeCycle.state === 'active');
  if (fish) return { kind: 'fish', res: fish };
  const bush = nearestRes(p, 'bush', r => !skip(r) && !(r.searchCooldownUntil && Date.now() < r.searchCooldownUntil));
  if (bush) return { kind: 'bush', res: bush };
  return null;
}

// ============================================================================
// 三、走路（真实步速；路上照样耗疲劳、受寒）
// ============================================================================
function walkTo(p, tx, ty, dtS) {
  const stepPx = WALK_PX_PER_SEC * dtS;
  const dx = tx - p.x, dy = ty - p.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d <= Math.max(stepPx, 2)) { p.x = tx; p.y = ty; return true; }
  p.x += dx / d * stepPx;
  p.y += dy / d * stepPx;
  life.addFatigue(p.life, 0.05 * (dtS / 5));
  life.updateTemperature(p.life, p.y);
  return false;
}

// ============================================================================
// 四、主循环（由 index.js 的 5 秒 tick 调用）
// ============================================================================
function tick(dtMs) {
  if (!W) return;
  const p = ensureSpawned();
  if (!p || !p.life || p.life.dead) return;
  const dtS = Math.max(0, dtMs) / 1000;
  S.calls = (S.calls || 0) + 1;
  if (S.debug && S.calls % 12 === 1) {
    console.log('[villager] tick#%d mode=%s pos=(%d,%d) online=%s halfBuilt=%s building=%s',
      S.calls, S.mode, Math.round(p.x), Math.round(p.y), p.online, !!(findHome() && findHome().halfBuilt),
      p.building ? p.building.stageIndex : '-');
  }
  // ---- 0) 演示倍速：只拨他手里那道正在计时的工序 ----
  const b0 = p.building;
  if (b0 && S.boost > 1 && !b0.paused && b0.startedAtStage === b0.stageIndex && !constructionStageIsInstant(b0)) {
    b0.stageStartedAt -= dtMs * (S.boost - 1);
  }

  // ---- 1) 工地被拒（太累/缺料）→ 把活放下来，回洞歇着（进度不丢）----
  if (p.building && p.building.auto === false && !p.building.paused && !S.stash) {
    S.stash = p.building;
    p.building = null;
    S.mode = 'rest';
    say(p, 'event', '胳膊抬不起来了，他把手边的活放下，退回洞边歇着。');
  }

  // ---- 2) 歇够了 → 原样挂回去，让工地自己接着走 ----
  if (S.stash && !p.building) {
    p.life.inShelter = true;
    if ((p.life.fatigue || 0) <= RESUME_FATIGUE) {
      const b = S.stash;
      S.stash = null;
      b.auto = true;
      b.startedAtStage = -1;      // ≠ stageIndex ⇒ 下一拍走"自动续作"分支重新开工
      b.paused = false;
      p.building = b;
      S.mode = 'build';
      say(p, 'event', '力气回来些了，他回到洞口，接着上回那道工序往下做。');
    }
    return;
  }

  // ---- 3) 渴 → 下泉；饿 → 摘熟浆果（先水后食，与托管同序）----
  if ((p.life.thirst || 0) < THIRST_GO) {
    const spring = nearestSpring(p);
    if (spring) {
      S.mode = 'drink';
      p.life.inShelter = false;
      if (walkTo(p, spring.x + 8, spring.y + 8, dtS) ||
          explore.distancePx(p.x, p.y, spring.x + 8, spring.y + 8) <= DRINK_NEAR_PX) {
        life.applyFood(p.life, 'spring');
        S.mode = 'home';
        say(p, 'event', '他在泉边蹲下，掬了几捧水喝了。');
      }
      return;
    }
  }
  if ((p.life.hunger || 0) < HUNGER_GO) {
    const plan = pickFood(p);
    if (plan) {
      S.mode = 'food';
      p.life.inShelter = false;
      const d = explore.distancePx(p.x, p.y, plan.res.x + 8, plan.res.y + 8);
      const at = walkTo(p, plan.res.x + 8, plan.res.y + 8, dtS) || d <= DRINK_NEAR_PX;
      if (at) {
        // 走的都是正式玩法接口（采集 / 捕鱼 / 搜灌木），不自己造"凭空补给"
        const r = plan.kind === 'berry' ? W.harvest(p.id, { noPoison: true })
               : plan.kind === 'fish'  ? W.fishAt(p.id)
               :                        W.searchBush(p.id);
        if (r && r.ok && plan.kind !== 'bush') S.mode = 'home';
        if (r && !r.ok) {
          // 看着不对/已散尽：这一处这张脸先别碰了，换个地方（避免站在同一丛前反复伸手）
          S.avoid.add(plan.res.id);
          if (S.avoid.size > 40) S.avoid.clear();
        } else {
          S.avoid.delete(plan.res.id);
          say(p, 'event', plan.kind === 'berry' ? '他摘了些看着正常的野果，就地吃了。'
            : plan.kind === 'fish' ? '他在水湾边守着，趁鱼群翻起的间隙摸上来几尾。'
            : '他沿着灌木根翻了一遍，逮着些能填肚子的活物。');
        }
      }
      return;
    }
  }

  // ---- 4) 家里还没修好 → 走到洞边，把活接下来（「勘洞」）----
  const home = findHome();
  const stillRough = !home || !!home.halfBuilt;
  if (stillRough && !p.building) {
    S.mode = 'go_home';
    p.life.inShelter = false;
    const atDoor = walkTo(p, STAND.x, STAND.y, dtS) || nearSquare(home, p.x, p.y) <= 20;
    if (atDoor) {
      const r = W.command(p.id, '勘洞');
      if (r && r.ok) {
        S.mode = 'build';
        say(p, 'event', '他在洞口蹲了半天，把清膛、扩壁、撑顶、挡风的次序在心里过了一遍——动工了。');
      } else {
        // 被拒（位置/技能/已有活计）：记下来，别刷屏
        if (S.errors.length < 20) S.errors.push('勘洞: ' + ((r && (r.error || r.message)) || 'no-reason'));
        S.mode = 'home';
      }
    }
    return;
  }

  // ---- 5) 手上正有活 → 守在洞口，别走远（工序推进交给 construction.tickConstruction）----
  if (p.building) {
    S.mode = 'build';
    p.life.inShelter = false;
    if (nearSquare(home, p.x, p.y) > 20) walkTo(p, STAND.x, STAND.y, dtS);
    return;
  }

  // ---- 6) 家修好了 → 回洞里待着 ----
  p.life.inShelter = true;
  if (explore.distancePx(p.x, p.y, HOME_CENTER.x, HOME_CENTER.y) > 6) {
    walkTo(p, HOME_CENTER.x, HOME_CENTER.y, dtS);
  }
  S.mode = 'home';
}

/** 当前工序是不是"instant"（那种一开就完、不计时的）—— 倍速不该碰它 */
function constructionStageIsInstant(b) {
  try {
    const T = require('./construction').TYPES[b.type];
    const st = T && T.stages[b.stageIndex];
    return !!(st && st.instant);
  } catch { return false; }
}

// ============================================================================
// 五、对外
// ============================================================================
function say(p, type, text) {
  // 叙事只进他自己的生存日志（回归简报/日志里翻得到），不广播给别人
  try { life.recordLifeEvent(p.life, type, text); } catch {}
}

function status() {
  const rec = readRecord();
  const p = W && rec && rec.id ? W.state.players.get(rec.id) : null;   // 只读，不建档
  const home = findHome();
  return {
    spawned: !!p,
    online: !!(p && p.online),
    mode: S.mode,
    at: p ? { x: Math.round(p.x), y: Math.round(p.y) } : null,
    life: p ? { hunger: Math.round(p.life.hunger), thirst: Math.round(p.life.thirst), fatigue: Math.round(p.life.fatigue || 0), dead: !!p.life.dead } : null,
    building: p && p.building ? { type: p.building.type, stageIndex: p.building.stageIndex, auto: p.building.auto } : null,
    stashed: !!S.stash,
    homeHalfBuilt: home ? !!home.halfBuilt : null,
    boost: S.boost,
    errors: S.errors.slice(-5)
  };
}

module.exports = { ID, HOME_SHELTER_ID, attach, ensureSpawned, tick, status, kit };
