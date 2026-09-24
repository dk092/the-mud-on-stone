// studio.js —— 「工作室」知识展示层（登录后、角色离线托管时打开）
// ============================================================================
// 【它是什么】面向玩家的、非游戏内交互的知识橱窗：
//   · 知识百科（游戏内物种 / 地形带 / 技能一览 + 现实物理机制的定性解说）
//   · 记录报告（上一次「托付族里」的交代卡 + 当日动静摘要）
//   · 研究手札（这门角色私研的手艺 + 试错进度）
//
// 【它是哪一层】（别和记事簿混）
//   · 记事簿（notebook.js）= 玩家自己的私人记性，机器永不读它的文本。
//   · 本模块 = **只读的知识/记录橱窗**：读世界层既成的事实（物种定义 / 地形 / 技能 /
//     这门角色身上的 lastSessionReport / privateSkills / privateResearch），原样叙事化呈现。
//   · 它**不产生任何世界影响**（不占物资、不计工时、不写存档、不出现在「观察」里）。
//
// 【可见性】与记事簿同一把尺子：仅当"此刻没有玩家正在操控的在线活角色"时才打开。
//   判据复用 notebook.canAccess（只看身份与在线态），门禁在 index.js 的 studio:open 里过。
//
// 【铁律 1 · 零裸数】本模块所有下发展示给玩家的文案**零阿拉伯数字**——
//   数量级用叙事（成群 / 独居 / 结队巡猎），制作次数 / 试错回数全部落进"几团泥 / 几回"
//   这类 buckets。物理卡片只讲定性关系（坡越陡滚得越快），**不写角度 / 重力 / 公式**。
//   （`_verify_digit_leak` 会扫本文件的字符串字面量。）
//
// 【不做物理计算】本模块只是知识展示层；physics.js 的函数在这里**一个都不调**，
//   只在文案里引用它们所描述的定性机制（M1/M2 正在改 physics/construction/lut，
//   本模块对它们零依赖，省得跟着抖动）。
// ============================================================================

const fauna = require('./fauna');     // KINDS（label）+ GENERATION_CARDS（density/danger/hunt/loot）
const skills = require('./skills');   // SKILLS 字典
const layers = require('./layers');   // BAND_SLOPE + VEG（地形带只读投影）

// ---------------------------------------------------------------------------
// 文案（全部不含阿拉伯数字；改措辞前先过 _verify_digit_leak）
// ---------------------------------------------------------------------------
const T = {
  intro: '趁他歇着，翻翻族里攒下的见识——这些他自己不认得，是你替他记着的。',
  online: '他还醒着——工作室先合上。等他歇下，再翻这些见识。',
  noReport: '你还没有留下任何记录——等他「托付族里」歇下一趟，族里自会替你收拾出一张交代。',
  noResearch: '你还没有研究出任何私门手艺——在荒原上用「研究 <做法>」试试。',
  physicsStub: '这门门道，还要在荒原上多摔几回才摸得清——暂未揭示。',
};

// —— 物种卡片：KINDS.label + GENERATION_CARDS(density/danger/hunt/loot) 合成 ——
//   威胁色 emoji（🟢🟡🟠🔴）→ 叙事档位（**不把 emoji 原样甩给玩家，转成中文措辞**）
const DANGER_TEXT = {
  '🟢': '温驯',
  '🟡': '需留心',
  '🟠': '难对付',
  '🔴': '凶险',
};
// 密度词 → 叙事
const DENSITY_TEXT = {
  group: '成群出没',
  pack: '结队巡猎',
  solitary: '独来独往',
};
// 每个物种的习性短叙（来自 fauna.js 的设定注释；纯叙事，不含数值）
const BEAST_HABIT = {
  mammoth:   '北境冻土上的庞然巨兽，成群迁徙，记得踩过的陷阱；受了惊，会护着幼象一路南迁。',
  deer:      '河谷草甸上的常客，成群吃草，最是胆小，远远见人便四散奔逃。',
  rhino:     '身披厚毛的巨兽，独来独往，皮糙肉厚；记性不好，同一处坑会反复踩进去。',
  wild_horse:'开阔草原上的奔马，成群驰骋，一有风吹草便扬蹄远遁。',
  wild_ass:  '草原上耐苦的野驴，成群而行，比马更能扛渴。',
  aurochs:   '河滩草原上的野牛，成群而居，护崽时格外凶狠。',
  antelope:  '草原上轻巧的小兽，成群跑动，胆子最小，见人影便惊散。',
  wolf:      '全域游荡的群猎者，夜里出没，结队围困落单的活物。',
  hyena:     '成群捡食的掠食者，跟着兽群和尸首转，从不正面硬拼。',
  lynx:      '林地岩石间的独行者，悄悄伏着偷袭小兽，见人便避开。',
  cave_bear: '占着岩洞的庞然独居者，护洞极凶，贸然钻进它的洞要吃大亏。',
};

