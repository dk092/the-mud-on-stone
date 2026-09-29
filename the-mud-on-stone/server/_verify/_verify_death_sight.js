'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _dsFs = require('fs');
const _dsOs = require('os');
const _dsPath = require('path');
const _dsSandbox = _dsFs.mkdtempSync(_dsPath.join(_dsOs.tmpdir(), 'mud-verify-ds-'));
process.env.MUD_DATA_DIR = _dsSandbox;
process.on('exit', () => { try { _dsFs.rmSync(_dsSandbox, { recursive: true, force: true }); } catch {} });

// _verify_death_sight.js - 「死了白死」的四条告知通道（报告 §11.2 / §11.3）
// ---------------------------------------------------------------------------
// 被钉住的不变量：
//   **玩家侧只看得到"当时看到了什么"，看不到死因与凶手。**
//
// 死因照样算、照样落档（`life.deathCause` / 名录里的 `cause`），只是**不给玩家**——
// 玩家想弄清，只能走到现场去认（`观察` / `踏勘` / `观察兽迹`）。
// 这正是原始人的真实处境：他不知道自己是被猛虎在梦里放倒的、还是被一场暴雪收走的。
//
// ⚠️ 这类事故的形态是"**通道漏了一条**"：四条通道修好三条，第四条照样把结论摊给玩家，
//    而且没有任何测试会因此变红 —— 所以下面既有【静态扫源码】也有【运行时抓载荷】。
//
// 四条通道（报告 §11.2）：
//   ① `life.js` 濒死预兆（scout 档点名伤者）      ② `index.js` 本人死亡提示 `life:death`
//   ③ `life.js` 回归简报时间线                    ④ `death.js` 碑文点名凶手
const fs = require('fs');
const path = require('path');
const SERVER_DIR = path.join(__dirname, '..');

const world = require('../world');
const life = require('../life');
const death = require('../death');
const bearing = require('../bearing');
const identities = require('../identities');

world.init();

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// ===========================================================================
console.log('== 1) 静态：四条通道的下发面里不许出现死因 / 凶手 ==');

/**
 * 剥掉注释再做静态断言。
 * ⚠️ 这一步**不是**洁癖：本项目源码里到处是"⛔ 载荷里刻意不带 cause"这样的注释，
 *   裸字符串扫描会把注释当真，判据真假颠倒（本轮已经在 `_verify_steward` 栽过一次）。
 *   ⇒ 凡是"扫源码查某个词在不在"的断言，一律先过这个函数。
 */
function stripComments(src) {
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
}
const idxCode = stripComments(fs.readFileSync(path.join(SERVER_DIR, 'index.js'), 'utf8'));
const idClaimCode = stripComments(fs.readFileSync(path.join(SERVER_DIR, 'identityClaim.js'), 'utf8')); // 身份公共摘要层（claim/probe 同源）
const worldCode = stripComments(fs.readFileSync(path.join(SERVER_DIR, 'world.js'), 'utf8'));
const deathCode = stripComments(fs.readFileSync(path.join(SERVER_DIR, 'death.js'), 'utf8'));

// 1.1 通道 ② 本人死亡提示
{
  const i = idxCode.indexOf("emit('life:death'");
  const block = i < 0 ? '' : idxCode.slice(Math.max(0, i - 400), i + 400);
  ok(i >= 0, '找到 life:death 的下发处');
  ok(!/\bcause\b/.test(block), 'life:death 载荷里不出现 cause（已剥注释）');
  ok(/deathSightText/.test(block), 'life:death 的文本来自 deathSightText（现场观测）');
  ok(!/deathText\s*\(/.test(block), 'life:death 不调用 deathText（那是内部分因映射）');
}
// 1.2 通道 ② 顺带：这是给本人 socket 的，不该全服广播
ok(!/io\.emit\(\s*'life:death'/.test(idxCode),
  'life:death 只发本人 socket（不是 io.emit 全服广播）');

// 1.3 identity:claim 的 ack 必须走白名单
{
  const i = idxCode.indexOf("socket.on('identity:claim'");
  const block = idxCode.slice(i, idxCode.indexOf("socket.on('player:enter'", i));
  ok(/publicDeceased\s*\(/.test(block + idClaimCode), 'identity:claim 用 publicDeceased()（白名单，经 identityClaim 公共层）');
  ok(!/identities\.listDeceased\s*\(/.test(block),
    'identity:claim 不用 listDeceased()（那是完整记录，含 cause / deathSite）');
}

// 1.4 通道 ③ / ④ 的落点：finalizeDeath 的下发与 woundEpitaph 的读取面
{
  const i = worldCode.indexOf('function finalizeDeath');
  const block = worldCode.slice(i, i + 2200);
  const k = block.indexOf("emit('identity:cleared'");
  const emitBlock = k < 0 ? '' : block.slice(k, k + 320);
  ok(k >= 0, '找到 identity:cleared 的下发处');
  ok(!/\bcause\b/.test(emitBlock), 'identity:cleared 载荷不带 cause');
  ok(!/deathSite/.test(emitBlock), 'identity:cleared 载荷不带 deathSite（内部坐标永不回传）');
  ok(/publicDeceased/.test(block), 'finalizeDeath 的名录走 publicDeceased()');
}
{
  const i = deathCode.indexOf('function woundEpitaph');
  const block = deathCode.slice(i, deathCode.indexOf('\nfunction ', i + 1));
  ok(i >= 0, '找到 woundEpitaph');
  ok(!/deathCause|woundSource/.test(block),
    '★woundEpitaph **根本不读** deathCause / woundSource（通道 ④ 从读取面就断了）',
    '它拿到的 lifeState 里明明有这两个字段 —— 不读，才是"碑文不点名凶手"的真保障');
}

// 1.5 全仓：谁还在调用 deathText？
{
  const files = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.data') continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.js')) files.push(p);
    }
  })(SERVER_DIR);
  const callers = files.filter(f => /deathText\s*\(/.test(fs.readFileSync(f, 'utf8')))
    .map(f => path.relative(SERVER_DIR, f).replace(/\\/g, '/'))
    .filter(f => f !== 'life.js' || true);
  // life.js 是定义处；admin.js 允许（后台面向运营，铁律 1 只约束玩家侧）
  const unexpected = callers.filter(f => !['life.js', 'admin.js'].includes(f) && !f.startsWith('_verify/'));
  ok(unexpected.length === 0,
    'deathText 只被 life.js（定义）与 admin.js（后台）碰过（越界的：' + unexpected.join(', ') + '）',
    '任何玩家侧通道接回 deathText，等于当场把死因摊给玩家');
}

