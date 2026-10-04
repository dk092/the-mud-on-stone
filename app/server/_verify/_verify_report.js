'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _rFs = require('fs');
const _rOs = require('os');
const _rPath = require('path');
const _rSandbox = _rFs.mkdtempSync(_rPath.join(_rOs.tmpdir(), 'mud-verify-rp-'));
process.env.MUD_DATA_DIR = _rSandbox;
process.on('exit', () => { try { _rFs.rmSync(_rSandbox, { recursive: true, force: true }); } catch {} });

// _verify_report.js —— 「这一趟 · 交代」：主动下线（托付族里）+ 上线行动报告
// ---------------------------------------------------------------------------
// 被钉住的静默失效型不变量（错了不报错，只是功能悄悄没了 / 悄悄越界）：
//
//   ① **世界层离线门禁**。`world.command()` 从来没查过 `player.online` ——
//      因为离场过去只发生在断线时（断线了自然没人发指令），这个洞一直隐形。
//      v0.7.19 加了"主动歇下"（连接还在），不加门禁 ⇒ 歇下等于没歇。
//   ② **「报告」必须排在门禁之前**。它是"歇下之后"才要看的东西，挡在门禁后面 = 永远看不到。
//      顺序只在源码里，函数级测试测不到 ⇒ 【5】的静态断言。
//   ③ **`describeRunningWork` 必须早于 `leaveWorld`**：`suspendUnpermitted` 会把中止的那几样
//      就地清掉，清完再问"你留下了什么"就问不出来了。
//   ④ **模块别名不许叫 `report`**：`observe()` 里有个同名局部量（`const report =
//      explore.generateVisibleReport(...)`）。同名遮蔽是本项目栽过的隐形 P0
//      （`store` 那次全仓改名 `persist`）——遮蔽之后读到的是局部量，不报错、不告警。
//   ⑤ **`todayLog` 曾经的伪依赖**：它调 `chronicle.recent(...)`，而 world.js 既没 require
//      chronicle、chronicle 也没有 `recent()` ⇒ 「当日日志」「查看日志」一敲就抛。
//      日志本来就在（`appendLog` 落的两份 txt），只是没人读。
const fs = require('fs');
const path = require('path');

const world = require('../world');
const report = require('../report');
const permit = require('../permit');
const life = require('../life');
const { dataRoot } = require('../_dataRoot');

world.init();

const SERVER_DIR = path.join(__dirname, '..');
const CLIENT_DIR = path.join(SERVER_DIR, '..', 'client');
const srcWorld = fs.readFileSync(path.join(SERVER_DIR, 'world.js'), 'utf8');
const srcIndex = fs.readFileSync(path.join(SERVER_DIR, 'index.js'), 'utf8');
const srcHosting = fs.readFileSync(path.join(SERVER_DIR, 'commands', 'hosting.js'), 'utf8');
const srcApp = fs.readFileSync(path.join(CLIENT_DIR, 'app.js'), 'utf8');
const srcHtml = fs.readFileSync(path.join(CLIENT_DIR, 'index.html'), 'utf8');
const srcReadme = fs.readFileSync(path.join(SERVER_DIR, '..', 'docs', '22-README-接口契约.md'), 'utf8');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

/** 剥注释（静态断言扫源码前必做：注释里会出现"⛔ 故意不带 X"这类反向文字 ⇒ 断言真假颠倒） */
function stripComments(src) {
  let out = '', i = 0, mode = 'code';
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i += 2; continue; }
      if (c === "'" || c === '"' || c === '`') { out += c; mode = c; i++; continue; }
      out += c; i++; continue;
    }
    if (mode === 'line') { if (c === '\n') { out += c; mode = 'code'; } i++; continue; }
    if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i += 2; } else i++; continue; }
    // 字符串里
    if (c === '\\') { out += c + (n || ''); i += 2; continue; }
    if (c === mode) { out += c; mode = 'code'; i++; continue; }
    out += c; i++;
  }
  return out;
}
const codeWorld = stripComments(srcWorld);
const codeIndex = stripComments(srcIndex);
const codeHosting = stripComments(srcHosting);
const codeApp = stripComments(srcApp);

