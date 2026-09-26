// elder.js —— 「族中长者」（族长 / 导师）的**世界实体**（v0.7.19）
// ============================================================================
// 【用户定案（2026-09-23）】族长取 **b 案**：**有位置、不可杀**。
//   · **有位置**：他占着荒原上的一个点（主洞「族群之家」深处、火塘边）。
//     玩家得**走到跟前**才说得上话 —— 不是一个"随时随地能打开的面板"。
//   · **不可杀**：他不进 `state.players`、没有生命值、不参与任何冲突判定。
//
// 【为什么坚决不进 `state.players`】（本节最要紧的一条）
//   一进 `state.players`，下面四件事会**同时**发生，而且**一件都不会报错**：
//     ① `roster()` 把他当成在场族人广播出去（前端名册平白多一个人）；
//     ② `tickLife()` 按真实时间饿他、渴他，最终**把他饿死**并走 `finalizeDeath`
//        （编年史、碑文、身份层、死亡广播全被牵连）；
//     ③ `trapTrigger` / 冲突指令把他当可作用目标（于是"不可杀"当场作废）；
//     ④ `savePlayer` 往 `.data/world/players/` 里写一份他的存档
//        （重启后 `loadAllPlayers` 再读回来 —— 一个"复活"的假角色）。
//   ⇒ 判据：**他不是角色，是布景**。「可被观察」只需 `observe()` 多给一句，
//      不需要他成为角色。**别为了省事把他塞进 players。**
//
// 【他**不代工**】（用户定案）
//   他**只教**，不替玩家做任何事。本模块**不导出**任何"代做 / 代打 / 代搬"的接口 ——
//   教完之后玩家用**自己**的指令集去做。
//   判据见 AGENTS.md §1.6 第 2 条与 §1.7：代工不是"替玩家做准备"，是**替玩家把游戏玩了**。
//
// 【他不动、不吃、不老、不落盘】
//   位置由主洞矩形现算（`position()`），所以每次启动都一样、也不需要存档。
//
// ⛔ 本模块**不 require world**（避免成环）：主洞由调用方传进来。
'use strict';

const skills = require('./skills');

// 名字只有一处出处：「族中长者」。`skills.SYSTEM_TEACHER` 就是引导卡片的署名，
// 两处若各写一遍，迟早在玩家眼里变成两个人（`_verify_elder.js` 钉住这条相等）。
const NAME = skills.SYSTEM_TEACHER;

/** 说得上话的距离（与 `observe()` 里"其他玩家踪迹"的近档一致） */
const NEAR_PX = 10;
/** 看得见、但还得走近才说得上话的距离 */
const SEE_PX = 40;

/** 就在跟前 */
const NEAR_LINE = '族中长者就坐在火塘边，手里摩挲着一块磨得发亮的石片。你要请教什么，说一声便是。';
/** 洞子那头，看得见 */
const FAR_LINE = '洞子深处盘腿坐着一个人——族中长者。族里那些老手艺，只有他一个人全记得。';

/**
 * 他的位置：主洞的最深处（火塘边）。
 * 纯函数、不落盘 —— 主洞是 `map.json` 里的固定矩形，所以每次算出来都一样。
 * @param {object|null} shelter 主洞（调用方给 `world.getShelter()`）
 * @returns {{x:number,y:number}|null} 没有洞就返回 null（旧地图兼容）
 */
function position(shelter) {
  if (!shelter) return null;
  return {
    x: Math.round(shelter.x + shelter.width / 2),
    y: Math.round(shelter.y + shelter.height / 2)
  };
}

/** 玩家到长者的距离（px）；没有洞则 Infinity */
function distanceTo(px, py, shelter) {
  const pos = position(shelter);
  if (!pos) return Infinity;
  return Math.sqrt((px - pos.x) * (px - pos.x) + (py - pos.y) * (py - pos.y));
}

/**
 * `观察` 里该补的那一句（不在视野内则 null）。
 * ⚠️ 判据是"**人在不在洞里**"（`inside`），**不是** `rangePx`。
 *   为什么：`rangePx` 是"荒原上的可视距离"（入夜会收窄到几步）。拿它去量洞内的火塘边，
 *   会把"同在一处洞里的人"判成看不见 —— 洞里是封闭空间、有火塘，跟天色没关系。
 *   这也是本函数**不收 `rangePx` 参数**的原因：收了就迟早会有人拿它去收窄。
 * @param {number} px 玩家坐标
 * @param {number} py
 * @param {object|null} shelter 主洞
 * @param {boolean} inside 玩家是否正在洞里（`observe()` 里就是它的 `shelter` 布尔）
 */
function describeNear(px, py, shelter, inside) {
  const d = distanceTo(px, py, shelter);
  if (!isFinite(d)) return null;
  // 洞内：一眼看得到全洞。近在跟前 / 坐在洞子那头，两句话的意思不一样，所以分档。
  if (inside) return d <= NEAR_PX ? NEAR_LINE : FAR_LINE;
  // 洞外：他不出洞。只在洞口能望见的那点距离内，给"洞里坐着人"这一句。
  if (d <= SEE_PX) return FAR_LINE;
  return null;
}

/**
 * 「请教」的前置：人得在他跟前。
 * @returns {{ok:true, distance:number}|{ok:false, error:string}}
 */
function askGate(px, py, shelter) {
  if (!position(shelter)) {
    return { ok: false, error: '族里还没有一处真正的洞——长者没地方坐，你也找不到他。' };
  }
  const d = distanceTo(px, py, shelter);
  if (d > NEAR_PX) {
    return { ok: false, error: '长者不在你跟前——他常坐在族里那处洞的火塘边。走到他跟前再开口。' };
  }
  return { ok: true, distance: d };
}

/**
 * 他能不能教这门手艺？
 * ⚠️ 判据**只有一条**：这个年月有没有这回事（`eraGate`，读 `config.eraUnlocked`）。
 *    至于"你学没学过、你到底能不能做成"，那是 `learn.js` 的门（同坐标 + 亲手实操），
 *    不在这里重复判 —— 两处判据迟早漂开。
 * @param {object} CFG `require('./config')`
 * @param {object} craft 工序配置（`world.CRAFTS[key]`）
 */
function canTeach(CFG, craft) {
  if (!craft) return { ok: false, error: '长者没听过这门手艺——你说的是什么东西？' };
  if (craft.eraGate && !CFG.eraUnlocked(craft.eraGate)) {
    return { ok: false, error: '这门手艺不是这个年月能想到的——长者自己也还没想到。' };
  }
  return { ok: true };
}

module.exports = { NAME, NEAR_PX, SEE_PX, NEAR_LINE, FAR_LINE, position, distanceTo, describeNear, askGate, canTeach };