// 1.6 客户端：不许读服务端已经不发的字段（读了就是 undefined，白白留个坑）
{
  const cliCode = stripComments(fs.readFileSync(path.join(SERVER_DIR, '..', 'client', 'app.js'), 'utf8'));
  const i = cliCode.indexOf("socket.on('life:death'");
  const block = cliCode.slice(i, i + 300);
  ok(i >= 0, '客户端有 life:death 监听');
  ok(!/\bcause\b/.test(block), '客户端 life:death 监听不再解构 cause（服务端已经不发了）');
  const j = cliCode.indexOf('function renderDeceased');
  const rblock = cliCode.slice(j, j + 900);
  ok(!/d\.cause/.test(rblock) && !/d\.epitaph/.test(rblock),
    'renderDeceased 不读 d.cause / d.epitaph（白名单里没有这两个字段）');
}

// ===========================================================================
console.log('\n== 2) deathSightText：签名上就堵死"给它一个结论" ==');
ok(typeof life.deathSightText === 'function', 'life.deathSightText 已导出');
const plain = life.deathSightText({});
ok(plain === life.deathSightText({ cause: 'wound' }),
  '传 cause 被**无视**（输出与不传完全一致）—— 签名里没有它，塞进来也进不了文案');
ok(plain === life.deathSightText({ deathCause: 'starvation', septic: true }),
  '死亡原因 / 败血标记同样进不来');
ok(/他没能再睁开眼睛/.test(plain), '第三人称缺省：' + plain);
ok(/你没能再睁开眼睛/.test(life.deathSightText({ self: true })), 'self=true → 第二人称');
ok(/阿石没能再睁开眼睛/.test(life.deathSightText({ name: '阿石' })), '给了 name 就点名');
const shelterTxt = life.deathSightText({ inShelter: true });
const fieldTxt = life.deathSightText({ inShelter: false });
ok(shelterTxt !== fieldTxt && /火塘/.test(shelterTxt) && /草叶/.test(fieldTxt),
  'inShelter 只改**场景**（火塘 vs 草叶），不改结论');
const CAUSE_WORDS = /饿|渴|冻|病|伤|中毒|败血|失血|摔|杀|所害/;
ok(!CAUSE_WORDS.test(plain) && !CAUSE_WORDS.test(shelterTxt) && !CAUSE_WORDS.test(fieldTxt),
  '任何一档的观测句都不含死因类词（饿/冻/病/伤/杀…）');
ok(!/\*\*/.test(plain), '不含 Markdown 粗体（玩家看不到渲染）');

// ===========================================================================
console.log('\n== 3) 碑文：不点名凶手 ==');
for (const lostAt of ['太阳升起的那一边', '日头落下的那一边']) {
  const ep = death.woundEpitaph('阿石', { deathCause: 'wound', woundSource: '凶手乙', woundSourceSeen: true }, { lostAt });
  ok(ep.includes(lostAt), '碑文带上了"往哪边去了"：' + ep);
  ok(!ep.includes('凶手乙'), '★碑文**不出现凶手名**（哪怕 lifeState 里就有）');
  ok(!CAUSE_WORDS.test(ep), '碑文不含死因类词：' + ep);
}
const ep2 = death.woundEpitaph('阿石', { deathCause: 'starvation' });
ok(!ep2.includes('饿') && !ep2.includes('荒原之外'), '无方向时给通用句：' + ep2);

