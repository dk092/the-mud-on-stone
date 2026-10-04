'use strict';
// ======================================================================
// naming.js — "玩家观察—称呼—认领"命名状态核心
// ----------------------------------------------------------------------
// 设计定案（不得改动原则）：
//   1. 创建角色不输入名字；新角色 name=null，由别的族人观察后给称呼。
//   2. 称呼由其他玩家在观察后给出：系统推荐 + 玩家自己输入。
//   3. 被喊玩家收到提醒，认领或否认；否认则等下一个称呼。
//      族群内所有人都用同一称呼呼喊该玩家——即使未认领，群体共识也事实生效。
//   4. 认领后：单人系统交互不显示玩家名称，玩家间交互显示称呼。
//
// 本模块只做"状态与规则"，不直接 emit socket——通知由调用方（index.js）
//   根据返回值决定发给谁。这样 naming 不耦合 socket，可被 _verify 直接驱动。
// ======================================================================

const explore = require('./explore');
const { filterName } = require('./nameFilter');
const semantics = require('./nameSemantics');

// 提议称呼的距离上限（px）：必须站得足够近、真的看清楚了才喊得出名字。
const PROPOSE_RANGE_PX = 30;
// 群体共识阈值：同区域在线玩家中，≥50% 提议同一称呼即事实生效。
const CONSENSUS_RATIO = 0.5;
// 同一玩家对同一目标的待决称呼上限（防刷屏）
const MAX_PENDING_PER_TARGET = 5;

// —— 头像 / 性别 / 分工的叙事名（观察描述用）——
const AVATAR_NAME = {
  spear: '持矛者', gather: '采果者', grind: '磨石者',
  fire: '守火者', scout: '望风者', walker: '负重者',
};
const GENDER_NAME = { male: '汉子', female: '女子' };

/** 给新角色初始化 naming 字段（幂等） */
function initNaming(player) {
  if (!player.naming) {
    player.naming = {
      claimedName: null,
      claimedAt: null,
      semanticSlots: null,   // parseName 结果（认领时填）
      pending: [],          // [{ fromId, name, proposedAt, observationSnapshot }]
      history: [],           // [{ name, fromId, claimedAt, deniedAt }]
      consensus: {},         // { [name]: [voterIds] }
    };
  }
  return player.naming;
}

/**
 * 提议称呼。
 * @param {object} fromPlayer  提议者（喊人的那个）
 * @param {object} targetPlayer 被称呼者
 * @param {string} name
 * @returns {{ok:boolean, error?:string}}
 */
function proposeName(fromPlayer, targetPlayer, name) {
  if (!fromPlayer || !targetPlayer) return { ok: false, error: '找不到族人。' };
  if (fromPlayer.id === targetPlayer.id) return { ok: false, error: '自己给自己起名，得先等别人看见你。' };

  const nm = initNaming(targetPlayer);
  // 已经有称呼了：不再接受新提议（改名是另一套未来玩法，本版不做）
  if (nm.claimedName) return { ok: false, error: '族人已经有称呼了。' };

  // 距离校验：必须真的站在跟前
  const d = explore.distancePx(fromPlayer.x, fromPlayer.y, targetPlayer.x, targetPlayer.y);
  if (d > PROPOSE_RANGE_PX) return { ok: false, error: '离得太远——你得先走到他跟前看清楚了，才好喊。' };

  // 安全过滤
  const trimmed = String(name || '').trim();
  const f = filterName(trimmed);
  if (!f.ok) {
    const reasonText = {
      insult: '这称呼不好听——换个像族人会叫的。',
      anachronism: '这词荒原上没人听得懂——换个像族人会叫的。',
      length: '称呼要两到六个字，太短太长都不像口口相传的名。',
      format: '称呼只用汉字，别夹数字、洋字码或记号。',
    }[f.reason] || '这称呼不成。';
    return { ok: false, error: reasonText };
  }

  // 去重：同一提议者对同一目标已提过这名，不再重复
  if (nm.pending.some(p => p.fromId === fromPlayer.id && p.name === trimmed)) {
    return { ok: false, error: '你已经给他起过这个称呼了，等他点头就是。' };
  }
  // 待决上限
  if (nm.pending.length >= MAX_PENDING_PER_TARGET) {
    return { ok: false, error: '他眼下同时被好几个人喊，先等他认下一个再说。' };
  }

  // 记录待决 + 共识投票
  nm.pending.push({
    fromId: fromPlayer.id,
    name: trimmed,
    proposedAt: Date.now(),
    observationSnapshot: describeTargetBrief(targetPlayer),
  });
  if (!nm.consensus[trimmed]) nm.consensus[trimmed] = [];
  if (!nm.consensus[trimmed].includes(fromPlayer.id)) nm.consensus[trimmed].push(fromPlayer.id);

  return { ok: true };
}

