// ============================================================
// 新手引导系统（神经元驱动版 v3 · 2026-09-23）
// 引导=族长（系统代讲，不出角色）。线性、不可跳过：
//   - 观察类技能（观察/踏勘/观察兽迹/瞭望/探查水源）由引导逐步"教"会，
//     每完成一步即通过 skills.grantSkill 落定（见 index.js / world.js 的授予调用）。
//   - **第 7 步额外授予 `food_safety`（辨食）**：吃的动作不用教，**认得出坏没坏**要教；
//     它是 `skills.knowsFoodSafety` 的唯一依据 —— 改 grants 前先读那一段与 `_verify_food_spoil.js`。
//   - **第 9 步额外授予 `steward`（基础托管）**：托付族里是一份社会知识，
//     它是 `world.hostingPolicyFor` 的唯一依据 —— 改 grants 前先读那一段与 `_verify_steward.js`。
//   - 进食本身不教（人天生会吃）、转向不教（movement）；搬运水工具在末步由系统教（P5）。
//   - 「跳过引导/跳过新手/跳过教程」指令已于 v0.7.17 移除 ⇒ 引导不可跳过。
// 双轨触发：指令主动完成 + 神经元辅助触发（玩家拖太久时系统推引导）。
// ⚠️ 本文件是**纯数据 + 纯函数**（不 require 任何模块）⇒ skills.js 可以延迟 require 它来补齐授予。
// ============================================================

