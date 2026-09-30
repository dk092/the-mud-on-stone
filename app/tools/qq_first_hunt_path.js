#!/usr/bin/env node
'use strict';
// qq_first_hunt_path.js —— QQ 阶段取证：一个新手能不能自己走到"第一次得手"
// ============================================================================
// 用途（QQ-2）：
//   把「第一次登录 → 第一次狩猎猛犸象」这条弧上**最前面的一段**逐拍跑一遍，
//   看每一步的前置到底能不能在前一步拿到，卡在哪一拍。
//
//   取证两条链：
//     链一（最小得手链）：捡卵石/敲燧石/削木柄 → 制作石斧 → 搜索(收着) → 搓皮绳 → 制作石矛
//     链二（引导末步的皮囊）：打制皮囊（water_skin）需要 raw_hide + rope，raw_hide 从哪来
//
// 用法：node tools/qq_first_hunt_path.js
//   ⚠️ 本脚本会在沙箱里建角色、跑采集与工艺，**只建临时 MUD_DATA_DIR**，不碰真实数据。
// ============================================================================

const os = require('os');
const fs = require('fs');
const path = require('path');

if (!process.env.MUD_DATA_DIR) {
  process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mud_qq_path_'));
}

const world = require('../server/world');

function pad(s, n) { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); }

world.init();

const rEnter = world.enterWorld({ emit() {} }, { name: '取证', role: 'member' });
if (!rEnter || !rEnter.ok) {
  console.log('进不去世界：' + JSON.stringify(rEnter));
  process.exit(1);
}
const pid = rEnter.player.id;
const P = world.state.players.get(pid);

/** 把角色挪到某个 subtype 资源点旁边（取证只看"前置想不想得到"，不看地图走位） */
let _resSeq = 0;
function standNear(subtype, skip = 0) {
  const all = (world.state.resources || []).filter(r => r.subtype === subtype);
  const res = all[Math.min(skip, all.length - 1)];
  if (!res) return null;
  P.x = (res.x || 0) + 8;
  P.y = (res.y || 0) + 8;
  return res;
}

function step(label, fn) {
  let out;
  try { out = fn(); } catch (e) { out = { ok: false, error: '抛异常：' + e.message }; }
  const msg = out && out.ok ? 'OK' : ('✗ ' + ((out && out.error) || '未知拒绝'));
  console.log(`  ${pad(label, 26)} ${msg}`);
  return out;
}

console.log('\n=========== 链一：最小得手链（走到手里有矛） ===========\n');

console.log('— 材料：石斧要 2 卵石 + 3 燧石，石矛要 2 燧石 + 1 木柄 + 1 皮绳 —');
for (let i = 0; i < 2; i++) step(`捡鹅卵石 #${i + 1}`, () => { standNear('pebble'); return world.gatherMaterial(pid, 'pebble'); });
for (let i = 0; i < 3; i++) step(`敲燧石 #${i + 1}`, () => { standNear('flint'); return world.gatherMaterial(pid, 'flint'); });
step('削木柄', () => { standNear('wood'); return world.gatherMaterial(pid, 'wood'); });
console.log('  materials = ' + JSON.stringify(P.materials));

console.log('\n— 石斧（石矛的 requiresAxe 前置，独立四步工序链）—');
step('制作石斧（开工）', () => world.craftStoneAxe(pid));
console.log('  task = ' + JSON.stringify(P.task && { status: P.task.status, craft: P.task.craftKey || P.task.key }));

console.log('\n— 得一份肉（搓皮绳的前置）—');
console.log('  [默认「搜索」]：');
step('搜索（默认）', () => { standNear('bush', _resSeq++); return world.searchBush(pid); });
console.log('  皮囊里食物：' + JSON.stringify((P.inventory || []).filter(i => i.type === 'food').map(i => i.kind)) +
  '  ⇒ 默认搜索能否搓皮绳？' + ((P.inventory || []).some(i => i.type === 'food') ? '能' : '**不能**（肉当场下肚）'));
console.log('  [「搜索 收着」]：');
step('搜索 收着', () => { standNear('bush', _resSeq++); return world.searchBush(pid, { carry: true }); });
const bagFood = (P.inventory || []).filter(i => i.type === 'food');
console.log('  皮囊里食物：' + JSON.stringify(bagFood.map(i => ({ kind: i.kind, portions: i.portions }))));

console.log('\n— 搓皮绳 —');
step('搓皮绳', () => world.twistRope(pid));
console.log('  materials = ' + JSON.stringify(P.materials));

console.log('\n— 石矛（全流程终点）—');
step('制作石矛（开工）', () => world.craftStoneSpear(pid));

console.log('\n  链一结论：' + ((P.task && P.task.status) ? '能走到开工（task=' + P.task.status + '）' : '走不到（无可开工的工艺任务）'));

console.log('\n=========== 链二：引导末步「打制 皮囊」的前置 ===========\n');
console.log('  water_skin 配方：raw_hide ×1 + rope ×1');
console.log('  raw_hide 只能从剥兽皮来 ⇒ 必须**先有猎物**；');
console.log('  而引导十步里没有任何一步提到"打到猎物"这件事。');

console.log('\n=========== 结论 ===========');
console.log('  见 docs/42-QQ阶段-第一次登录到第一次狩猎猛犸象-任务表-2026-09-26.md §五 证据 4');