const fake = () => ({ data: {}, emit() {} });
function mk(name) {
  const e = world.enterWorld(fake(), { name: name, role: 'member' });
  const p = world.state.players.get(e.player.id);
  p.task = null;   // 清除自动归家引导任务（startGoHome）——否则赶路许可被算进 dropped
  p.x = 700; p.y = 700;
  return p;
}
/**
 * 走一遍"世界层 + index.js 的落点"。
 * ⚠️ 为什么要带落点：**「这一趟」的记录就是日志**（`appendLog` 是唯一入口，
 *    会话缓冲挂在它内部）。只调 `world.command` 等于静默跳过 index.js 那一层，
 *    测出来的"没记下动静"是假的。这里照 `index.js` 的 `player:command` 分支复刻一遍。
 */
function cmd(p, text) {
  const r = world.command(p.id, text);
  if (r && r.message) world.appendLog(p.id, 'online', r.message);
  if (r && r.action === 'scout') world.appendLog(p.id, 'online', (r.title || '') + ' ' + (r.lines || []).join(' / '));
  return r;
}

// ===========================================================================
console.log('== 1. report.js 纯函数：文案 / 指令名 / 保护档位措辞 ==');
ok(report.CMDS.indexOf('报告') >= 0, '指令名集合含「报告」');
ok(report.isReportCmd('报告') && report.isReportCmd(' 查看报告 ') && !report.isReportCmd('报告书'),
  'isReportCmd 认「报告 / 查看报告」，且不吃「报告书」这种别的前缀');
ok(report.planTextFor('protect') !== report.planTextFor('sustain')
  && report.planTextFor('sustain') !== report.planTextFor('harsh')
  && report.planTextFor('harsh') !== report.planTextFor('protect'),
  'protect / sustain / harsh 三档各有各的说法（不是同一句兜底）');
ok(!planHasDigit(), '文案表里没有阿拉伯数字（`_verify_digit_leak` 会扫本文件）');
function planHasDigit() {
  const all = Object.values(report.T).filter(v => typeof v === 'string').join(' ');
  return /[0-9]/.test(all);
}
{
  const c = report.build({ durText: '片刻', events: [], survival: '状态尚可', shelterText: '荒原露天', policy: 'sustain' });
  ok(c.title && Array.isArray(c.lines) && c.lines.length >= 3, 'build 出 title + lines');
  ok(typeof c.at === 'number' && c.at > 0, 'build 顺带带上时间戳 at');
  ok(c.lines.some(l => l.indexOf('状态尚可') >= 0), '状态那句话进了卡片');
}
{
  const many = [];
  for (let i = 0; i < report.MAX_EVENTS + 6; i++) many.push({ at: Date.UTC(2026, 0, 1, 3, i), text: '第' + i + '件事' });
  const c = report.build({ durText: '片刻', events: many });
  ok(c.lines.filter(l => l.indexOf('件事') >= 0).length === report.MAX_EVENTS,
    '动静太多时截到 MAX_EVENTS 条（实际上限 ' + report.MAX_EVENTS + '）');
  ok(c.lines.some(l => l === report.T.more), '截断后补一句"记到这儿为止"（不假装完整）');
}
ok(report.review(null).ok === false && report.review({ lines: [] }).ok === false,
  '空卡片 → review 判不可读（交给上层换成一句说明，而不是抛）');

// ===========================================================================
console.log('== 2. 模块别名：不许叫 report（observe() 里有同名局部量）==');
ok(/const\s+sessionReport\s*=\s*require\('\.\/report'\)/.test(codeWorld),
  "world.js 用 `sessionReport` 引入本模块",
  '别名必须是 sessionReport —— 见文件头不变量④');
