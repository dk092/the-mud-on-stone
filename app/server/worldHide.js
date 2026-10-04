'use strict';
// worldHide.js —— 兽皮副产品（剥皮 / 刮脂 / 剥筋）＋ 拾荒 ＋ 洞内堆放点（存/取/盘点）
//   （自 world.js 第 5833-6085 行整段搬出；world.js 切分 · **第 4 刀**，2026-09-24）
//
// 【为什么切得动】这 11 个函数在 world.js 内部几乎零耦合：
//   hasFlakeTool / _takeByproduct / c_kindLabel 只被本域调用；flayHideCmd 等 6 个只出现在导出表；
//   唯一有真实外部调用者的是 ensurePileHere —— world.js（unloadTravoisCmd 卸下拖橇那一行）。
//   本刀把它一并搬来，再由 world.js 从返回值里取回同名引用 ⇒ 该行照旧可用。
//
// 【依赖注入】本模块**不 require world**（会成环）。
//   carcass / larder / skills / quant / explore / life 都是叶子模块（均不 require world），直接 require；
//   state 与 9 个 world.js 内部件走注入。注入点在第 5833 行，届时全部已声明：
//   state(638 const) / savePlayer(914 fn) / inCave(1421 fn) / whichCave(1431 fn) / observe(1490 fn)
//   BAG_FOOD_CAP(2699 const) / FOOD_LABEL(2701 const) / bagFoodPortions(2875 fn)
//   addFoodToBag(2885 fn) / storeAt(3990 fn) —— 常量都在注入点之前，函数是声明（已提升）。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const life = require('./life');
const explore = require('./explore');
const carcass = require('./carcass');
const larder = require('./larder');
const skills = require('./skills');
const quant = require('./quant');

/**
 * @param {object} deps  { state, savePlayer, inCave, whichCave, observe,
 *                         BAG_FOOD_CAP, FOOD_LABEL, bagFoodPortions, addFoodToBag, storeAt, ensureItemUid }
 */
module.exports = function createWorldHide(deps) {
  const { state, savePlayer, inCave, whichCave, observe,
          BAG_FOOD_CAP, FOOD_LABEL, bagFoodPortions, addFoodToBag, storeAt, ensureItemUid } = deps;

// ===== 兽皮副产品：剥皮 / 刮脂 / 剥筋（v0.7.0）=====

/** 工具检查：有没有任何一件石片/石斧/石矛/刮削器可用于剥皮刮脂 */
function hasFlakeTool(player) {
  const inv = player.inventory || [];
  return inv.some(i => {
    const t = i.type || '';
    return t === 'stone_flake' || t === 'stone_axe' || t === 'stone_spear'
        || t === 'stone_ball' || t === 'stone_shard';
  });
}

/** 通用"从尸体拿副产品"骨架 */
function _takeByproduct(playerId, opts) {
  const player = state.players.get(playerId);
  if (!hasFlakeTool(player)) {
    return { ok: false, error: '你没有可用的石片刮削器——先打一片「石片」或「石斧」再来处理尸体。' };
  }
  if (player.life.fatigue > 85) return { ok: false, error: '你太累了，蹲下来就站不稳——先歇歇。' };
  if (player.life.hunger < 20) return { ok: false, error: '饿得眼前发黑，手抖得握不住石片——先吃点东西。' };

  const c = carcass.nearbyAny(player.x, player.y, 50)[0];
  if (!c) return { ok: false, error: '附近没有能处理的尸体——走到猎物边上再操作。' };
  if (c.rotten) return { ok: false, error: '这具已经烂透了——皮肉发臭，剥不下来，只能招野狗。' };

  const by = carcass.yieldByproduct(c.kind);
  if (opts.isTaken(c)) return { ok: false, error: opts.alreadyMsg };
  if (!by[opts.yieldKey] || by[opts.yieldKey] <= 0) {
    return { ok: false, error: opts.noYieldMsg };
  }

  // 执行：标记尸体 + 给玩家加东西 + 扣疲劳
  opts.markTaken(c);
  opts.givePlayer(player, by[opts.yieldKey]);
  player.carveAt = Date.now();
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, opts.fatigueCost);
  carcass.save();
  savePlayer(player);
  const lines = opts.feedback(c, by[opts.yieldKey]);
  return { ok: true, action: 'scout', title: opts.title, lines, ...observe(playerId) };
}

