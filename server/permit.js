// permit.js —— 离线许可（学习系统 **S4** · 设计稿 docs/01-核心系统/技能习得与一对多教学-2026-09-22.md §3.7 / §4.8）
// ============================================================================
// 【一句话】**托管 = 一系列技能的实施**：线上无门槛，线下需许可。
//   有人看着（在线）可以试错；没人看着（离线）只做有把握的。
//
// 【口径（用户 2026-09-22 定案，改本文件前先读，不要擅自放宽或收紧）】
//   1. 每个"可托管项"（§4.8）各持一个**离线许可**，默认 false。
//   2. **线上托管：无门槛** —— 不查许可、不拦、不记事。
//   3. **线下托管（= 角色离线后继续推进）：需许可为真**。
//   4. **解锁条件（OR）**：a) 状态 ≥ **会了**（亲手独立做成过 ≥ 1 次）；**或**
//      b) **在线状态下**把该项**完整跑完过一次**。
//   5. 玩家指派的托管**只能在线启动**；**未解锁项在角色下线时中止**（未完成作废）。
//   6. **解锁后永久有效，不回收**（不是失传，是永久授权）。
//   7. **豁免**：`caretaker` 的兜底生存与**火堆自动补燃**不受本约束 —— 那是"活着"，
//      而且它就是 `config.hosting.policy` 的实现基础。见下方 `EXEMPT`。
//
// 【与 §3.6 的关系（加强，不是削弱）】站外就算把指令语法告诉你，也**不能离线托管** ——
//   必须自己在线跑一趟。于是"会不会"分三层，**只有第一层能靠嘴传**：
//     ① 知道有这个指令（可外传） → ② 会做（只能当面教） → ③ 被授权离线做（只能在游戏内、在线挣到）。
//
// ⛔ 本模块**不提供任何"跨角色授予 / 转移许可"的接口** —— 许可绑定角色，不可转手（§3.6 红线）。
//    （所以 `grant()` 收的是**角色对象**而不是 id —— 从形状上就拼不出"按 id 给别人开许可"。）
// ⛔ 本模块**不接神经元**（§3.8 第 3 条：要不要把活计交给自己一个人做，是**玩家意向**，不是内在冲动）。
// ⛔ 本模块**不读写文件**：持久化由 `world.savePlayer` 统一处理（§六）。
// ⛔ 本模块**不做"失效 / 收回"**（第 6 条：不回收）—— 故没有 revoke / expire / decay。
// ⛔ 本模块**不存时间戳**（只存 true/false，见 §六 存档示意）：许可既不失效也不回收，
//    没有任何行为依赖"什么时候拿到的" ⇒ 也就不需要注入时钟（项目约定只约束"要落盘的时间戳"）。
// ⛔ 本模块**不 require world**（避免与 world 顶层 require 形成环）——需要 learn 时**延迟** require。
'use strict';

const CONFIG = require('./config');

// —— 延迟取 learn（learn 顶层不 require 本模块，故不成环）——
let _learn = null;
function L() { return _learn || (_learn = require('./learn')); }

function cfgP() { return (CONFIG.config.hosting && CONFIG.config.hosting.offlinePermit) || {}; }

/** 总开关。**缺省 = 启用**；`false` ⇒ 退回旧行为（离线照常推进），留给测试服/兼容窗口。 */
function enabled() { return cfgP().enabled !== false; }

// ============================================================================
// 一、可托管项（§4.8 的实施面）
// 粒度取"**玩家心智里的一件事**"，不取内部工序：
//   `craft:stone_axe` 是一件事（"会打石斧"），不是"挑选砾石/硬锤剥片/修刃"三件事。
// ============================================================================
const TRAVEL = 'travel';                 // 赶路：`<方向> 走 <时长>`
const FIRE = 'fire';                     // 生火工序（`生火` → fireTask → 到点点燃）
const REPAIR_TRAP = 'repair:trap';       // 维护陷阱：`修整坑壁 → 夯实土层 → 覆土伪装 → 试机关`

function craftKeyOf(craftType) { return craftType ? 'craft:' + craftType : null; }
function constructionKeyOf(type) { return type ? 'construction:' + type : null; }

/**
 * **豁免清单** —— 不受本约束（§3.7 第 7 条）。
 * 列在这里是为了让"哪些被豁免"是**看得见的**，而不是散在代码里没人知道。
 * 判据：**系统兜底**（不是玩家指派）的推进，一律不入本模块。
 */
const EXEMPT = [
  'caretaker:survive',   // 兜底生存：归洞 / 去记忆中的水源或果丛 / 洞内休息
                         //   （`caretaker.step` 直接挪坐标，**不走 player.task** ⇒ 天然绕开本模块）
  'fire:auto'            // 火堆自动补燃（smoke / neuron 侧），不是玩家下的 `生火`
];
function isExempt(item) { return EXEMPT.indexOf(item) >= 0; }

/** 项 key → 一句"这是什么东西"（只用于叙事，不出现数字 / 不出现内部词） */
function describe(item) {
  if (item === TRAVEL) return '这一趟远路';
  if (item === FIRE) return '守着的那堆火';
  if (item === REPAIR_TRAP) return '修坑的活计';
  if (typeof item === 'string' && item.indexOf('craft:') === 0) return '手头那件石器';
  if (typeof item === 'string' && item.indexOf('construction:') === 0) return '手头那处工程';
  return '手头这桩活计';
}

