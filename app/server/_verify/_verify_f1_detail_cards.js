// _verify_f1_detail_cards.js
// 验证「F1 状态机前端详情卡」（docs/06）：
//   1) 注册表覆盖：docs/06 记录的状态机卡片全部就位（火堆/施工总览+七子工程/象群/陷阱/生态/
//      死亡/生命阶段/托管/追踪/文明/工艺）+ F6 材料卡 + G1 抹墙卡
//   2) 别名闭环：ALIAS 表每一条都能解析到它该指向的卡
//   3) 结构完整：每张卡至少有 body；带 materials 的卡每条材料都有 name 和 source
//   4) 零数字铁律：title/body/materials.name/source/steps/hint 全不含阿拉伯数字
//   5) 指令可达：「查看详情 <主题>」/「详情 <主题>」到达并返回 card；未知主题给名字清单
//   6) 帮助菜单已挂「📖 详情 · 懂原理」组
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f1-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const detailCards = require('../detailCards');
const world = require('../world');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

const r = world.enterWorld({ name: '匠', role: 'member' });
const pid = r.player.id;
const p = world.state.players.get(pid);
p.online = true;

const NO_DIGIT = /[0-9]/;

console.log('== 1 注册表覆盖（docs/06 全部主题 + F6 材料卡 + G1 抹墙卡）==');
const requiredKeys = [
  'fire',
  'construction.overview',
  'construction.big_pit', 'construction.boulder', 'construction.cache_pit',
  'construction.smoke_trench', 'construction.smoke_hut', 'construction.cave',
  'construction.deadfall',
  'herd', 'trap', 'ecology', 'death', 'life', 'hosting', 'tracking', 'civilization', 'craft',
  'materials', 'plaster'
];
for (const k of requiredKeys) {
  const c = world.detailCardCmd(k);
  ok(`卡片存在：${k}`, c.ok === true && c.card && c.card.key === k, (c.error || ''));
}

console.log('== 2 别名闭环（ALIAS 每条都解析到目标卡）==');
let aliasBad = [];
for (const [alias, target] of Object.entries(detailCards.ALIAS)) {
  const card = detailCards.detailCard(alias);
  if (!card || card.key !== target) aliasBad.push(`${alias}→${target}（实得 ${card && card.key}）`);
}
ok('全部别名可解析到目标卡', aliasBad.length === 0, aliasBad.slice(0, 5).join(' | '));

console.log('== 3 结构完整（每张卡有 body；材料有 name+source）==');
let bodyBad = [], matBad = [];
for (const [k, card] of Object.entries(detailCards.CARDS)) {
  if (!Array.isArray(card.body) || card.body.length === 0 || !String(card.body[0] || '').trim()) bodyBad.push(k);
  for (const m of (card.materials || [])) {
    if (!m || !String(m.name || '').trim() || !String(m.source || '').trim()) matBad.push(k + '::' + JSON.stringify(m));
  }
}
ok('每张卡都有非空 body', bodyBad.length === 0, bodyBad.join('、'));
ok('每条材料都有 name 和 source', matBad.length === 0, matBad.slice(0, 5).join(' | '));

console.log('== 4 零数字铁律（遍历全部卡的全部玩家可见字段）==');
let digitLeaks = [];
for (const [k, card] of Object.entries(detailCards.CARDS)) {
  const texts = [card.title, ...(card.body || [])];
  for (const m of (card.materials || [])) texts.push(m.name, m.source || '');
  texts.push(...(card.steps || []), card.hint || '');
  for (const t of texts) if (NO_DIGIT.test(String(t))) digitLeaks.push(`${k}: ${t}`);
}
ok('全部卡片文本无阿拉伯数字', digitLeaks.length === 0, digitLeaks.slice(0, 3).join(' | '));

console.log('== 5 指令层可达 + 未知回退 ==');
let c = world.command(pid, '查看详情 火堆');
ok('「查看详情 火堆」→ fire 卡', c.ok === true && c.card && c.card.key === 'fire', c.error || '');
c = world.command(pid, '详情 象群');
ok('「详情 象群」→ herd 卡', c.ok === true && c.card && c.card.key === 'herd', c.error || '');
c = world.command(pid, '详情 生命阶段');
ok('「详情 生命阶段」→ life 卡', c.ok === true && c.card && c.card.key === 'life', c.error || '');
c = world.command(pid, '查看详情 不存在');
ok('未知主题给名字清单（不弹数字）', c.ok === false && /没有这个详情/.test(c.error) && !NO_DIGIT.test(c.error), c.error || '');
ok('未知清单里能看到若干张卡名', c.ok === false && /、/.test(c.error), c.error || '');
c = world.command(pid, '查看详情 材料');
ok('「查看详情 材料」→ F6 材料卡', c.ok === true && c.card && c.card.key === 'materials' && /钙粉泥/.test(c.card.body[1]), c.error || '');

console.log('== 6 帮助菜单挂详情组 ==');
const help = world.HELP_MENU;
const hasDetailGroup = help && help.some(g => /详情/.test(g.group) && g.commands.some(cmd => /查看详情/.test(cmd.keys[0])));
ok('帮助菜单含「📖 详情 · 懂原理」组', !!hasDetailGroup);

console.log(`F1 详情卡验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
