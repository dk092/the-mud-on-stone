// _verify_fauna.js
// 验证「兽群不被离线托管角色的坐标惊逃」：
//   fauna.tick 的惊扰判定应忽略 online===false 的角色（离线托管者不在场，其落点坐标不应惊扰兽群）；
//   在线角色（online===true，或向后兼容缺省 online 字段）靠近仍应引发惊逃。
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 必须在 require 之前设定 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-fauna-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
fauna.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

// 取一头鹿群置于已知坐标（地图里没有就临时造一头）
const now = Date.now();
let h = fauna.state.herds.find(x => x.kind === 'deer');
if (!h) {
  h = {
    id: 'herd_test_deer', kind: 'deer', name: '鹿群', sizeText: '一小群',
    x: 500, y: 500, homeX: 500, homeY: 500, roamRadius: 80,
    mode: 'grazing', targetX: 500, targetY: 500, nextMoveAt: now + 1e12, updatedAt: now
  };
  fauna.state.herds.push(h);
}
function reset() {
  h.mode = 'grazing';
  h.x = 500; h.y = 500; h.homeX = 500; h.homeY = 500;
  h.targetX = 500; h.targetY = 500;
  h.updatedAt = now; h.nextMoveAt = now + 1e12; // dtMin=0 且不到换点时刻，排除游荡干扰
}

console.log('== 离线（online:false）角色坐标不惊扰兽群 ==');
reset();
fauna.tick(now, [{ x: 505, y: 500, online: false }]);
assert(h.mode !== 'fleeing', '离线（online:false）角色紧贴鹿群，鹿群不惊逃');

console.log('== 在线（online:true）角色靠近仍会惊逃 ==');
reset();
fauna.tick(now, [{ x: 505, y: 500, online: true }]);
assert(h.mode === 'fleeing', '在线（online:true）角色紧贴鹿群，鹿群惊逃');

console.log('== 向后兼容：缺省 online 字段按在场处理 ==');
reset();
fauna.tick(now, [{ x: 505, y: 500 }]);
assert(h.mode === 'fleeing', '缺省 online 字段的角色按在场处理，靠近仍惊逃（向后兼容）');

if (process.exitCode) { console.log('\nFAUNA VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nFAUNA VERIFY: ALL OK ✅');
