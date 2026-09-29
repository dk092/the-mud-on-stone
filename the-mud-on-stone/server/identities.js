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
//         deceased: [ { characterId, name, role, epitaph, diedAt, cause,
//                       malicious?, judgedAs? } ],   // ← 后两个**可选**，见下
//         restoreAt,                    // >0 且未到 → 该身份不许诞生新角色（恶意死亡约束）
//         restrictReason                // 'repeat' | 'neglect' | 'malicious'
//       }
//     }
//   }
//
// 【`malicious` / `judgedAs` 是**可选**键（v0.7.21）】
//   `config.death.enforce === false`（当前默认）时，调用方**不传**这两个键 ⇒ 记录里**根本不存在**
//   —— 这就是用户定案里的"**也不统计**"：连"看过一眼"的痕迹都不留。
//   ⇒ 本模块用 `'malicious' in deathRecord` 判"要不要写"，**不要**写成 `!!deathRecord.malicious`
//     （那会把"没判过"写成"判过，是非恶意"，两种事被压成一种）。
//   读取方一律按 `rec.malicious || false` 取值，老档（有键）与新档（无键）都安全。
//
// 【契约】
//   claimIdentity(token) -> { token, living: livingCharacterId|null, deceased }
//   bindCharacter(token, playerId)
//   clearCharacter(token, deathRecord)      // deathRecord **可带** malicious/judgedAs/restoreAt
//   listDeceased(token) -> [{characterId,name,role,epitaph,lostAt,deathSite,diedAt,cause,
//                            malicious?,judgedAs?}]
//     ⚠️ **本函数返回的是完整记录，只能给服务端内部用**。要下发客户端一律走
//        `publicDeceased()`（白名单）——`cause` 与 `deathSite` 绝不出现在线路上。
//   publicDeceased(token) -> [{name, role, lostAt, diedAt}]                    // 下发白名单
//   death 名录的完整记录（含 cause / deathSite）在那里被挡住。
//   peekIdentity(token) -> 只读查表 | null                                // 无副作用
//   rebirthStatus(token, now) -> { restricted, until, reason, recentDeaths }   // 死因约束入口
//                               （关闭态下 `restoreAt` 恒 0 ⇒ `restricted` 恒 false）
//   clearRestriction(token) -> boolean          // 就地解禁（只清限制字段，不动名录）
//   deathsWithin(token, windowMs, now) -> number            // 惯犯判定（当前无人消费，留作运营恢复）
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const cfg = require('./config');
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
    if (isTestKey(t)) identities[t].isTest = true;   // 测试固定密钥标记，便于按标记清理，不污染正常身份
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
    const entry = {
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
      cause: deathRecord.cause || null
    };
    // 【不统计（v0.7.21）】死因管理关闭时，调用方**根本不传**这两个键
    //   ⇒ 这里就**一个字段都不写**（不是写成 false/null）。
    //   判据是"键在不在"（`in`），而不是"值是不是真"—— 两者混用会把"没判过"写成"判过，是非恶意"。
    if ('malicious' in deathRecord) entry.malicious = !!deathRecord.malicious;
    if ('judgedAs' in deathRecord) entry.judgedAs = deathRecord.judgedAs || null;
    rec.deceased.push(entry);
    // 死因约束：只有"恶意死亡"才写重生限制；自然死传 0 → 清掉旧限制
    //   （关闭态下调用方不传 restoreAt ⇒ `until = 0` ⇒ 这一次死亡顺手把旧档残留的限制清掉。）
    // ⚠️ 但**只在"还能死"的前提下成立**：受限身份根本建不了号 ⇒ 死不了 ⇒ 等不到这一次。
    //   "开关一关就解禁"由 `clearRestriction()` + `enterWorld` 的出生门禁负责，别指望这里。
    const until = deathRecord.restoreAt || 0;
    rec.restoreAt = until > Date.now() ? until : 0;
    rec.restrictReason = rec.restoreAt ? (deathRecord.restrictReason || deathRecord.judgedAs || 'malicious') : null;
  }
  save();
  return true;
}

/**
 * 就地解禁：把 `restoreAt` / `restrictReason` 清成 0 / null（幂等；真清掉了才落盘）。
 * ---------------------------------------------------------------------------
 * 【为什么需要它（v0.7.21）】`config.death.enforce === false` 时 `enterWorld` 的出生门禁
 *   会先调本函数再放行。否则"营运期打开过、后来关掉"会把当时的受限身份**锁在门外**
 *   直到原窗口自然到期——`clearCharacter` 只在**死亡**时才有机把 `restoreAt` 归零，
 *   而受限身份建不了号 ⇒ 死不了 ⇒ 永远等不到那一次（`maliciousCooldownMs` 之内自愈，但没人知道为什么）。
 * ⛔ 与 `clearCharacter` 的分工：本函数**只碰限制字段**，不动 `deceased` 名录、
 *   不动 `livingCharacterId`、不写碑文。
 * @param {string} token
 * @returns {boolean} 是否真的清掉了东西
 */
function clearRestriction(token) {
  if (!token) return false;
  claimIdentity(token);
  const rec = identities[token];
  if (!rec) return false;
  const had = (Number(rec.restoreAt) || 0) > 0 || !!rec.restrictReason;
  if (!had) return false;
  rec.restoreAt = 0;
  rec.restrictReason = null;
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

/**
 * 删除一个身份记录（测试密钥清理 / 运维专用）。
 * ⚠️ 不可逆：连同该身份绑定的活角色指针一起消失。
 * @param {string} token
 * @returns {boolean}
 */
function dropIdentity(token) {
  if (!token || !identities[token]) return false;
  delete identities[token];
  save();
  return true;
}

/** 全部身份记录（只读深拷贝，运维视图用；不暴露给玩家侧调用方） */
function all() {
  const out = {};
  for (const k of Object.keys(identities)) out[k] = JSON.parse(JSON.stringify(identities[k]));
  return out;
}

/**
 * 是否是配置的测试固定密钥（仅内部开发；enabled:false 时视为普通密钥，不再放行）。
 */
function isTestKey(t) {
  const c = (cfg.config && cfg.config.test) || {};
  return !!(c.enabled && c.identityKey && t === c.identityKey);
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
  peekIdentity, isTestKey, dropIdentity, all,
  rebirthStatus, clearRestriction, deathsWithin,
  findTokenByCharacter,
  load, save,
  FILE: IDENTITIES_FILE
};
