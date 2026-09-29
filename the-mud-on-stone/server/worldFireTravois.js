'use strict';
// worldFireTravois.js —— 火塘运维（添柴 / 查看 / 装熏 / 取熏）+ 拖架（打/看/装/卸/松/拉）
//   （自 world.js 第 5926-6251 行整段搬出；world.js 切分 · **第 5 刀**，2026-09-24）
//
// 【为什么切得动】这 12 个函数在 world.js 内**零内部调用者**——全文各只出现 2 次（定义 + 导出表）；
//   命令路由走 w.feedFireCmd / w.loadTravoisFromCarcassCmd 这些，**对外导出面一个字段都没变**。
//
// 【为什么不带走火塘段的头部】nearestSmokePoint / startFireCmd / completeFireTask 有真实内部调用者
//   （startFireCmd 被生火与托管剧本调；completeFireTask 被 tickTasks 调；nearestSmokePoint 被熏制指令调），
//   留在 world.js —— 其中 nearestSmokePoint 反而要**注入进来**给本模块用（它是函数声明，已提升，可注入）。
//
// 【依赖注入】本模块**不 require world**（会成环）。
//   smoke / transport / carcass / larder / CONFIG / quant / explore / life 都是叶子模块（均不 require world），直接 require；
//   其余 15 件由 world.js 注入。注入点在第 5926 行，届时全部已声明：
//   state(638) / savePlayer(914 fn) / inCave(1421 fn) / observe(1490 fn) / MEAT_FOOD·FOOD_LABEL·MEAT_KG_PER_PORTION(2700-2708)
//   kgPerPortionOf(2712) / bagMeatKg(2718) / carveAllowance(2857) / addFoodToBag(2885 fn) / storeAt(3990 fn)
//   startCraft(4162 fn) / nearestSmokePoint(5856 fn) / ensurePileHere(5844，第 4 刀从 worldHide 接回来的)。
//
// ⚠️ ensurePileHere 是「洞内堆放点懒创建」的**唯一入口**（v0.7.21 定案：系统不主动发仓）。
//   本模块的 unloadTravoisCmd 是它第二个真实调用者；_verify_larder 会钉住「全分片只定义一次」。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const CONFIG = require('./config');
const life = require('./life');
const explore = require('./explore');
const carcass = require('./carcass');
const larder = require('./larder');
const smoke = require('./smoke');
const transport = require('./transport');
const quant = require('./quant');

/**
 * @param {object} deps  { state, savePlayer, inCave, observe,
 *                         MEAT_FOOD, FOOD_LABEL, MEAT_KG_PER_PORTION,
 *                         kgPerPortionOf, bagMeatKg, carveAllowance, addFoodToBag,
 *                         storeAt, startCraft, nearestSmokePoint, ensurePileHere }
 */
module.exports = function createWorldFireTravois(deps) {
  const { state, savePlayer, inCave, observe,
          MEAT_FOOD, FOOD_LABEL, MEAT_KG_PER_PORTION,
          kgPerPortionOf, bagMeatKg, carveAllowance, addFoodToBag,
          storeAt, startCraft, nearestSmokePoint, ensurePileHere } = deps;

function feedFireCmd(playerId, arg) {
  const player = state.players.get(playerId);
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0 };
  const p = smoke.nearby(player.x, player.y, 20, ['fire', 'house']);
  if (!p) return { ok: false, error: '近旁没有火塘（也没有熏房灶膛）——先「生火」，或走到火边添。' };
  const m = /(\d+)/.exec(arg || '');
  let want = m ? Math.max(1, parseInt(m[1], 10)) : 1;
  const have = player.materials.wood || 0;
  if (have <= 0) return { ok: false, error: '身上一根柴都没有——先去枯木丛「捡枯枝」。' };
  want = Math.min(want, have);
  const added = smoke.feed(p, want);
  if (added <= 0) {
    return { ok: false, error: '这堆柴已经堆得不能再高了——烧掉些再添。' };
  }
  player.materials.wood -= added;
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, 1.0);
  savePlayer(player);
  const lines = [`你往${p.type === 'house' ? '灶膛' : '火塘'}里添了几根枯木，火头一旺，热浪又逼上来。`];
  if ((player.materials.wood || 0) === 0) lines.push('身上最后一根柴也用完了——要接着烧，得再去折。');
  lines.push(...smoke.describe(p, player));
  return { ok: true, action: 'scout', title: '【添柴】', lines, ...observe(playerId) };
}

