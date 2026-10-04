// server/workshop.js
// 知识中心（工作室）只读查询接口 —— **唯一数据层**（docs/13 README「知识中心」任务计划）
// ---------------------------------------------------------------------------
// 定位：登录后的额外知识界面（工作室/工作台）。玩家可开第二个 web（独立页）或游戏内
//       弹层（小屏快捷）一边游戏一边查知识——两者都走本模块的 **REST /api/workshop/***，
//       不建 Socket.IO 数据通道、不 enterWorld、不顶替游戏连接（双开互不干扰）。
// 本文件为唯一数据源（曾并存的 studio.js socket 版已废弃合并于此）：
//   吸收原 studio.js 的叙事化词表（习性短叙 / 危险/密度叙事 / 地形带 / 技能说明）。
// 模块：
//   公开参考书（无 token，人人可查）：
//     physics   物理/数学教学提纲（docs/13 教学参考 10 类；玩家学的是现实物理）
//     species   族群/生物图鉴（fauna 生成卡 + 习性/危险/密度叙事化）
//     materials 材料/工具图鉴（detailCards：详情卡 + 材料通用获取来源聚合）
//     landmarks 地图知识（命名地标 + 地形带）
//     tutorial  已授技能（skills.SKILLS + 说明）
//   玩家私有（token 门禁，仿 notebookGate 用 peekIdentity 无副作用）：
//     skills   私有技能库（F7 research 成果）
//     discovery 探索进度（marks：已点亮地标/已确认资源）
// 铁律：面向玩家的叙事文案零裸数（铁律 1）。教学资料字段约定：
//   · method / application / know / habit / note / 地形带：中文叙事，汉字数字，无阿拉伯数字。
//   · formula：教学公式与数值的纯符号串（无汉字）——玩家学的是现实物理，数字是公式符号
//     （docs/13 提纲原则"允许公式与数值"），非游戏体感数值。
//   · 私有数据（madeCount/taughtTo 等）以结构性数字返回，叙事化由前端渲染层负责。
'use strict';

const fs = require('fs');
const path = require('path');
const fauna = require('./fauna');
const detailCards = require('./detailCards');
const skillsMod = require('./skills');
const layers = require('./layers');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const behaviorLog = require('./behavior-log'); // L0 行为采集（神经元管线：knowledge_view 埋点）
const correction = require('./behavior-correction'); // L4 知识校正（C1 认知对齐埋点，只写日志不改权重）
const consensus = require('./behavior-consensus'); // L3 共识引擎（D4：算学科共识率，过低记偏差）
// C2 · 统一知识层：L4 学科条目 ⇄ lore_subject 知识项。knowledge.js 纯模型层不 require world，无环。
//   玩家查阅一门学问 ⇒ 该玩家作为载体挂上这条显式知识（"谁知道"= carriers）；B1 部落单元落地后升级为 unit 载体。
let knowledgeMod = null;

// D4 节流：每学科每天最多记一条 deviation（避免同一 subject 被反复刷校正日志）
const _deviationLoggedToday = new Set();
try { knowledgeMod = require('./knowledge'); } catch (e) { /* 不可用则不登记，不影响查阅主流程 */ }
const MAP_FILE = path.join(__dirname, 'map.json');

let _landmarks = null;
function landmarks() {
  if (_landmarks) return _landmarks;
  try {
    const raw = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
    const layer = raw.layers.find(l => l.name === 'landmarks');
    _landmarks = (layer?.objects || []).map(o => {
      const props = {};
      for (const p of o.properties || []) props[p.name] = p.value;
      return {
        id: o.id,
        name: o.name,
        x: o.x, y: o.y,
        metersX: Math.round(o.x * 5), metersY: Math.round(o.y * 5), // 1px = 5m（H10 修过的比例尺口径）
        fragment: props.fragment || '',
        desc: props.desc || ''
      };
    });
  } catch { _landmarks = []; }
  return _landmarks;
}

/** 栖息带映射：与 world.regionName 同一把尺（y 像素带） */
function regionOf(yCenter) {
  if (yCenter < 165) return '北境冻土高原';
  if (yCenter < 330) return '中部荒原过渡带';
  return '南境河谷林地';
}

