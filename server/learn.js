// learn.js —— 学习系统 S1 状态机（craftState）＋ S2 会话中断 ＋ S3 异步练习
//   指令：教 / 观摩 / 试做 / 停止教学（面对面传授）＋ 练（异步练习，前置"会了"）
//
// 【为什么单列一个模块】设计稿 docs/01-核心系统/技能习得与一对多教学-2026-09-22.md 的落地排序 S1。
//   它只有两层：一条**规则层**（谁做过、做过几次）+ 一条**传递层**（只能当面教）。
//
// 【三条红线（改本文件前先读）】
//   ① §3.6「知识只能面对面」——**本模块不导出任何"设置 / 授予状态"的接口**。
//      状态只能被 markMade() 累加，而 markMade() **唯一的调用方是 CRAFTS 引擎完工**
//      （world.finishCraft / 分步打制的最后一步）。⇒ 文本可以传，能力不能传：
//      知道指令 ≠ 会做；站外把工序发过来也没用，伺服器压根不提供"导入"入口。
//   ② §4.1「没有熟练度，只有状态机 + 一个计数器」——madeCount 0=未会 / 1=会了 / 2+=熟练；
//      **只增不减、不遗忘**（本文件刻意**没有**减少/回退函数，也不做"长期不练生疏"）。
//   ③ §4.2「教学 = 面对面」——施教者须**已会** + **同坐标** + **同时在线**；
//      观摩后**各自独立**试做、互不影响。异地 / 离线 / 已比你熟的，一律**不能**被收为学习者
//      （这三条拒绝分支就是"防隔屏转手"的落点）。
//   ④ §4.2 第 5 条「中断」（S2）——施教者**累垮** / **兽群突袭** / **火灭** 都会让这一场散掉；
//      同一条线还管着"开场"（累垮了的教不了）。见 §六之二。
//   ⑤ §4.3「异步练习 `练 <工序>`」（S3）——**硬前提 = 状态 ≥ 会了**：
//      没被当面教过、自己也没做成过的角色**不能 `练`**；`练` 只是"会了之后"的自动化，
//      **不是学会的捷径**（§3.6 同一条红线的另一个视角）。见 §七。
//
// 【不做什么】① 不接神经元（§3.8：学什么是玩家意向，不是角色的内在冲动）；
//   ② 不做记录物、不做"工序文本"这类可直接复制能力的载体（§4.7）；
//   ③ 不防挂机（§1.6 / §3.8，玩家可以用 AI 代理浏览器，"防"没有意义）。
//
// 【玩家可见文案口径】铁律 1（不弹数字）+ §3.2（"状态机 / 会了 / 熟练 / 做过几次"是**内部词**，
//   禁止进玩家可见文本）。故本文件所有回话都只说**处境与身体**，不出现阿拉伯数字、不出现"份"。
'use strict';

const CONFIG = require('./config');
const explore = require('./explore');
const smoke = require('./smoke');   // 火塘状态 —— "围火学艺，火灭即散"的判据来源（叶子依赖，不成环）

// —— 延迟取 world，避免与 world.js 的顶层 require 形成循环依赖（world 顶层 require 本模块）——
let _world = null;
function W() { return _world || (_world = require('./world')); }
function cfgL() { return CONFIG.config.learn || {}; }
function save(p) { try { W().savePlayer(p); } catch { /* 未初始化时忽略 */ } }

// ============ 一、状态机（§4.1）：状态 + 一个计数器 ============
// 「做过两次就算熟练」（用户定调）。**没有精通档、没有连续量、没有遗忘。**
const LEARNED_AT = 1;   // 亲手做成 ≥ 1 次 ⇒ 会了（可以当施教者、可以 `练`）
const SKILLED_AT = 2;   // 亲手做成 ≥ 2 次 ⇒ 熟练（崩裂率下降、体力损耗略降）

/** 计数 → 状态名。**系统内部词，禁止进玩家可见文本**（§3.2）。 */
function stateOfCount(n) {
  if (n >= SKILLED_AT) return 'skilled';
  if (n >= LEARNED_AT) return 'learned';
  return 'unlearned';
}

function _store(player) {
  if (!player.craftState || typeof player.craftState !== 'object') player.craftState = {};
  return player.craftState;
}

/** 某角色在某工序上的条目（无则 null，**不产生副作用**） */
function entryOf(player, craftKey) {
  return (player && player.craftState && player.craftState[craftKey]) || null;
}

/** 亲手做成过几次（托管跑完也算——那也是"他做成的"，§4.1） */
function madeCountOf(player, craftKey) {
  const e = entryOf(player, craftKey);
  return e ? (e.madeCount | 0) : 0;
}

