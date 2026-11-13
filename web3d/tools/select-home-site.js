#!/usr/bin/env node
/**
 * 选址：为一处「全新的家」在荒原上挑地址（只读 map.json，不改任何数据）。
 *
 * 用法：
 *   node web3d/tools/select-home-site.js
 *   node web3d/tools/select-home-site.js --top 15 --step 16
 *
 * 判据全部取自「原始人能感觉到的」几件事（AGENTS.md §1.6）：
 *   有水、有柴、有能打石器的石料、有能吃的、背风的岩体、不挨着兽道、地势不潮不洼。
 *   ⛔ 不含任何现代工程判据（坡度分析、地质勘探、物流、风水罗盘）。
 *
 * 输出：按总分排序的候选点清单（px 坐标），供人工定夺后写进场景文档。
 */

import fs from 'node:fs';
import path from 'node:path';

const MAP_PATH = path.join(import.meta.dirname, '..', '..', 'server', 'map.json');

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function argNum(name, dflt) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : dflt;
}
const STEP = argNum('step', 16);      // 扫描步长（px）
const TOP = argNum('top', 12);        // 输出条数
const MIN_HOME_GAP = argNum('gap', 200); // 与既有洞的最小间距（px）

// 硬门槛（px）：原始人择居的「不能将就」项。缺一项，日子就过不下去。
// 水 120px = 600m，柴 120px = 600m，石料 160px = 800m（可攒一次搬回来），
// 背风岩体 40px = 200m（要能贴着它挡风，或者干脆靠它挡）。
const MUST = {
  waterPx: argNum('water', 120),
  woodPx: argNum('wood', 120),
  lithicPx: argNum('lithic', 160),
  rockPx: argNum('rock', 40),
};

// ---------- 读图 ----------
const raw = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
const W = raw.pixelwidth, H = raw.pixelheight;
const layers = raw.layers;
const byName = (n) => layers.find((l) => l.name === n) || { objects: [] };

const regions = byName('regions').objects;
const elements = byName('elements').objects;
const fauna = byName('fauna').objects;

const at = (o) => ({ x: o.x + (o.width || 16) / 2, y: o.y + (o.height || 16) / 2 });
const pts = (type) => elements.filter((e) => e.type === type).map(at);

const springs = pts('spring');
const woods = pts('wood');
const flints = pts('flint');
const rocks = elements.filter((e) => e.type === 'rock').map((e) => ({ name: e.name, ...at(e) }));
const berries = pts('berry');
const bushes = pts('bush');
const fishes = pts('fish');
const pits = pts('pit');
const caves = elements.filter((e) => e.type === 'cave').map((e) => ({
  name: e.name, ...at(e), w: e.width, h: e.height, halfBuilt: /半成品/.test(e.name),
}));
const faunaPts = fauna.map((f) => ({ name: f.name, type: f.type, ...at(f) }));

// ---------- 基础度量 ----------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const nearest = (p, list) => list.reduce((m, q) => {
  const d = dist(p, q);
  return d < m.d ? { d, q } : m;
}, { d: Infinity, q: null });
const countWithin = (p, list, r) => list.filter((q) => dist(p, q) <= r).length;

