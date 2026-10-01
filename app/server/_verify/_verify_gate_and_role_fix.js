'use strict';
// _verify_gate_and_role_fix.js — 登录门禁自愈 + 分工提示不重复（两个流程卡死的回归护栏）
// ---------------------------------------------------------------------------
// 修的两个 bug：
//   ① 登录回归读简报后卡住：前端遮罩一旦被关掉（重连兜底 / 漏收事件），服务端
//      pendingRead 仍在 → 所有指令被拒、又没有 UI 可读 = 死锁。
//      修法：门禁拒绝时带 `gateBlocked` 标记，index.js 据此把"当前该读的那份"重推一次。
//   ② 新手任务完成后推选职卡住：分工提示只在"指令路径完成引导"那一刻置位，
//      末步若由神经元 / 世界推进完成就永远不提示；且此后 !tutorial.finished 为假，
//      指令路径也补不回来。修法：改成"引导已收尾 && !roleChosen"的幂等兜底提示，
//      每条连接只弹一次，roleChosen 落定后永不再问。
//
// 本验证器钉住的不变量：
//   ① 门禁中的指令被拒时**必须**带 gateBlocked=true（自愈触发器不能被改掉）。
//   ② 读完最后一份后指令放行，且不再带 gateBlocked。
//   ③ 引导收尾后选定分工 → roleChosen 落盘（重进世界仍为 true ⇒ 不会被反复追问）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-fix-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const life = require('../life');
const tutorial = require('../tutorial');

world.init();

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.error('  ✗ FAIL: ' + msg); }
}
const fakeSocket = () => ({ data: {} });
const playerFile = (id) => path.join(sandbox, 'world', 'players', id + '.json');

// ===========================================================================
console.log('== 1) 门禁：拒绝时带 gateBlocked 标记（自愈触发器） ==');
const r0 = world.enterWorld(fakeSocket(), { name: '石牙', role: 'member' });
const p0 = world.state.players.get(r0.player.id);

// 造一份"上一趟的交代" + 离线时长 → 回归进门禁
p0.online = false;
p0.caretaker = null;
p0.offlineSince = Date.now() - 2 * 3600 * 1000;
p0.offlineSnapshot = life.snapshot(p0.life);
p0.lastSessionReport = { at: Date.now() - 3 * 3600 * 1000, title: '上一趟 · 交代', lines: ['把火看住了。'] };
world.savePlayer(p0);

const r1 = world.enterWorld(fakeSocket(), { playerId: p0.id });
ok(r1.ok && !!r1.pendingRead, '回归带未读报告 → 进入门禁');

const c1 = world.command(p0.id, '观察');
ok(!c1.ok && c1.gateBlocked === true,
  '★门禁拒绝必须带 gateBlocked=true（实际：' + JSON.stringify(c1.gateBlocked) + '）');
ok(/还没读完/.test(c1.error || ''), '拒绝文案不变（' + (c1.error || '') + '）');

// ===========================================================================
console.log('\n== 2) 读完两份 → 指令放行，不再带 gateBlocked ==');
const g1 = world.advanceReportGate(p0.id, 'session');
ok(g1.ok && !!g1.next, '读完交代 → 还有下一份（生存日志）');
const g2 = world.advanceReportGate(p0.id, 'briefing');
ok(g2.ok && g2.done === true, '读完生存日志 → done（真正睁眼）');
const p1 = world.state.players.get(p0.id);
ok(p1.pendingRead === null && p1.online === true, '★门禁清空 + 角色上线');
const c2 = world.command(p0.id, '观察');
ok(c2.ok, '睁眼后指令放行');
ok(!c2.gateBlocked, '放行后不再带 gateBlocked');

// ===========================================================================
console.log('\n== 3) 分工：引导收尾 → 选定 → roleChosen 落盘（不会被反复追问） ==');
const r2 = world.enterWorld(fakeSocket(), { name: '雾枝', role: 'member' });
const p2 = world.state.players.get(r2.player.id);
p2.tutorial = tutorial.initTutorial();
// 模拟"末步由神经元 / 世界推进完成"：直接置 finished（不走指令那条线）
p2.tutorial.finished = true;
world.savePlayer(p2);
ok(p2.roleChosen === false, '引导收尾时尚未选定分工（roleChosen=false）');

const sr = world.setRole(p2.id, 'scout');
ok(sr.ok && sr.role === 'scout', '选定分工成功');
ok(p2.roleChosen === true, '★选定后 roleChosen=true（幂等兜底提示不会再触发）');

// 落盘校验：重进世界后仍为 true —— 否则每次登录都会被再问一遍"你在族里干什么"
const disk = JSON.parse(fs.readFileSync(playerFile(p2.id), 'utf8'));
ok(disk.roleChosen === true, '★roleChosen 已落盘（重进世界不会被重复追问）');
const r3 = world.enterWorld(fakeSocket(), { playerId: p2.id });
const p3 = world.state.players.get(r3.player.id);
ok(p3.roleChosen === true && p3.role === 'scout', '重进世界后分工与已选标记都在');

// 「转职」走另一条线：不应被"已选"挡住，且仍能把 roleChosen 保持 true
const sr2 = world.setRole(p2.id, 'crafter');
ok(sr2.ok && p3.role === 'crafter' && p3.roleChosen === true, '转职可用，且 roleChosen 保持 true');

console.log(`\n${fail === 0 ? '🎉' : '⚠️'} gate & role fix: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