/** 状态名：unlearned / learned / skilled */
function stateOf(player, craftKey) { return stateOfCount(madeCountOf(player, craftKey)); }
/** 会不会（施教者门槛 / `练` 门槛；§4.1） */
function knows(player, craftKey) { return madeCountOf(player, craftKey) >= LEARNED_AT; }
/** 熟不熟练（做过两次以上） */
function isSkilled(player, craftKey) { return madeCountOf(player, craftKey) >= SKILLED_AT; }

/**
 * S6 scoutGateState 门：把 config.learn.scoutGateState（状态名字符串）映射成"所需 madeCount 数值"。
 * 含义：角色亲手做成 ≥ 这个值，才算"能看懂工序指导"（startMember/stageMember）；
 *      否则一律只给原始观测（startScout/stageScout）。
 *   - 'unlearned' → 0（关门：所有人都能看到指导，等于禁用此门）
 *   - 'learned'  → LEARNED_AT（默认：亲手做成 ≥1 次才算会看）
 *   - 'skilled'  → SKILLED_AT（严：要熟练才能看）
 *   - 其他值     → 默认 'learned'
 * 用法示例（world.startCraft 分流）：
 *   const gateAt = learn.scoutGateMadeRequired();
 *   const known = learn.madeCountOf(player, craftType) >= gateAt;
 *   const lines = (known && player.role !== 'scout') ? cfg.startMember : cfg.startScout;
 */
function scoutGateMadeRequired() {
  const s = (cfgL().scoutGateState || 'learned').toLowerCase();
  if (s === 'skilled')  return SKILLED_AT;
  if (s === 'unlearned') return 0;   // 0 = 任何人都过，等于关掉此门
  return LEARNED_AT;   // 默认 'learned'
}
/** 方便的封装：角色对某门手艺能不能过 scout 门（看到 startMember/stageMember） */
function passesScoutGate(player, craftKey) {
  return madeCountOf(player, craftKey) >= scoutGateMadeRequired();
}

/**
 * 记一次"亲手做成"——**本模块唯一的写入点**。
 * 只应由 CRAFTS 引擎完工时调用（world.finishCraft / dispatchManualCraft 最终步）。
 * 单调递增：本文件**不提供**对应的减少/遗忘函数（§4.1 不遗忘）。
 * @param {object}      player       角色对象（刻意**不是** id——不提供"按 id 改别人状态"的形状）
 * @param {string}      craftKey     工序（CRAFTS 的键）
 * @param {number}      now          可注入时钟（项目约定：禁裸 Date.now() 落持久层）
 * @param {?string}     teacherName  若这次是在某人教下做成的，记下施教者（仅用于回溯/叙事）
 * @returns {string} 新状态名
 */
function markMade(player, craftKey, now, teacherName) {
  if (!player || !craftKey) return 'unlearned';
  const s = _store(player);
  const e = s[craftKey] || { madeCount: 0, lastMadeAt: 0, lastTaughtAt: 0, taughtBy: null };
  e.madeCount = (e.madeCount | 0) + 1;
  e.lastMadeAt = now || Date.now();
  if (teacherName) { e.taughtBy = teacherName; e.lastTaughtAt = e.lastMadeAt; }
  s[craftKey] = e;
  return stateOfCount(e.madeCount);
}

// ============ 二、机制乘子（进判定，**绝不进叙事**）============
/** 状态 → 崩裂概率乘子（未会最差 / 会了基准 / 熟练下降；§4.1） */
function stateFailMul(player, craftKey) {
  const m = cfgL().stateFailMul || {};
  const v = m[stateOf(player, craftKey)];
  return v != null ? v : 1;
}

// 【用户定案 · 不要改回去】此处**没有**"人越多越教不细"的人数乘子，也没有人数上限（见 §4.2）。
//   收益衰减 = 给玩家加难度 = 压低可玩性，与 AGENTS.md §1.7「尽量减少对玩家的影响」直接相抵。
//   文明进度由**时代门禁**兜底：主要技能不开放时，学得再快也做不出"木头的自行车"（用户原话）。
// ⇒ 试做一次的崩裂乘子**只取决于学习者自己的状态**（stateFailMul），与同场几个人无关。

