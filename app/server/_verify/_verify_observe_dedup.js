'use strict';
// _verify_observe_dedup.js —— 观察去重与认定依据约束
//   ① 认定依据（token）：复用/首见生成；认领称呼优先
//   ② 冷却去重：同文本冷却窗口内过滤；窗口外重报；变化重报
//   ③ 族人 token 特征压缩（头像+性别+状态+分工）
//   ④ world.js observe() 接入：族人 tactical 行 token 引用 + 去重
//   ⑤ 纯函数/数字纪律
const path = require('path');
const fs = require('fs');
const os = require('os');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'od_'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch (e) {} });

const od = require('../observe-dedup');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

console.log('== 1. 认定依据（token 复用/首见）==');
{
  const p = { id: 'p1' };
  const t1 = od.tokenFor(p, 'tribe:u9', '扛矛的汉子');
  ok('首见生成 token', t1.fresh === true && t1.token === '扛矛的汉子');
  const t2 = od.tokenFor(p, 'tribe:u9', '扛矛的汉子');
  ok('二次观察复用同一 token（不重新生成）', t2.fresh === false && t2.token === '扛矛的汉子' && t2.since === t1.since);
  ok('不同目标各自独立 token', od.tokenFor(p, 'herd:h3', '溪边的象群').token === '溪边的象群');
}

console.log('== 2. 冷却去重 ==');
{
  const p = { id: 'p2' };
  const now = Date.now();
  ok('首见 → 报', od.dedupLine(p, '前方树林', now).report === true);
  ok('同文本冷却内 → 过滤', od.dedupLine(p, '前方树林', now + 1000).report === false);
  ok('冷却窗口外 → 重报', od.dedupLine(p, '前方树林', now + od.COOLDOWN_MS + 1000).report === true);
  ok('文本变化 → 重报', od.dedupLine(p, '前方树林有动静', now + 1000).report === true);
  // 整组去重（用干净的玩家，避开上面单行测试的冷却状态）
  const p3 = { id: 'p3' };
  const lines = ['前方树林', '前方树林', '溪边有象群', '前方树林（3分钟后）'];
  const out = od.dedupLines(p3, lines, now + od.COOLDOWN_MS + 5000);
  ok('整组：冷却内重复行被过滤、不同文本保留、顺序不变',
    out.length === 3 && out[0] === '前方树林' && out[1] === '溪边有象群' && out[2] === '前方树林（3分钟后）', JSON.stringify(out));
  // 空白行
  ok('空白行不占位', od.dedupLine(p, '   ', now).report === false);
}

console.log('== 3. 族人 token（特征压缩 + 认领优先）==');
{
  const other = { id: 'u1', avatar: 'spear', gender: 'male', role: 'member', life: {} };
  ok('特征压缩：扛矛的汉子', od.tribesmanToken(other) === '扛矛的汉子');
  const wounded = { ...other, life: { wounded: true } };
  ok('负伤前缀：负伤的扛矛的汉子', od.tribesmanToken(wounded) === '负伤的扛矛的汉子');
  const tired = { ...other, life: { fatigue: 80 } };
  ok('疲惫前缀', od.tribesmanToken(tired) === '疲惫的扛矛的汉子');
  const leader = { ...other, role: 'leader' };
  ok('首领分工入名：扛矛的汉子（首领）', od.tribesmanToken(leader) === '扛矛的汉子（首领）');
  const claimed = { ...other, naming: { claimedName: '北坡' } };
  ok('认领称呼优先', od.tribesmanToken(claimed) === '北坡');
  const female = { ...other, gender: 'female', avatar: 'gather' };
  ok('采果的女子', od.tribesmanToken(female) === '采果的女子');
}

