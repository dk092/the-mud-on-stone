// identities.js - 一人一活角色身份层（无环依赖模块，仿 traps.js 风格）
// ============================================================================
// 【定位】一个"身份 token"（前端 localStorage 持久化）同一时刻只能有一个活着的角色：
//   - 本模块只维护"token → 当前活角色 / 已故名录"这一身份索引，不认识世界、不认识角色，
//     只做查表/绑定/清除/落盘，供 index（socket 握手）与 world（建号/死亡收尾）两方调用。
//   - 不 require world / life / explore，避免循环依赖。
//
// 【结构】.data/world/identities.json
//   {
//     savedAt,
//     identities: {
//       [token]: {
//         token,
//         livingCharacterId,            // 当前活角色 id；无活角色为 null
//         deceased: [ { characterId, name, role, epitaph, diedAt, cause, malicious, judgedAs } ],
//         restoreAt,                    // >0 且未到 → 该身份不许诞生新角色（恶意死亡约束）
//         restrictReason                // 'repeat' | 'neglect' | 'malicious'
//       }
//     }
//   }
//
// 【契约】
//   claimIdentity(token) -> { token, living: livingCharacterId|null, deceased }
//   bindCharacter(token, playerId)
//   clearCharacter(token, deathRecord)      // deathRecord 可带 malicious/judgedAs/restoreAt
//   listDeceased(token) -> [{characterId,name,role,epitaph,lostAt,deathSite,diedAt,cause,
//                            malicious,judgedAs}]
//     ⚠️ **本函数返回的是完整记录，只能给服务端内部用**。要下发客户端一律走
//        `publicDeceased()`（白名单）——`cause` 与 `deathSite` 绝不出现在线路上。
//   publicDeceased(token) -> [{name, role, lostAt, diedAt}]                    // 下发白名单
//   death 名录的完整记录（含 cause / deathSite）在那里被挡住。
//   peekIdentity(token) -> 只读查表 | null                                // 无副作用
//   rebirthStatus(token, now) -> { restricted, until, reason, recentDeaths }   // 死因约束入口
//   deathsWithin(token, windowMs, now) -> number                              // 惯犯判定
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const IDENTITIES_FILE = path.join(WORLD_DIR, 'identities.json');

// 内存：token -> 身份记录
let identities = {};

function ensureDir() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

function genToken() {
  return 'id_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/** 从 identities.json 载入；文件不存在即空层 */
function load() {
  identities = {};
  if (!fs.existsSync(IDENTITIES_FILE)) return;
  try {
    // 身份层损坏 = 所有人认领不到自己的角色，是最坏的一类丢失；
    // readJson 会留档 *.corrupt 并打日志，不再无声归零。
    const data = persist.readJson(IDENTITIES_FILE, '[identities] 身份层');
    if (data && typeof data === 'object' && data.identities) identities = data.identities;
  } catch (e) {
    console.error('[identities] 身份层加载失败：', e.message);
  }
}

/** 落盘（写失败不影响游戏，仅日志） */
function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(IDENTITIES_FILE, { savedAt: Date.now(), identities }, '[identities] 身份层');
  } catch (e) {
    console.error('[identities] 身份层落盘失败：', e.message);
  }
}

/**
 * 认领一个身份。token 为空则新发一个。
 * 不存在即建空记录（livingCharacterId=null，deceased=[]）。
 * @returns {{token:string, living:string|null, deceased:Array}}
 */
function claimIdentity(token) {
  const t = (typeof token === 'string' && token.trim()) ? token.trim() : genToken();
  if (!identities[t]) {
    identities[t] = { token: t, livingCharacterId: null, deceased: [] };
    save();
  }
  const rec = identities[t];
  return {
    token: t,
    living: rec.livingCharacterId || null,
    deceased: (rec.deceased || []).slice()
  };
}

/** 把身份绑定到一个新活角色 */
function bindCharacter(token, playerId) {
  if (!token || !playerId) return false;
  claimIdentity(token);
  identities[token].livingCharacterId = playerId;
  save();
  return true;
}

/**
 * 角色真死：清空活角色指针，并把死亡记录压入已故名录。
 * @param {string} token
 * @param {object|null} deathRecord { characterId, name, role, epitaph, lostAt, deathSite, diedAt,
 *                                    cause, malicious, judgedAs, restoreAt, restrictReason }
 *   - `lostAt`   失去踪迹的大致方向词（**可回传**：部落常识，"有人往那边去了"）
 *   - `deathSite` **内部像素坐标**（⛔ **永不回传客户端**）：只留给判定代码用
 *     （例如将来判"第二次是不是又死在同一个地方"）。见报告 §11.4 的分层修正。
 */
