'use strict';
// _verify_report_gate.js - 登录门禁（v0.7.20 · 用户定案）
// ---------------------------------------------------------------------------
// 用户定案原文：
//   "玩家上线以前需要读托管报告，托管报告结束的那一刻才是真正的登录时刻；
//    玩家下线要遗留一个线上操作报告；下一次登录前，这两个报告必须按顺序读完
//    才能继续游戏。谁读完了谁就可以游戏，读完了以后没有读权限的人不能上线。"
//
// 本验证器钉住的门禁不变量：
//   ① 离线回归若带未读报告 → enterWorld 不广播上线，角色 online=false（不算上线）。
//   ② 阅读顺序：上一趟的交代（session）→ 生存日志（briefing）；跳读被拒。
//   ③ 读完最后一份 → 真正睁眼（online=true、pendingRead 清空、返回上线报告）。
//   ④ 已读标记 reportSessionReadAt 落盘 → 重连不再要求重读该份交代。
//   ⑤ 门禁中指令被拒（「报告」只读回看放行）。
//   ⑥ 门禁中断线 → 视同离场（托管化），下次接着读未读部分。
//   ⑦ 新成员 / 无未读报告 → 无门禁。
const fs = require('fs');
const os = require('os');
const path = require('path');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-gate-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const life = require('../life');

world.init();

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.error('  ✗ FAIL: ' + msg); }
}
const fakeSocket = () => ({ data: {} });
const playerFile = (id) => path.join(sandbox, 'world', 'players', id + '.json');

// ===========================================================================
console.log('== 1) 新成员：无门禁 ==');
const r0 = world.enterWorld(fakeSocket(), { name: '石牙', role: 'member' });
ok(r0.ok && r0.isNew, '新成员建立成功');
const p0 = world.state.players.get(r0.player.id);
ok(!p0.pendingRead && p0.online === true, '新成员无 pendingRead，直接上线');

// ===========================================================================
console.log('\n== 2) 离线回归 + 上一趟交代 → 进入门禁 ==');
p0.online = false;
p0.caretaker = null;
p0.offlineSince = Date.now() - 2 * 3600 * 1000;
p0.offlineSnapshot = life.snapshot(p0.life);
p0.lastSessionReport = { at: Date.now() - 3 * 3600 * 1000, title: '上一趟 · 交代', lines: ['把火看住了。', '浆果采了三把。'] };
world.savePlayer(p0);

const r1 = world.enterWorld(fakeSocket(), { playerId: p0.id });
ok(r1.ok && !!r1.pendingRead, '回归带未读报告 → 进入门禁');
ok(r1.pendingRead.step === 'session' && r1.pendingRead.total === 2,
  '第一份是上一趟交代，共 2 份（实际：' + r1.pendingRead.step + '/' + r1.pendingRead.total + '）');
ok(!r1.report, '门禁中不广播上线报告');
const p1 = world.state.players.get(p0.id);
ok(p1.online === false, '★门禁中角色不算上线（online=false）——读报告的时刻还没到');

// ===========================================================================
console.log('\n== 3) 指令门禁 ==');
const c1 = world.command(p0.id, '观察');
ok(!c1.ok && /还没读完/.test(c1.error || ''), '「观察」被门禁拒绝（' + (c1.error || '') + '）');
const c2 = world.command(p0.id, '报告');
ok(c2.ok && c2.action === 'session_report', '「报告」只读回看放行');

// ===========================================================================
console.log('\n== 4) 顺序约束 ==');
const w0 = world.advanceReportGate(p0.id, 'briefing');
ok(!w0.ok && /先后/.test(w0.error || ''), '跳读（先读简报）被拒');
const w1 = world.advanceReportGate(p0.id, 'session');
ok(w1.ok && w1.next && w1.next.step === 'briefing' && w1.next.index === 2,
  '读完交代 → 下一份是生存日志');
const p2 = world.state.players.get(p0.id);
ok(p2.reportSessionReadAt > 0, '已读标记 reportSessionReadAt 落内存');
ok(p2.online === false, '简报未读完仍不算上线');

// ===========================================================================
console.log('\n== 5) 已读标记：重连不重读交代 ==');
const r2 = world.enterWorld(fakeSocket(), { playerId: p0.id });
ok(r2.ok && r2.pendingRead && r2.pendingRead.step === 'briefing' && r2.pendingRead.total === 1,
  '★重连后只要求读生存日志（交代已读过，不再重复）');

const w2 = world.advanceReportGate(p0.id, 'briefing');
ok(w2.ok && w2.done && !!w2.report, '读完最后一份 → done + 返回上线报告');
const p3 = world.state.players.get(p0.id);
ok(p3.online === true && !p3.pendingRead, '★真正睁眼：online=true、门禁清空');

// 落盘
let disk = null;
try { disk = JSON.parse(fs.readFileSync(playerFile(p0.id), 'utf8')); } catch (e) {}
ok(disk && disk.reportSessionReadAt > 0, '已读标记落盘（重启不丢）');

// ===========================================================================
console.log('\n== 6) 纯简报（无上一趟交代）→ 第一份即简报 ==');
const r3 = world.enterWorld(fakeSocket(), { name: '雾枝', role: 'member' });
const p4 = world.state.players.get(r3.player.id);
p4.online = false;
p4.caretaker = null;
p4.offlineSince = Date.now() - 3600 * 1000;
p4.offlineSnapshot = life.snapshot(p4.life);
world.savePlayer(p4);
const r4 = world.enterWorld(fakeSocket(), { playerId: p4.id });
ok(r4.ok && r4.pendingRead && r4.pendingRead.step === 'briefing' && r4.pendingRead.total === 1,
  '只有简报 → 第一份即简报');
const w3 = world.advanceReportGate(p4.id, 'briefing');
ok(w3.ok && w3.done, '读完唯一简报 → done');

// ===========================================================================
console.log('\n== 7) 门禁中断线 → 视同离场（托管化）==');
const r5 = world.enterWorld(fakeSocket(), { name: '苔生', role: 'member' });
const p5 = world.state.players.get(r5.player.id);
p5.online = false;
p5.caretaker = null;
p5.offlineSince = Date.now() - 1800 * 1000;
p5.offlineSnapshot = life.snapshot(p5.life);
p5.lastSessionReport = { at: Date.now() - 2000 * 1000, title: '交代', lines: ['别乱跑。'] };
world.savePlayer(p5);
const r6 = world.enterWorld(fakeSocket(), { playerId: p5.id });
ok(r6.ok && !!r6.pendingRead, '苔生回归进门禁');
const lv = world.leaveWorld(p5.id);
ok(!!lv && !p5.pendingRead && p5.offlineSince > 0,
  '★门禁中断线 → 门禁清空、offlineSince 记起（角色回托管，下次接着读未读部分）');

// ===========================================================================
console.log('\n== 8) 正常离场不受影响 ==');
const lv2 = world.leaveWorld(p3.id);
ok(!!lv2 && p3.online === false, '已睁眼角色正常离场仍工作');

console.log('\nreport gate: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