// ---------------------------------------------------------------------------
// 叙事词表（吸收原 studio.js；全部汉字数字、无阿拉伯数字）
// ---------------------------------------------------------------------------
const DANGER_TEXT = { '🟢': '温驯', '🟡': '需留心', '🟠': '难对付', '🔴': '凶险' };
const DENSITY_TEXT = { group: '成群出没', pack: '结队巡猎', solitary: '独来独往' };
const BEAST_HABIT = {
  mammoth:    '北境冻土上的庞然巨兽，成群迁徙，记得踩过的陷阱；受了惊，会护着幼象一路南迁。',
  deer:       '河谷草甸上的常客，成群吃草，最是胆小，远远见人便四散奔逃。',
  rhino:      '身披厚毛的巨兽，独来独往，皮糙肉厚；记性不好，同一处坑会反复踩进去。',
  wild_horse: '开阔草原上的奔马，成群驰骋，一有风吹草便扬蹄远遁。',
  wild_ass:   '草原上耐苦的野驴，成群而行，比马更能扛渴。',
  aurochs:    '河滩草原上的野牛，成群而居，护崽时格外凶狠。',
  antelope:   '草原上轻巧的小兽，成群跑动，胆子最小，见人影便惊散。',
  wolf:       '全域游荡的群猎者，夜里出没，结队围困落单的活物。',
  hyena:      '成群捡食的掠食者，跟着兽群和尸首转，从不正面硬拼。',
  lynx:       '林地岩石间的独行者，悄悄伏着偷袭小兽，见人便避开。',
  cave_bear:  '占着岩洞的庞然独居者，护洞极凶，贸然钻进它的洞要吃大亏。'
};
const BAND_NAME = { region_north: '北境带', region_midN: '中北带', region_midS: '中南带', region_south: '南境带' };
function slopeFeel(deg) {
  if (deg <= 8) return '地势平缓，好走也好歇';
  if (deg <= 11) return '低地平缓，水泽漫生';
  if (deg <= 13) return '起伏和缓，缓丘连绵';
  return '坡势渐陡，山梁与陡坎多';
}
const SKILL_NOTE = {
  observe:    '看清身边几步之内的动静与物件。',
  survey:     '踏看脚下地势，辨出高低陡缓与来路。',
  track:      '认出地上蹄印爪痕是谁留下的、新鲜与否。',
  lookout:    '登高远望，早早察觉远处移动的影子。',
  findwater:  '循着土色草木的异样，寻出藏着的水泉。',
  steward:    '不是招式，是"出远门时把家里的事托给谁"的道理。',
  food_safety: '一眼辨出吃食有没有坏——这是门看的学问，不用亲手碰。'
};

// ============ 公开参考书 ============

/** physics：物理/数学教学提纲（docs/13 教学参考 10 类，结构化） */
function publicPhysics() {
  const rows = [
    { id: 1,
      method: '抛体运动学',
      formula: 'R = v0^2·sin(2θ)/g',
      application: '掷矛：射程、仰角、飞行时间、落点',
      core: 'physics.projectile / projectileIntegrate',
      know: ['够不着的兽群，换角度也没用——四十五度最远，靠近才是正解。', '距离越近命中越高：投矛是潜行到二三十米内的致命一击。', '顺风掷得更远、逆风变近；手越累越掷不远。'] },
    { id: 2,
      method: '能量积分',
      formula: 'v^2 = 2as',
      application: '滚石：末速、动能、动量、撞击',
      core: 'physics.rollOnSlope / rollIntegrate',
      know: ['坡越陡石头越快：陡坎带（十五度以上）才是滚石正道。', '太缓（不足十五度）石头滚不动。', '一拉即放不设锁：石头不认主人，路径上的人真会被砸伤。'] },
    { id: 3,
      method: '声学球面扩散',
      formula: 's_eff = s/(1+(d/r0)^2)',
      application: '惊扰传播：呐喊、滚石、掷矛随距离衰减',
      core: 'physics.soundAttenuation + fauna.triggerStampede',
      know: ['贴脸惊扰最有效：驱赶要逼近，不是远远喊。', '隔着半坡的喊声只剩边角余力。', '多人齐喊强度叠加——人多声大。'] },
    { id: 4,
      method: '动量冲量 / 动能分摊',
      formula: 'dmg = ke/15000',
      application: '滚石撞击伤害（砸着人是场祸）',
      core: 'physics.personHitDamage + construction.releaseBoulder',
      know: ['别站在滚落路径下方——警告不是装饰。', '撞击伤害来自石头动能，与谁拉的无关。'] },
    { id: 5,
      method: '臂做功模型',
      formula: 'E = 0.5·m_eff·v0^2',
      application: '投掷初速：品质、疲劳决定初速',
      core: 'physics.throwSpeed',
      know: ['好矛就是更远的矛：品质不止准，还决定够得着够不着。', '歇好了再投：疲劳直接换算成射程损失。'] },
    { id: 6,
      method: '动能转伤害 × 穿透率',
      formula: 'dmg = 20×(ke/169J)×pen',
      application: '掷矛杀伤：皮薄兽放倒、厚皮兽只添伤',
      core: 'physics.damageFromImpact / throwDamage',
      know: ['投矛杀不了猛犸——厚皮是天然甲胄，猛犸要靠坑、围猎、惊扰分割。', '投矛是中型兽的正解：鹿、马、羚一矛放倒。'] },
    { id: 7,
      method: '惊扰强度映射',
      formula: 's = 0.3+(ke/3e5)×0.9',
      application: '滚石惊扰强度由物理量决定（非硬编码）',
      core: 'physics.scareStrengthFromKe',
      know: ['惊扰强不强，看坡选得对不对：陡坡上是山崩地裂，缓坡上只撼动灌木。'] },
    { id: 8,
      method: '坡度场与海拔场',
      formula: 'slopeOf(x,y) · boulder 15-30°',
      application: '选址：滚石陡坎带、陷坑缓地、落石适坡（全部读真实坡度）',
      core: 'layers.slopeOf / elev',
      know: ['会看坡等于会选址：滚石只在陡坎带、山麓（十五度以上）。', '海拔差就是温度差：北境高原冻土、南境低地暖——过冬往哪走，看海拔。', '同坐标永远同读数：今天看的坡，明天来还是这个坡。'] },
    { id: 9,
      method: '运动学',
      formula: 'v = Δs/Δt',
      application: '玩家移动、兽群游荡、惊逃、迁徙',
      core: 'explore / fauna.KINDS',
      know: ['惊扰后兽群朝远离声源方向逃，且近处逃得更远——把陷坑放在惊逃方向上。', '鹿惊逃你跑不过它——要靠陷阱和地形。', '斜着走比直走远——步距按勾股量。'] },
    { id: 10,
      method: '开发与验证参考',
      formula: 'SI · 1px=5m · ±2%',
      application: '物理引擎纪律：统一单位、比例尺、能量守恒可复算',
      core: 'server/physics.js + _verify_h8_physics.js',
      know: ['这个世界的每一块石头、每一根矛，背后都是你熟悉的公式——会用数学的人，活得更久。'] }
  ];
  return rows;
}

