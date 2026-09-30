// server/commands/repair.js
// 工具维修指令组：检视工具 / 修补石矛 / 重磨刃口（mud-commands v0.2 §八）
'use strict';

const HANDLERS = [
  { test: (raw) =>
      raw === '检视工具' || raw === '查看工具' || raw === '检查工具' || raw === '看看工具',
    run: (w, pid) => w.inspectToolCmd(pid) },
  { test: (raw) =>
      raw === '修补石矛' || raw === '修石矛' || raw === '重新捆扎矛头',
    run: (w, pid) => w.repairSpearCmd(pid) },
  { test: (raw) =>
      raw === '重磨刃口' || raw === '磨刃口' || raw === '磨刃' || raw === '磨斧刃' || raw === '磨石片',
    run: (w, pid) => w.regrindEdgeCmd(pid) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
