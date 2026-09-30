'use strict';
// tools/lut_inspect.js —— 离散度查表管理系统 · 管理工具（docs/13 H10）
// ============================================================================
// 用法：
//   node tools/lut_inspect.js                    总览（表/格点数/命中率/miss 数）
//   node tools/lut_inspect.js --build            重建全部表网格
//   node tools/lut_inspect.js --lookup boulder_roll slopeDeg=18.3
//   node tools/lut_inspect.js --lookup spear_throw v0=26 distM=50
//   node tools/lut_inspect.js --miss [表名]      表外（实时补表）请求明细
//   node tools/lut_inspect.js --stats            命中/未命中统计
// 隔离：MUD_DATA_DIR 指向临时沙箱，不碰真实 .data（补表缓存/统计只落在沙箱）
// ============================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-lut-inspect-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const lut = require('../server/lut');
require('../server/lutTables');   // 注册全部表（副作用）
const physics = require('../server/physics');

const args = process.argv.slice(2);

// 入口统一：恢复补表/统计 + 重建全部网格（让总览/统计/查询都基于已构建的表）
lut.init();

function overview() {
  const r = lut.report();
  console.log('== 离散度查表系统 ==');
  console.log(`命中 ${r.stats.totalHits} / 实时补表 ${r.stats.totalMisses}（live ${r.stats.liveCount} 次）`);
  for (const t of r.tables) {
    const dimStr = t.dims.map(d => `${d.key}[${d.min}~${d.max}, step${d.step}]`).join(' × ');
    console.log(`\n[${t.name}] ${t.desc}`);
    console.log(`  维度：${dimStr}`);
    console.log(`  格点数：${t.gridPoints}  | 构建：${t.builtAt ? new Date(t.builtAt).toISOString() : '未构建'} | 表外请求 ${t.misses} 次`);
  }
  console.log('\n用法：--build | --lookup <表> k=v ... | --miss [表] | --stats');
}

function doBuild() {
  lut.init();
  const r = lut.report();
  console.log('已重建全部表：');
  for (const t of r.tables) console.log(`  ${t.name}: ${t.gridPoints} 格点`);
}

function doLookup() {
  const name = args[args.indexOf('--lookup') + 1];
  const t = lut.report().tables.find(x => x.name === name);
  if (!t) { console.log('未知表。可用：' + lut.report().tables.map(x => x.name).join(', ')); return; }
  const params = {};
  for (const a of args.slice(args.indexOf('--lookup') + 2)) {
    const m = a.match(/^(\w+)=(.+)$/);
    if (m) params[m[1]] = Number(m[2]);
  }
  const hit = lut.lookup(name, params);
  if (!hit) { console.log('查询失败'); return; }
  console.log(`\n[${name}] lookup ${JSON.stringify(params)}`);
  console.log(`  来源：${hit.from}`);
  for (const k of Object.keys(hit)) if (k !== 'from') console.log(`  ${k} = ${typeof hit[k] === 'number' ? hit[k].toFixed ? hit[k].toFixed(4) : hit[k] : JSON.stringify(hit[k])}`);
  // 对照：同格点实时计算
  const gridParams = Object.fromEntries(t.dims.map((d, i) => {
    const v = params[d.key] ?? d.min;
    const dis = lut.discretize(v, d);
    return [d.key, dis.value];
  }));
  const liveRef = name === 'boulder_roll' ? physics.rollOnSlope({ slopeDeg: gridParams.slopeDeg })
    : (name === 'spear_throw' ? { note: '见 lutTables.fn（数值积分）' } : { note: '见 lutTables.fn' });
  console.log(`  离散格点：${JSON.stringify(gridParams)}`);
  if (liveRef && liveRef.motion !== undefined) console.log(`  对照 live ke = ${liveRef.ke.toFixed(1)}`);
}

function doMiss() {
  const idx = args.indexOf('--miss');
  const name = idx + 1 < args.length && !args[idx + 1].startsWith('--') ? args[idx + 1] : null;
  const r = lut.report();
  let n = 0;
  for (const t of r.tables) {
    if (name && t.name !== name) continue;
    const m = lut.missDetail(t.name);
    if (!m.length) continue;
    n += m.length;
    console.log(`\n[${t.name}] 表外请求 ${m.length} 条：`);
    for (const x of m.slice(-10)) console.log(`  ${new Date(x.at).toISOString()} key=${x.key} params=${JSON.stringify(x.params)} → 格点 ${JSON.stringify(x.discrete)}`);
  }
  if (!n) console.log('暂无表外请求（全部命中预计算网格）');
}

function doStats() {
  const r = lut.report();
  const { totalHits, totalMisses, liveCount } = r.stats;
  const total = totalHits + totalMisses || 1;
  console.log(`命中 ${totalHits} 次 / 实时 ${totalMisses} 次（live ${liveCount} 次）`);
  console.log(`表内命中率 ${(totalHits / total * 100).toFixed(1)}%`);
  for (const t of r.tables) console.log(`  ${t.name}: 格点 ${t.gridPoints} | 表外 ${t.misses}`);
}

if (args.includes('--build')) doBuild();
else if (args.includes('--lookup')) doLookup();
else if (args.includes('--miss')) doMiss();
else if (args.includes('--stats')) doStats();
else overview();