/**
 * 认领称呼。
 * @param {object} targetPlayer  被称呼者本人
 * @param {string} fromId        提议者 id
 * @param {string} name
 * @returns {{ok:boolean, error?:string, name?:string}}
 */
function claimName(targetPlayer, fromId, name) {
  const nm = initNaming(targetPlayer);
  const idx = nm.pending.findIndex(p => p.fromId === fromId && p.name === name);
  if (idx === -1) return { ok: false, error: '没有这个待认的称呼。' };

  const [entry] = nm.pending.splice(idx, 1);
  nm.claimedName = entry.name;
  nm.claimedAt = Date.now();
  // 结构化拆词 + 训练样本沉淀
  const parsed = semantics.parseName(entry.name);
  nm.semanticSlots = parsed;
  try {
    const sample = semantics.buildTrainingSample(targetPlayer, parsed);
    semantics.addSample(sample);
  } catch (e) { console.warn('[naming] 训练样本沉淀失败：', e.message); }
  // 其余待决称呼作废（一人一个称呼）
  nm.history.push({ name: entry.name, fromId, claimedAt: Date.now(), deniedAt: null });
  for (const rest of nm.pending) {
    nm.history.push({ name: rest.name, fromId: rest.fromId, claimedAt: null, deniedAt: Date.now() });
  }
  nm.pending = [];
  nm.consensus = {};
  return { ok: true, name: entry.name };
}

/**
 * 否认称呼。
 * @returns {{ok:boolean}}
 */
function denyName(targetPlayer, fromId, name) {
  const nm = initNaming(targetPlayer);
  const idx = nm.pending.findIndex(p => p.fromId === fromId && p.name === name);
  if (idx >= 0) {
    const [entry] = nm.pending.splice(idx, 1);
    nm.history.push({ name: entry.name, fromId, claimedAt: null, deniedAt: Date.now() });
  }
  return { ok: true };
}

/**
 * 检查群体共识：同区域在线玩家 ≥50% 提议同一称呼 → 事实生效。
 * @param {object} targetPlayer  被称呼者
 * @param {Array} nearbyOnlinePlayers  同区域在线玩家列表（含提议者与被称呼者）
 * @returns {string|null}  达成共识的称呼；未达成为 null
 */
function checkConsensus(targetPlayer, nearbyOnlinePlayers) {
  const nm = initNaming(targetPlayer);
  if (nm.claimedName) return nm.claimedName;   // 已有称呼，直接返回
  const voters = (nearbyOnlinePlayers || []).filter(p => p.online && !(p.life && p.life.dead));
  const total = voters.length;
  if (total === 0) return null;
  for (const [name, voterIds] of Object.entries(nm.consensus)) {
    const yes = voterIds.filter(id => voters.some(p => p.id === id)).length;
    if (yes / total >= CONSENSUS_RATIO) {
      // 群体共识事实生效：直接认领（不等本人点头）
      nm.claimedName = name;
      nm.claimedAt = Date.now();
      nm.semanticSlots = semantics.parseName(name);
      try {
        const sample = semantics.buildTrainingSample(targetPlayer, nm.semanticSlots);
        semantics.addSample(sample);
      } catch (e) {}
      nm.pending = [];
      nm.consensus = {};
      return name;
    }
  }
  return null;
}

