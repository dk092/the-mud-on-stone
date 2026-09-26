'use strict';
// ======================================================================
// nameSemantics.js — 结构化拆词 + 称呼语义训练样本（方案 A：结构化拆词）
// ----------------------------------------------------------------------
// 为什么是"拆词"而不是 embedding：AGENTS.md 设计定案——不做向量化，
//   把认领的称呼拆成"方位词 / 特征词 / 身份词"三个固定槽位，
//   再关联到"角色所处场景 + 角色身份信息"，形成训练样本沉淀，
//   反哺观察系统生成更贴合的描述。
//
// 拆词策略：从左到右贪心匹配。
//   · 方位词通常在词首（"溪畔""洞边"）；
//   · 身份词通常在词尾（"者""手""长"）；
//   · 中间剩下的就是特征词（石磨、望风、采果…）。
//
// 训练样本持久化到 .data/nameSemantics.json（走 store.js 原子写）。
// ======================================================================

const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const explore = require('./explore');

// —— 词槽表（内置默认池；loadEtymologyFromDoc 可从外部文档扩充）——
const LOCATION_WORDS = ['溪', '洞', '岩', '坡', '谷', '原', '林', '滩', '北', '南', '东', '西', '上', '下', '边', '旁', '口', '畔'];
const FEATURE_WORDS = ['石', '水', '火', '风', '山', '河', '草', '花', '鸟', '兽', '鱼', '日', '月', '星', '云', '雨', '雪', '磨', '猎', '采', '织', '烧', '打', '追', '守', '望', '听', '高', '矮', '胖', '瘦', '快', '慢', '勇', '怯', '聪', '钝'];
const IDENTITY_WORDS = ['者', '人', '手', '师', '长', '头', '客', '童', '叟', '妇', '娘'];

// 可变词源池（loadEtymologyFromDoc 时往这里塞）
let EXTRA_LOCATION = [];
let EXTRA_FEATURE = [];
let EXTRA_IDENTITY = [];

function locationSet() { return new Set([...LOCATION_WORDS, ...EXTRA_LOCATION]); }
function featureSet() { return new Set([...FEATURE_WORDS, ...EXTRA_FEATURE]); }
function identitySet() { return new Set([...IDENTITY_WORDS, ...EXTRA_IDENTITY]); }

// —— 训练样本内存缓存（持久化到 .data/nameSemantics.json）——
const SAMPLE_FILE = path.join(dataRoot(), 'nameSemantics.json');
let samples = [];

/**
 * 结构化拆词：把一个称呼拆成 { location, feature, identity } 三个槽位。
 * @param {string} name
 * @returns {{raw:string, slots:{location:string,feature:string,identity:string}, confidence:number}}
 */
function parseName(name) {
  const raw = String(name || '').trim();
  const locSet = locationSet(), featSet = featureSet(), idSet = identitySet();
  const chars = [...raw];
  let location = '', feature = '', identity = '';
  let consumed = new Array(chars.length).fill(false);

  // 1) 词尾身份词：从右往左贪心中文身份字（通常 1 字，偶有 2 字叠用）
  for (let i = chars.length - 1; i >= 0; i--) {
    if (consumed[i]) break;
    if (idSet.has(chars[i])) { identity = chars[i] + identity; consumed[i] = true; }
    else break;
  }

  // 2) 词首方位词：从左往右贪心（通常 1-2 字）
  for (let i = 0; i < chars.length; i++) {
    if (consumed[i]) break;
    if (locSet.has(chars[i])) { location += chars[i]; consumed[i] = true; }
    else break;
  }

  // 3) 中间剩余 = 特征词（能在特征表里命中的字优先，其余原样保留）
  for (let i = 0; i < chars.length; i++) {
    if (consumed[i]) continue;
    feature += chars[i];
  }

  // 置信度：三个槽位都命中词表 = 1；缺一个槽 = 0.6；只有一个槽 = 0.3
  let confidence = 0;
  if (location) confidence += 0.3;
  if (feature && [...feature].some(c => featSet.has(c))) confidence += 0.4;
  else if (feature) confidence += 0.15;
  if (identity) confidence += 0.3;
  confidence = Math.min(1, confidence);

  return { raw, slots: { location, feature, identity }, confidence };
}

/** 由 player.y 推三带名（与 world.js regionName 同口径，避免循环依赖这里复制一份） */
function regionOfY(y) {
  if (y < 165) return '北境冻土高原';
  if (y < 330) return '中部荒原过渡带';
  return '南境河谷林地';
}

/** 由 player 对象推断当前场景（样本关联用） */
function buildScene(player) {
  // nearWater：player 自己确认过的泉眼/河在 300px 内（知识私有，符合"他在哪起的名"）
  let nearWater = false;
  const marks = (player.marks && player.marks.confirmed) || [];
  for (const m of marks) {
    if (!['spring', 'river'].includes(m.type) && m.subtype !== 'spring' && m.subtype !== 'river') continue;
    const dx = (m.x || 0) - player.x, dy = (m.y || 0) - player.y;
    if (dx * dx + dy * dy <= 300 * 300) { nearWater = true; break; }
  }
  return {
    region: regionOfY(player.y || 0),
    nearWater,
    inShelter: !!(player.life && player.life.inShelter),
    night: explore.isNight(),
  };
}

