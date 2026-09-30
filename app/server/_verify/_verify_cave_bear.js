'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vfs = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vfs.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-cavebear-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vfs.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

const MAP = require('../map.json');
const fauna = require('../fauna');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { NeuronGraph, makeHibernationSeekNeuron } = require('../neuron/core');

let fail = 0, pass = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); pass++; }
  else { console.log(`  ✗ ${msg}`); fail++; }
}

console.log('\n========== P2 洞熊 spawn + 冬眠行为 + B3 hibernation_seek ==========\n');

// ========== 1. map.json：cave_bear spawn 在 K 内 ==========
console.log('--- 1. map.json spawn 与承载量 ---');
const faunaLayer = MAP.layers.find(l => l.name === 'fauna');
const bearObjects = (faunaLayer.objects || []).filter(o => o.type === 'cave_bear');
check(bearObjects.length >= 1 && bearObjects.length <= 2,
  `cave_bear 兽群数 = ${bearObjects.length}（要求 1-2 群）`);
// 每群默认 HERD_DEFAULT_COUNT.cave_bear=2；总头数不得超 HERD_CAPACITY.cave_bear=4
const K = fauna.HERD_CAPACITY.cave_bear;
const defaultEach = fauna.HERD_DEFAULT_COUNT.cave_bear;
const totalCount = bearObjects.reduce((s, o) => {
  const p = (o.properties || []).find(x => x.name === 'count');
  return s + (p ? p.value : defaultEach);
}, 0);
check(totalCount <= K,
  `洞熊总头数 ${totalCount} ≤ 承载量 K=${K}`);
// 主洞（南境主洞·族群之家）不得有洞熊贴脸：主洞中心约 (1165,1315)
const mainCave = { x: 1100 + 130 / 2, y: 1240 + 150 / 2 };
const nearMain = bearObjects.some(o => Math.hypot(o.x - mainCave.x, o.y - mainCave.y) < 300);
check(!nearMain, `没有洞熊群贴脸主洞（距主洞 <300px）——主洞不被占`);
console.log('    洞熊落点：', bearObjects.map(o => `${o.name}@(${o.x},${o.y})`).join(' / '));

// ========== 2. fauna.js：冬眠窗蛰伏 / 非冬眠季游荡 ==========
console.log('\n--- 2. fauna 冬眠行为 ---');
fauna.init();
const bears = fauna.state.herds.filter(h => h.kind === 'cave_bear');
check(bears.length === bearObjects.length,
  `fauna 加载出 ${bears.length} 群洞熊（与 map 一致）`);

const feb = new Date(2026, 1, 20, 12, 0, 0).getTime();   // 2 月：冬眠窗
const jul = new Date(2026, 6, 20, 12, 0, 0).getTime();   // 7 月：非冬眠窗
check(fauna.isHibernationMonth(feb) === true, 'isHibernationMonth(2月)=true');
check(fauna.isHibernationMonth(jul) === false, 'isHibernationMonth(7月)=false');

fauna.tick(feb, []);
check(bears.every(b => b.hibernating === true && b.mode === 'hibernating'),
  '冬眠窗 tick 后：所有洞熊 hibernating=true、mode=hibernating');

fauna.tick(jul, []);
check(bears.every(b => b.hibernating === false),
  '非冬眠季 tick 后：所有洞熊 hibernating=false（恢复游荡）');

// allHerds 供神经元物种门控
const allH = fauna.allHerds().filter(h => h.species === 'cave_bear');
check(allH.length === bears.length && allH.every(h => h.id && h.species === 'cave_bear'),
  `allHerds() 暴露 ${allH.length} 群洞熊，带 species=cave_bear 供注册层门控`);

// ========== 3. B3 hibernation_seek 生成端 firing（喂信号直测）==========
console.log('\n--- 3. B3 hibernation_seek 生成端 firing/strength ---');
// 生产形态：每轮重填信号 + 生产频率（600s/tick）。返回全程 firing 事件列表（首触阈 strength 低，
// 膜电位随时间常数爬向 E_inf≈97，取后续 firing 的 strength 才反映稳态档位）。
function runB3(neuronId, sigs, maxTicks, dtSec = 600) {
  const fired = [];
  for (let i = 0; i < maxTicks; i++) {
    for (const [k, v] of Object.entries(sigs)) graph.setSignal(neuronId, k, v);
    const out = graph.tick(dtSec, Date.now() + i * dtSec * 1000, { worldSignals: {} });
    for (const e of out) if (e.neuronId === neuronId) fired.push(e);
  }
  return fired;
}

let graph;
// 场景 A：冬眠窗 + 冷 + 累 → 应 firing
graph = new NeuronGraph();
const nA = makeHibernationSeekNeuron('herd_hib_testA', 'herd_test');
nA.minIntervalMs = 0; nA.cooldownMs = 0;
graph.add(nA);
const firedA = runB3('herd_hib_testA', {
  [DENDRITES.HIBERNATION_WINDOW]: normalize(DENDRITES.HIBERNATION_WINDOW, 2), // 100
  [DENDRITES.TEMP_ENV]:           normalize(DENDRITES.TEMP_ENV, -15),        // 冷≈21
  [DENDRITES.FATIGUE]:            30,
}, 12);
check(firedA.length > 0, `冬眠窗(2月)+冷+累 → B3 firing（axon=${firedA[0] && firedA[0].axon}）`);
const maxStrengthA = firedA.reduce((m, e) => Math.max(m, e.strength || 0), 0);
check(maxStrengthA >= 50, `膜电位爬升后最强 strength=${Math.round(maxStrengthA)} ≥ 50（稳态强档蛰伏）`);

// 场景 B：非冬眠季 → gate 关 → 永不 firing
graph = new NeuronGraph();
const nB = makeHibernationSeekNeuron('herd_hib_testB', 'herd_test');
nB.minIntervalMs = 0; nB.cooldownMs = 0;
graph.add(nB);
const firedB = runB3('herd_hib_testB', {
  [DENDRITES.HIBERNATION_WINDOW]: normalize(DENDRITES.HIBERNATION_WINDOW, 7), // 0
  [DENDRITES.TEMP_ENV]:           normalize(DENDRITES.TEMP_ENV, 25),          // 暖
  [DENDRITES.FATIGUE]:            30,
}, 12);
check(firedB.length === 0, `非冬眠季(7月) → gate(HIBERNATION_WINDOW≥50)关，B3 静息不 firing`);

// ========== 总结 ==========
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
