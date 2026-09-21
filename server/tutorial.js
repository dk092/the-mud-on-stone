// ============================================================
// 新手引导系统（神经元驱动版 v2）
// 6 步引导：观察 → 生命状态 → 找水 → 觅食 → 点火 → 托管入门
// 双轨触发：指令主动完成 + 神经元辅助触发（玩家拖太久时系统推引导）
// 目的：建立"指令→反馈"心智模型 + 让玩家在真实节奏里理解托管
// ============================================================

const TUTORIAL_STEPS = [
  {
    id: 'observe',
    step: 1,
    title: '第一步：看看四周',
    hint: '你刚踏上这片荒原——记住一件事：这里的日头、风、饥饿、疲惫，都按真实的节奏走。\n它不会等你准备好。先看看周围有什么。\n试着在下方输入框里敲入「观察」，然后按回车。',
    triggers: ['观察', '查看周围', 'look'],
    neuronTrigger: null,  // 观察是纯指令触发（没有对应神经元）
    rewardText: '很好——现在你知道了自己站在什么地方。这片荒原按着真实的节奏走，你得顺着它的节奏来。'
  },
  {
    id: 'self_state',
    step: 2,
    title: '第二步：看看自己',
    hint: '荒原苦寒，你得随时留意自己的状态。\n试试输入「生命状态」，看看你现在饿不饿、累不累。',
    triggers: ['生命状态', '状态'],
    neuronTrigger: null,  // 纯指令
    rewardText: '记住这些感觉——饿了要吃、渴了要喝、累了要歇。'
  },
  {
    id: 'find_water',
    step: 3,
    title: '第三步：找水喝',
    hint: '嘴唇有点干了吧？这是身体在提醒你。\n试试输入「找泉眼」，看看附近有没有能喝的水。',
    triggers: ['找泉眼', '找水', '喝水'],
    neuronTrigger: 'water_seeker',  // water_seeker 神经元首次 firing → 提示
    rewardText: '好——水是活下去的第一要务。记住：渴了找水，比什么都急。'
  },
  {
    id: 'find_food',
    step: 4,
    title: '第四步：找点吃的',
    hint: '肚子开始叫了。\n试试输入「采集浆果」，或者「查看附近食物」，看看附近有没有能吃的。',
    triggers: ['采集浆果', '查看附近食物', '采食物', '觅食'],
    neuronTrigger: 'food_gather',  // food_gather 神经元首次 firing → 提示
    rewardText: '好——饿着肚子走不远。果子、块根、偶尔能抓到的小动物，都能帮你撑过一天。'
  },
  {
    id: 'make_fire',
    step: 5,
    title: '第五步：点堆火',
    hint: '天快暗了，或者风里带了凉意。有火就有温暖、有光亮、有安全。\n试试输入「点火」，然后按提示加柴。',
    triggers: ['点火', '生火', '点堆火'],
    neuronTrigger: 'player_warmth',  // warmth 神经元 firing → 提示
    rewardText: '好——火是荒原上最忠诚的伙伴。记住添柴，别让它灭了。'
  },
  {
    id: 'hosting_intro',
    step: 6,
    title: '第六步：托管你的族人',
    hint: '累了吧？想歇会儿，但不想让角色停住？\n试试输入「托管」，把你的族人交给荒原的节奏照看。\n托管期间，你的族人会自动吃饭、喝水、睡觉、添柴——但前提是资源够。',
    triggers: ['托管', '开始托管', '托管族人'],
    neuronTrigger: 'player_sleep',  // sleep 神经元 firing（=累了）→ 提示托管
    rewardText: '你已经掌握了在这片荒原上生存的全部入门之法。\n剩下的，就用脚去丈量、用手去摸索吧。荒原很大，祝你好运。'
  }
];

// 反查：neuronKind → 对应 step id（用于 onNeuronFiring）
const NEURON_TO_STEP = {};
for (const step of TUTORIAL_STEPS) {
  if (step.neuronTrigger) NEURON_TO_STEP[step.neuronTrigger] = step.id;
}

/**
 * 初始化新玩家的引导状态
 */
function initTutorial() {
  return {
    started: true,
    currentStep: 0,
    completedSteps: [],
    finished: false,
    // 神经元辅助触发跟踪：每个 kind 只推一次提示
    neuronHintsShown: {},   // { neuronKind: true }
    createdAt: Date.now()
  };
}

