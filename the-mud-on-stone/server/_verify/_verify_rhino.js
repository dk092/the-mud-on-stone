'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_rhino.js - 披毛犀：无危险记忆（落坑不记、不避），与有记忆的猛犸形成陷阱对照
const world = require('../world');   // 触发 init（含 fauna 从地图加载，现已含披毛犀群）
const fauna = require('../fauna');   // 同一缓存实例，可直接调内部函数
world.init();

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

const rhino = fauna.state.herds.find(h => h.kind === 'rhino');
const mammoth = fauna.state.herds.find(h => h.kind === 'mammoth');
assert(!!rhino, '地图加载出披毛犀群');
assert(!!mammoth, '地图加载出猛犸群（对照）');

console.log('== 1. 披毛犀 recordDanger 是空操作（不记危险）==');
{
  const before = (rhino.memory.dangers || []).length;
  fauna.recordDanger(rhino, rhino.x + 5, rhino.y + 5, Date.now());
  assert((rhino.memory.dangers || []).length === before, '披毛犀落坑后危险记忆不增长');
}

console.log('== 2. 披毛犀 dangerActive 永远 false ==');
{
  const dg = { x: rhino.x, y: rhino.y, weight: 5, lastSeenAt: Date.now(), permanent: false };
  rhino.memory.dangers = [dg];   // 即便硬塞一个，也不应"活跃"
  assert(fauna.dangerActive(rhino, dg, Date.now() + 3 * 24 * 3600 * 1000) === false, '披毛犀危险点永不活跃');
  assert(fauna.dangerRefusal(rhino, { x: rhino.x + 1, y: rhino.y + 1 }, Date.now()) === null,
         '披毛犀绝不"拒绝前进"（不绕行旧坑）');
  rhino.memory.dangers = [];
}

console.log('== 3. 落坑按体型半径判定：大型兽（披毛犀/猛犸）够得着，小兽（鹿）够不着 ==');
{
  const mk = (kind, x, y) => ({ kind, id: 'h_' + kind, name: '试群', x, y });
  const pitAt = (x, y) => ({ name: '猎象陷坑', x, y });

  // ① 直接踩在坑口上 → 大型兽一律 direct
  const hit = fauna.checkPitCollisions(mk('rhino', 500, 500), [pitAt(500, 500)], 3);
  assert(hit.length === 1 && hit[0].impact === 'direct', '披毛犀踩在坑口 → 直接落坑（direct）');

  // ② 坑口外沿 13px：大型兽半径(8) 够得着、小兽半径(5) 够不着
  const EDGE = 13;
  const rHit = fauna.checkPitCollisions(mk('rhino', 500, 500), [pitAt(500 + EDGE, 500)], 3);
  assert(rHit.length === 1 && rHit[0].impact === 'glancing', '13px 外沿：披毛犀按大型兽半径够得着（glancing）');
  const dHit = fauna.checkPitCollisions(mk('deer', 500, 500), [pitAt(500 + EDGE, 500)], 3);
  assert(dHit.length === 0, '同一距离：鹿按小兽半径够不着（体型门控生效）');
  const mHit = fauna.checkPitCollisions(mk('mammoth', 500, 500), [pitAt(500 + EDGE, 500)], 3);
  assert(mHit.length === 1 && mHit[0].impact === 'glancing', '对照：猛犸同样是大型兽（legacy 行为未被披毛犀改坏）');
}

console.log('== 4. 披毛犀落坑：trapFromHerd 生成 victim，但不记记忆 ==');
{
  const before = (rhino.memory.dangers || []).length;
  const v = fauna.trapFromHerd(rhino, { id: 'pit_rhino', name: '猎象陷坑', x: rhino.x, y: rhino.y, ownerId: 'o', ownerName: '辰' }, 'direct');
  assert(v && v.kind === 'rhino', '被困个体 kind=rhino');
  assert(v.description && /犀/.test(v.description), '披毛犀被困描述就位');
  assert((rhino.memory.dangers || []).length === before, '落坑后仍不记危险（对照：猛犸会记）');
}

console.log('== 5. 对照：猛犸 recordDanger 真的记，且两天内活跃 ==');
{
  fauna.recordDanger(mammoth, mammoth.x + 5, mammoth.y + 5, Date.now());
  assert((mammoth.memory.dangers || []).length >= 1, '猛犸落坑后记录危险点');
  const dg = mammoth.memory.dangers[mammoth.memory.dangers.length - 1];
  assert(fauna.dangerActive(mammoth, dg, Date.now() + 1 * 24 * 3600 * 1000) === true, '猛犸危险点两天内活跃');
}

console.log(fail === 0 ? 'RESULT: ALL OK' : ('FAIL count = ' + fail));
process.exitCode = fail === 0 ? 0 : 1;
