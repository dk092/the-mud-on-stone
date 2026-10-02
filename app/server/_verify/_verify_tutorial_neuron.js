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
  if (cond) { pass++; console.log(`  OK ${label}`); }
  else { fail++; console.log(`  FAIL ${label}  ${detail || ''}`); }
}

console.log('========== tutorial v4 + 神经元集成验证 (14 步) ==========\n');
// v4 变更：
//   - 新增 gather_wood（捡枯枝）+ find_food 提前到归家路上 → 路上 9 步，家园 5 步。
//   - carry_water CRAFTS 不再授予（循环依赖：需生皮，但引导没教过大型狩猎）→
//     改为 filter_water（教装水，行囊天生就是皮囊）。
//   - first_meat / pit_survey 仍刻意不挂 neuronTrigger（怕顶掉 food_gather 映射）。

console.log('[1] TUTORIAL_STEPS = 14 步');
check('14 步', tut.TUTORIAL_STEPS.length === 14, `实际 ${tut.TUTORIAL_STEPS.length}`);
const expectedIds = [
  'observe', 'know_home', 'survey', 'track', 'gather_wood',
  'find_food', 'lookout', 'find_water', 'self_state',
  'make_fire', 'filter_water', 'hosting_intro',
  'first_meat', 'pit_survey'
];
check('步骤 id 正确', expectedIds.every((id, i) => tut.TUTORIAL_STEPS[i].id === id),
  `实际 [${tut.TUTORIAL_STEPS.map(s => s.id).join(', ')}]`);

console.log('\n[1b] neuronTrigger 分布');
check('step1-5 无 neuronTrigger',
  tut.TUTORIAL_STEPS.slice(0, 5).every(s => s.neuronTrigger === null));
check('step6 find_food → food_gather', tut.TUTORIAL_STEPS[5].neuronTrigger === 'food_gather');
check('step7 lookout 无 neuronTrigger', tut.TUTORIAL_STEPS[6].neuronTrigger === null);
check('step8 find_water → water_seeker', tut.TUTORIAL_STEPS[7].neuronTrigger === 'water_seeker');
check('step9 self_state 无 neuronTrigger', tut.TUTORIAL_STEPS[8].neuronTrigger === null);
check('step10 make_fire → player_warmth', tut.TUTORIAL_STEPS[9].neuronTrigger === 'player_warmth');
check('step11 filter_water 无 neuronTrigger', tut.TUTORIAL_STEPS[10].neuronTrigger === null);
check('step12 hosting_intro → player_sleep', tut.TUTORIAL_STEPS[11].neuronTrigger === 'player_sleep');
check('step13 first_meat 无 neuronTrigger（怕顶掉 food_gather）',
  tut.TUTORIAL_STEPS[12].neuronTrigger === null);
check('step14 pit_survey 无 neuronTrigger', tut.TUTORIAL_STEPS[13].neuronTrigger === null);
check('step14 pit_survey 无授予', tut.grantForStep('pit_survey') === null);
check('step14 触发词 = 两道选址令',
  JSON.stringify(tut.TUTORIAL_STEPS[13].triggers) === JSON.stringify(['踏勘挖坑地', '看坡设阱']),
  JSON.stringify(tut.TUTORIAL_STEPS[13].triggers));
check('NEURON_TO_STEP.food_gather 仍指向 find_food',
  tut.NEURON_TO_STEP.food_gather === 'find_food' && tut.TUTORIAL_STEPS[5].id === 'find_food');

console.log('\n[1c] 授予（grants）分布');
check('step1 observe → skill:observe', tut.grantForStep('observe') && tut.grantForStep('observe').type === 'skill' && tut.grantForStep('observe').key === 'observe');
check('step2 know_home → 无授予', tut.grantForStep('know_home') === null);
check('step3 survey → skill:survey', tut.grantForStep('survey').key === 'survey');
check('step4 track → skill:track', tut.grantForStep('track').key === 'track');
check('step5 gather_wood → 无授予', tut.grantForStep('gather_wood') === null);
check('step6 find_food → skill:food_safety', tut.grantForStep('find_food') && tut.grantForStep('find_food').type === 'skill' && tut.grantForStep('find_food').key === 'food_safety');
check('step7 lookout → skill:lookout', tut.grantForStep('lookout').key === 'lookout');
check('step8 find_water → skill:findwater', tut.grantForStep('find_water').key === 'findwater');
check('step9 self_state → 无授予', tut.grantForStep('self_state') === null);
check('step10 make_fire → 无授予', tut.grantForStep('make_fire') === null);
check('step11 filter_water → 无授予（教用不教做）', tut.grantForStep('filter_water') === null);
check('step12 hosting_intro → skill:steward', tut.grantForStep('hosting_intro') && tut.grantForStep('hosting_intro').type === 'skill' && tut.grantForStep('hosting_intro').key === 'steward');
check('v4 确认：carry_water 步骤已移除', tut.getStepById('carry_water') === null);
check('step13 first_meat → craft:water_skin（v4：狩猎指向步授皮囊知识，材料后到手）',
  tut.grantForStep('first_meat') && tut.grantForStep('first_meat').type === 'craft' && tut.grantForStep('first_meat').key === 'water_skin');
