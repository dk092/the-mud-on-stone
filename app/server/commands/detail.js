// server/commands/detail.js
// F1 状态机详情卡（docs/06）：「查看详情 <主题> / 详情 <主题>」→ world.detailCardCmd
'use strict';

module.exports = function dispatch(raw, playerId, world) {
  const m = /^(查看详情|详情)\s*(.+)$/.exec(raw);
  if (!m) return null;
  return world.detailCardCmd(m[2].trim());
};
