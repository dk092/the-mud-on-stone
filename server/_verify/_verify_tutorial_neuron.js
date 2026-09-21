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

console.log('========== tutorial + 神经元集成验证 ==========\n');

console.log('[1] TUTORIAL_STEPS 已从 3 步扩到 6 步');
check('6 步', tut.TUTORIAL_STEPS.length === 6, `实际 ${tut.TUTORIAL_STEPS.length}`);
const expectedIds = ['observe', 'self_state', 'find_water', 'find_food', 'make_fire', 'hosting_intro'];
check('步骤 id 正确', expectedIds.every((id, i) => tut.TUTORIAL_STEPS[i].id === id));
check('前 2 步无 neuronTrigger（纯指令）', tut.TUTORIAL_STEPS[0].neuronTrigger === null && tut.TUTORIAL_STEPS[1].neuronTrigger === null);
check('后 4 步有 neuronTrigger',
  tut.TUTORIAL_STEPS[2].neuronTrigger === 'water_seeker' &&
  tut.TUTORIAL_STEPS[3].neuronTrigger === 'food_gather' &&
  tut.TUTORIAL_STEPS[4].neuronTrigger === 'player_warmth' &&
  tut.TUTORIAL_STEPS[5].neuronTrigger === 'player_sleep');

console.log('\n[2] initTutorial() 初始化正确');
const t = tut.initTutorial();
check('started=true', t.started === true);
check('currentStep=0', t.currentStep === 0);
check('completedSteps=[]', t.completedSteps.length === 0);
check('finished=false', t.finished === false);
check('neuronHintsShown={}', Object.keys(t.neuronHintsShown).length === 0);

console.log('\n[3] onCommand() 指令触发 — 线性推进 1→2→3→4→5→6');
const t2 = tut.initTutorial();
let r;
r = tut.onCommand(t2, '观察');    check('step1 "观察" → 推进', r.advanced === true && t2.currentStep === 1);
r = tut.onCommand(t2, '观察');    check('重复指令不推进', r.advanced === false);
r = tut.onCommand(t2, '生命状态'); check('step2 "生命状态" → 推进', r.advanced === true && t2.currentStep === 2);
r = tut.onCommand(t2, '找泉眼');  check('step3 "找泉眼" → 推进', r.advanced === true && t2.currentStep === 3);
r = tut.onCommand(t2, '采集浆果'); check('step4 "采集浆果" → 推进', r.advanced === true && t2.currentStep === 4);
r = tut.onCommand(t2, '点火');    check('step5 "点火" → 推进', r.advanced === true && t2.currentStep === 5);
r = tut.onCommand(t2, '托管');    check('step6 "托管" → finished', r.advanced === true && t2.finished === true);
check('完成后 onCommand 返回 advanced=false', tut.onCommand(t2, '观察').advanced === false);

console.log('\n[4] onNeuronFiring() 神经元辅助触发 — 第一次 firing 推 hint');
const t3 = tut.initTutorial();
// step0 是 observe（纯指令，无 neuronTrigger）→ 任何 neuron firing 都不推
let nr = tut.onNeuronFiring(t3, 'water_seeker');
check('step0 时 water_seeker firing → 不推 hint', nr.hintText === null);

// 手动推进 step0（observe）
tut.onCommand(t3, '观察');  // step=1 (self_state)
tut.onCommand(t3, '生命状态');  // step=2 (find_water, neuronTrigger=water_seeker)
check('现在 currentStep=find_water', t3.currentStep === 2);

// 第一次 water_seeker firing → 推 hint，不算完成
nr = tut.onNeuronFiring(t3, 'water_seeker');
check('第一次 water_seeker firing → 有 hint', nr.hintText !== null && nr.completedStep === false);
check('neuronHintsShown.water_seeker=true', t3.neuronHintsShown.water_seeker === true);

// 第二次 water_seeker firing → hint 已推过 → 算完成
nr = tut.onNeuronFiring(t3, 'water_seeker');
check('第二次 water_seeker firing → completedStep=true', nr.completedStep === true && t3.currentStep === 3);
check('completedSteps 有 find_water', t3.completedSteps.includes('find_water'));

console.log('\n[5] onNeuronFiring() — 非当前 step 的 neuron firing 不触发');
const t4 = tut.initTutorial();
tut.onCommand(t4, '观察');  // step=1 (self_state)
// 当前 step 是 self_state（无 neuronTrigger），此时 food_gather firing 不推
nr = tut.onNeuronFiring(t4, 'food_gather');
check('非当前 step 的 neuron → 不推 hint', nr.hintText === null);

console.log('\n[6] getCurrentStep() — 完成后返回 null');
const t5 = tut.initTutorial();
check('初始有 step', tut.getCurrentStep(t5) !== null);
t5.finished = true;
check('finished 后返回 null', tut.getCurrentStep(t5) === null);

console.log('\n[7] getAllSteps() — 返回 6 步元数据');
const all = tut.getAllSteps();
check('6 步', all.length === 6);
check('有 step 数字', all[0].step === 1 && all[5].step === 6);

// ============ 收尾 ============
console.log(`\n====== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : 'FAIL'} ======`);
if (fail > 0) process.exitCode = 1;
