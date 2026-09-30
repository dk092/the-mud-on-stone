// server/commands/medical.js
// 医疗指令组：检视伤口 / 包扎 / 敷兽脂（mud-commands v0.2 §七）
'use strict';

const HANDLERS = [
  { test: (raw) =>
      raw === '检视伤口' || raw === '查看伤口' || raw === '看看伤口',
    run: (w, pid) => w.examineWoundCmd(pid) },
  { test: (raw) =>
      raw === '包扎' || raw === '包扎伤口' || raw === '缠绷带' || raw === '缠树皮纤维',
    run: (w, pid) => w.bandageWoundCmd(pid) },
  { test: (raw) =>
      raw === '敷兽脂' || raw === '涂兽脂' || raw === '抹兽脂',
    run: (w, pid) => w.applyFatCmd(pid) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
