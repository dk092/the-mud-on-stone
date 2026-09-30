'use strict';
// layers.js —— 军事级地图真值层（docs/09 · docs/13 H5）
// ============================================================================
// 【定位】把"坡度/海拔"从类别型近似（siteRules 的 BAND_BASE + tileHash 微地形）
//   升级为 docs/09 建设值：
//     elev(x,y)    = 带内线性基准（map.json regions 的 elev_m_min/max，F8 注入）
//                     + 就近锚点调制（docs/09/01 §一/§二 建设值锚，最近锚主导、线性衰减）
//                     + 微地形（tileHash ±8m，patchy 可复测）
//     slopeOf(x,y) = 两点海拔差 / 水平距离（docs/09/01 §三：取代 detRand 伪随机，
//                    与 scoutSurvey 同源一致；玩家可对坐标复测）
//     riverInfo / vegAt / habitatAt / coordHint：docs/09/02·03 的只读投影
// 【无环】只 require explore（PX_PER_METER / getRegionAt）与 fauna（GENERATION_CARDS 适栖卡；
//   fauna 顶层不 require layers/world）；地图数据惰性读 map.json —— 不 require world，
//   construction / worldScout / world / siteRules 均可安全 require。
// 【纪律】世界态数据只读、不进 flush；改真值先改 docs/09（锚点表 = 建设值的只读投影）。
// ============================================================================

const explore = require('./explore');
const fauna = require('./fauna'); // GENERATION_CARDS：habitatLayer 的适栖区投影

// —— 惰性读 map.json（regions 的 elev_m_min/max 是 F8 注入的真值）——
let _map = null;
function MAP() {
  if (_map) return _map;
  _map = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'map.json'), 'utf8'));
  return _map;
}
let _regionsCache = null;
function regions() {
  if (_regionsCache) return _regionsCache;
  const layer = MAP().layers.find(l => l.name === 'regions');
  _regionsCache = (layer?.objects || []).map(o => {
    const props = {};
    for (const p of (o.properties || [])) props[p.name] = p.value;
    return {
      type: o.type, name: o.name,
      x: o.x, y: o.y, w: o.width, h: o.height,
      tag: props.tag, elevation: props.elevation,
      elevMin: props.elev_m_min ?? null, elevMax: props.elev_m_max ?? null,
    };
  });
  return _regionsCache;
}

/** 所在分区（含 F8 数值海拔区间） */
function regionAt(x, y) {
  for (const r of regions()) {
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return r;
  }
  return null;
}

// —— 海拔：docs/09/01 §一/§二 建设值锚（interp=参与海拔插值；ref=仅方位参照，图外远景）——
// 坐标/海拔为 docs/09 建设值的只读投影；改地图先改 docs/09/01，再同步此处。
const ELEV_ANCHORS = [
  { name: '北境冰泉',     x: 200,  y: 150,  m: 1600, interp: true },
  { name: '北境猎营洞',   x: 480,  y: 280,  m: 1500, interp: true },
  { name: '北境南缘陡坎', x: 1200, y: 460,  m: 1650, interp: true }, // 图内最高点带（Y≈450–480）
  { name: '白骨河谷洞',   x: 1000, y: 540,  m: 1200, interp: true },
  { name: '古河谷泉',     x: 900,  y: 600,  m: 1100, interp: true },
  { name: '双乳丘',       x: 1200, y: 780,  m: 1000, interp: true },
  { name: '中南孤岩',     x: 1200, y: 850,  m: 950,  interp: true },
  { name: '南境主洞',     x: 1100, y: 1240, m: 800,  interp: true },
  { name: '南境大河滩',   x: 950,  y: 1350, m: 500,  interp: true },
  { name: '长白余脉',     x: 300,  y: 1200, m: 2691, interp: false }, // 图外远景主峰：只作方位参照
];

const ANCHOR_RADIUS_PX = 350;   // ≈1.75km 影响半径（线性衰减到边界）
const ANCHOR_DELTA_MAX = 250;   // 锚点调制上限（m）：防止短距离出现悬崖级落差
const MICRO_SPAN_M = 8;         // 微地形：同 16px tile ±8m（patchy，可复测）

/** 带内线性基准海拔（m ASL）：北高南低，Y 大=南=低 */
function bandBaseAt(x, y) {
  const r = regionAt(x, y);
  if (!r) return 950;
  if (r.elevMin != null && r.elevMax != null) {
    const t = Math.max(0, Math.min(1, (y - r.y) / r.h));
    return r.elevMax - t * (r.elevMax - r.elevMin);
  }
  return r.elevMax ?? r.elevMin ?? 950;
}

