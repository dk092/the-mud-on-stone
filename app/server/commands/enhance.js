// server/commands/enhance.js
// F6 增强材料（docs/08）：拾贝 / 割草 / 取土 / 磨粉 / 和泥
// 现代知识增强子技能：只增强、不出现代物、不弹数字；不在新手引导内，属玩家自己琢磨。
// 采集判定走世界坐标资源点（fish/spring/pebble 近水、bush 草甸、clay_slope 缓坡黏地）。
'use strict';

module.exports = function dispatch(raw, playerId, world) {
  if (raw === '拾贝' || raw === '捡贝壳' || raw === '摸河蚌' || raw === '摸贝') {
    return world.pickShell(playerId);
  }
  if (raw === '割草' || raw === '割草筋' || raw === '拔禾秆' || raw === '割草筋束') {
    return world.cutFiber(playerId);
  }
  if (raw === '取土' || raw === '取黏土' || raw === '挖黏土' || raw === '刨黏土') {
    return world.pickClay(playerId);
  }
  if (raw === '磨粉' || raw === '磨钙粉' || raw === '研磨贝壳' || raw === '砸贝磨粉') {
    return world.grindLime(playerId);
  }
  if (raw === '和泥' || raw === '拌泥' || raw === '和土泥') {
    return world.mixMortar(playerId, 'mud');
  }
  if (raw === '和草筋泥' || raw === '拌草筋泥') {
    return world.mixMortar(playerId, 'straw');
  }
  if (raw === '和钙粉泥' || raw === '拌钙粉泥' || raw === '和原始混凝土' || raw === '拌原始混凝土') {
    return world.mixMortar(playerId, 'lime');
  }
  return null;
};