/** species：族群/生物图鉴（fauna 生成卡 + 习性/危险/密度叙事化） */
function publicSpecies() {
  const cards = fauna.GENERATION_CARDS || {};
  const caps = fauna.HERD_CAPACITY || {};
  const kinds = fauna.KINDS || {};
  const out = [];
  for (const [kind, card] of Object.entries(cards)) {
    const regions = [];
    for (const b of card.boxes || []) {
      const r = regionOf((b[1] + b[3]) / 2);
      if (!regions.includes(r)) regions.push(r);
    }
    out.push({
      kind,
      label: (kinds[kind] && kinds[kind].label) || kind,
      regions,
      needsWater: !!card.needsWater,
      densityText: DENSITY_TEXT[card.density] || '行踪不定',
      dangerText: DANGER_TEXT[card.danger] || '未知',
      habit: BEAST_HABIT[kind] || '荒原上的走兽，各有各的活法。',
      hunt: card.hunt || '',
      loot: card.loot || [],
      capacity: caps[kind] || null,
      large: !!(kinds[kind] && kinds[kind].large)
    });
  }
  out.sort((a, b) => (b.large - a.large) || a.label.localeCompare(b.label, 'zh'));
  return out;
}

/** materials：材料/工具图鉴（detailCards 详情卡 + 材料通用获取来源聚合） */
function publicMaterials() {
  const cards = detailCards.CARDS || {};
  const list = [];
  const materialSources = {};
  for (const [key, card] of Object.entries(cards)) {
    list.push({
      key,
      title: card.title || key,
      body: card.body || [],
      steps: card.steps || [],
      hint: card.hint || null
    });
    for (const m of card.materials || []) {
      if (!m || !m.name) continue;
      if (!materialSources[m.name]) materialSources[m.name] = [];
      if (m.source && !materialSources[m.name].includes(m.source)) materialSources[m.name].push(m.source);
    }
  }
  list.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  return {
    cards: list,
    materials: Object.keys(materialSources).sort((a, b) => a.localeCompare(b, 'zh'))
      .map(name => ({ name, sources: materialSources[name] }))
  };
}

/** landmarks：地图知识（命名地标 + 地形带） */
function publicLandmarks() {
  const slope = layers.BAND_SLOPE || {};
  const veg = layers.VEG || {};
  const order = ['region_north', 'region_midN', 'region_midS', 'region_south'];
  const bands = [];
  for (const key of order) {
    const v = veg[key];
    if (!v) continue;
    bands.push({
      key,
      name: BAND_NAME[key] || key,
      veg: v.veg,
      detail: v.detail,
      slopeFeel: slopeFeel(slope[key] ?? 13)
    });
  }
  return { landmarks: landmarks(), bands };
}

/** tutorial：已授技能（skills.SKILLS + 说明） */
function publicTutorial() {
  const SKILLS = skillsMod.SKILLS || {};
  const out = Object.entries(SKILLS).map(([key, s]) => ({
    key,
    label: s.label || key,
    isObservation: true,
    note: SKILL_NOTE[key] || '荒原上用得上的一门见识。',
    needsTeaching: Array.isArray(s.cmd) && s.cmd.length > 0
  }));
  return {
    observationSkills: out,
    craftNote: '制作工艺不走"学一次就会"，要亲手做（教 / 试做流）：族中长者演示过、或玩家当面教你，才会做；做得多才熟。'
  };
}

// ============ 玩家私有（token 门禁，由 index.js 路由先鉴权再传 player） ============

/** skills：该玩家的私有技能库（F7 research 成果：研究/教过的配方） */
function playerSkills(player) {
  const ps = (player && player.privateSkills) || {};
  return Object.values(ps).map(s => ({
    name: s.name || '',
    desc: s.desc || '',
    materials: s.materials || [],
    stages: s.stages || [],
    madeCount: s.madeCount || 0,
    taughtTo: (s.taughtTo || []).length
  }));
}

