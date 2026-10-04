'use strict';
// observe-dedup.js —— 观察去重与认定依据（约束观察输出：省页面、严谨）
// ----------------------------------------------------------------------
// 【为什么有它】原始人观察人/动物/物品，会按特征在心里起一个"认定依据"
//   （现代说法叫名字，本质是识别特征）。此前观察输出会重复刷屏：
//   "前方树林、前方树林、前方树林"（地形/兽群/族人整段重复）——浪费页面空间且不严谨。
// 【两条约束】
//   1. 认定依据（token）：首次观察目标 → 基于特征生成/复用一句"心中的名字"
//      （族人：认领称呼优先，否则"特征+身份"如"扛矛的汉子"；兽群/地形：类型+方位），
//      后续观察引用该 token，不再重复整段描述。
//   2. 冷却去重：同一文本在冷却窗口（默认 3 分钟）内重复出现 → 过滤，不重复输出；
//      窗口外或文本变化 → 重新输出。
// 【纪律】纯数据/文本层：不落盘额外文件（token 随 player 存档序列化）；
//   不产生阿拉伯数字文案（铁律 8 无数值化）。
'use strict';

const COOLDOWN_MS = 3 * 60 * 1000;   // 观察冷却窗口（默认 3 分钟）

// —— 状态容器（挂在 player.observation 上，随角色存档持久化）——
function ensureObservation(player) {
  if (!player.observation || typeof player.observation !== 'object') {
    player.observation = { tokens: Object.create(null), lastSeen: Object.create(null) };
  }
  if (!player.observation.tokens) player.observation.tokens = Object.create(null);
  if (!player.observation.lastSeen) player.observation.lastSeen = Object.create(null);
  return player.observation;
}

// —— 私人命名（玩家手动命名，覆盖系统 token；只对非人对象开放）——
//   名字只进自己心里（observation.renames，随角色存档）：别人观察仍用系统 token。
const { filterName } = require('./nameFilter');

/**
 * 玩家给对象起专属名字（覆盖系统"认定依据"）。
 *   名字须过 nameFilter（防现代侮辱词 / 时代错位 / 两到六个汉字 / 纯汉字）；
 *   族人（tribe:）不走此通道——人物称呼有认领共识流程，避免绕过。
 * @param {object} player 命名者
 * @param {string} key    对象 key（'herd:h_1' / 'resource:r_x' / 'terrain:北境' …）
 * @param {string} name   想叫的名字
 * @returns {{ok:boolean, error?:string, name?:string}}
 */
function renameObject(player, key, name) {
  if (!player || !key) return { ok: false, error: '找不着要记名的东西。' };
  if (String(key).startsWith('tribe:')) return { ok: false, error: '族人的名字要按族里的规矩来——观察他、给他起称呼，等他认领。' };
  const trimmed = String(name || '').trim();
  const f = filterName(trimmed);
  if (!f.ok) {
    return { ok: false, error: {
      insult: '这名字不好听——换个像族人会叫的。',
      anachronism: '这词荒原上没人听得懂——换个像族人会叫的。',
      length: '名字要两到六个字，口口相传才记得住。',
      format: '名字只用汉字，别夹数字、洋字码或记号。'
    }[f.reason] || '这名字不成。' };
  }
  ensureObservation(player);
  if (!player.observation.renames) player.observation.renames = Object.create(null);
  player.observation.renames[key] = trimmed;
  return { ok: true, name: trimmed };
}

/** 只读：玩家的私人命名（无则 null）。 */
function privateName(player, key) {
  if (!player || !player.observation || !player.observation.renames) return null;
  return player.observation.renames[key] || null;
}

/**
 * 认定依据：读/生成/复用目标 token。
 * @param {object} player 观察者
 * @param {string} key 目标键（'tribe:pid' / 'herd:hid' / 'spot:resId' …）
 * @param {string} fresh 首次生成的 token 文本
 * @returns {{ token:string, fresh:boolean, since:number }}
 */
function tokenFor(player, key, fresh) {
  const obs = ensureObservation(player);
  const now = Date.now();
  const t = obs.tokens[key];
  if (t && t.token) return { token: t.token, fresh: false, since: t.since };
  obs.tokens[key] = { token: fresh, since: now };
  return { token: fresh, fresh: true, since: now };
}

/**
 * 冷却去重：同一文本在冷却窗口内重复 → 过滤（不重复输出）。
 * @param {object} player 观察者
 * @param {string} line 报告行文本
 * @param {number} now
 * @param {number} [cooldownMs]
 * @returns {{ report:boolean, count:number }} report=false → 调用方过滤此行
 */
