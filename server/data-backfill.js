'use strict';
// data-backfill.js — 匿名神经元训练数据回流管道（F3 · 数据合规与匿名回流）
// ============================================================================
// 定位：把 L0 行为日志（behavior-log.js）里**已获玩家单独授权**的那部分，
//   做去标识化处理后，落成一份**离线训练侧可拉走**的 staging 文件。
//
// ★ 回流四约束（docs/19 §六，缺一不可，本模块把它们钉在代码里）：
//   1. 单独授权：每条导出记录必须能在 backfill-consent.json 里找到该 pid 的授权；
//      未授权 pid 的记录**一个字都不进导出文件**。
//   2. 默认关闭：enabled() 默认为 false（env MUD_DATA_BACKFILL=1 或 config.dataBackfill.enabled=true
//      才开）。关闭态下 exportBatch() 是 no-op，连文件都不建。
//   3. 去标识化：导出记录里**不出现原始 pid**——替换为 HMAC-SHA256(pid, salt) 的稳定假名；
//      ts 精度砍到"日桶"；字段严格走白名单（与 behavior-log schema 对齐，见 WHITELIST）。
//   4. 服务器不跑游戏 tick：本模块**不 require tickDispatcher、不 setInterval、不 setTimeout**。
//      exportBatch() 只能由**离线脚本/运维显式调用**（如一次性 `node tools/export-backfill.js`），
//      运行中的游戏服不会在 tick 循环里自动调它。它只是"读 behavior-log.json → 写 staging 文件"。
//
// ★ 隐私铁律（与 behavior-log.js 同源）：本模块永远不读、不写玩家输入原文。
//   behavior-log 本身就只记动作枚举 + 情境指纹；导出侧再做一层假名 + 降精度，
//   双保险：即便 behavior-log 泄漏，也不带可回溯到个人的原文。
//
// 在线/离线隔离：
//   · 在线服的 behavior-log.json 是**世界本地存档**，本模块只读它；
//   · 导出产物 backfill-export.jsonl 是**staging 旁路文件**，世界 tick / 玩家广播 / flushAllState
//     都不碰它；训练侧用离线介质（手动拷贝 / 未来授权出站）拿走，服务器本身不开 socket。
//   · 离线沙盒（D2 定案：不联网的附属沙盒）走同一套代码，只是 enabled 由作者本地 env 打开。
//
// 落盘：走 store.writeJsonAtomic（consent 文件）；导出产物是 JSONL，同样走 writeJsonAtomic。
// ============================================================================

const path = require('path');
const crypto = require('crypto');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
let config = null;
try { config = require('./config').config; } catch { /* 裸环境 / 测试桩：只用 env */ }

const WORLD_DIR = path.join(dataRoot(), 'world');
const CONSENT_FILE = path.join(WORLD_DIR, 'backfill-consent.json');
const EXPORT_FILE = path.join(WORLD_DIR, 'backfill-export.jsonl');

// 写盘前确保 world/ 目录存在（沙箱 / 全新部署时目录可能还没建，与 behavior-log.js 同做法）
try { require('fs').mkdirSync(WORLD_DIR, { recursive: true }); } catch {}

// ----------------------------------------------------------------------------
// 字段白名单（基于现有 behavior-log.js 的共享 schema；D1 扩展位见 D1_EXTRA_WHITELIST）
// ----------------------------------------------------------------------------
// 导出时每条记录只保留下列"点路径"命中的叶子。任何不在表里的键（哪怕将来 behavior-log
// 多塞了字段）一律被剥掉——这是"字段白名单须基于现有 behavior-log.js 设计，预留 D1 扩展接口"
// 的落地：D1 落地新字段时，往 D1_EXTRA_WHITELIST 里加一行即可，不必改本模块的剥字段逻辑。
const WHITELIST = [
  'action',
  'ok',
  'subject',
  'ctx.region',
  'ctx.season',
  'ctx.timeOfDay',
  'ctx.nearby.berry',
  'ctx.nearby.herd',
  'ctx.nearby.spring',
  'ctx.nearby.fire',
  'ctx.vitals.hunger',
  'ctx.vitals.thirst',
  'ctx.vitals.fatigue',
  'ctx.vitals.health'
];

