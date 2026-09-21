'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_herd_migration.js - Level B-2 外来迁徙象群刷新 + netPlayerGrowth 门控验证（D2/D4 定版）
// 覆盖：① ecology 玩家增长统计（成长冲峰值 → 长平台 → netPlayerGrowth 跌破 peak×0.5 → 门控触发）
//       ② spawnMigrationHerds 门控开 → 生成 name 以"迁徙"开头的猛犸群 + 推 herd_migration 叙事 notice
//       ③ 门控关 → 跳过（skipped:'low-growth'）且不生成
const world = require('../world');
const fauna = require('../fauna');
const ecology = require('../ecology');
world.init();

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

const BASE = Date.UTC(2026, 0, 1);     // 固定基准时刻
const STEP = 120 * 60000;             // 2h/样本：确保采样跨度 > 1 天（避开 netPlayerGrowth 的 /1天 下限钳制）
// 增量记录：startIdx 接续上一阶段的时间戳，避免重叠被采样节流丢弃
const seq = (totals, startIdx = 0) =>
  totals.forEach((t, i) => ecology.recordPlayerCount(t, Math.round(t / 3), BASE + (startIdx + i) * STEP));

console.log('== 1. ecology 玩家增长统计：线性成长冲峰值 + 长平台 ==');
const totalsA = []; for (let i = 0; i < 15; i++) totalsA.push(10 + i * 10);  // 10 → 150（成长，峰值速率）
const totalsB = []; for (let i = 0; i < 20; i++) totalsB.push(150);        // 150 不变（长平台）
seq(totalsA, 0);
const nowA = BASE + (totalsA.length - 1) * STEP;
const peakA = ecology.peakPlayerGrowth();
const growthA = ecology.netPlayerGrowth(nowA);
assert(peakA > 0, `峰值净增长速率 > 0（peak=${peakA.toFixed(1)}/天）`);
assert(growthA >= peakA * 0.5, `成长期内 netPlayerGrowth(${growthA.toFixed(1)}) ≥ peak×0.5 → 门控应开`);

console.log('== 2. 门控开：刷新外来迁徙象群 ==');
{
  const before = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone').length;
  const r = fauna.spawnMigrationHerds(nowA);
  assert(r.skipped === null && r.spawned >= 1, `门控开 → 生成 ${r.spawned} 群（skipped=${r.skipped}）`);
  const after = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone').length;
  assert(after === before + r.spawned, `猛犸群数 ${before} → ${after}`);
  const mig = fauna.state.herds.find(h => h.id.startsWith('herd_migr_'));
  assert(!!mig, '存在 id 以 herd_migr_ 开头的象群');
  assert(mig && mig.kind === 'mammoth', '迁徙象群 kind=mammoth');
  assert(mig && typeof mig.name === 'string' && mig.name.indexOf('迁徙') === 0, `迁徙象群名以"迁徙"开头（"${mig && mig.name}"）`);
  assert(mig && mig.count >= 8 && mig.count <= 18, `迁徙象群规模在 [8,18]（${mig && mig.count} 头）`);
  assert(fauna.state.pendingNotices.some(n => n.type === 'herd_migration'), '推了 herd_migration 叙事 notice（无数值）');
}

console.log('== 3. 阶段 B：长平台（玩家数停在 150）→ 门控应关 ==');
seq(totalsB, totalsA.length);   // 接续时间戳记录平台期
const nowB = BASE + (totalsA.length + totalsB.length - 1) * STEP;
const peakB = ecology.peakPlayerGrowth();
const growthB = ecology.netPlayerGrowth(nowB);
assert(peakB > 0, `峰值仍 > 0（${peakB.toFixed(1)}/天）`);
assert(growthB < peakB * 0.5, `平台期 netPlayerGrowth(${growthB.toFixed(1)}) < peak×0.5 → 门控应关`);

console.log('== 4. 门控关：停止刷新外来象群 ==');
{
  const before = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone').length;
  const r = fauna.spawnMigrationHerds(nowB);
  assert(r.skipped === 'low-growth' && r.spawned === 0, `门控关 → 跳过（skipped=${r.skipped}，spawned=${r.spawned}）`);
  const after = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone').length;
  assert(after === before, `猛犸群数未变（${before} → ${after}）`);
}

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