// ============ 三、工序名解析（玩家怎么说 → CRAFTS 键）============
// 与 world.startCraftFromHosting 的 `托管 <工艺>` 词表口径一致；措辞属命令层，不属平衡量。
const CRAFT_ALIAS = {
  '石片': 'stone_flake', '刮削器': 'stone_flake', '打石片': 'stone_flake', '石头片': 'stone_flake',
  '石球': 'stone_ball', '滚石': 'stone_ball', '打磨石球': 'stone_ball',
  '木杆': 'wood_handle', '长木杆': 'wood_handle', '木柄': 'wood_handle', '直木柄': 'wood_handle',
  '树皮纤维': 'bark_fiber', '纤维': 'bark_fiber', '皮绳': null, '搓绳': null,
  '石斧': 'stone_axe', '斧头': 'stone_axe',
  '石矛': 'stone_spear', '矛': 'stone_spear',
  '肉干': 'dried_meat', '熏肉': 'dried_meat',
  '拖架': 'travois', '雪橇': 'travois',
  '鞣制软皮': 'tann_hide', '鞣皮': 'tann_hide', '软皮': 'tann_hide',
  '皮囊': 'water_skin', '水囊': 'water_skin', '水袋': 'water_skin',
  '斗篷': 'cloak_hide', '兽皮斗篷': 'cloak_hide',
  '裹腿': 'leggings_hide', '兽皮裹腿': 'leggings_hide'
};

/** 短名（命令里好用、也用于提示"试做 <短名>"） */
const SHORT_NAME = {
  stone_flake: '石片', stone_ball: '石球', wood_handle: '木杆', bark_fiber: '树皮纤维',
  stone_axe: '石斧', stone_spear: '石矛', dried_meat: '肉干', travois: '拖架',
  tann_hide: '鞣制软皮', cloak_hide: '斗篷', leggings_hide: '裹腿'
};
function shortName(craftKey) { return SHORT_NAME[craftKey] || craftKey; }

/** 解析工序名 → CRAFTS 键；解析不出返回 null */
function resolveCraft(raw) {
  if (!raw) return null;
  const key = String(raw).trim();
  const crafts = W().CRAFTS || {};
  if (crafts[key]) return key;                                   // 直接给了内部键
  if (CRAFT_ALIAS[key] && crafts[CRAFT_ALIAS[key]]) return CRAFT_ALIAS[key];
  for (const k of Object.keys(crafts)) {                          // 标签精确 / 包含匹配
    const label = crafts[k] && crafts[k].label;
    if (label && (label === key || label.includes(key))) return k;
  }
  return null;
}

// ============ 四、"现场条件"检查（§4.2 前置 / §4.7 承载物）============
// 口径与 world.startCraft 的用料检查同源，但**只检查、不消耗**（示范只是"做个样子"）。
// 真正的扣料发生在 `试做`（委托给 startCraft），故这里只挡"现场压根没有东西可教"的情况。
const NEED_KEYS = ['pebble', 'flint', 'wood', 'rope', 'bark', 'fat', 'sinew'];
const NEED_LABEL = { pebble: '卵石', flint: '燧石', wood: '直木柄', rope: '皮绳', bark: '树皮纤维', fat: '兽脂', sinew: '兽筋' };

/** 现场是否备得齐这门工序的主料（供"示范"用；不消耗） */
function demoReady(player, cfg) {
  const m = player.materials || {};
  for (const k of NEED_KEYS) {
    const need = cfg[k + 'Need'] || 0;
    if (need > 0 && (m[k] || 0) < need) return { ok: false, why: 'material', label: NEED_LABEL[k] };
  }
  if (cfg.fromBag) {
    // 从皮囊取料的加工（如熏肉干）：现场得先有那份新鲜吃食
    const have = (player.inventory || []).reduce((s, i) =>
      s + (i.type === 'food' && i.kind === cfg.fromBag.kind ? (i.portions || 0) : 0), 0);
    if (have < cfg.fromBag.portions) return { ok: false, why: 'material', label: '新鲜兽肉' };
  }
  if (cfg.inventoryNeed) {
    const inv = player.inventory || [];
    for (const req of cfg.inventoryNeed) {
      const have = inv.filter(i => i.type === req.type && (!req.kind || i.kind === req.kind)).length;
      if (have < req.count) return { ok: false, why: 'material', label: req.kind === 'raw_hide' ? '生兽皮' : '鞣制软皮' };
    }
  }
  if (cfg.caveOnly && !W().inCave(player.x, player.y)) return { ok: false, why: 'cave' };
  if (cfg.requiresAxe && !(player.inventory || []).some(i => i.type === 'stone_axe')) return { ok: false, why: 'axe' };
  return { ok: true };
}

// ============ 五、同坐标判定（§4.2）============
function sameSpot(a, b) {
  const r = cfgL().sameSpotPx != null ? cfgL().sameSpotPx : 40;
  return explore.distancePx(a.x, a.y, b.x, b.y) <= r;
}

function findByPlace(player, name) {
  for (const p of W().state.players.values()) if (p.name === name) return p;
  return null;
}