// D1（L0 行为采集规模化）扩展位：将来 D1 落地新字段（如天气 / 队伍规模 / 工具持有），
// 在此登记点路径即可进入导出。**当前为空**——未登记的新字段一律不导出，防"顺手带出来"。
const D1_EXTRA_WHITELIST = new Set([
  // 例：'ctx.weather', 'ctx.partySize'   // D1 落地时再登记
]);

// 导出记录里**绝不允许出现**的键（隐私黑名单，双保险）。
const FORBIDDEN_KEYS = ['rawCmd', 'text', 'message', 'args', 'input', 'content', 'cmd', 'line'];

// ----------------------------------------------------------------------------
// 开关：默认关闭
// ----------------------------------------------------------------------------
function enabled() {
  if (process.env.MUD_DATA_BACKFILL === '1') return true;
  return !!(config && config.dataBackfill && config.dataBackfill.enabled);
}

// ----------------------------------------------------------------------------
// 授权登记（consent registry）：单独授权、可撤销
// ----------------------------------------------------------------------------
function _consentState() {
  const raw = persist.readJson(CONSENT_FILE, '[backfill] 授权登记');
  if (raw && raw && typeof raw === 'object' && typeof raw.consented === 'object' && raw.consented) {
    return { version: 1, updatedAt: raw.updatedAt || 0, salt: raw.salt || _genSalt(), consented: raw.consented };
  }
  return { version: 1, updatedAt: 0, salt: _genSalt(), consented: {} };
}

function _genSalt() {
  // 每部署随机生成一次，存进 consent 文件；永不随导出产物离开服务器。
  return crypto.randomBytes(16).toString('hex');
}

function _saveConsent(s) {
  persist.writeJsonAtomic(CONSENT_FILE, s, '[backfill] 授权登记');
}

/** 授予某 pid 回流授权（幂等）。返回 false 表示模块未开启、拒绝授权。 */
function grant(pid) {
  if (!enabled()) return false;
  const p = String(pid || '');
  if (!p) return false;
  const s = _consentState();
  if (!s.consented[p]) {
    s.consented[p] = { grantedAt: Date.now(), v: 1 };
    s.updatedAt = Date.now();
    _saveConsent(s);
  }
  return true;
}

/** 撤销授权（幂等）。撤销后该 pid 的历史记录在下次导出时不再出现。 */
function revoke(pid) {
  const p = String(pid || '');
  if (!p) return false;
  const s = _consentState();
  if (s.consented[p]) {
    delete s.consented[p];
    s.updatedAt = Date.now();
    _saveConsent(s);
  }
  return true;
}

/** 该 pid 是否已单独授权。 */
function hasConsent(pid) {
  const p = String(pid || '');
  if (!p) return false;
  return !!(_consentState().consented[p]);
}

/** 已授权 pid 列表（运维用；玩家不可见）。 */
function consentedPids() {
  return Object.keys(_consentState().consented);
}

// ----------------------------------------------------------------------------
// 去标识化
// ----------------------------------------------------------------------------
/** 原始 pid → 稳定假名。同一部署、同一 pid 每次导出哈希一致（训练侧可串序列）；
 *  离开本部署（salt 在服务器上）不可回溯。 */
function pseudoOf(pid, salt) {
  return 'u' + crypto.createHmac('sha256', salt).update(String(pid)).digest('hex').slice(0, 16);
}

