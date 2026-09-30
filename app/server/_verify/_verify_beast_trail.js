// _verify_beast_trail.js
// 验证「兽道与饮水规律」（docs/02-玩法设计/兽道与饮水规律.md）：
//   1) 猛犸有一条约定的固定兽道（夜宿地→水源，含≥1个转弯点），且确定性（重启不变）
//   2) 兽道随真实小时驱动象群在黎明走向水源（世界里有真实"必经兽道"）
//   3) 【决策1 · docs/07 P1-4】兽道落坑加成已取消——坑只按物理属性判定，
//      不再读 onTrailBend/onTrail 提升概率（direct 恒 0.85，glancing 恒 0.3）
//   4) 知识门控已随加成一并移除（beastTrailMatch 几何判定保留，供勘探叙事使用）
//   5) beastTrailMatch：点在转弯处→onTrailBend；远点→都不中
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-trail-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
fauna.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

const m = fauna.state.herds.find(h => h.kind === 'mammoth');
assert(!!m, '地图里有一群猛犸');
assert(!!m.circuit, '猛犸推算出了兽道');
assert(m.circuit.bends.length >= 1, `兽道含至少 1 个转弯点（实际 ${m.circuit.bends.length} 个）`);
assert(m.circuit.trail.length === m.circuit.bends.length + 2, '兽道折线 = 夜宿地 + 转弯点 + 水源');
assert(m.circuit.roost.x === Math.round(m.homeX) && m.circuit.roost.y === Math.round(m.homeY), '兽道起点=夜宿地');

console.log('== 兽道确定性（同群重算拐点一致）==');
const c1 = fauna.circuitInfo(m.id);
const c2 = fauna.circuitInfo(m.id);
assert(JSON.stringify(c1.bends) === JSON.stringify(c2.bends), '两次取兽道拐点完全一致（重启后已确认玩家知识仍对得上）');

console.log('== 兽道日程：黎明驱动象群走向水源 ==');
const water = m.circuit.water;
m.x = m.homeX; m.y = m.homeY; m.circuitIdx = 0; m.circuitTravel = false; m.mode = 'grazing';
const d0 = Math.hypot(m.x - water.x, m.y - water.y);
let now = new Date(2026, 8, 19, 6, 0, 0).getTime(); // 黎明
for (let i = 0; i < 240; i++) { now += 60000; fauna.tick(now, []); }
const d1 = Math.hypot(m.x - water.x, m.y - water.y);
assert(d1 < d0 - 40, `黎明象群沿兽道向水源移动（${Math.round(d0)}→${Math.round(d1)}px）`);
assert(m.x !== m.homeX || m.y !== m.homeY, '象群确实离开了夜宿地（兽道是真实路径）');

console.log('== 落坑概率：加成已取消（决策1），只按物理属性 ==');
m.x = 400; m.y = 240; m.homeX = 400; m.homeY = 240;
const base = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: 400, y: 240, onTrailBend: false, onTrail: false }]);
assert(base[0] && base[0].impact === 'direct' && base[0].chance === 0.85, `基线 direct 概率 0.85（实际 ${base[0] && base[0].chance}）`);
const bend = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: 400, y: 240, onTrailBend: true, onTrail: false }]);
assert(bend[0] && bend[0].chance === 0.85, `转弯处加成已取消：仍 0.85（实际 ${bend[0] && bend[0].chance}）`);
const onTrail = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: 400, y: 240, onTrailBend: false, onTrail: true }]);
assert(onTrail[0] && onTrail[0].chance === 0.85, `兽道加成已取消：仍 0.85（实际 ${onTrail[0] && onTrail[0].chance}）`);

console.log('== 落坑概率：擦边（glancing）加成 ==');
const gBase = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: 411, y: 240, onTrailBend: false, onTrail: false }]);
assert(gBase[0] && gBase[0].impact === 'glancing' && gBase[0].chance === 0.3, `基线 glancing 0.3（实际 ${gBase[0] && gBase[0].chance}/${gBase[0] && gBase[0].impact}）`);
const gBend = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: 411, y: 240, onTrailBend: true, onTrail: false }]);
assert(gBend[0] && gBend[0].chance === 0.3, `转弯处 glancing 加成已取消：仍 0.3（实际 ${gBend[0] && gBend[0].chance}）`);

console.log('== 知识门控：未确认兽道不享受加成 ==');
// 把象群放到真实转弯点、坑也挖在那儿：只要没打 onTrailBend 标记（=挖坑者没确认兽道），就只拿基线
const realBend = m.circuit.bends[0];
m.x = realBend.x; m.y = realBend.y;
const noFlag = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: realBend.x, y: realBend.y, onTrailBend: false, onTrail: false }]);
assert(noFlag[0] && noFlag[0].chance === 0.85, '物理在转弯处 → 仍按物理基线 0.85');
const withFlag = fauna.checkPitCollisions(m, [{ name: '猎象陷坑', x: realBend.x, y: realBend.y, onTrailBend: true, onTrail: false }]);
assert(withFlag[0] && withFlag[0].chance === 0.85, '打了 onTrailBend 标记也不再提升 → 0.85（加成已取消，只认物理属性）');

console.log('== beastTrailMatch ==');
const bm = fauna.beastTrailMatch(m.circuit.bends, m.circuit.trail, realBend.x, realBend.y);
assert(bm.onTrailBend, '点在转弯处 → onTrailBend');
const far = fauna.beastTrailMatch(m.circuit.bends, m.circuit.trail, 5, 5);
assert(!far.onTrailBend && !far.onTrail, '远点 → 不中');

if (process.exitCode) { console.log('\nBEAST TRAIL VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nBEAST TRAIL VERIFY: ALL OK ✅');
