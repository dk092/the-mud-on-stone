'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_encounter_probe.js —— 单人遭遇兽群：『试探逼近』接回（M3 · 维持冻结设计）
// ----------------------------------------------------------------------
// 冻结设计：单人可"试探逼近"、不可独自围猎（config.hunt.minParty=4 是铁律）。
// 不变量：
//   ① 试探逼近后，象群姿态前推一档（更警觉），且封顶 warning（不直达 charging 真冲）
//   ② 试探逼近不削减兽群数量、不触发落坑/猎杀（仍 single player）
//   ③ 叙事文案无数字（处境叙事，铁律1）
//   ④ 既有 继续 / 停止 选项仍可用
const world = require('../world');
const fauna = require('../fauna');
world.init();

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}
const NO_DIGIT = /[0-9]/;

let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;

const o = world.enterWorld({ name: '探', role: 'member' });
const id = o.player.id;

// 取一头活跃猛犸，姿态订到 unaware、记下数量
const h = fauna.state.herds.find(x => x.kind === 'mammoth' && x.status !== 'gone');
ok('存在可用的猛犸兽群', !!h);
h.posture = 'unaware'; h.postureAt = FAKE;
const countBefore = h.count;

// ======================================================================
console.log('=== 1. 单人「试探逼近」：姿态前推一档，不触发猎杀 ===');
world.state.players.get(id).pendingConfirm = { herdId: h.id };
const r = world.confirmEvent(id, '试探逼近', { now: FAKE });
ok('试探逼近决断成功', r && r.ok);
ok('姿态前推一档（unaware → noticing）', h.posture === 'noticing', 'posture=' + h.posture);
ok('姿态封顶 warning（不直达 charging 真冲）', h.posture !== 'charging');
ok('兽群数量未削减（不猎杀）', h.count === countBefore, `count ${countBefore}→${h.count}`);
ok('pendingConfirm 已清空', world.state.players.get(id).pendingConfirm === null);
const m1 = (r && r.message) || '';
ok('试探叙事无数字（铁律1）', !NO_DIGIT.test(m1), m1.slice(0, 40));

// ======================================================================
console.log('=== 2. 反复试探仍只推到 warning（不直达 charging）===');
h.posture = 'assessing'; h.postureAt = FAKE;
world.state.players.get(id).pendingConfirm = { herdId: h.id };
world.confirmEvent(id, '试探逼近', { now: FAKE });
ok('assessing → warning（前推一档）', h.posture === 'warning', 'posture=' + h.posture);
world.state.players.get(id).pendingConfirm = { herdId: h.id };
world.confirmEvent(id, '试探逼近', { now: FAKE });
ok('warning 试探不越过封顶（仍 warning，不 charging）', h.posture === 'warning', 'posture=' + h.posture);

// ======================================================================
console.log('=== 3. 既有 继续 / 停止 仍可用 ===');
world.state.players.get(id).pendingConfirm = { herdId: h.id };
const c = world.confirmEvent(id, '继续', { now: FAKE });
ok('继续 决断成功', c && c.ok);

world.state.players.get(id).pendingConfirm = { herdId: h.id };
const s = world.confirmEvent(id, '停止', { now: FAKE });
ok('停止 决断成功且清空 pending', s && s.ok && world.state.players.get(id).pendingConfirm === null);
ok('停止 叙事无数字', !NO_DIGIT.test((s && s.message) || ''));

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
Date.now = REAL_NOW;
if (fails) process.exitCode = 1;