/** 查看火 / 看火：近旁火塘的双档描述 */
function inspectFireCmd(playerId) {
  const player = state.players.get(playerId);
  const f = smoke.nearby(player.x, player.y, CONFIG.config.smoke.fireWarmRadiusPx, ['fire'])
    || smoke.nearby(player.x, player.y, CONFIG.config.smoke.fireWarmRadiusPx, ['house']);
  if (!f) return { ok: false, error: '近旁看不见火——先「生火」，或走近些。' };
  return { ok: true, action: 'scout', title: '【火塘】', lines: smoke.describe(f, player), ...observe(playerId) };
}

/** 装熏 [n]：把皮囊里的鲜肉 / 半干肉码进近旁的熏制点（先进先出，先码快坏的） */
function loadSmokeCmd(playerId, arg) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再码货。' };
  }
  const p = nearestSmokePoint(player);
  if (!p) return { ok: false, error: '近旁没有熏制的地方——先「挖熏沟」或「建熏房」。' };
  const items = (player.inventory || [])
    .filter(i => i.type === 'food' && smoke.canSmoke(i.kind) && (i.portions || 0) > 0)
    .sort((a, b) => (a.storedAt || 0) - (b.storedAt || 0));
  if (!items.length) {
    return { ok: false, error: '你身上没有可熏的肉——先去「割肉」，或取些半干肉来。' };
  }
  if (smoke.freeCapacity(p) <= 0) {
    return { ok: false, error: '这里塞满了——先出一批成品，腾出位置再来。' };
  }
  const m = /(\d+)/.exec(arg || '');
  let budget = m ? Math.max(1, parseInt(m[1], 10)) : Infinity;

  let total = 0;
  const kinds = new Set();
  for (const it of items) {
    if (budget <= 0) break;
    const want = Math.max(1, Math.min(it.portions, budget));
    const r = smoke.deposit(p, it.kind, it.label, want, it.storedAt, player);
    if (!r.ok || r.took <= 0) break;
    it.portions -= r.took;
    total += r.took;
    kinds.add(FOOD_LABEL[it.kind] || it.kind);
    budget -= r.took;
  }
  if (total <= 0) return { ok: false, error: '没能码进去——先清清位置。' };
  player.inventory = (player.inventory || []).filter(i => !(i.type === 'food' && (i.portions || 0) <= 0));
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, 2.0);
  savePlayer(player);

  const what = p.type === 'house' ? '熏房' : '熏沟';
  const lines = [`你把${[...kinds].join('、')}一条条挂上${what}的横杆，摊开、不叠着——烟才走得均匀。`];
  if (p.type === 'house' && (p.wood || 0) <= 0) {
    lines.push('灶膛里还没柴——得有人「添柴」，烟才起得来。');
  } else if (p.type === 'house') {
    lines.push(`成批出肉干得凑人手：在场的人不够，烟在梁下压不成层。`);
  } else {
    lines.push('沟里得一直有火塘的热气引着，烟才顺着沟走。');
  }
  lines.push(...smoke.describe(p, player));
  return { ok: true, action: 'scout', title: `【装熏】`, lines, ...observe(playerId) };
}

/** 取熏 / 收熏 [n]：取走近旁熏制点的成品（先进先出，**保留原收储时刻**） */
function takeSmokeCmd(playerId, arg) {
  const player = state.players.get(playerId);
  const p = nearestSmokePoint(player);
  if (!p) return { ok: false, error: '近旁没有熏制的地方——先「挖熏沟」或「建熏房」。' };
  if (smoke.outputTotal(p) <= 0) {
    if (p.lastStall === 'tenders') return { ok: false, error: '还没熏出来——人不够，烟压不住。多叫几个人来守着。' };
    if (p.lastStall === 'wood') return { ok: false, error: '还没熏出来——灶膛缺柴，火头续不上。' };
    if (p.lastStall === 'fire') return { ok: false, error: '还没熏出来——旁边那堆火灭了，沟里凉着。' };
    return { ok: false, error: '还没熏出东西来——得等烟火慢慢把水汽逼出去。' };
  }
  const m = /(\d+)/.exec(arg || '');
  const want = m ? Math.max(1, parseInt(m[1], 10)) : Infinity;
  const r = smoke.take(p, want);
  if (!r) return { ok: false, error: '梁上已经没剩下什么了。' };
  addFoodToBag(player, r.kind, r.label, r.portions, r.storedAt);   // 带上原 storedAt：转移不许洗白
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, 1.0);
  savePlayer(player);
  const lines = smoke.batchFeedback(p, player);
  lines.unshift(`你从横杆上取下一批${FOOD_LABEL[r.kind] || r.label}，收进皮囊。`);
  return { ok: true, action: 'scout', title: '【取熏】', lines, ...observe(playerId) };
}

