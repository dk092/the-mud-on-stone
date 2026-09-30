// server/commands/plaster.js
// G1 plaster 增强施工（docs/08/02 §一 / docs/12 G1）：抹墙/砌面/筑火塘壁/抹浆
'use strict';

module.exports = function dispatch(raw, playerId, world) {
  if (/^(抹墙|砌面|筑火塘壁|抹浆|抹 洞壁|抹 坑壁|抹 火塘壁)/.test(raw)) {
    return world.plasterCmd(playerId, raw.replace(/^抹墙|^砌面|^筑火塘壁|^抹浆|^抹 洞壁|^抹 坑壁|^抹 火塘壁/, ''));
  }
  return null;
};
