'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

const tut = require('../tutorial');

// ============ 基础不变量 ============
let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail || ''}`); }
}

console.log('========== tutorial + 神经元集成验证 (v0.7.17 · 13 步) ==========\n');
//   13 步 = 基础十步 + know_home（QQ-14，认清家的位置）+ first_meat（QQ-1，引导→狩猎之桥）+ pit_survey（QQ-6，引导→陷阱之桥）。
//   know_home 插入在第 2 位：之前没有教玩家"家在哪、怎么回家"，新玩家探索后会卡死。
//   first_meat / pit_survey 都刻意**不挂 neuronTrigger**，理由见 tutorial.js 注释与下方 [1b] 映射断言。

console.log('[1] TUTORIAL_STEPS 已扩到 13 步（不可跳过，纯系统引导）');
check('13 步', tut.TUTORIAL_STEPS.length === 13, `实际 ${tut.TUTORIAL_STEPS.length}`);
const expectedIds = ['observe', 'know_home', 'survey', 'track', 'lookout', 'find_water', 'self_state', 'find_food', 'make_fire', 'hosting_intro', 'carry_water', 'first_meat', 'pit_survey'];
check('步骤 id 正确', expectedIds.every((id, i) => tut.TUTORIAL_STEPS[i].id === id),
  `实际 [${tut.TUTORIAL_STEPS.map(s => s.id).join(', ')}]`);

console.log('\n[1b] neuronTrigger 分布（前 5 步纯指令，中段 4 个神经元辅助，末步纯指令）');
// know_home 插入后：前 5 步（observe/know_home/survey/track/lookout）纯指令
check('前 5 步无 neuronTrigger（观察/认清家/踏勘/兽迹/瞭望）',
  tut.TUTORIAL_STEPS.slice(0, 5).every(s => s.neuronTrigger === null));
check('find_water → water_seeker', tut.TUTORIAL_STEPS[5].neuronTrigger === 'water_seeker');
check('find_food → food_gather', tut.TUTORIAL_STEPS[7].neuronTrigger === 'food_gather');
check('make_fire → player_warmth', tut.TUTORIAL_STEPS[8].neuronTrigger === 'player_warmth');
check('hosting_intro → player_sleep', tut.TUTORIAL_STEPS[9].neuronTrigger === 'player_sleep');
check('carry_water 无 neuronTrigger', tut.TUTORIAL_STEPS[10].neuronTrigger === null);
check('first_meat 无 neuronTrigger（挂了会顶掉 find_food 的 food_gather 映射）',
  tut.TUTORIAL_STEPS[11].neuronTrigger === null);
// 【QQ-6 第十三步】只指路，不送本事：grants 必须为 null，且触发词恰是两道选址令。
check('step13 pit_survey 无 neuronTrigger（同上：挂了会顶掉别人的映射）',
  tut.TUTORIAL_STEPS[12].neuronTrigger === null);
check('step13 pit_survey 无授予（只指路，手艺得自己动手做成）',
  tut.grantForStep('pit_survey') === null);
check('step13 触发词 = 两道选址令（踏勘挖坑地 / 看坡设阱）',
  JSON.stringify(tut.TUTORIAL_STEPS[12].triggers) === JSON.stringify(['踏勘挖坑地', '看坡设阱']),
  JSON.stringify(tut.TUTORIAL_STEPS[12].triggers));
// ★ 这条是上面那条断言的**兑现**：映射必须仍指向 find_food（step8）。
//   若有人给 first_meat 挂了 food_gather，字典会被后写覆盖 ⇒ step8 的神经元提示静默失效，
//   而且**没有任何验证器会因此报警**——所以钉在这里。
check('NEURON_TO_STEP.food_gather 仍指向 find_food（step8），没被末步顶掉',
  tut.TUTORIAL_STEPS[7].id === 'find_food');

console.log('\n[1c] 授予（grants）分布：观察类 5 项 + 辨食（food_safety） + 托管（steward） + 末步工艺；状态/火/know_home 不授予');
check('step1 observe → skill:observe', tut.grantForStep('observe') && tut.grantForStep('observe').type === 'skill' && tut.grantForStep('observe').key === 'observe');
check('step2 know_home → 无授予', tut.grantForStep('know_home') === null);
check('step3 survey → skill:survey', tut.grantForStep('survey').key === 'survey');
check('step4 track → skill:track', tut.grantForStep('track').key === 'track');
check('step5 lookout → skill:lookout', tut.grantForStep('lookout').key === 'lookout');
check('step6 find_water → skill:findwater', tut.grantForStep('find_water').key === 'findwater');
check('step7 self_state → 无授予', tut.grantForStep('self_state') === null);
check('step8 find_food → skill:food_safety（辨食：认得出坏没坏要教，吃的动作不教）',
  tut.grantForStep('find_food') && tut.grantForStep('find_food').type === 'skill'
  && tut.grantForStep('find_food').key === 'food_safety');
check('step9 make_fire → 无授予', tut.grantForStep('make_fire') === null);
check('step10 hosting_intro → skill:steward（托管保护网由引导授予，缺了会饿死老档）',
  tut.grantForStep('hosting_intro') && tut.grantForStep('hosting_intro').type === 'skill'
  && tut.grantForStep('hosting_intro').key === 'steward');
check('step11 carry_water → craft:water_skin（搬运水工具要别人教）',
  tut.grantForStep('carry_water') && tut.grantForStep('carry_water').type === 'craft' && tut.grantForStep('carry_water').key === 'water_skin');
// step12 first_meat / step13 pit_survey —— 无授予，已在 [1b] 钉

console.log('\n[2] initTutorial() 初始化正确');
const t = tut.initTutorial();
check('started=true', t.started === true);
check('currentStep=0', t.currentStep === 0);
check('completedSteps=[]', t.completedSteps.length === 0);
check('finished=false', t.finished === false);
check('neuronHintsShown={}', Object.keys(t.neuronHintsShown).length === 0);

console.log('\n[3] onCommand() 指令触发 — 线性推进 1→2→…→13（不可跳过）');
const t2 = tut.initTutorial();
let r;
r = tut.onCommand(t2, '观察');         check('step1 "观察" → 推进', r.advanced === true && t2.currentStep === 1);
r = tut.onCommand(t2, '观察');         check('重复指令不推进', r.advanced === false && t2.currentStep === 1);
r = tut.onCommand(t2, '查看地图');      check('step2 "查看地图" → 推进（know_home）', r.advanced === true && t2.currentStep === 2);
r = tut.onCommand(t2, '踏勘');         check('step3 "踏勘" → 推进', r.advanced === true && t2.currentStep === 3);
r = tut.onCommand(t2, '观察兽迹');      check('step4 "观察兽迹" → 推进', r.advanced === true && t2.currentStep === 4);
r = tut.onCommand(t2, '瞭望');         check('step5 "瞭望" → 推进', r.advanced === true && t2.currentStep === 5);
r = tut.onCommand(t2, '找泉眼');       check('step6 "找泉眼" → 推进', r.advanced === true && t2.currentStep === 6);
r = tut.onCommand(t2, '生命状态');      check('step7 "生命状态" → 推进', r.advanced === true && t2.currentStep === 7);
r = tut.onCommand(t2, '采集浆果');      check('step8 "采集浆果" → 推进', r.advanced === true && t2.currentStep === 8);
r = tut.onCommand(t2, '点火');         check('step9 "点火" → 推进', r.advanced === true && t2.currentStep === 9);
r = tut.onCommand(t2, '托管');         check('step10 "托管" → 推进', r.advanced === true && t2.currentStep === 10);
r = tut.onCommand(t2, '明白了');       check('step11 "明白了" → 推进', r.advanced === true && t2.currentStep === 11);
r = tut.onCommand(t2, '搜索 收着');     check('step12 "搜索 收着" → 推进到末步前', r.advanced === true && t2.currentStep === 12 && t2.finished === false);
r = tut.onCommand(t2, '踏勘挖坑地');    check('step13 "踏勘挖坑地" → finished（引导末梢接到陷阱施工）', r.advanced === true && t2.finished === true);
check('完成后 onCommand 返回 advanced=false', tut.onCommand(t2, '观察').advanced === false);

console.log('\n[4] onNeuronFiring() 神经元辅助触发 — 第一次 firing 推 hint，第二次完成');
const t3 = tut.initTutorial();
// step0 是 observe（纯指令，无 neuronTrigger）→ 任何 neuron firing 都不推
let nr = tut.onNeuronFiring(t3, 'water_seeker');
check('step0 时 water_seeker firing → 不推 hint', nr.hintText === null);

// 推进到 step6（find_water, neuronTrigger=water_seeker）：观察→查看地图→踏勘→观察兽迹→瞭望 各一次
tut.onCommand(t3, '观察');
tut.onCommand(t3, '查看地图');
tut.onCommand(t3, '踏勘');
tut.onCommand(t3, '观察兽迹');
tut.onCommand(t3, '瞭望');
check('现在 currentStep=find_water(=5)', t3.currentStep === 5);

// 第一次 water_seeker firing → 推 hint，不算完成
nr = tut.onNeuronFiring(t3, 'water_seeker');
check('第一次 water_seeker firing → 有 hint', nr.hintText !== null && nr.completedStep === false);
check('neuronHintsShown.water_seeker=true', t3.neuronHintsShown.water_seeker === true);

// 第二次 water_seeker firing → hint 已推过 → 算完成
nr = tut.onNeuronFiring(t3, 'water_seeker');
check('第二次 water_seeker firing → completedStep=true', nr.completedStep === true && t3.currentStep === 6);
check('completedSteps 有 find_water', t3.completedSteps.includes('find_water'));

console.log('\n[5] onNeuronFiring() — 非当前 step 的 neuron firing 不触发');
const t4 = tut.initTutorial();
tut.onCommand(t4, '观察');       // step=1 (know_home)
tut.onCommand(t4, '查看地图');   // step=2 (survey)
// 当前 step 是 survey（无 neuronTrigger），此时 food_gather firing 不推
nr = tut.onNeuronFiring(t4, 'food_gather');
check('非当前 step 的 neuron → 不推 hint', nr.hintText === null);

console.log('\n[6] getCurrentStep() — 完成后返回 null');
const t5 = tut.initTutorial();
check('初始有 step', tut.getCurrentStep(t5) !== null);
t5.finished = true;
check('finished 后返回 null', tut.getCurrentStep(t5) === null);

console.log('\n[7] getAllSteps() — 返回 13 步元数据');
const all = tut.getAllSteps();
check('13 步', all.length === 13, `实际 ${all.length}`);
check('有 step 数字', all[0].step === 1 && all[12].step === 13,
  `首 ${all[0].step} / 末 ${all[all.length - 1].step}`);

// ============ 收尾 ============
console.log(`\n====== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : 'FAIL'} ======`);
if (fail > 0) process.exitCode = 1;
