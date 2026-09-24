'use strict';
// siteRules.js —— 施工选址映射层：真实地形高程驱动坡度，替代 detRand 伪随机
// ============================================================================
// 【定位】docs/07 P0 选址映射层（R3）。把"坡度"从确定性伪随机（detRand，
//   与地图真实地形无关、且 scoutSurvey 还混入小时导致不可复测）改为：
//   军事级真值层 layers.slopeOf（docs/09 建设值：带内宏观坡度 + 地貌锚点 + 微地形，
//   同坐标复测一致；北境南缘陡坎带 / 双乳丘 / 山麓 = 上位坡）。让"坡有多陡"
//   成为玩家可复测的真实坐标属性（docs/10 比例尺 1px=5m）。
//
// 【F2 扩展】冻窖/熏沟/熏房的背阴、低洼、干燥、风暴露四要素同样从 detRand 伪随机
//   改为 layers.js 真实地形派生（shadeAt / lowlandAt / drynessAt / windExposureAt），
//   全部同坐标恒同结果，无时间依赖。
//
// 【来源】真值 = server/layers.js（docs/09 军事级图层；无环：只 require explore/fauna，
//   不 require world）。
// 【确定性】slopeOf(x,y) 同坐标恒同结果，无时间依赖。
//
// 【循环安全】本文件不 require world（避免 construction↔world 环）；layers 亦无环。
// ============================================================================

const layers = require('./layers'); // 军事级真值层（无环：只 require explore/fauna）

/** 真实坡度（°）：docs/09 军事级图层，确定性、可复测 */
function slopeAt(x, y) {
  return layers.slopeOf(x, y);
}

/** 分区名（北境/中北/中南/南境），用于叙事坐标定位 */
function regionLabel(x, y) {
  const r = layers.regionAt(x, y);
  return (r && (r.tag || r.name)) || '荒原';
}

/** 分区对象（含 F8 数值海拔区间 elev_m_min/max） */
function regionAt(x, y) {
  return layers.regionAt(x, y);
}

/** 背阴度 0-1：北高南低，Y 小=北=背阴；结合坡度（陡坡北壁更背阴） */
function shadeAt(x, y) {
  const r = layers.regionAt(x, y);
  const bandY = r ? (y - r.y) / r.h : 0.5; // 0=北缘(背阴), 1=南缘(向阳)
  const slope = layers.slopeOf(x, y);
  const slopeFactor = Math.min(1, (slope - 3) / 30); // 陡坡背阴效应更强
  return Math.max(0, Math.min(1, (1 - bandY) * 0.7 + slopeFactor * 0.3));
}

/** 低洼度 0-1：海拔低于区域基准越多越低洼 */
function lowlandAt(x, y) {
  const elev = layers.elev(x, y);
  const base = layers.bandBaseAt(x, y);
  const delta = base - elev; // 正=低于基准=低洼
  return Math.max(0, Math.min(1, 0.5 + delta / 100));
}

/** 干燥度 0-1：离河越远+植被越干燥=越高 */
function drynessAt(x, y) {
  const ri = layers.riverInfo(x, y);
  const distFactor = Math.min(1, ri.riverDistM / 2000); // 2km外算干
  const veg = layers.vegAt(x, y);
  const vegFactor = /苔原|干草|疏林/.test(veg.veg || '') ? 0.8 : 0.4;
  return Math.max(0, Math.min(1, distFactor * 0.6 + vegFactor * 0.4));
}

/** 风暴露度 0-1：有岩洞遮蔽=低，开阔地=高 */
function windExposureAt(x, y, hasShelter) {
  if (hasShelter) return 0.2;
  const slope = layers.slopeOf(x, y);
  return Math.max(0.3, Math.min(1, 0.5 + (slope - 10) / 40));
}

module.exports = { slopeAt, regionLabel, regionAt, shadeAt, lowlandAt, drynessAt, windExposureAt };
