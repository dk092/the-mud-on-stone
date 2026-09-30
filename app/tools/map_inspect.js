#!/usr/bin/env node
'use strict';
// map_inspect.js —— 军事级地图调试工具（docs/09 图层 · docs/13 H5）
// ============================================================================
// 用途：把"海拔/坡度/河道/植被/栖息地"图层从黑盒变成可调试真值：
//   - 单点查询：node tools/map_inspect.js 1200 470
//   - 建设值锚点核对：node tools/map_inspect.js --points
//   - 全图上位坡扫描（找 boulder 15–30° 可设点）：node tools/map_inspect.js --scan
//   - 半径内坡度/海拔分布：node tools/map_inspect.js --radius 1200 470 300
//   - 河道信息：node tools/map_inspect.js --river 900 1340
//   - 栖息地：node tools/map_inspect.js --habitat 1200 780
// ============================================================================

const os = require('os');
const fs = require('fs');
const path = require('path');

// fauna 的 dataRoot 依赖 MUD_DATA_DIR：工具自建临时目录（不影响真实数据）
if (!process.env.MUD_DATA_DIR) {
  process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mud_inspect_'));
}

const L = require('../server/layers');
const explore = require('../server/explore');

const args = process.argv.slice(2);
const mode = args[0];

function pad(s, n) { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); }

function singlePoint(x, y) {
  const r = L.regionAt(x, y);
  console.log('════════ 地图单点查询 ════════');
  console.log(`坐标：X${x} Y${y}（${Math.round(x * explore.PX_PER_METER)}m × ${Math.round(y * explore.PX_PER_METER)}m，1px=5m）`);
  console.log(`分区：${r ? (r.tag + ' · ' + r.name) : '无'} | 带基准海拔区间 ${r && r.elevMin != null ? r.elevMin + '–' + r.elevMax + 'm' : '未知'}`);
  console.log(`海拔：${L.elev(x, y)}m ASL`);
  console.log(`坡度：${L.slopeOf(x, y)}°  →  ` + slopeClass(L.slopeOf(x, y)));
  const ri = L.riverInfo(x, y);
  console.log(`河道：距主河约 ${ri.riverDistM}m` + (ri.nearest ? `；最近水系节点「${ri.nearest.name}」（${ri.nearest.kind}）${ri.nearest.dir}向 ${ri.nearest.distM}m` : ''));
  const v = L.vegAt(x, y);
  console.log(`植被：${v.veg}（${v.detail}）；${v.era}`);
  const h = L.habitatAt(x, y);
  console.log(`适栖物种：${h.length ? h.map(e => e.species + (e.needsWater ? '(需水)' : '') + (e.nearCave ? '(近洞)' : '')).join('、') : '无（时代档案适栖区外）'}`);
  console.log(`方位提示：${L.coordHint(x, y).join('；') || '无'}`);
}

function slopeClass(s) {
  if (s >= 15) return '陡坎/山梁（滚石 15–30° 上位坡）';
  if (s >= 8) return '缓坡（落石阱 8–26° 可设）';
  return '低洼平地（可挖坑，滚石不宜）';
}

function pointsCheck() {
  console.log('════════ 建设值锚点核对（docs/09/01 §一/§二）════════');
  let allOk = true;
  for (const a of L.ELEV_ANCHORS) {
    if (!a.interp) continue;
    const actual = L.elev(a.x, a.y);
    const ok = Math.abs(actual - a.m) <= 12; // 微地形 ±8m 容差
    if (!ok) allOk = false;
    console.log(`${ok ? '✅' : '❌'} ${pad(a.name, 8)} @(${pad(a.x, 4)},${pad(a.y, 4)}) 期望 ${String(a.m).padStart(4)}m 实际 ${actual}m${ok ? '' : '  ← 偏差超容差'}`);
  }
  console.log(allOk ? '\n全部锚点核对通过。' : '\n⚠️ 存在偏差锚点，先改 docs/09 再调 layers 表。');
}

