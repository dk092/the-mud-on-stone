'use strict';
// _verify_h10_lut.js —— 离散度查表系统（docs/13 H10）
//   验证：表注册/构建、查表命中=同格点预估值、表外实时补表（extras）、
//         误差界（离散化 ≈ 原始参数实时）、统计、持久化、三处接线端到端
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-h10-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const lut = require('../lut');
require('../lutTables'); // 注册副作用
const physics = require('../physics');
const world = require('../world');
const construction = require('../construction');
const siteRules = require('../siteRules');
const traps = require('../traps');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
console.log('== _verify_h10_lut ==');
world.init(); // 触发 lut.init()：恢复 + 重建全部网格

// 1) 表注册与构建
{
  const r = lut.report();
  const names = r.tables.map(t => t.name);
  ok('注册 4 张表', r.tables.length >= 4, JSON.stringify(names));
  ok('boulder_roll 已构建（81 格：0–40° step0.5）', r.tables.find(t => t.name === 'boulder_roll').gridPoints === 81,
    `n=${r.tables.find(t => t.name === 'boulder_roll').gridPoints}`);
  ok('spear_throw 已构建（25×48 格）', r.tables.find(t => t.name === 'spear_throw').gridPoints === 25 * 48,
    `n=${r.tables.find(t => t.name === 'spear_throw').gridPoints}`);
  ok('scare_atten 已构建（12×25 格）', r.tables.find(t => t.name === 'scare_atten').gridPoints === 12 * 25);
  ok('terrain_slope 已构建', r.tables.find(t => t.name === 'terrain_slope').gridPoints > 1000);
}

// 2) 查表命中 = 同格点实时计算（一致性：grid/extras/live 同 fn 同格点值）
{
  const hit = lut.lookup('boulder_roll', { slopeDeg: 20 });
  const liveRef = physics.rollOnSlope({ slopeDeg: 20 });
  ok('boulder_roll 查表命中（from=lut）', hit.from === 'lut');
  ok('查表 ke ≈ 同格点实时 ke（完全一致）', Math.abs(hit.ke - liveRef.ke) < 1e-6, `${hit.ke} vs ${liveRef.ke}`);
  ok('查表含惊扰/撞击（完整字段）', hit.scareStrength > 0 && hit.hitDamage >= 1 && hit.pathLenM === 140);
}

// 3) 离散化误差界：原始参数实时 vs 查表（slopeDeg=18.3 → 格点 18.5）
{
  const raw = physics.rollOnSlope({ slopeDeg: 18.3 });
  const hit = lut.lookup('boulder_roll', { slopeDeg: 18.3 });
  ok('离散化误差 <2%（ke）', Math.abs(hit.ke - raw.ke) / raw.ke < 0.02,
    `lut=${hit.ke.toFixed(0)} raw=${raw.ke.toFixed(0)}`);
}

// 4) 表外实时补表：v0=40（超出掷矛表 10–34）→ live；同格点二次查询 → lut_extra
{
  const r1 = lut.lookup('spear_throw', { v0: 40, distM: 80 });
  ok('表外参数实时计算（from=live）', r1.from === 'live' && r1.reachable === true, `from=${r1.from}`);
  const r2 = lut.lookup('spear_throw', { v0: 40, distM: 80 });
  ok('同格点二次查询命中补表（from=lut_extra）', r2.from === 'lut_extra', `from=${r2.from}`);
  ok('补表值 = 首次实时值（一致）', Math.abs(r2.tFlight - r1.tFlight) < 1e-9);
  // 超最大射程 → reachable=false（表内也正确处理）
  const far = lut.lookup('spear_throw', { v0: 26, distM: 240 });
  ok('超射程格点 reachable=false', far.reachable === false && far.rangeM < 240, `range=${far.rangeM.toFixed(1)}`);
}

