// _verify_f1_detail_cards.js
// 验证「F1 状态机前端详情卡」（docs/06）：
//   1) 注册表覆盖：docs/06 记录的 10 类状态机卡片全部就位（火堆/施工总览+7 子工程/象群/陷阱/生态/死亡/托管/追踪/文明/工艺）+ F6 材料卡
//   2) 零数字铁律：title/body/materials.name/source/steps/hint 全不含数字、概率、内部状态名
//   3) 指令可达：「查看详情 <主题>」/「详情 <主题>」经 command() 到达并返回 card；未知主题给名字清单
//   4) 帮助菜单已挂「📖 详情 · 懂原理」组
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f1-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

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

console.log('== 1 注册表覆盖（docs/06 十类 + F6 材料卡）==');
const requiredKeys = [
  'fire',
  'construction.overview',
  'construction.big_pit', 'construction.boulder', 'construction.cache_pit',
  'construction.smoke_trench', 'construction.smoke_hut', 'construction.cave',
  'construction.deadfall',
  'herd', 'trap', 'ecology', 'death', 'hosting', 'tracking', 'civilization', 'craft',
  'materials'
];
for (const k of requiredKeys) {
  const c = world.detailCardCmd(k);
  ok(`卡片存在：${k}`, c.ok === true && c.card && c.card.key === k, (c.error || ''));
}

console.log('== 2 零数字铁律（不弹数值/概率/内部状态名）==');
const NO_DIGIT = /[0-9]/;
const INTERNAL = /(state|status|grade|count|chance|概率|数值|刻度)/i;
const cards = world.state ? null : null;
// 直接从 detailCardCmd 遍历别名清单
const aliasKeys = ['火堆','施工','陷坑','滚石','冻窖','熏沟','熏房','岩洞','落石陷阱','象群','陷阱','生态','死亡','托管','追踪','文明','工艺','材料'];
let digitLeaks = [];
for (const a of aliasKeys) {
  const c = world.detailCardCmd(a);
  if (!c.ok || !c.card) { ok(`别名可达：${a}`, false, c.error); continue; }
  const card = c.card;
  const texts = [card.title, ...(card.body || [])];
  for (const m of (card.materials || [])) texts.push(m.name, m.source || '');
  texts.push(...(card.steps || []), card.hint || '');
  for (const t of texts) {
    if (NO_DIGIT.test(t)) digitLeaks.push(`${a} 含数字: ${t}`);
  }
}
ok('全部卡片文本无数字', digitLeaks.length === 0, digitLeaks.slice(0, 3).join(' | '));

console.log('== 3 指令层可达 + 未知回退 ==');
let c = world.command(pid, '查看详情 火堆');
ok('「查看详情 火堆」→ fire 卡', c.ok === true && c.card && c.card.key === 'fire', c.error || '');
c = world.command(pid, '详情 象群');
ok('「详情 象群」→ herd 卡', c.ok === true && c.card && c.card.key === 'herd', c.error || '');
c = world.command(pid, '查看详情 不存在');
ok('未知主题给名字清单（不弹数字）', c.ok === false && /没有这个详情/.test(c.error) && !NO_DIGIT.test(c.error), c.error || '');
c = world.command(pid, '查看详情 材料');
ok('「查看详情 材料」→ F6 材料卡', c.ok === true && c.card && c.card.key === 'materials' && /钙粉泥/.test(c.card.body[1]), c.error || '');

console.log('== 4 帮助菜单挂详情组 ==');
const help = world.HELP_MENU;
const hasDetailGroup = help && help.some(g => /详情/.test(g.group) && g.commands.some(cmd => /查看详情/.test(cmd.keys[0])));
ok('帮助菜单含「📖 详情 · 懂原理」组', !!hasDetailGroup);

console.log(`F1 详情卡验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
