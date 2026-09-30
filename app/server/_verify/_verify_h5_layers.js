'use strict';
// _verify_h5_layers.js —— docs/13 H5：军事级图层（docs/09 四图层 + 坡度真值化）
// ============================================================================
// 验证点：
//  1. elev 建设值锚点核对（docs/09/01 §一/§二，9 个 interp 锚点，容差 ±12m 微地形）
//  2. slopeOf 同坐标复测一致（确定性，无时间依赖）
//  3. 坡度分布符合军事级设计：陡坎带 ≥15°（boulder 上位坡）、高原内部平坦、全图 3–40°
//  4. siteRules.slopeAt 与 layers.slopeOf 同源一致（接线点，construction/worldScout 兼容）
//  5. siteRules 不 require world（架构解环）
//  6. riverLayer：主河渡口节点可查、河道线公式同源（riverY）
//  7. vegetationLayer：四带植被类型 + 时代合规标记
//  8. habitatLayer：适栖区 = GENERATION_CARDS.boxes 投影（北境含猛犸、低地含鹿）
//  9. coordHint：非空且含地形/方位词
// 运行：node server/_verify/_verify_h5_layers.js
// ============================================================================

const os = require('os');
const fs = require('fs');
const path = require('path');
if (!process.env.MUD_DATA_DIR) {
  process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mud_h5_'));
}

const layers = require('../layers');
const siteRules = require('../siteRules');

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`✅ ${name}`); }
  else { fail++; console.log(`❌ ${name}${detail ? ' —— ' + detail : ''}`); }
}

// —— 1. elev 建设值锚点核对（docs/09/01 §一/§二）——
console.log('\n── 1. elev 建设值锚点 ──');
const ANCHOR_EXPECT = [
  ['北境冰泉', 200, 150, 1600], ['北境猎营洞', 480, 280, 1500], ['北境南缘陡坎', 1200, 460, 1650],
  ['白骨河谷洞', 1000, 540, 1200], ['古河谷泉', 900, 600, 1100], ['双乳丘', 1200, 780, 1000],
  ['中南孤岩', 1200, 850, 950], ['南境主洞', 1100, 1240, 800], ['南境大河滩', 950, 1350, 500],
];
let anchorOk = true;
for (const [name, x, y, m] of ANCHOR_EXPECT) {
  const actual = layers.elev(x, y);
  if (Math.abs(actual - m) > 12) anchorOk = false;
}
check('9 个建设值锚点海拔核对（容差 ±12m 微地形）', anchorOk);

// —— 2. 确定性（同坐标复测一致）——
console.log('\n── 2. 确定性 ──');
check('slopeOf 同坐标两次结果一致', layers.slopeOf(1200, 470) === layers.slopeOf(1200, 470));
check('elev 同坐标两次结果一致', layers.elev(1200, 470) === layers.elev(1200, 470));
check('riverY 同 x 两次结果一致', layers.riverY(900) === layers.riverY(900));

// —— 3. 坡度分布符合军事级设计 ——
console.log('\n── 3. 坡度分布 ──');
check('陡坎带（北境南缘）坡度 ≥15°（boulder 上位坡）', layers.slopeOf(1200, 470) >= 15, `实际 ${layers.slopeOf(1200, 470)}°`);
check('山麓（南境主洞）坡度 ≥15°', layers.slopeOf(1100, 1240) >= 15, `实际 ${layers.slopeOf(1100, 1240)}°`);
check('高原内部（北境腹地）坡度 <15°（非上位坡）', layers.slopeOf(480, 280) < 15, `实际 ${layers.slopeOf(480, 280)}°`);
check('低地（南境大河滩）坡度 <15°', layers.slopeOf(950, 1350) < 15, `实际 ${layers.slopeOf(950, 1350)}°`);
// 全图扫描：范围 3–40°
let minS = 99, maxS = 0;
for (let x = 0; x <= 2400; x += 300) for (let y = 0; y <= 1488; y += 300) {
  const s = layers.slopeOf(x, y); if (s < minS) minS = s; if (s > maxS) maxS = s;
}
check('全图坡度范围钳制 3–40°', minS >= 3 && maxS <= 40, `min=${minS} max=${maxS}`);
// 全图存在 boulder 候选（15–30°）
let boulderPts = 0;
for (let x = 0; x <= 2400; x += 300) for (let y = 0; y <= 1488; y += 300) {
  const s = layers.slopeOf(x, y); if (s >= 15 && s <= 30) boulderPts++;
}
check('全图存在 boulder 15–30° 候选点', boulderPts > 0, `300px 网格命中 ${boulderPts} 点`);