// ============ 六、教学会话（§4.2）============
// 施教者：player.teaching = { craftKey, learnerIds:[], startedAt }
// 学习者：player.learning = { teacherId, craftKey, observed:false, startedAt }
// 【刻意不落盘】会话只在"同坐标 + 同时在线"时成立；每条指令都**重新校验**，绝不缓存"已获资格"。

function reject(msg) { return { ok: false, error: msg }; }
function panel(title, lines, playerId) { return { ok: true, action: 'scout', title, lines, ...W().observe(playerId) }; }

/** 会话是否仍然成立：双方在线 + 会话对得上 + 同坐标 */
function sessionAlive(teacher, learner) {
  if (!teacher || !learner) return false;
  if (!teacher.online || !learner.online) return false;
  const t = teacher.teaching, l = learner.learning;
  if (!t || !l) return false;
  if (l.teacherId !== teacher.id || t.craftKey !== l.craftKey) return false;
  if (!Array.isArray(t.learnerIds) || t.learnerIds.indexOf(learner.id) < 0) return false;
  return sameSpot(teacher, learner);
}

// ============ 六之二、会话中断（S2 · §4.2 第 5 条）============
// 设计稿 §4.2：施教者离开 / `停止教学` / 施教者**疲劳到阈值** / **兽群突袭** / 添柴类教学中**火灭**。
// 【形状】一律做成**前提检查**（纯函数、无副作用）：前提不成立 ⇒ 会话**不可能**继续。
//   "同坐标 + 同时在线"本来就是这个形状（见 sessionAlive），S2 只是把另外三条补进来。
// 【为什么还要 tickSessions】纯粹为了**当场告知**——否则玩家得等下一次敲指令才知道这场散了。
//   即使不调它，语义也不变（每条指令都会重校验）⇒ 它**不是**状态的来源，只是"提前打扫 + 捎个话"。
// 【口径】断因只用于**选文案**；玩家文案里**不出现数字、不出现"疲劳值/阈值"**（铁律 1）。

/** 正被野兽盯上？（洞口响动 raid / 夜遇洞狼 wolf）。**资源发现类的 pendingConfirm 不算** */
function alerted(p) {
  const c = p && p.pendingConfirm;
  return !!(c && (c.type === 'raid' || c.type === 'wolf'));
}

/** 脚下近处有没有**点着的**火塘（"就在火塘边"） */
function fireAtSpot(x, y) {
  const r = cfgL().fireNearPx != null ? cfgL().fireNearPx : 40;
  try { return !!smoke.litFireNear(x, y, r); } catch { return false; }
}

/**
 * 会话是否被 S2 三类中断（**纯检查**，不改任何东西）。返回 null = 仍然成立。
 *   ① fatigue —— 施教者累垮了（教是体力活，撑不住就得停）
 *   ② raid    —— 兽群突袭（洞口响动 / 夜遇洞狼）：人心一乱，教不下去
 *   ③ fire    —— **开场时就围着火塘**的，火灭了就散场（本就没火的场子不受影响，§1.7）
 */
function breakReason(teacher, learner) {
  if (!teacher || !learner) return 'gone';
  const fMax = cfgL().teacherFatigueBreak != null ? cfgL().teacherFatigueBreak : 85;
  if (teacher.life && (teacher.life.fatigue | 0) >= fMax) return 'fatigue';
  if (alerted(teacher) || alerted(learner)) return 'raid';
  const t = teacher.teaching;
  if (t && t.fireAtStart && !fireAtSpot(teacher.x, teacher.y)) return 'fire';
  return null;
}

/** 断因 → 学习者收到的一句交代（只说处境与身体，不出现数字） */
const BREAK_LEARNER = {
  gone:    '教你的人已经走开了，这一场散了。',
  fatigue: '教你的那位撑不住了，扶着膝盖直喘——这一场只好先散。',
  raid:    '外头忽然起了响动，人心一乱，这一场教不下去了。',
  fire:    '火塘灭了，烟气一断，这一场也就散了。'
};
/** 断因 → 施教者收到的一句交代 */
const BREAK_TEACHER = {
  gone:    '跟你学的人已经走开了，这一场少了一个。',
  fatigue: '你撑不住了，扶着膝盖直喘——这一场只好先散。',
  raid:    '外头忽然起了响动，人心一乱，这一场教不下去了。',
  fire:    '火塘灭了，烟气一断，这一场也就散了。'
};

