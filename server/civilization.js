'use strict';
// ======================================================================
// 文明阶段状态机（2026-09-22）
// ----------------------------------------------------------------------
// 【为什么要有它】docs/02-时代规则/石器时代禁项与工艺白名单.md §四：
//   "该分时代解锁"的东西此前**没有任何门禁**，于是石器时代角色会冒出"想去种地"的念头（V1），
//   而《文明进化与时代更迭》要求的 civilization-level.json 也一直不存在（V2）。
//
// 【两条边界，别搞反】
//   1. **后端的世界可以真实**——感染、败血症、土壤里的芽，全都照实算。
//   2. **角色的认知受时代限制**——原始人脑子里没有"细菌""种植"这些范畴，
//      所以任何"需要靠认知才成立"的行为，都要挂 eraGate，由本模块的阶段值决定它存不存在。
//
// 【触发条件只有生态压力，没有"角色饿"】
//   农耕不是被饥饿逼出来的，是被"人还在、兽没了"逼出来的。
//   角色饿到死也不会推导出种植：他还没学会、社会未进化、周围没有例子。
//
// 【默认不推进、不打扰】
//   config.civilization.autoAdvance = false ⇒ 每轮只**评估并记录**到 pending，
//   不翻档、不推 notice、不分散玩家精力。等运营手动 advance() 才生效。
// ======================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');
const CFG = require('./config');

const WORLD_DIR = path.join(dataRoot(), 'world');
const FILE = path.join(WORLD_DIR, 'civilization-level.json');

const state = {
  stage: CFG.config.civilization.stage || 1,   // 当前阶段
  stageSince: null,                            // 进入本阶段的时刻
  pending: null,                               // { toStage, since, days, ready } —— 达标评估（未翻档）
  history: []                                  // [{ stage, at, reason }] —— 可追溯
};

// ======================================================================
// 持久化
// ======================================================================
function save() {
  try {
    if (!fs.existsSync(WORLD_DIR)) fs.mkdirSync(WORLD_DIR, { recursive: true });
    persist.writeJsonAtomic(FILE, state, '[civilization] 文明阶段');
  } catch (e) {
    console.error('[civilization] 保存失败：', e.message);
  }
}

function restore() {
  try {
    if (!fs.existsSync(FILE)) { seed(); return; }
    const raw = persist.readJson(FILE, '[civilization] 文明阶段') || {};
    state.stage = Number(raw.stage) || 1;
    state.stageSince = raw.stageSince ?? null;
    state.pending = raw.pending ?? null;
    state.history = Array.isArray(raw.history) ? raw.history : [];
  } catch (e) {
    console.error('[civilization] 读取失败，用 config 兜底：', e.message);
    seed();
  } finally {
    // 无论从哪来，都把"阶段真值"接回 config：eraUnlocked() 从此读本模块
    CFG.setStageProvider(() => state.stage);
  }
}

function seed() {
  state.stage = CFG.config.civilization.stage || 1;
  state.stageSince = state.stageSince || null;
  state.pending = state.pending || null;
  state.history = state.history || [];
  CFG.setStageProvider(() => state.stage);
}

// ======================================================================
// 查询
// ======================================================================
/** 当前阶段（1=狩猎 / 2=前农耕萌芽 / 3=农耕） */
function stage() { return state.stage; }
/** 该念头在这个时代是否存在（代理 config.eraUnlocked，语义一致） */
function unlocked(eraGate) { return state.stage >= (eraGate || 1); }
function since() { return state.stageSince; }
function pending() { return state.pending; }
function history() { return state.history.slice(); }

// ======================================================================
// 评估：够不够格进阶（**只评估，默认不翻档**）
// ======================================================================
/**
 * @param {object} signals 世界侧生态信号
 *   populationPressure {number} [0,1] 当前狩猎压力（衰减量，停猎会回落）
 *   mammothDensity     {number} [0,1] 猛犸种群密度（1=满）
 *   herdsGone          {boolean} 是否已有兽群灭绝/不可恢复
 * @param {number} nowMs
 * @returns {{ ok:boolean, applied:boolean, toStage:number|null, reason:string }}
 */
function evaluate(signals = {}, nowMs = Date.now()) {
  const th = (CFG.config.civilization.thresholds) || {};
  const target = state.stage + 1;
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
    if (!state.pending || state.pending.toStage !== target) {
      state.pending = { toStage: target, since: nowMs, days: 0, ready: false };
    }
    state.pending.days = (nowMs - state.pending.since) / 86400000;
    state.pending.ready = state.pending.days >= (rule.sustainDays ?? 60);
    if (state.pending.ready && CFG.config.civilization.autoAdvance) {
      setStage(target, '生态压力达标，自动进阶', nowMs);
      applied = true;
    }
  } else if (state.pending && state.pending.toStage === target) {
    // 压力回落 ⇒ 计时清零（不是"欠着"：停猎就该恢复，与 D2 一致）
    state.pending = null;
  }
  save();
  return {
    ok: met,
    applied,
    toStage: target,
    reason: met
      ? (applied ? '已达标并翻档' : `已达标，持续 ${state.pending.days.toFixed(1)}/${rule.sustainDays} 天（autoAdvance=false，不翻档）`)
      : `未达标（压力 ${pop.toFixed(2)}/${rule.populationPressure}，兽群密度 ${den.toFixed(2)}/${rule.mammothDensityMax}）`
  };
}

// ======================================================================
// 翻档（手动 / 自动共用）
// ======================================================================
/**
 * @param {number} to  目标阶段
 * @param {string} reason 为什么（写进 history，可追溯）
 * @param {number} nowMs
 */
function setStage(to, reason = '手动翻档', nowMs = Date.now()) {
  const n = Number(to) || 1;
  if (n === state.stage) return false;
  state.history.push({ stage: n, at: nowMs, reason });
  if (state.history.length > 50) state.history.shift();
  state.stage = n;
  state.stageSince = nowMs;
  state.pending = null;
  save();
  return true;
}

function num(v, dflt = 0) { const n = Number(v); return Number.isFinite(n) ? n : dflt; }

// 加载期即挂上 provider（各模块 require 本模块后就能拿到真阶段）
restore();
if (!state.stageSince) { state.stageSince = Date.now(); }

module.exports = {
  state,
  restore, save,
  stage, unlocked, since, pending, history,
  evaluate, setStage,
  FILE
};