/** 剥离兽皮：从尸体取一张生兽皮入 inventory（type='raw_hide'，带腐败倒计时） */
function flayHideCmd(playerId) {
  return _takeByproduct(playerId, {
    title: '【剥离兽皮】',
    yieldKey: 'hide',
    isTaken: c => c.flayed,
    markTaken: c => { c.flayed = true; },
    alreadyMsg: '这具尸体的皮已经被剥走了——只剩一副露着筋腱的骨架。',
    noYieldMsg: '这头猎物太小，没什么像样的皮。',
    fatigueCost: 2,
    givePlayer(player, n) {
      const now = Date.now();
      // 生兽皮有腐败倒计时：露天快，岩洞慢
      const inCave_ = inCave(player.x, player.y);
      const spoilHours = inCave_ ? 72 : 24; // 岩洞可存 3 天，露天只 1 天
      const spoilAt = now + spoilHours * 3600000;
      player.inventory = player.inventory || [];
      const hideItem = {
        type: 'hide', kind: 'raw_hide',
        label: c_kindLabel(state.players.get(playerId)), // 简化：用通用名
        spoilAt, storedAt: now,
        size: 'full'
      };
      if (ensureItemUid) ensureItemUid(hideItem);   // M02：剥下生皮 push 前幂等赋 uid
      player.inventory.push(hideItem);
    },
    feedback(c) {
      const inCave_ = inCave(state.players.get(playerId).x, state.players.get(playerId).y);
      const spoil = inCave_ ? '在岩洞通风处挂着能放三天' : '露天风吹日晒，一天就得坏——快鞣了';
      return [ `你攥住尸体的皮，石片插进皮肉之间一片一片地刮——一张完整的生兽皮剥下来了。`,
        `这张皮还带着体温，${spoil}。` ];
    }
  });
}

/** 刮取兽脂：从尸体取兽脂入 materials.fat（鞣制必备） */
function scrapeFatCmd(playerId) {
  return _takeByproduct(playerId, {
    title: '【刮取兽脂】',
    yieldKey: 'fat',
    isTaken: c => c.fatScraped,
    markTaken: c => { c.fatScraped = true; },
    alreadyMsg: '这具尸体的脂已经被刮干净了——骨头上干干净净，一点油花都没剩。',
    noYieldMsg: '这头猎物太瘦，没什么脂肪——石片刮过去，只带起几根瘦肉丝。',
    fatigueCost: 1,
    givePlayer(player, n) {
      const m = player.materials || (player.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 });
      m.fat = (m.fat || 0) + n;
    },
    feedback(c, n) {
      return [ `你用石片顺着肉缝刮——一片片黄色的软脂剥下来，抹进掌心。`,
        `这一下刮出了${quant.pieceWord(n)}兽脂。鞣制兽皮必备，别浪费。` ];
    }
  });
}

/** 剥离兽筋：从尸体取兽筋入 materials.sinew（缝斗篷的线材） */
function stripSinewCmd(playerId) {
  return _takeByproduct(playerId, {
    title: '【剥离兽筋】',
    yieldKey: 'sinew',
    isTaken: c => c.sinewStripped,
    markTaken: c => { c.sinewStripped = true; },
    alreadyMsg: '这具尸体的筋腱已经被剥走了——骨头上只剩些碎肉渣。',
    noYieldMsg: '这头猎物没什么大筋——石片挑来挑去，尽是些细细的肉丝。',
    fatigueCost: 1,
    givePlayer(player, n) {
      const m = player.materials || (player.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 });
      m.sinew = (m.sinew || 0) + n;
    },
    feedback(c, n) {
      return [ `你把尸体翻过来，石片挑开后肢和脊椎附近的筋膜——一条条半透明的长筋被剥离出来。`,
        `一共 ${n} 条兽筋。浸软了能当线，韧得能捆石片。` ];
    }
  });
}

/** 尸体种类→通用皮张描述（flayHideCmd 里 givePlayer 用） */
function c_kindLabel(player) {
  const c = carcass.nearbyAny(player.x, player.y, 50)[0];
  if (!c) return '生兽皮';
  const map = { mammoth: '生猛犸皮（巨幅厚皮，能做大斗篷）', deer: '生鹿皮', rabbit: '生兔皮（小块，做裹腿）', badger: '生獾皮' };
  return map[c.kind] || '生兽皮';
}

