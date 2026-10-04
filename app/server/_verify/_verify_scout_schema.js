'use strict';
// _verify_scout_schema.js —— Phase 1：侦察图层 schema 钉住（契约 docs/53-ai-phase0-契约1）
//   五节：① 最小字段集 · ② 三层隔离（永不外发清单）· ③ 版本规则 · ④ 档位词（无裸数）· ⑤ 与观察层同源
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'scout_'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch (e) {} });

const world = require('../world');
const scoutView = require('../scout-view');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

const e = world.enterWorld({ data: {}, emit() {} }, { name: '视甲', role: 'member' });
const pid = e.player.id;
const p = world.state.players.get(pid);
p.task = null; // 清归家引导任务（同 P0 分诊 C 类口径）

console.log('== 1. 最小字段集（契约 v0.1）==');
{
  const s = world.scoutView(pid);
  ok('返回 schema=scout.v0.1', s.schema === 'scout.v0.1', s.schema);
  ok('world 块含 stage/tick/season/dayPhase', s.world && s.world.stage === 'stone_age' && typeof s.world.tick === 'number' && typeof s.world.season === 'string' && typeof s.world.dayPhase === 'string');
  ok('self 块含 zone/五档位/inventory/task/skills',
    s.self && s.self.zone && ['healthBand','staminaBand','warmthBand','hungerBand','thirstBand'].every(k => typeof s.self[k] === 'string') &&
    Array.isArray(s.self.inventory) && ('task' in s.self) && Array.isArray(s.self.skills));
  ok('group 块含 memberCount', s.group && typeof s.group.memberCount === 'number');
  ok('nearby 是数组（可为空）', Array.isArray(s.nearby));
  ok('observations 是数组', Array.isArray(s.observations));
}

console.log('== 2. 三层隔离：永不外发清单 ==');
{
  const s = JSON.stringify(world.scoutView(pid));
  const leaks = [];
  if (/"[xy]":\s*\d{1,4}/.test(s)) leaks.push('精确坐标');
  if (/hunger["']?\s*[:=]\s*\d|fatigue["']?\s*[:=]\s*\d|health["']?\s*[:=]\s*\d/.test(s) && !/healthBand/.test(s)) leaks.push('数值 life');
  if (/permits?["']?\s*[:=]/.test(s)) leaks.push('permits');
  if (/weight|axon|neuron|dendrite/i.test(s)) leaks.push('神经元');
  if (/behavior.?log/i.test(s)) leaks.push('行为日志原文');
  ok('输出不含：精确坐标/数值life/permits/神经元/行为日志', leaks.length === 0, leaks.join('、'));
  ok('self 只给 zone（区域名）不给 x/y', world.scoutView(pid).self.x === undefined && world.scoutView(pid).self.y === undefined);
}

console.log('== 3. 版本规则 ==');
{
  const okS = world.scoutView(pid, { acceptSchema: 'scout.v0.1' });
  ok('acceptSchema 匹配 → 正常返回', okS.schema === 'scout.v0.1');
  const bad = world.scoutView(pid, { acceptSchema: 'scout.v0.99' });
  ok('acceptSchema 不匹配 → schema_mismatch + current',
    bad.ok === false && bad.error === 'schema_mismatch' && bad.current === 'scout.v0.1', JSON.stringify(bad));
  const noP = world.scoutView('ghost_id');
  ok('不存在玩家 → no_such_player', noP.ok === false && noP.error === 'no_such_player');
}

console.log('== 4. 档位词（无裸数）==');
{
  const s = world.scoutView(pid);
  const okBands = ['high','medium','low','critical','exhausted','safe','chilly','cold','freezing','full','normal','hungry','starving','hydrated','ok','thirsty','parched'];
  const self = s.self;
  ok('healthBand/staminaBand 是枚举', okBands.includes(self.healthBand) && okBands.includes(self.staminaBand));
  ok('warmthBand/hungerBand/thirstBand 是枚举', okBands.includes(self.warmthBand) && okBands.includes(self.hungerBand) && okBands.includes(self.thirstBand));
  ok('world.tick 是时间戳（非世界变量泄漏）', Number.isInteger(s.world.tick));
}

console.log('== 5. 与观察层同源（zone 与玩家实际位置一致）==');
{
  p.y = 400; // 南境河谷林地
  const s = world.scoutView(pid);
  ok('zone 与 regionName(player.y) 一致', s.self.zone === '南境河谷林地', s.self.zone);
  p.y = 100; // 北境冻土高原
  ok('换区域后 zone 跟着变', world.scoutView(pid).self.zone === '北境冻土高原', world.scoutView(pid).self.zone);
  p.y = 250; // 中部荒原过渡带
  ok('再换区域仍一致', world.scoutView(pid).self.zone === '中部荒原过渡带');
}

console.log('== 6. 契约文件与实现一致（schema 常量）==');
{
  const doc = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', '53-ai-phase0-契约1-侦察图层schema.md'), 'utf8');
  ok('文档声明 scout.v0.1', /scout\.v0\.1/.test(doc));
  ok('实现 CURRENT_SCHEMA = scout.v0.1', scoutView.CURRENT_SCHEMA === 'scout.v0.1');
}

console.log(fails ? `\nSCOUT: ${fails} FAILED ❌` : '\nSCOUT: ALL PASS ✅');
process.exit(fails ? 1 : 0);
