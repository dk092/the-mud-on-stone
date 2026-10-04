'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_contract.js —— **前后端 socket 契约**防线（v0.7.14 前端审计的直接产物）
// ----------------------------------------------------------------------
// 为什么要有这一条：审计里两个 P0 的根因是**载荷形状没人说得清**——
//   · 服务端 `world:report` 下发的是**扁平** `{tactical, survival, life, marks, shelter}`，
//     而世界层 `observe()` 返回的却是**嵌套** `{report:{tactical,survival}, life, marks}`；
//     中间那一步展开发生在 index.js，谁都没写下来 ⇒ 客户端一处读 `data.tactical`（对）、
//     一处读 `data.report?.tactical`（错），顶部栏「天色/位置」从上线起就是死的。
//
// 【四层】
//   ① **运行时**：驱动真实链路，断言世界层各返回值的字段与类型。
//   ② **源码**：扫 `server/index.js` 的每一次 `emit`，断言 payload 的**构造方式**（扁平展开 / 必带字段）。
//      —— 只测运行时测不到 index.js 那一层"展开"，而错的就是那一层。
//   ③ **文档**：客户端 `socket.on('X')` 的每一个事件，都必须在 README §五 的事件契约表里登记。
//      —— 防止"代码加了事件、文档没写、前端照着文档改"这种错位。
//   ④ **菜单 ↔ 实现**：《帮助》菜单里声明的每一条指令，都真得能接线（v0.7.16）。
//      —— 起因：`说 xxx` 在菜单里挂了好几个版本，`chat()` 也写好了，但**从没被调用**；
//         玩家说完话被方向解析当成"向北走"，人直接消失。这类"说了没做"正是本项目反复出现的坑。
//
// ⛔ 新增事件时四处都要动：world/index.js 发出、README §五 登记、客户端监听、本文件（必要时）补断言。

const path = require('path');
const world = require('../world');
world.init();

