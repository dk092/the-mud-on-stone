// server/commands/conflict.js
// 冲突类指令：动手/投掷石块/威慑 + 陷阱破坏（拆除/刨开伪装/推倒石台）
'use strict';

const HANDLERS = [
  // === 动手（近身致命，severity=grave）===
  { test: (raw) => raw === '动手' || raw === '冲突' || raw === '拼命',
    run: (w, pid) => w.conflictCmd(pid) },

  // === 投掷石块（远距离轻伤，severity=light，消耗卵石）===
  { test: (raw) =>
      raw === '投掷石块' || raw === '扔石头' || raw === '扔石块' || raw === '投石' ||
      /^投掷石块\s/.test(raw) || /^扔石头\s/.test(raw),
    run: (w, pid, raw) => {
      const target = raw.replace(/^(投掷石块|扔石头|扔石块|投石)\s*/, '').trim();
      return w.throwStoneCmd(pid, target);
    } },

  // === 威慑（吼叫示威，打断对方动作，不伤人）===
  { test: (raw) =>
      raw === '威慑' || raw === '吼叫示威' || raw === '吓一吓' ||
      /^威慑\s/.test(raw) || /^吓一吓\s/.test(raw),
    run: (w, pid, raw) => {
      const target = raw.replace(/^(威慑|吼叫示威|吓一吓)\s*/, '').trim();
      return w.intimidateCmd(pid, target);
    } },

  // === 拆除陷阱（彻底摧毁）===
  { test: (raw) => raw === '拆除陷阱' || raw === '毁陷阱' || raw === '砸陷阱',
    run: (w, pid) => w.sabotageTrapCmd(pid, 'destroy') },

  // === 刨开伪装（暴露陷阱但不毁）===
  { test: (raw) => raw === '刨开伪装' || raw === '揭开伪装' || raw === '扒开覆土',
    run: (w, pid) => w.sabotageTrapCmd(pid, 'reveal') },

  // === 推倒石台（仅落石机关）===
  { test: (raw) => raw === '推倒石台' || raw === '掀翻石台' || raw === '推石台',
    run: (w, pid) => w.sabotageTrapCmd(pid, 'overturn') },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
