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
//       region:string, season:string, timeOfDay:string, unit:string,
//       nearby:{berry:boolean, herd:boolean, spring:boolean, fire:boolean},
//       vitals:{hunger:number, thirst:number, fatigue:number, health:number}
//     },
//     subject?:string,   // extra 透传字段（如 knowledge_view 的学科 id）
//     err?:string        // 仅 ok=false 时带的失败短码（≤40 字，不抄 message 全文）
//   }
//
// D1 规模化（2026-09-25）：
//   · action 经 mapWorldAction(result) 把 world.command 的宽伞 'scout' 按 title 二级分流成
//     规范枚举（hunt/craft/host/observe/fire_*…），覆盖狩猎/制作/托管/观察四大核心动作族；
//   · ctx.unit 记录玩家所属文明单元 id（B1 civilization.js 挂钩），缺省 'default'——
//     L3 据此做单元级群体信号聚合。
//
// ★ 动作枚举表（规范 action，与 docs/03-神经中间件/L0 设计稿 §6 + D1 覆盖清单同步）：
//   move drink record fish search eat gather hunt rest fire_start fire_add
//   craft host observe knowledge_view knowledge_seek_ecology other
//   —— knowledge_view / knowledge_seek_ecology 由 workshop.js 直接以字面量埋点，不经
//     mapWorldAction；其余经 world.command 返回结果映射。兜不住的一律归 'other'（不喂核心共识）。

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

/**
 * 文明单元粗指纹（B1 挂钩）：玩家所属文明单元 id。
 * 现阶段玩家尚无 membership 字段，一律落 'default'（与 civilization.js 默认单元同尺）；
 * 未来玩家挂了 p.unitId 后自动随埋点进日志，无需改本模块。
 */
function unitOf(p) {
  const u = p && (p.unitId || p.civUnit);
  if (typeof u === 'string' && u.trim()) return u.trim();
  return 'default';
}

/** 从 player 对象推导完整 ctx（只取白名单字段，绝不把 player 整体展开进记录）。 */
function buildCtx(p, ts) {
  return {
    region: regionOf(p),
    season: seasonOf(ts),
    timeOfDay: timeOfDayOf(ts),
    unit: unitOf(p),
    nearby: nearbyOf(p),
    vitals: vitalsOf(p)
  };
}

// ---------------------------------------------------------------------------
// mapWorldAction：world.command 返回结果 → 规范行为枚举（D1 规模化）
// ---------------------------------------------------------------------------
// world.command 的 result.action 里 'scout' 是宽伞（瞭望/打制/添柴/施工/托管…全塞一起），
// 必须结合 result.title（中文章节标题前缀，如「【打制】」「【托管 · …】」）做二级分流，
// 否则 craft/hunt/host/observe 全糊成 'scout'，L3 共识率无意义。
//
// 匹配姿态：title 用「前缀包含」关键词表，顺序即优先级；命中即返回，兜不住归 'other'。
// 关键词表只列**类别判别词**，不枚举全部 title（标题文案可能随叙事微调，判别词保持稳定）。

/** title 关键词 → 规范动作。按顺序匹配，先命中先生效。 */
const SCOUT_TITLE_MAP = [
  // —— 火 ——
  ['生火', 'fire_start'],
  ['添柴', 'fire_add'], ['火塘', 'fire_add'],
  // —— 托管（玩家主动把劳作/看护委托出去）——
  ['托管', 'host'], ['晾晒托管', 'host'],
  // —— 狩猎 / 追猎 ——
  ['掷矛', 'hunt'], ['投掷', 'hunt'], ['猎雄', 'hunt'], ['屠宰', 'hunt'],
  ['潜行', 'hunt'], ['跟踪', 'hunt'], ['兽道', 'hunt'], ['兽迹', 'hunt'],
  ['尸骸', 'hunt'], ['威慑', 'hunt'],
  // —— 采集 / 拾荒 ——
  ['捡食', 'gather'], ['拾荒', 'gather'],
  // —— 制作 / 施工 / 修补 ——
  ['打制', 'craft'], ['搓皮绳', 'craft'], ['抹墙', 'craft'], ['修坑', 'craft'],
  ['重磨刃口', 'craft'], ['修补石矛', 'craft'], ['石球堆', 'craft'], ['装架', 'craft'],
  ['上架', 'craft'], ['松架', 'craft'], ['拖架', 'craft'], ['洞口工事', 'craft'],
  ['掩埋', 'craft'], ['熏制', 'craft'], ['装熏', 'craft'], ['取熏', 'craft'],
  ['净水过滤', 'craft'], ['敷兽脂', 'craft'], ['包扎', 'craft'], ['分肉', 'craft'],
  ['取石球', 'craft'], ['卸货', 'craft'], ['堆放', 'craft'],
  // —— 观察 / 踏勘 ——
  ['瞭望', 'observe'], ['地标', 'observe'], ['水源', 'observe'], ['踏勘', 'observe'],
  ['勘探', 'observe'], ['地势料点测绘', 'observe'],
  // —— 学习 / 请教（知识获取近似信号）——
  ['请教', 'study'], ['教手艺', 'study'], ['研究成了', 'study']
];

/** result.action 直取映射（无需 title 判别）。 */
const DIRECT_ACTION_MAP = {
  move: 'move',
  drink: 'drink',
  record: 'record',
  fish: 'fish',
  search: 'search',
  harvest: 'eat',      // 进食
  cancelled: 'rest',   // 停下脚步 / 停止当前劳作
  left_world: 'host'   // 「托付族里」主动歇下 = 离线托管入口
};

/**
 * 把 world.command() 的返回结果映射成规范行为枚举。
 * @param {{action?:string, title?:string}} result world.command 返回值
 * @returns {string} 规范 action（见文件头枚举表）；未知一律 'other'
 */
function mapWorldAction(result) {
  const r = result || {};
  const a = String(r.action || '');
  if (DIRECT_ACTION_MAP[a]) return DIRECT_ACTION_MAP[a];
  if (a === 'scout') {
    const t = String(r.title || '');
    for (const [kw, mapped] of SCOUT_TITLE_MAP) {
      if (t.includes(kw)) return mapped;
    }
    return 'other';
  }
  // error / message / report / detail / chat / help / task_started / session_report /
  // tutorial_restart 等查询/系统/失败类：不喂核心共识，仅留痕。
  return 'other';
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
    // err：仅失败短码（≤40 字），不抄 message 全文；仅 ok=false 时落
    if (!entry.ok && typeof extra.err === 'string' && extra.err.trim()) {
      entry.err = extra.err.trim().slice(0, 40);
    }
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
  mapWorldAction,
  CAP,
  _internals: { _reset, _filePath: FILE_PATH, buildCtx, unitOf }
};
