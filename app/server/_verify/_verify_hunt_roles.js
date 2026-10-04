// _verify_hunt_roles.js
// 验证「围猎协作可见性 + 分工」：
//   1) 分工指令：滚石组 / 警戒组 / 刺击组 / 休息 / 退出 能正确落到 player.huntRole；
//   2) 未识别的分工词要报错，不静默；
//   3) 队伍指令能列出在场者与各自活计；
//   4) 呐喊必须带 worldNotice（type:'shout'）——全族听得见哪边在赶兽群，且文案不含强度数字；
//   5) 歇着的人按真实时间攒回力气（tickHuntRest，5 分钟节流）。
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 必须在 require 之前设定 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-hunt-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
world.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

const fakeSocket = { data: {}, emit() {} };
const r = world.enterWorld(fakeSocket, { name: '岩额', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
assert(!!p, '测试角色进入世界');
p.task = null;   // 清除自动归家引导任务（startGoHome）
assert(!p.huntRole, '初始未领活计');

console.log('== 分工指令 ==');
let res = world.command(id, '分工 滚石组');
assert(p.huntRole === 'boulder', '「分工 滚石组」→ huntRole = boulder');
assert(res.ok && res.huntRoleChanged === true, '分工成功且带 huntRoleChanged 标记（供 roster 广播）');

world.command(id, '分工 警戒组');
assert(p.huntRole === 'watch', '「分工 警戒组」→ huntRole = watch');

world.command(id, '分工 刺击组');
assert(p.huntRole === 'spear', '「分工 刺击组」→ huntRole = spear');

world.command(id, '分工 休息');
assert(p.huntRole === 'rest', '「分工 休息」→ huntRole = rest');

world.command(id, '分工 退出');
assert(!p.huntRole, '「分工 退出」→ 清空 huntRole');

const bad = world.command(id, '分工 挖坑');
assert(bad.ok === false && /没听明白/.test(bad.error || ''), '未识别的分工词要报错（不静默）');

console.log('== 无参数查询 ==');
const q = world.command(id, '分工');
assert(q.ok && /没领活计/.test((q.lines || []).join('')), '空参数「分工」提示当前未领活计');

console.log('== 队伍可见性 ==');
world.command(id, '分工 滚石组');
const team = world.command(id, '队伍');
const teamText = (team.lines || []).join('\n');
assert(team.ok, '「队伍」指令可执行');
assert(new RegExp('滚石组').test(teamText) && teamText.includes(p.name), `队伍清单含本人与其分工（滚石组 · ${p.name}）`);

console.log('== 呐喊全族广播 ==');
const shout = world.command(id, '呐喊');
assert(shout.ok, '呐喊可执行');
assert(shout.worldNotice && shout.worldNotice.type === 'shout', '呐喊带 worldNotice（type: shout）');
const noticeText = (shout.worldNotice && shout.worldNotice.text) || '';
assert(/【荒原喊声】/.test(noticeText), '广播文案以【荒原喊声】开头');
assert(/边/.test(noticeText), '广播给出大致方位（哪边在喊）');
assert(!/0\.[0-9]/.test(noticeText) && !/强度/.test(noticeText), '广播不含强度数字（遵守无数值化）');

console.log('== 歇着的人攒力气 ==');
p.huntRole = 'rest';
p.life.fatigue = 50;
p.restAt = Date.now() - 10 * 60 * 1000;  // 距上次攒力气已过 10 分钟
world.tickHuntRest();
assert(p.life.fatigue < 50, `歇着 10 分钟后疲劳下降（50 → ${Math.round(p.life.fatigue)}）`);

const after = p.life.fatigue;
world.tickHuntRest();
assert(p.life.fatigue === after, '节流生效：5 分钟内不重复攒力气');

p.huntRole = 'boulder';
p.life.fatigue = 50;
p.restAt = Date.now() - 10 * 60 * 1000;
world.tickHuntRest();
assert(p.life.fatigue === 50, '非「歇着」的人不享受轮换回复');

if (process.exitCode) { console.log('\nHUNT ROLES VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nHUNT ROLES VERIFY: ALL OK ✅');