/** 物种档案卡片（静态，不随角色变化） */
function speciesCards() {
  const kinds = fauna.KINDS || {};
  const cards = fauna.GENERATION_CARDS || {};
  const out = [];
  for (const kind of Object.keys(kinds)) {
    const meta = kinds[kind];
    const card = cards[kind] || {};
    out.push({
      kind,
      name: meta.label || kind,
      density: DENSITY_TEXT[card.density] || '行踪不定',
      danger: DANGER_TEXT[card.danger] || '未知',
      habit: BEAST_HABIT[kind] || '荒原上的走兽，各有各的活法。',
      hunt: card.hunt || '——',
      loot: Array.isArray(card.loot) ? card.loot : [],
    });
  }
  return out;
}

// —— 地形带卡片：layers.BAND_SLOPE 的 key 与 layers.VEG 配对 ——
//   坡度数值（6/13/14/9）**绝不外泄**，只落成"平缓 / 和缓 / 渐陡 / 低平"的定性体感。
const BAND_NAME = {
  region_north: '北境带',
  region_midN: '中北带',
  region_midS: '中南带',
  region_south: '南境带',
};
function slopeFeel(deg) {
  if (deg <= 8) return '地势平缓，好走也好歇';
  if (deg <= 11) return '低地平缓，水泽漫生';
  if (deg <= 13) return '起伏和缓，缓丘连绵';
  return '坡势渐陡，山梁与陡坎多';
}

/** 地形带卡片（静态） */
function bandCards() {
  const slope = layers.BAND_SLOPE || {};
  const veg = layers.VEG || {};
  const order = ['region_north', 'region_midN', 'region_midS', 'region_south'];
  const out = [];
  for (const key of order) {
    const v = veg[key];
    if (!v) continue;
    out.push({
      key,
      name: BAND_NAME[key] || key,
      veg: v.veg,
      detail: v.detail,
      slope: slopeFeel(slope[key] ?? 13),
    });
  }
  return out;
}

// —— 技能一览卡片：skills.SKILLS 字典 ——
const SKILL_NOTE = {
  observe:    '看清身边几步之内的动静与物件。',
  survey:     '踏看脚下地势，辨出高低陡缓与来路。',
  track:      '认出地上蹄印爪痕是谁留下的、新鲜与否。',
  lookout:    '登高远望，早早察觉远处移动的影子。',
  findwater:  '循着土色草木的异样，寻出藏着的水泉。',
  steward:    '不是招式，是"出远门时把家里的事托给谁"的道理。',
  food_safety:'一眼辨出吃食有没有坏——这是门看的学问，不用亲手碰。',
};

/** 技能一览卡片（静态） */
function skillCards() {
  const sk = skills.SKILLS || {};
  const out = [];
  for (const key of Object.keys(sk)) {
    const s = sk[key];
    // 观察类（cmd 非空）都得有人面授；steward / food_safety 是学问，不是招式。
    const needsTeaching = Array.isArray(s.cmd) && s.cmd.length > 0;
    out.push({
      key,
      name: s.label || key,
      note: SKILL_NOTE[key] || '荒原上用得上的一门见识。',
      needsTeaching,
    });
  }
  return out;
}

// —— 物理知识卡片：只讲定性机制，零公式零数值 ——
//   （physics.js 的 projectile / rollOnSlope / soundAttenuation 在此**不调用**，
//     仅以叙事语言转述它们所描述的关系；M1/M2 在改这几个文件，本模块对其零依赖。）
const PHYSICS_CARDS = [
  {
    id: 'projectile',
    title: '掷矛的门道',
    body: '手里的矛斜斜掷出，走的是一道弧。平着甩，刚出手就往下坠；直着往上扔，又落回自己脚边。找个不高不低的斜角出手，矛才落得最远——这要靠手腕慢慢试出来。',
  },
  {
    id: 'roll_boulder',
    title: '滚石的势头',
    body: '坡越陡，石头滚得越急，撞上去的力道越沉；坡缓，石头滚不了几步就自己歇了。想借石头的力气，先找一处够陡的坡。',
  },
  {
    id: 'sound_fade',
    title: '声响的远近',
    body: '近处的动静震得人胸口发闷，隔得远了，那声就一层层淡下去，到最后只剩风。隔墙隔谷传过来的喊叫，听个意思就不错了，别指望字字清楚。',
  },
  {
    id: 'slope_walk',
    title: '坡上行走',
    body: T.physicsStub,
  },
  {
    id: 'worktime',
    title: '手上的活计',
    body: T.physicsStub,
  },
];

