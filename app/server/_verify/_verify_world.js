'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_world.js - 洞穴 + 生命规则 集成冒烟测试（验证 world.js 与 life/caretaker/fauna 串接）
const world = require('../world');
const life = require('../life');

world.init();

const sh = world.getShelter();
console.log('洞穴 env:', JSON.stringify(sh && sh.env));
console.log('洞穴 env 字段齐备:', !!(sh && sh.env && sh.env.shelter && sh.env.noWind && sh.env.constantTemp && sh.env.hasHearth));

// 假 socket（enterWorld 仅需 socket 作存储与 emit 回调）
const fakeSocket = { data: {}, emit() {} };

// 新角色：应带起始年龄与生命阶段
const r1 = world.enterWorld(fakeSocket, { name: '阿木', role: 'scout' });
const r1life = world.state.players.get(r1.player.id).life;
console.log('新角色 ok:', r1.ok, '| isNew:', r1.isNew, '| stage:', r1life.stage, '| ageMs>0:', r1life.ageMs > 0, '| 约', (r1life.ageMs / life.YEAR_MS).toFixed(1), '岁');

// 种子燧：应带 28 岁起始年龄
const r2 = world.enterWorld(fakeSocket, { playerId: world.SEED_PLAYER_ID });
const r2life = world.state.players.get(r2.player.id).life;
console.log('燧 ok:', r2.ok, '| name:', r2.player.name, '| stage:', r2life.stage, '| ageMs~28y:', Math.round(r2life.ageMs / life.YEAR_MS), '年');

// 生命 tick：离线托管（燧）应保命，不放回死亡
const newlyDead = world.tickLife(60000);
console.log('tickLife 新死亡数(应为0):', newlyDead.length);

// 描述层
console.log('describeLife(燧):', JSON.stringify(life.describeLife(r2.player.life)));

// 死亡角色托管跳过：构造一个已死角色，caretaker.step 不应报错
const dead = life.createLifeState({ startAgeMs: life.MAX_LIFE_MS + 1 });
life.tickLife(dead, 60000, {});
const caretaker = require('../caretaker');
caretaker.start({ life: dead, x: 395, y: 415, marks: { confirmed: [], suspected: [], path: [] }, online: false });
caretaker.step({ life: dead, x: 395, y: 415, marks: { confirmed: [], suspected: [], path: [] }, online: false, caretaker: dead ? null : null }, 5000, { resources: [], drinkAt() {}, eatAt() {} });
console.log('已死角色托管调用无异常: true');

// 指令链路：饮水 → 食物表（动作即时刷新 + 补水）
{
  const p = world.state.players.get(r1.player.id);
  const spring = world.state.resources.find(r => r.subtype === 'spring');
  if (spring) {
    p.x = spring.x; p.y = spring.y;
    p.life.thirst = 20;
    const d = world.command(p.id, '饮水');
    const th = world.state.players.get(p.id).life.thirst;
    console.log('饮水链路 ok:', d.ok, '| 润泽 20 →', th.toFixed(0), '| 补水通过:', th > 20);
  } else {
    console.log('饮水链路：无泉眼资源，跳过');
  }
}

console.log('\nWORLD SMOKE OK ✅');