/**
 * 拆掉一场里的一对（施教者 ↔ 这一个学习者）。
 * - 学习者退出这一场；**正在进行的"试做"作废**（设计稿：已得状态保留、未完成作废）
 * - 名单空了 ⇒ 整场收掉
 * ⚠️ 只清 `craft.taughtBy` 标记的那一件 = "这次教学下开的那件"，别的活计不动。
 */
function dissolveOne(teacher, learner, reason) {
  const t = teacher && teacher.teaching;
  if (t && Array.isArray(t.learnerIds)) {
    const gone = learner ? learner.id : null;
    // 顺带清掉"已经不在世上"的陈旧 id —— 否则每轮 tick 都会重复处理同一个死 id
    t.learnerIds = t.learnerIds.filter(x => x !== gone && W().state.players.has(x));
    if (!t.learnerIds.length) teacher.teaching = null;
    save(teacher);
  }
  if (!learner) return reason;
  learner.learning = null;
  if (learner.craft && learner.craft.taughtBy) learner.craft = null;
  save(learner);
  return reason;
}

/**
 * （每 5 秒由 `world.tickTasks` 调用）扫一遍活跃会话，被中断的**当场解散并捎个话**。
 * 只通知**学习者**：施教者就在原地（人走没走他看得见，会话也挂在他手上），不必重复打扰。
 * @param {Array} events world.tickTasks 的事件数组（形状 {player, type, title, lines}）
 */
function tickSessions(events) {
  const w = W();
  for (const teacher of w.state.players.values()) {
    const t = teacher.teaching;
    if (!t || !Array.isArray(t.learnerIds) || !t.learnerIds.length) continue;
    for (const lid of [...t.learnerIds]) {
      const learner = w.state.players.get(lid);
      let why;
      if (!learner) why = 'gone';
      else if (!sessionAlive(teacher, learner)) why = 'gone';   // 走开 / 离线 / 对不上号
      else why = breakReason(teacher, learner);                 // S2 三类
      if (!why) continue;
      dissolveOne(teacher, learner, why);
      if (learner && learner.socket) {
        events.push({
          player: learner, type: 'learn',
          title: '【这一场散了】',
          lines: [BREAK_LEARNER[why] || BREAK_LEARNER.gone]
        });
      }
      // 整场散尽 ⇒ 也给施教者捎一句（他手上没场子了，别还当自己在教）
      if (!teacher.teaching && teacher.socket) {
        events.push({
          player: teacher, type: 'learn',
          title: '【这一场散了】',
          lines: [BREAK_TEACHER[why] || BREAK_TEACHER.gone]
        });
      }
    }
  }
}

/**
 * `教 <工序> 给 <角色>[,<角色>…]` —— 施教者发起的唯一入口。
 * 前置（任一不满足即拒，理由叙事化）：施教者已会 / 人到场 / 示范物资齐 / 学习者同坐标同时在线且未比你熟。
 */
