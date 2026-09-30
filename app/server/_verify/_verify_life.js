'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_life.js - 24h 仿真生命体系快进验证（直接喂大 dtMs，不动玩法默认 1:1）
const life = require('../life');
const Y = life.YEAR_MS;

let fails = 0;
function ok(cond, msg) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg); fails++; }
}

console.log('== 阶段切换（stageFromAge）==');
ok(life.stageFromAge(10 * Y) === 'infant', '10 岁 → 幼年');
ok(life.stageFromAge(15 * Y) === 'youth', '15 岁 → 青年');
ok(life.stageFromAge(30 * Y) === 'adult', '30 岁 → 壮年');
ok(life.stageFromAge(60 * Y) === 'elder', '60 岁 → 老年');
ok(life.stageFromAge(life.MAX_LIFE_MS + 1) === 'dead', '超寿限 → 亡故');

console.log('== 长期弃养（非托管/洞外/无食水）→ 必死 ==');
let a = life.createLifeState({ startAgeMs: 30 * Y });
a.inShelter = false;
life.tickLife(a, 3 * 24 * 3600 * 1000, { night: false });
ok(a.wounded === true && !a.dead, '弃养 3 天 → 进入濒死窗口（不再立即判死）');
life.tickLife(a, 4 * 3600 * 1000, { night: false }); // 窗口再拖 4 小时仍无人救
ok(a.dead === true, '再拖 4 小时无人救 → 死亡（cause=' + a.deathCause + '）');
ok(['starvation', 'dehydration', 'exposure', 'exhaustion', 'illness'].includes(a.deathCause), '死因已判定：' + a.deathCause);

console.log('== 保命托管（hosted+洞内）→ 不致死 ==');
let b = life.createLifeState({ startAgeMs: 30 * Y });
b.inShelter = true;
life.tickLife(b, 3 * 24 * 3600 * 1000, { night: true, hosted: true });
ok(b.dead === false, '托管 3 天 → 活着');
ok(b.health > 50, '托管健康维持：' + b.health.toFixed(1));
ok(b.sleep > 50, '托管睡眠恢复：' + b.sleep.toFixed(1));
ok(b.hunger >= 50 && b.thirst >= 50, '托管有吃有喝（饥/渴≥50）');

// 托管保命加固：即使载入时已虚弱（老年 + 染病 + 健康见底），托管也绝不致死，且向满值回满
console.log('== 托管保命加固（虚弱载入也不致死）==');
let b2 = life.createLifeState({ startAgeMs: 60 * Y }); // 老年
b2.stage = 'elder';
b2.health = 5; b2.illness = true; b2.hunger = 0; b2.thirst = 0; b2.sleep = 0;
life.tickLife(b2, 3 * 24 * 3600 * 1000, { hosted: true });
ok(b2.dead === false, '虚弱老年托管 3 天 → 仍活着');
ok(b2.health > 90, '虚弱托管健康回满：' + b2.health.toFixed(1));
ok(b2.illness === false, '虚弱托管风寒自愈');
ok(b2.hunger >= 50 && b2.thirst >= 50, '虚弱托管有吃有喝');

console.log('== 洞穴睡眠快速恢复 ==');
let c = life.createLifeState({ startAgeMs: 30 * Y });
c.sleep = 10; c.inShelter = true;
life.tickLife(c, 8 * 3600 * 1000, { night: true });
ok(c.sleep > 80, '洞内 8 小时睡眠恢复：' + c.sleep.toFixed(1));

console.log('== 寿终（old_age）==');
let d = life.createLifeState({ startAgeMs: life.MAX_LIFE_MS + 1000 });
life.tickLife(d, 60000, { night: false });
ok(d.wounded === true && !d.dead, '超寿限先入濒死（未立即死）');
life.tickLife(d, 3 * 3600 * 1000, { night: false }); // 寿终窗口耗尽
ok(d.dead === true && d.deathCause === 'old_age', '窗口耗尽 → 寿终（' + d.deathCause + '）');

console.log('== 死亡后冻结（不再推进年龄）==');
let e = life.createLifeState({ startAgeMs: life.MAX_LIFE_MS + 1000 });
life.tickLife(e, 60000, {});
life.tickLife(e, 3 * 3600 * 1000, {}); // 窗口耗尽才真死
const ageAfter = e.ageMs;
life.tickLife(e, 60000, {});
ok(e.ageMs === ageAfter, '死亡后 ageMs 冻结：' + e.ageMs);

