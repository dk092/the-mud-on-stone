'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_medical.js — 医疗指令测试
const world = require('../world');
const life = require('../life');

function ok(cond, msg) {
  if (!cond) { console.error('  FAIL', msg); process.exit(1); }
  console.log('  PASS', msg);
}

console.log('== _verify_medical ==');
world.init();

const p = world.state.players.get(world.SEED_PLAYER_ID);
ok(p, 'seed 角色存在');
// ⚠️ v0.7.19 起 `world.command` 有**在线门禁**（主动歇下「托付族里」后角色离线不再受理指令）。
//    种子角色是 `world.init()` 造的世界摆件，默认离线 ⇒ 要驱动指令得先让他"在场"。
p.online = true;

// 手动让角色进入 wounded 状态（用 death.inflictWound）
const death = require('../death');
const r = death.inflictWound(p.life, { cause: 'wound', severity: 'grave', sourceName: '测试' });
ok(p.life.wounded, '角色进入濒死窗口');
ok(p.life.woundProgress > 0.4, `grave woundProgress > 0.4: ${p.life.woundProgress.toFixed(2)}`);
console.log('  inflicted wound:', JSON.stringify(r.text));

// === 1. 检视伤口 ===
console.log('\n== 1. 检视伤口 ==');
let res = world.command(p.id, '检视伤口');
ok(res.ok && res.title === '【检视伤口】', '检视伤口 ok');
const woundText = res.lines.join('');
ok(woundText.length > 10, '返回了伤口描述');

// === 2. 没伤口时包扎报错 ===
console.log('\n== 2. 没树皮纤维时包扎报错 ==');
// 先确保没有 bark 材料
p.materials = p.materials || {};
p.materials.bark = 0;
p.inventory = p.inventory || [];
// 清 inventory 里的 bark
p.inventory = p.inventory.filter(it => !(it.kind === 'bark' && it.portions > 0));
res = world.command(p.id, '包扎');
ok(!res.ok && res.error.includes('没有树皮纤维'), '没 bark 时报错');

// === 3. 有树皮纤维包扎 ===
console.log('\n== 3. 包扎（有树皮纤维）==');
p.materials.bark = 5;
const beforeProgress = p.life.woundProgress;
res = world.command(p.id, '包扎');
ok(res.ok && res.title === '【包扎】', '包扎 ok');
ok(p.materials.bark === 4, `消耗 1 bark: 5 → ${p.materials.bark}`);
ok(p.life.woundProgress < beforeProgress, `包扎后 woundProgress 下降: ${beforeProgress.toFixed(2)} → ${p.life.woundProgress.toFixed(2)}`);
ok(p.life.woundDressings.length >= 1 && p.life.woundDressings[p.life.woundDressings.length-1].type === 'bandage',
   `woundDressings 最后一条是 bandage（共 ${p.life.woundDressings.length} 条）`);

// === 4. 没兽脂时敷兽脂报错 ===
console.log('\n== 4. 没兽脂时报错 ==');
p.inventory = p.inventory.filter(it => !(it.kind === 'fat' && it.portions > 0));
res = world.command(p.id, '敷兽脂');
ok(!res.ok && res.error.includes('没有兽脂'), '没 fat 时报错: ' + res.error);

// === 5. 有兽脂敷 ===
console.log('\n== 5. 敷兽脂（有兽脂）==');
p.inventory.push({ kind: 'fat', portions: 3 });
res = world.command(p.id, '敷兽脂');
ok(res.ok && res.title === '【敷兽脂】', '敷兽脂 ok');
ok(p.inventory.find(it => it.kind === 'fat').portions === 2, '消耗 1 fat: 3 → 2');
ok(p.life.woundDressings[p.life.woundDressings.length-1].type === 'fat', 'woundDressings 最后一条是 fat');

// === 6. healWound 直接调用测试 ===
console.log('\n== 6. life.healWound 直接测试 ==');
// 没伤口时返回错误
const fresh = Object.assign(JSON.parse(JSON.stringify(p.life)), { wounded: false, dead: false });
let hr = life.healWound(fresh, 'bandage');
ok(!hr.ok, '没伤口 healWound 返回错误');

// 无效类型
hr = life.healWound(p.life, 'invalid_type');
ok(!hr.ok && hr.text.includes('没有这种'), '无效类型报错');

// 感染后敷药会标记 infectionCleansed
// 【认知边界 2026-09-22】玩家侧措辞只讲身体感受（烫 / 渗浑水），**不许出现现代病名**
p.life.infected = true; p.life.infectedSince = Date.now(); p.life.infectionCleansed = false;
hr = life.healWound(p.life, 'birchTar');
ok(hr.ok && /烫/.test(hr.text), '已感染时敷药返回"烫"的观感文案: ' + hr.text.slice(0, 40));
ok(!/感染|细菌|败血/.test(hr.text), '敷药文案不含现代病名（认知边界铁律 8.1）');
// 败血（终态）优先走终态措辞
p.life.septic = true;
hr = life.healWound(p.life, 'birchTar');
ok(hr.ok && /全身|拖/.test(hr.text) && !/感染|细菌|败血/.test(hr.text),
  '败血时敷药文案是"拖不过去"且不点病名: ' + hr.text.slice(0, 40));
p.life.septic = false; p.life.infected = false;

// describeWound 不得出现 Markdown 粗体 / 现代病名（玩家看不到渲染）
const dw = life.describeWound(p.life, true) + life.describeWound(p.life, false);
ok(!/\*\*/.test(dw), 'describeWound 无 Markdown 粗体');

// describeWound 高阶玩家
const scoutText = life.describeWound(p.life, true);
const memberText = life.describeWound(p.life, false);
ok(scoutText.length > memberText.length, '高阶玩家描述更详细');

// === 7. 感染概率测试 ===
console.log('\n== 7. 感染概率存在 ==');
ok(typeof life.INFECTION_BASE_PER_MIN === 'number', 'INFECTION_BASE_PER_MIN 常量存在');
ok(typeof life.WOUND_HEAL_BUFF.bandage.infectionMul === 'number', 'bandage 的 infectionMul 存在');

console.log('\n== medical 指令全部通过 ✅ ==');
