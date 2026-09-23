'use strict';
// siteRules.js —— 施工选址映射层：真实地形高程驱动坡度，替代 detRand 伪随机
// ============================================================================
// 【定位】docs/07 P0 选址映射层（R3）。把"坡度"从确定性伪随机（detRand，
//   与地图真实地形无关、且 scoutSurvey 还混入小时导致不可复测）改为：
//   真实分区高程带 + 带内北高南低梯度 + 稳定微地形（tile 粒度，同坐标复测一致）。
//   让"坡有多陡"成为玩家可复测的真实坐标属性（docs/10 比例尺 1px=5m）。
//
// 【来源】真实地形 = world.state.regions（map.json regions 层的 elevation，
//   类别型：high/mid-high/mid/low，北境→南境递减）。
// 【确定性】slopeAt(x,y) 同坐标恒同结果，无时间依赖（修掉 scoutSurvey 的 +小时）。
//
// 【循环安全】本文件不 require world（避免 construction↔world 环）；
//   需 regions 时惰性 require world（learn.js 同款模式，运行时 world 已缓存）。
// ============================================================================

const explore = require('./explore'); // PX_PER_METER、getRegionAt（不 require world，无环）

let _world = null;
function W() { return _world || (_world = require('./world')); }

// 分区高程带（类别型）→ 基准坡度（°）：北境陡、南境缓（docs/09 海拔带 1400m→400m）
const BAND_BASE = { high: 22, 'mid-high': 18, mid: 13, low: 8 };
const BAND_GRADIENT = 7; // 带内每向南推进一格的坡度衰减（北高南低）
const TILE_PX = 16;      // 微地形粒度：同 16px tile 内坡度一致（patchy，像真实地形）
const MICRO_SPAN = 6;    // 微地形起伏幅度（±3°）

/** 稳定微地形哈希：同 tile 同值，patchy，可复测 */
function tileHash(tx, ty) {
  const v = Math.sin(tx * 12.9898 + ty * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/** 坐标所在分区（world.state.regions，含 elevation/tag） */
function regionAt(x, y) {
  const regions = (W().state && W().state.regions) || [];
  return explore.getRegionAt(x, y, regions) || null;
}

/** 真实坡度（°）：分区基准 + 带内北→南梯度 + 稳定微地形；确定性、可复测 */
function slopeAt(x, y) {
  const r = regionAt(x, y);
  const elev = r && r.elevation ? r.elevation : 'mid';
  const base = BAND_BASE[elev] != null ? BAND_BASE[elev] : 13;
  let grad = 0;
  if (r && r.height > 0) {
    const pos = Math.max(0, Math.min(1, (y - r.y) / r.height));
    grad = -Math.round(pos * BAND_GRADIENT);
  }
  const tx = Math.floor(x / TILE_PX), ty = Math.floor(y / TILE_PX);
  const micro = Math.round((tileHash(tx, ty) - 0.5) * MICRO_SPAN);
  return Math.max(3, base + grad + micro);
}

/** 分区名（北境/中北/中南/南境），用于叙事坐标定位 */
function regionLabel(x, y) {
  const r = regionAt(x, y);
  return (r && (r.tag || r.name)) || '荒原';
}

module.exports = { slopeAt, regionLabel, regionAt };