/** 对外显示名：认领称呼优先，否则"一个族人"。单人系统交互是否显示由调用方判断。 */
function getDisplayName(player) {
  const nm = player && player.naming;
  return (nm && nm.claimedName) ? nm.claimedName : '一个族人';
}

// —— 推荐称呼：基于目标的观察特征 + 词源池生成 3-5 个 ——

/** 头像 → 倾向的特征字 */
const AVATAR_FEATURE = {
  spear: ['猎', '追', '守', '石', '矛'],
  gather: ['采', '草', '花', '果', '篮'],
  grind: ['磨', '石', '打', '凿', '片'],
  fire: ['火', '烧', '守', '塘', '烟'],
  scout: ['望', '听', '风', '踪', '瞭'],
  walker: ['行', '走', '负', '步', '路'],
};
/** 场景（region）→ 倾向的方位字 */
function regionLocation(region) {
  if (region === '南境河谷林地') return ['溪', '畔', '林', '边', '水'];
  if (region === '北境冻土高原') return ['坡', '原', '岩', '上', '风'];
  return ['谷', '口', '滩', '旁', '原'];
}
/** 性别 → 倾向的身份字 */
function genderIdentity(gender) {
  return gender === 'female' ? ['妇', '娘', '叟', '者'] : ['叟', '者', '手', '长'];
}

/** 目标的一句速写（提议时捎带给被喊者） */
function describeTargetBrief(targetPlayer) {
  const avatar = AVATAR_NAME[targetPlayer.avatar] || '族人';
  const gender = GENDER_NAME[targetPlayer.gender] || '族人';
  const parts = [`一个${gender}的${avatar}`];
  if (targetPlayer.life) {
    if (targetPlayer.life.wounded) parts.push("像是受了伤");
    else if ((targetPlayer.life.fatigue || 0) > 60) parts.push("一脸疲惫");
  }
  return parts.join('，');
}

/**
 * 生成 3-5 个推荐称呼。
 * @returns {Array<{name:string, reason:string}>}
 */
function recommendNames(fromPlayer, targetPlayer) {
  const out = [];
  const region = semantics && targetPlayer.y != null
    ? (targetPlayer.y < 165 ? '北境冻土高原' : targetPlayer.y < 330 ? '中部荒原过渡带' : '南境河谷林地')
    : '中部荒原过渡带';
  const locPool = regionLocation(region);
  const featPool = AVATAR_FEATURE[targetPlayer.avatar] || AVATAR_FEATURE.walker;
  const idPool = genderIdentity(targetPlayer.gender);

  // 组合：方位+特征 / 特征+身份 / 方位+特征+身份
  const combos = [
    locPool[0] + featPool[0],            // 溪+磨
    featPool[0] + idPool[0],             // 磨+者
    locPool[1] + featPool[1] + idPool[0], // 畔+石+者
    featPool[1] + idPool[1],             // 石+手
    locPool[0] + featPool[2],            // 溪+望
  ];
  const reasons = [
    `看他常在${locPool[0] === '溪' ? '水边' : locPool[0] === '林' ? '林子里' : locPool[0] + '边'}忙活，像个${featPool[0]}不离手的人。`,
    `他是${AVATAR_NAME[targetPlayer.avatar] || '族人'}，${featPool[0]}的活计最熟。`,
    `记不得他名字，只记得他蹲在${locPool[1]}${featPool[1] === '石' ? '磨石头' : featPool[1]}的样子。`,
    `他${featPool[1]}的手艺不错，族里都认得那双手。`,
    `${targetPlayer.gender === 'female' ? '她' : '他'}总爱在${locPool[0] === '溪' ? '溪边' : locPool[0] + '边'}${featPool[2] === '望' ? '张望' : featPool[2]}，像替人留着神。`,
  ];
  for (let i = 0; i < combos.length && out.length < 5; i++) {
    const name = combos[i];
    const f = filterName(name);
    if (!f.ok) continue;
    // 跳过与已认领/已提议重复的
    const nm = targetPlayer.naming;
    if (nm && nm.claimedName === name) continue;
    out.push({ name, reason: reasons[i] || '' });
  }
  // 兜底：至少 3 个
  while (out.length < 3) {
    const name = featPool[out.length % featPool.length] + idPool[out.length % idPool.length];
    if (!out.some(o => o.name === name)) out.push({ name, reason: '看他的模样随口起的。' });
  }
  return out.slice(0, 5);
}