ok(!/const\s+report\s*=\s*require\(/.test(codeWorld), '没有把别名改回 `report`');
ok(/const\s+report\s*=\s*explore\.generateVisibleReport/.test(codeWorld),
  '（留证）`observe()` 里那个同名局部量仍在 —— 所以别名不许叫 report');

// ===========================================================================
console.log('== 3. 主动歇下（托付族里）==');
{
  const p = mk('歇甲');
  cmd(p, '查看托管任务列表');
  ok((p._sessionEvents || []).length > 0, '在线操作进了这一趟的动静缓冲');
  const r = world.command(p.id, '托付族里');
  ok(r && r.ok === true && r.action === 'left_world', '托付族里 → ok + action=left_world',
    JSON.stringify(r && r.error || r && r.action));
  ok(r.card && r.card.title && Array.isArray(r.card.lines) && r.card.lines.length >= 3,
    '带回一张交代卡片（title + lines）');
  ok(p.online === false, '离场：角色转为离线（托管接管）');
  ok(!!p.lastSessionReport && p.lastSessionReport.lines.length === r.card.lines.length,
    '交代刻在角色身上（lastSessionReport）');
  const text = r.card.lines.join(' ');
  ok(!/\d+\s*%|百分|概率|攻击力/.test(text), '卡片里没有体感数值（铁律 1）');
  ok(/往后的安排/.test(text), '卡片说明了"往后谁替你张罗"');
  ok(r.card.lines.some(l => l.indexOf('· ') === 0), '这一趟做过的动静真的进了卡片（带时点的那几行）');
}
{
  const p = mk('歇乙');
  world.command(p.id, '托付族里');
  const again = world.command(p.id, '托付族里');
  ok(again.ok === false && /歇下/.test(again.error), '已经歇下的人再歇一次 → 被拒并说明原因',
    again.error);
}

// ===========================================================================
console.log('== 4. 「报告」回看 ==');
{
  const p = mk('报甲');
  const before = world.command(p.id, '报告');
  ok(before.ok === true && before.action === 'session_report' && !before.lines && before.note,
    '还没歇下过 → ok:true + 一句说明（**不是**错误：它不是"听不懂"）', JSON.stringify(before).slice(0, 80));
  world.command(p.id, '查看托管任务列表');
  const left = world.command(p.id, '托付族里');
  const rev = world.command(p.id, '报告');
  ok(rev.ok === true && rev.action === 'session_report'
    && rev.lines.length === left.card.lines.length && rev.at === left.card.at,
    '回看拿到的就是歇下时那一张（行数 / 时间戳都一致）');
  ok(rev.lines[0] === left.card.lines[0], '第一行也一模一样（不是重新拼的）');
}

// ===========================================================================
console.log('== 5. 离线门禁：歇下之后世界层不再受理指令 ==');
{
  const p = mk('门甲');
  world.command(p.id, '托付族里');
  // C 类时序（P0 分诊）：歇下与回归若落在同一毫秒，offlineMs=0 → 生存日志不生成
  //   → 门禁只剩"上一趟交代"一段，advanceReportGate('briefing') 无 next → 偶发飘红。
  //   拨早离线起点，模拟"真离线过一会儿"，保证 pendingRead = session + briefing 两段。
  if (p.offlineSince) p.offlineSince -= 60000;
  else if (p.lastSeen) p.lastSeen -= 60000;
  const r1 = world.command(p.id, '观察');
  ok(r1.ok === false && /歇下/.test(r1.error), '歇下后「观察」→ 被拒', r1.error);
  const r2 = world.command(p.id, '托付族里');
  ok(r2.ok === false, '歇下后「托付族里」→ 被拒');
  const r3 = world.cancelTask(p.id);
  ok(r3.ok === false, '歇下后 cancelTask → 被拒（否则离线还能被一条 player:cancel 叫停）');
  const r4 = world.command(p.id, '报告');
  ok(r4.ok === true && r4.action === 'session_report',
    '★但「报告」照旧可读（分流排在门禁之前）', JSON.stringify(r4).slice(0, 70));
  // 回到荒原：重新进世界 → 先进「登录门禁」（上一趟交代 + 生存日志按顺序读完才睁眼，v0.7.20）
  const g1 = world.enterWorld(fake(), { playerId: p.id });
  ok(!!g1.pendingRead, '重新进世界 → 进入登录门禁（有未读报告，不算上线）');
  const g2 = world.advanceReportGate(p.id, 'session');
  ok(g2.ok === true && g2.next, '读完上一趟交代 → 下一份生存日志');
  const g3 = world.advanceReportGate(p.id, 'briefing');
  ok(g3.ok === true && g3.done === true, '读完生存日志 → 真正睁眼（done）');
  ok(p.online === true, '报告读完 → 转回在线');
  const r5 = world.command(p.id, '观察');
  ok(r5.ok === true, '恢复受理（门禁不是永久的——读完即恢复）');
}
{
  // 顺序只能钉在源码里：`报告` 分流必须早于在线门禁
  const body = codeWorld.slice(codeWorld.indexOf('function command(playerId, text)'));
  const iReport = body.indexOf('isReportCmd');
  const iGate = body.indexOf('if (!player.online)');
  ok(iReport > 0 && iGate > 0 && iReport < iGate,
    '★源码顺序：「报告」分流 在 离线门禁 之前', 'iReport=' + iReport + ' iGate=' + iGate);
}

// ===========================================================================
console.log('== 6. 会话缓冲：只记亲手做的、不记托管、不落盘 ==');
{
  const p = mk('记甲');
  const n0 = (p._sessionEvents || []).length;
  world.appendLog(p.id, 'online', '亲手甲 / 后半截不要');
  world.appendLog(p.id, 'offline', '托管乙');
  const buf = p._sessionEvents;
  ok(buf.length === n0 + 1, 'online 记进缓冲、offline 不记');
  ok(buf[buf.length - 1].text === '亲手甲', '只取第一段（" / " 后面的不塞进交代）');
  world.appendLog(p.id, 'online', '亲手甲');
  ok(p._sessionEvents.length === n0 + 1, '一分钟内连着同一条 → 并成一条（免得交代里全是重复）');
  for (let i = 0; i < 60; i++) world.appendLog(p.id, 'online', '第' + i + '桩事');
  ok(p._sessionEvents.length <= 40, '缓冲有上限（' + p._sessionEvents.length + ' ≤ 40）');
  // 落盘：交代落、缓冲不落
  world.command(p.id, '托付族里');
  const file = path.join(dataRoot(), 'world', 'players', p.id.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok(!!disk.lastSessionReport && Array.isArray(disk.lastSessionReport.lines),
    '★ lastSessionReport 落盘（重启后「报告」还能翻）');
  ok(disk._sessionEvents === undefined,
    '★ 会话缓冲**不落盘**（"这一趟"是一次在线会话的概念，跨重启没有意义）');
  ok(disk.onlineSince === undefined, 'onlineSince 也不落盘（会话起点由 enterWorld 重新给）');
}

// ===========================================================================
console.log('== 7. 留下 / 撂下 的分档（离线许可口径）==');
{
  const p = mk('活甲');
  p.task = { status: 'moving', startedAt: Date.now(), durationMs: 3600000, direction: 'east' };
  let w = world.describeRunningWork(p);
  ok(w.dropped.length === 1 && w.carried.length === 0,
    '未解锁的赶路 → 撂下', JSON.stringify(w));
  permit.grant(p, permit.TRAVEL);
  w = world.describeRunningWork(p);
  ok(w.carried.length === 1 && w.dropped.length === 0,
    '已解锁的赶路 → 留给族里接着推', JSON.stringify(w));
  // 离合项：再挣也不给离线
  const q = mk('活乙');
  q.repairTask = { mode: 'repair' };
  q.ballHaulTask = { mode: 'haul' };
  q.allocTask = { mode: 'alloc' };
  const wq = world.describeRunningWork(q);
  ok(wq.carried.length === 0 && wq.dropped.length === 3,
    '★狩猎侧三件（离合项）一律"撂下"：在线专属，不写进离线许可', JSON.stringify(wq));
}
{
  // 顺序只能钉在源码里
  const fn = codeWorld.slice(codeWorld.indexOf('function stewardLeave(playerId)'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  const iWork = body.indexOf('describeRunningWork(');
  const iLeave = body.indexOf('leaveWorld(');
  ok(iWork > 0 && iLeave > 0 && iWork < iLeave,
    '★源码顺序：describeRunningWork 在 leaveWorld 之前（先算归属、再离场）',
    'iWork=' + iWork + ' iLeave=' + iLeave);
}

// ===========================================================================
console.log('== 8. 顺带修掉的老洞：todayLog 的伪依赖 chronicle.recent ==');
ok(!/chronicle\.recent/.test(codeWorld),
  '★ world.js 里不再出现 chronicle.recent（world.js 从没 require 过 chronicle，它也不导出 recent）');
{
  const p = mk('日甲');
  world.appendLog(p.id, 'online', '亲手做的事');
  world.appendLog(p.id, 'offline', '托管替我做的事');
  let r;
  try { r = world.todayLog(p.id); ok(true, 'todayLog 不再抛（原先 ReferenceError: chronicle is not defined）'); }
  catch (e) { ok(false, 'todayLog 不再抛', e.message); }
  if (r) {
    const t = (r.lines || []).join(' ');
    ok(r.ok === true && /亲手做的事/.test(t) && /托管替我做的事/.test(t),
      '「当日日志」把两份日志并成一份（亲手 + 托管都在）', t.slice(0, 90));
  }
}

// ===========================================================================
console.log('== 9. 接线：菜单 / index.js / 客户端 / 文档 ==');
ok(/raw === '托付族里'/.test(codeHosting), "commands/hosting.js 接了「托付族里」");
ok(/w\.stewardLeave\(pid\)/.test(codeHosting), '它转调 world.stewardLeave');
{
  const keys = [];
  for (const g of world.HELP_MENU) for (const c of g.commands) for (const k of c.keys) keys.push(k);
  ok(keys.indexOf('托付族里') >= 0, '《帮助》菜单里有「托付族里」（玩家得能发现它）');
  ok(keys.indexOf('报告') >= 0, '《帮助》菜单里有「报告」');
  ok(/托付族里/.test(world.HELP_TEXT) && /报告/.test(world.HELP_TEXT), '纯文本兜底指南里也写了');
}
ok(/result\.action === 'left_world'/.test(codeIndex) && /session:report/.test(codeIndex),
  "index.js 把 left_world 转成 session:report");
ok(/result\.action === 'session_report'/.test(codeIndex), 'index.js 也接了 session_report（回看）');
ok(/socket\.on\('session:report'/.test(codeApp), '客户端监听 session:report');
ok(/id="rest-overlay"/.test(srcHtml) && /id="rest-resume"/.test(srcHtml),
  '客户端有「歇下」遮罩与「回到荒原」按钮');
ok(/REST_CMDS/.test(codeApp) && /resumeFromRest/.test(codeApp),
  '「回到荒原」在客户端被截住（歇下后世界层只会回"他已经歇下了"，那条路走不通）');
ok(/reportHint/.test(srcApp), '回归简报会渲染 reportHint（把「报告」这个入口教给玩家）');
{
  const a = srcReadme.indexOf('## 五、Socket.IO 事件契约');
  const b = srcReadme.indexOf('## 六、HTTP 接口');
  const section = srcReadme.slice(a, b);
  ok(section.indexOf('`session:report`') >= 0, 'README §五 登记了 session:report');
  ok(/reportHint/.test(section), 'README §五 登记了 life:briefing 的 reportHint');
}

console.log('');
if (fails) { console.error(`_verify_report: ${fails} FAILED`); process.exit(1); }
console.log('REPORT OK');
process.exit(0);
