// _verify_workshop_api.js — 知识中心（工作室）接口数据层验证（唯一数据层 workshop.js）
// 沙箱：MUD_DATA_DIR 必须先于任何 server 模块 require
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-verify-'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.error('  ✗ ' + msg); } }

const workshop = require('../workshop');

// ---- physics：10 类提纲 ----
const physics = workshop.publicPhysics();
ok(Array.isArray(physics) && physics.length === 10, 'physics 应恰为 10 类（docs/13 提纲）');
for (const row of physics) {
  ok(row.method && row.formula && row.application && Array.isArray(row.know) && row.know.length > 0,
    `physics #${row.id} 缺 method/formula/application/know：${row.method}`);
  ok(!/[0-9]/.test((row.method + row.application + row.know.join(''))), `physics #${row.id} 叙事字段混入阿拉伯数字`);
  ok(!/[\u4e00-\u9fff]/.test(row.formula), `physics #${row.id} formula 混入汉字（应纯符号）`);
}

// ---- species：11 物种 + 8 补种 + 栖息带 + 叙事化 ----
const species = workshop.publicSpecies();
ok(Array.isArray(species) && species.length >= 11, 'species 应 ≥11 物种（3 原种 + TARGET80 8 种）');
const kinds = new Set(species.map(s => s.kind));
for (const need of ['mammoth', 'deer', 'rhino', 'wild_horse', 'wild_ass', 'aurochs', 'antelope', 'wolf', 'hyena', 'lynx', 'cave_bear']) {
  ok(kinds.has(need), `species 缺 ${need}`);
}
for (const s of species) {
  ok(s.label && s.regions.length > 0 && s.dangerText && s.densityText && s.habit && s.hunt,
    `species ${s.kind} 缺 label/regions/dangerText/densityText/habit/hunt`);
  ok(Array.isArray(s.loot), `species ${s.kind} loot 应为数组`);
  ok(typeof s.capacity === 'number' || s.capacity === null, `species ${s.kind} capacity 类型异常`);
}
const sortedOK = species.every((s, i) => i === 0 || !(species[i - 1].large === false && s.large === true));
ok(sortedOK, 'species 大型兽应在前（稳定排序）');

// ---- materials：详情卡 + 材料聚合 ----
const mats = workshop.publicMaterials();
ok(Array.isArray(mats.cards) && mats.cards.length > 0, 'materials.cards 非空');
ok(Array.isArray(mats.materials) && mats.materials.length > 0, 'materials 聚合非空');
for (const c of mats.cards) ok(c.key && c.title && Array.isArray(c.body), `materials 卡 ${c.key} 缺字段`);
for (const m of mats.materials) {
  ok(m.name && Array.isArray(m.sources) && m.sources.length > 0, `材料 ${m.name} 缺通用获取来源`);
}
const names = mats.materials.map(m => m.name);
ok(new Set(names).size === names.length, 'materials 同名材料应聚合去重');

// ---- landmarks：地图知识（地标 6 + 地形带 4） ----
const lmObj = workshop.publicLandmarks();
ok(lmObj && Array.isArray(lmObj.landmarks) && lmObj.landmarks.length === 6, 'landmarks 应为 6 个命名地标（map.json）');
ok(Array.isArray(lmObj.bands) && lmObj.bands.length === 4, 'bands 应为 4 条地形带（北/中北/中南/南境）');
for (const l of lmObj.landmarks) {
  ok(l.name && l.desc && l.fragment, `地标 ${l.id} 缺 name/desc/fragment`);
  ok(l.metersX === Math.round(l.x * 5) && l.metersY === Math.round(l.y * 5), `地标 ${l.name} 米坐标 ≠ px×5（比例尺 H10 口径）`);
}
for (const b of lmObj.bands) {
  ok(b.name && b.veg && b.detail && b.slopeFeel, `地形带 ${b.key} 缺 name/veg/detail/slopeFeel`);
}

// ---- tutorial：观察类技能 ≥6 + 说明 ----
const tut = workshop.publicTutorial();
ok(Array.isArray(tut.observationSkills) && tut.observationSkills.length >= 6, 'tutorial 观察类技能应 ≥6');
for (const s of tut.observationSkills) ok(s.note && s.label, `tutorial 技能 ${s.key} 缺 note/label`);
ok(typeof tut.craftNote === 'string' && tut.craftNote.length > 0, 'tutorial 缺工艺学习说明');

// ---- playerSkills / playerDiscovery：构造玩家验证 ----
const fakePlayer = {
  privateSkills: {
    s1: { name: '掺草筋的钙粉泥', desc: '把草筋揉进磨细的贝壳粉里', materials: ['草筋', '贝壳粉'], stages: ['磨粉', '拌浆'], madeCount: 3, taughtTo: ['a', 'b'] },
    s2: { name: '草根泥巴糊', desc: '草根混泥巴抹墙', materials: ['草根', '泥巴'], stages: ['和泥'], madeCount: 1, taughtTo: [] }
  },
  marks: {
    confirmed: [
      { id: 'lm_901', type: 'landmark', name: '白骨河谷', x: 1000, y: 540 },
      { id: 'res_1', type: 'resource', name: '一处枯木丛', x: 300, y: 200 }
    ]
  }
};
const ps = workshop.playerSkills(fakePlayer);
ok(ps.length === 2 && ps[0].name === '掺草筋的钙粉泥', 'playerSkills 应读 privateSkills');
ok(ps[0].madeCount === 3 && ps[0].taughtTo === 2, 'playerSkills madeCount/taughtTo 应透传');
const disc = workshop.playerDiscovery(fakePlayer);
ok(disc.landmarkCount === 1 && disc.resourceCount === 1, 'playerDiscovery 应分类计数');
ok(disc.landmarksSeen[0].metersX === 5000 && disc.landmarksSeen[0].metersY === 2700, 'playerDiscovery 地标米坐标换算');

// ---- regionOf 边界 ----
ok(workshop.regionOf(100) === '北境冻土高原', 'regionOf y=100 应为北境');
ok(workshop.regionOf(250) === '中部荒原过渡带', 'regionOf y=250 应为中部');
ok(workshop.regionOf(500) === '南境河谷林地', 'regionOf y=500 应为南境');

console.log(`workshop API: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