/** discovery：该玩家的探索进度（marks：已点亮地标 / 已确认资源） */
function playerDiscovery(player) {
  const confirmed = (player && player.marks && player.marks.confirmed) || [];
  const landmarksSeen = confirmed.filter(m => m.type === 'landmark')
    .map(m => ({ name: m.name, x: m.x, y: m.y, metersX: Math.round(m.x * 5), metersY: Math.round(m.y * 5) }));
  const resources = confirmed.filter(m => m.type !== 'landmark')
    .map(m => ({ name: m.name || m.id, type: m.type || 'resource', x: m.x, y: m.y }));
  return {
    landmarkCount: landmarksSeen.length,
    resourceCount: resources.length,
    landmarksSeen,
    resources
  };
}

// ============ 研究台（W3）：Web 端并行研究玩法 ============
// ---------------------------------------------------------------------------
// 定位：知识中心独立页里的「研究台」tab——选一个主题、扣一点手边料、放上一段时间，
//       完了来领一份研究报告（落进「研究报告记事」回看）。它是 F7「研究 <做法>」命令的
//       Web 并行入口，但**不复用** F7 的配方模板（那是私门手艺解锁）；这里只是"把已知
//       的知识再嚼一遍、整理成自己的笔记"，产出是叙事报告，不解锁配方。
// 持久化：独立文件 world/workshop-research.json（store.writeJsonAtomic 原子落盘），
//       键 = playerId。进程重启不丢。
// 资源：扣 player.materials（与采集/工艺同一把资源账）。扣减由本函数就地改 player 对象，
//       路由层在拿到 ok 后调 world.savePlayer 落盘（workshop.js 不持有 world 引用）。
const RESEARCH_FILE = path.join(dataRoot(), 'world', 'workshop-research.json');

// 每个研究主题类别的消耗与时长（默认值；start 时 body.durationMs 可在窄区间内微调）
const CATEGORY_COST = {
  physics:   { cost: { wood: 1, fiber: 1 }, durationMs: 120000 }, // 围火复盘：烧柴 + 捆记笔记的皮条
  species:   { cost: { flint: 1, rope: 1 }, durationMs: 150000 }, // 追踪复盘：打火 + 拴记号的绳
  landmark:  { cost: { wood: 1, shell: 1 }, durationMs: 100000 } // 踏勘复盘：篝火 + 串贝壳记数
};
// 材料 key → 中文名（与 world.js MATERIAL_LABEL 同口径；只收研究台用到的几种）。
// 前端不再把英文 key（wood/fiber…）端给玩家，由后端拼好 costText（铁律 1：不弹裸数）。
const MATERIAL_LABEL = {
  wood: '直木柄', fiber: '草筋', flint: '燧石', rope: '皮绳', shell: '贝'
};
const CN_DIGIT = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnSmall(n) { return n <= 10 ? (n === 10 ? '十' : CN_DIGIT[n]) : String(n); }
function costText(cost) {
  return Object.entries(cost || {})
    .map(([k, v]) => (v > 1 ? cnSmall(v) + ' 份' : '') + (MATERIAL_LABEL[k] || k))
    .join('、');
}
// 时长钳制策略：
//   线上（默认，不设 RESEARCH_ALLOW_SHORT）：玩家不能靠 body.durationMs 把研究压短于该主题默认时长。
//     这是为了堵 verify 留的口子——客户端乱填 durationMs=1000 会一秒完成研究。
//     短于默认一律钳回默认；允许把时长拉长到 DURATION_MAX（10 分钟）。
//   测试/verify 环境（RESEARCH_ALLOW_SHORT=1）：放开到 [DURATION_MIN=1s, DURATION_MAX=10min]，
//     便于 _verify_workshop_research.js 1 秒跑通一桩全流程。
// 注意：start 仍接受 durationMs 字段（API 契约不变），线上只是把它钳制到合理下限。
const DURATION_MIN = 1000;      // 测试模式下允许的最短时长（verify 用）
const DURATION_MAX = 600000;    // 最长 10 分钟，防客户端乱填
const RESEARCH_ALLOW_SHORT = process.env.RESEARCH_ALLOW_SHORT === '1';

