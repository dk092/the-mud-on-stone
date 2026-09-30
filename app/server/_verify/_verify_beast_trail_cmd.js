// _verify_beast_trail_cmd.js
// 验证「`勘察兽道` 指令 × `player.beastTrail` 状态」这条**指令层**链路（模型层见 `_verify_beast_trail.js`）：
//   跨两个昼夜、≥6 次种子样本 ⇒ `勘察兽道` 应把兽道**确认**下来，并记下 ≥1 个转弯点与所属兽群 id。
// 分工：`_verify_beast_trail.js` 测 fauna 侧的兽道/转弯/落坑加成模型；本脚本测 world 指令把模型接进角色的那一段。
// 2026-09-22 更名：原名 `_it_scout_trail.js`，不符合 AGENTS.md §3.1 的 `_verify_*.js` 命名（且 `_run_all.js`
//   只收 `_verify_*` ⇒ 它此前**从未进过全套回归**）。更名后自动纳入 `_run_all.js`。
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-it-trail-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');
const life = require('../life');
world.init();

const pid = 'it_scout_1';
const herd = fauna.state.herds.find(h => h.kind === 'mammoth');
const player = {
  id: pid, name: '测试', role: 'member',
  x: Math.round(herd.homeX), y: Math.round(herd.homeY), // 就在兽群旁（<300m）
  life: life.createLifeState({ startAgeMs: 28 * (life.YEAR_MS || 28 * 365 * 24 * 3600 * 1000) }),
  marks: { confirmed: [], suspected: [], path: [] },
  beastTrail: { samples: [], confirmed: false, bends: [], trail: [], herdId: null },
  online: true, socket: null, task: null, building: null, craft: null,
  pendingConfirm: null, pendingNotices: [], offlineSince: null, offlineSnapshot: null,
  createdAt: Date.now(), lastSeen: Date.now()
};
world.state.players.set(pid, player);

// 种子样本：跨两个昼夜、≥6 次
const today = new Date();
const yest = new Date(today.getTime() - 26 * 3600 * 1000); // 跨天
const dayKey = d => d.toISOString().slice(0, 10);
player.beastTrail.samples = [
  { day: dayKey(yest), x: Math.round(herd.homeX), y: Math.round(herd.homeY), ts: yest.getTime() },
  { day: dayKey(yest), x: Math.round(herd.homeX) + 4, y: Math.round(herd.homeY), ts: yest.getTime() + 1000 },
  { day: dayKey(yest), x: Math.round(herd.homeX), y: Math.round(herd.homeY) + 4, ts: yest.getTime() + 2000 },
  { day: dayKey(today), x: Math.round(herd.homeX), y: Math.round(herd.homeY), ts: today.getTime() },
  { day: dayKey(today), x: Math.round(herd.homeX) + 4, y: Math.round(herd.homeY), ts: today.getTime() + 1000 },
  { day: dayKey(today), x: Math.round(herd.homeX), y: Math.round(herd.homeY) + 4, ts: today.getTime() + 2000 }
];

let r = null, err = null;
try { r = world.command(pid, '勘察兽道'); } catch (e) { err = e; }
console.log('err=', err && err.message);
console.log('confirmed=', player.beastTrail.confirmed);
console.log('bends=', JSON.stringify(player.beastTrail.bends));
console.log('herdId=', player.beastTrail.herdId);
console.log('ok=', r && r.ok, 'title=', r && r.title);
console.log('lines=', r && (r.lines || []).join(' | '));

const ok = player.beastTrail.confirmed === true
  && Array.isArray(player.beastTrail.bends) && player.beastTrail.bends.length >= 1
  && player.beastTrail.herdId === herd.id
  && (!r || r.ok);
console.log(ok ? '\nINTEGRATION: OK ✅' : '\nINTEGRATION: FAIL ❌');
process.exit(ok ? 0 : 1);
