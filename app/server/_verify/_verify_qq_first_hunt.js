'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vfs = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vfs.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-qq-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vfs.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

// ============================================================================
// _verify_qq_first_hunt.js —— QQ 阶段契约（QQ-1 / QQ-2）· 2026-09-26
//
// QQ 阶段 Defined by 作者 2026-09-26：以"原始人第一次登录 → 第一次狩猎猛犸象"为纵切线。
// 本验证器钉住这条弧最前面那一段的契约——**引导结束时，玩家知道下一步往哪儿走吗**。
//
// 背景（取证见 `tools/qq_first_hunt_path.js`）：
//   引导原本 10 步，触发词只有 观察/踏勘/观察兽迹/瞭望/找水/状态/采集浆果/点火/托管/明白，
//   **没有任何一步指向狩猎**；而末步 carry_water 的文案自己要求"等你打到猎物、得了生皮"。
//   走完十步的新手里有一点果子、一堆火、一个皮囊做法，不知道下一步该往哪儿走。
//
// 验收分四组：
//   ① 引导末段结构（有桥、不卡死、教学要点在提示里）
//   ② 行为契约（默认「搜索」吃肉 vs 「搜索 收着」存肉 —— 提示教的必须是真的）
//   ③ 可发现性契约（链路上的工艺在 HELP_TEXT 里有条目）
//   ④ 文案纪律（零裸数）
// ============================================================================

// —— ★ 消除假红（2026-09-26）：`world.searchBush` 本来就带**扑空随机**
//     （`Math.random()`：约四成翻空）。本验证器要断言的是"收着 ⇒ 皮囊里有肉"这条
//     **契约**，不是运气 —— 所以把随机源冻结在必中档（与 `_verify_hosted_forage.js`
//     同一处置：改测试隔离，不动游戏逻辑）。
//   注意：`Math.random()` 填 0.5 ⇒ searchBush 走"刨出肥獾"分支（roll<0.6），必得肉。
Math.random = () => 0.5;

const tut = require('../tutorial');
const world = require('../world');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ::  ' + extra : '')); }
}

const STEPS = tut.TUTORIAL_STEPS;
const LAST = STEPS[STEPS.length - 1];
const FIRST_MEAT = STEPS.find(s => s.id === 'first_meat');

console.log('========== QQ 阶段契约：第一次登录 → 第一次得手 ==========\n');

// ============ ① 引导末段结构 ============
console.log('--- ① 引导末段结构：有桥、不卡死 ---');
ok('引导有「first_meat」这一步', !!FIRST_MEAT, '实际末步 id=' + LAST.id);
// 【QQ-6 订正】「first_meat」不再**是**最后一步 —— 它现在是「引导 → 挖坑链」这条桥的前座，
//   后面还接了「pit_survey」（QQ-6，把引导末梢指向陷阱施工）。
//   ⇒ 断言改成两条：① first_meat 的下游必须是 pit_survey（桥通到挖坑链，没断在半路）；
//                   ② 真正的末步是 pit_survey（完成即结束引导）。
const AFTER_MEAT = STEPS[STEPS.indexOf(FIRST_MEAT) + 1];
ok('「first_meat」之后接着「pit_survey」（桥通到挖坑链，没断在半路）',
  !!AFTER_MEAT && AFTER_MEAT.id === 'pit_survey', '实际下一步=' + (AFTER_MEAT && AFTER_MEAT.id));
ok('末步是「pit_survey」（完成即结束引导）', LAST && LAST.id === 'pit_survey', '实际末步=' + (LAST && LAST.id));
// ★ 泛型不变量：每一步的 step 号必须与下标一致（原来只查末步，中间插一步就会漏）
ok('每一步的 step 号与下标一致（step 序号不许漂）',
  STEPS.every((s, i) => s.step === i + 1),
  STEPS.map((s, i) => (s.step === i + 1 ? null : `${s.id}:step${s.step}≠${i + 1}`)).filter(Boolean).join(' '));

// ⛔ 卡死风险：引导不可跳过 ⇒ 只认「搜索 收着」会把打「搜索」的人永远关在新手期。
ok('「first_meat」认默认「搜索」（只认收着版会把人卡死在末步）',
  Array.isArray(FIRST_MEAT.triggers) && FIRST_MEAT.triggers.includes('搜索'),
  JSON.stringify(FIRST_MEAT.triggers));

// ⛔ "写了没接线"同族缺陷：NEURON_TO_STEP 是「一个 kind → 一个 step」字典，后写覆盖先写。
//    给末步挂 food_gather 会顶掉 step7(find_food) 的映射 ⇒ step7 神经元提示静默失效。
ok('「first_meat」无 neuronTrigger（挂了会顶掉 find_food 的 food_gather 映射）',
  FIRST_MEAT.neuronTrigger === null || FIRST_MEAT.neuronTrigger === undefined,
  '实际=' + String(FIRST_MEAT.neuronTrigger));
ok('step8(find_food) 仍持有 food_gather 映射（末步没顶掉它）',
  STEPS[7].id === 'find_food' && STEPS[7].neuronTrigger === 'food_gather');

// 教学要点必须在**提示**里（提示在玩家动手之前给），不在回报里（动手之后才给）。
const HINT_AND_REWARD = FIRST_MEAT.hint + '\n' + FIRST_MEAT.rewardText;
ok('提示里就讲了「别当场吃，要收着」（教学要点前置于动手）',
  /收着|收起来|带着|存/.test(FIRST_MEAT.hint), FIRST_MEAT.hint.slice(0, 40));
ok('提示里讲了「得见血 / 光靠野果撑不久」（把生存需求推到"要吃肉"）',
  /血|野果/.test(FIRST_MEAT.hint));