/** 拾荒：现代人的机会主义——找找附近有没有（自然死/陷困/被别的猎食者放倒的）尸体 */
function scavengeCmd(playerId) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再找。' };
  }
  const isScout = player.role === 'scout';
  const near = carcass.list().filter(c => c.remaining > 0);
  // 视线/气味可及范围（远处只给方位感）
  const RANGE = 70;   // 70px ≈ 350m
  const hits = near
    .map(c => ({ c, d: explore.distancePx(player.x, player.y, c.x, c.y) }))
    .filter(x => x.d <= RANGE)
    .sort((a, b) => a.d - b.d);
  if (!hits.length) {
    return { ok: true, action: 'scout', title: '【拾荒】',
      lines: [isScout ? '【搜寻观测】方圆里没有腐肉的气味，也不见盘旋的食腐鸟——这一带干净。'
                      : '你四下张望了一圈，这一带没什么可捡的。'],
      ...observe(playerId) };
  }
  const { c, d } = hits[0];
  const dx = c.x - player.x, dy = c.y - player.y;
  const dirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '东' : '西') : (dy > 0 ? '南' : '北');
  const lines = isScout
    ? ['【搜寻观测】',
       `约 ${Math.round(d * explore.PX_PER_METER)}m 外的${dirName}侧，有食腐鸟盘旋、气味不对；`,
       c.rotten ? '看情形已烂了多日。' : '像是新倒下的大家伙。',
       d <= 20 ? '> 就在近前，可上前处置。' : '> 得走过去看看。']
    : [`你循着气味找过去——${dirName}边约 ${Math.round(d * explore.PX_PER_METER)}m 处，撂着${c.desc}。`];
  return { ok: true, action: 'scout', title: '【拾荒】', lines, found: { x: c.x, y: c.y }, ...observe(playerId) };
}

/**
 * 「在本洞腾出一处堆放点」——**懒创建**的唯一入口（v0.7.21）。
 * ---------------------------------------------------------------------------
 * 【用户定案】"游戏初期不设置公共粮仓，玩家自己的洞穴内的东西，任何人都可以拾取。"
 *   ⇒ 世界启动时一处储藏点都没有；**这里是它唯一的诞生地**：
 *     某人在某个**完整**岩洞里真的放下东西的那一刻。
 * ⛔ 只有这一个入口（`storeToLarderCmd` / `unloadTravoisCmd` 共用）。
 *   别在 `init()` / `completeHalfBuiltShelter` 里调它 —— 那两条正是 v0.7.21 删掉的"系统发仓"。
 * @returns {object|null} 该洞的堆放点；人不在完整洞里 ⇒ null（半成品洞还不能存东西）
 */
function ensurePileHere(player) {
  const cave = whichCave(player.x, player.y);
  if (!cave || !cave.width) return null;
  // 洞壁若已抹浆干透（G1 shelter.enhanced.grade），堆点按增强容量档创建
  const grade = (cave.enhanced && cave.enhanced.grade) || null;
  return larder.ensurePile(cave.id, cave.x + cave.width / 2, cave.y + cave.height / 2, cave.name, grade);
}

/** 存窖 / 存入堆放点：把身上带的吃食存进脚下这处储藏点 */
function storeToLarderCmd(playerId, arg) {
  const player = state.players.get(playerId);
  let store = storeAt(player).store;
  // 【懒创建】洞里那摊东西是"有人真放下"才出现的；冻窖则必须已经挖好（走过去才有）
  if (!store) store = ensurePileHere(player);
  if (!store) {
    return { ok: false, error: '你不在洞里——吃食撂在露天，日头一晒就要坏，得先回洞里放。' };
  }
  const foods = (player.inventory || []).filter(i => i.type === 'food' && i.portions > 0);
  if (!foods.length) return { ok: false, error: '你身上没带着吃食，存什么？' };
  const isScout = player.role === 'scout';
  const bits = [];
  let full = false;
  for (const it of foods.slice()) {
    const r = larder.deposit(store.id, it.kind, it.portions);
    if (!r.ok) { if (r.full) { full = true; break; } continue; }
    bits.push(it.label);
    if (r.stored >= it.portions) {
      const idx = player.inventory.indexOf(it);
      if (idx >= 0) player.inventory.splice(idx, 1);
    } else {
      it.portions -= r.stored;
      full = true; break;
    }
  }
  savePlayer(player);
  const lines = [];
  if (bits.length) {
    lines.push(isScout ? `【堆放观测】你逐样码在地上：${bits.join('、')}；洞壁渗水，阴凉避光，比外头凉出一截。`
                       : `你把${bits.join('、')}码进了${store.name}。`);
  }
  lines.push(full ? '这摊已经堆满了，剩下的只能自己背着。' : '搁下了。洞是阴凉的，搁得住些时日——不过也就这些日子。');
  // QQ-9-C：洞内堆放点是恒温的，存鲜肉存不久（larder.js 的 CAVE_TEMP_C）。
  //   ⛔ **数值一个没动** —— 改 CAVE_TEMP_C 会波及全局；只在呈现层把话说明白，
  //   免得玩家以为"存了就万事大吉"，到冬天才发现肉没了。这正是作者要的"实在找不到就给兜底"。
  const keep = larderKeepAdvice(store, player);
  if (keep) lines.push(isScout ? keep.scout : keep.member);
  return { ok: true, action: 'scout', title: '【堆放】', lines, ...observe(playerId) };
}