function dedupLine(player, line, now = Date.now(), cooldownMs = COOLDOWN_MS) {
  const obs = ensureObservation(player);
  const sig = String(line == null ? '' : line).replace(/\s+/g, ' ').trim();
  if (!sig) return { report: false, count: 0 };
  const last = obs.lastSeen[sig];
  if (last && now - last.at < cooldownMs) {
    last.count = (last.count || 1) + 1;
    return { report: false, count: last.count };
  }
  obs.lastSeen[sig] = { at: now, count: 1 };
  return { report: true, count: 1 };
}

/**
 * 整组去重：逐条过滤冷却内重复，保持顺序。
 * @returns {string[]} 过滤后的行
 */
function dedupLines(player, lines, now = Date.now(), cooldownMs = COOLDOWN_MS) {
  if (!Array.isArray(lines)) return [];
  const out = [];
  for (const line of lines) {
    if (dedupLine(player, line, now, cooldownMs).report) out.push(line);
  }
  return out;
}

// —— 认定依据生成（族人）——
/** 头像 → 特征词（与 naming.js AVATAR_NAME 语义一致，词根更短，作"心里的名字"用） */
const AVATAR_TOKEN = {
  spear: '扛矛', gather: '采果', grind: '磨石',
  fire: '守火', scout: '望风', walker: '负重',
};
const GENDER_TOKEN = { male: '汉子', female: '女子' };

/**
 * 族人的认定依据（"心里的名字"）：
 *   · 已认领称呼 → 认领名（族群共识优先）
 *   · 未认领 → 特征压缩："扛矛的汉子 / 采果的女子 / 负伤的守火者"
 * @returns {string}
 */
function tribesmanToken(other) {
  if (!other) return '那个族人';
  if (other.naming && other.naming.claimedName) return other.naming.claimedName;
  const feat = AVATAR_TOKEN[other.avatar] || '行走';
  const gender = GENDER_TOKEN[other.gender] || '族人';
  const L = other.life || {};
  let status = '';
  if (L.wounded) status = '负伤的';
  else if ((L.fatigue || 0) > 60) status = '疲惫的';
  else if ((L.hunger ?? 100) < 30) status = '饿着的';
  // role 分工：首领/矛手/追踪者/工匠 值得进名字；普通族人省略
  const role = other.role;
  let idPart = `${feat}的${gender}`;
  if (role && role !== 'member') {
    idPart = `${feat}的${gender}（${roleNameOf(role)}）`;
  }
  return status ? `${status}${idPart}` : idPart;
}

function roleNameOf(r) {
  return { scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' }[r] || '族人';
}

// —— 对象认定依据（非人：树林/道路/植物/动物/火堆/地标）——
/**
 * 意义信号：兽群/火堆/地标/资源默认有意义（可食/可猎/有人/文化）；
 * 地形等默认无意义——名字由玩家"赋予"才有意义（feature 非空 ⇔ 有意义）。
 */
function meaningfulDefault(kind) {
  if (kind === 'herd' || kind === 'fire' || kind === 'landmark' || kind === 'resource') return true;
  return false;
}

/**
 * 对象 token：观察者心里给对象起的"名字"。
 *   · 有意义（feature 非空）→ 特征名 `${feature}${base}`（如"溪边的象群""北坡那丛浆果"）
 *   · 没意义（feature 空）→ 通用名 base（如"那片林子""一条土路"）
 * @param {object} player 观察者
 * @param {string} kind   'herd'|'resource'|'fire'|'landmark'|'terrain'|'road'
 * @param {string} key    对象键（res.id / h.id / lm.id …）
 * @param {string} base   类型名（"象群""浆果丛""火堆""林子"）
 * @param {string} [feature] 特征/意义词（方位、数量、状态；空 ⇒ 无意义通用名）
 * @returns {{ token:string, fresh:boolean, meaningful:boolean, since:number }}
 */
function objectToken(player, kind, key, base, feature) {
  const meaningful = !!(feature && String(feature).trim());
  const freshName = meaningful ? `${feature}${base}` : base;
  const t = tokenFor(player, kind + ':' + key, freshName);
  return { ...t, meaningful };
}

/**
 * 只读查询：玩家已给该对象起过的"心里的名字"（无则 null）。
 *   供 AI 侦察等**只读**消费方使用——不初始化、不写 observation（观察动作才记名）。
 * @param {object} player 观察者（存有 observation 的玩家）
 * @param {string} key    token key（'herd:h_1' / 'tribe:p_x' …）
 * @returns {string|null}
 */
function peekToken(player, key) {
  if (!player || !key) return null;
  const obs = player.observation;
  if (!obs || !obs.tokens) return null;
  const rec = obs.tokens[key];
  return rec && rec.token ? rec.token : null;
}

module.exports = {
  COOLDOWN_MS,
  ensureObservation, tokenFor, dedupLine, dedupLines,
  tribesmanToken, AVATAR_TOKEN, GENDER_TOKEN,
  meaningfulDefault, objectToken, peekToken,
  renameObject, privateName
};
