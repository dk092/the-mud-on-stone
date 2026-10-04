'use strict';
// ======================================================================
// 文明单元状态容器（2026-09-22 初版全局阶段；2026-09-25 扩展为单元级容器 · B1）
// ----------------------------------------------------------------------
// 【为什么要有它】docs/02-时代规则/石器时代禁项与工艺白名单.md §四：
//   "该分时代解锁"的东西此前**没有任何门禁**，于是石器时代角色会冒出"想去种地"的念头（V1），
//   而《文明进化与时代更迭》要求的 civilization-level.json 也一直不存在（V2）。
//
// 【B1 扩展 · eraGate 降级到文明单元级】docs/19 §2.2【方案 X 已定案】：
//   一个部落 / 城邦 = 一个独立纪元状态的容器。同服内可同时存在：
//     · 旧石器部落（农耕 / 驯养 / 劫掠念头 dormant）
//     · 新石器城邦（这些念头激活）
//   神经元基座统一，范式包按文明单元加载。
//   ⇒ 本模块从"服务器全局单一 stage"扩展为 **units 容器**：每个单元持有自己的
//     stage / stageSince / pending / history。旧的全局调用（无单元 id）一律落在
//     **默认单元 'default'** 上，行为与扩展前完全一致（向后兼容）。
//
// 【两条边界，别搞反】
//   1. **后端的世界可以真实**——感染、败血症、土壤里的芽，全都照实算。
//   2. **角色的认知受时代限制**——原始人脑子里没有"细菌""种植"这些范畴，
//      所以任何"需要靠认知才成立"的行为，都要挂 eraGate，由所属文明单元的阶段值决定它存不存在。
//
// 【触发条件只有生态压力，没有"角色饿"】
//   农耕不是被饥饿逼出来的，是被"人还在、兽没了"逼出来的。
//   角色饿到死也不会推导出种植：他还没学会、社会未进化、周围没有例子。
//
// 【默认不推进、不打扰】
//   config.civilization.autoAdvance = false ⇒ 每轮只**评估并记录**到 pending，
//   不翻档、不推 notice、不分散玩家精力。等运营手动 setUnitStage() 才生效。
// ======================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const CFG = require('./config');

const WORLD_DIR = path.join(dataRoot(), 'world');
const FILE = path.join(WORLD_DIR, 'civilization-level.json');
const LEGACY_FILE = path.join(WORLD_DIR, 'civilization-legacy.json'); // L2：时代更迭冻结档案（只读）

/** 默认单元 id：旧的"服务器全局文明阶段"就是它。所有无 id 的旧调用都落在它身上。 */
const DEFAULT_ID = 'default';

// units: { [unitId]: { id, stage, stageSince, pending, history } }
//   stage       1=狩猎 / 2=前农耕萌芽 / 3=农耕
//   stageSince  进入本阶段的时刻
//   pending     { toStage, since, days, ready } —— 达标评估（未翻档）
//   history     [{ stage, at, reason }] —— 可追溯（截断 50 条）
const state = {
  schemaVersion: 3, // v3：+ playerLegacy / eraFrozenAt（L2 时代更迭冻结移交）
  units: Object.create(null),
  playerLegacy: Object.create(null), // 玩家行为遗产（守夜/研究/掌权），P-D 行为管线写入，冻结时进档案
  eraFrozenAt: null                  // 已冻结时刻（1 对 1：一份文明档案，冻结后只读）
};

// ======================================================================
// 单元内部工具
// ======================================================================
/** 归一化单元 id：空 / 非法 → 默认单元。 */
function nid(id) {
  const s = String(id == null ? DEFAULT_ID : id).trim();
  return s || DEFAULT_ID;
}

/** 造一个空单元（阶段取 config 默认值）。 */
function freshUnit(id) {
  return {
    id,
    stage: CFG.config.civilization.stage || 1,
    stageSince: null,
    pending: null,
    history: []
  };
}

/** 取单元（不存在返回 null——读路径一律优雅降级到默认阶段，不抛）。 */
function getUnitRaw(id) { return state.units[nid(id)] || null; }

/** 取单元（不存在则建——写路径用）。 */
function getOrCreate(id) {
  const key = nid(id);
  if (!state.units[key]) state.units[key] = freshUnit(key);
  return state.units[key];
}

function num(v, dflt = 0) { const n = Number(v); return Number.isFinite(n) ? n : dflt; }

/** 真正改阶段（不落盘）：写 history、切 stage、清 pending。返回是否真的变了。 */
function applyStage(u, to, reason, nowMs) {
  const n = Number(to) || 1;
  if (n === u.stage) return false;
  u.history.push({ stage: n, at: nowMs, reason });
  if (u.history.length > 50) u.history.shift();
  u.stage = n;
  u.stageSince = nowMs;
  u.pending = null;
  return true;
}

