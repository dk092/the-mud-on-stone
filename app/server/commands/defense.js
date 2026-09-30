// server/commands/defense.js
// 营地防御：搬石头 / 堆枝堵洞 / 掩埋尸体 / 查看洞口（薄转发到 defense 模块）
'use strict';

const defense = require('../defense');

module.exports = function dispatch(raw, playerId, worldRef) {
  return defense.dispatch(raw, playerId, worldRef);
};
