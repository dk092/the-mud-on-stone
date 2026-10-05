// ============================================================
// 新手引导系统（神经元驱动版 v4 · 2026-10-02）
// 引导=族长（系统代讲，不出角色）。线性、不可跳过：
//   - 观察类技能（观察/踏勘/观察兽迹/瞭望/探查水源）由引导逐步"教"会，
//     每完成一步即通过 skills.grantSkill 落定（见 index.js / world.js 的授予调用）。
//   - **第 6 步（find_food）额外授予 `food_safety`（辨食）**：吃的动作不用教，
//     **认得出坏没坏**要教；它是 `skills.knowsFoodSafety` 的唯一依据 —— 改 grants
//     前先读那一段与 `_verify_food_spoil.js`。
//   - **第 12 步（hosting_intro）额外授予 `steward`（基础托管）**：托付族里是一份社会知识，
//     它是 `world.hostingPolicyFor` 的唯一依据 —— 改 grants 前先读那一段与 `_verify_steward.js`。
//   - 进食本身不教（人天生会吃）、转向不教（movement）；
//     ⛔ v4 变更：**皮囊 CRAFTS 不再在引导授予** —— 皮囊是每个玩家天生的行囊（8 份容量 +
//     可过滤清水），制作一个更好的水囊留给自由探索阶段（需狩猎大型动物得生皮，引导期没教过）。
//   - 「跳过引导/跳过新手/跳过教程」指令已于 v0.7.17 移除 ⇒ 引导不可跳过。
// 双轨触发：指令主动完成 + 神经元辅助触发（玩家拖太久时系统推引导）。
// ⚠️ 本文件是**纯数据 + 纯函数**（不 require 任何模块）⇒ skills.js 可以延迟 require 它来补齐授予。
// ============================================================