// —— 4. siteRules 接线同源 ——
console.log('\n── 4. siteRules 接线 ──');
check('siteRules.slopeAt == layers.slopeOf（同源一致）', siteRules.slopeAt(1200, 470) === layers.slopeOf(1200, 470));
check('siteRules.regionLabel 可读（北境）', siteRules.regionLabel(300, 150) === '北境');
check('siteRules.regionAt 含数值海拔区间', siteRules.regionAt(300, 150)?.elevMax === 1650);

// —— 5. 架构解环：siteRules 不触发 world ——
console.log('\n── 5. 架构解环 ──');
const src = fs.readFileSync(path.join(__dirname, '..', 'siteRules.js'), 'utf8');
check('siteRules 源码无 require(\'./world\')', !/require\(['"]\.\/world['"]\)/.test(src));
check('layers 源码无 require(\'./world\')', !fs.readFileSync(path.join(__dirname, '..', 'layers.js'), 'utf8').includes("require('./world')"));
// world.js 已接线：scoutWater 坡度不再 detRand
const worldSrc = fs.readFileSync(path.join(__dirname, '..', 'world.js'), 'utf8');
check('world.js 引用 layers（scoutWater 坡度真值化）', worldSrc.includes("require('./layers')"));

// —— 6. riverLayer ——
console.log('\n── 6. riverLayer ──');
const ri = layers.riverInfo(900, 1340);
check('主河渡口节点可查（浅滩渡口 @900,1340）', ri.nearest && ri.nearest.kind === '浅滩渡口' && ri.nearest.distM <= 100, JSON.stringify(ri.nearest));
const ri2 = layers.riverInfo(480, 280);
check('北境腹地距主河远（>1000m）', ri2.riverDistM > 1000, `实际 ${ri2.riverDistM}m`);
check('河道线公式确定性且在南境带（riverY≈1240）', Math.abs(layers.riverY(900) - 1240) < 50);

// —— 7. vegetationLayer ——
console.log('\n── 7. vegetationLayer ──');
const vN = layers.vegAt(300, 150), vS = layers.vegAt(1200, 1400);
check('北境=冻土苔原', vN.veg === '冻土苔原');
check('南境=低地河滩林', vS.veg === '低地河滩林');
check('时代合规标记存在（无农业/果树园/驯化作物）', vN.era.includes('时代合规') && vN.era.includes('无农业') && vN.era.includes('驯化作物'));

// —— 8. habitatLayer ——
console.log('\n── 8. habitatLayer ──');
const hNorth = layers.habitatAt(300, 150).map(e => e.species);
const hSouth = layers.habitatAt(1200, 1400).map(e => e.species);
check('北境适栖含猛犸（冻土高原开阔冻土）', hNorth.includes('mammoth'));
check('南境低地适栖含鹿（疏林草原/山麓）', hSouth.includes('deer'));
check('全域掠食者（狼）在适栖区', hNorth.includes('wolf'));

// —— 9. coordHint ——
console.log('\n── 9. coordHint ──');
const ch = layers.coordHint(1200, 780).join('；');
check('coordHint 非空且含地形/方位词', ch.length > 0 && /缓坡|陡坎|低洼|东|西|南|北/.test(ch), ch);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
