// server/commands/trap.js
// 落石陷阱：检查 / 收陷阱（转发 trapTrigger 模块）
// 注：construction 循环转发在 world.js command() 里（需要 player + raw + ctx 复杂参数），留待后续
'use strict';

const HANDLERS = [
  { test: (raw) => raw === '检查陷阱' || raw === '查看机关',
    run: (w, pid) => {
      const player = w.state.players.get(pid);
      // 非 owner 在别人落石机关附近：不报错也不暴露机关内部状态
      const nearAny = w.traps.nearby(player.x, player.y, 20);
      const nearOwn = nearAny.find(t => t.type === 'deadfall' && t.ownerId === player.id);
      if (!nearOwn) {
        const nearOther = nearAny.find(t => t.type === 'deadfall' && t.ownerId && t.ownerId !== player.id);
        if (nearOther) {
          return { ok: true, action: 'scout', title: '【这坑有主】',
            lines: ['这坑有主——石体与绊线都被人收拾过，你看不出深浅，也不好贸然去动它。'],
            ...w.observe(pid) };
        }
      }
      return w.trapTrigger.checkTrap(player, { resources: w.state.resources, ...w.observe(pid) });
    } },
  { test: (raw) => raw === '收陷阱' || raw === '回收机关',
    run: (w, pid) => {
      const player = w.state.players.get(pid);
      return w.trapTrigger.collectTrap(player, { resources: w.state.resources, ...w.observe(pid) });
    } },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
