'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const SANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-season-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vf.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ======================================================================
// _verify_season_narrative.js —— 换季 notice 运行时 + 叙事模板库零裸数验证
// ----------------------------------------------------------------------
// 覆盖：
//   1. 季节边界检测：冬→春/春→夏/夏→秋/秋→冬 各触发一条 season_notice；
//   2. 节流：首 tick 锚定基线不发；同季节内反复 tick 不重复发；
//   3. 文案零裸数：season_notice 文本 /[0-9]/ 不命中（铁律 1）；
//   4. 模板库全量零裸数：SEASON_TEMPLATES 4 方向×3 档 + EVENT_TEMPLATES 6 类；
//   5. tierFromShift 档界正确；pickSeasonText 按方向返回非空文案。
// ======================================================================

const world = require('../world');
const {
  SEASON_TEMPLATES, EVENT_TEMPLATES,
  tierFromShift, pickSeasonText,
} = require('../seasonNarrative');
world.init();

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail ? '  :: ' + detail : ''}`); }
}

// JS Date 月从 0 起，fauna.seasonOf 内 +1：春3-5/夏6-8/秋9-10/冬11-2
const WINTER = new Date(2026, 0, 15, 12, 0, 0).getTime();    // 1月 → winter
const SPRING = new Date(2026, 3, 15, 12, 0, 0).getTime();    // 4月 → spring
const SUMMER = new Date(2026, 6, 15, 12, 0, 0).getTime();    // 7月 → summer
const AUTUMN = new Date(2026, 9, 15, 12, 0, 0).getTime();    // 10月 → autumn
const NEXT_WINTER = new Date(2026, 11, 15, 12, 0, 0).getTime(); // 12月 → winter

/** 跑一次 tickDecay，捞出其中的 season_notice 事件 */
function tickSeasonNotices(nowMs) {
  const evs = world.tickDecay(nowMs) || [];
  return evs.filter(e => e && e.kind === 'season_notice');
}

console.log('\n====== 换季 notice 运行时验证 ======');

// ---------- 1. 季节边界触发 + 节流 ----------
console.log('\n[1] 季节边界触发与节流');
{
  // 首 tick（冬季）：锚定基线，不发 notice
  let notices = tickSeasonNotices(WINTER);
  check('首 tick 锚定冬季基线，不发 season_notice', notices.length === 0,
    `got ${notices.length}`);

  // 冬→春
  notices = tickSeasonNotices(SPRING);
  check('冬→春 触发一条 season_notice', notices.length === 1, `got ${notices.length}`);
  check('  文案为冬季->春季方向', notices[0] && notices[0].transition === 'winter->spring',
    notices[0] && notices[0].transition);
  check('  标记 global:true 供广播', notices[0] && notices[0].global === true);

  // 同季节内反复 tick：不重复发
  tickSeasonNotices(SPRING + 3600_000);
  tickSeasonNotices(SPRING + 2 * 3600_000);
  notices = tickSeasonNotices(SPRING + 3 * 3600_000);
  check('同季节内反复 tick 不重复发', notices.length === 0, `got ${notices.length}`);

  // 春→夏
  notices = tickSeasonNotices(SUMMER);
  check('春→夏 触发一条 season_notice', notices.length === 1 && notices[0].transition === 'spring->summer',
    notices[0] && notices[0].transition);

  // 夏→秋
  notices = tickSeasonNotices(AUTUMN);
  check('夏→秋 触发一条 season_notice', notices.length === 1 && notices[0].transition === 'summer->autumn',
    notices[0] && notices[0].transition);

  // 秋→冬
  notices = tickSeasonNotices(NEXT_WINTER);
  check('秋→冬 触发一条 season_notice', notices.length === 1 && notices[0].transition === 'autumn->winter',
    notices[0] && notices[0].transition);
}

// ---------- 2. notice 文案零裸数 ----------
console.log('\n[2] 运行时 notice 文案零阿拉伯数字（铁律 1）');
{
  // 重新走一遍冬→春，拿到文案正文检查
  // （上一段已把季节推进到 winter，这里直接重放一次：先回春再切冬，取最新文案）
  tickSeasonNotices(SPRING);                 // winter->spring
  const notices = tickSeasonNotices(SUMMER); // spring->summer
  const txt = notices[0] && notices[0].notice;
  check('notice 文案非空', typeof txt === 'string' && txt.length > 0, txt);
  check('notice 文案无阿拉伯数字 /[0-9]/', txt && !/[0-9]/.test(txt), txt);
  console.log('  · 样例文案：' + txt);
}

// ---------- 3. 模板库全量零裸数 + 结构完整 ----------
console.log('\n[3] 叙事模板库全量零裸数');
{
  let total = 0, bad = [];
  for (const [dir, tiers] of Object.entries(SEASON_TEMPLATES)) {
    for (const tier of ['weak', 'medium', 'strong']) {
      const arr = tiers[tier];
      if (!Array.isArray(arr) || arr.length === 0) { bad.push(`${dir}/${tier}:缺档`); continue; }
      for (const t of arr) {
        total++;
        if (/[0-9]/.test(t)) bad.push(`${dir}/${tier}:${t}`);
      }
    }
  }
  for (const [kind, arr] of Object.entries(EVENT_TEMPLATES)) {
    if (!Array.isArray(arr) || arr.length < 3) bad.push(`event/${kind}:少于3条`);
    for (const t of arr) {
      total++;
      if (/[0-9]/.test(t)) bad.push(`event/${kind}:${t}`);
    }
  }
  check(`换季模板覆盖 4 方向×3 档`, Object.keys(SEASON_TEMPLATES).length === 4,
    Object.keys(SEASON_TEMPLATES).join(','));
  check(`生态事件模板覆盖 6 类`, Object.keys(EVENT_TEMPLATES).length === 6,
    Object.keys(EVENT_TEMPLATES).join(','));
  check(`全库 ${total} 条文案无阿拉伯数字`, bad.length === 0, bad.join(' ｜ '));
}

// ---------- 4. tierFromShift 档界 + pickSeasonText ----------
console.log('\n[4] 强度档映射与文案抽取');
{
  check('shift=0 → weak', tierFromShift(0) === 'weak');
  check('shift=0.2 → weak', tierFromShift(0.2) === 'weak');
  check('shift=0.5 → medium', tierFromShift(0.5) === 'medium');
  check('shift=0.8 → strong', tierFromShift(0.8) === 'strong');
  check('shift=1 → strong', tierFromShift(1) === 'strong');

  for (const dir of Object.keys(SEASON_TEMPLATES)) {
    const t = pickSeasonText(dir, 0.5);
    check(`pickSeasonText(${dir}) 返回非空文案`, typeof t === 'string' && t.length > 0, t);
  }
  check('pickSeasonText(未知方向) → null', pickSeasonText('foo->bar', 0.5) === null);
  check('pickEventText(breeding_season) 非空',
    typeof (require('../seasonNarrative').pickEventText('breeding_season')) === 'string');
}

// ---------- 总结 ----------
console.log(`\n========== 结果: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