/** 查看熏制 / 看熏房：近旁熏制点（和火塘）的双档描述 */
function inspectSmokeCmd(playerId) {
  const player = state.players.get(playerId);
  const pts = smoke.nearbyAll(player.x, player.y, 20, ['trench', 'house']);
  const fire = smoke.nearby(player.x, player.y, CONFIG.config.smoke.fireWarmRadiusPx, ['fire']);
  if (!pts.length && !fire) {
    return { ok: false, error: '近旁没有火，也没有熏制的地方——先「生火」「挖熏沟」或「建熏房」。' };
  }
  const lines = [];
  for (const p of pts) lines.push(...smoke.describe(p, player));
  if (fire) lines.push(...smoke.describe(fire, player));
  return { ok: true, action: 'scout', title: '【熏制】', lines, ...observe(playerId) };
}

// ============ 拖架（印第安雪橇）：把"搬不完"变成"拖得动" ============
// 现代人的思路：先做省力的工具，再干活。拖架一趟带走的量是纯背运的四倍（背 50 + 拖 150）。
// 它同时是**世界实体**：能撂在原地、别人也能拖——所以"谁做的"不重要，"谁在用"才重要。
// 注意：面向玩家的文案只说"沉/拽不动/要散架"，绝不出现公斤数。

/** 造拖架（走 startCraft 的托管工序；完工时落在脚下并自动挂上肩索） */
function craftTravois(playerId) { return startCraft(playerId, 'travois'); }

/** 查看拖架：优先看自己拖着的，其次看脚边没人拖的；若是自己的架子被别人拖走了，给一句拖痕叙事 */
function inspectTravoisCmd(playerId) {
  const player = state.players.get(playerId);
  const mine = transport.attachedOf(playerId);
  if (mine) {
    return { ok: true, action: 'scout', title: '【拖架】',
      lines: transport.describe(mine, player, { attached: true }), ...observe(playerId) };
  }
  const idle = transport.nearbyIdle(player.x, player.y, 20);
  if (idle) {
    return { ok: true, action: 'scout', title: '【拖架】',
      lines: transport.describe(idle, player, { attached: false }), ...observe(playerId) };
  }
  // 主人查看：自己的拖架被别人拖走了（无锁、无真名、无数字）——只给"拖痕往哪去了"
  const owned = transport.byOwner(playerId);
  if (owned && owned.lastTakenBy && owned.lastTakenBy !== playerId) {
    return { ok: true, action: 'scout', title: '【拖架】',
      lines: transport.describeTaken(owned, player), ...observe(playerId) };
  }
  return { ok: true, action: 'scout', title: '【拖架】',
    lines: ['你身边没有拖架，肩上也没拖着。'], ...observe(playerId) };
}

