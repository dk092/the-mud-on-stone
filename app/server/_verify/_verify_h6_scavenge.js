'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-h6-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_h6_scavenge.js —— H6 拾荒捡食 + 季节代谢（README §8.1）
// 验收：
//   1) 自然死亡 carcass 出肉按 ×NATURAL_YIELD_MUL 打折（瘦/被食腐兽啄过），>0 且符合口径；
//   2) 「捡食」只对 source:'natural' 的尸体生效，对猎杀 carcass 被拒（与取肉不冲突）；
//   3) 捡食后饱腹上升、尸体剩余下降；
//   4) 冬季代谢消耗 > 夏季（注入季节断言：同等时长，冬季饱腹掉得更多）；
//   5) 玩家可见文案零裸数（铁律 1）。
const carcass = require('../carcass');
const life = require('../life');
const world = require('../world');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_h6_scavenge ==');

world.init();
const fakeSocket = { data: {}, emit() {} };
const entry = world.enterWorld(fakeSocket, { name: '石禾', role: 'member' });
const P = world.state.players.get(entry.player.id);
const pid = P.id;
P.task = null;   // 清除自动归家引导任务（startGoHome）
P.x = 300; P.y = 300;

// 1) 自然死亡 carcass 出肉打折（×0.6）
{
  const hunt = carcass.spawn({ kind: 'deer', x: 10, y: 10, source: 'hunt' });
  const nat = carcass.spawn({ kind: 'deer', x: 11, y: 10, source: 'natural' });
  const base = carcass.EDIBLE_PORTIONS.deer;           // 140
  ok('猎杀 deer 出肉 = H1 口径基准', hunt.totalPortions === base, 'got ' + hunt.totalPortions);
  ok('自然死亡 deer 出肉 = 基准 ×0.6', nat.totalPortions === Math.floor(base * carcass.NATURAL_YIELD_MUL),
    'got ' + nat.totalPortions + ' expect ' + Math.floor(base * carcass.NATURAL_YIELD_MUL));
  ok('自然死亡出肉 > 0', nat.totalPortions > 0);
  ok('自然死亡出肉 < 猎杀（瘦/被啄过）', nat.totalPortions < hunt.totalPortions);
  // 显式传 portions 的调用方不打折（落坑刺杀等）
  const trap = carcass.spawn({ kind: 'deer', x: 12, y: 10, source: 'natural', portions: 999 });
  ok('显式 portions 不被折扣', trap.totalPortions === 999, 'got ' + trap.totalPortions);
}

// 2) 「捡食」只认 natural carcass
{
  // 清场：把上面测试尸体挪远
  for (const c of carcass.list()) { c.x = 9000; c.y = 9000; }
  // 放一具猎杀 carcass 在脚边
  const h = carcass.spawn({ kind: 'deer', x: P.x, y: P.y, source: 'hunt' });
  P.life.hunger = 60;
  let r = world.command(pid, '捡食');
  ok('猎杀 carcass 不可捡食（应被拒）', r.ok === false, JSON.stringify(r.error || r.lines));
  ok('拒绝文案指向屠宰', /屠宰|放倒/.test((r.error || '')), (r.error || ''));
  // 换成自然死亡 carcass
  h.x = 9000; h.y = 9000;
  const n = carcass.spawn({ kind: 'deer', x: P.x, y: P.y, source: 'natural', portions: 50 });
  const before = P.life.hunger;
  const remainBefore = n.remaining;
  r = world.command(pid, '捡食');
  ok('自然死亡 carcass 可捡食', r.ok === true, JSON.stringify(r.error || r.lines));
  ok('捡食后饱腹上升', P.life.hunger > before, `before=${before} after=${P.life.hunger}`);
  ok('捡食后尸体剩余下降', n.remaining < remainBefore, `before=${remainBefore} after=${n.remaining}`);
  // 文案零裸数
  const text = (r.lines || []).join(' ');
  ok('捡食文案零裸数（无阿拉伯数字）', !/\d/.test(text), ':: ' + text);
}

// 3) 冬季代谢消耗 > 夏季（注入季节）
{
  const HOUR = 3600 * 1000;
  const winter = life.createLifeState();
  winter.hunger = 100; winter.inShelter = false;
  const summer = life.createLifeState();
  summer.hunger = 100; summer.inShelter = false;
  const Jan = new Date(2026, 0, 15, 12).getTime();   // 冬
  const Jul = new Date(2026, 6, 15, 12).getTime();   // 夏
  life.tickLife(winter, HOUR, { night: false, inShelter: false, now: Jan });
  life.tickLife(summer, HOUR, { night: false, inShelter: false, now: Jul });
  const winterDrop = 100 - winter.hunger;
  const summerDrop = 100 - summer.hunger;
  ok('冬季饱腹下降 > 夏季', winterDrop > summerDrop,
    `winter=${winterDrop.toFixed(2)} summer=${summerDrop.toFixed(2)}`);
  // 倍率复算：冬 ×1.3 / 夏 ×0.9 → 比值 ≈ 1.3/0.9
  const ratio = winterDrop / summerDrop;
  ok('冬/夏消耗比 ≈ 1.3/0.9', Math.abs(ratio - (1.3 / 0.9)) < 0.05, 'ratio=' + ratio.toFixed(3));
  // 春秋基线 = 1.0
  const spring = life.createLifeState(); spring.hunger = 100; spring.inShelter = false;
  const Mar = new Date(2026, 2, 15, 12).getTime();
  life.tickLife(spring, HOUR, { night: false, inShelter: false, now: Mar });
  const springDrop = 100 - spring.hunger;
  ok('春季消耗介于夏冬之间', springDrop > summerDrop && springDrop < winterDrop,
    `spring=${springDrop.toFixed(2)}`);
}

// 4) 冬季口渴更省（×0.8）
{
  const HOUR = 3600 * 1000;
  const w = life.createLifeState(); w.thirst = 100; w.inShelter = false;
  const s = life.createLifeState(); s.thirst = 100; s.inShelter = false;
  life.tickLife(w, HOUR, { night: false, inShelter: false, now: new Date(2026,0,15).getTime() });
  life.tickLife(s, HOUR, { night: false, inShelter: false, now: new Date(2026,6,15).getTime() });
  ok('冬季口渴下降 < 夏季（冷天不渴）', (100 - w.thirst) < (100 - s.thirst),
    `w=${(100-w.thirst).toFixed(2)} s=${(100-s.thirst).toFixed(2)}`);
}

console.log(`\n== _verify_h6_scavenge: ${pass} pass, ${fail} fail ==`);
process.exit(fail ? 1 : 0);
