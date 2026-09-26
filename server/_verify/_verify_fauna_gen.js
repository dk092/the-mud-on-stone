// _verify_fauna_gen.js
// 验证「F9 族群生成 + 80% 物种」（docs/10/02 §一/§二/§三/§五）：
//   1) 地图已按 80% 目标补到 11 种（map.json：3 旧种 + 8 新种 = 14 兽群）
//   2) GENERATION_CARDS 覆盖 11 种目标物种（时代硬门 = 卡内清单）
//   3) 时代硬门：卡外物种不可生成（null）
//   4) 承载量 K：该物种总头数 ≥ effectiveCapacity 时不再生成
//   5) 落点合规：新兽群中心落在本物种 box 内、不在 exclude 内
//   6) 水源约束：needsWater 物种落点距饮水锚点（spring）≤150px
//   7) 洞熊近洞穴：距任一洞穴元素 ≤200px
//   8) 避重叠：新落点与既有兽群距离 > 60px（300m）
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-faunagen-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
fauna.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function inAnyRect(x, y, rects) { return rects.some(r => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]); }

console.log('== F9 地图 80% 目标：11 种在场 ==');
const TARGET = ['mammoth', 'rhino', 'deer', 'wild_horse', 'wild_ass', 'aurochs', 'antelope', 'wolf', 'hyena', 'lynx', 'cave_bear'];
const present = new Set(fauna.state.herds.map(h => h.kind));
for (const sp of TARGET) assert(present.has(sp), `地图在场：${sp}`);
assert(fauna.state.herds.length >= 11, `兽群数 ${fauna.state.herds.length} ≥ 11（现 14）`);
assert(fauna.state.springs.length >= 7, `饮水锚点 ${fauna.state.springs.length} 处 ≥ 7`);

console.log('== 生成卡覆盖（时代硬门 = 卡内清单）==');
for (const sp of TARGET) assert(!!fauna.GENERATION_CARDS[sp], `生成卡存在：${sp}`);
assert(fauna.GENERATION_CARDS.wild_horse.boxes.length >= 1, '野马有允许坐标框');
assert(fauna.GENERATION_CARDS.wolf.needsWater === false, '狼不要求近水（全域掠食）');
assert(fauna.GENERATION_CARDS.mammoth.needsWater === true, '猛犸要求近水（饮水锚点）');
assert(fauna.GENERATION_CARDS.mammoth.exclude.length === 1, '猛犸有东坡针叶林排除区');

console.log('== 时代硬门：卡外物种不可生成 ==');
const bogus = fauna.spawnHerd('trex');
assert(bogus === null, 'spawnHerd("trex") → null（不在时代清单）');

console.log('== 承载量 K：已满不再生成 ==');
const horse = fauna.state.herds.find(h => h.kind === 'wild_horse');
const beforeK = horse.count;
horse.count = horse.capacity;   // 顶到 K
const atCap = fauna.spawnHerd('wild_horse');
assert(atCap === null, '野马已满载 → 不再生成新群');
horse.count = beforeK;          // 还原

console.log('== 落点合规（box / exclude / 水源 / 洞穴 / 避重叠）==');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'map.json'), 'utf8'));
const caves = raw.layers.find(l => l.name === 'elements').objects.filter(o => o.type === 'cave')
  .map(o => ({ x: o.x + (o.width || 16) / 2, y: o.y + (o.height || 16) / 2 }));
for (const sp of fauna.TARGET80) {
  // map spawn 可能已把某物种顶到 K（如洞熊 2 群×2=4=K，P2 新增远端洞熊后）。
  // 此时 spawnHerd 会因 cur>=K 直接返回 null。为仍验证生成逻辑：满载时临时把既有
  // 一群 count 减 1 腾容量，验证完删掉生成群、还原原 count，不污染后续断言。
  const existingOfSp = fauna.state.herds.filter(h => h.kind === sp);
  const curTotal = existingOfSp.reduce((s, h) => s + (h.count || 0), 0);
  let freedHerd = null;
  if (curTotal >= fauna.effectiveCapacity(sp) && existingOfSp.length) {
    freedHerd = existingOfSp[0];
    freedHerd.count -= 1;
  }
  const h = fauna.spawnHerd(sp);
  assert(!!h, `可生成新${sp}群（当前未满载）`);
  if (!h) { if (freedHerd) freedHerd.count += 1; continue; }
  const card = fauna.GENERATION_CARDS[sp];
  assert(inAnyRect(h.x, h.y, card.boxes), `${sp} 落点 (${h.x},${h.y}) 在允许框内`);
  if (card.exclude && card.exclude.length) {
    assert(!inAnyRect(h.x, h.y, card.exclude), `${sp} 落点不在排除区`);
  }
  if (card.needsWater) {
    const near = fauna.state.springs.some(s => dist(h.x, h.y, s.x, s.y) <= 150);
    assert(near, `${sp} 落点距水源 ≤150px`);
  }
  if (card.nearCave) {
    const nearCave = caves.some(c => dist(h.x, h.y, c.x, c.y) <= 200);
    assert(nearCave, '洞熊落点距洞穴 ≤200px');
  }
  const minD = Math.min(...fauna.state.herds.filter(o => o.id !== h.id).map(o => dist(h.x, h.y, o.x, o.y)));
  assert(minD > 60, `${sp} 落点与既有兽群距离 ${Math.round(minD)}px > 60px`);
  // 还原临时腾的容量（生成群本身保留在 state.herds——后续断言要找 generated wild_horse）
  if (freedHerd) freedHerd.count += 1;
}

console.log('== 生成实体结构（docs/10/02 §三）==');
const genHorse = fauna.state.herds.find(h => h.kind === 'wild_horse' && h.generated);
assert(!!genHorse, '运行时生成的野马带 generated:true');
assert(genHorse.name === '野马群', '生成群名字 = 物种标签');
assert(genHorse.count === 10, '默认头数 = HERD_DEFAULT_COUNT（10）');
assert(typeof genHorse.capacity === 'number' && genHorse.capacity > 0, '生成群带动态承载量 K');
assert(genHorse.roamRadius === 140, '游荡半径 = KINDS 行为参数');

console.log('F9 族群生成验证完成');
