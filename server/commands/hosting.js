// server/commands/hosting.js
// 托管 / 日志查询 / 停止托管 / 托管指令（委托 startCraftFromHosting）
'use strict';

const HANDLERS = [
  { test: (raw) => raw === '查看托管任务列表' || raw === '托管任务' || raw === '当前托管',
    run: (w, pid) => w.listHostingTasks(pid) },
  { test: (raw) => raw === '查询当日劳作日志' || raw === '当日日志' || raw === '查看日志',
    run: (w, pid) => w.todayLog(pid) },
  { test: (raw) =>
      raw === '停止当前劳作' || raw === '暂停当前劳作' || raw === '暂停托管' || raw === '取消托管',
    run: (w, pid) => w.stopCurrentWork(pid) },
  { test: (raw) => raw.startsWith('托管 '),
    run: (w, pid, raw) => w.startCraftFromHosting(pid, raw) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