console.log('== 4. world.js observe() 接入（族人 tactical 行 token 引用 + 去重）==');
{
  // 走真实世界沙箱：建两个玩家，观察者连续 observe，验证：
  //   ① 首见 tactical 行含 token（不再"不远处有族人"）
  //   ② others[].token 字段存在
  //   ③ 冷却内重复 observe → 该行被过滤（不再刷屏）
  const world = require('../world');
  const fakeSocket = { data: {}, emit() {} };
  const p1 = world.enterWorld(fakeSocket, { name: 'obs1', avatar: 'spear', gender: 'male', role: 'member' });
  const p2 = world.enterWorld(fakeSocket, { name: 'obs2', avatar: 'gather', gender: 'female', role: 'member' });
  const id1 = p1.player.id, id2 = p2.player.id;
  // 建人后清 moving 任务（新手引导 v4：enterWorld 自动 startGoHome，期间命令被拒）
  for (const id of [id1, id2]) {
    const pp = world.state.players.get(id);
    if (pp) pp.task = null;
  }
  const p1p = world.state.players.get(id1);
  const p2p = world.state.players.get(id2);
  if (!p1p || !p2p) { ok('沙箱建人', false, JSON.stringify({ p1, p2 })); return; }
  // 让两人挨近（d<=10 可见）
  p2p.x = p1p.x + 6; p2p.y = p1p.y;

  const r1 = world.observe(id1);
  const others1 = r1.report.others || [];
  const near1 = others1.find(o => o.playerId === id2);
  ok('首见：others 含 obs2 且带 token', !!near1 && typeof near1.token === 'string' && near1.token.length > 0, JSON.stringify(near1 && near1.token));
  ok('首见：tactical 含 token 引用（不再"不远处有族人"）',
    r1.report.tactical.some(l => l.includes(near1.token) && l.includes('在那边')),
    r1.report.tactical.filter(l => l.includes('族人') || l.includes('在那边')).join(' | '));

  // 冷却内重复观察 → 族人行被过滤
  const r2 = world.observe(id1);
  const tokenLine = r1.report.tactical.find(l => l.includes(near1.token));
  const tokenLineInR2 = tokenLine ? r2.report.tactical.includes(tokenLine) : false;
  ok('冷却内重复观察：同 token 行被过滤（不刷屏）', tokenLine ? tokenLineInR2 === false : true);
  ok('others 数据仍在（前端细节卡不受影响）', (r2.report.others || []).length >= 1);
}

console.log('== 5. 认定依据 → 认领确认（自动提议）==');
{
  const world = require('../world');
  const naming = require('../naming');
  const fakeSocket = { data: {}, emit() {} };
  const a = world.enterWorld(fakeSocket, { name: '认领甲', avatar: 'spear', gender: 'male', role: 'member' });
  const b = world.enterWorld(fakeSocket, { name: '认领乙', avatar: 'gather', gender: 'female', role: 'member' });
  const idA = a.player.id, idB = b.player.id;
  for (const id of [idA, idB]) { const pp = world.state.players.get(id); if (pp) pp.task = null; }
  const pa = world.state.players.get(idA);
  const pb = world.state.players.get(idB);
  if (!pa || !pb) { ok('沙箱建人（认领流程）', false); return; }
  pb.x = pa.x + 6; pb.y = pa.y;

  const ro = world.observe(idA);                       // 首见 → 自动提议
  const nmB = pb.naming;
  ok('首见自动提议：目标 pending 含观察者提议',
    !!(nmB && nmB.pending.some(p => p.fromId === idA && p.name.length >= 2)),
    JSON.stringify(nmB && nmB.pending));
  ok('pendingForMe 对提议者为 true',
    (ro.report.others.find(o => o.playerId === idB) || {}).pendingForMe === true);

  // 目标认领 → 后续观察短指代化
  const token = nmB.pending[0].name;
  const claim = naming.claimName(pb, idA, token);
  ok('目标认领成功', claim.ok === true && claim.name === token, JSON.stringify(claim));
  const rAfter = world.observe(idA);
  const oAfter = rAfter.report.others.find(o => o.playerId === idB);
  ok('认领后 description 短指代（不再整段特征描述）',
    oAfter && oAfter.description === `「${token}」`, JSON.stringify(oAfter && oAfter.description));
  ok('认领后 claimedName 生效', oAfter && oAfter.claimedName === token);
  // 新观察者（无冷却状态）首见认领后的目标 → tactical 行直接用认领名
  const c = world.enterWorld(fakeSocket, { name: '新观察者', avatar: 'scout', gender: 'male', role: 'member' });
  const idC = c.player.id;
  const pc = world.state.players.get(idC);
  pc.task = null;
  pc.x = pb.x - 6; pc.y = pb.y;
  const rC = world.observe(idC);
  ok('新观察者首见 → tactical 直接用认领名（短指代）',
    rC.report.tactical.some(l => l.includes(token) && l.includes('在那边')),
    rC.report.tactical.filter(l => l.includes('在那边')).join(' | '));
}

