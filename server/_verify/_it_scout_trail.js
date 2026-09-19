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
