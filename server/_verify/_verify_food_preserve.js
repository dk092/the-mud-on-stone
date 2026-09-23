'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_food_preserve.js —— #28 食物保存（晾干 / 烤干）的契约验证
//   ① 文明门禁：stage<2 时「晾肉」「做肉干」均不可开工（认知边界：这个年月还没想到存肉）
//   ② 知识私有：stage≥2 但未被教过，仍被「先有人教」拦截（文本可传、能力不可传）
//   ③ 背阴通风：晾肉须岩洞背阴，露天被「背阴通风处才能挂肉阴干」拦截
//   ④ 完整链路：岩洞内 + 6 鲜肉 + 被教过 + stage≥2 → 开工 → 托管 12h → 产出 2 份肉干
//   ⑤ 耐放对照：肉干常温远胜鲜肉
//
// 用假时钟 + 固定随机数，使「晾 12h」可确定性复现、且杜绝失败干扰完工判定。
let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;
const REAL_RAND = Math.random;
Math.random = () => 0.99;   // > failChance(0.05) → 不触发失败，保证确定性完工

const world = require(path.join(PROJ, 'world'));
const life = require(path.join(PROJ, 'life'));
const civilization = require(path.join(PROJ, 'civilization'));
const skills = require(path.join(PROJ, 'skills'));
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_food_preserve ==');
const DAY = 24 * 3600 * 1000;

const r = world.enterWorld({ name: '藏', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
p.life.fatigue = 0;

const bagMeat = () => (p.inventory || []).filter(i => i.type === 'food' && i.kind === 'meat').reduce((s, i) => s + i.portions, 0);
const bagDried = () => (p.inventory || []).filter(i => i.type === 'food' && i.kind === 'dried_meat').reduce((s, i) => s + i.portions, 0);

// 造一个测试用的"背阴通风"岩洞（沙箱内，不依赖真实地图加载）
world.state.shelters.push({ id: 'test_cave', name: '测试岩洞', x: 1000, y: 1000, width: 50, height: 50, halfBuilt: false });
const CAVE_X = 1010, CAVE_Y = 1010;

function giveMeat(n) { p.inventory = [{ type: 'food', kind: 'meat', label: '兽肉', portions: n, storedAt: FAKE }]; }

// ===== 1) 文明门禁：即便被教过，stage=1 仍不可开工（认知边界：这个年月还没想到存肉） =====
//   注意：startCraft 先查 requireTaught 再查 eraGate，故「未被教」时返回的是「先有人教」文案；
//   这里先教过，专门隔离出 eraGate 的拦截文案。
{
  civilization.setStage(1, 'verify-reset', FAKE);
  skills.setCraftTaught(p, 'air_dry');
  skills.setCraftTaught(p, 'dried_meat');
  giveMeat(6);
  const air = world.command(id, '晾肉');
  ok('stage=1（即便被教过）：「晾肉」被文明门禁拦截', air && air.ok === false && /这个年代/.test(air.error || ''), JSON.stringify(air && air.error));
  const fire = world.command(id, '做肉干');
  ok('stage=1（即便被教过）：「做肉干」被文明门禁拦截', fire && fire.ok === false && /这个年代/.test(fire.error || ''), JSON.stringify(fire && fire.error));
  ok('stage=1：被拦截时皮囊鲜肉未动', bagMeat() === 6, 'meat=' + bagMeat());
}

// ===== 2) 知识私有：stage=2 但未受教，仍被「先有人教」拦截 =====
{
  civilization.setStage(2, 'verify', FAKE);
  // 明确清除受教记录（learnedCrafts 不含 air_dry / dried_meat）
  p.learnedCrafts = p.learnedCrafts || {};
  delete p.learnedCrafts.air_dry;
  delete p.learnedCrafts.dried_meat;
  giveMeat(6);
  const air = world.command(id, '晾肉');
  ok('stage=2 未受教：「晾肉」被「先有人教」拦截', air && air.ok === false && /先有人教/.test(air.error || ''), JSON.stringify(air && air.error));
  const fire = world.command(id, '做肉干');
  ok('stage=2 未受教：「做肉干」被「先有人教」拦截', fire && fire.ok === false && /先有人教/.test(fire.error || ''), JSON.stringify(fire && fire.error));
}

// ===== 3) 背阴通风：须岩洞，露天被拦；岩洞内可开工 =====
{
  civilization.setStage(2, 'verify', FAKE);
  skills.setCraftTaught(p, 'air_dry');
  // 露天（0,0 不在任何岩洞）
  p.x = 0; p.y = 0;
  giveMeat(6);
  const open = world.command(id, '晾肉');
  ok('露天：「晾肉」被「背阴通风」拦截', open && open.ok === false && /背阴通风/.test(open.error || ''), JSON.stringify(open && open.error));
  // 岩洞内
  p.x = CAVE_X; p.y = CAVE_Y;
  ok('测试岩洞坐标判定为洞内', world.inCave(p.x, p.y) === true);
  const cave = world.command(id, '晾肉');
  ok('岩洞背阴：「晾肉」开工成功', cave && cave.ok, JSON.stringify(cave && cave.error));
  ok('player.craft 落建为 air_dry', p.craft && p.craft.type === 'air_dry', 'type=' + (p.craft && p.craft.type));
  ok('开工即扣 6 份鲜肉（肉条已上架）', bagMeat() === 0, 'meat=' + bagMeat());
}

// ===== 4) 完整链路：托管 12h 产出 2 份肉干 =====
{
  FAKE += 12 * 3600 * 1000 + 1000;
  world.tickTasks();
  ok('完工后 player.craft 清空', p.craft === null);
  ok('产出 2 份肉干（脱水约 3:1，与火制同源）', bagDried() === 2, 'dried=' + bagDried());
}

// ===== 5) 耐放对照：肉干常温远胜鲜肉 =====
{
  const base = 10;   // 基准气温
  const meatMs = life.spoilDurationMs('meat', base);
  const dryMs = life.spoilDurationMs('dried_meat', base);
  ok('常温下肉干保质期远长于鲜肉（≥10 倍）', dryMs >= meatMs * 10, `meat=${(meatMs / 3600000).toFixed(1)}h dry=${(dryMs / DAY).toFixed(1)}d`);
  ok('鲜肉常温放 30 天已馊', life.isFoodSpoiled('meat', FAKE, FAKE + 30 * DAY, { tempC: base }));
  ok('肉干常温放 30 天不坏', !life.isFoodSpoiled('dried_meat', FAKE, FAKE + 30 * DAY, { tempC: base }));
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
Date.now = REAL_NOW;
Math.random = REAL_RAND;
if (fail > 0) process.exitCode = 1;