let _researchStore = null;
function loadResearch() {
  if (_researchStore) return _researchStore;
  fs.mkdirSync(path.dirname(RESEARCH_FILE), { recursive: true });
  const raw = persist.readJson(RESEARCH_FILE, '[workshop] 研究台');
  _researchStore = (raw && typeof raw === 'object') ? raw : {};
  if (!_researchStore.players || typeof _researchStore.players !== 'object') _researchStore.players = {};
  return _researchStore;
}
function saveResearch() {
  persist.writeJsonAtomic(RESEARCH_FILE, loadResearch(), '[workshop] 研究台');
}
function bucketFor(playerId) {
  const s = loadResearch();
  if (!s.players[playerId]) s.players[playerId] = { active: [], done: [] };
  if (!Array.isArray(s.players[playerId].active)) s.players[playerId].active = [];
  if (!Array.isArray(s.players[playerId].done)) s.players[playerId].done = [];
  return s.players[playerId];
}
function genId() {
  return 'rs_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}
function materialsOf(player) {
  if (!player.materials || typeof player.materials !== 'object') player.materials = {};
  return player.materials;
}

/** 研究主题目录：从公开参考书模块里抽题，前端「研究台」选择用。 */
function researchTopics() {
  const out = [];
  for (const row of publicPhysics()) {
    out.push({
      id: 'physics-' + row.id, category: 'physics', title: row.method,
      desc: row.application, know: row.know,
      cost: (CATEGORY_COST.physics.cost), costText: costText(CATEGORY_COST.physics.cost),
      durationMs: CATEGORY_COST.physics.durationMs
    });
  }
  for (const s of publicSpecies()) {
    out.push({
      id: 'species-' + s.kind, category: 'species', title: s.label,
      desc: `栖息于${(s.regions || []).join('、')}；${s.danger || '习性未定'}。猎法：${s.hunt || '——'}。`,
      know: [s.hunt, s.loot && '可得：' + (Array.isArray(s.loot) ? s.loot.join('、') : s.loot)].filter(Boolean),
      cost: CATEGORY_COST.species.cost, costText: costText(CATEGORY_COST.species.cost),
      durationMs: CATEGORY_COST.species.durationMs
    });
  }
  for (const l of publicLandmarks().landmarks) {
    out.push({
      id: 'landmark-' + l.id, category: 'landmark', title: l.name,
      desc: l.fragment || l.desc || '一处值得记下的地方。',
      know: [l.desc].filter(Boolean),
      cost: CATEGORY_COST.landmark.cost, costText: costText(CATEGORY_COST.landmark.cost),
      durationMs: CATEGORY_COST.landmark.durationMs
    });
  }
  return out;
}
function findTopic(topicId) {
  if (!topicId) return null;
  return researchTopics().find(t => t.id === topicId) || null;
}

/** 把一条研究记录带上实时进度（不下发内部 ownerId 给前端列表，详情由路由鉴权后判断）。 */
function withProgress(rec, now) {
  const elapsed = Math.max(0, now - rec.startedAt);
  const progress = rec.collected ? 1 : Math.min(1, elapsed / Math.max(1, rec.durationMs));
  return {
    id: rec.id, topicId: rec.topicId, category: rec.category, title: rec.title,
    startedAt: rec.startedAt, durationMs: rec.durationMs,
    progress, done: !rec.collected && progress >= 1,
    collected: !!rec.collected, collectedAt: rec.collectedAt || null,
    report: rec.collected ? rec.report : null
  };
}

/**
 * 发起研究：校验 → 扣料 → 落一条 active。
 * @param {object} player  路由已鉴权出的玩家对象（就地扣 materials）
 * @param {object} body    { topicId, durationMs? }
 * @param {number} now
 * @returns {{ok:true, research}|{ok:false, error:string, status:number}}
 */
function researchStart(player, body, now) {
  if (!player || !player.id) return { ok: false, error: '没有这个角色。', status: 401 };
  body = body || {};
  const topic = findTopic(body.topicId);
  if (!topic) return { ok: false, error: '选一个研究主题。', status: 400 };

  const bucket = bucketFor(player.id);
  // 同一主题进行中不重复发起
  const dup = bucket.active.find(r => r.topicId === topic.id && !r.collected);
  if (dup) return { ok: false, error: '这个主题你已经在研究了——等这一桩落了笔再说。', status: 409 };

  let durationMs = Number(body.durationMs) > 0 ? Number(body.durationMs) : topic.durationMs;
  if (RESEARCH_ALLOW_SHORT) {
    // 测试模式：窄区间覆盖（[1s, 10min]），verify 用 1s 秒完成
    durationMs = Math.max(DURATION_MIN, Math.min(DURATION_MAX, Math.round(durationMs)));
  } else {
    // 线上：不能短于该主题默认时长（防客户端压到 1 秒秒完成），但允许拉长到上限
    durationMs = Math.max(topic.durationMs, Math.min(DURATION_MAX, Math.round(durationMs)));
  }

  const mats = materialsOf(player);
  for (const [k, v] of Object.entries(topic.cost)) {
    if ((mats[k] || 0) < v) {
      return { ok: false, error: `手边的「${MATERIAL_LABEL[k] || k}」不够——研究要烧一把料，先去凑些来。`, status: 400 };
    }
  }
  // 扣料（先校验后扣，原子语义：校验不过不动账）
  for (const [k, v] of Object.entries(topic.cost)) mats[k] -= v;

  const rec = {
    id: genId(), ownerId: player.id,
    topicId: topic.id, category: topic.category, title: topic.title,
    cost: Object.assign({}, topic.cost),
    startedAt: now, durationMs,
    collected: false, report: null, collectedAt: null
  };
  bucket.active.push(rec);
  saveResearch();
  return { ok: true, research: withProgress(rec, now) };
}

/** 进行中的研究列表（含实时进度）。 */
function researchActive(player, now) {
  if (!player || !player.id) return { ok: false, error: 'no_player', status: 401 };
  const bucket = bucketFor(player.id);
  // 把已到时未领的留在 active 里（前端领报告后才移入 done），done:true 即"可领"
  return { ok: true, items: bucket.active.map(r => withProgress(r, now)) };
}

/** 已领取的研究报告（研究报告记事）。 */
function researchDone(player) {
  if (!player || !player.id) return { ok: false, error: 'no_player', status: 401 };
  const bucket = bucketFor(player.id);
  return { ok: true, items: bucket.done.slice().reverse().map(r => withProgress(r, Date.now())) };
}

/** 单个研究详情。跨玩家 → 403。 */
function findRecordGlobal(id) {
  const s = loadResearch();
  for (const [pid, b] of Object.entries(s.players || {})) {
    const rec = (b.active || []).find(r => r.id === id) || (b.done || []).find(r => r.id === id);
    if (rec) return { rec, bucket: b };
  }
  return null;
}
function researchGet(player, id, now) {
  if (!player || !player.id) return { ok: false, error: 'no_player', status: 401 };
  const found = findRecordGlobal(id);
  if (!found) return { ok: false, error: '没有这一桩研究。', status: 404 };
  if (found.rec.ownerId !== player.id) return { ok: false, error: '那是别人的研究，翻不得。', status: 403 };
  return { ok: true, research: withProgress(found.rec, now) };
}

/**
 * 领取研究报告。已完成（到时）才可领；重复领取幂等（返回已生成的同一份报告）。
 */
function researchCollect(player, id, now) {
  if (!player || !player.id) return { ok: false, error: 'no_player', status: 401 };
  const found = findRecordGlobal(id);
  if (!found) return { ok: false, error: '没有这一桩研究。', status: 404 };
  const rec = found.rec, bucket = found.bucket;
  if (rec.ownerId !== player.id) return { ok: false, error: '那是别人的研究，翻不得。', status: 403 };
  if (rec.collected) {
    return { ok: true, already: true, research: withProgress(rec, now) }; // 幂等
  }
  if (now - rec.startedAt < rec.durationMs) {
    return { ok: false, error: '这一桩还没研究完——火候未到，别急着收笔。', status: 400 };
  }
  // 生成研究报告（叙事，基于主题内容）
  const topic = findTopic(rec.topicId) || { title: rec.title, know: [] };
  rec.collected = true;
  rec.collectedAt = now;
  rec.report = {
    title: `研究札记 · ${rec.title}`,
    lines: [
      `主题：${rec.title}（${categoryLabel(rec.category)}）。`,
      ...(Array.isArray(topic.know) ? topic.know.filter(Boolean).map(k => '· ' + k) : []),
      '这一笔记下了你自己的复盘——料也烧了，时间也花了，下回再遇上，心里有数。'
    ]
  };
  // 从 active 移到 done
  bucket.active = bucket.active.filter(r => r.id !== id);
  bucket.done.push(rec);
  saveResearch();
  return { ok: true, already: false, research: withProgress(rec, now) };
}
function categoryLabel(c) {
  return c === 'physics' ? '物理与运动' : c === 'species' ? '走兽与栖息' : c === 'landmark' ? '地形与地标' : '研究';
}

// ============ 知识库（W4）：十一门学科引路入门 + 查阅活跃度 ============
// ---------------------------------------------------------------------------
// 定位：工作室「知识库」tab——列出 docs/14-知识库/ 的十一门学科引路入门文档，
//       玩家点击查阅，服务端记录查阅事件，持久化到 workshop-knowledge.json。
// 活跃度：每学科显示被查阅总次数与最近查阅时间；个人最近查阅（自己的轨迹）、
//       全局最近查阅（其他族人的轨迹）浮出显示。
// 铁律：token 门禁（仿 notebookGate peekIdentity 无副作用）、读无副作用、
//       面向玩家的叙事文案零裸阿拉伯数字（汉字数字化由前端渲染层负责）。
const KNOWLEDGE_DIR = path.join(__dirname, '..', 'docs', '14-知识库'); // digit-ok: 目录路径标识符（十四号目录）
const KNOWLEDGE_FILE = path.join(dataRoot(), 'world', 'workshop-knowledge.json');
const KNOWLEDGE_VIEW_CAP = 5000; // 查阅记录上限，防无限增长

// 十一门学科清单（与 docs/14-知识库/README.md 同源；id 为英文键，title/desc 为玩家可见中文）
// digit-ok: 以下 file 字段为 docs/14-知识库/ 下的文件路径标识符，含结构性序号，非玩家可见叙事文案
const KNOWLEDGE_SUBJECTS = [
  { id: 'physics',     num: '零一', title: '物理学',                 file: '学科-01-物理学-引路入门.md',               desc: '掷矛、滚石、声学、坡度场——世界背后的底层规矩', image: '14-KB-Physics.png' }, // digit-ok: 文件路径
  { id: 'math',        num: '零二', title: '数学·几何与测量',        file: '学科-02-数学几何与测量-引路入门.md',        desc: '坡度角、仰角、勾股、查表——读懂地图的眼睛',         image: '14-KB-Math-Geometry.png' }, // digit-ok: 文件路径
  { id: 'astronomy',   num: '零三', title: '天文学·观星与节气',      file: '学科-03-天文学-引路入门.md',                 desc: '日影、月相、亮星、节气——天上的规矩',               image: '14-KB-Astronomy.png' }, // digit-ok: 文件路径
  { id: 'calendar',    num: '零四', title: '历法·纪时与置闰',        file: '学科-04-历法纪时与置闰-引路入门.md',         desc: '阴阳合历、十九年七闰、绳表记数——日子怎么数',       image: '14-KB-Calendar.png' }, // digit-ok: 文件路径
  { id: 'ecology',     num: '零五', title: '生态学·动物行为',        file: '学科-05-生态学动物行为-引路入门.md',         desc: '迁徙、觅食、饮水、惊逃——兽群的活法',               image: '14-KB-Ecology.png' }, // digit-ok: 文件路径
  { id: 'archaeology', num: '零六', title: '考古学·人类演化',        file: '学科-06-考古学人类演化-引路入门.md',         desc: '旧石器、工具演进、狩猎采集——人是怎么来的',         image: '14-KB-Archaeology.png' }, // digit-ok: 文件路径
  { id: 'geology',     num: '零七', title: '地质学·地貌与河道',      file: '学科-07-地质学地貌与河道-引路入门.md',       desc: '高原、河谷、阶地、河道——脚下的大地',               image: '14-KB-Geology.png' }, // digit-ok: 文件路径
  { id: 'botany',      num: '零八', title: '植物学·粟作与物候',      file: '学科-08-植物学粟作与物候-引路入门.md',       desc: '粟作、物候、采集、纤维——草木的学问',               image: '14-KB-Botany.png' }, // digit-ok: 文件路径
  { id: 'craft',       num: '零九', title: '材料工艺·石器与用火',    file: '学科-09-材料工艺石器与用火-引路入门.md',     desc: '打制石器、用火、骨器、编织——手边的工艺',           image: '14-KB-Material-Craft.png' }, // digit-ok: 文件路径
  { id: 'climate',     num: '一零', title: '气候气象·冰期与过冬',    file: '学科-10-气候气象冰期与过冬-引路入门.md',     desc: '冰期间冰期、坝上小气候、过冬——天候的学问',         image: '14-KB-Climate.png' }, // digit-ok: 文件路径
  { id: 'medicine',    num: '一一', title: '医学·草药与伤病',        file: '学科-11-医学草药与伤病-引路入门.md',         desc: '草药、外伤、冻伤、预防——身上的伤病',               image: '14-KB-Medicine.png' } // digit-ok: 文件路径
];
// 文档配图静态基址（server/index.js 已挂 /docs-images -> docs/images）
const KNOWLEDGE_IMAGE_BASE = '/docs-images/';
function knowledgeImageUrl(sub) {
  return sub && sub.image ? KNOWLEDGE_IMAGE_BASE + encodeURI(sub.image) : '';
}

// 生态学科映射（D2 knowledge_seek_ecology 神经元的 L0 数据源）：
//   玩家查阅下列任一学科时，除记通用 knowledge_view 外，另记一条 L0 事件
//   'knowledge_seek_ecology'，subject 为生态子学科 id——供 L3 actionConsensus 聚合出
//   D1 ecology_consensus 的 GROUP_ECOLOGY_CONSENSUS 群体信号。
//   只收白名单子学科 id（与 behavior-log extra.subject 白名单一致），不塞任何自由文本。
const ECOLOGY_SUBJECT_MAP = {
  ecology: 'animal_behavior',   // 生态学·动物行为
  botany: 'plant_phenology',    // 植物学·粟作与物候（植物物候）
  climate: 'season_climate'     // 气候气象·冰期与过冬（季节气候）
};

let _knowledgeStore = null;
function loadKnowledge() {
  if (_knowledgeStore) return _knowledgeStore;
  fs.mkdirSync(path.dirname(KNOWLEDGE_FILE), { recursive: true });
  const raw = persist.readJson(KNOWLEDGE_FILE, '[workshop] 知识库');
  _knowledgeStore = (raw && typeof raw === 'object') ? raw : {};
  if (!Array.isArray(_knowledgeStore.views)) _knowledgeStore.views = [];
  return _knowledgeStore;
}
function saveKnowledge() {
  persist.writeJsonAtomic(KNOWLEDGE_FILE, loadKnowledge(), '[workshop] 知识库');
}

/** 知识库列表 + 活跃度（个人最近查阅 + 全局最近查阅 + 每学科查阅统计） */
function knowledgeList(player) {
  const s = loadKnowledge();
  const pid = player && player.id;
  // 每学科聚合：总查阅次数 + 最近查阅时间
  const perSubject = {};
  for (const sub of KNOWLEDGE_SUBJECTS) perSubject[sub.id] = { count: 0, lastAt: null };
  for (const v of s.views) {
    const agg = perSubject[v.subjectId];
    if (!agg) continue;
    agg.count++;
    if (!agg.lastAt || v.at > agg.lastAt) agg.lastAt = v.at;
  }
  // 个人最近查阅（最多五条，按时间倒序）
  const personal = pid
    ? s.views.filter(v => v.playerId === pid).sort((a, b) => b.at - a.at).slice(0, 5)
        .map(v => ({ subjectId: v.subjectId, at: v.at }))
    : [];
  // 全局最近查阅（最多八条，按时间倒序；标注是否自己）
  const global = s.views.slice().sort((a, b) => b.at - a.at).slice(0, 8)
    .map(v => ({ subjectId: v.subjectId, at: v.at, self: !!(pid && v.playerId === pid) }));
  return {
    subjects: KNOWLEDGE_SUBJECTS.map(sub => ({
      id: sub.id, num: sub.num, title: sub.title, desc: sub.desc,
      image: knowledgeImageUrl(sub),
      viewCount: perSubject[sub.id].count,
      lastViewedAt: perSubject[sub.id].lastAt
    })),
    personalRecent: personal,
    globalRecent: global
  };
}

/** 记录一次查阅事件（有副作用：写盘） */
function knowledgeView(player, subjectId, now) {
  if (!player || !player.id) return { ok: false, error: '没有这个角色。', status: 401 };
  const sub = KNOWLEDGE_SUBJECTS.find(s => s.id === subjectId);
  if (!sub) return { ok: false, error: '没有这门学问。', status: 404 };
  const s = loadKnowledge();
  s.views.push({ playerId: player.id, subjectId, at: now });
  if (s.views.length > KNOWLEDGE_VIEW_CAP) s.views = s.views.slice(-KNOWLEDGE_VIEW_CAP);
  // L0 行为采集：记一次查阅（只记学科 id，不记任何自由文本）
  try { behaviorLog.record(player, 'knowledge_view', true, { subject: subjectId }); } catch {}
  // L0 行为采集（D2 knowledge_seek_ecology 数据源）：生态学科查阅 → 另记一条
  //   knowledge_seek_ecology，subject 为生态子学科 id。try/catch 兜底——埋点失败
  //   绝不影响查阅主流程（与上面 knowledge_view 同纪律）。
  const ecoSub = ECOLOGY_SUBJECT_MAP[subjectId];
  if (ecoSub) {
    try { behaviorLog.record(player, 'knowledge_seek_ecology', true, { subject: ecoSub }); } catch {}
  }
  // L4 C1 认知对齐：记一条"玩家查阅了这门学问"的对齐信号（只写校正日志，不改神经元权重；
  //   try/catch 兜底——校正模块任何异常都不许影响主流程）
  try { correction.markAligned(player.id, subjectId, 'knowledge_view', 'inferred'); } catch {}
  // D4：markDeviation 生产调用点——共识率过低（没什么人查这门学问）时记一条 below 偏差。
  //   节流：每学科每天最多记一条，避免同一个 subject 被反复刷。
  try {
    const rate = consensus.knowledgeViewConsensus(subjectId);  // 0-100
    if (rate > 0 && rate < 15) {
      const today = new Date().toDateString();
      const key = subjectId + '|' + today;
      if (!_deviationLoggedToday.has(key)) {
        _deviationLoggedToday.add(key);
        correction.markDeviation('knowledge_view', { subject: subjectId },
          rate / 100, 0.30 /* 基线：期望 30% 玩家查过 */, 'inferred', 'below');
      }
    }
  } catch {}
  // C2 · L4 显式条目 ⇄ 知识项：玩家查阅这门学问 ⇒ 作为载体挂上 lore_subject 知识项。
  //   同 subject 幂等合并（emit 按 topic 'lore:<subjectId>' 合并 carriers）；传播 scope=cultural（代际教学）。
  //   ⛔ try/catch 兜底：知识账本登记失败绝不影响查阅主流程与返回值。
  try {
    if (knowledgeMod) {
      knowledgeMod.emit({
        kind: knowledgeMod.KIND.LORE_SUBJECT,
        topic: 'lore:' + subjectId,
        payload: { subjectId, title: sub.title, num: sub.num },
        carriers: [{ kind: 'player', id: String(player.id) }],
        propagation: { scope: knowledgeMod.SCOPE.CULTURAL, latencyMs: 0, trigger: knowledgeMod.TRIGGER.TEACHING },
        nowMs: now
      });
    }
  } catch {}
  saveKnowledge();
  return { ok: true };
}

/** 读取单篇学科文档（md 原文，由前端渲染为可读 HTML） */
function knowledgeDoc(subjectId) {
  const sub = KNOWLEDGE_SUBJECTS.find(s => s.id === subjectId);
  if (!sub) return { ok: false, error: '没有这门学问。', status: 404 };
  const filePath = path.join(KNOWLEDGE_DIR, sub.file);
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { ok: false, error: '这卷典籍还没刻到石上——稍后再来。', status: 404 };
  }
  return { ok: true, subject: { id: sub.id, num: sub.num, title: sub.title, image: knowledgeImageUrl(sub) }, content };
}

module.exports = {
  publicPhysics, publicSpecies, publicMaterials, publicLandmarks, publicTutorial,
  playerSkills, playerDiscovery,
  regionOf,
  // 研究台（W3）
  researchTopics, researchStart, researchActive, researchDone, researchGet, researchCollect,
  // 知识库（W4）
  knowledgeList, knowledgeView, knowledgeDoc, KNOWLEDGE_SUBJECTS, ECOLOGY_SUBJECT_MAP,
  _internal: { DANGER_TEXT, DENSITY_TEXT, BEAST_HABIT, SKILL_NOTE, slopeFeel }
};