/** 从尸体**直接割肉上架**：省掉"先塞满背包、到了仓口再倒出来"这一趟 */
function loadTravoisFromCarcassCmd(playerId, arg) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再装货。' };
  }
  const t = transport.attachedOf(playerId);
  if (!t) {
    return { ok: false, error: '你肩上没拖着架子——先「造拖架」，或走到撂下的拖架旁「拉起」。' };
  }
  if (!CONFIG.config.transport.loadDirectFromCarcass) {
    return { ok: false, error: '这副架子装不了生的——先割进皮囊，再「装架」。' };
  }
  const near = carcass.nearbyWithMeat(player.x, player.y, 20);
  if (!near.length) {
    return { ok: false, error: '你脚边没有还能割的肉——先走到尸体旁。' };
  }
  const c = near[0];
  const chk = carcass.canCarve(c);
  if (!chk.ok) return { ok: false, error: chk.reason };

  const room = transport.freePortions(t, MEAT_KG_PER_PORTION);
  if (room <= 0) {
    return { ok: true, action: 'scout', title: '【上架】',
      lines: ['皮兜坠得几乎蹭地，杆子吱吱地响——再装，这副架子就要散了。',
              '要么「卸架」把货送到仓里，要么再打一架来分装。'], ...observe(playerId) };
  }
  const now = Date.now();
  if (!player.carveAt) player.carveAt = now - CONFIG.config.butcher.secPerPortion * 1000;
  const allow = carveAllowance(player, now);
  if (allow <= 0) {
    return { ok: false, error: '刀钝了，气力也尽了——肉还连着骨。匀口气再来，才割得下一份。' };
  }
  let want = Math.min(room, allow);
  const m = /(\d+)/.exec(arg || '');
  if (m) want = Math.max(1, Math.min(want, parseInt(m[1], 10)));
  const r = carcass.carve(c.id, want);
  if (!r.ok) return { ok: false, error: r.error };
  player.carveAt = now;
  const put = transport.addLoad(t, 'meat', c.kind === 'mammoth' ? '猛犸肉' : '兽肉',
                               r.portions, MEAT_KG_PER_PORTION);
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, 1 + r.portions * 0.04);
  savePlayer(player);

  const lines = [`你顺着肌理下刀，把${quant.carveWord(put.loaded)}肉直接码上皮兜——不必先往自己背上压。`];
  if (put.full) lines.push('杆子沉甸甸地压下去，皮兜快蹭着地——再放，这副架子怕是要散。');
  else lines.push('杆子只是微微弯着。拖着走，比压在自己肩上省力得多。');
  lines.push(c.remaining > 0
    ? '尸首还撂在那儿，肉远没取完。有这架子，一趟顶过去三趟。'
    : '这一具算是清空了，只剩一副骨架。');
  return { ok: true, action: 'scout', title: '【上架】', lines, ...observe(playerId) };
}

/** 装架：把皮囊里（背上）的肉倒到架上，腾出背来接着割 */
function loadTravoisFromBagCmd(playerId) {
  const player = state.players.get(playerId);
  const t = transport.attachedOf(playerId);
  if (!t) {
    return { ok: false, error: '你肩上没拖着架子——先「造拖架」，或走到撂下的拖架旁「拉起」。' };
  }
  const movable = (player.inventory || []).filter(i =>
    i.type === 'food' && i.portions > 0 &&
    (MEAT_FOOD.has(i.kind) || i.kind === 'dried_meat' || i.kind === 'half_dried'));
  if (!movable.length) {
    return { ok: false, error: '你身上没有可倒腾的肉——皮囊里的果子就不必挪了。' };
  }
  let moved = 0;
  const bits = [];
  let full = false;
  for (const it of movable.slice()) {
    const kpp = kgPerPortionOf(it.kind);
    const put = transport.addLoad(t, it.kind, it.label, it.portions, kpp, it.storedAt);
    if (put.loaded > 0) {
      moved += put.loaded;
      bits.push(it.label);   // 只报"挪了什么"，不报挪了多少份（铁律 1；量感由「查看拖架」的几成给）
      if (put.loaded >= it.portions) {
        const idx = player.inventory.indexOf(it);
        if (idx >= 0) player.inventory.splice(idx, 1);
      } else {
        it.portions -= put.loaded;
      }
    }
    if (put.full) { full = true; break; }
  }
  if (!moved) {
    return { ok: true, action: 'scout', title: '【装架】',
      lines: ['皮兜已经塞得满满当当，你背上的肉也放不下了——先「卸架」清一清。'], ...observe(playerId) };
  }
  savePlayer(player);
  const lines = [`你把背上的${bits.join('、')}挪上皮兜，肩头一下轻了。`];
  lines.push(full ? '杆子被压得吱吱作响——这架到顶了。' : '腾出的背，还能再割一趟。');
  return { ok: true, action: 'scout', title: '【装架】', lines, ...observe(playerId) };
}