ok('提示里预期了扑空（避免新手翻两次就以为荒原是空的）',
  /扑空|多翻|几处/.test(FIRST_MEAT.hint));

// ============ ② 行为契约：提示教的必须是真的 ============
console.log('\n--- ② 行为契约：默认搜索吃掉 vs 收着存下 ---');
world.init();
const rEnter = world.enterWorld({ emit() {} }, { name: 'qq', role: 'member' });
const pid = rEnter.player.id;
const P = () => world.state.players.get(pid);

function standNear(subtype, skip = 0) {
  const all = (world.state.resources || []).filter(r => r.subtype === subtype);
  const res = all[Math.min(skip, all.length - 1)];
  if (!res) return null;
  P().x = (res.x || 0) + 8;
  P().y = (res.y || 0) + 8;
  return res;
}
const bagMeat = () => (P().inventory || []).some(i => i && i.type === 'food');

// 取两处不同的灌木（同一丛有翻动冷却）
standNear('bush', 0);
const rPlain = world.searchBush(pid);
const plainLeftNothing = rPlain && rPlain.ok ? !bagMeat() : true;
ok('默认「搜索」不往皮囊里留肉（肉当场下肚）', plainLeftNothing);

// 换一处灌木再搜一次（收着版）
standNear('bush', 1);
const rCarry = world.searchBush(pid, { carry: true });
ok('「搜索 收着」能把肉收进皮囊', rCarry && rCarry.ok && bagMeat(),
  JSON.stringify(rCarry && rCarry.error));
ok('（前提核实）收着版确实放了个 type=food 的条目',
  (P().inventory || []).some(i => i && i.type === 'food'));

// 有了肉，搓皮绳才成立——这正是提示要教的那件事。
const rRope = world.twistRope(pid);
ok('有肉 ⇒ 搓皮绳成立（提示教的链路是通的）', rRope && rRope.ok, rRope && rRope.error);

// ============ ③ 可发现性契约 ============
console.log('\n--- ③ 可发现性：链路上的工艺在《帮助》里有条目 ---');
// ⚠️ `world.HELP_TEXT` 是**已拼好的字符串**（不是数组）—— 别按数组用。
const HELP = String(world.HELP_TEXT || '');
for (const kw of ['搓皮绳', '制作石矛', '制作石斧']) {
  ok(`HELP_TEXT 里有「${kw}」`, HELP.includes(kw));
}
ok('HELP_TEXT 里有「搜索」（得肉这条口子可被查到）', HELP.includes('搜索'));
// 石矛需要石斧（requiresAxe：先有石斧才削得动直木）——这条依赖帮助里得说清，
//   否则新手采够了料也会在开工那一步被拒，不知道差在哪。
ok('HELP_TEXT 交代了石矛与石斧的关系（requiresAxe 的可发现性）',
  /石斧/.test(HELP) && /石矛/.test(HELP));

// ============ ④ 文案纪律 ============
console.log('\n--- ④ 文案纪律：零裸数 ---');
// 铁律 1：玩家可见文本不得出现阿拉伯数字。引导文案是玩家最先读到的东西。
const digitHits = [];
for (const s of STEPS) {
  for (const field of ['title', 'hint']) {
    if (/\d/.test(String(s[field] || ''))) digitHits.push(`${s.id}.${field}`);
  }
  if (typeof s.rewardText === 'string' && /\d/.test(s.rewardText)) digitHits.push(`${s.id}.rewardText`);
}
ok('全部引导文案（title/hint/字符串 rewardText）不含阿拉伯数字', digitHits.length === 0, digitHits.join(','));

// 完整推进：两条路都要能走到引导结束（不卡死）
console.log('\n--- ⑤ 完整推进：两条路都要能出师 ---');
const cmds11 = ['观察', '查看地图', '踏勘', '观察兽迹', '瞭望', '找泉眼', '生命状态', '采集浆果', '点火', '托管', '明白了'];
// 【QQ-6 订正】引导已不是 11 步：第 11 步（得一份肉）之后还有第 12 步 `pit_survey`（踏勘挖坑地）。
//   ⇒ 「出师」不再由第 11 步决定。旧断言按「末步 = 第 11 步、敲完即 finished」写，QQ-6 之后失效。
//   现在分两拍断言：第 11 步推进到第 12 步且未结束；做到第 12 步才 finished。
for (const [label, last] of [['「搜索 收着」收着存下', '搜索 收着'], ['「搜索」当场吃掉', '搜索']]) {
  const t = tut.initTutorial();
  let stuck = null;
  for (const c of cmds11) tut.onCommand(t, c);
  const r = tut.onCommand(t, last);
  // ★ 判据落在**当前步的 id** 上，不落在 currentStep 这个数字上（数字会随步数增删漂）
  const atNext = tut.getCurrentStep(t);
  if (!r.advanced || t.finished || !atNext || atNext.id !== 'pit_survey') {
    stuck = `finished=${t.finished} 当前步=${atNext ? atNext.id : 'null'}（应停在第 12 步 pit_survey，等「踏勘挖坑地」）`;
  }
  ok(`第 11 步敲「${last}」（${label}）→ 推进到第 12 步且未结束`, !stuck, stuck || '');
  if (stuck) continue;
  const r2 = tut.onCommand(t, '踏勘挖坑地');
  const stuck2 = (!r2.advanced || !t.finished)
    ? `currentStep=${t.currentStep} finished=${t.finished}` : '';
  ok(`接着做到第 12 步（踏勘挖坑地）→ 引导正常结束`, !stuck2, stuck2 || '');
  if (r2.advanced && typeof r2.rewardText === 'string' && r2.rewardText.trim()) {
    ok(`  └ 有回报文案（${label}）`, true);
  }
}

console.log(`\n====== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : 'FAIL'} ======`);
if (fail > 0) process.exitCode = 1;
