// server/commands/larder.js
// 储藏点（洞内堆放点 / 冻窖）：存窖 / 取窖 / 查看粮仓
// ⚠️ 指令名沿用旧称（玩家已经记住「存窖 / 取窖 / 查看粮仓」）——
//   但**系统不再发仓**（v0.7.21 用户定案"游戏初期不设置公共粮仓"）：洞里那摊是玩家自己堆的，
//   无归属、无锁，谁走到都能取（铁律 7）。别名不改，改的是它指向的东西。
'use strict';

const HANDLERS = [
  { test: (raw) =>
      raw === '存窖' || raw === '存入粮仓' ||
      /^存窖\s/.test(raw) || /^存入粮仓\s/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw.replace(/^(存窖|存入粮仓)\s*/, '').trim();
      return w.storeToLarderCmd(pid, arg);
    } },
  { test: (raw) =>
      raw === '取窖' || raw === '取粮' || raw === '取食物' ||
      /^取窖\s/.test(raw) || /^取粮\s/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw.replace(/^(取窖|取粮|取食物)\s*/, '').trim();
      return w.takeFromLarderCmd(pid, arg);
    } },
  { test: (raw) =>
      raw === '查看粮仓' || raw === '看粮仓' || raw === '盘点' || raw === '查看仓廪',
    run: (w, pid) => w.inspectLarderCmd(pid) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