/** 知识百科全量（静态，与角色无关） */
function knowledgeCards() {
  return {
    species: speciesCards(),
    bands: bandCards(),
    skills: skillCards(),
    physics: PHYSICS_CARDS.slice(),
  };
}

// ---------------------------------------------------------------------------
// 记录报告 / 研究手札（读活角色身上既成的数据；角色离线时由 index.js 从存档载入传入）
// ---------------------------------------------------------------------------

/**
 * 上一次「托付族里」的交代卡。
 * 世界层把它刻在 player.lastSessionReport = { at, title, lines }。
 * 角色没有过 ⇒ 返回 { present:false, note }（不是错误）。
 */
function recentReport(player) {
  const card = player && player.lastSessionReport;
  if (!card || !Array.isArray(card.lines) || !card.lines.length) {
    return { present: false, note: T.noReport, lines: [] };
  }
  return {
    present: true,
    at: card.at || null,
    title: card.title || '这一趟 · 交代',
    lines: card.lines.slice(),
  };
}

/** 制作次数 / 教过几人：数值落进叙事 bucket，绝不外泄阿拉伯数字。 */
function madeText(n) {
  n = Number(n) || 0;
  if (n <= 1) return '头一回独自做成，手还生';
  if (n === 2 || n === 3) return '亲手做成过几回，渐渐熟了';
  return '做过许多回，手上早有准头';
}
function taughtText(n) {
  n = Number(n) || 0;
  if (n <= 0) return '还没教出过谁';
  if (n === 1) return '曾当面教过一个人';
  return '曾当面教过好几个人';
}

/**
 * 研究手札：已研成的私有手艺 + 试错进度。
 *   player.privateSkills = { [key]: { name, desc, materials[], stages[], boost, madeCount, taughtTo[] } }
 *   player.privateResearch = { trials, gathered: { shell, fiber, clay, lime } }
 * 角色没有过 ⇒ 返回空结构（不崩）。
 */
function researchNotes(player) {
  const out = { skills: [], trialsText: '', gatheredText: '', empty: false };
  if (!player) { out.empty = true; out.trialsText = T.noResearch; return out; }

  const ps = player.privateSkills || {};
  const keys = Object.keys(ps);
  for (const k of keys) {
    const s = ps[k] || {};
    out.skills.push({
      name: s.name || k,
      desc: s.desc || '',
      materials: Array.isArray(s.materials) ? s.materials : [],
      stages: Array.isArray(s.stages) ? s.stages : [],
      boostText: s.boost ? `比单用土泥${s.boost.durability || '更牢'}，${s.boost.fireproof || '更耐烧'}，还${s.boost.waterproof || '更防水'}` : '',
      made: madeText(s.madeCount),
      taught: taughtText(Array.isArray(s.taughtTo) ? s.taughtTo.length : 0),
    });
  }

  const rr = player.privateResearch || {};
  const g = rr.gathered || {};
  const have = (k) => Number(g[k] || 0) >= 1;
  const trials = Number(rr.trials || 0);
  out.trialsText = trials <= 0
    ? '你还没在这上头试过手——先和几团泥、磨几把粉再说。'
    : (trials < 5 ? '你已经在这上头摔过几回，火候还差着些。' : '你试错的火候够了，就差把料凑齐。');
  const had = [
    have('shell') ? '磨过贝粉' : null,
    have('fiber') ? '和过草筋' : null,
    have('clay') ? '踩过黏土' : null,
    have('lime') ? '烧过蛎灰' : null,
  ].filter(Boolean);
  out.gatheredText = had.length
    ? '你已亲手：' + had.join('、') + '。'
    : '手边的料还一样没摸过——贝、草筋、黏土、蛎灰，都得亲手碰过才算数。';

  out.empty = out.skills.length === 0;
  return out;
}

/**
 * 一站式：工作室打开时要的全部三块数据。
 * @param {object|null} player  该身份的活角色（离线托管中 / 未建号 ⇒ 可能为 null）
 */
function all(player) {
  return {
    knowledge: knowledgeCards(),
    report: recentReport(player),
    research: researchNotes(player),
  };
}

module.exports = {
  T,
  knowledgeCards, speciesCards, bandCards, skillCards,
  recentReport, researchNotes, all,
  // 导出供验证器穷举的纯函数（不写存档、不碰世界）
  _internal: { madeText, taughtText, DANGER_TEXT, DENSITY_TEXT },
};