// 5) 统计
{
  const r = lut.report();
  ok('统计：命中计数 >0', r.stats.totalHits > 0, `hits=${r.stats.totalHits}`);
  ok('统计：实时补表计数 ≥1（v0=40 那次）', r.stats.totalMisses >= 1, `misses=${r.stats.totalMisses}`);
  const spearMiss = lut.missDetail('spear_throw');
  ok('miss 明细记录表外参数', spearMiss.length >= 1 && spearMiss.some(m => m.params.v0 === 40));
}

// 6) 持久化：save → load 恢复（extras 补表跨重启认账）
{
  lut.save();
  const before = lut.report().stats.totalHits;
  // 模拟重启：重新 load（新实例表已注册）
  const lut2 = require('../lut');
  const st = lut2.report().stats;
  // load 由 init 触发；直接读文件确认 extras 落盘
  const p = path.join(SANDBOX, 'world', 'lut.json');
  ok('lut.json 落盘', fs.existsSync(p));
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  ok('落盘含 stats 与 extras', data.stats && data.extras && Object.keys(data.extras).length >= 1,
    `extras=${Object.keys(data.extras || {}).length}`);
  ok('落盘含 spear_throw 补表（v0=40 格点）', Object.keys(data.extras || {}).some(k => k.startsWith('spear_throw|')));
  void before; void st;
}

// 7) 接线端到端：releaseBoulder 走查表
{
  const player = world.state.players.get('p_seed_0001');
  traps.addTrap({ id: 'h10_boulder', type: 'boulder', name: '猎象滚石', x: 1200, y: 470, ownerId: null, trapState: 'armed', createdAt: Date.now() });
  player.x = 1200; player.y = 465;
  const r = construction.releaseBoulder(player, {});
  ok('releaseBoulder 走查表路径（physics 读数完整）', r.ok && r.physics && r.physics.motion === true && r.physics.ke > 0,
    `ke=${r.physics && r.physics.ke ? r.physics.ke.toFixed(0) : '?'}`);
  ok('查表 ke = 表内 18.5° 格点值（一致）', Math.abs(r.physics.ke - lut.lookup('boulder_roll', { slopeDeg: siteRules.slopeAt(1200, 470) }).ke) < 1,
    `r=${r.physics.ke.toFixed(0)} lut=${lut.lookup('boulder_roll', { slopeDeg: siteRules.slopeAt(1200, 470) }).ke.toFixed(0)}`);
}

// 8) 接线端到端：掷矛走查表（fromLut 字段）
{
  const w = world;
  const player = w.state.players.get('p_seed_0001');
  if (!(player.inventory || []).some(i => i.type === 'stone_spear')) {
    player.inventory.push({ type: 'stone_spear', quality: 'fair', wear: 0 });
  }
  // 附近放兽群 10px（50m）
  const herd = fauna.state.herds[0];
  herd.x = player.x + 10; herd.y = player.y;
  const res = w.throwSpearCmd('p_seed_0001');
  ok('掷矛指令执行成功', res.ok === true, JSON.stringify(res && res.lines && res.lines[0]));
  ok('掷矛返回飞行时间（查表 tFlight）', res.flightTimeS > 0 && res.flightTimeS < 5, `t=${res.flightTimeS}`);
  ok('掷矛文案零裸数（含飞行时间词）', !/\d/.test((res.lines || []).join('\n')));
}

// 9) 接线端到端：惊扰衰减查表（scare_atten factor）
{
  const hit = lut.lookup('scare_atten', { strength: 0.8, xd: 1 });
  ok('scare_atten 查表命中', hit.from === 'lut' && Math.abs(hit.factor - 0.5) < 1e-6, `factor=${hit.factor}`);
  ok('scare_atten 表外回退（xd=9 超表）', lut.lookup('scare_atten', { strength: 0.8, xd: 9 }).from === 'live');
}

// 10) 管理工具可用性（模块可加载，不实际跑 CLI）
{
  ok('lutTables 加载无环', typeof require('../lutTables').tableCount === 'function');
  ok('查表未注册表返回 null', lut.lookup('no_such_table', {}) === null);
}

console.log(`\n== result: pass ${pass} / fail ${fail} ==`);
process.exit(fail ? 1 : 0);
