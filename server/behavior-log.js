'use strict';
// behavior-log.js — L0 行为采集模块（神经元管线最底层）
// ---------------------------------------------------------------------------
// 定位：把「玩家做了什么」抽象成一条**情境指纹**记录下来，供上层（B2 及以后的
//   神经元分析层）做行为模式归纳。它只回答「谁、做了什么动作、成没成、当时身处
//   什么情境」，**永远不回答「玩家具体说了/输入了什么」**。
//
// ★ 隐私铁律（写本模块时钉死，后续任何人改都不许破）：
//   · 不记录玩家输入原文（无 rawCmd / text / message / args 等字段）；
//   · 只记 action 类型（枚举化的动作名，如 'move_east' / 'knowledge_view'）；
//   · ctx 只放粗粒度情境指纹：大区带、季节、昼夜、附近有无浆果/兽群/泉水/火、
//     生命体征数值。数值是 0-100 的尺度数字，不含任何自由文本。
//   因此 audit.js（JSON-Line、带 rawCmd、运维排障用）与本模块**并存不悖**：
//     audit 是给运维看的，本文件是给神经元管线看的，两者用途不同、隐私等级不同。
//
// 落盘：走 store.writeJsonAtomic（全项目唯一落盘入口）。行为量小（每条指令一次），
//   同步写盘可接受；文件是 {version, updatedAt, entries:[...]} JSON 数组，
//   滚动窗口 CAP 条（新的顶掉最旧的，参考 workshop knowledgeView 的 slice(-CAP)）。
//
// 共享 schema（B2 也按此读取，不得更改）：
//   entry = {
//     ts:number, pid:string, action:string, ok:boolean,
//     ctx:{
//       region:string, season:string, timeOfDay:string,
//       nearby:{berry:boolean, herd:boolean, spring:boolean, fire:boolean},
//       vitals:{hunger:number, thirst:number, fatigue:number, health:number}
//     },
//     subject?:string   // extra 透传字段（如 knowledge_view 的学科 id）
//   }

const path = require('path');
const fs = require('fs');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');

const CAP = 5000;                 // 滚动窗口上限（注释里用数字可以，玩家不可见）
const FILE_PATH = path.join(dataRoot(), 'world', 'behavior-log.json');

// 写盘前确保 world/ 目录存在（沙箱 / 全新部署时目录可能还没建）
try { fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true }); } catch {}

let _state = null;                // 内存中的解析态；惰性加载

/** 读盘（缺失/损坏 → 空壳）。模块加载期不读，首次 record/readAll 时才读。 */
function state() {
  if (_state) return _state;
  const raw = persist.readJson(FILE_PATH, '[behavior-log] 行为日志');
  if (raw && Array.isArray(raw.entries)) {
    _state = { version: 1, updatedAt: raw.updatedAt || 0, entries: raw.entries };
  } else {
    _state = { version: 1, updatedAt: 0, entries: [] };
  }
  return _state;
}

// ---------------------------------------------------------------------------
// ctx 情境指纹推导（全部为粗粒度、非隐私信息；推不出来就给 'unknown'，结构不能缺）
// ---------------------------------------------------------------------------

/** 大区带粗粒度映射：有坐标就按 y 粗分，否则 'unknown'（A1 设计稿再细化）。 */
function regionOf(p) {
  if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return 'unknown';
  if (p.y < 0) return 'north_steppe';   // y 偏北 → 北方草原
  return 'river_valley';                // 否则 → 河谷
}

/** 季节：按真实钟点粗分（本游戏昼夜即真实钟点，季节同样先用真实月份兜底）。 */
function seasonOf(ts) {
  const m = new Date(ts).getMonth();   // 0-11
  if (m <= 2) return 'winter';
  if (m <= 5) return 'spring';
  if (m <= 8) return 'summer';
  return 'autumn';
}

/** 昼夜：与 explore.isNight 同语义（18:00-06:00 为夜），此处内联避免层间依赖。 */
function timeOfDayOf(ts) {
  const h = new Date(ts).getHours();
  return (h >= 18 || h < 6) ? 'night' : 'day';
}

/** 附近情境：本模块不做空间查询，只在 player 显式带了 nearby 指纹时采信，否则全 false。 */
function nearbyOf(p) {
  const n = (p && p.nearby) || {};
  return {
    berry: !!n.berry,
    herd: !!n.herd,
    spring: !!n.spring,
    fire: !!n.fire
  };
}

/** 生命体征：从 player.life 取，缺省 0（结构必须在，值的精度后续迭代）。 */
function vitalsOf(p) {
  const l = (p && p.life) || {};
  return {
    hunger: Number(l.hunger) || 0,
    thirst: Number(l.thirst) || 0,
    fatigue: Number(l.fatigue) || 0,
    health: Number(l.health) || 0
  };
}

/** 从 player 对象推导完整 ctx（只取白名单字段，绝不把 player 整体展开进记录）。 */
function buildCtx(p, ts) {
  return {
    region: regionOf(p),
    season: seasonOf(ts),
    timeOfDay: timeOfDayOf(ts),
    nearby: nearbyOf(p),
    vitals: vitalsOf(p)
  };
}

// ---------------------------------------------------------------------------
// 公共 API
// ---------------------------------------------------------------------------

/**
 * 追加一条行为记录（内存 + 同步落盘）。
 * @param {object|null} player  玩家对象（只取 id/x/y/life/nearby 白名单）
 * @param {string} action       动作类型（枚举名，如 'knowledge_view'）
 * @param {boolean} ok          动作成败
 * @param {object} [extra]      额外白名单字段透传（如 { subject }）——禁止塞原文
 */
function record(player, action, ok, extra) {
  const now = Date.now();
  const s = state();
  const entry = {
    ts: now,
    pid: (player && (player.id || player.token)) || 'unknown',
    action: String(action || 'unknown'),
    ok: !!ok,
    ctx: buildCtx(player, now)
  };
  // extra 白名单透传：只收已知安全的键，其余一律丢弃（防调用方顺手塞原文进来）
  if (extra && typeof extra === 'object') {
    if (typeof extra.subject === 'string') entry.subject = extra.subject;
  }
  s.entries.push(entry);
  if (s.entries.length > CAP) s.entries = s.entries.slice(-CAP);
  s.updatedAt = now;
  persist.writeJsonAtomic(FILE_PATH, s, '[behavior-log] 行为日志');
  return entry;
}

/** 返回解析后的 behavior-log 对象（内存态引用；调用方请只读）。 */
function readAll() {
  return state();
}

// ---------------------------------------------------------------------------
// 测试钩子
// ---------------------------------------------------------------------------
function _reset() {
  _state = null;
  try { require('fs').unlinkSync(FILE_PATH); } catch {}
}

module.exports = {
  record,
  readAll,
  CAP,
  _internals: { _reset, _filePath: FILE_PATH }
};