/** ts → 日桶（本地时区零点对齐，毫秒）。把"精确到秒"压到"哪一天"。 */
function dayBucket(ts) {
  const d = new Date(Number(ts) || 0);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 按白名单从 entry 里摘出叶子；ctx 只摘白名单里登记的子键（嵌套结构保留）。 */
function _pickWhitelisted(entry) {
  const out = {};
  const collect = (dot) => {
    const parts = dot.split('.');
    let cur = entry;
    let ok = true;
    for (const k of parts) {
      if (cur && typeof cur === 'object' && k in cur) cur = cur[k];
      else { ok = false; break; }
    }
    if (!ok) return;
    // 按点路径嵌套塞进 out：ctx.nearby.berry → out.ctx.nearby.berry
    let node = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (typeof node[k] !== 'object' || node[k] === null) node[k] = {};
      node = node[k];
    }
    node[parts[parts.length - 1]] = cur;
  };
  for (const dot of WHITELIST) collect(dot);
  for (const dot of D1_EXTRA_WHITELIST) collect(dot);
  return out;
}

// ----------------------------------------------------------------------------
// 批量导出（离线显式调用，**不挂 tick**）
// ----------------------------------------------------------------------------
/**
 * 读 behavior-log.json → 过滤已授权 pid → 去标识化 → 写 staging JSONL。
 * 默认关闭时（enabled()===false）直接返回 0，不建文件、不读 behavior-log。
 * 本函数**绝不能被 tick 循环调用**（见文件头约束 4）。
 * @param {{readEntries?:function}} [opts]  测试注入：readEntries 提供 behavior-log 条目数组
 * @returns {number}  导出的记录条数（0 = 零流出）
 */
function exportBatch(opts) {
  if (!enabled()) return 0;

  const s = _consentState();
  const consented = s.consented;
  const salt = s.salt;

  // 取条目：默认从 behavior-log 模块读；测试可注入
  let entries;
  if (opts && typeof opts.readEntries === 'function') {
    entries = opts.readEntries();
  } else {
    let bl = null;
    try { bl = require('./behavior-log'); } catch { return 0; }
    entries = (bl.readAll().entries) || [];
  }
  if (!Array.isArray(entries) || entries.length === 0) return 0;

  const records = [];
  for (const e of entries) {
    const rawPid = e && e.pid;
    if (!rawPid || rawPid === 'unknown') continue;          // 无主记录不导出
    if (!consented[rawPid]) continue;                        // ★ 未授权：一个字都不流出

    const rec = _pickWhitelisted(e);
    // 双保险：白名单摘完后，再扫一遍黑名单键（防御 D1 将来误塞原文）
    const recStr = JSON.stringify(rec);
    let hit = false;
    for (const bad of FORBIDDEN_KEYS) {
      if (recStr.includes(bad)) { hit = true; break; }
    }
    if (hit) continue;

    rec.pseudo = pseudoOf(rawPid, salt);                    // 稳定假名，替掉原始 pid
    rec.day = dayBucket(e.ts);                              // 日桶，替掉精确 ts
    records.push(rec);
  }

  if (records.length === 0) return 0;
  // staging 文件：整文件覆盖（每次导出是全量快照；走 store 原子写）
  const payload = { version: 1, updatedAt: Date.now(), count: records.length, records };
  persist.writeJsonAtomic(EXPORT_FILE, payload, '[backfill] 导出 staging');
  return records.length;
}

/** 导出 staging 文件路径（运维/训练侧拉取用；玩家不可见）。 */
function exportFilePath() { return EXPORT_FILE; }

// ----------------------------------------------------------------------------
// 测试钩子
// ----------------------------------------------------------------------------
function _reset() {
  try { require('fs').unlinkSync(CONSENT_FILE); } catch {}
  try { require('fs').unlinkSync(EXPORT_FILE); } catch {}
}

module.exports = {
  enabled,
  grant,
  revoke,
  hasConsent,
  consentedPids,
  exportBatch,
  exportFilePath,
  WHITELIST: WHITELIST.slice(),
  D1_EXTRA_WHITELIST,
  FORBIDDEN_KEYS: FORBIDDEN_KEYS.slice(),
  _internals: {
    _reset,
    _consentFile: CONSENT_FILE,
    _exportFile: EXPORT_FILE,
    pseudoOf,
    dayBucket
  }
};