/**
 * 获取当前步骤信息
 * @param {Object} tutorial - player.tutorial
 * @returns {Object|null} 当前步骤对象，全部完成则返回 null
 */
function getCurrentStep(tutorial) {
  if (!tutorial || tutorial.finished) return null;
  if (tutorial.currentStep >= TUTORIAL_STEPS.length) return null;
  return TUTORIAL_STEPS[tutorial.currentStep];
}

/**
 * 获取指定 step id 的步骤对象
 */
function getStepById(stepId) {
  return TUTORIAL_STEPS.find(s => s.id === stepId) || null;
}

/**
 * 处理玩家指令，判断是否推进引导进度
 * @param {Object} tutorial - player.tutorial
 * @param {string} command - 玩家输入的原始指令
 * @returns {{ advanced: boolean, completed: boolean, step: Object|null, rewardText: string }}
 */
function onCommand(tutorial, command) {
  if (!tutorial || tutorial.finished) {
    return { advanced: false, completed: true, step: null, rewardText: '' };
  }

  const step = getCurrentStep(tutorial);
  if (!step) {
    tutorial.finished = true;
    return { advanced: false, completed: true, step: null, rewardText: '' };
  }

  const raw = command.trim();
  const hit = step.triggers.some(t => raw === t || raw.startsWith(t + ' '));
  if (!hit) {
    return { advanced: false, completed: false, step, rewardText: '' };
  }

  return completeStep(tutorial, step);
}

/**
 * 神经元辅助触发：neuron firing 时调用，判断是否需要推引导提示
 * 两种场景：
 *   a) neuronKind 对应"当前待完成 step 的 neuronTrigger" → 推 hint 并标记 neuronHintShown
 *   b) neuronKind 对应"之前漏过的 step"（玩家没做就走下去了）→ 可选补推（目前不补，保持线性）
 *
 * @param {Object} tutorial - player.tutorial
 * @param {string} neuronKind - firing 的神经元 kind（water_seeker / food_gather / ...）
 * @returns {{ hintText: string|null, stepId: string|null, completedStep: boolean }}
 *   hintText → 有新提示（前端渲染引导气泡）
 *   completedStep → 神经元辅助触发是否算完成了这步
 */
function onNeuronFiring(tutorial, neuronKind) {
  if (!tutorial || tutorial.finished) return { hintText: null, stepId: null, completedStep: false };

  const stepId = NEURON_TO_STEP[neuronKind];
  if (!stepId) return { hintText: null, stepId: null, completedStep: false };

  const step = getStepById(stepId);
  if (!step) return { hintText: null, stepId: null, completedStep: false };

  // 已完成过这步 → 不再推
  if (tutorial.completedSteps.includes(stepId)) return { hintText: null, stepId: null, completedStep: false };

  // 当前 step 正好是这个 → 神经元 firing 辅助触发 = 直接算完成（玩家的身体已经"用行动学了"）
  const currentStep = getCurrentStep(tutorial);
  if (currentStep && currentStep.id === stepId) {
    if (tutorial.neuronHintsShown[neuronKind]) {
      // 已经推过 hint 了 → 这次 firing 算玩家已感受到 → 完成这步
      const result = completeStep(tutorial, step);
      return { hintText: null, stepId, completedStep: true, rewardText: result.rewardText };
    } else {
      // 第一次 firing → 推 hint
      tutorial.neuronHintsShown[neuronKind] = true;
      return { hintText: step.hint, stepId, completedStep: false };
    }
  }

  // 不是当前 step → 暂不处理（保持 1→2→3→4→5→6 线性）
  return { hintText: null, stepId: null, completedStep: false };
}

/**
 * 内部：完成某个 step 并推进到下一步
 */
function completeStep(tutorial, step) {
  tutorial.completedSteps.push(step.id);
  tutorial.currentStep += 1;

  const isLast = tutorial.currentStep >= TUTORIAL_STEPS.length;
  if (isLast) tutorial.finished = true;

  const nextStep = getCurrentStep(tutorial);
  return {
    advanced: true,
    completed: tutorial.finished,
    step: nextStep,
    rewardText: step.rewardText
  };
}

/**
 * 获取全部步骤列表（用于客户端展示进度）
 */
function getAllSteps() {
  return TUTORIAL_STEPS.map(s => ({ id: s.id, step: s.step, title: s.title }));
}

module.exports = {
  TUTORIAL_STEPS,
  initTutorial,
  getCurrentStep,
  getStepById,
  onCommand,
  onNeuronFiring,
  getAllSteps
};