// ======================================================================
// 持久化（一律走 store.js / persist，见 docs/27 §3.4）
// ======================================================================
function save() {
  try {
    if (!fs.existsSync(WORLD_DIR)) fs.mkdirSync(WORLD_DIR, { recursive: true });
    const d = getUnitRaw(DEFAULT_ID) || freshUnit(DEFAULT_ID);
    // 顶层 stage/stageSince/pending/history = **默认单元的投影**：
    //   单份真相在 units.default；这里只是镜像，供旧读者（旧验证器 / 老运维脚本）继续读顶层字段。
    //   每次 save 都重写，不会双源漂移。
    const payload = {
      schemaVersion: 3,
      stage: d.stage,
      stageSince: d.stageSince,
      pending: d.pending,
      history: d.history,
      units: state.units,
      playerLegacy: state.playerLegacy,
      eraFrozenAt: state.eraFrozenAt
    };
    persist.writeJsonAtomic(FILE, payload, '[civilization] 文明阶段');
  } catch (e) {
    console.error('[civilization] 保存失败：', e.message);
  }
}

/** 把一个落盘单元对象装进内存。 */
function loadUnitInto(id, rawU) {
  const u = freshUnit(id);
  if (Number.isFinite(Number(rawU.stage))) u.stage = Number(rawU.stage);
  u.stageSince = rawU.stageSince ?? null;
  u.pending = rawU.pending ?? null;
  u.history = Array.isArray(rawU.history) ? rawU.history.slice(-50) : [];
  state.units[id] = u;
}

function restore() {
  try {
    if (!fs.existsSync(FILE)) { seed(); }
    else {
      const raw = persist.readJson(FILE, '[civilization] 文明阶段') || {};
      if (raw && raw.playerLegacy && typeof raw.playerLegacy === 'object') state.playerLegacy = raw.playerLegacy;
      if (raw && raw.eraFrozenAt) state.eraFrozenAt = raw.eraFrozenAt;
      if (raw && raw.units && typeof raw.units === 'object') {
        // v2：单元容器
        state.units = Object.create(null);
        for (const [id, u] of Object.entries(raw.units)) loadUnitInto(id, u);
        if (!state.units[DEFAULT_ID]) state.units[DEFAULT_ID] = freshUnit(DEFAULT_ID);
      } else if (raw && typeof raw.stage !== 'undefined') {
        // v1 老档：顶层全局 stage → 迁移为默认单元（一次性、幂等）
        state.units = Object.create(null);
        loadUnitInto(DEFAULT_ID, raw);
        console.log('[civilization] 检测到旧版全局文明阶段存档，已迁移为单元容器（default）');
      } else {
        seed();
      }
    }
  } catch (e) {
    console.error('[civilization] 读取失败，用 config 兜底：', e.message);
    seed();
  } finally {
    // 无论从哪来，都把"阶段真值"接回 config：eraUnlocked() 从此读本模块
    CFG.setStageProvider(() => unitStage(DEFAULT_ID));
    CFG.setUnitEraProvider((id, eraGate) => unitUnlocked(id, eraGate));
  }
  // 启动时刻兜底：默认单元还没 stageSince 的话补上（与旧版一致）
  const d = state.units[DEFAULT_ID];
  if (d && !d.stageSince) d.stageSince = Date.now();
}

function seed() {
  state.units = Object.create(null);
  state.units[DEFAULT_ID] = freshUnit(DEFAULT_ID);
}

// ======================================================================
// 查询 —— 全局（无 id）= 默认单元；单元级 = 带 id
// ======================================================================
/** 当前（默认单元）阶段：1=狩猎 / 2=前农耕萌芽 / 3=农耕 */
function stage() { return unitStage(DEFAULT_ID); }
/** 某文明单元的阶段；单元不存在时按 config 默认阶段（未归属实体按全局默认纪元算）。 */
function unitStage(id) {
  const u = getUnitRaw(id);
  return u ? u.stage : (CFG.config.civilization.stage || 1);
}

/** 该念头在默认单元是否存在（代理 config.eraUnlocked，语义一致） */
function unlocked(eraGate) { return unitUnlocked(DEFAULT_ID, eraGate); }
/** 该念头在指定文明单元是否存在（B1 单元级门禁）。 */
function unitUnlocked(id, eraGate) { return unitStage(id) >= (eraGate || 1); }

function since() { return unitSince(DEFAULT_ID); }
function unitSince(id) { const u = getUnitRaw(id); return u ? u.stageSince : null; }

function pending() { return unitPending(DEFAULT_ID); }
function unitPending(id) { const u = getUnitRaw(id); return u ? u.pending : null; }

