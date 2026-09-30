// server/commands/landmark.js
// F10 地标坐标（docs/10/04）：「查看地标 / 地标」→ world.landmarkListCmd
// 六大命名地标：方位词 + 距离词 + 残片；不弹坐标数字（铁律 1）
'use strict';

module.exports = function dispatch(raw, playerId, world) {
  if (raw === '查看地标' || raw === '地标' || raw === '方位') {
    return world.landmarkListCmd(playerId);
  }
  return null;
};
