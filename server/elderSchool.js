// ============================================================================
// elderSchool.js —— 族中长者的**课表**（谁在什么时候讲哪一门）
// ============================================================================
// 【用户定案（2026-11-13）】
//   "按照节奏和时间划分一个族长在原有的山洞里。根据时间做对应的教学任务，
//    而新手任务可能会插队到这个队列当中跟着学，不一定是从头开始学。
//    所以相当于增加了游戏的难度。"
//
// 落成三件事：
//   ① **课表**：他在主洞火塘边按真实钟点开课。一轮三日、每日四节（晨 / 午 / 暮 / 夜），
//      十二节正好把他手上那十二门"入门课"（= 新手引导的十二步）各讲一遍。
//   ② **插班**：新人不必从第一步起。正在讲的这一节，走到他跟前敲「听课」就**直接接上**，
//      前面没听到的课记着账，等这一轮转回来再补（这一步的判据在 `tutorial.completeStepById`）。
//   ③ **难度**：课堂只在上课的那两个时辰里开。错过就等下一轮（三日），
//      不能站在洞口气一句「请教」把十二门一口气刷完。
//
// 【为什么课表挂在他身上，而不是新造一个"学校"】
//   他本来就是**布景**（`elder.js` 头注：不进 `state.players`、不可杀、不落盘）。
//   课表是**纯函数**：给他一个时刻，就能算出他此刻在讲哪一节 —— 不存进度、不需要存档，
//   重启、回档、换机器都算出同一张课表。**别把课表状态写进任何玩家存档。**
//
// 【为什么课程顺序就是引导步的顺序】
//   `TUTORIAL_STEPS` 是这条教学线的唯一数据源（`elderTeachables()` 也从它派生）。
//   另写一份课程表 ⇒ 两份清单迟早漂开（"菜单写了、代码没接"的老病）。
//   所以这里**只排时位、只引用 step.id**，讲什么由 `tutorial.TUTORIAL_STEPS` 说了算。
//
// ⛔ 本模块不 require world（不碰世界态、不落盘、不产物）。
'use strict';

const tutorial = require('./tutorial');

// —— 四个时段：按真实钟点，与 `explore.isNight`（18:00–06:00 为夜）同一把尺子 ——
//     `word` 是给玩家看的说法（**不写钟点数字**：铁律 1 禁体感数值、叙事也不出数）。
const SLOTS = [
  { id: 'dawn',  name: '晨课', fromH: 6,  toH: 8,  word: '天刚亮' },
  { id: 'noon',  name: '午课', fromH: 11, toH: 13, word: '日头升到头顶' },
  { id: 'dusk',  name: '暮课', fromH: 16, toH: 18, word: '日头偏西' },
  { id: 'night', name: '夜课', fromH: 20, toH: 22, word: '火塘烧起来' }
];

const CYCLE_DAYS = 3;                              // 一轮三日
const CYCLE_LEN = CYCLE_DAYS * SLOTS.length;       // 十二节 = 十二步
const ANCHOR_MS = Date.UTC(2026, 0, 1);            // 纯函数锚点（不落盘，只是"第几日"的零点）