// ============================================================================
// 二、从「玩家手上正在跑的活计」推出项 key
// 只认**玩家指派**的那几样（`player.craft` / `player.building` / `player.fireTask` / `player.task`）。
// caretaker 自己的移动**不在这里** —— 那是兜底生存，见 EXEMPT。
// ============================================================================
function itemOf(player) {
  if (!player) return null;
  if (player.craft && player.craft.type) return craftKeyOf(player.craft.type);
  if (player.building && player.building.type) return constructionKeyOf(player.building.type);
  if (player.fireTask) return FIRE;
  if (player.task && player.task.status === 'moving') return TRAVEL;
  return null;
}

// ============================================================================
// 三、存储（落角色存档 `offlinePermit`，见 §六）
// ============================================================================
function store(player) {
  if (!player.offlinePermit || typeof player.offlinePermit !== 'object') player.offlinePermit = {};
  return player.offlinePermit;
}
/** 是否**已经**拿到过离线许可（只看存档标记，不看"会了"那条线） */
function granted(player, item) {
  return !!(player && player.offlinePermit && player.offlinePermit[item] === true);
}

// ============================================================================
// 四、判定（§3.7 第 3 / 4 条）
// ============================================================================
/** `craft:<k>` → `<k>`；别的项返回 null（"会了"这条解锁线只对工序成立） */
function craftKeyOfItem(item) {
  return (typeof item === 'string' && item.indexOf('craft:') === 0) ? item.slice('craft:'.length) : null;
}

/**
 * 这一项现在**能不能离线推进**？
 *   · 总开关关掉 ⇒ 一律能（退回旧行为）
 *   · 没有活计（item 为空）⇒ 能（无事可管）
 *   · 已拿过许可 ⇒ 能
 *   · 工序且"状态 ≥ 会了" ⇒ 能（§3.7 第 4 条 a）
 *   · 否则 ⇒ **不能**（项在角色下线时会被 `suspendUnpermitted` 中止）
 */
function hasPermit(player, item) {
  if (!enabled()) return true;
  if (!player || !item) return true;
  if (granted(player, item)) return true;
  const ck = craftKeyOfItem(item);
  if (ck && L().knows(player, ck)) return true;   // 会了 ⇒ 本来就合格（`练` 走的就是这条，故 S4 的门不拦它）
  return false;
}

// ============================================================================
// 五、"在线完整跑完过一次" ⇒ 解锁（§3.7 第 4 条 b）—— **本模块唯一的写入点**
// ============================================================================
/**
 * 记一次"在线完整跑完过一次"。
 * ★ **只应由各可托管项的"完工收口"调用**，且**只在角色在线时**才算数
 *   （`player.online !== true` 直接返回 false：**离线跑完不解锁**，否则
 *    "先离线蒙一次"就能把自己解锁，和第 5 条"未解锁项下线即中止"自相矛盾）。
 * 本模块**不导出**任何撤销 / 转移 / 按 id 授予的接口（§3.6 红线）。
 *
 * @param {object} player 角色对象（刻意**不是** id —— 不提供"按 id 给别人开许可"的形状）
 * @param {string} item   可托管项 key（见本文件 §一）
 * @returns {boolean}     是否**本次新解锁**（已解锁过 / 离线 / 未启用 ⇒ false）
 */
function grant(player, item) {
  if (!player || !item || !enabled()) return false;
  if (player.online !== true) return false;      // ★ 离线完成不解锁
  const s = store(player);
  if (s[item] === true) return false;
  s[item] = true;
  return true;
}

/** 唯一的"取消许可"入口是**改 config 的总开关**，不是函数 —— 这里刻意不存在 revoke（第 6 条：不回收）。 */

// ============================================================================
// 六、下线中止（§3.7 第 5 条）：未解锁的**玩家指派**活计，人一走即作废
// ============================================================================
/**
 * 角色下线时清场：把"未解锁"的玩家指派活计**中止**（未完成作废）。
 * 已解锁的**不动** —— 它们由 `caretaker` 接着推进（这就是"线下托管"本身）。
 * ⚠️ 必须在 `caretaker.start(player)` **之前**调用：caretaker 的 `finish_task` 分支
 *    判的是 `player.task` 在不在，先中止再启动，它才会正确地转成"归洞 / 休息"。
 *
 * @param {object}   player
 * @param {function} [log]  叙事回调 `(text, item) => void`；world 用它写育婴日志（回归简报回放）
 * @returns {Array<{item:string, text:string}>} 中止了哪几项
 */
function suspendUnpermitted(player, log) {
  const out = [];
  if (!enabled() || !player || player.online) return out;

  const tryIt = (item, clear) => {
    if (!item || hasPermit(player, item)) return;   // 已解锁 / 会了 ⇒ 留着让 caretaker 接着干
    const text = `你撂下的${describe(item)}，自己还没从头到尾独自做成过 —— 人一走开，手底下的活就停在了半道。`;
    clear();
    if (typeof log === 'function') log(text, item);
    out.push({ item, text });
  };

  tryIt(player.craft && craftKeyOf(player.craft.type), () => { player.craft = null; });
  tryIt(player.building && constructionKeyOf(player.building.type), () => { player.building = null; });
  tryIt(player.fireTask ? FIRE : null, () => { player.fireTask = null; });
  tryIt((player.task && player.task.status === 'moving') ? TRAVEL : null, () => { player.task = null; });
  return out;
}

module.exports = {
  // 总开关
  enabled,
  // 可托管项（§4.8）
  TRAVEL, FIRE, REPAIR_TRAP, EXEMPT, isExempt,
  craftKeyOf, constructionKeyOf, craftKeyOfItem, describe,
  // 手上活计 → 项
  itemOf,
  // 判定 / 解锁 / 中止
  hasPermit, granted, grant, suspendUnpermitted
};
