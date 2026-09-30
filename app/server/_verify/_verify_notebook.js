'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _nfFs = require('fs');
const _nfOs = require('os');
const _nfPath = require('path');
const _nfSandbox = _nfFs.mkdtempSync(_nfPath.join(_nfOs.tmpdir(), 'mud-verify-nb-'));
process.env.MUD_DATA_DIR = _nfSandbox;
process.on('exit', () => { try { _nfFs.rmSync(_nfSandbox, { recursive: true, force: true }); } catch {} });

// _verify_notebook.js - 玩家层 · 记事簿（报告 §三 / §四）
// ---------------------------------------------------------------------------
// 钉住的**唯一不变量**（已写进 `AGENTS.md`）：
//     **玩家层的文本，游戏逻辑永不读取。**
// 允许的调用方只有三类：记事簿自己的 read/write/delete、"要不要显示"的可见性门禁、
// 以及回归简报上那句"你走之前留下过一段话"的**存在性**判断。
//
// ⚠️ 这个文件里最值钱的是【1】——它扫**全仓**，而不是只测本模块的函数。
//    因为真正会出事的地方是**调用方**：只要有人写下
//      `if (notebook.list(t).some(l => /陷阱/.test(l.text))) player.alert += 1`
//    铁律 4（知识私有）与本条不变量就同时破了。函数级测试永远测不到那一行。
const fs = require('fs');
const path = require('path');
const SERVER_DIR = path.join(__dirname, '..');

const world = require('../world');
const identities = require('../identities');
const notebook = require('../notebook');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// ===========================================================================
console.log('== 1) ★唯一的不变量：玩家层的文本，游戏逻辑永不读取 ==');

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '_verify' || ent.name === '.data') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const serverJs = walk(SERVER_DIR, []);
ok(serverJs.length > 30, '扫到 ' + serverJs.length + ' 个服务端 .js');

// 1.1 谁能 require 记事簿？—— 只有装配处（index.js）与它自己
const requirers = serverJs.filter(f => /require\(\s*['"][^'"]*\/notebook['"]\s*\)/.test(fs.readFileSync(f, 'utf8')))
  .map(f => path.relative(SERVER_DIR, f).replace(/\\/g, '/'));
ok(requirers.length === 1 && requirers[0] === 'index.js',
  '只有 index.js 装配它（实际：' + requirers.join(', ') + '）',
  '世界层/生命层/指令层任何一处 require 它，都说明玩家层正在往游戏逻辑里渗');