/** 稳定微地形哈希：同 tile 同值，patchy，可复测 */
function tileHash(tx, ty) {
  const v = Math.sin(tx * 12.9898 + ty * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/** 就近锚点调制（m）：最近锚点主导，线性衰减；锚点处 = 建设值 − 带基准 */
function anchorDelta(x, y) {
  let best = null, bestD = Infinity;
  for (const a of ELEV_ANCHORS) {
    if (!a.interp) continue;
    const d = Math.hypot(a.x - x, a.y - y);
    if (d < bestD) { bestD = d; best = a; }
  }
  if (!best || bestD > ANCHOR_RADIUS_PX) return 0;
  const base = bandBaseAt(best.x, best.y);
  const delta = Math.max(-ANCHOR_DELTA_MAX, Math.min(ANCHOR_DELTA_MAX, best.m - base));
  return delta * (1 - bestD / ANCHOR_RADIUS_PX);
}

/**
 * 数值海拔 elev(x,y)（m ASL，docs/09/01 §三）。
 * = 带内线性基准 + 就近锚点调制 + 微地形；确定性、可复测、对坐标。
 */
function elev(x, y) {
  const base = bandBaseAt(x, y);
  const mod = anchorDelta(x, y);
  const tx = Math.floor(x / 16), ty = Math.floor(y / 16);
  const micro = Math.round((tileHash(tx, ty) - 0.5) * 2 * MICRO_SPAN_M);
  return Math.round(base + mod + micro);
}

// —— 坡度场（docs/09 建设值推导；与 scoutSurvey 同源一致，取代 detRand 伪随机）——
// 海拔场（elev）用于踏勘显示；坡度是局部属性，由"带内宏观坡度 + 就近地貌锚点调制
// + 微地形"合成——确定性、可复测、对坐标。带内宏观坡度 = docs/09 §一 带内渐变
// 的 500m 采样均值（北境 ~6°、中北 ~13°、中南 ~14°、南境 ~9°）；地貌锚点给
// 陡坎/山麓/丘的局部调制（docs/09 §二：上位坡多分布于北境南缘陡坎带与山麓）。
const BAND_SLOPE = { region_north: 6, region_midN: 13, region_midS: 14, region_south: 9 };
const SLOPE_ANCHORS = [
  { name: '北境南缘陡坎', x: 1200, y: 460, d: +15 }, // 图内最高点带：上位坡（boulder 15–30° 可设）
  { name: '北境冰泉',     x: 200,  y: 150, d: +3 },
  { name: '白骨河谷洞',   x: 1000, y: 540, d: -4 },  // 谷壁缓坡
  { name: '双乳丘',       x: 1200, y: 780, d: +6 },
  { name: '中南孤岩',     x: 1200, y: 850, d: +4 },
  { name: '南境主洞',     x: 1100, y: 1240, d: +14 }, // 山麓（boulder 可设）
  { name: '南境大河滩',   x: 950,  y: 1350, d: -3 }, // 低地平坦
];
const SLOPE_ANCHOR_RADIUS_PX = 200; // 局部调制线性衰减半径（≈1km）

/** 坡度 slopeOf(x,y)（°）：带内宏观 + 地貌锚点 + 微地形；钳 3–40° */
function slopeOf(x, y) {
  const r = regionAt(x, y);
  const base = (r && BAND_SLOPE[r.type]) ?? 13;
  let best = null, bestD = Infinity;
  for (const a of SLOPE_ANCHORS) {
    const d = Math.hypot(a.x - x, a.y - y);
    if (d < bestD) { bestD = d; best = a; }
  }
  let local = 0;
  if (best && bestD < SLOPE_ANCHOR_RADIUS_PX) local = best.d * (1 - bestD / SLOPE_ANCHOR_RADIUS_PX);
  const tx = Math.floor(x / 16), ty = Math.floor(y / 16);
  const micro = Math.round((tileHash(tx, ty) - 0.5) * 6); // ±3°
  return Math.max(3, Math.min(40, Math.round(base + local + micro)));
}

// —— 河道层（docs/09/02）：与 world.js ensureEcology 的 riverY 同源（单公式，杜绝漂移）——
function riverY(x) { return 1240 + 45 * Math.sin(x / 180); }

/** docs/09/02 §二 关键水系节点（kind = 军事价值） */
const RIVER_NODES = [
  { name: '主河·南境大河滩', x: 900, y: 1340, kind: '浅滩渡口' },
  { name: '南境主河鱼汛', x: 850, y: 1370, kind: '鱼汛' },
  { name: '东南鱼群', x: 2150, y: 1420, kind: '水潭' },
  { name: '北境冰泉', x: 200, y: 150, kind: '泉（冬结薄冰）' },
  { name: '北境岩泉', x: 2100, y: 200, kind: '泉（象道饮水）' },
  { name: '古河谷泉', x: 900, y: 600, kind: '谷底泉' },
  { name: '中南残泉', x: 600, y: 860, kind: '小泉' },
  { name: '中南溪泉', x: 1800, y: 880, kind: '溪泉（鹿群饮水）' },
  { name: '白山温泉', x: 300, y: 1250, kind: '温泉（冬不冻）' },
  { name: '南境河滩泉', x: 2000, y: 1150, kind: '河滩泉（鱼汛）' },
];

/** 河道信息：离主河的水平距离（m）+ 最近水系节点（方位/距离/价值） */
function riverInfo(x, y) {
  const ry = riverY(x);
  const distM = Math.round(Math.abs(y - ry) * explore.PX_PER_METER);
  let nearest = null, bestD = Infinity;
  for (const n of RIVER_NODES) {
    const d = Math.hypot(n.x - x, n.y - y);
    if (d < bestD) { bestD = d; nearest = n; }
  }
  return {
    riverDistM: distM,
    nearest: nearest ? {
      name: nearest.name, kind: nearest.kind,
      distM: Math.round(bestD * explore.PX_PER_METER),
      dir: compass(x, y, nearest.x, nearest.y),
    } : null,
  };
}

function compass(x, y, tx, ty) {
  const dx = tx - x, dy = ty - y;
  const adx = Math.abs(dx), ady = Math.abs(dy);
  if (adx < 40 && ady < 40) return '脚下';
  if (adx >= ady) return dx > 0 ? '东' : '西';
  return dy > 0 ? '南' : '北';
}

// —— 植被层（docs/09/03 §一：分区植被 + 时代校验标记）——
const VEG = {
  region_north: { veg: '冻土苔原', detail: '苔藓地衣连片、贴地矮灌、冻原浆果', era: '时代合规：无农业/果树园/驯化作物' },
  region_midN: { veg: '古河谷疏林草原', detail: '干草甸、河岸灌丛、矮灌', era: '时代合规：无农业/果树园/驯化作物' },
  region_midS: { veg: '疏林草原过渡', detail: '缓丘矮灌、干草甸、矮松林缘', era: '时代合规：无农业/果树园/驯化作物' },
  region_south: { veg: '低地河滩林', detail: '山麓矮松、河岸林、水泽草甸', era: '时代合规：无农业/果树园/驯化作物' },
};

function vegAt(x, y) {
  const r = regionAt(x, y);
  const v = (r && VEG[r.type]) || { veg: '疏林草原', detail: '过渡带', era: '时代合规：无农业/果树园/驯化作物' };
  return { region: r?.tag || '荒原', ...v };
}

// —— 栖息地层（docs/09/03 §二 + docs/10/02 生成卡：适栖区 = GENERATION_CARDS.boxes 投影）——
function habitatAt(x, y) {
  const out = [];
  for (const [species, card] of Object.entries(fauna.GENERATION_CARDS || {})) {
    const inBox = (card.boxes || []).some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
    if (inBox) out.push({ species, needsWater: !!card.needsWater, nearCave: !!card.nearCave, density: card.density });
  }
  return out;
}

// —— 方位提示（docs/09/01 §三：饮水点/渡口/制高点/战略资源 = coordHint 锚）——
function coordHint(x, y) {
  const s = slopeOf(x, y);
  const terrain = s >= 20 ? '陡坎山梁' : (s >= 10 ? '缓坡' : '低洼平地');
  const r = regionAt(x, y);
  const parts = [terrain];
  if (r) parts.push(`${r.tag || ''}带`);
  const ri = riverInfo(x, y);
  if (ri.nearest && ri.nearest.distM < 1500) {
    parts.push(`${ri.nearest.dir}向约 ${ri.nearest.distM}m 是${ri.nearest.name}（${ri.nearest.kind}）`);
  }
  // 就近地标（map.json landmarks）作方位参照
  const lm = MAP().layers.find(l => l.name === 'landmarks')?.objects || [];
  let nearLm = null, bestD = Infinity;
  for (const o of lm) {
    const d = Math.hypot(o.x - x, o.y - y);
    if (d < bestD) { bestD = d; nearLm = o; }
  }
  if (nearLm && bestD < 900) {
    parts.push(`${compass(x, y, nearLm.x, nearLm.y)}向约 ${Math.round(bestD * explore.PX_PER_METER)}m 是「${nearLm.name}」`);
  }
  return parts;
}

module.exports = {
  regionAt, bandBaseAt, elev, slopeOf, riverY, riverInfo, vegAt, habitatAt, coordHint,
  ELEV_ANCHORS, RIVER_NODES,
  BAND_SLOPE, VEG,   // 只读投影：供「工作室」知识百科的地形带卡片提取（studio.js 只取定性，不发数值）
};