const TUTORIAL_STEPS = [
  {
    id: 'observe',
    step: 1,
    title: '第一步：看看四周',
    hint: '你刚踏上这片荒原——记住一件事：这里的日头、风、饥饿、疲惫，都按真实的节奏走，它不会等你准备好。\n先看看周围有什么。\n敲入「观察」，按回车。',
    triggers: ['观察', '查看周围', 'look'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'observe' },
    rewardText: '好——你已经会"看"了。这片荒原按着真实的节奏走，你得顺着它的节奏来。'
  },
  {
    id: 'survey',
    step: 2,
    title: '第二步：踏勘脚下',
    hint: '脚下的土不一样：哪处松、哪处硬、哪处藏着石头，老族人一踩就知道。\n试试输入「踏勘」，摸清你站着的这片地。',
    triggers: ['踏勘', '勘察', '踏勘地形', '观察地形'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'survey' },
    rewardText: '记住脚下的土性——往后打石、挖窖、设阱，全看这一眼。'
  },
  {
    id: 'track',
    step: 3,
    title: '第三步：辨认兽迹',
    hint: '荒原上谁走过，都留下脚印、蹭痕、粪便。看得懂这些，兽群的行踪就瞒不过你。\n试试输入「观察兽迹」。',
    triggers: ['观察兽迹', '看足迹'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'track' },
    rewardText: '好——蹄印的新旧、方向、是哪种兽，你已能分出个大概。'
  },
  {
    id: 'lookout',
    step: 4,
    title: '第四步：登高瞭望',
    hint: '站到高处，荒原在脚下铺开。远处的水光、烟柱、兽群的尘，都逃不过这一望。\n试试输入「瞭望」。',
    triggers: ['瞭望'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'lookout' },
    rewardText: '好——登高一眼，方圆数十步的动静都收进眼里。'
  },
  {
    id: 'find_water',
    step: 5,
    title: '第五步：找水喝',
    hint: '嘴唇有点干了吧？这是身体在提醒你。\n试试输入「找水」，看看附近有没有能喝的水；或者「探查水源」顺着某个方向探。',
    triggers: ['找泉眼', '找水', '喝水'],
    neuronTrigger: 'water_seeker',
    grants: { type: 'skill', key: 'findwater' },
    rewardText: '好——水是活下去的第一要务。渴了找水，比什么都急。'
  },
  {
    id: 'self_state',
    step: 6,
    title: '第六步：留意自身',
    hint: '荒原苦寒，你得随时留意自己的状态。\n试试输入「生命状态」，看看现在饿不饿、累不累、冷不冷。',
    triggers: ['生命状态', '状态'],
    neuronTrigger: null,
    grants: null,
    rewardText: '记住这些感觉——饿了要吃、渴了要喝、累了要歇。'
  },
  {
    id: 'find_food',
    step: 7,
    title: '第七步：找点吃的',
    hint: '肚子开始叫了。\n试试输入「采集浆果」，或者「查看附近食物」，看看附近有没有能吃的。\n（怎么往嘴里送不用教——饿极了你自会；要紧的是先找到它，还有**认得出什么能吃**。）',
    triggers: ['采集浆果', '查看附近食物', '采食物', '觅食'],
    neuronTrigger: 'food_gather',
    // ★ 辨食（v0.7.21 用户定案）：吃的动作不用教，**"认得出坏没坏"要教**。
    //   没学过的人看不见"发馊"的标记，要到咽下去才晓得（染病 + 扣健康）——
    //   这是铁律 8 第一类"真实但不被认知"的落点，判据见 `skills.knowsFoodSafety`。
    //   ⛔ 别删：删了老档玩家会"看不见自己那堆肉馊了"，而且没有验证器会报警。
    grants: { type: 'skill', key: 'food_safety' },
    rewardText: '长者捏了捏那几块肉，让你凑近闻：馊了的发酸发黏，颜色发灰，苍蝇先知道——往后上手先看、再闻，别急着往嘴里塞。'
  },
  {
    id: 'make_fire',
    step: 8,
    title: '第八步：生一堆火',
    hint: '天快暗了，或者风里带了凉意。有火就有温暖、光亮、安全。\n试试输入「点火」，然后按提示加柴。',
    triggers: ['点火', '生火', '点堆火'],
    neuronTrigger: 'player_warmth',
    grants: null,
    rewardText: '好——火是荒原上最忠诚的伙伴。记住添柴，别让它灭了。'
  },
  {
    id: 'hosting_intro',
    step: 9,
    title: '第九步：托付族人',
    hint: '累了吧？想歇会儿，但不想让角色停住？\n试试输入「托管」，把族人交给荒原的节奏照看。\n托管期间，族人会自动吃饭、喝水、睡觉、添柴——但前提是资源够。',
    triggers: ['托管', '开始托管', '托管族人'],
    neuronTrigger: 'player_sleep',
    // ★ 基础托管（报告 §5.4 / §11.1）：这一步教的不只是"有这个指令"，而是
    //   **一份社会知识** ——"人要走开时，可以把家里的事托给族里"。
    //   ⛔ 别删这一步的 grants：`world.hostingPolicyFor` 的全部依据就是"引导必授"。
    //   删掉它 ⇒ 引导已完成的玩家会被判成"没人替他张罗"，离线即站桩，
    //   而且**没有任何验证器会因此报警**（所以 `_verify_steward.js` 专门钉了这条）。
    grants: { type: 'skill', key: 'steward' },
    rewardText: '长者拍了拍你的肩：往后要出远门、要歇一阵，就把家里的事托给族里——水有人替你记着，粮有人替你取着，火有人替你添着。这不是本事，是族人之间的事。'
  },
  {
    id: 'carry_water',
    step: 10,
    title: '第十步：学做皮囊',
    hint: '族中长者凑到你跟前，比划着说：用一头兽的膀胱缝一只皮囊，水便能带在身上——荒原上的命脉，从此攥在自己手里。\n等你打到猎物、得了生皮，便「打制 皮囊」自己做一个。\n把这句话记在心里，敲「明白了」。',
    triggers: ['明白了', '记下了', '懂了'],
    neuronTrigger: null,
    grants: { type: 'craft', key: 'water_skin' },
    rewardText: '好——皮囊的做法你已记下。往后有了生皮，便能自己缝一只随身的水囊。'
  },

  // ==== 第十一步（QQ-1 · 2026-09-26 补）：从"活下来"跨到"过日子" ====
  // 【为什么必须有这一步】前面十步教的全是"看/找/吃/歇"，**没有一步指向狩猎**。
  //   而引导末步 `carry_water` 的文案自己写着"等你打到猎物、得了生皮"——
  //   它要求一个**引导从未教过、也从未指向过**的前置。新手走完十步，
  //   手里是一点果子、一堆火和一个皮囊做法，**不知道下一步该往哪儿走**。
  //
  // 【这一步教什么】三件事，一次说清：
  //   ① 光靠野果撑不久，得见血（把生存需求推进到"要吃肉"）；
  //   ② 「搜索」多半扑空，多翻几处（预期管理，避免新手翻两次就以为这游戏是空的）；
  //   ③ ★ 关键的那个隐性知识——**搜到猎物别当场吃掉**，要「搜索 收着」收进皮囊。
  //      `world.twistRope`（搓皮绳）认的是皮囊里 `type==='food'` 的条目；
  //      默认「搜索」走 `life.applyFood` 当场下肚，皮囊空空 ⇒ 搓不出皮绳 ⇒ 制不了矛。
  //      这条规则在 HELP_TEXT 里有，但引导十步里一个字没提 —— 没人会猜到。
  //
  // 【triggers 为什么这么宽】只认「搜索 收着」会把打「搜索」的人永久卡死
  //   （引导不可跳过 ⇒ 卡死等于退不出新手期）。所以默认形式也算通过，
  //   靠 rewardText 的分支把"该怎么做"讲明白。
  //
  // ⛔ 这里**刻意不设 neuronTrigger**：
  //   `NEURON_TO_STEP` 是「一个神经元 kind → 一个 step id」的字典，后写的覆盖先写的。
  //   给本步挂 `food_gather` 会顶掉 step7（find_water 那一档的 find_food）的映射，
  //   结果是 step7 的神经元辅助提示**静默失效**——没有验证器会报警。
  //   这就是本项目吃过的"写了没接线"那一类缺陷，别顺手补上。
  {
    id: 'first_meat',
    step: 11,
    title: '第十一步：得一份肉',
    hint: '长者看了看你腰间那点果子，摇了摇头。\n光靠野果撑不了多久——荒原上总得见点血。\n去翻几处灌木丛，敲「搜索」。扑空是常事，多翻几处就有着落。\n要紧的是一句：搜到了别当场吃掉——敲「搜索 收着」，把猎物先收进皮囊。皮带这东西，留着才算数。',
    triggers: ['搜索', '搜灌木', '拾荒', '找尸体', '搜寻尸骸', '捕鱼'],
    neuronTrigger: null,   // ⛔ 见上面那段说明：挂了会顶掉 food_gather 的映射
    grants: null,
    rewardText: (via) => /收着|收起来|带着|带上|存一份|存着|鱼/.test(via)
      ? '好。你把它按住，捆了收进皮囊——族里的话没错：荒原上的东西，收拾好了才算你的。\n往回走，找个背静处把皮筋搓成绳：皮绳成了，才谈得上别的家伙。'
      : '你把它吃了。皮子进了肚子，皮带就没了——搓绳、缝囊，都得先留住它。\n这回试着重来：敲「搜索 收着」，别当场吃，收进皮囊的才算你的。'
  },

  // ==== 第十二步（QQ-6 · 2026-09-26）：引导末梢 → 挖坑链 ====
  // 【为什么必须有这一步】十一步教完，新手手里是"一份肉 + 一个皮囊做法 + 会托管"，
  //   而**没有任何一步指向陷阱施工**。帮助里【陷阱施工】那一节写得整整齐齐
  //   （踏勘挖坑地 → 开始挖坑 → …→ 验收），但那要撞进帮助里才算看得见；
  //   这条链恰恰是"不靠人多也能弄到一头大家伙"的那条路（跨日、单人极慢、等巨兽自己踩进来），
  //   断在这里，第一次狩猎就只剩围猎一条道。
  // 【这一步教什么】① 挖坑是继"搓绳/制矛"之外的另一条路；
  //               ② 起点就一句话：敲「踏勘挖坑地」；
  //               ③ ★ 顺手把跨日活计的隐性知识一起给了 —— 「歇手不白干」。
  //                  从前「停建陷阱」会连工地一起抹掉，而这条链单人要挖跨日，
  //                  中途中止等于全部作废，等于教人别碰。修好之后这里趁机讲清。
  // 【triggers 为什么收窄】只认两道选址令，避免误触（引导不可跳过 ⇒ 误触会把人提前放出引导）。
  {
    id: 'pit_survey',
    step: 12,
    title: '第十二步：设一口坑',
    hint: '长者朝北面那片缓坡努了努嘴：土沉，踩下去不带声——想不靠人多弄到一头大家伙，就得在兽道口上挖一口坑。\n你先敲「踏勘挖坑地」，把坑址定下来。\n这活慢：一个人挖，得跨日。翻过一两天再回去，坑还敞在那儿，接着挖就是——撂下不算白费力气。',
    triggers: ['踏勘挖坑地', '看坡设阱'],
    neuronTrigger: null,   // ⛔ 同上：挂了会顶掉别人的映射；本步不给神经元也无所谓
    grants: null,          // ⛔ 不给任何授予：这一步只指路，不送本事（手艺得自己动手做成）
    rewardText: '长者点点头：一口坑不是一天挖出来的——土一层层翻，桩一根根插，急不得。\n你哪天撂下不干了，那坑还留在原处；回来接着挖就是，荒原不催人，也不罚人。'
  }
];

