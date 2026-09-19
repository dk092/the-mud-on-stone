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
//         deceased: [ { characterId, name, role, epitaph, diedAt, cause } ]
//       }
//     }
//   }
//
// 【契约】
//   claimIdentity(token) -> { token, living: livingCharacterId|null, deceased }
//   bindCharacter(token, playerId)
//   clearCharacter(token, deathRecord)
//   listDeceased(token) -> [{characterId,name,role,epitaph,diedAt,cause}]
// ============================================================================

const fs = require('fs');
const path = require('path');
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
    const data = JSON.parse(fs.readFileSync(IDENTITIES_FILE, 'utf8'));
    if (data && typeof data === 'object' && data.identities) identities = data.identities;
  } catch (e) {
    console.error('[identities] 身份层加载失败：', e.message);
  }
}

/** 落盘（写失败不影响游戏，仅日志） */
function save() {
  try {
    ensureDir();
    fs.writeFileSync(IDENTITIES_FILE, JSON.stringify({ savedAt: Date.now(), identities }, null, 2));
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
 * @param {object|null} deathRecord { characterId, name, role, epitaph, diedAt, cause }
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
      diedAt: deathRecord.diedAt || Date.now(),
      cause: deathRecord.cause || null
    });
  }
  save();
  return true;
}

/** 本身份已故名录（只读副本） */
function listDeceased(token) {
  if (!token || !identities[token]) return [];
  return (identities[token].deceased || []).slice();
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
  claimIdentity, bindCharacter, clearCharacter, listDeceased,
  findTokenByCharacter,
  load, save,
  FILE: IDENTITIES_FILE
};
