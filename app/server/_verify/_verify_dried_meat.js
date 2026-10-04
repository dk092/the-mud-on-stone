'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_dried_meat.js
// 验证「现代猎手冬储」这条链的后半段（此前只有前端能力、没有出口）：
//   1) 皮囊里没有新鲜鲜肉时，「熏肉」被拒（原料门槛）；
//   2) 备足 6 份鲜肉后开工，皮囊当场扣掉原料（肉条已上架，回不来），craft.type=dried_meat；
//   3) 托管 6h 后 tickTasks 完工，皮囊得到 2 份肉干（脱水约 3:1）；
//   4) 「吃肉干」吃到的是肉干本身（不会被错误地拿去吃鲜肉）；
//   5) 肉干在气温上远比鲜肉耐放：常温(基准 10℃)放 30 天不坏，鲜肉当天就馊。
//
// 用假时钟 + 固定随机数，使"熏 6h"可确定性复现、且杜绝熏糊干扰完工判定。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;
const REAL_RAND = Math.random;
Math.random = () => 0.99;    // > failChance(0.10) → 不触发熏糊，保证确定性完工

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

console.log('== _verify_dried_meat ==');
const DAY = 24 * 3600 * 1000;

const r = world.enterWorld({ name: '熏', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
p.task = null;   // 清除自动归家引导任务（startGoHome）
p.life.fatigue = 0;

// #28：dried_meat 现为「需被教 + 文明门禁」工艺；验证前先解锁（与「请教」入口一致）
civilization.setStage(2, 'verify', FAKE);
skills.setCraftTaught(p, 'dried_meat');

const bagMeat = () => (p.inventory || []).filter(i => i.type === 'food' && i.kind === 'meat').reduce((s, i) => s + i.portions, 0);
const bagDried = () => (p.inventory || []).filter(i => i.type === 'food' && i.kind === 'dried_meat').reduce((s, i) => s + i.portions, 0);

// ===== 1) 无鲜肉应被拒 =====
{
  p.inventory = [];
  const no = world.command(id, '熏肉');
  ok('皮囊无鲜肉时「熏肉」被拒', no && no.ok === false, JSON.stringify(no && no.error));
}

// ===== 2) 备料后开工，原料当场扣掉 =====
{
  p.inventory = [{ type: 'food', kind: 'meat', label: '兽肉', portions: 6, storedAt: FAKE }];
  const start = world.command(id, '熏肉');
  ok('备足 6 份鲜肉后「熏肉」开工成功', start && start.ok, JSON.stringify(start && start.error));
  ok('player.craft 已落建为 dried_meat', p.craft && p.craft.type === 'dried_meat');
  ok('开工即扣原料（肉条已上架）', bagMeat() === 0, 'meat=' + bagMeat());
}

// ===== 3) 托管 6h 后完工，产出肉干 =====
{
  FAKE += 6 * 3600 * 1000 + 1000;
  world.tickTasks();
  ok('完工后 player.craft 清空', p.craft === null);
  ok('产出 2 份肉干（脱水约 3:1）', bagDried() === 2, 'dried=' + bagDried());
}

// ===== 4) 行囊能看到肉干；吃肉干吃到的是肉干 =====
{
  const inv = world.command(id, '行囊');
  const invText = (inv && inv.lines || []).join(' ');
  ok('行囊文案中出现"肉干"', invText.includes('肉干'), invText.slice(0, 80));

  p.life.hunger = 20;   // 饿着才吃得下
  const eat = world.command(id, '吃肉干');
  ok('「吃肉干」成功', eat && eat.ok, JSON.stringify(eat && eat.error));
  ok('吃掉的是肉干，剩 1 份', bagDried() === 1, 'dried=' + bagDried());
}

// ===== 5) 肉干远比鲜肉耐放（常温基准气温下的对照） =====
{
  const base = 10;   // 基准气温
  const meatMs = life.spoilDurationMs('meat', base);
  const dryMs = life.spoilDurationMs('dried_meat', base);
  ok('常温下肉干保质期远长于鲜肉（≥10 倍）', dryMs >= meatMs * 10, `meat=${(meatMs / 3600000).toFixed(1)}h dry=${(dryMs / DAY).toFixed(1)}d`);
  ok('鲜肉常温放 30 天已馊', life.isFoodSpoiled('meat', FAKE, FAKE + 30 * DAY, { tempC: base }));
  ok('肉干常温放 30 天不坏', !life.isFoodSpoiled('dried_meat', FAKE, FAKE + 30 * DAY, { tempC: base }));
  // 冻窖（零下）里：肉干几乎可放满上限，足以过冬
  const frozen = life.spoilDurationMs('dried_meat', -24);
  ok('冻窖里肉干至少可放一整冬（≥120 天）', frozen >= 120 * DAY, 'frozen=' + (frozen / DAY).toFixed(0) + 'd');
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
Date.now = REAL_NOW;
Math.random = REAL_RAND;
if (fail > 0) process.exitCode = 1;