// 反查：neuronKind → 对应 step id（用于 onNeuronFiring）
const NEURON_TO_STEP = {};
for (const step of TUTORIAL_STEPS) {
  if (step.neuronTrigger) NEURON_TO_STEP[step.neuronTrigger] = step.id;
}

/** 某引导步完成时授予的技能/工艺（无则返回 null） */
function grantForStep(stepId) {
  const s = TUTORIAL_STEPS.find(x => x.id === stepId);
  return s ? s.grants : null;
}

function initTutorial() {
  return {
    started: true,
    currentStep: 0,
    completedSteps: [],
    finished: false,
    neuronHintsShown: {},
    schoolSteps: [],          // 在课堂插班学掉的步（`听课`，可与前面未完成的步**乱序**）
    createdAt: Date.now()
  };
}

function getCurrentStep(tutorial) {
  if (!tutorial || tutorial.finished) return null;
  if (tutorial.currentStep >= TUTORIAL_STEPS.length) return null;
  return TUTORIAL_STEPS[tutorial.currentStep];
}

function getStepById(stepId) {
  return TUTORIAL_STEPS.find(s => s.id === stepId) || null;
}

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
  // ★ 把**触发指令**一并带下去：末步的回报文案要看玩家是怎么做成的
  //   （当场吃掉 vs 收进皮囊 —— 这两种结果教的东西不一样）。
  return completeStep(tutorial, step, raw);
}

