// server/commands/haul.js
// 搬运石球（S5 · 离合项）：堆石球 / 卸石球 / 取石球 / 查看石球堆（薄转发到 world → haul 模块）
'use strict';

const HANDLERS = [
  { test: (raw) => raw === '堆石球' || raw === '卸石球' || raw === '码石球',
    run: (w, pid) => w.dumpBallsCmd(pid) },
  { test: (raw) => raw === '取石球' || /^取石球\s*\d+$/.test(raw),
    run: (w, pid, raw) => w.takeBallsCmd(pid, raw) },
  { test: (raw) => raw === '查看石球堆' || raw === '看石球堆' || raw === '看石球',
    run: (w, pid) => w.viewBallsCmd(pid) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
