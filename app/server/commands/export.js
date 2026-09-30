// server/commands/export.js
// F5 编年史视频化（docs/11 F5）：「导出视频 [编号]」→ 把一篇成功远征做成 10 秒豆包视频提示词
'use strict';

module.exports = function dispatch(raw, playerId, world) {
  const m = /^导出视频\s*(.*)$/.exec(raw);
  if (m) return world.chronicleVideoPromptCmd(playerId, m[1] || '');
  return null;
};