function onNeuronFiring(tutorial, neuronKind) {
  if (!tutorial || tutorial.finished) return { hintText: null, stepId: null, completedStep: false };
  const stepId = NEURON_TO_STEP[neuronKind];
  if (!stepId) return { hintText: null, stepId: null, completedStep: false };
  const step = getStepById(stepId);
  if (!step) return { hintText: null, stepId: null, completedStep: false };
  if (tutorial.completedSteps.includes(stepId)) return { hintText: null, stepId: null, completedStep: false };

  const currentStep = getCurrentStep(tutorial);
  if (currentStep && currentStep.id === stepId) {
    if (tutorial.neuronHintsShown[neuronKind]) {
      const result = completeStep(tutorial, step);
      return { hintText: null, stepId, completedStep: true, rewardText: result.rewardText };
    } else {
      tutorial.neuronHintsShown[neuronKind] = true;
      return { hintText: step.hint, stepId, completedStep: false };
    }
  }
  return { hintText: null, stepId: null, completedStep: false };
}

/**
 * 取这一步的回报文案。
 * `rewardText` 可以是字符串，也可以是 `(viaCommand) => string` —— 少数步骤要看
 * **玩家是怎么做成的**（同一件事做对了和做砸了，教的东西不一样）。
 */
function rewardTextFor(step, viaCommand) {
  return typeof step.rewardText === 'function' ? step.rewardText(viaCommand || '') : step.rewardText;
}