function clearCharacter(token, deathRecord) {
  if (!token) return false;
  claimIdentity(token);
  const rec = identities[token];
  rec.livingCharacterId = null;
  if (deathRecord) {
    if (!Array.isArray(rec.deceased)) rec.deceased = [];
    rec.deceased.push({
      characterId: deathRecord.characterId || null,
      name: deathRecord.name || '无名族人',
      role: deathRecord.role || 'member',
      epitaph: deathRecord.epitaph || '长眠于荒原。',
      // 失去踪迹的方向（玩家可见）与身死处的内部坐标（永不外传）分开存
      lostAt: deathRecord.lostAt || null,
      deathSite: deathRecord.deathSite
        ? { x: Math.round(deathRecord.deathSite.x), y: Math.round(deathRecord.deathSite.y) }
        : null,
      diedAt: deathRecord.diedAt || Date.now(),
      cause: deathRecord.cause || null,
      malicious: !!deathRecord.malicious,
      judgedAs: deathRecord.judgedAs || null
    });
    // 死因约束：只有"恶意死亡"才写重生限制；自然死传 0 → 清掉旧限制
    const until = deathRecord.restoreAt || 0;
    rec.restoreAt = until > Date.now() ? until : 0;
    rec.restrictReason = rec.restoreAt ? (deathRecord.restrictReason || deathRecord.judgedAs || 'malicious') : null;
  }
  save();
  return true;
}

/**
 * 死因约束入口：该身份现在能不能诞生新角色？
 * @param {string} token
 * @param {number} [now]
 * @returns {{restricted:boolean, until:number, reason:string|null, recentDeaths:number}}
 */
function rebirthStatus(token, now = Date.now()) {
  if (!token) return { restricted: false, until: 0, reason: null, recentDeaths: 0 };
  claimIdentity(token);                 // 副作用：确保记录存在
  const rec = identities[token] || {};  // 注意：claimIdentity 返回的是投影，不含 restoreAt
  const until = Number(rec.restoreAt) || 0;
  const restricted = until > now;
  return {
    restricted,
    until: restricted ? until : 0,
    reason: restricted ? (rec.restrictReason || 'malicious') : null,
    recentDeaths: (rec.deceased || []).length
  };
}

/**
 * 惯犯判定：窗口内该身份累计死了几次。
 * @param {string} token
 * @param {number} windowMs 0 或负数 → 返回全部死亡次数
 * @param {number} [now]
 */
function deathsWithin(token, windowMs, now = Date.now()) {
  if (!token || !identities[token]) return 0;
  const list = identities[token].deceased || [];
  if (!(windowMs > 0)) return list.length;
  const since = now - windowMs;
  return list.filter(d => (d.diedAt || 0) >= since).length;
}

/** 本身份已故名录（**完整记录，只给服务端内部用**，见文件头注释） */
function listDeceased(token) {
  if (!token || !identities[token]) return [];
  return (identities[token].deceased || []).slice();
}

/**
 * 下发客户端的已故名录 —— **白名单**。
 * ---------------------------------------------------------------------------
 * 【死了白死 · 报告 §11.4】只回答问题："谁不在了、往哪个方向去了"。
 * ⛔ 绝不带 `cause`（死因）与 `deathSite`（内部像素坐标）、也不带 `epitaph` 之外的自由文本。
 *   原因：角色不能复活 ⇒ 死因与凶手对死者毫无价值；而"有人往那边去了、没回来"
 *   是**部落常识**，本来就该人人知道。
 * 这也是 `_verify_death_sight.js` 钉住的那条不变量的落点：**玩家侧只看得到白名单里的字段**。
 * @param {string} token
 * @returns {Array<{name:string, role:string, lostAt:string|null, diedAt:number}>}
 */
function publicDeceased(token) {
  return listDeceased(token).map(d => ({
    name: d.name,
    role: d.role,
    lostAt: d.lostAt || null,
    diedAt: d.diedAt || null
  }));
}

/**
 * 只读查表（**无副作用**）：拿某个 token 的身份记录。
 * ⚠️ 与 `claimIdentity` 的区别：claimIdentity 会给未知 token **建记录并落盘**
 *   —— 于是"随便发个 token 来问事"就会污染身份层。凡是**只想知道"他有没有活角色"**
 *   的调用方（例如玩家层记事簿的可见性门禁）一律用本函数。
 * @param {string} token
 * @returns {object|null} 原始记录（**内部用**，别直接下发）
 */
function peekIdentity(token) {
  if (!token) return null;
  return identities[String(token).trim()] || null;
}

/** 反查：哪个身份正指着这个活角色（死亡收尾时用） */
function findTokenByCharacter(characterId) {
  if (!characterId) return null;
  for (const t of Object.keys(identities)) {
    if (identities[t].livingCharacterId === characterId) return t;
  }
  return null;
}

module.exports = {
  claimIdentity, bindCharacter, clearCharacter, listDeceased, publicDeceased,
  peekIdentity,
  rebirthStatus, deathsWithin,
  findTokenByCharacter,
  load, save,
  FILE: IDENTITIES_FILE
};