function regionAt(x, y) {
  return regions.find((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) || null;
}
// 地形带的「安家适宜度」：原始人凭冷暖与水土选，南境低地最暖、北境高寒最差
const REGION_HOME = {
  '北境': { score: -12, why: '高寒、风大、水稀' },
  '中北': { score: 2, why: '河谷有水，但入冬早' },
  '中南': { score: 7, why: '过渡带，背风处多' },
  '南境': { score: 11, why: '低地暖、水草足' },
};

// ---------- 打分 ----------
function scoreSite(p) {
  const bd = {};
  // 1. 水：不是越近越好——贴着泉眼就是兽群饮水点，又潮又危险。
  //    最优落在「抬脚就到、又不坐在水边」的一条带（50px≈250m），近了远了都掉分。
  const sp = nearest(p, springs);
  bd.water = 30 * Math.exp(-Math.pow(sp.d - 50, 2) / (2 * 30 * 30));

  // 2. 柴：最近枯木（火塘长明的命脉；远一点可以靠拖架）
  const wd = nearest(p, woods);
  bd.wood = 20 * Math.exp(-wd.d / 180);

  // 3. 石料：燧石或岩石（能打石器、能砌膛）
  const fl = nearest(p, flints);
  const rk = nearest(p, rocks);
  const lithic = Math.min(fl.d, rk.d);
  bd.lithic = 15 * Math.exp(-lithic / 200);

  // 4. 吃的：200px 内的浆果/灌木/鱼点数量（4 处即打满）
  const foodN = countWithin(p, berries, 200) + countWithin(p, bushes, 200) + countWithin(p, fishes, 220);
  bd.food = 16 * Math.min(1, foodN / 4);

  // 5. 背风岩体：**家的灵魂**——石器时代的家多半就是一块大岩壁下的岩厦/岩棚。
  //    贴着巨岩 = 天然挡风、天然背阴、天然能挡野兽的一侧。
  bd.leeRock = 22 * Math.exp(-rk.d / 70);

  // 6. 地形带
  const rg = regionAt(p.x, p.y);
  const tag = rg ? (rg.properties.find((q) => q.name === 'tag') || {}).value : null;
  bd.region = REGION_HOME[tag] ? REGION_HOME[tag].score : 0;

  // 7. 与既有洞的间距（不许与 7 处洞挤在一起）
  const nc = nearest(p, caves);
  bd.caveGap = 0;
  if (nc.d < MIN_HOME_GAP) bd.caveGap = -45 * (1 - nc.d / MIN_HOME_GAP);
  // 离主洞别太远（族人还在南境活动）
  const primary = caves.find((c) => c.name.includes('族群之家'));
  const dp = primary ? dist(p, primary) : 0;
  bd.kinship = dp > 900 ? -10 : dp > 600 ? -5 : 0;

  // 8. 兽道：猛犸/洞狼/熊的出生点太近不适合安家（也挡不住）
  const nf = nearest(p, faunaPts);
  bd.fauna = nf.d < 120 ? -14 * (1 - nf.d / 120) : 0;

  // 9. 坑洼：深坑上不扎营
  const np = nearest(p, pits);
  bd.pit = np.d < 45 ? -8 : 0;

  // 10. 地图边缘留白（别贴到世界边框，那里没内容）
  const edge = Math.min(p.x, p.y, W - p.x, H - p.y);
  bd.edge = edge < 120 ? -20 : 0;

  const total = Object.values(bd).reduce((s, v) => s + v, 0);
  return { total, bd, tag, rg, sp, wd, fl, rk, nc, nf, np, dp, foodN, lithic };
}

// ---------- 扫描 ----------
// 两种模式：
//   默认      全图扫描（水为硬项，其余加权）
//   --by-rock 以地图上 7 处巨岩/岩画石为「家址母体」——先在岩壁旁找落点，再横向比较
//              （石器时代的家多半就是一块大岩壁下的岩厦，不是凭空挖出来的洞）
const BY_ROCK = argv.includes('--by-rock');
const f = (n) => n.toFixed(1).padStart(5);

const results = [];
let scanned = 0;
for (let y = STEP; y < H - STEP; y += STEP) {
  for (let x = STEP; x < W - STEP; x += STEP) {
    scanned++;
    const s = scoreSite({ x, y });
    const passHard = s.sp.d <= MUST.waterPx && s.nc.d >= MIN_HOME_GAP;
    if (!passHard) continue;
    results.push({ x, y, ...s });
  }
}

let rockTable = null;
if (BY_ROCK) {
  // 先看七处岩壁「自身」的家底（不看门槛，纯粹有没有）
  console.log('—— 七处岩壁自身的条件 ——');
  console.log('岩体              坐标(px)       带  水m    柴m    石m   食物 最近的洞(m)  总分');
  rocks.forEach((r) => {
    const s = scoreSite({ x: r.x, y: r.y });
    console.log(
      r.name.padEnd(16)
      + `(${r.x},${r.y})`.padEnd(14)
      + String(s.tag || '-').padEnd(4)
      + f(s.sp.d * 5) + f(s.wd.d * 5) + f(s.lithic * 5)
      + '  ' + f(s.foodN) + f(s.nc.d * 5) + '  ' + f(s.total)
    );
  });
  console.log('');

  rockTable = rocks.map((r) => {
    // 在这个岩体的近旁（≤ 3 个岩体半径 ≈ 90px）找最优落点
    let best = null;
    for (let rad = 0; rad <= 90; rad += 8) {
      for (let a = 0; a < 32; a++) {
        const th = (a / 32) * Math.PI * 2;
        const x = Math.round(r.x + Math.cos(th) * rad);
        const y = Math.round(r.y + Math.sin(th) * rad);
        if (x < 8 || y < 8 || x > W - 8 || y > H - 8) continue;
        const s = scoreSite({ x, y });
        if (s.sp.d > MUST.waterPx || s.nc.d < MIN_HOME_GAP) continue;
        if (!best || s.total > best.total) best = { x, y, ...s };
      }
    }
    return { rock: r, best };
  }).filter((r) => r.best).sort((a, b) => b.best.total - a.best.total);
}

results.sort((a, b) => b.total - a.total);

// 相邻候选去重：避免 top12 全挤在同一处山坡
const picked = [];
for (const r of results) {
  if (picked.some((q) => Math.hypot(q.x - r.x, q.y - r.y) < 120)) continue;
  picked.push(r);
  if (picked.length >= TOP) break;
}

// ---------- 输出 ----------
console.log(`地图 ${W}×${H}px（1px=5m ⇒ 约 ${W * 5}m × ${H * 5}m）`);
console.log(`扫描 ${scanned} 处 → 过硬门槛 ${results.length} 处`);
console.log(`门槛：水 ≤ ${MUST.waterPx * 5}m · 柴 ≤ ${MUST.woodPx * 5}m · 石料 ≤ ${MUST.lithicPx * 5}m · 背风巨岩 ≤ ${MUST.rockPx * 5}m\n`);
console.log('排名  坐标(px)      米坐标         地形带 总分   水m   柴m   石m   岩m 食物 洞距m');
picked.forEach((r, i) => {
  const c = r.nc.q;
  console.log(
    String(i + 1).padStart(3) + '  '
    + `(${r.x},${r.y})`.padEnd(13)
    + `${r.x * 5},${r.y * 5}`.padEnd(15)
    + String(r.tag || '-').padEnd(5)
    + f(r.total)
    + f(r.sp.d * 5) + f(r.wd.d * 5) + f(r.lithic * 5) + f(r.rk.d * 5)
    + '  ' + f(r.foodN) + f(c ? r.nc.d * 5 : 0)
  );
});

if (rockTable) {  console.log('\n—— 七处岩壁旁各取最佳落点（先有岩壁，才有家）——');  console.log('名次 岩体              落点(px)      米坐标          带  总分   水m   柴m   石m  食物 洞距m');
  rockTable.forEach(({ rock, best }, i) => {
    console.log(
      String(i + 1).padStart(3) + '  '
      + rock.name.padEnd(16)
      + `(${best.x},${best.y})`.padEnd(13)
      + `${best.x * 5},${best.y * 5}`.padEnd(15)
      + String(best.tag || '-').padEnd(4)
      + f(best.total)
      + f(best.sp.d * 5) + f(best.wd.d * 5) + f(best.lithic * 5)
      + '  ' + f(best.foodN) + f(best.nc.d * 5)
    );
  });
}

console.log('\n—— 头三名的选址现场（原始人能看见的东西）——');
picked.slice(0, 3).forEach((r, i) => {
  const c = r.nc.q;
  console.log(`\n[${i + 1}] (${r.x},${r.y})px / 约 ${r.x * 5},${r.y * 5} 米 · ${r.tag || '无带'}`);
  console.log(`    最近泉眼：${r.sp.q ? r.sp.q.x + ',' + r.sp.q.y : '无'} 约 ${Math.round(r.sp.d * 5)}m`);
  console.log(`    最近柴：${r.wd.q ? r.wd.q.x + ',' + r.wd.q.y : '无'} 约 ${Math.round(r.wd.d * 5)}m`);
  console.log(`    最近燧石 ${Math.round(r.fl.d * 5)}m / 最近巨岩 ${Math.round(r.rk.d * 5)}m`);
  console.log(`    200px 内吃食点 ${r.foodN} 处`);
  console.log(`    最近的洞：${c ? c.name + ' 约 ' + Math.round(r.nc.d * 5) + 'm' : '无'}`);
  console.log(`    最近的野兽踪迹：${r.nf.q ? r.nf.q.name + ' 约 ' + Math.round(r.nf.d * 5) + 'm' : '无'}`);
  console.log(`    距族群之家约 ${Math.round(r.dp * 5)}m`);
});

// ---------- 指定点位详查：--at "x,y;x,y" ----------
const AT_IDX = argv.indexOf('--at');
if (AT_IDX >= 0 && argv[AT_IDX + 1]) {
  const list = argv[AT_IDX + 1].split(';')
    .map((s) => s.split(',').map(Number))
    .filter((a) => a.length === 2 && a.every(Number.isFinite));
  console.log('\n—— 点位详查（评分分解）——');
  list.forEach(([x, y]) => {
    const s = scoreSite({ x, y });
    console.log(`\n(${x},${y})px · 约 ${x * 5},${y * 5} 米 · ${s.tag || '无带'} · 总分 ${s.total.toFixed(1)}`);
    const rows = [
      ['水', s.bd.water, `最近泉眼约 ${Math.round(s.sp.d * 5)}m`],
      ['柴', s.bd.wood, `最近枯木约 ${Math.round(s.wd.d * 5)}m`],
      ['石料', s.bd.lithic, `最近燧石或岩体约 ${Math.round(s.lithic * 5)}m`],
      ['食物', s.bd.food, `200px 内 ${s.foodN} 处（浆果/灌木/鱼点）`],
      ['背风岩', s.bd.leeRock, `最近巨岩约 ${Math.round(s.rk.d * 5)}m`],
      ['地形带', s.bd.region, s.tag || '-'],
      ['洞距', s.bd.caveGap, s.nc.q ? `最近「${s.nc.q.name}」约 ${Math.round(s.nc.d * 5)}m` : '-'],
      ['宗族', s.bd.kinship, `距族群之家约 ${Math.round(s.dp * 5)}m`],
      ['兽道', s.bd.fauna, s.nf.q ? `最近「${s.nf.q.name}」约 ${Math.round(s.nf.d * 5)}m` : '-'],
      ['坑洼', s.bd.pit, s.np.q ? `最近深坑约 ${Math.round(s.np.d * 5)}m` : '-'],
      ['边缘', s.bd.edge, ''],
    ];
    rows.forEach(([n, v, note]) => console.log(`  ${n.padEnd(5)} ${v.toFixed(1).padStart(6)}   ${note}`));
  });
}