console.log('== 6. 对象认定依据（树林/道路/植物/动物/火堆）==');
{
  const p = { id: 'o1' };
  // 有意义：特征名
  const h1 = od.objectToken(p, 'herd', 'h9', '象群', '北边的');
  ok('兽群（有意义）→ 特征名"北边的象群"', h1.token === '北边的象群' && h1.meaningful === true, h1.token);
  // 复用：同对象再次观察同 token
  const h2 = od.objectToken(p, 'herd', 'h9', '象群', '北边的');
  ok('同对象二次观察复用同 token', h2.fresh === false && h2.token === '北边的象群');
  // 没意义：通用名
  const t1 = od.objectToken(p, 'terrain', '林', '那片林子', '');
  ok('树林（无意义）→ 通用名"那片林子"', t1.token === '那片林子' && t1.meaningful === false, t1.token);
  const t2 = od.objectToken(p, 'terrain', '林', '那片林子', '');
  ok('通用名也复用（心里记着这片林子）', t2.fresh === false && t2.token === '那片林子');
  // 资源（有意义）
  const r1 = od.objectToken(p, 'resource', 'b1', '浆果丛', '熟了的那丛');
  ok('浆果丛（有意义）→ "熟了的那丛浆果丛"', r1.token === '熟了的那丛浆果丛' && r1.meaningful === true);
  // meaningfulDefault
  ok('meaningfulDefault：兽群/资源/火堆/地标=true，地形=false',
    od.meaningfulDefault('herd') === true && od.meaningfulDefault('resource') === true &&
    od.meaningfulDefault('fire') === true && od.meaningfulDefault('landmark') === true &&
    od.meaningfulDefault('terrain') === false);
}

console.log('== 7. world.js：report.objects 清单（含族人/地形）==');
{
  const world = require('../world');
  const fakeSocket = { data: {}, emit() {} };
  const a = world.enterWorld(fakeSocket, { name: '清单甲', avatar: 'spear', gender: 'male', role: 'member' });
  const b = world.enterWorld(fakeSocket, { name: '清单乙', avatar: 'fire', gender: 'female', role: 'member' });
  const idA = a.player.id, idB = b.player.id;
  for (const id of [idA, idB]) { const pp = world.state.players.get(id); if (pp) pp.task = null; }
  const pa = world.state.players.get(idA);
  const pb = world.state.players.get(idB);
  if (!pa || !pb) { ok('沙箱建人（对象清单）', false); return; }
  pb.x = pa.x + 6; pb.y = pa.y;

  const r = world.observe(idA);
  const objs = r.report.objects || [];
  ok('objects 数组存在', Array.isArray(objs) && objs.length >= 1);
  ok('含族人对象（token 非空）', objs.some(o => o.kind === 'tribe' && o.token && o.token.length >= 2), JSON.stringify(objs));
  ok('含地形对象（无意义通用名"这片…"）', objs.some(o => o.kind === 'terrain' && o.meaningful === false && o.token.startsWith('这片')), JSON.stringify(objs.filter(o => o.kind === 'terrain')));
  ok('对象字段齐（kind/key/token/meaningful）', objs.every(o => o.kind && o.key && o.token && typeof o.meaningful === 'boolean'));
  // 二次观察：objects 仍在（数据面不受文本去重影响）
  const r2 = world.observe(idA);
  ok('二次观察 objects 仍输出', (r2.report.objects || []).length >= 1);
}

console.log('== 8. 数字纪律（模块无中文+阿拉伯数字混合文案）==');
{
  let src = fs.readFileSync(path.join(__dirname, '..', 'observe-dedup.js'), 'utf8');
  src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const cnNum = src.match(/['"][^'"\n]*[\u4e00-\u9fff][^'"\n]*\d[^'"\n]*['"]/g) || [];
  ok('字符串无中文+阿拉伯数字混合', cnNum.length === 0, cnNum.join(','));
}

console.log(fails ? `\nOBSERVE_DEDUP: ${fails} FAILED ❌` : '\nOBSERVE_DEDUP: ALL PASS ✅');
process.exit(fails ? 1 : 0);