const TUTORIAL_STEPS = [
  // ========== 归家路上（outsideStepMinutes 覆盖 1–9 步）==========
  {
    id: 'observe',
    step: 1,
    title: '第一步：看看四周',
    hint: '你刚踏上这片荒原——记住一件事：这里的日头、风、饥饿、疲惫，都按真实的节奏走，它不会等你准备好。\n先看看周围有什么——出声说一句「观察」。',
    triggers: ['观察', '查看周围', 'look'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'observe' },
    rewardText: '好——你已经会"看"了。这片荒原按着真实的节奏走，你得顺着它的节奏来。'
  },
  // ==== 第二步：认清家的位置（v5 整合私有地图编辑器）====
  {
    id: 'know_home',
    step: 2,
    title: '认清家的位置',
    hint: '你身后那片背风的崖壁——半成品洞就在那儿，那是族里给你留的落脚点。\n但光看还不够：荒原上的路，走过了才记得住，记下了才叫你的。\n试试点一下玩家栏右边那个「🗺 我的地图」按钮——这是你自己的羊皮纸。\n打开之后，在画布上点一下，给家标个记号：选个🏠图标，写个「家」字。\n往后走得再远，心里这张地图一展开，家就在那儿。',
    triggers: ['查看地图', '岩壁', '刻痕', '地图', '查看庇护所', '观察庇护所', '看看家', '看看洞', '__map_note_added__'],
    neuronTrigger: null,
    grants: null,
    rewardText: (via) => /__map_note_added__|地图|岩壁|刻痕/.test(via || '')
      ? '好——你在自己的羊皮纸上给家画了个记号。这张纸只有你看得见，往后你走到哪儿，都可以在上面标：柴火堆、浆果林、泉眼、熊洞……记下来的，才是你的路。\n走远了别慌：「回家」就是。它会自动朝最近的落脚点走，路上正好把外面的指令学完。'
      : '记住：你身后那片崖壁上的半成品洞，就是你的落脚点。\n观察一眼能说出它在哪个方向；走远了想回来，「回家」就是。'
  },
  {
    id: 'survey',
    step: 3,
    title: '第三步：踏勘脚下',
    hint: '脚下的土不一样：哪处松、哪处硬、哪处藏着石头，老族人一踩就知道。\n试试输入「踏勘」，摸清你站着的这片地。',
    triggers: ['踏勘', '勘察', '踏勘地形', '观察地形'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'survey' },
    rewardText: '记住脚下的土性——往后打石、挖窖、设阱，全看这一眼。'
  },
  {
    id: 'track',
    step: 4,
    title: '第四步：辨认兽迹',
    hint: '荒原上谁走过，都留下脚印、蹭痕、粪便。看得懂这些，兽群的行踪就瞒不过你。\n试试输入「观察兽迹」。',
    triggers: ['观察兽迹', '看足迹'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'track' },
    rewardText: '好——蹄印的新旧、方向、是哪种兽，你已能分出个大概。'
  },
  // ==== 第五步（v4 新增）：动手捡枯枝 —— 归家路上第一个动手动作 ====
  {
    id: 'gather_wood',
    step: 5,
    title: '第五步：捡一把枯枝',
    hint: '脚下的土摸得差不多了——抬头看看，灌木丛里挂着些干枯的枝条，风一吹就晃。\n火是荒原上活命的根本，而火最要紧的是**先有柴**。\n试试输入「捡枯枝」，或者「取木柄」，捡一把揣在怀里。',
    triggers: ['捡枯枝', '取木柄', '削木柄', '捡柴火', '砍长杆', '捡拾枯木枝干'],
    neuronTrigger: null,
    grants: null,
    rewardText: '好——你把几根枯枝抱在怀里揣着。火还没点，但手里有了柴，就不会慌。\n（记得在地图上标个🪵枯木的记号——这片荒原上能拾到柴的地方，记下来不愁找。）'
  },
  // ==== 第六步：采集浆果 —— 从家园阶段提前到归家路上 ====
  {
    id: 'find_food',
    step: 6,
    title: '第六步：采一把果子',
    hint: '柴有了，肚子也该叫唤了。\n试试输入「采集浆果」，或者「查看附近食物」，看看附近灌丛里挂着的那些小果。\n（怎么往嘴里送不用教——饿极了你自会；要紧的是先找到它，还有**认得出什么能吃**。）',
    triggers: ['采集浆果', '查看附近食物', '采食物', '觅食'],
    neuronTrigger: 'food_gather',
    grants: { type: 'skill', key: 'food_safety' },
    rewardText: '长者捏了捏那几颗浆果，让你凑近闻：馊了的发酸发黏，颜色发灰，苍蝇先知道——往后上手先看、再闻，别急着往嘴里塞。\n（这片浆果林也标上🫐——能吃的地方，记下来才算你的。）'
  },
  {
    id: 'lookout',
    step: 7,
    title: '第七步：登高瞭望',
    hint: '站到高处，荒原在脚下铺开。远处的水光、烟柱、兽群的尘，都逃不过这一望。\n试试输入「瞭望」。',
    triggers: ['瞭望'],
    neuronTrigger: null,
    grants: { type: 'skill', key: 'lookout' },
    rewardText: '好——登高一眼，方圆数十步的动静都收进眼里。'
  },
  {
    id: 'find_water',
    step: 8,
    title: '第八步：找水喝',
    hint: '嘴唇有点干了吧？这是身体在提醒你。\n试试输入「找水」，看看附近有没有能喝的水；或者「探查水源」顺着某个方向探。',
    triggers: ['找泉眼', '找水', '喝水'],
    neuronTrigger: 'water_seeker',
    grants: { type: 'skill', key: 'findwater' },
    rewardText: '好——水是活下去的第一要务。渴了找水，比什么都急。'
  },
  {
    id: 'self_state',
    step: 9,
    title: '第九步：留意自身',
    hint: '荒原苦寒，你得随时留意自己的状态。\n试试输入「生命状态」，看看现在饿不饿、累不累、冷不冷。',
    triggers: ['生命状态', '状态'],
    neuronTrigger: null,
    grants: null,
    rewardText: '记住这些感觉——饿了要吃、渴了要喝、累了要歇。'
  },

  // ========== 到家后（家园阶段）==========
  {
    id: 'make_fire',
    step: 10,
    title: '第十步：生一堆火',
    hint: '天快暗了，或者风里带了凉意。有火就有温暖、光亮、安全。\n怀里刚捡的那些枯枝正好用上——说一声「点火」，把柴拢成火塘；火弱了就再添柴。',
    triggers: ['点火', '生火', '点堆火'],
    neuronTrigger: 'player_warmth',
    grants: null,
    rewardText: '好——火是荒原上最忠诚的伙伴。记住添柴，别让它灭了。\n（火塘也标上🔥——灭了也好找回来，回头接着点。）'
  },
  // ==== 第十一步（v4 重写）：学会用皮囊装水 —— 取代原 carry_water CRAFTS 授予 ====
  {
    id: 'filter_water',
    step: 11,
    title: '第十一步：学会装水',
    hint: '皮囊不用做——你身上这副行囊，天生就是皮囊。能揣几份干粮，到了水边还能滤两份清水带走。\n试试输入「过滤储备清水」，到河边/泉眼旁装两份回来。\n以后走远了、身边没水了，皮囊里的这点清水就能救命。',
    triggers: ['过滤储备清水', '储备清水', '过滤清水', '取水'],
    neuronTrigger: null,
    grants: null,
    rewardText: '好——皮囊天生就有，水要你自己装。走远前多滤两份，荒原上的渴，比饿还快。'
  },
  {
    id: 'hosting_intro',
    step: 12,
    title: '第十二步：托付族人',
    hint: '累了吧？想歇会儿，但不想让角色停住？\n试试输入「托管」，把族人交给荒原的节奏照看。\n托管期间，族人会自动吃饭、喝水、睡觉、添柴——但前提是资源够。',
    triggers: ['托管', '开始托管', '托管族人'],
    neuronTrigger: 'player_sleep',
    grants: { type: 'skill', key: 'steward' },
    rewardText: '长者拍了拍你的肩：往后要出远门、要歇一阵，就把家里的事托给族里——水有人替你记着，粮有人替你取着，火有人替你添着。这不是本事，是族人之间的事。'
  },
  // ==== 第十三步：得一份肉（原 step 12 first_meat）====
  {
    id: 'first_meat',
    step: 13,
    title: '第十三步：得一份肉',
    hint: '长者看了看你腰间那点果子，摇了摇头。\n光靠野果撑不了多久——荒原上总得见点血。\n去翻几处灌木丛，敲「搜索」。扑空是常事，多翻几处就有着落。\n要紧的是一句：搜到了别当场吃掉——敲「搜索 收着」，把猎物先收进皮囊。皮带这东西，留着才算数。\n（顺手提一句：将来打到大猎物得了生皮，可以做一个更好的皮囊——先记下，等有了材料再动手。）',
    triggers: ['搜索', '搜灌木', '拾荒', '找尸体', '搜寻尸骸', '捕鱼'],
    neuronTrigger: null,
    // ⛔ v4 关键设计：这里授予 water_skin CRAFTS（知识），但**不要求玩家此刻就做**。
    //   做皮囊需要 raw_hide（生皮）+ 皮绳，都是狩猎之后才能拿到的东西。
    //   引导到这一步才第一次指向狩猎，时机刚好——先教做法，后给材料。
    grants: { type: 'craft', key: 'water_skin' },
    rewardText: (via) => /收着|收起来|带着|带上|存一份|存着|鱼/.test(via)
      ? '好。你把它按住，捆了收进皮囊——族里的话没错：荒原上的东西，收拾好了才算你的。\n往回走，找个背静处把皮筋搓成绳：皮绳成了，才谈得上别的家伙。'
      : '你把它吃了。皮子进了肚子，皮带就没了——搓绳、缝囊，都得先留住它。\n这回试着重来：敲「搜索 收着」，别当场吃，收进皮囊的才算你的。'
  },
  // ==== 第十四步：引导末梢 → 挖坑链（原 step 13 pit_survey）====
  {
    id: 'pit_survey',
    step: 14,
    title: '第十四步：设一口坑',
    hint: '长者朝你现在面朝的那片缓坡努了努嘴：土沉，踩下去不带声——想不靠人多弄到一头大家伙，就得在兽道口上挖一口坑。\n你先敲「踏勘挖坑地」，把坑址定下来。\n这活慢：一个人挖，得跨日。翻过一两天再回去，坑还敞在那儿，接着挖就是——撂下不算白费力气。',
    triggers: ['踏勘挖坑地', '看坡设阱'],
    neuronTrigger: null,
    grants: null,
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

function getAllSteps() {
  // 返回前端需要的完整引导步骤定义（含 triggers 作为 allowedCommands 基础）
  return TUTORIAL_STEPS.map(s => ({
    id: s.id, step: s.step, title: s.title, hint: s.hint,
    triggers: s.triggers,  // 前端用来渲染"本步可敲的命令"提示
  }));
}

module.exports = {
  TUTORIAL_STEPS,
  NEURON_TO_STEP,
  grantForStep,
  initTutorial,
  getCurrentStep,
  getStepById,
  onCommand,
  onNeuronFiring,
  getAllSteps
};