// ===========================================================================
console.log('\n== 4) 濒死预兆：没看清就没名字（通道 ①）==');
function woundedLife(seen) {
  const l = life.createLifeState();
  l.wounded = true; l.woundCause = 'wound'; l.woundProgress = 0.5;
  l.woundSource = '凶手乙'; l.woundSourceSeen = !!seen;
  return l;
}
const seenTxt = life.woundPremonition(woundedLife(true), true);
const blindTxt = life.woundPremonition(woundedLife(false), true);
ok(/凶手乙/.test(seenTxt), '看清了（当面 / 白天）⇒ scout 档可以点名：' + seenTxt);
ok(!/凶手乙/.test(blindTxt), '★没看清（夜色 / 背后 / 投掷）⇒ **只有伤口，没有人**：' + blindTxt);
ok(/没看清/.test(blindTxt), '而且明说"没看清"（玩家才知道该去现场认）');
ok(!/凶手乙/.test(life.woundPremonition(woundedLife(true), false) || ''),
  'member 档一律不给凶手名（双档信息，铁律 3）');

// ===========================================================================
console.log('\n== 5) 身份层：白名单与完整记录分家 ==');
{
  const tok = 'tk_ds_' + Date.now();
  const sock = { data: {}, emits: [], emit(ev, payload) { this.emits.push({ ev, payload }); } };
  const r = world.enterWorld(sock, { token: tok, name: '亡者甲' + Date.now(), role: 'member' });
  ok(r.ok, '建号成功：' + r.player.id);
  const p = world.state.players.get(r.player.id);
  p.x = p.x + 40; p.y = p.y + 40;
  p.life.dead = true;
  p.life.deathCause = 'wound';
  p.life.woundSource = '凶手乙';
  p.life.inShelter = false;
  world.finalizeDeath(p);

  const full = identities.listDeceased(tok);
  ok(full.length === 1, '完整名录有一条');
  ok(full[0].cause === 'wound', '★完整记录里**保留** deathCause（后台/判定要用）：' + full[0].cause);
  ok(!!full[0].deathSite && typeof full[0].deathSite.x === 'number',
    '★完整记录里**保留** deathSite 内部坐标：' + JSON.stringify(full[0].deathSite));
  ok(!full[0].epitaph.includes('凶手乙'), '完整记录的碑文里也没有凶手名');

  const pub = identities.publicDeceased(tok);
  const keys = Object.keys(pub[0]).sort().join(',');
  ok(keys === 'diedAt,lostAt,name,role', '★下发白名单恰好四个字段：' + keys,
    '多一个字段都可能是在漏死因 / 坐标');
  ok(!/cause|deathSite|epitaph|malicious|judgedAs|characterId/.test(JSON.stringify(pub)),
    '下发的 JSON 里找不到 cause / deathSite / epitaph / malicious / characterId');
  ok(typeof pub[0].lostAt === 'string' && pub[0].lostAt.length > 0,
    '给了"往哪边去了"：' + pub[0].lostAt);

  // 运行时抓载荷：identity:cleared 里不许出现 cause / deathSite
  const cleared = sock.emits.find(e => e.ev === 'identity:cleared');
  ok(!!cleared, '向原 socket 推了 identity:cleared');
  const payloadJson = JSON.stringify(cleared.payload);
  ok(!/"cause"/.test(payloadJson) && !/deathSite/.test(payloadJson),
    'identity:cleared 载荷里没有 cause / deathSite');
  ok(cleared.payload.deceased && cleared.payload.deceased.length === 1
    && Object.keys(cleared.payload.deceased[0]).sort().join(',') === 'diedAt,lostAt,name,role',
    'identity:cleared.deceased 也是白名单形状');

  // 逝者名录指令：只给"往哪边去了"
  const p2 = world.enterWorld(sock, { token: tok + '_b', name: '幸存乙' + Date.now(), role: 'member' });
  ok(p2.ok, '另立新角色成功');
  const p2obj = world.state.players.get(p2.player.id);
  p2obj.identityToken = tok;               // 让他去看那一世族的名录
  const cmd = world.listDeceasedCmd(p2.player.id);
  const cmdText = (cmd.lines || []).join(' | ');
  ok(cmd.ok, '逝者名录指令可用：' + cmdText.slice(0, 60));
  ok(!/死因/.test(cmdText), '名录不再带「死因：…」后缀');
  ok(!/凶手乙/.test(cmdText), '名录里没有凶手名');
  ok(!/饿死|冻死|被杀|病死/.test(cmdText), '名录里没有死因结论');
}

// ===========================================================================
console.log('\n== 6) 方位系统：绝不出罗盘词（死了白死的"往哪边去了"靠它）==');
const quarters = [0, 60, 120, 180, 240, 300].map(a => bearing.naturalQuarter(a));
ok(quarters.every(q => typeof q === 'string' && q.length > 0), '六个方位都出词：' + quarters.join(' / '));
ok(!quarters.some(q => /[东南西北]/.test(q)),
  '★没有一个含绝对罗盘词（东/南/西/北）',
  '玩家可见文案里出现罗盘词，等于把世界坐标泄漏成一张地图');
ok(new Set(quarters).size === 4, '恰好四档（四季日头 / 夜星）：' + new Set(quarters).size);

console.log(fails === 0 ? '\nDEATH SIGHT OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
