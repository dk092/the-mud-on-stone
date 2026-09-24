'use strict';
// siteRules.js —— 施工选址映射层：真实地形高程驱动坡度，替代 detRand 伪随机
// ============================================================================
// 【定位】docs/07 P0 选址映射层（R3）。把"坡度"从确定性伪随机（detRand，
//   与地图真实地形无关、且 scoutSurvey 还混入小时导致不可复测）改为：
//   军事级真值层 layers.slopeOf（docs/09 建设值：带内宏观坡度 + 地貌锚点 + 微地形，
//   同坐标复测一致；北境南缘陡坎带 / 双乳丘 / 山麓 = 上位坡）。让"坡有多陡"
//   成为玩家可复测的真实坐标属性（docs/10 比例尺 1px=5m）。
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

module.exports = { slopeAt, regionLabel, regionAt };