const SERVER_DIR = path.join(__dirname, '..');
const CLIENT_DIR = path.join(SERVER_DIR, '..', 'client');
const srcIndex = _vdFs.readFileSync(path.join(SERVER_DIR, 'index.js'), 'utf8');
const srcApp = _vdFs.readFileSync(path.join(CLIENT_DIR, 'app.js'), 'utf8');
const srcReadme = _vdFs.readFileSync(path.join(SERVER_DIR, '..', 'docs', '22-README-接口契约.md'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const isArr = (v) => Array.isArray(v);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

console.log('【1】运行时：世界层返回值形状');

const fakeSocket = { data: {}, emit() {} };
const rEnter = world.enterWorld(fakeSocket, { name: '契', role: 'member' });
const pid = rEnter.player && rEnter.player.id;
ok('enterWorld 返回 ok + player', rEnter.ok === true && isObj(rEnter.player), JSON.stringify(Object.keys(rEnter)));

const p = rEnter.player;
ok('player:you 载荷含 id/name/role/x/y', ['id', 'name', 'role', 'x', 'y'].every(k => p[k] !== undefined), Object.keys(p).join(','));
ok('player:you 载荷含 life（档位词，非数值）',
  isObj(p.life) && ['hunger', 'thirst', 'fatigue', 'temperature', 'stage', 'sleep', 'health', 'overall']
    .every(k => typeof p.life[k] === 'string'), JSON.stringify(p.life));
ok('player:you 载荷含 marks', isObj(p.marks) && isArr(p.marks.confirmed) && isArr(p.marks.suspected));

// enterWorld 的 report 直接就是 {tactical, survival}（**扁平**）
ok('enterWorld.report 是扁平的 {tactical, survival}',
  isArr(rEnter.report.tactical) && isArr(rEnter.report.survival) && rEnter.report.report === undefined,
  Object.keys(rEnter.report || {}).join(','));

// 世界层：command('观察') 返回的是**嵌套**结构 —— 这正是坑的来源，两者都要钉住
const rCmd = world.command(pid, '观察');
ok("command('观察') → action=report", rCmd && rCmd.action === 'report', String(rCmd && rCmd.action));
ok('世界层 command.report 是**嵌套** {report:{tactical,survival}}',
  isObj(rCmd.report) && isArr(rCmd.report.tactical) && isArr(rCmd.report.survival));
// index.js 展开后的形状 = 客户端真正收到的形状
const emitted = { ...rCmd.report, life: rCmd.life, marks: rCmd.marks, shelter: null };
ok('index.js 展开后 → 客户端收到的是扁平的（tactical 在顶层）',
  isArr(emitted.tactical) && isArr(emitted.survival) && emitted.report === undefined,
  Object.keys(emitted).join(','));
ok('展开后仍带 life / marks', isObj(emitted.life) && isObj(emitted.marks));

const rHelp = world.command(pid, '帮助');
ok('帮助 → { action:"help", help:string, menu:Array }',
  rHelp.action === 'help' && typeof rHelp.help === 'string' && isArr(rHelp.menu));
ok('menu 每项 = { group, commands:[{keys,desc}] }',
  rHelp.menu.every(g => typeof g.group === 'string' && isArr(g.commands)
    && g.commands.every(c => isArr(c.keys) && typeof c.desc === 'string')));

const rTask = world.command(pid, '向东走30分钟 托管 目的找水');
ok('赶路 → action=task_started + task 含全部字段',
  rTask.action === 'task_started' && isObj(rTask.task)
  && ['direction', 'purpose', 'durationMs', 'distanceMeters', 'startedAt', 'status']
    .every(k => rTask.task[k] !== undefined), JSON.stringify(rTask.task || {}));

// 「说」——v0.7.16 修的死指令：菜单里挂了很久，chat() 写好了却没人调用，
//   句子里的方位字还会被 command() 末尾的方向解析吞掉（说句"北边…"人就走没了）。
const rChat = world.command(pid, '说 北边的兽群南徙了');
ok('说 xxx → action=chat + chat 含 from/text/ts（且不会被方向解析当成移动）',
  rChat.action === 'chat' && isObj(rChat.chat)
  && typeof rChat.chat.from === 'string' && typeof rChat.chat.text === 'string',
  'action=' + rChat.action + ' chat=' + JSON.stringify(rChat.chat || {}));
ok('说 的正文已剥掉「说」前缀', rChat.chat && rChat.chat.text === '北边的兽群南徙了', JSON.stringify(rChat.chat || {}));
const rChatBare = world.command(pid, '说');
ok('光敲「说」→ 提示用法而不是乱走',
  rChatBare.ok === false && typeof rChatBare.error === 'string' && rChatBare.action === undefined,
  JSON.stringify(rChatBare).slice(0, 80));

console.log('\n【2】源码：index.js 每次 emit 的构造方式');

/** 抓出所有 emit：{ event, payload, line }（payload 跨行、按括号平衡截取） */
function collectEmits(src) {
  const out = [];
  const re = /(\w+)\.emit\(\s*'([^']+)'\s*,\s*/g;
  let m;
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length;
    let depth = 1, i = m.index + m[0].length;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (depth === 0) break;
      i++;
    }
    out.push({
      target: m[1], event: m[2],
      payload: src.slice(m.index + m[0].length, i).replace(/\s+/g, ' ').trim(),
      line
    });
  }
  return out;
}
const emits = collectEmits(srcIndex);
function emitsOf(event) { return emits.filter(e => e.event === event); }
function badEmits(event, pred) {
  return emitsOf(event).filter(e => !pred(e)).map(e => 'L' + e.line + ':' + e.payload.slice(0, 50));
}

ok('index.js 抓到 emit 调用', emits.length > 10, '共 ' + emits.length + ' 处');

// world:report 必须**全部**走扁平展开 + 补齐 life/marks/shelter（这是审计 P0 的正面断言）
const reportEmits = emitsOf('world:report');
ok('world:report 存在 emit', reportEmits.length >= 3, '共 ' + reportEmits.length + ' 处');
const badFlat = badEmits('world:report', e => /\.\.\.(?:result|e)\.report/.test(e.payload));
ok('world:report 每处都是扁平展开（...result.report / ...e.report）',
  reportEmits.length > 0 && badFlat.length === 0, badFlat.join(' | '));