// 1.2 index.js 里必须**只出现允许的三类调用**——没有 list()（那是最容易被误用的那个）
const idxSrc = fs.readFileSync(path.join(SERVER_DIR, 'index.js'), 'utf8');
ok(!/notebook\.list\s*\(/.test(idxSrc),
  'index.js 不调用 notebook.list()（读条目 = 把文本交给逻辑，唯一不变量禁止）');
ok(/notebook\.hasAny\s*\(/.test(idxSrc),
  'index.js 用的是 hasAny() —— 只拿布尔，不拿内容（回归简报那句提醒的合法依据）');
ok(!/notebook[\s\S]{0,40}(\.some\s*\(|\.filter\s*\(|\.test\s*\(|\.includes\s*\()/.test(idxSrc),
  'index.js 没有对薄子返回的东西做 some/filter/test/includes（一个都不许有）');

// 1.3 世界层与生命层**完全不认识**它
for (const rel of ['world.js', 'life.js', 'death.js', 'neuron/index.js']) {
  const p = path.join(SERVER_DIR, rel);
  if (!fs.existsSync(p)) continue;
  ok(!/notebook/.test(fs.readFileSync(p, 'utf8')), rel + ' 里不出现 notebook（层间不渗透）');
}
const cmdDir = path.join(SERVER_DIR, 'commands');
const cmdHits = fs.readdirSync(cmdDir).filter(f => f.endsWith('.js'))
  .filter(f => /notebook/.test(fs.readFileSync(path.join(cmdDir, f), 'utf8')));
ok(cmdHits.length === 0, 'commands/ 下没有任何指令文件提到 notebook（实际：' + cmdHits.join(', ') + '）');

// 1.4 hasAny 只回布尔 —— 语义层面钉一次
notebook.load();
identities.load();
const tInv = 'tk_inv_' + Date.now();
notebook.add(tInv, '西北那处草窝子底下有坑，绕过');
ok(notebook.hasAny(tInv) === true && typeof notebook.hasAny(tInv) === 'boolean',
  'hasAny 回布尔 true（不把文本吐出来）');
notebook.clear(tInv);
ok(notebook.hasAny(tInv) === false, '清空后 hasAny 回布尔 false');

// 1.5 peekIdentity 无副作用：随手编的 token 不许在身份层里留下记录
function identityCount() {
  if (!fs.existsSync(identities.FILE)) return 0;
  try {
    const d = JSON.parse(fs.readFileSync(identities.FILE, 'utf8'));
    return Object.keys((d && d.identities) || {}).length;
  } catch { return -1; }
}
const before = identityCount();
ok(identities.peekIdentity('tk_never_claimed_random') === null, 'peekIdentity(未知 token) → null');
ok(identityCount() === before,
  '身份层条数没变（' + before + ' → ' + identityCount() + '）：只读查表确实只读',
  'claimIdentity 会给未知 token 建记录 ⇒ 门禁必须用 peekIdentity，否则谁都能往身份层灌垃圾');

// ===========================================================================
console.log('\n== 2) 可见性门禁：纯函数，四种情形穷举 ==');
const alive = { life: { dead: false }, online: true };
const offline = { life: { dead: false }, online: false };
const dead = { life: { dead: true }, online: false };
ok(notebook.canAccess({ living: null }, null).ok === true, '没有活角色（未建号 / 已死）⇒ 开门');
ok(notebook.canAccess(null, null).ok === true, '身份记录缺失 ⇒ 开门（调用方另判"有没有主"）');
ok(notebook.canAccess({ living: 'p1' }, offline).ok === true, '★有活角色但离线托管中 ⇒ **开门**（薄子解锁的那一刻）');
ok(notebook.canAccess({ living: 'p1' }, null).ok === true, '活角色已不在世上（已摘除）⇒ 开门');
ok(notebook.canAccess({ living: 'p1' }, dead).ok === true, '活角色已死 ⇒ 开门');
const g = notebook.canAccess({ living: 'p1' }, alive);
ok(g.ok === false && g.reason === 'online', '有活角色且在线 ⇒ **关门**（reason=' + g.reason + '）');

// ===========================================================================
console.log('\n== 3) 指令解析（含与既有指令的撞名排查）==');
const P = notebook.parseCommand;
ok(P('记事簿') && P('记事簿').action === 'list', '记事簿 → list');
ok(P('簿子') && P('簿子').action === 'list', '簿子 → list（别名）');
ok(P('  记事簿  ') && P('  记事簿  ').action === 'list', '前后空白容错');
ok(P('记 明天带干粮') && P('记 明天带干粮').action === 'add' && P('记 明天带干粮').arg === '明天带干粮',
  '记 <一行> → add（arg 已剥出）');
ok(P('记录') === null, '★「记录」**不被吞**（世界指令）——空格是硬要求');
ok(P('记事本') === null, '「记事本」不匹配（不做宽松前缀）');
ok(P('划掉 2') && P('划掉 2').action === 'remove' && P('划掉 2').arg === 2, '划掉 2 → remove(2)');
ok(P('划掉') === null, '「划掉」不带序号 ⇒ 不认（不猜）');
ok(P('划掉 全部') === null, '「划掉 全部」不认（只认序号）');
ok(P('擦掉') && P('擦掉').action === 'clear' && !P('擦掉').confirm, '擦掉 → clear，**未确认**');
ok(P('擦掉 确定') && P('擦掉 确定').confirm === true, '擦掉 确定 → clear，已确认');
ok(P('观察') === null && P('') === null && P(null) === null, '非薄子指令一律 null（交回世界层）');

// ===========================================================================
console.log('\n== 4) 完整流程：添 / 看 / 去 / 清（门禁全开）==');
const T = 'tk_flow_' + Date.now();
function run(text, gateOpen = true) { return notebook.handle(text, { token: T, gateOpen }); }

let r = run('记事簿');
ok(r && r.ok && r.lines.length === 0 && r.empty === true, '空簿子：lines 为空且 empty=true');
ok(r.legend && !/\d/.test(r.legend), '空簿子给了用法提示，且**不含阿拉伯数字**');

r = run('记 明天带干粮，往北那处草窝底下有坑');
ok(r.ok && r.lines.length === 1 && r.message === notebook.T.added, '添一笔：' + r.message);
r = run('记 谁把我的石斧拿走了');
ok(r.ok && r.lines.length === 2, '再添一笔：lines=' + r.lines.length);
r = run('记事簿');
ok(r.lines[0].no === 1 && r.lines[1].no === 2, '序号从 1 起递增：' + r.lines.map(l => l.no).join(','));

r = run('划掉 1');
ok(r.ok && r.lines.length === 1 && r.lines[0].no === 1 && r.lines[0].text === '谁把我的石斧拿走了',
  '划掉第 1 笔后，剩下那条**重新编号为 1**（序号是显示序号，不是 id）');
r = run('划掉 9');
ok(r.ok === false && r.error === notebook.T.noSuch, '越界划掉 → 拒绝：' + r.error);
r = run('划掉 0');
ok(r.ok === false, '划掉 0 → 拒绝（0 不是合法序号）');

r = run('擦掉');
ok(r.ok && r.needConfirm === true, '第一次「擦掉」→ 只警告（needConfirm=true）');
r = run('记事簿');
ok(r.lines.length === 1, '★警告之后**什么都没删**：lines 仍为 ' + r.lines.length);
r = run('擦掉 确定');
ok(r.ok && r.lines.length === 0, '带「确定」第二次 → 真清空');

// 超长与总上限：两个上限都**不能出现在玩家文案里**（铁律 1）
r = run('记 ' + '石'.repeat(notebook.MAX_LEN + 1));
ok(r.ok === false && r.error === notebook.T.tooLong, '超长一笔 → 拒绝：' + r.error);
ok(!/\d/.test(notebook.T.tooLong) && !/\d/.test(notebook.T.full), '两个上限的文案都不含阿拉伯数字（铁律 1）');
for (let i = 0; i < notebook.MAX_LINES; i++) notebook.add(T, '第' + i + '笔占位');
r = run('记 再来一笔');
ok(r.ok === false && r.error === notebook.T.full, '写满 → 拒绝：' + r.error);
run('擦掉 确定');

// 单行化：多行输入被压成一行（薄子是"一行一笔"，不是文本框）
r = run('记 第一句\n第二句\r\n第三句');
ok(r.lines[0].text === '第一句 第二句 第三句', '多行输入压成一行：' + JSON.stringify(r.lines[0].text));

// ===========================================================================
console.log('\n== 5) 门禁与"有没有主"的先后（顺序错了会说错话）==');
const tNo = 'tk_none_' + Date.now();
let r2 = notebook.handle('记事簿', { token: null, gateOpen: false });
ok(r2 && r2.ok === false && r2.error === notebook.T.noToken,
  '无 token ⇒ 回「先认领身份」，**不回**「他还醒着」：' + r2.error);
r2 = notebook.handle('记事簿', { token: tNo, gateOpen: false });
ok(r2.ok === false && r2.error === notebook.T.online && r2.lines.length === 0,
  '有 token 但角色在线 ⇒ 拒绝且**不回任何条目**：' + r2.error);
r2 = notebook.handle('记 偷跑一笔', { token: tNo, gateOpen: false });
ok(r2.ok === false && r2.error === notebook.T.onlineWrite,
  '★**写**被拦时给的是"写了会混进他脑子里"（不是读的那句）：' + r2.error);
ok(notebook.T.onlineWrite !== notebook.T.online, '读 / 写两句文案确实不同');
ok(notebook.list(tNo).length === 0, '关门时**写不进去**（用 list 反查落盘结果）');
r2 = notebook.handle('擦掉 确定', { token: tNo, gateOpen: false });
ok(r2.ok === false && r2.needConfirm !== true, '关门时「擦掉」也不放行（连警告都不给，免得玩家以为成了）');

// ===========================================================================
console.log('\n== 6) 指令名不许进《帮助》菜单（契约第④层的坑，别顺手加）==');
const menuKeys = [];
for (const grp of world.HELP_MENU) for (const c of grp.commands) for (const k of c.keys) menuKeys.push(k);
const leaked = notebook.CMDS.filter(c => menuKeys.includes(c));
ok(leaked.length === 0,
  '记事簿指令不在 HELP_MENU 里（漏进来的：' + leaked.join(', ') + '）',
  '它们在玩家层、**有意不经过 world.command** —— 进了菜单，_verify_contract 第④层会立刻 FAIL');

// ===========================================================================
console.log('\n== 7) 落盘往返 ==');
const tSave = 'tk_save_' + Date.now();
notebook.add(tSave, '跨重启要还在');
notebook.save();
ok(fs.existsSync(notebook.FILE), '薄子档已写出：' + path.basename(notebook.FILE));
notebook.load();   // 清内存重读（模拟重启）
const back = notebook.list(tSave);
ok(back.length === 1 && back[0].text === '跨重启要还在', '重启后条目还在：' + JSON.stringify(back[0] && back[0].text));
ok(notebook.list('tk_从没写过的').length === 0, '没写过的 token ⇒ 空数组（不凭空建记录）');
const raw = JSON.parse(fs.readFileSync(notebook.FILE, 'utf8'));
ok(raw && raw.books && typeof raw.books === 'object' && raw.books[tSave],
  '落盘结构 { savedAt, books:{ [token]: { lines } } } 就位');

// ===========================================================================
console.log('\n== 8) index.js 的接线（本项目"菜单写了没接"的复发病，就在这一层）==');
{
  // 剥注释再断言：源码里满是"⛔ 必须早于 world.command"这类注释，裸扫会把注释当真
  const code = (function strip(src) {
    let out = '', i = 0, state = null;
    while (i < src.length) {
      const c = src[i], c2 = src[i + 1];
      if (state === null) {
        if (c === '/' && c2 === '/') { state = 'line'; i += 2; continue; }
        if (c === '/' && c2 === '*') { state = 'block'; i += 2; continue; }
        if (c === '"' || c === "'" || c === '`') { state = c; out += c; i++; continue; }
        out += c; i++; continue;
      }
      if (state === 'line') { if (c === '\n') { state = null; out += c; } i++; continue; }
      if (state === 'block') { if (c === '*' && c2 === '/') { state = null; i += 2; } else i++; continue; }
      if (c === '\\') { out += c + (c2 || ''); i += 2; continue; }
      if (c === state) state = null;
      out += c; i++;
    }
    return out;
  })(idxSrc);

  ok(/socket\.on\(\s*'notebook:cmd'/.test(code), 'index.js 注册了 notebook:cmd（入口页薄子面板的通道）');
  ok(/socket\.emit\(\s*'notebook:update'/.test(code), 'index.js 下发 notebook:update');

  // ★ 拦截顺序：runNotebook 的调用必须早于 world.command 的调用
  const iCmd = code.indexOf("socket.on('player:command'");
  const handler = code.slice(iCmd, code.indexOf("socket.on('player:confirm'", iCmd));
  const iNb = handler.search(/runNotebook\s*\(/);
  const iWorld = handler.search(/world\.command\s*\(/);
  ok(iNb >= 0, 'player:command 里调用了 runNotebook');
  ok(iNb >= 0 && iWorld >= 0 && iNb < iWorld,
    '★薄子拦截**早于** world.command（' + iNb + ' < ' + iWorld + '）',
    'world.command 末尾那段很宽的方向解析会吞掉一切自由文本 —— 本项目 5 条死指令的根因');
  ok(/if\s*\(\s*runNotebook\([^)]*\)\s*\)\s*return/.test(handler),
    '拦截命中即 return（不继续走世界层、也不重复执行）');
  ok(handler.search(/runNotebook\s*\(/) < handler.search(/if\s*\(!playerId\)/),
    '拦截还在"请先建立角色"之前 —— 因为角色不在世上时薄子照样要能用');

  // 门禁必须用 peekIdentity（无副作用）
  const iGate = code.indexOf('function notebookGate');
  const gate = code.slice(iGate, iGate + 700);
  ok(/identities\.peekIdentity\s*\(/.test(gate), 'notebookGate 用 peekIdentity()（无副作用）');
  ok(!/identities\.claimIdentity\s*\(/.test(gate),
    'notebookGate **不**用 claimIdentity（它会给未知 token 建记录 ⇒ 谁都能往身份层灌垃圾）');

  // 启动装配与关机落盘
  ok(code.search(/world\.init\s*\(\)/) < code.search(/notebook\.load\s*\(\)/),
    'notebook.load() 在 world.init() 之后（装配处先立世界、再挂玩家层）');
  ok(/notebook\.save\s*\(\)/.test(code), '关机清单里有 notebook.save()（_verify_shutdown 也会核对）');
  ok(/backfillTutorialGrants/.test(code) === false,
    'index.js 不直接调 backfillTutorialGrants（那两处顺序由 world.js 保证，别在这里再来一份）');
}

console.log(fails === 0 ? '\nNOTEBOOK OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
