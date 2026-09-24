'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _nfFs = require('fs');
const _nfOs = require('os');
const _nfPath = require('path');
const _nfSandbox = _nfFs.mkdtempSync(_nfPath.join(_nfOs.tmpdir(), 'mud-verify-studio-'));
process.env.MUD_DATA_DIR = _nfSandbox;
process.on('exit', () => { try { _nfFs.rmSync(_nfSandbox, { recursive: true, force: true }); } catch {} });

// _verify_studio.js —— 工作室（只读知识橱窗：知识百科 + 记录报告 + 研究手札）
// 钉住的不变量：
//   · 知识百科静态卡片非空，且四类（物种/地形带/技能/物理）各 ≥1；
//   · 报告 / 研究手札在**没有活角色**时返回空结构而不是崩；
//   · 可见性门禁与记事簿同一把尺子（角色在线时拒绝）——不另立判据；
//   · 下发展示文案零阿拉伯数字（铁律 1）。
const fs = require('fs');
const path = require('path');

const studio = require('../studio');
const notebook = require('../notebook');

let fails = 0;
let passed = 0;
function ok(cond, msg, extra) {
  if (cond) { console.log('  ✓', msg); passed++; }
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// ===========================================================================
console.log('== 1) 知识百科：静态卡片非空、四类各 ≥1 ==');

const k = studio.knowledgeCards();
ok(k && typeof k === 'object', 'knowledgeCards() 返回对象');
ok(Array.isArray(k.species), 'species 是数组');
ok(Array.isArray(k.bands), 'bands 是数组');
ok(Array.isArray(k.skills), 'skills 是数组');
ok(Array.isArray(k.physics), 'physics 是数组');

ok(k.species.length >= 1, '物种档案 ≥ 1 张（实得 ' + k.species.length + '）');
ok(k.bands.length >= 1, '地形带 ≥ 1 张（实得 ' + k.bands.length + '）');
ok(k.skills.length >= 1, '技能一览 ≥ 1 张（实得 ' + k.skills.length + '）');
ok(k.physics.length >= 3, '物理知识卡片 ≥ 3 张（实得 ' + k.physics.length + '）');

// 每张卡片字段齐
if (k.species[0]) {
  const s = k.species[0];
  ok(typeof s.name === 'string' && s.name.length, '物种卡带 name');
  ok(typeof s.density === 'string', '物种卡带行止 density');
  ok(typeof s.danger === 'string', '物种卡带威胁 danger');
  ok(typeof s.habit === 'string' && s.habit.length, '物种卡带习性 habit');
}
if (k.bands[0]) {
  ok(typeof k.bands[0].veg === 'string' && typeof k.bands[0].slope === 'string', '地形带卡带植被与坡势');
}
if (k.skills[0]) {
  ok(typeof k.skills[0].name === 'string' && typeof k.skills[0].needsTeaching === 'boolean', '技能卡带 name 与 needsTeaching');
}

// ===========================================================================
console.log('== 2) 零裸数：所有知识卡片文案不得出现阿拉伯数字 ==');
const blob = JSON.stringify(k);
const nums = blob.match(/[0-9]+/g);
ok(!nums, '知识卡片文案零阿拉伯数字', nums ? '命中: ' + nums.slice(0, 5).join(',') : '');

// ===========================================================================
console.log('== 3) 记录报告：无角色 ⇒ 占位不崩；有交代卡 ⇒ 原样带回 ==');
const r0 = studio.recentReport(null);
ok(r0.present === false, 'recentReport(null) ⇒ present:false');
ok(typeof r0.note === 'string' && r0.note.length > 0, '无报告时有叙事占位 note');

const r1 = studio.recentReport({ lastSessionReport: { title: '这一趟 · 交代', lines: ['走了几处山。'] } });
ok(r1.present === true, '有交代卡 ⇒ present:true');
ok(Array.isArray(r1.lines) && r1.lines.length === 1, '交代卡 lines 原样带回');

// ===========================================================================
console.log('== 4) 研究手札：无角色 ⇒ 空结构不崩；有私活 ⇒ 字段齐、次数叙事化 ==');
const n0 = studio.researchNotes(null);
ok(Array.isArray(n0.skills) && n0.skills.length === 0, 'researchNotes(null) ⇒ skills 为空数组');
ok(n0.empty === true, '无角色 ⇒ empty:true');

const fake = {
  privateSkills: {
    adobe_wall: {
      name: '草筋泥墙', desc: '和草筋抹墙。',
      materials: ['黏土', '草筋'], stages: ['和泥', '抹墙', '阴干'],
      boost: { durability: '更牢', fireproof: '更耐烧', waterproof: '更防水' },
      madeCount: 3, taughtTo: ['a', 'b'],
    },
  },
  privateResearch: { trials: 6, gathered: { shell: 1, fiber: 2, clay: 1, lime: 0 } },
};
const n1 = studio.researchNotes(fake);
ok(n1.skills.length === 1 && n1.skills[0].name === '草筋泥墙', '列出私门手艺名');
ok(n1.skills[0].materials.length === 2 && n1.skills[0].stages.length === 3, '带用料与工序');
ok(typeof n1.skills[0].made === 'string' && !/[0-9]/.test(n1.skills[0].made), '制作次数落成叙事、零裸数');
ok(typeof n1.gatheredText === 'string' && n1.gatheredText.length > 0, '已摸材料有叙事');

// ===========================================================================
console.log('== 5) 可见性门禁：与记事簿同一把尺子（角色在线时拒绝）==');
const gOff = notebook.canAccess({ living: null }, null);
ok(gOff.ok === true, '角色离线托管 ⇒ 可进入工作室');
const gOn = notebook.canAccess({ living: 'some-living-id' }, { id: 'some-living-id', online: true, life: {} });
ok(gOn.ok === false, '角色正在场上（player.online=true）⇒ 拒绝进入工作室');

// ===========================================================================
console.log('== 6) all() 一站式：拼齐 knowledge / report / research 三块 ==');
const a = studio.all(null);
ok(!!a.knowledge && !!a.report && !!a.research, 'all() 拼齐三块');
ok(a.report.present === false && a.research.skills.length === 0, '无角色时报告/手札均为占位');

console.log('studio.js 断言通过 ' + passed + ' 项，失败 ' + fails + ' 项。');
if (fails > 0) process.exit(1);
