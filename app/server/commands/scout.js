// server/commands/scout.js
// 侦查 + 水源 + 记录 + 勘探 + 饮水
'use strict';

const HANDLERS = [
  // === 侦查主链 ===
  { test: (raw) => raw === '踏勘' || raw === '勘察' || raw === '踏勘地形' || raw === '观察地形',
    run: (w, pid) => w.scoutSurvey(pid) },
  { test: (raw) => raw === '观察兽迹' || raw === '看足迹',
    run: (w, pid) => w.scoutTrack(pid) },
  { test: (raw) => raw === '勘察兽道' || raw === '看兽道' || raw === '探兽道',
    run: (w, pid) => w.scoutTrail(pid) },
  { test: (raw) => raw === '感知风向' || raw === '风向',
    run: (w, pid) => w.scoutWind(pid) },
  { test: (raw) => raw === '潜行' || /^潜行\s/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw === '潜行' ? '' : raw.slice(2).trim();
      return w.scoutStealth(pid, arg);
    } },
  // ⚠️ v0.7.16：菜单里写的是「瞭望东」（不带空格），原来的 `/^瞭望\s/` 漏了它 ⇒ 被方向解析当成移动。
  { test: (raw) => /^瞭望/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw.slice(2).trim();
      return w.scoutLook(pid, arg);
    } },
  { test: (raw) =>
      raw === '探查水源' || raw === '找水' || /^探查水源\s/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw === '探查水源' || raw === '找水' ? '' : raw.replace(/^探查水源/, '').trim();
      return w.scoutWater(pid, arg);
    } },

  // === 跟踪象群（tracking 模块直接调用，不走 world handler）===
  { test: (raw) => raw === '跟踪象群' || raw === '跟踪兽群',
    run: (w, pid) => {
      const player = w.state.players.get(pid);
      const r = w.tracking.startTrack(player);
      if (r.ok) return { ok: true, action: 'scout', title: '【跟踪】', lines: [r.message], ...w.observe(pid) };
      if (r.text) return { ok: true, action: 'scout', title: r.scoutErr ? '【生理预警】' : '【跟踪】', lines: [r.text], ...w.observe(pid) };
      return { ok: false, error: r.error };
    } },
  { test: (raw) => raw === '停止跟踪',
    run: (w, pid) => {
      const player = w.state.players.get(pid);
      return { ok: true, action: 'message', message: w.tracking.stopTrack(player), ...w.observe(pid) };
    } },

  // === 勘探（高阶：缓坡黏地挖阱）===
  { test: (raw) =>
      raw === '勘探' || raw === '勘探地势' || raw === '查地势' || raw === '找挖陷阱' || raw === '找挖阱',
    run: (w, pid) => w.scoutEcology(pid) },

  // === 记录 ===
  { test: (raw) => raw === '记录',
    run: (w, pid) => w.recordNearby(pid) },

  // === 饮水 ===
  { test: (raw) => raw === '饮水', run: (w, pid) => w.drink(pid) },
  // 注：drinkWater 喝储备水在 craft.js 里没覆盖，保留在 state.js
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) {
      return h.run(w, playerId, raw);
    }
  }
  return null;
};