function scanUpperSlopes() {
  console.log('════════ 全图上位坡扫描（boulder 15–30° 候选点）════════');
  console.log('按 150px 网格扫描全图，列出坡度 15–30° 的坐标带：\n');
  const found = [];
  for (let x = 0; x <= 2400; x += 150) {
    for (let y = 0; y <= 1488; y += 150) {
      const s = L.slopeOf(x, y);
      if (s >= 15 && s <= 30) found.push({ x, y, s, r: L.regionAt(x, y)?.tag || '' });
    }
  }
  if (!found.length) { console.log('未找到 15–30° 点。'); return; }
  for (const f of found) {
    console.log(`X${pad(f.x, 4)} Y${pad(f.y, 4)}  ${pad(f.s + '°', 4)} ${pad(f.r, 4)} ${L.coordHint(f.x, f.y).join('；')}`);
  }
  console.log(`\n共 ${found.length} 个网格点（150px 网格）。`);
}

function radiusScan(x, y, radiusPx) {
  console.log(`════════ 半径扫描 @(${x},${y}) r=${radiusPx}px ════════`);
  const step = 50;
  for (let d = 0; d <= radiusPx; d += step) {
    const pts = [
      [x + d, y], [x - d, y], [x, y + d], [x, y - d],
      [x + Math.round(d * 0.707), y + Math.round(d * 0.707)],
      [x - Math.round(d * 0.707), y - Math.round(d * 0.707)],
    ];
    for (const [px, py] of pts) {
      if (px < 0 || px > 2400 || py < 0 || py > 1488) continue;
      console.log(`  X${pad(px, 4)} Y${pad(py, 4)} elev=${pad(L.elev(px, py), 4)}m slope=${pad(L.slopeOf(px, py), 2)}°  ${L.regionAt(px, py)?.tag || ''}`);
    }
  }
}

function riverPoint(x, y) {
  const ri = L.riverInfo(x, y);
  console.log(`河道信息 @(${x},${y})：距主河 ${ri.riverDistM}m`);
  console.log(`  河道线（riverY）最近点：X${x} Y${Math.round(L.riverY(x))}`);
  console.log(`  最近水系节点：${ri.nearest ? `「${ri.nearest.name}」（${ri.nearest.kind}）${ri.nearest.dir}向 ${ri.nearest.distM}m` : '无'}`);
  console.log('  主河沿线（每 300px）：');
  for (let px = 0; px <= 2400; px += 300) console.log(`    X${pad(px, 4)} → Y${Math.round(L.riverY(px))}`);
}

function habitatPoint(x, y) {
  const h = L.habitatAt(x, y);
  console.log(`栖息地 @(${x},${y})（${L.regionAt(x, y)?.tag || ''}带）：`);
  if (!h.length) { console.log('  无适栖物种（时代档案适栖区外）。'); return; }
  for (const e of h) {
    console.log(`  ${pad(e.species, 10)} 密度=${pad(e.density, 8)} ${e.needsWater ? '需近水' : '不需水'} ${e.nearCave ? '需近洞' : ''}`);
  }
}

switch (mode) {
  case '--points': pointsCheck(); break;
  case '--scan': scanUpperSlopes(); break;
  case '--radius': radiusScan(Number(args[1]), Number(args[2]), Number(args[3] || 300)); break;
  case '--river': riverPoint(Number(args[1]), Number(args[2])); break;
  case '--habitat': habitatPoint(Number(args[1]), Number(args[2])); break;
  default:
    if (/^\d+$/.test(mode)) { singlePoint(Number(mode), Number(args[1] || 0)); break; }
    console.log('用法：');
    console.log('  node tools/map_inspect.js <x> <y>            单点查询（分区/海拔/坡度/河道/植被/栖息地/方位）');
    console.log('  node tools/map_inspect.js --points           建设值锚点核对（docs/09/01 表）');
    console.log('  node tools/map_inspect.js --scan             全图上位坡扫描（boulder 15–30° 候选）');
    console.log('  node tools/map_inspect.js --radius x y r     半径内海拔/坡度分布');
    console.log('  node tools/map_inspect.js --river x y        河道信息');
    console.log('  node tools/map_inspect.js --habitat x y      适栖物种');
}