/** 卸架：把架上的货卸进近旁仓（窖）；仓装不下的转背在身上；还装不下的留在架上 */
function unloadTravoisCmd(playerId) {
  const player = state.players.get(playerId);
  const t = transport.attachedOf(playerId) || transport.nearbyIdle(player.x, player.y, 20);
  if (!t) return { ok: false, error: '你身边没有拖架。' };
  if (!t.load || !t.load.length) return { ok: false, error: '架上是空的，卸什么？' };

  // 【v0.7.21】仓没了"公共仓"，只有洞里的堆放点 ⇒ 卸在洞里就地腾出一摊（懒创建）；
  //   不在洞里（也没有冻窖）⇒ 只能往皮囊里塞、塞不下就压回架上。
  const store = storeAt(player).store || ensurePileHere(player);
  const batches = transport.takeAll(t);   // 先全取下，再按去处分配
  let toStore = 0, toBag = 0, back = 0;
  const bits = [];
  for (const b of batches) {
    let rest = b.portions;
    if (store) {
      const r = larder.deposit(store.id, b.kind, rest);
      if (r.ok) { toStore += r.stored; rest -= r.stored; }
    }
    if (rest > 0) {
      const bagRoomKg = Math.max(0, CONFIG.config.carry.maxKg - bagMeatKg(player));
      const room = Math.floor(bagRoomKg / (b.kgPerPortion || MEAT_KG_PER_PORTION));
      const can = Math.max(0, Math.min(rest, room));
      if (can > 0) { addFoodToBag(player, b.kind, b.label, can, b.storedAt); toBag += can; rest -= can; }
    }
    if (rest > 0) {
      transport.addLoad(t, b.kind, b.label, rest, b.kgPerPortion, b.storedAt);
      back += rest;
    }
    if (b.portions > rest) bits.push(`${b.label}（${quant.bagWord(b.portions - rest)}）`);
  }
  savePlayer(player);
  transport.save();

  const lines = [];
  if (toStore > 0) {
    lines.push(player.role === 'scout'
      ? `【卸货观测】你逐批把${bits.join('、')}码进${store.name}，皮兜一点点松开，长杆回弹、绷紧的皮绳松了劲。`
      : `你把架上的${bits.join('、')}一趟趟搬进${store.name}，皮兜慢慢松下来，杆子也不再叫了。`);
  } else {
    lines.push('你身边没有仓（窖）——只能把架上的货转到背上。');
  }
  if (toBag > 0) lines.push('仓里装不下的，你转手背在了自己肩上。');
  if (back > 0) lines.push('还有一批实在没处放，仍留在架上——沉甸甸地压着杆子。');
  if (!back && toStore > 0) lines.push('皮兜空了，架子轻得几乎不费力，拉着就走。');
  return { ok: true, action: 'scout', title: '【卸货】', lines, ...observe(playerId) };
}

/** 松架：解下肩索，把拖架撂在原地（谁都能再拖走） */
function detachTravoisCmd(playerId) {
  const player = state.players.get(playerId);
  const t = transport.detach(player);
  if (!t) return { ok: false, error: '你身上没拖着架子。' };
  savePlayer(player);
  const loaded = t.load && t.load.length;
  const lines = ['你把肩索从肩头褪下来，把拖架就地撂下——长杆斜斜搭在地上，皮兜还兜着' +
                 (loaded ? '那批货。' : '一片空。')];
  lines.push(loaded ? '货留在架上，谁路过都能拖走，也随时能回来接着拖。'
                    : '空架撂在这儿，回头再来拉。');
  return { ok: true, action: 'scout', title: '【松架】', lines, ...observe(playerId) };
}

/** 拉起：把脚边没人拖的拖架挂上肩索 */
function attachTravoisCmd(playerId) {
  const player = state.players.get(playerId);
  if (transport.attachedOf(playerId)) {
    return { ok: false, error: '你肩上已经拖着一架了——先「松架」。' };
  }
  const idle = transport.nearbyIdle(player.x, player.y, 20);
  if (!idle) return { ok: false, error: '你脚边没有撂着的拖架。' };
  transport.attach(player, idle);
  savePlayer(player);
  const owner = idle.ownerName && idle.ownerName !== player.name ? `（是${idle.ownerName}打的那一架）` : '';
  const lines = [`你弯腰把肩索套上肩，往后退了半步——长杆"沙"地一声离了地${owner}。`];
  lines.push(idle.load && idle.load.length ? '架上还压着货，分量顺着肩索传上来，你脚下沉了沉。'
                                           : '空架很轻，拖着走几乎不费劲。');
  return { ok: true, action: 'scout', title: '【拉起】', lines, ...observe(playerId) };
}
  return {
    feedFireCmd, inspectFireCmd, loadSmokeCmd, takeSmokeCmd, inspectSmokeCmd,
    craftTravois, inspectTravoisCmd,
    loadTravoisFromCarcassCmd, loadTravoisFromBagCmd, unloadTravoisCmd,
    detachTravoisCmd, attachTravoisCmd
  };
};
