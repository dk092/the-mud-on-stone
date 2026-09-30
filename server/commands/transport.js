// server/commands/transport.js
// 拖架（印第安雪橇）指令组
// lazy require ../world 避免循环依赖：world.js 先加载 → 此模块再 require world 时 world 已完整
'use strict';

const HANDLERS = [
  // === 造拖架（属于 craft 组，但指令路由放 transport 这里）===
  { test: (raw) =>
      raw === '造拖架' || raw === '做拖架' || raw === '打拖架' ||
      raw === '打制拖架' || raw === '做雪橇' || raw === '造雪橇',
    run: (w, pid) => w.craftTravois(pid) },

  // === 查看拖架 ===
  { test: (raw) =>
      raw === '查看拖架' || raw === '看拖架' || raw === '查看雪橇',
    run: (w, pid) => w.inspectTravoisCmd(pid) },

  // === 上架（从尸体直接割肉上架）===
  { test: (raw) =>
      raw === '上架' || raw === '装货' || raw === '从尸体上架' ||
      /^上架\s*\d*$/.test(raw) || /^装货\s*\d*$/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw.replace(/^(上架|装货|从尸体上架)\s*/, '').trim();
      return w.loadTravoisFromCarcassCmd(pid, arg);
    } },

  // === 装架（从背包倒肉到架上）===
  { test: (raw) => raw === '装架' || raw === '码架' || raw === '把肉装架',
    run: (w, pid) => w.loadTravoisFromBagCmd(pid) },

  // === 卸架 ===
  // v0.7.16：菜单写的是「卸下 / 下货」，这里原来漏了「卸下」
  { test: (raw) => raw === '卸架' || raw === '下货' || raw === '卸货' || raw === '卸下',
    run: (w, pid) => w.unloadTravoisCmd(pid) },

  // === 松架 ===
  { test: (raw) =>
      raw === '松架' || raw === '放下拖架' || raw === '解架' || raw === '撂下拖架',
    run: (w, pid) => w.detachTravoisCmd(pid) },

  // === 拉起 ===
  { test: (raw) =>
      raw === '拉起' || raw === '挂肩索' || raw === '拖架起来' || raw === '拾起拖架',
    run: (w, pid) => w.attachTravoisCmd(pid) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  for (const h of HANDLERS) {
    if (h.test(raw)) {
      const w = require('../world'); // lazy：world.js 先加载完，不会循环
      return h.run(w, playerId, raw);
    }
  }
  return null;
};