/** 本地零点（按机器时区归一到当天 0 点，避免跨时区/夏令时把"第几日"算歪） */
function dayStart(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 自锚点起的第几日（可为负，取模时已归一） */
function dayNo(now) {
  return Math.round((dayStart(now) - dayStart(ANCHOR_MS)) / 86400000);
}

/** 这一轮里的第几日（0..CYCLE_DAYS-1） */
function cycleDayOf(now) {
  return ((dayNo(now) % CYCLE_DAYS) + CYCLE_DAYS) % CYCLE_DAYS;
}

/** 此刻落在哪个时段（不在任何时段返回 null） */
function slotAt(now) {
  const h = new Date(now).getHours();
  return SLOTS.find(s => h >= s.fromH && h < s.toH) || null;
}

/**
 * 此刻他在讲哪一节。
 * @param {number} now
 * @returns {{idx:number, slot:object, step:object, startAt:number, endAt:number, dayNo:number, cycleDay:number}|null}
 *          不在上课时段 ⇒ null（他在打盹 / 外出 / 火塘边没开课）
 */
function lessonAt(now = Date.now()) {
  const slot = slotAt(now);
  if (!slot) return null;
  const slotIdx = SLOTS.indexOf(slot);
  const cd = cycleDayOf(now);
  const idx = (cd * SLOTS.length + slotIdx) % CYCLE_LEN;
  const step = tutorial.TUTORIAL_STEPS[idx] || null;
  if (!step) return null;
  const startAt = dayStart(now) + slot.fromH * 3600000;
  const endAt = dayStart(now) + slot.toH * 3600000;
  return { idx, slot, step, startAt, endAt, dayNo: dayNo(now), cycleDay: cd };
}

/**
 * 下一节课（从 `now` 往后找；找不到就往后翻若干轮）。
 * @returns {{at:number, inMs:number, slot:object, step:object, idx:number}|null}
 */
function nextLesson(now = Date.now()) {
  const step30 = 30 * 60000;
  // ⚠️ 起点必须从 **now 之后** 算：从当天 0 点起扫会命中"今天早上已经讲完的那一节"，
  //    于是"下一节"指到过去 —— 文案会叫玩家等一节早就散了的课（这个坑踩过一次）。
  const base = Math.ceil(now / step30) * step30;
  const horizonSteps = CYCLE_DAYS * 24 * 2 * 2;   // 最多看两轮
  for (let i = 1; i <= horizonSteps; i++) {
    const at = base + i * step30;
    const l = lessonAt(at);
    if (l) return { at, inMs: at - now, slot: l.slot, step: l.step, idx: l.idx };
  }
  return null;
}

/** 这一节讲的是引导的第几步（0 基） */
function stepIndexOf(stepId) {
  return tutorial.TUTORIAL_STEPS.findIndex(s => s.id === stepId);
}

/** 课表全表（给「请教」清单 / 文档 / 验证器用，不落盘） */
function timetable() {
  const out = [];
  for (let i = 0; i < CYCLE_LEN; i++) {
    out.push({
      idx: i,
      cycleDay: Math.floor(i / SLOTS.length),
      slot: SLOTS[i % SLOTS.length],
      stepId: tutorial.TUTORIAL_STEPS[i] ? tutorial.TUTORIAL_STEPS[i].id : null,
      title: tutorial.TUTORIAL_STEPS[i] ? tutorial.TUTORIAL_STEPS[i].title : null
    });
  }
  return out;
}

// —— 文案（都从"他此刻在干什么"这一件事出发，不报钟点、不报还剩几分钟）——

/** 课名 = 引导步的标题去掉"第 N 步："前缀（玩家听的是课名，不是编号） */
function stepTitle(step) {
  return String(step && step.title || '').replace(/^第[一二三四五六七八九十百零〇\d]+步[：:]\s*/, '');
}

/** `观察` 里补的那一句：他在讲什么 / 他要等到什么时候才讲 */
function describeNear(now = Date.now()) {
  const l = lessonAt(now);
  if (l) {
    return `长者就着地上的一层浮土，正讲到「${stepTitle(l.step)}」——火塘边坐着听他讲的人。`
      + '要接上这一节，走到他跟前敲「听课」。';
  }
  const nx = nextLesson(now);
  if (!nx) return '长者靠着石壁闭着眼，手里还攥着那块磨得发亮的石片——这一阵他不讲什么。';
  return `长者靠着石壁闭着眼，手里还攥着那块石片——他要等${nx.slot.word}，才讲下一节「${stepTitle(nx.step)}」。`;
}

/** `请教` 不带宾语时，清单最前面那两行（先给"课"，再给"单教"） */
function scheduleLines(now = Date.now()) {
  const l = lessonAt(now);
  const nx = nextLesson(now);
  const lines = [];
  if (l) {
    lines.push(`眼下课堂上讲的：${stepTitle(l.step)}。要听，敲「听课」。`);
  } else if (nx) {
    lines.push(`这会儿他没开讲。下一节是「${stepTitle(nx.step)}」，${nx.slot.word}才开口——等得起就守着。`);
  }
  lines.push('课堂是照着日头和火塘排的，一轮三日：讲过的要等这一轮转回来才再讲一遍。');
  return lines;
}

/** 某一节是否"此刻正在讲"这个引导步（供「听课」判"讲的就是这一门"） */
function isTeaching(stepId, now = Date.now()) {
  const l = lessonAt(now);
  return !!(l && l.step && l.step.id === stepId);
}

module.exports = {
  SLOTS, CYCLE_DAYS, CYCLE_LEN,
  dayNo, cycleDayOf, slotAt, lessonAt, nextLesson, timetable,
  stepIndexOf, describeNear, scheduleLines, isTeaching, stepTitle
};