function history() { return unitHistory(DEFAULT_ID); }
function unitHistory(id) { const u = getUnitRaw(id); return u ? u.history.slice() : []; }

// ======================================================================
// 单元容器管理（B1 新增）
// ======================================================================
/** 列出所有文明单元 id。 */
function listUnits() { return Object.keys(state.units); }

/** 读某单元的快照（pending / history 拷出；不存在返回 null）。 */
function getUnit(id) {
  const u = getUnitRaw(id);
  if (!u) return null;
  return {
    id: u.id,
    stage: u.stage,
    stageSince: u.stageSince,
    pending: u.pending ? { ...u.pending } : null,
    history: u.history.slice()
  };
}

/**
 * 显式创建一个文明单元（一个部落 / 城邦 = 一个独立纪元状态）。
 * @param {string} id 单元 id（部落 / 城邦名）
 * @param {{stage?:number, stageSince?:number}} [opts]
 * @returns {object} 新单元
 */
function createUnit(id, opts = {}) {
  const key = nid(id);
  if (state.units[key]) return state.units[key];
  const u = freshUnit(key);
  if (Number.isFinite(Number(opts.stage))) u.stage = Number(opts.stage);
  if (opts.stageSince) u.stageSince = opts.stageSince;
  state.units[key] = u;
  save();
  return u;
}

// ======================================================================
// L2 · 文明档案冻结移交（docs/00-服务器史诗/文明落地方案 §3）
//   时代更迭 = 运营手动下达（world:era_switch），冻结当前世界状态为
//   world/civilization-legacy.json，作为春秋段引擎启动基线（只读，1 对 1）。
// ======================================================================
/** 玩家行为遗产写入接口（P-D 行为管线调用：守夜 / 研究 / 掌权 → playerLegacy）。 */
function setPlayerLegacy(key, value) {
  if (!key) return { ok: false, error: '缺 key' };
  state.playerLegacy[key] = value;
  save();
  return { ok: true, key, value };
}

/** 读玩家行为遗产（冻结前可查；只读拷贝）。 */
function playerLegacy() {
  return { ...state.playerLegacy };
}

/** 是否已冻结（时代更迭后 legacy 只读，1 对 1 铁律）。 */
function eraFrozen() { return state.eraFrozenAt; }

/** 读已冻结的文明档案（只读；未冻结返回 null）。 */
function readLegacy() {
  try {
    if (!fs.existsSync(LEGACY_FILE)) return null;
    return persist.readJson(LEGACY_FILE, '[civilization] 文明档案') || null;
  } catch (e) {
    console.error('[civilization] 读文明档案失败：', e.message);
    return null;
  }
}

/** 组装 legacy 档案（§3.1 结构；按玩家文明进度决定完整版 / 默认档案兜底）。 */
function buildLegacy(reason, nowMs) {
  const cal = require('./calendar');
  const d = getUnitRaw(DEFAULT_ID) || freshUnit(DEFAULT_ID);
  const complete = d.stage >= 3; // 已到农耕（历法诞生）→ 完整版；否则默认档案（伏羲传说版）兜底
  return {
    legacy: {
      era: complete ? '农耕初期' : '旧石器狩猎',
      serverId: 'server-01',
      calendar: {
        system: '双轨历',
        civilTrackDays: cal.Y,
        lunarTrackDays: cal.M,
        driftPerYear: cal.DRIFT,
        metonicYears: 19,
        ropeYear12: 12,
        ropeYear13: 13
      },
      observation: {
        duskOpen: true,
        dawnElite: true,
        twoTalentTracks: ['日间记录者', '夜间校验者']
      },
      authority: complete
        ? { holder: '畴人', power: '决定今年发绳之数', knowledgeLayers: ['公开层-解绳', '研究层-漂移/十九年表'] }
        : { holder: '伏羲（传说）', power: '斗柄定季·月相计月', knowledgeLayers: ['公开层-解绳'] },
      playerLegacy: { ...state.playerLegacy }
    },
    frozenAt: nowMs,
    reason: reason || '运营手动时代更迭',
    stage: d.stage,
    complete
  };
}

/**
 * 冻结当前文明状态为文明档案（时代更迭移交）。
 * @param {string} reason 切换原因（写进档案，可追溯）
 * @param {{force?:boolean}} [opts] force=true 允许覆盖已冻结档案（默认拒绝，1 对 1 铁律）
 * @returns {{ ok:boolean, file:string, complete:boolean, reason:string }}
 */