/**
 * 构造一条训练样本。
 * @param {object} player  被命名的玩家
 * @param {{slots:object, confidence:number}} parsedName  parseName 的结果
 * @returns {{nameId:string, slots:object, scene:object, identity:object, createdAt:number}}
 */
function buildTrainingSample(player, parsedName) {
  return {
    nameId: player.id + '_' + (parsedName.raw || '') + '_' + Date.now(),
    slots: parsedName.slots,
    scene: buildScene(player),
    identity: {
      role: player.role || 'member',
      gender: player.gender || 'male',
      avatar: player.avatar || 'walker',
    },
    createdAt: Date.now(),
  };
}

/** 存一条样本（内存 + 持久化）。重复 nameId 去重。 */
function addSample(sample) {
  if (!sample || !sample.nameId) return;
  if (samples.some(s => s.nameId === sample.nameId)) return;
  samples.push(sample);
  // 防膨胀：最多留 2000 条，超出丢最老的
  if (samples.length > 2000) samples.shift();
  save();
}

/** 取匹配某场景的样本（region 相同即算匹配；nearWater/inShelter 作加分） */
function getSamplesForScene(scene) {
  if (!scene) return samples.slice();
  return samples.filter(s => s.scene && s.scene.region === scene.region);
}

/**
 * 利用该玩家已认领称呼的语义样本 + 同场景其他样本，增强观察描述。
 * 例：玩家叫"溪边石磨"，在溪边时描述更详细。
 * @param {object} targetPlayer  被观察的玩家
 * @param {string} baseDescription  基础观察描述
 * @returns {string}
 */
function enrichObservation(targetPlayer, baseDescription) {
  const naming = targetPlayer.naming;
  if (!naming || !naming.claimedName || !naming.semanticSlots) return baseDescription;
  const slots = naming.semanticSlots.slots || naming.semanticSlots;
  const scene = buildScene(targetPlayer);

  // 称呼里带方位词，且当前场景与方位吻合 → 补一句"名副其实"的细节
  let extra = '';
  if (slots.location) {
    const loc = slots.location;
    if ((loc.includes('溪') || loc.includes('水')) && scene.nearWater) {
      extra = '他常在水边蹲着，像是跟流水熟稔。';
    } else if ((loc.includes('洞') || loc.includes('口') || loc.includes('旁')) && scene.inShelter) {
      extra = '他窝在洞里角落，像一进门就能看见他。';
    } else if (loc.includes('林') && scene.region === '南境河谷林地') {
      extra = '他在树影里站着，几乎要跟林子融在一起。';
    } else if (loc.includes('坡') || loc.includes('原')) {
      extra = '他爱在开阔处待着，风一吹衣角就动。';
    }
  }
  // 特征词与当前行为吻合 → 补一句
  if (!extra && slots.feature) {
    if (slots.feature.includes('磨')) extra = '他手里摩挲着一块石头，像在找什么棱角。';
    else if (slots.feature.includes('望') || slots.feature.includes('守')) extra = '他时不时抬眼四下打量，像在替人望风。';
    else if (slots.feature.includes('猎') || slots.feature.includes('追')) extra = '他脚步很轻，眼睛老扫着草动的方向。';
    else if (slots.feature.includes('火')) extra = '他靠着余烬坐着，手心一直拢着火气。';
  }
  return extra ? `${baseDescription} ${extra}` : baseDescription;
}

// —— 持久化 ——
function save() {
  try {
    persist.writeJsonAtomic(SAMPLE_FILE, { savedAt: Date.now(), samples }, '[naming] 称呼语义样本');
  } catch (e) { /* .data 目录首次启动可能不存在，静默 */ }
}

function restore() {
  try {
    const data = persist.readJson(SAMPLE_FILE, '[naming] 称呼语义样本');
    if (data && Array.isArray(data.samples)) samples = data.samples;
  } catch (e) { samples = []; }
}

/**
 * 预留接口：从外部文档（docs/ 下命名史 md 的"可用于石器时代短名的命名模式清单"）
 * 加载词源单元。当前先内置默认池；docPath 存在时按行解析，行格式 "方位:溪,洞" / "特征:石,磨"。
 */
function loadEtymologyFromDoc(docPath) {
  if (!docPath) return;
  try {
    const fs = require('fs');
    if (!fs.existsSync(docPath)) return;
    const text = fs.readFileSync(docPath, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(方位|位置|location)\s*[:：]\s*(.+)$/i);
      if (m) { EXTRA_LOCATION = m[2].split(/[,，、]/).map(s => s.trim()).filter(Boolean); continue; }
      const f = line.match(/^\s*(特征|feature)\s*[:：]\s*(.+)$/i);
      if (f) { EXTRA_FEATURE = f[2].split(/[,，、]/).map(s => s.trim()).filter(Boolean); continue; }
      const i = line.match(/^\s*(身份|identity)\s*[:：]\s*(.+)$/i);
      if (i) { EXTRA_IDENTITY = i[2].split(/[,，、]/).map(s => s.trim()).filter(Boolean); continue; }
    }
  } catch (e) { /* 文档不存在或格式不对，用内置池即可 */ }
}

restore();

module.exports = {
  parseName, buildTrainingSample, addSample, getSamplesForScene, enrichObservation,
  save, restore, loadEtymologyFromDoc,
  LOCATION_WORDS, FEATURE_WORDS, IDENTITY_WORDS,
  _samples: () => samples,
};
