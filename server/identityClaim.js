// server/identityClaim.js — 身份认领的公共摘要层
// 目的：socket 版（identity:claim / identity:probe）与工作室 REST 版
//       （POST /api/identity/claim / POST /api/identity/probe）共用同一份
//       "密钥 → 身份 → 活角色摘要" 逻辑，避免两处漂移。
// B 方案（工作室 = 主登录界面）：工作室页不建 Socket.IO，直接走 REST 认领/探测密钥。
'use strict';
const fs = require('fs');
const path = require('path');
const identities = require('./identities');
const world = require('./world');
const life = require('./life');
const { dataRoot } = require('./_dataRoot');

/** 离线角色读取（与 index.js 同口径；在线优先，离线读存档） */
function loadPlayerSafe(id) {
  try {
    const f = path.join(dataRoot(), 'world', 'players', String(id).replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) { return null; }
}

/** 身份 → 活角色摘要（形状与 socket identity:claim 下发一致）
 *  兼容两种记录形态：claimSummary 的 { token, living, deceased } 与 peekIdentity 的原始记录
 *  { token, livingCharacterId, deceased }。 */
function livingSummary(rec) {
  if (!rec) return null;
  const livingId = rec.living || rec.livingCharacterId || null;
  if (!livingId) return null;
  const players = (world.state && world.state.players) ? world.state.players : new Map();
  const p = players.get(livingId) || loadPlayerSafe(livingId);
  if (p && p.life && !p.life.dead) {
    return {
      id: p.id, name: p.name, role: p.role,
      age: Math.floor((p.life.ageMs || 0) / life.YEAR_MS),
      note: p.life.wounded ? '气息奄奄，正在荒原上等你回去救' : (p.online ? '在荒原上' : '在族中托管')
    };
  }
  // 活角色指针已失效：复位
  identities.clearCharacter(rec.token, null);
  return null;
}

/** 认领（会建号）：null → 新建随机密钥；已有密钥 → 认领该身份 */
function claimSummary(token) {
  const rec = identities.claimIdentity(token);
  const cfgTest = (require('./config').config.test) || {};
  return {
    token: rec.token,
    living: livingSummary(rec),
    testKey: cfgTest.enabled ? (cfgTest.identityKey || '') : '',
    deceased: identities.publicDeceased(rec.token)
  };
}

/** 只读探测（不建号）：对得上才算已知；测试密钥首次未建号也算已知（随后 claim 建号） */
function probeSummary(token) {
  const t = (typeof token === 'string' && token.trim()) ? token.trim() : null;
  let rec = t ? identities.peekIdentity(t) : null;
  if (!rec && t && identities.isTestKey(t)) rec = { token: t, livingCharacterId: null, deceased: [] };
  if (!rec) {
    return { exists: false, token: t, living: null, deceased: [], message: '这串密钥对不上任何已知身份——是不是记岔了？' };
  }
  return { exists: true, token: t, living: livingSummary(rec), deceased: identities.publicDeceased(t) };
}

module.exports = { claimSummary, probeSummary, loadPlayerSafe };
