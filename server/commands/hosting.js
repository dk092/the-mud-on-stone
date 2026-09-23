// server/commands/hosting.js
// 托管 / 日志查询 / 停止托管 / 托管指令（委托 startCraftFromHosting）
'use strict';

const HANDLERS = [
  // 【这一趟 · 交代】主动歇下（叙事名「托付族里」）。
  //   ⚠️ 排在最前：它返回的是 `action:'left_world'`，index.js 靠这个值弹「歇下」卡片并广播名册。
  //      与下面 `raw.startsWith('托管 ')` 不共享前缀（托付 ≠ 托管），不会互相吞掉。
  { test: (raw) => raw === '托付族里',
    run: (w, pid) => w.stewardLeave(pid) },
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