function teach(teacherId, craftRaw, namesRaw) {
  const w = W();
  if (cfgL().enabled === false) return reject('这条路眼下走不通。');
  const teacher = w.state.players.get(teacherId);
  if (!teacher) return reject('你还没到这片荒原上。');

  const craftKey = resolveCraft(craftRaw);
  if (!craftKey) return reject(`没听说过「${String(craftRaw).trim()}」这样活计，教不了。`);
  const cfg = (w.CRAFTS || {})[craftKey];
  if (!cfg) return reject('这门活计还不在世上。');
  // 时代门禁优先（§3.4：这个年月想不到的，连"被教"都不生成；当前无工序挂门禁，接口留位）
  if (cfg.eraGate && !CONFIG.eraUnlocked(cfg.eraGate)) return reject('这门手艺不是这个年月能想到的。');

  // 施教者资格：必须亲手做成过（§4.1 门槛）
  if (!knows(teacher, craftKey)) return reject(`你自己还没亲手做成过${cfg.label}，教不了别人。`);
  // S2：累垮了就教不动（与"教到一半累垮"是同一条线，只是发生在开场）
  const fMax = cfgL().teacherFatigueBreak != null ? cfgL().teacherFatigueBreak : 85;
  if (teacher.life && (teacher.life.fatigue | 0) >= fMax) return reject('你自己都累得手发抖了，先歇口气再教。');
  if (teacher.teaching) return reject('你手上还教着一场，先「停止教学」再开新场。');

  // 示范物资齐：现场就得有什么（§4.2 / §4.7）——这也是"必须到场"的物理理由
  if (cfgL().demoNeedsMaterials !== false) {
    const d = demoReady(teacher, cfg);
    if (!d.ok) {
      if (d.why === 'cave') return reject(`在露天做${cfg.label}不成样子，风一吹就散了——先找个岩洞。`);
      if (d.why === 'axe') return reject(`教${cfg.label}得先有一把石斧在手。`);
      return reject(`要教${cfg.label}，手边得先有${d.label}——现场没有，做不出个样子来。`);
    }
  }

  // 学习者名单（逗号 / 顿号 / 空格分隔）
  const names = String(namesRaw || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
  if (!names.length) return reject('要教谁？把名字说上。');
  // 【用户定案 · 不要改回去】**不设人数上限**——长者当众示范一遍，本来就能被很多人看见（§4.2 / §1.7）。
  //   真正卡住"传播"的是同坐标 + 亲自实操，不是名额；同一个名字重复写只算一次。
  const wanted = [...new Set(names)];

  const learners = [];
  for (const nm of wanted) {
    const lp = findByPlace(teacher, nm);
    if (!lp) return reject(`荒原上没找见叫「${nm}」的人。`);
    if (lp.id === teacher.id) return reject('教自己没什么可教的。');
    if (!lp.online) return reject(`「${lp.name}」不在场——隔着荒原教不了，得让他站到你跟前。`);
    if (!sameSpot(teacher, lp)) return reject(`「${lp.name}」离得远，得走到跟前，才看得清手上的门道。`);
    if (isSkilled(lp, craftKey)) return reject(`「${lp.name}」做这门活计比你还稳当，不用再学。`);
    if (lp.learning && lp.learning.teacherId !== teacher.id) return reject(`「${lp.name}」正跟着别人学，先等一等。`);
    learners.push(lp);
  }

  const now = Date.now();
  // fireAtStart：开场时近处有没有明火 —— 有 ⇒ 此后**火灭即散场**（S2 三类中断之三）
  teacher.teaching = {
    craftKey, learnerIds: learners.map(l => l.id), startedAt: now,
    fireAtStart: fireAtSpot(teacher.x, teacher.y)
  };
  for (const lp of learners) lp.learning = { teacherId: teacher.id, craftKey, observed: false, startedAt: now };
  save(teacher); learners.forEach(save);

  const who = learners.map(l => l.name).join('、');
  return panel(`【${cfg.label}】`, [
    `你让${who}凑近些，蹲下身，把${cfg.label}从起手到收尾做了一遍——手底下过一遍，比嘴上说十遍管用。`,
    `（让他们各自敲「观摩」看清门道，再敲「试做 ${shortName(craftKey)}」自己动手。）`
  ], teacherId);
}

/** `观摩` —— 学习者执行，进入"看过一遍"。**只记"看过"，不改状态**（观摩不涨到会了）。 */
function observe(learnerId) {
  const w = W();
  const learner = w.state.players.get(learnerId);
  if (!learner) return reject('你还没到这片荒原上。');
  const l = learner.learning;
  if (!l) return reject('眼下没人在教你什么——先让人家「教」你一场。');
  const teacher = w.state.players.get(l.teacherId);
  if (!sessionAlive(teacher, learner)) {
    learner.learning = null; save(learner);
    return reject('教你的人已经走开了，这一场散了。');
  }
  // S2 三类中断：施教者累垮 / 兽群突袭 / 火灭 —— 前提没了，这一场就散了
  const whyObs = breakReason(teacher, learner);
  if (whyObs) { dissolveOne(teacher, learner, whyObs); return reject(BREAK_LEARNER[whyObs] || BREAK_LEARNER.gone); }
  if (l.observed) return reject('你已经看过了——别光看，自己动手才作数。');
  const cfg = (w.CRAFTS || {})[l.craftKey];
  l.observed = true;
  save(learner);
  return panel(`【看${cfg ? cfg.label : ''}】`, [
    `${teacher.name}手上的动作你看了个仔细：起手在哪儿、力道怎么走、哪一步该停手。`,
    `光看不算什么——敲「试做 ${shortName(l.craftKey)}」自己动手做一遍，才算数。`
  ], learnerId);
}

/**
 * `试做 <工序>` —— 学习者动手（区别于已有的「试机关」）。
 * 本函数**不自己实现工序**：把真正的扣料 / 工序节点 / 崩裂 / 完工交给 CRAFTS 引擎，
 * 只把"教学乘子"（**只看学习者自己的状态**，无人数据，§1.7）挂在 player.craft.failMul 上，由 advanceCraft 消费。
 */
function tryDo(learnerId, craftRaw) {
  const w = W();
  const learner = w.state.players.get(learnerId);
  if (!learner) return reject('你还没到这片荒原上。');
  const l = learner.learning;
  if (!l) return reject('眼下没人在教你什么——先让人家「教」你一场。');
  const teacher = w.state.players.get(l.teacherId);
  if (!sessionAlive(teacher, learner)) {
    learner.learning = null; save(learner);
    return reject('教你的人已经走开了，这一场散了。');
  }
  // S2 三类中断：施教者累垮 / 兽群突袭 / 火灭 —— 前提没了，这一场就散了
  const whyTry = breakReason(teacher, learner);
  if (whyTry) { dissolveOne(teacher, learner, whyTry); return reject(BREAK_LEARNER[whyTry] || BREAK_LEARNER.gone); }
  if (!l.observed) return reject('先站在旁边看一遍，再自己动手——敲「观摩」。');
  const craftKey = resolveCraft(craftRaw);
  if (!craftKey) return reject(`没听说过「${String(craftRaw).trim()}」这样活计。`);
  if (craftKey !== l.craftKey) return reject(`眼下教的是${shortName(l.craftKey)}，不是这个。`);
  if (learner.craft || learner.manualCraft) return reject('你手上还有活计没收尾，先做完再来。');

  // 委托真实工序引擎开工（扣料 / 门槛 / 崩裂都归它；这里只挂教学乘子）
  const r = w.startCraft(learnerId, craftKey);
  if (!r || r.ok !== true || !learner.craft) return r || reject('这会儿动不了手。');

  // 崩裂乘子**只看学习者自己的状态**，与同场人数无关（§1.7：不给玩家加无谓难度）
  learner.craft.failMul = stateFailMul(learner, craftKey);
  learner.craft.taughtBy = teacher.name;   // 完工时 markMade 会记下"在谁教下做成的"
  save(learner);

  const cfg = w.CRAFTS[craftKey];
  return {
    ok: true, action: 'scout',
    title: `【试做${cfg.label}】`,
    lines: [
      `你照着${teacher.name}方才的样子，亲手做起了${shortName(craftKey)}——这一回是你自己的手在动。`,
      ...(r.lines || [])
    ],
    ...w.observe(learnerId)
  };
}

// ============ 七、异步练习 `练 <工序>`（S3 · §4.3）============
/**
 * `练 <工序>` —— 独自练手。**复用托管引擎**：开工后由 CRAFTS 按 1:1 真实时间推进
 * （`world.tickTasks` 对 `player.craft` 不分在线离线，一样走），本函数只**把门**与**挂乘子**。
 *
 * **硬前提：状态 ≥ 会了**（§4.3）。"会了"只有一条路——当面 `教` + 亲手做成。
 *   ⇒ 托管 / 练习是"会了之后"的自动化，**不是学会的捷径**。
 *   ⇒ 未会者想学，只能当面求人 `教`，或自己一步步手动试（`world.dispatchManualCraft`）。
 *
 * 【离线也继续，且永远合规（S4 记）】§3.7 的离线许可是"状态 ≥ 会了 **或** 在线跑完过一次"——
 *   而 `练` 本身就把前者满足掉了，故**无需额外许可**，S4 的许可门不该拦它。
 *
 * 【乘子为什么叠乘】练是**无人纠错**：手底下走样了也没人喊停，比有人看着时更容易崩。
 *   故 failMul = stateFailMul(自己的状态) × practiceFailMul，**两项都只看这个人自己**（§1.7：无人数据）。
 */
function practice(playerId, craftRaw) {
  const w = W();
  if (cfgL().enabled === false) return reject('这条路眼下走不通。');
  const player = w.state.players.get(playerId);
  if (!player) return reject('你还没到这片荒原上。');

  const craftKey = resolveCraft(craftRaw);
  if (!craftKey) return reject(`没听说过「${String(craftRaw).trim()}」这样活计。`);
  const cfg = (w.CRAFTS || {})[craftKey];
  if (!cfg) return reject('这门活计还不在世上。');
  if (cfg.eraGate && !CONFIG.eraUnlocked(cfg.eraGate)) return reject('这门手艺不是这个年月能想到的。');

  // ★ 命门（§3.6 / §4.3）：没当面学过、自己也没做成过 ⇒ **不能练**
  //   这条是"文本可以传，能力不能传"的落点之一：知道指令语法 ≠ 会做。
  if (!knows(player, craftKey)) {
    return reject(`你还没亲手做成过${cfg.label}——一个人闷头练，练不出门道。先找会的人当面教你一场。`);
  }
  // 别与"当面学"打架：正跟着人学，就把这一场走完
  if (player.learning) return reject('你正跟着人学，先把手头这场走完。');
  // 手上已有活计 ⇒ 不叠开第二条（startCraft 遇到已在打的会回"打制中"状态面板，
  //   那是**状态播报**而非拒绝，故这里必须自己挡一道，否则同一件会被叠开两次）
  if (player.craft) {
    return reject(`你手上正做着${(w.CRAFTS && w.CRAFTS[player.craft.type] ? w.CRAFTS[player.craft.type].label : '一件活计')}——先让它走完，或者敲「停止」再做。`);
  }
  if (player.manualCraft) return reject('你手头还有分步做到一半的活计，先收尾。');

  // 委托真实工序引擎开工（扣料 / 门槛 / 崩裂都归它；这里只挂乘子）
  const r = w.startCraft(playerId, craftKey);
  if (!r || r.ok !== true || !player.craft) return r || reject('这会儿动不了手。');

  // 无人纠错 ⇒ 更易崩裂；与自己的状态乘子**叠乘**（两项都不含人数项，§1.7）
  player.craft.failMul = stateFailMul(player, craftKey)
    * (cfgL().practiceFailMul != null ? cfgL().practiceFailMul : 1);
  player.craft.practice = true;   // 标记"这一件是独自练的"（供 S4 判许可 / 验证用；本身不影响成败）
  save(player);

  return {
    ok: true, action: 'scout',
    title: `【练${cfg.label}】`,
    lines: [
      `你独自蹲在背风处，把${cfg.label}从起手到收尾又走了一遍——身边没人看着，手底下走样了也没人喊停。`,
      ...(r.lines || []),
      '（敲「停止」可以收手；这活计会照着真实时辰自己走完。）'
    ],
    ...w.observe(playerId)
  };
}

/** `停止教学` —— 施教者收场；若学习者自己敲，则退出这一场。 */
function stopTeaching(playerId) {
  const w = W();
  const player = w.state.players.get(playerId);
  if (!player) return reject('你还没到这片荒原上。');
  if (player.teaching) {
    const t = player.teaching;
    for (const lid of t.learnerIds) {
      const lp = w.state.players.get(lid);
      if (lp && lp.learning && lp.learning.teacherId === player.id) { lp.learning = null; save(lp); }
    }
    player.teaching = null;
    save(player);
    return panel('【收了】', [
      `你收了手，这一场教到这儿。${shortName(t.craftKey)}往后的火候，得他们自己一遍遍摸出来。`
    ], playerId);
  }
  if (player.learning) {
    const l = player.learning;
    const teacher = w.state.players.get(l.teacherId);
    if (teacher && teacher.teaching) {
      teacher.teaching.learnerIds = teacher.teaching.learnerIds.filter(x => x !== player.id);
      if (!teacher.teaching.learnerIds.length) teacher.teaching = null;
      save(teacher);
    }
    player.learning = null;
    save(player);
    return panel('【不学了】', ['你退开了半步，这一场就不再跟着学了。'], playerId);
  }
  return reject('你手上并没有在教谁，也没在跟谁学。');
}

/**
 * 角色下线时的清场：会话只在"同坐标 + 同时在线"下成立，人一走就该散。
 * （世界重启/离线都走这里，保证内存里不留"已获资格"的余温。）
 */
function onLeave(player) {
  if (!player) return;
  const w = W();
  if (player.teaching) {
    for (const lid of player.teaching.learnerIds) {
      const lp = w.state.players.get(lid);
      if (lp && lp.learning && lp.learning.teacherId === player.id) { lp.learning = null; save(lp); }
    }
    player.teaching = null;
  }
  if (player.learning) {
    const teacher = w.state.players.get(player.learning.teacherId);
    if (teacher && teacher.teaching) {
      teacher.teaching.learnerIds = teacher.teaching.learnerIds.filter(x => x !== player.id);
      if (!teacher.teaching.learnerIds.length) teacher.teaching = null;
      save(teacher);
    }
    player.learning = null;
  }
}

module.exports = {
  // 状态机
  stateOf, stateOfCount, madeCountOf, knows, isSkilled, markMade, entryOf,
  LEARNED_AT, SKILLED_AT,
  // S6 scoutGateState 门（§四验收要点：未会者看不到工序指导）
  scoutGateMadeRequired, passesScoutGate,
  // 机制乘子（供 advanceCraft / 验证）——只按学习者状态，无人数据（§1.7）
  stateFailMul,
  // 工序名解析
  resolveCraft, shortName,
  // 教学（唯一入口）
  teach, observe, tryDo, stopTeaching, onLeave,
  // S3 异步练习（§4.3）：硬前提"会了"，复用托管引擎
  practice,
  // S2 会话中断（§4.2 第 5 条）：纯检查 + 提前打扫
  breakReason, tickSessions, dissolveOne, alerted, fireAtSpot, BREAK_LEARNER, BREAK_TEACHER,
  // 供验证用的纯检查
  sessionAlive, demoReady
};