check('step14 pit_survey 无授予', tut.grantForStep('pit_survey') === null);

console.log('\n[2] initTutorial() 初始化正确');
const t = tut.initTutorial();
check('started=true', t.started === true);
check('currentStep=0', t.currentStep === 0);
check('completedSteps=[]', t.completedSteps.length === 0);
check('finished=false', t.finished === false);
check('neuronHintsShown={}', Object.keys(t.neuronHintsShown).length === 0);

console.log('\n[3] onCommand() 线性推进 1→2→…→14（不可跳过）');
const t2 = tut.initTutorial();
let r;
r = tut.onCommand(t2, '观察');             check('step1 "观察" → 推进', r.advanced === true && t2.currentStep === 1);
r = tut.onCommand(t2, '观察');             check('重复指令不推进', r.advanced === false && t2.currentStep === 1);
r = tut.onCommand(t2, '查看地图');          check('step2 "查看地图" → 推进', r.advanced === true && t2.currentStep === 2);
r = tut.onCommand(t2, '踏勘');             check('step3 "踏勘" → 推进', r.advanced === true && t2.currentStep === 3);
r = tut.onCommand(t2, '观察兽迹');          check('step4 "观察兽迹" → 推进', r.advanced === true && t2.currentStep === 4);
r = tut.onCommand(t2, '捡枯枝');           check('step5 "捡枯枝" → 推进（gather_wood）', r.advanced === true && t2.currentStep === 5);
r = tut.onCommand(t2, '采集浆果');          check('step6 "采集浆果" → 推进（find_food 提前）', r.advanced === true && t2.currentStep === 6);
r = tut.onCommand(t2, '瞭望');             check('step7 "瞭望" → 推进', r.advanced === true && t2.currentStep === 7);
r = tut.onCommand(t2, '找泉眼');           check('step8 "找泉眼" → 推进', r.advanced === true && t2.currentStep === 8);
r = tut.onCommand(t2, '生命状态');          check('step9 "生命状态" → 推进', r.advanced === true && t2.currentStep === 9);
r = tut.onCommand(t2, '点火');             check('step10 "点火" → 推进（用路上捡的枯枝）', r.advanced === true && t2.currentStep === 10);
r = tut.onCommand(t2, '过滤储备清水');       check('step11 "过滤储备清水" → 推进（filter_water）', r.advanced === true && t2.currentStep === 11);
r = tut.onCommand(t2, '托管');             check('step12 "托管" → 推进', r.advanced === true && t2.currentStep === 12);
r = tut.onCommand(t2, '搜索 收着');         check('step13 "搜索 收着" → 推进到末步前', r.advanced === true && t2.currentStep === 13 && t2.finished === false);
r = tut.onCommand(t2, '踏勘挖坑地');        check('step14 "踏勘挖坑地" → finished', r.advanced === true && t2.finished === true);
check('完成后 onCommand 返回 advanced=false', tut.onCommand(t2, '观察').advanced === false);

console.log('\n[4] onNeuronFiring() 神经元辅助触发');
const t3 = tut.initTutorial();
let nr = tut.onNeuronFiring(t3, 'water_seeker');
check('step0 时 water_seeker firing → 不推 hint', nr.hintText === null);
tut.onCommand(t3, '观察');
tut.onCommand(t3, '查看地图');
tut.onCommand(t3, '踏勘');
tut.onCommand(t3, '观察兽迹');
tut.onCommand(t3, '捡枯枝');
tut.onCommand(t3, '采集浆果');
tut.onCommand(t3, '瞭望');
check('现在 currentStep=find_water(=7)', t3.currentStep === 7);
nr = tut.onNeuronFiring(t3, 'water_seeker');
check('第一次 water_seeker firing → 有 hint', nr.hintText !== null && nr.completedStep === false);
nr = tut.onNeuronFiring(t3, 'water_seeker');
check('第二次 → completedStep=true', nr.completedStep === true && t3.currentStep === 8);
check('completedSteps 有 find_water', t3.completedSteps.includes('find_water'));
check('NEURON_TO_STEP.food_gather → find_food', tut.NEURON_TO_STEP.food_gather === 'find_food');

console.log('\n[5] 非当前 step 的 neuron firing 不触发');
const t4 = tut.initTutorial();
tut.onCommand(t4, '观察');
tut.onCommand(t4, '查看地图');
nr = tut.onNeuronFiring(t4, 'food_gather');
check('非当前 step → 不推 hint', nr.hintText === null);

console.log('\n[6] getCurrentStep() 完成后返回 null');
const t5 = tut.initTutorial();
check('初始有 step', tut.getCurrentStep(t5) !== null);
t5.finished = true;
check('finished 后返回 null', tut.getCurrentStep(t5) === null);

console.log('\n[7] getAllSteps() 返回 14 步元数据');
const all = tut.getAllSteps();
check('14 步', all.length === 14, `实际 ${all.length}`);
check('首末 step 数字正确', all[0].step === 1 && all[13].step === 14);

console.log(`\n====== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? 'ALL OK' : 'FAIL'} ======`);
if (fail > 0) process.exitCode = 1;
