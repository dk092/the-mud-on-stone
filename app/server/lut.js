'use strict';
// lut.js —— 离散度查表管理系统（docs/13 H10）
// ============================================================================
// 【定位】把物理/状态机计算按「离散参数网格」预计算成查表，服务器按需直查：
//   · 玩家指令参数命中网格（近似值落表内）→ 直接返回预估值，**不再做实时计算（省 CPU）**
//   · 参数不在表内（新系统/新工具/超范围）→ 实时计算一次并补进 extras 缓存，
//     后续同参数（同格点）直接查表命中（from='lut_extra'）
//   · 命中/未命中统计 + miss 明细 → 运营据此看表覆盖率，扩网格/建新表
// 【表 = 什么】一张表 = 若干维度（dims：key/min/max/step）× 计算函数（fn）→ 输出字段
//   离散化：参数 round 到最近格点；表内 = 所有维度在界内（含半格余量）；表外 = 任一越界
// 【一致性】grid / extras / live 三条路径都用**离散格点值**调用同一个 fn ⇒ 同格点同结果
// 【无环】只 require store/_dataRoot；计算函数由注册方注入（physics/layers 等，运行时不 require）
// 【持久化】extras 补表 + 统计落盘 .data/world/lut.json（world.init 时 load + build）
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');

const LUT_FILE = path.join(dataRoot(), 'world', 'lut.json');

// 已注册表：name -> { cfg:{dims,fn,fields,desc}, grid:Map(key->result), misses:[...], builtAt }
const tables = new Map();
// 运行时补表缓存：`${name}|${key}` -> result（跨重启由 load 恢复）
let extras = new Map();
let stats = { totalHits: 0, totalMisses: 0, liveCount: 0 };
let dirty = false;

/** 注册一张离散表。cfg: { dims:[{key,min,max,step}], fn(离散格点参数)->结果对象, fields:[...], desc? } */
function register(name, cfg) {
  tables.set(name, { cfg, grid: null, misses: [], builtAt: 0 });
  return name;
}

/** 参数 → 离散格点。inRange 允许半格余量（round 落界内） */
function discretize(v, dim) {
  const i = Math.round((v - dim.min) / dim.step);
  const value = dim.min + i * dim.step;
  const inRange = v >= dim.min - dim.step / 2 - 1e-9 && v <= dim.max + dim.step / 2 + 1e-9;
  return { index: i, value: +value.toFixed(6), inRange };
}

/** 全网格预计算（笛卡尔积）→ grid */
function build(name) {
  const t = tables.get(name);
  if (!t) return null;
  const { dims, fn } = t.cfg;
  const grid = new Map();
  const rec = (axis, indices, params) => {
    if (axis === dims.length) {
      const key = indices.join('|');
      grid.set(key, fn(params));
      return;
    }
    const d = dims[axis];
    const n = Math.floor((d.max - d.min) / d.step + 1e-9) + 1;
    for (let i = 0; i < n; i++) {
      const value = d.min + i * d.step;
      rec(axis + 1, [...indices, i], { ...params, [d.key]: value });
    }
  };
  rec(0, [], {});
  t.grid = grid;
  t.builtAt = Date.now();
  return grid.size;
}

/** 实时计算（用离散格点值）→ 写 extras 缓存 + 记 miss */
function live(t, name, dis, key, rawParams) {
  stats.totalMisses++;
  stats.liveCount++;
  const tMiss = t.misses;
  tMiss.push({ at: Date.now(), key, params: rawParams, discrete: dis.map(d => ({ key: d.key, value: d.value })) });
  if (tMiss.length > 200) tMiss.shift();
  const params = {};
  for (let i = 0; i < dis.length; i++) params[t.cfg.dims[i].key] = dis[i].value;
  const result = t.cfg.fn(params);
  extras.set(name + '|' + key, result);
  dirty = true;
  return result;
}

/**
 * 查表（唯一入口）：
 *   · 表内 + grid 已建 → { from:'lut', ...result }
 *   · 表内但未 build（注册未构建）→ 实时算并补 extras
 *   · 表外（新工具/超范围）→ 实时算并补 extras（from:'live'；同格点二次查询 → 'lut_extra'）
 * 返回 null 仅当表未注册。
 */
function lookup(name, rawParams) {
  const t = tables.get(name);
  if (!t) return null;
  const dis = t.cfg.dims.map(d => discretize(rawParams[d.key] ?? d.min, d));
  const allIn = dis.every(x => x.inRange);
  const key = dis.map(x => x.index).join('|');
  const ekey = name + '|' + key;
  if (allIn && t.grid) {
    const hit = t.grid.get(key);
    if (hit) { stats.totalHits++; return { from: 'lut', ...hit }; }
  }
  const cached = extras.get(ekey);
  if (cached) { stats.totalHits++; return { from: 'lut_extra', ...cached }; }
  const result = live(t, name, dis, key, { ...rawParams });
  return { from: 'live', ...result };
}

/** 命中率/统计/miss 摘要 */
function report() {
  const out = { stats: { ...stats }, tables: [] };
  for (const [name, t] of tables) {
    const n = t.grid ? t.grid.size : 0;
    out.tables.push({ name, desc: t.cfg.desc || '', dims: t.cfg.dims, gridPoints: n, builtAt: t.builtAt, misses: t.misses.length });
  }
  return out;
}

/** 单表 miss 明细（管理工具审计表外参数） */
function missDetail(name) {
  const t = tables.get(name);
  return t ? t.misses : [];
}

function save() {
  if (!dirty) return;
  try {
    const dir = path.dirname(LUT_FILE);
    fs.mkdirSync(dir, { recursive: true });
    persist.writeJsonAtomic(LUT_FILE, {
      savedAt: Date.now(),
      stats,
      extras: Object.fromEntries(extras),
      misses: Object.fromEntries([...tables.entries()].map(([n, t]) => [n, t.misses])),
    }, '[lut] 离散度查表');
    dirty = false;
  } catch (e) { /* 落盘失败不影响运行 */ }
}

function load() {
  try {
    if (!fs.existsSync(LUT_FILE)) return;
    const data = persist.readJson(LUT_FILE, '[lut] 离散度查表') || {};
    if (data.stats) stats = data.stats;
    if (data.extras && typeof data.extras === 'object') extras = new Map(Object.entries(data.extras));
    if (data.misses && typeof data.misses === 'object') {
      for (const [n, arr] of Object.entries(data.misses)) {
        const t = tables.get(n);
        if (t && Array.isArray(arr)) t.misses = arr;
      }
    }
  } catch (e) { /* 读失败不影响运行 */ }
}

/** 世界启动入口：恢复补表 + 统计，重建全部网格 */
function init() {
  load();
  for (const name of tables.keys()) build(name);
  return tables.size;
}

module.exports = { register, build, lookup, report, missDetail, save, load, init, discretize };