function freezeLegacy(reason, opts = {}) {
  if (state.eraFrozenAt && !opts.force) {
    return { ok: false, file: LEGACY_FILE, reason: '已冻结（一份文明档案，一对一铁律）；force 可覆盖' };
  }
  const nowMs = Date.now();
  const payload = buildLegacy(reason, nowMs);
  if (!fs.existsSync(WORLD_DIR)) fs.mkdirSync(WORLD_DIR, { recursive: true });
  persist.writeJsonAtomic(LEGACY_FILE, payload, '[civilization] 文明档案冻结');
  state.eraFrozenAt = nowMs;
  save();
  return { ok: true, file: LEGACY_FILE, complete: payload.complete, reason: payload.reason };
}

// ======================================================================
// 评估：够不够格进阶（**只评估，默认不翻档**）—— 可按单元
// ======================================================================
/**
 * 评估某单元是否够格进阶。
 * @param {string} id 文明单元 id（空=默认单元）
 * @param {object} signals 世界侧生态信号
 *   populationPressure {number} [0,1] 当前狩猎压力（衰减量，停猎会回落）
 *   mammothDensity     {number} [0,1] 猛犸种群密度（1=满）
 *   herdsGone          {boolean} 是否已有兽群灭绝/不可恢复
 * @param {number} nowMs
 * @returns {{ ok:boolean, applied:boolean, toStage:number|null, reason:string }}
 */
function evaluateUnit(id, signals = {}, nowMs = Date.now()) {
  const u = getOrCreate(id);
  const th = (CFG.config.civilization.thresholds) || {};
  const target = u.stage + 1;
  const rule = target === 2 ? th.toStage2 : target === 3 ? th.toStage3 : null;
  if (!rule) return { ok: false, applied: false, toStage: null, reason: '已经是最终阶段（或规则缺失）' };

  const pop = num(signals.populationPressure);
  const den = num(signals.mammothDensity, 1);
  const met =
    pop >= (rule.populationPressure ?? 1) &&
    den <= (rule.mammothDensityMax ?? 0) &&
    (!rule.requireHerdsGone || !!signals.herdsGone);

  let applied = false;
  if (met) {
    if (!u.pending || u.pending.toStage !== target) {
      u.pending = { toStage: target, since: nowMs, days: 0, ready: false };
    }
    u.pending.days = (nowMs - u.pending.since) / 86400000;
    u.pending.ready = u.pending.days >= (rule.sustainDays ?? 60);
    if (u.pending.ready && CFG.config.civilization.autoAdvance) {
      applyStage(u, target, '生态压力达标，自动进阶', nowMs);
      applied = true;
    }
  } else if (u.pending && u.pending.toStage === target) {
    // 压力回落 ⇒ 计时清零（不是"欠着"：停猎就该恢复，与 D2 一致）
    u.pending = null;
  }
  save();
  return {
    ok: met,
    applied,
    toStage: target,
    reason: met
      ? (applied ? '已达标并翻档' : `已达标，持续 ${u.pending.days.toFixed(1)}/${rule.sustainDays} 天（autoAdvance=false，不翻档）`)
      : `未达标（压力 ${pop.toFixed(2)}/${rule.populationPressure}，兽群密度 ${den.toFixed(2)}/${rule.mammothDensityMax}）`
  };
}

/** 全局评估（旧签名，作用于默认单元）。 */
function evaluate(signals = {}, nowMs = Date.now()) { return evaluateUnit(DEFAULT_ID, signals, nowMs); }

// ======================================================================
// 翻档（手动 / 自动共用）—— 可按单元
// ======================================================================
/**
 * 翻某单元的档。
 * @param {string} id 文明单元 id（空=默认单元）
 * @param {number} to  目标阶段
 * @param {string} reason 为什么（写进 history，可追溯）
 * @param {number} nowMs
 */
function setUnitStage(id, to, reason = '手动翻档', nowMs = Date.now()) {
  const u = getOrCreate(id);
  const changed = applyStage(u, to, reason, nowMs);
  save();
  return changed;
}

/** 全局翻档（旧签名，作用于默认单元）。 */
function setStage(to, reason = '手动翻档', nowMs = Date.now()) {
  return setUnitStage(DEFAULT_ID, to, reason, nowMs);
}

// 加载期即挂上 provider（各模块 require 本模块后就能拿到真阶段）
restore();

module.exports = {
  restore, save,
  stage, unlocked, since, pending, history,
  evaluate, setStage,
  FILE, LEGACY_FILE,
  // —— B1 单元级容器 ——
  DEFAULT_ID,
  listUnits, getUnit, createUnit,
  unitStage, unitUnlocked, unitSince, unitPending, unitHistory,
  setUnitStage, evaluateUnit,
  // —— L2 文明档案冻结移交 ——
  setPlayerLegacy, playerLegacy, eraFrozen, readLegacy, freezeLegacy
};
