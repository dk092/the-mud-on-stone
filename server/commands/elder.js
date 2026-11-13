// server/commands/elder.js
// 「请教 <入门技能 / 工艺>」与「请教 引导」—— 族中长者的教学入口（v0.7.19）
// ---------------------------------------------------------------------------
// ⛔ 他**只教**，不代工：本文件与 `world.askElder` 都不产出任何物品、不推进任何工序，
//    不替玩家做哪怕一锤子。教完，玩家用**自己**的指令集去做（AGENTS.md §1.6 第 2 条）。
//
// ⚠️ 两条指令都必须**早于 `command()` 末尾的方向解析**返回 —— 这一条由 commands/ 派遣机制
//    天然保证（`COMMAND_DISPATCHERS` 在硬编码分支之前跑）。别把「请教」挪进硬编码区。
'use strict';

const HANDLERS = [
  // 课堂（2026-11-13）：只讲**此刻这一节**；站在他跟前、正开课时才作数。
  //   与「请教」的分工见 `world.attendClass` 头注 —— 听课是"插班"，请教是"单项补救"。
  { test: (raw) => /^听课$/.test(raw) || /^听讲$/.test(raw) || /^上课$/.test(raw),
    run: (w, pid) => w.attendClass(pid) },
  // 不带宾语：列出"长者眼下能教你的还有哪些"（发现入口，不靠猜指令）
  { test: (raw) => raw === '请教',
    run: (w, pid) => w.askElder(pid, '') },
  // 带宾语：`请教 踏勘` / `请教 皮囊` / `请教 引导`
  { test: (raw) => /^请教\s+/.test(raw),
    run: (w, pid, raw) => w.askElder(pid, raw.replace(/^请教\s+/, '').trim()) },
];

module.exports = function dispatch(raw, playerId) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
