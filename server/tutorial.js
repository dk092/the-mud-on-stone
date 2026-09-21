// ============================================================
// 新手引导系统（轻量版）
// 3 步引导：观察四周 → 查看自身 → 查看指令
// 目的：让新玩家学会最基础的三个指令，建立"输入指令→获得反馈"的心智模型
// ============================================================

const TUTORIAL_STEPS = [
  {
    id: 'observe',
    step: 1,
    title: '第一步：看看四周',
    hint: '你刚踏上这片荒原——记住一件事：这里的日头、风、饥饿、疲惫，都按真实的节奏走。\n它不会等你准备好。先看看周围有什么。\n试着在下方输入框里敲入「观察」，然后按回车。',
    // 触发完成的指令（命中任意一个即算完成）
    triggers: ['观察', '查看周围', 'look'],
    rewardText: '很好——现在你知道了自己站在什么地方。这片荒原按着真实的节奏走，你得顺着它的节奏来。'
  },
  {
    id: 'self',
    step: 2,
    title: '第二步：看看自己',
    hint: '荒原苦寒，你得随时留意自己的状态。\n试试输入「生命状态」，看看你现在饿不饿、累不累。',
    triggers: ['生命状态', '状态'],
    rewardText: '记住这些感觉——饿了要吃、渴了要喝、累了要歇。'
  },
  {
    id: 'help',
    step: 3,
    title: '第三步：看看能做什么',
    hint: '想知道还能做些什么？\n输入「帮助」，看看所有你能发出的指令。',
    triggers: ['帮助', 'help', '指令'],
    rewardText: '你已经掌握了在这片荒原上生存的入门之法。\n剩下的，就用脚去丈量、用手去摸索吧。'
  }
];

/**
 * 初始化新玩家的引导状态
 */
function initTutorial() {
  return {
    started: true,
    currentStep: 0,      // 当前进行到第几步（0-based）
    completedSteps: [],  // 已完成的 step id
    finished: false,     // 是否全部完成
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

  // 检查是否命中当前步骤的触发指令
  const raw = command.trim();
  const hit = step.triggers.some(t => raw === t || raw.startsWith(t + ' '));
  if (!hit) {
    return { advanced: false, completed: false, step, rewardText: '' };
  }

  // 完成当前步骤
  tutorial.completedSteps.push(step.id);
  tutorial.currentStep += 1;

  const isLast = tutorial.currentStep >= TUTORIAL_STEPS.length;
  if (isLast) {
    tutorial.finished = true;
  }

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
  onCommand,
  getAllSteps
};