/** 取窖 / 取粮：从脚下储藏点取吃食（先进先出） */
function takeFromLarderCmd(playerId, arg) {
  const player = state.players.get(playerId);
  const store = storeAt(player).store;      // ⛔ 读取**不**创建（看一眼不该变出东西来）
  if (!store) return { ok: false, error: '这洞里没堆着东西——先有人往里放下过，才有得取。' };
  const space = Math.max(0, BAG_FOOD_CAP - bagFoodPortions(player));
  if (space <= 0) return { ok: false, error: '你皮囊装不下了——先吃几口再取。' };
  const kind = /肉/.test(arg || '') ? 'meat' : /果/.test(arg || '') ? 'berry' : (/鱼/.test(arg || '') ? 'fish' : null);
  let want = space;
  const m = /(\d+)/.exec(arg || '');
  if (m) want = Math.max(1, Math.min(space, parseInt(m[1], 10)));
  const r = larder.withdraw(store.id, kind, want);
  if (!r.ok) return { ok: false, error: r.error };
  const label = larder.KIND_LABEL[r.kind] || FOOD_LABEL[r.kind] || '食物';
  const anySpoiled = (r.batches || []).some(b => b.spoiled);
  if (anySpoiled) {
    // 保留"已馊"事实：单列一批过期时间戳，避免被并入新鲜批次洗白
    const spoiltItem = { type: 'food', kind: r.kind, label, portions: r.portions,
      storedAt: Date.now() - (life.FOOD_SPOIL_MS[r.kind] || 0) * 2 };
    if (ensureItemUid) ensureItemUid(spoiltItem);   // M02：取窖新批次 push 前幂等赋 uid
    player.inventory.push(spoiltItem);
  } else {
    // 保留原批次的收储时刻：出仓不等于换新，否则反复存取就能无限保鲜
    const oldest = (r.batches || []).reduce((m, b) => ((b.storedAt && b.storedAt < m) ? b.storedAt : m), Date.now());
    addFoodToBag(player, r.kind, label, r.portions, oldest);
  }
  savePlayer(player);
  const isScout = player.role === 'scout';
  const lines = [];
  lines.push(isScout ? `【取出观测】你从最靠里（最早堆下）的那批里取出${quant.carveWord(r.portions)}${label}。`
                     : `你从${store.name}里取出${quant.carveWord(r.portions)}${label}。`);
  // 【v0.7.21 · 铁律 8】"取出时看出发馊"同样要认得出（见 knowsFoodSafety）；看不出的人
  //   把坏肉一并拎回去，到咽下去才晓得 —— 吃下去照样致病（`eatFromBag` 的腐坏分支）。
  if (anySpoiled && skills.knowsFoodSafety(player)) lines.push('有几份已经发馊变味——这样的别入口，吃了要闹肚子。');
  return { ok: true, action: 'scout', title: '【取出】', lines, ...observe(playerId) };
}

/** 查看堆放点 / 盘点：脚下储藏点的双档描述 */
/**
 * QQ-9-C「这个点存不住鲜肉」的呈现（铁律 3 双档，同一处事实两个口径）。
 * 【为什么只在呈现层说】洞内堆放点恒温（larder.js CAVE_TEMP_C = 2），鲜肉放不久是**设计**，
 *   不是欠债；改温度会波及全局。玩家踩过这个坑之后，才知道过冬得靠冻窖或晾干。
 *   冻窖（kind === 'cache'）跟着气温走，不在此列，返回 null。
 */
function larderKeepAdvice(store, player) {
  if (!store || store.kind !== 'ground') return null;
  return player.role === 'scout'
    ? { scout: '洞里不见光，岩壁潮得挂水汽，肉搁这儿只会一天天发黏。' }
    : { member: '这洞里恒温，鲜肉搁不了多少日子。要过冬——要么挖一个冻窖，要么在背阴处晾成肉干。' };
}

function inspectLarderCmd(playerId) {
  const player = state.players.get(playerId);
  const store = storeAt(player).store;      // ⛔ 读取**不**创建
  if (!store) return { ok: false, error: '这洞里还没堆东西——走到堆放点或窖口再看。' };
  const lines = larder.describe(store, player);
  // QQ-9-C：查一眼也该知道这地方靠不靠得住（存的时候说过了，看的时候也得说）
  const keep = larderKeepAdvice(store, player);
  if (keep) lines.push(player.role === 'scout' ? keep.scout : keep.member);
  return { ok: true, action: 'scout', title: '【堆放点】', lines, ...observe(playerId) };
}
  return {
    hasFlakeTool, _takeByproduct, flayHideCmd, scrapeFatCmd, stripSinewCmd,
    c_kindLabel, scavengeCmd, ensurePileHere,
    storeToLarderCmd, takeFromLarderCmd, inspectLarderCmd
  };
};