const badFields = badEmits('world:report', e => /life:/.test(e.payload) && /marks:/.test(e.payload) && /shelter:/.test(e.payload));
ok('world:report 每处都补了 life / marks / shelter',
  badFields.length === 0, badFields.join(' | '));

// player:you 有两种（P0 分诊修正口径）：
//   ① 全量下发（登录/读毕报告）—— 必须由 `...result.player` 展开（含 life/marks/shelter）；
//   ② 坐标同步型（移动/观察/task_started 后）—— 只带轻量字段（id/x/y/facing/task/shelter）。
//   ⛔ 不允许的形态：既不展开 result.player、又不是轻量坐标同步（如漏字段/形状漂移）。
ok("player:you 全量下发走 result.player；坐标同步型只带轻量字段",
  badEmits('player:you', e => /result\.player/.test(e.payload) || /^\{ id: pAfter/.test(e.payload)).length === 0);
ok('world:help 同时带 text 与 menu',
  badEmits('world:help', e => /text:/.test(e.payload) && /menu/.test(e.payload)).length === 0);
ok('world:scout 带 title 与 lines',
  badEmits('world:scout', e => /title/.test(e.payload) && /lines/.test(e.payload)).length === 0);
ok('world:task_started 带 task',
  badEmits('world:task_started', e => /task:/.test(e.payload)).length === 0);
// world:arrived 必须转发 world.js 已算好的 `distanceWord`（相对里程词）。
//   ⚠️ v0.7.17 重构时这里只转发了 distanceMeters，把 distanceWord 吞了 ⇒ 玩家永远只看得到
//      兜底句「这一段路终于到了头」；当时 61 项 verify 全绿也没抓到（没有防线钉这个字段）。
ok('world:arrived 转发 distanceWord',
  emitsOf('world:arrived').length > 0
  && badEmits('world:arrived', e => /distanceWord/.test(e.payload)).length === 0,
  emitsOf('world:arrived').map(e => 'L' + e.line + ':' + e.payload.slice(0, 60)).join(' | '));
ok('world:arrived 不再携带 distanceMeters（该数字已无消费方，铁律 1）',
  badEmits('world:arrived', e => !/distanceMeters/.test(e.payload)).length === 0);
ok('world:event 带 discovery',
  badEmits('world:event', e => /discovery/.test(e.payload)).length === 0);
ok('world:chat 广播的是 result.chat',
  badEmits('world:chat', e => /result\.chat/.test(e.payload)).length === 0);
ok('life:death 带 text',
  badEmits('life:death', e => /text/.test(e.payload)).length === 0);
ok('chronicle:update 带 expeditionNo',
  badEmits('chronicle:update', e => /expeditionNo/.test(e.payload)).length === 0,
  emitsOf('chronicle:update').map(e => e.payload.slice(0, 60)).join(' | '));
// session:report（v0.7.19 · 这一趟 · 交代）：歇下卡片与「报告」回看共用同一个事件，
//   前端靠 `mode` 分流（'left' 盖屏 / 'review' 落终端），靠 `lines` 判断有没有内容。
//   两处 emit 都必须带这两个键 —— 少一个，前端要么画不出来、要么把"没有"画成"有"。
ok('session:report 每处都带 mode 与 lines',
  emitsOf('session:report').length >= 2
  && badEmits('session:report', e => /mode:/.test(e.payload) && /lines:/.test(e.payload)).length === 0,
  emitsOf('session:report').map(e => 'L' + e.line + ':' + e.payload.slice(0, 50)).join(' | '));

// notice 的 payload 必须是对象：既允许对象变量（前端读 notice.text），
//   也允许就地写的对象字面量 `{ type: ..., ts: ..., text: ... }`；绝不能是裸字符串。
const NOTICE_VARS = ['n', 'nt', 'notice', 'noticeObj', 'ev.notice', 'rd.notices', 'result.worldNotice', '{'];
const badNotice = badEmits('world:notice', e => NOTICE_VARS.some(v => e.payload.startsWith(v)));
ok('world:notice 的 payload 都是含 text 的对象（不可能是裸字符串）',
  badNotice.length === 0, badNotice.join(' | '));

console.log('\n【3】文档：客户端监听的事件必须在 README §五 登记');

/** 客户端 socket.on('X') 的事件名 */
function clientListens(src) {
  const set = new Set();
  const re = /socket\.on\(\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(src))) set.add(m[1]);
  return [...set].sort();
}
// README §五 里以 `| \`事件名\`` 形式登记的行
function readmeSection() {
  const start = srcReadme.indexOf('## 五、Socket.IO 事件契约');
  const end = srcReadme.indexOf('## 六、HTTP 接口');
  return start >= 0 && end > start ? srcReadme.slice(start, end) : '';
}
const section = readmeSection();
ok('README §五 事件契约章节存在', !!section);
const listened = clientListens(srcApp);
const missing = listened.filter(e => section.indexOf('`' + e + '`') < 0);
ok('客户端监听的 ' + listened.length + ' 个事件全部已登记', missing.length === 0, '缺：' + missing.join(', '));
ok('README 登记的 world:report 明确写了"扁平"', /载荷是扁平的/.test(section));

