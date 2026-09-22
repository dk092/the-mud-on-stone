'use strict';
/**
 * quant.js —— 存量 / 余量的**叙事口径**（唯一出处）
 *
 * 背景（铁律 1「无数值化」+ 审计结论 A3「"份"泄漏」）：
 *   玩家面向的文案里**不出现裸"份"、不出现数字**。但"完全没有量感"也不好读，
 *   所以按审计定的口径分两档：
 *
 *     · **身体可以给量感**：皮囊 / 拖架 / 火塘柴堆是玩家自己身上的东西，
 *       说「半兜」「塞得鼓鼓囊囊」「柴堆见了底」既自然又不泄数值。
 *     · **仓廪只给状态**：公共粮仓 / 熏房是"我们一起囤的东西"，
 *       只说「还厚得很」「快见底了」「梁上挂满了一排」——不报数，
 *       也就不会把"谁在养谁"变成一张可审计的账（那会诱导囤积与猜忌）。
 *
 * 本模块是**无依赖的叶子模块**（不 require 任何 server 内模块），
 * 于是 world / larder / smoke / transport / carcass 都能 require 它而不成环。
 * 想改口径只改这里一处 —— 这与 config.js 对"数值"的角色对称：
 *   **数值进 config.js，措辞进 quant.js。**
 */

/** 按占用比例给处境词（0 = 空，1 = 满）。用于"只说状态"的一档。 */
function fillWord(used, cap) {
  const c = Number(cap) || 0;
  const u = Number(used) || 0;
  if (c <= 0 || u <= 0) return '空着';
  const r = u / c;
  if (r < 0.2) return '刚铺了个底';
  if (r < 0.45) return '码了薄薄一层';
  if (r < 0.75) return '码了大半';
  if (r < 0.98) return '快满了';
  return '塞得满满当当';
}

/** 玩家自己背在身上/架上的量感（"身体可以给量感"）。 */
function bagWord(portions) {
  const n = Number(portions) || 0;
  if (n <= 0) return '空着';
  if (n <= 3) return '只余一点';
  if (n <= 10) return '小半兜';
  if (n <= 40) return '半兜';
  if (n <= 120) return '快兜满了';
  return '压得肩头发沉';
}

/** 柴堆 / 燃料余量。n = 根数。 */
function fuelWord(n) {
  const k = Number(n) || 0;
  if (k <= 0) return '一根柴都没了';
  if (k <= 2) return '柴堆见了底';
  if (k <= 6) return '还剩一小摞';
  return '柴堆还堆得整齐';
}

/** 火势（按剩余燃烧秒数）。 */
function fireWord(secLeft) {
  const s = Number(secLeft) || 0;
  if (s <= 0) return '灭';
  if (s < 600) return '将灭';
  if (s < 1800) return '还旺';
  return '正旺';
}

/** 距今多久（给"什么时候码进去的"用；这里出现的时间量是叙事，不是数值指标）。 */
function ageWord(ms, now = Date.now()) {
  const h = Math.max(0, (now - (Number(ms) || now)) / 3600000);
  if (h < 12) return '今天';
  if (h < 48) return '昨天';
  if (h < 24 * 8) return '前几天';
  return '有一段日子了';
}

/** 一批的量感（用于"出批"叙事，不报份数）。 */
function batchWord(portions) {
  const n = Number(portions) || 0;
  if (n <= 0) return '没什么';
  if (n <= 5) return '一小挂';
  if (n <= 30) return '一小串';
  if (n <= 120) return '一满挂';
  return '挂满了一道梁';
}

/**
 * "割下 / 取出多少"的动作量词。**必须与 bagWord 分开**：
 *   bagWord 是名词性（"小半兜"），只能说"怀里揣着小半兜"；
 *   直接用进动词短语会读成病句（"割下只余一点……的肉"）。
 */
function carveWord(portions) {
  const n = Number(portions) || 0;
  if (n <= 0) return '一星半点';
  if (n <= 3) return '两三块';
  if (n <= 10) return '一小摞';
  if (n <= 40) return '沉甸甸一摞';
  if (n <= 120) return '一大堆';
  return '好大一堆';
}

/**
 * 枝头野果余量（"这丛还剩多少可采"）。
 * 采点是**世界里的东西**，看得见、摸得着，所以给量感；但**不给数**——
 * 一旦报出"还剩 8 份"，采集就变成了对着数字刷资源。
 * 返回的是**可跟在"丛中…"后面的短句**，两处调用（成熟标牌 / 采完回话）共用一套词。
 */
function plantWord(stock) {
  const n = Number(stock) || 0;
  if (n <= 0) return '果实已被采尽';
  if (n <= 2) return '零星还挂着几颗';
  if (n <= 6) return '还挂着一些';
  if (n <= 15) return '还挂着不少';
  return '果实压得枝条低垂';
}

/**
 * **小块状**取出物的量词（兽脂 / 骨髓这类小东西）。
 * 与 carveWord 分开：肉是"摞/堆"，脂是"块/坨"，混用会读成怪话。
 */
function pieceWord(n) {
  const k = Number(n) || 0;
  if (k <= 0) return '一星半点';
  if (k <= 1) return '一小块';
  if (k <= 4) return '两三块';
  if (k <= 10) return '一小包';
  return '好大一坨';
}

/**
 * **小数目 → 汉字**（1–99）。给"物料清单"用，如「两块卵石、三块燧石」。
 *
 * 为什么单列一条：`startCraft` / `dispatchManualCraft` 的缺料提示曾直接写 `${need} 块卵石`，
 * 出的是阿拉伯数字——铁律 1 禁的是**体感数值**（伤势 / 概率 / 攻击力 / 血条），
 * **物料清单不算体感数值**（那是自己捡回来的实物，看得见摸得着），
 * 但它照样**不该写成阿拉伯数字**：数目小、写汉字才像人话，也与"裸份"同一条审美。
 * 超过 99 退回阿拉伯数字（正常工序不会出现；出现了说明调用点该自查）。
 */
function cnNum(n) {
  const v = Number(n) || 0;
  if (v < 0 || v > 99) return String(v);
  const D = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (v < 10) return D[v];
  const t = Math.floor(v / 10), o = v % 10;
  return (t === 1 ? '' : D[t]) + '十' + (o ? D[o] : '');
}

module.exports = { fillWord, bagWord, fuelWord, fireWord, ageWord, batchWord, carveWord, plantWord, pieceWord, cnNum };