function completeStep(tutorial, step, viaCommand) {
  tutorial.completedSteps.push(step.id);
  tutorial.currentStep += 1;
  const isLast = tutorial.currentStep >= TUTORIAL_STEPS.length;
  if (isLast) tutorial.finished = true;
  const nextStep = getCurrentStep(tutorial);
  return {
    advanced: true,
    completed: tutorial.finished,
    step: nextStep,
    rewardText: rewardTextFor(step, viaCommand)
  };
}

/**
 * **插班完成**（族长课堂用 · 2026-11-13）：按 `stepId` 记完成，**不要求**前面的步都做过。
 * 这是"新手任务可以插队到课表里跟着学、不一定从头"那一条的落点。
 *
 * ⚠️ 与 `completeStep` 的区别只有一个：推进方式。
 *   `completeStep` 是"走到下一步"（`currentStep + 1`），只在**线性自走**时成立；
 *   这里是"这一节听完了"，可能是第九步而第一步还没做 ⇒ 必须把 `currentStep`
 *   重指到**第一个还没完成的步**，否则玩家会卡在一个"已完成的当前步"上，点不出下一步。
 *
 * @returns {{ok:boolean, alreadyDone:boolean, step:object|null, next:object|null, allDone:boolean}}
 */
function completeStepById(tutorial, stepId, via) {
  if (!tutorial) {
    return { ok: false, alreadyDone: false, step: null, next: null, allDone: false };
  }
  const step = getStepById(stepId);
  if (!step) {
    return { ok: false, alreadyDone: false, step: null, next: null, allDone: !!tutorial.finished };
  }
  tutorial.completedSteps = Array.isArray(tutorial.completedSteps) ? tutorial.completedSteps : [];
  if (tutorial.completedSteps.includes(stepId)) {
    return { ok: true, alreadyDone: true, step, next: getCurrentStep(tutorial), allDone: !!tutorial.finished };
  }
  tutorial.completedSteps.push(stepId);
  tutorial.schoolSteps = Array.isArray(tutorial.schoolSteps) ? tutorial.schoolSteps : [];
  tutorial.schoolSteps.push(stepId);
  // 当前步 = 第一个没完成的步（不是"上一步 + 1"）
  const firstTodo = TUTORIAL_STEPS.findIndex(s => !tutorial.completedSteps.includes(s.id));
  tutorial.currentStep = firstTodo < 0 ? TUTORIAL_STEPS.length : firstTodo;
  tutorial.finished = firstTodo < 0;
  if (via) tutorial.lastVia = via;
  return { ok: true, alreadyDone: false, step, next: getCurrentStep(tutorial), allDone: !!tutorial.finished };
}

function getAllSteps() {
  return TUTORIAL_STEPS.map(s => ({ id: s.id, step: s.step, title: s.title }));
}

module.exports = {
  TUTORIAL_STEPS,
  grantForStep,
  initTutorial,
  getCurrentStep,
  getStepById,
  rewardTextFor,
  completeStepById,
  onCommand,
  onNeuronFiring,
  getAllSteps
};