// —— 持久化委托（语义训练样本在 nameSemantics.js）——
function save() { semantics.save(); }
function restore() { semantics.restore(); }

/**
 * 给 name_observer 神经元喂信号：附近有没有已被命名的族人 + 当前场景与他称呼的语义匹配度。
 * 由 worldTick.js 的 getPlayerSignals 调用。
 * @param {object} observer  观察者（神经元绑定的玩家）
 * @param {Iterable} players  state.players.values()
 * @returns {{NAME_RECOGNIZED:number, NAME_SEMANTIC_MATCH:number}}
 */
function observerNameSignals(observer, players) {
  let nearest = null, bestD = Infinity;
  for (const p of players) {
    if (p.id === observer.id) continue;
    if (!p.online || (p.life && p.life.dead)) continue;
    const nm = p.naming;
    if (!nm || !nm.claimedName) continue;
    const d = (p.x - observer.x) ** 2 + (p.y - observer.y) ** 2;
    if (d < 60 * 60 && d < bestD) { bestD = d; nearest = p; }
  }
  if (!nearest) return { NAME_RECOGNIZED: 0, NAME_SEMANTIC_MATCH: 0 };

  // 有附近的有名族人：识别信号满
  let match = 40;   // 基础分：有名族人在跟前就值得想起一下
  const slots = nearest.naming.semanticSlots && nearest.naming.semanticSlots.slots;
  if (slots) {
    // 当前场景是否与他称呼的方位/特征吻合（粗匹配，不做向量化）
    let nearWater = false;
    for (const m of (observer.marks && observer.marks.confirmed) || []) {
      if (m.subtype !== 'spring' && m.subtype !== 'river') continue;
      const dx = (m.x || 0) - observer.x, dy = (m.y || 0) - observer.y;
      if (dx * dx + dy * dy <= 300 * 300) { nearWater = true; break; }
    }
    if (slots.location && (slots.location.includes('溪') || slots.location.includes('水')) && nearWater) match += 40;
    if (slots.location && (slots.location.includes('洞') || slots.location.includes('口')) && observer.life && observer.life.inShelter) match += 40;
    if (slots.feature && slots.feature.includes('磨') && nearWater) match += 20;
  }
  return { NAME_RECOGNIZED: 100, NAME_SEMANTIC_MATCH: Math.min(100, match) };
}

// —— 实体失效注册表（实体消亡 → 对应命名/观察 token 失效）——
//   由 world 层在实体消亡（玩家死亡/资源耗尽/兽群灭绝）时 mark；
//   观察与 AI 侦察层查询 isTokenInvalid 后不再引用已消失对象。
//   只存 key（如 'tribe:p_xxx' / 'resource:r_xxx' / 'herd:h_xxx'），与 observe-dedup 的
//   tokenFor/objectToken 的 key 命名一致；不随存档落盘（世界重启后实体本就重建）。
const _invalidKeys = new Set();

function markTokenInvalid(entityKey) {
  if (entityKey) _invalidKeys.add(entityKey);
}
function isTokenInvalid(entityKey) {
  return !!entityKey && _invalidKeys.has(entityKey);
}
function clearTokenInvalid(entityKey) {
  if (entityKey) _invalidKeys.delete(entityKey);
}

module.exports = {
  initNaming, proposeName, recommendNames, claimName, denyName,
  checkConsensus, getDisplayName, save, restore, observerNameSignals,
  AVATAR_NAME, GENDER_NAME, describeTargetBrief,
  markTokenInvalid, isTokenInvalid, clearTokenInvalid,
};