console.log('== describeLife 含新字段 ==');
const desc = life.describeLife(b);
ok(desc.stage && desc.sleep && desc.health && desc.overall, 'describeLife 含 stage/sleep/health/overall');
ok(life.describeLife(a).stage === '亡故', '已死亡角色 describeLife.stage=亡故');

console.log('== 简报：新成员提及阶段 / 死亡纪念 ==');
const briefNew = life.generateBriefing(life.createLifeState({ startAgeMs: 28 * Y }), { isNewMember: true, name: '燧' });
ok(/壮年|青年|老年|幼年/.test(briefNew.summary), '新成员简报含生命阶段：' + briefNew.summary);
const briefDead = life.generateBriefing(a, { name: '某人' });
ok(briefDead.title.includes('长眠'), '死亡简报标题含「长眠」');

console.log('== 时间循环：1 小时为一个生命周期 ==');
ok(life.LIFE_CYCLE_MS === 3600 * 1000, 'LIFE_CYCLE_MS = 1 小时');
{
  const g = life.createLifeState({ startAgeMs: 30 * Y });
  const h0 = g.hunger;
  life.tickLife(g, life.LIFE_CYCLE_MS, { night: false });
  // H6：饥饿消耗随季节倍率缩放（春秋 1.0 / 冬 1.3 / 夏 0.9），此处按当前季节复算预期
  const _season = life.seasonOf(Date.now());
  const _expect = life.HUNGER_PER_MIN * 60 * (life.SEASONAL_HUNGER_MUL[_season] || 1.0);
  ok(Math.abs((h0 - g.hunger) - _expect) < 1e-6,
    '1 小时周期饥饿下降 ≈ ' + _expect.toFixed(1) + '（' + _season + '，实测 ' + (h0 - g.hunger).toFixed(1) + '）');
}

console.log('== 食物规则：浆果（可食 / 解渴） ==');
{
  const g = life.createLifeState({ startAgeMs: 30 * Y });
  g.hunger = 40; g.thirst = 40;
  const r = life.applyFood(g, 'berry_juicy');
  ok(r.ok && r.poisonous === false, '多汁浆果可食');
  ok(g.hunger > 40, '浆果补饱腹：' + g.hunger.toFixed(0));
  ok(g.thirst > 40, '多汁浆果解渴：' + g.thirst.toFixed(0));
}

console.log('== 食物规则：鸟蛋（蛋白质 → 高饱腹惯性，更耐饿） ==');
{
  const g = life.createLifeState({ startAgeMs: 30 * Y });
  g.hunger = 40;
  life.applyFood(g, 'egg');
  ok(g.hunger > 70, '鸟蛋大幅补饱腹：' + g.hunger.toFixed(0));
  ok(g.satiety >= 2, '鸟蛋饱腹惯性高：' + g.satiety.toFixed(2));
  const a1 = life.createLifeState({ startAgeMs: 30 * Y }); a1.hunger = 100;
  const a2 = life.createLifeState({ startAgeMs: 30 * Y }); a2.hunger = 100;
  life.applyFood(a1, 'berry'); life.applyFood(a2, 'egg');
  life.tickLife(a1, life.LIFE_CYCLE_MS, {}); life.tickLife(a2, life.LIFE_CYCLE_MS, {});
  ok(a2.hunger > a1.hunger,
    '吃蛋比吃浆果更耐饿（1h 后 ' + a2.hunger.toFixed(1) + ' > ' + a1.hunger.toFixed(1) + '）');
}

console.log('== 食物规则：毒果（扣健康 + 致病） ==');
{
  const g = life.createLifeState({ startAgeMs: 30 * Y });
  const hp0 = g.health;
  const r = life.applyFood(g, 'berry_poison');
  ok(r.poisonous === true, '毒果标记为有毒');
  ok(g.health < hp0, '毒果扣健康：' + hp0 + ' → ' + g.health.toFixed(0));
  ok(g.illness === true, '毒果致病');
}

console.log('== 动作即时刷新（refresh 把 lastTick 推到"现在"） ==');
{
  const g = life.createLifeState({ startAgeMs: 30 * Y });
  g.lastTick = Date.now() - 90 * 60 * 1000; // 假装 90 分钟没刷新
  const before = g.lastTick;
  life.refresh(g);
  ok(g.lastTick > before, 'refresh 把 lastTick 推到"现在"（=' + (g.lastTick > before) + '）');
}

console.log(fails === 0 ? '\nALL PASS ✅' : `\n${fails} FAILED ❌`);
process.exit(fails === 0 ? 0 : 1);
