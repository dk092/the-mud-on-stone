// _verify_f6_nodes.js
// 验证「F6 增强材料·地图资源节点」（docs/10/02 §六 落码口径 + docs/08 §一/§二）：
//   1) 贝壳岸：沿主河程序化补点（shell_bank ≥6 处，y≈riverY，取之不尽、无归属、世界共享）
//   2) 草甸：河滩草甸（bush 子类，草年年生，≥8 处含「河滩草甸」）
//   3) 黏土滩：沿用缓坡黏土地（clay_slope ≥10 处，程序化）
//   4) 拾贝判定优先贝滩：站在贝滩 30m 内成功（shell+2）；远处产出 0
//   5) 冬季门：贝滩冰面摸不到（winter 失败分支）
//   6) 铁律 1：拾贝/割草/取土/磨粉/和泥三档文案零裸阿拉伯数字
//   7) 指令层：经 command() 在贝滩/草甸可达
//   8) 知识中心图鉴：publicMaterials 含贝/草筋/黏土通用来源
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f6n-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');
world.init();
fauna.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

// 假时钟：默认秋（非冬）；冬季切成 1 月
let FAKE = Date.UTC(2026, 8, 24);
const REAL_NOW = Date.now;
Date.now = () => FAKE;

const r = world.enterWorld({ name: '匠', role: 'member' });
const pid = r.player.id;
const p = world.state.players.get(pid);
p.online = true;

const res = world.state.resources;
const center = rr => ({ x: rr.x + (rr.width || 16) / 2, y: rr.y + (rr.height || 16) / 2 });
const banks = res.filter(rr => rr.subtype === 'shell_bank');
const meadows = res.filter(rr => rr.subtype === 'bush' && /草甸/.test(rr.name || ''));
const clays = res.filter(rr => rr.subtype === 'clay_slope');

console.log('== 1 贝壳岸/草甸/黏土滩节点 ==');
ok('贝壳岸 ≥6 处', banks.length >= 6, '贝壳岸=' + banks.length);
ok('贝滩沿主河（y≈riverY±40）', banks.every(b => Math.abs(b.y - (1240 + 45 * Math.sin(b.x / 180))) <= 40));
ok('贝滩取之不尽（infinite）', banks.every(b => b.infinite === true));
ok('贝滩无归属（无 owner 字段）', banks.every(b => !('owner' in b)));
ok('河滩草甸 ≥8 处（bush 子类）', meadows.length >= 8, '草甸=' + meadows.length);
ok('缓坡黏土滩 ≥10 处（沿用 clay_slope）', clays.length >= 10, '黏土=' + clays.length);

console.log('== 2 拾贝判定优先贝滩 ==');
const bp = center(banks[0]);
p.materials = { shell: 0 };
p.x = Math.round(bp.x); p.y = Math.round(bp.y);
let rr1 = world.pickShell(pid);
ok('贝滩 30m 内拾贝成功 shell+2', rr1.ok === true && p.materials.shell === 2, 'shell=' + p.materials.shell);

console.log('== 3 越界产出 0 ==');
p.materials = { shell: 0 };
p.x = 60; p.y = 60;   // 北境空地
rr1 = world.pickShell(pid);
ok('离水/贝滩太远摸不到贝（产出 0）', rr1.ok === false && (p.materials.shell || 0) === 0);

console.log('== 4 冬季门（贝滩） ==');
FAKE = Date.UTC(2026, 0, 15);
p.x = Math.round(bp.x); p.y = Math.round(bp.y);
rr1 = world.pickShell(pid);
ok('冬季水面结冰摸不到贝', rr1.ok === false && /冻/.test(rr1.error));
FAKE = Date.UTC(2026, 8, 24);

console.log('== 5 铁律 1：面向玩家文案零裸阿拉伯数字 ==');
const digits = /[0-9]/;
const texts = [];
p.x = Math.round(bp.x); p.y = Math.round(bp.y);
p.materials = { shell: 0 };
texts.push(world.pickShell(pid).lines.join(''));
const mp = center(meadows[0]);
p.x = Math.round(mp.x); p.y = Math.round(mp.y);
p.materials = { fiber: 0 };
texts.push(world.cutFiber(pid).lines.join(''));
p.x = Math.round(center(clays[0]).x); p.y = Math.round(center(clays[0]).y);
p.materials = { clay: 0 };
texts.push(world.pickClay(pid).lines.join(''));
p.x = Math.round(bp.x); p.y = Math.round(bp.y);
p.materials = { shell: 2, lime: 0 };
texts.push(world.grindLime(pid).lines.join(''));
const springPt = res.filter(rr => rr.subtype === 'spring').map(center)[0];
p.x = Math.round(springPt.x); p.y = Math.round(springPt.y);
p.materials = { clay: 1, lime: 1, mortar: 0 };
texts.push(world.mixMortar(pid, 'lime').lines.join(''));
ok('拾贝/割草/取土/磨粉/和泥文案无裸数字', texts.every(t => !digits.test(t)), texts.filter(t => digits.test(t)).join('|'));

console.log('== 6 指令层接线（贝滩/草甸） ==');
p.materials = { shell: 0 };
p.x = Math.round(bp.x); p.y = Math.round(bp.y);
let c = world.command(pid, '拾贝');
ok('「拾贝」经 command() 在贝滩可达', c.ok === true && p.materials.shell === 2);
p.materials = { fiber: 0 };
p.x = Math.round(mp.x); p.y = Math.round(mp.y);
c = world.command(pid, '割草筋');
ok('「割草筋」经 command() 在草甸可达', c.ok === true && p.materials.fiber === 2);

console.log('== 7 知识中心图鉴含增强材料来源 ==');
const wshop = require('../workshop');
if (wshop.publicMaterials && typeof wshop.publicMaterials === 'function') {
  const mat = wshop.publicMaterials();
  const names = (mat.materials || []).map(m => m.name);
  ok('图鉴含贝', names.some(n => /贝/.test(n)), names.join('、'));
  ok('图鉴含草筋', names.some(n => /草筋/.test(n)), names.join('、'));
  ok('图鉴含黏土', names.some(n => /黏土/.test(n)), names.join('、'));
  const shellEntry = (mat.materials || []).find(m => /贝/.test(m.name));
  ok('贝来源指向河滩（拾贝）', !!shellEntry && (shellEntry.sources || []).some(s => /河|滩|拾贝/.test(s)), JSON.stringify(shellEntry));
} else {
  ok('workshop.publicMaterials 可用', false, '不可用');
}

Date.now = REAL_NOW;
console.log(`F6 增强材料节点验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