console.log('\n【4】菜单 ↔ 实现：《帮助》里声明的指令必须真接线');

// 只测"单词型"指令：带参数占位（含空格 / xxx / [份数]）的跳过——它们本来就要参数才成立。
const UNWIRED = /未识别|没听明白|没听懂|不认识|不知/;
const atomic = [];
for (const g of world.HELP_MENU) {
  for (const c of g.commands) {
    for (const k of c.keys) {
      if (/\s/.test(k) || /xxx|\[/.test(k)) continue;
      if (atomic.some(a => a === k)) continue;
      atomic.push(k);
    }
  }
}
const unwired = [];
const hijacked = [];
// 「托付族里」是**终结型**指令（v0.7.19）：它主动歇下、让角色离场，之后世界层不再受理任何指令。
//   混在循环里跑，会把后面**每一条**指令都判成"没接线"——一个假 FAIL 淹没整张表。
//   ⇒ 循环里跳过，循环外单独验（见本节末尾）。
const TERMINAL_CMDS = new Set(['托付族里']);
for (const k of atomic) {
  if (TERMINAL_CMDS.has(k)) continue;
  let res;
  try { res = world.command(pid, k); } catch (e) { unwired.push(k + '(throw:' + e.message + ')'); continue; }
  if (!res || typeof res !== 'object') { unwired.push(k + '(返回非对象)'); continue; }
  if (res.ok === false && UNWIRED.test(String(res.error || ''))) { unwired.push(k + '→' + String(res.error).slice(0, 24)); continue; }
  // 被末尾的方向解析吞掉：凡返回 action=move 的都是错判——**除开有意的方向指令**
  // （左转/右转/转身/回身，属 P2 相对方位的"转向"：本就返回 move，客户端据此重绘观察）。
  // 这条防线要抓的是"非移动类单词指令被方向解析劫持成移动"（说句带方位字的话人就没了）；转向不在劫持之列。
  const TURN_CMDS = new Set(['左转', '右转', '转身', '回身']);
  if (res.ok && res.action === 'move' && !TURN_CMDS.has(k)) hijacked.push(k);
}
ok('共扫到 ' + atomic.length + ' 条单词型指令', atomic.length > 40, '实际 ' + atomic.length);
ok('没有"菜单写了但没接线"的指令', unwired.length === 0, unwired.join(' | '));
ok('没有"被方向解析劫持"的指令', hijacked.length === 0, hijacked.join(' | '));

// —— 终结型指令（在循环外验；跑完它角色就离场了，故必须放在本文件最后）——
const rLeave = world.command(pid, '托付族里');
ok('「托付族里」真接线：角色离场并带回一张交代卡片',
  rLeave.ok === true && rLeave.action === 'left_world'
  && isObj(rLeave.card) && isArr(rLeave.card.lines),
  JSON.stringify({ ok: rLeave.ok, action: rLeave.action, card: !!(rLeave.card) }));
ok('离场后世界层不再受理指令（在线门禁）', world.command(pid, '观察').ok === false);
ok('离场后「报告」仍可读（分流排在门禁之前）',
  world.command(pid, '报告').action === 'session_report');

console.log('\n' + (fail === 0 ? `ALL PASS (${pass})` : `FAILED ${fail} / ${pass + fail}`));
process.exit(fail ? 1 : 0);
