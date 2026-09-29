'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-lv-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_lv_pressure.js —— Lotka-Volterra 捕食项：近期狩猎强度必须**会衰减**
// 【为什么要有这份验证】v0.7.0 把只增不减的累计量 pressure.human 当成"当前狩猎强度"直接代进
//   dP/dt = r·P − α·P·H。后果：繁殖压制永久锁死，停猎多久都不恢复，
//   与 D1（灭绝速度由**当前**强度决定）/ D2（压到 ≤8 头后停猎可恢复）正面冲突。
//   ⇒ 本脚本把"停猎即回落、累计量仍在、参数读 config"钉成不变量。
const fauna = require('../fauna');
const CONFIG = require('../config');

let fail = 0, pass = 0;
function check(cond, msg) {
  if (cond) { console.log(`  ✓ ${msg}`); pass++; }
  else { console.log(`  ✗ ${msg}`); fail++; }
}
const DAY = 24 * 3600 * 1000;

console.log('\n========== R2 Lotka-Volterra：近期狩猎强度（衰减）==========\n');

fauna.init();
const lv = CONFIG.config.extinction.lv;
const T0 = new Date(2026, 0, 15, 12, 0, 0).getTime();

console.log('--- 1. 两个量必须并存，且语义相反 ---');
check(fauna.state.global.pressure.human === 0, 'pressure.human（累计量）初始 = 0');
check(fauna.state.global.pressure.recentHuman === 0, 'pressure.recentHuman（近期强度）初始 = 0');
check(typeof fauna.recentHuntingPressure === 'function', 'recentHuntingPressure 已导出');

const herd = fauna.state.herds.find(h => h.kind === 'mammoth' && h.ages);
check(herd != null, '找到一个猛犸群用于猎杀');

console.log('\n--- 2. 猎杀同时喂两个量 ---');
const r = fauna.onHerdLoss(herd.id, 3, { mode: 'trap', now: T0 });
check(r && r.killed === 3, 'trap 模式杀了 3 头');
check(Math.abs(fauna.state.global.pressure.human - 3) < 0.01, `累计量 = 3（实 ${fauna.state.global.pressure.human.toFixed(2)}）`);
check(Math.abs(fauna.state.global.pressure.recentHuman - 3) < 0.01, `近期强度 = 3（实 ${fauna.state.global.pressure.recentHuman.toFixed(2)}）`);

console.log('\n--- 3. 近期强度按半衰期衰减（核心修复）---');
const p0 = fauna.recentHuntingPressure(T0);
const p30 = fauna.recentHuntingPressure(T0 + lv.halfLifeDays * DAY);
const p60 = fauna.recentHuntingPressure(T0 + 2 * lv.halfLifeDays * DAY);
const p300 = fauna.recentHuntingPressure(T0 + 10 * lv.halfLifeDays * DAY);
console.log(`   半衰期 ${lv.halfLifeDays} 天：t=0 → ${p0.toFixed(3)}；1 个半衰期 → ${p30.toFixed(3)}；2 个 → ${p60.toFixed(3)}；10 个 → ${p300.toFixed(4)}`);
check(Math.abs(p0 - 3) < 0.01, 't=0 时不衰减');
check(Math.abs(p30 - 1.5) < 0.05, '1 个半衰期 ≈ 一半（停猎一个月压制减半）');
check(Math.abs(p60 - 0.75) < 0.05, '2 个半衰期 ≈ 四分之一');
check(p300 < 0.01, '10 个半衰期后趋近 0 → 繁殖压制彻底解除（D2：停猎可恢复）');

console.log('\n--- 4. 累计量**不**衰减（编年史 / 灭绝归因仍可用）---');
check(Math.abs(fauna.state.global.pressure.human - 3) < 0.01,
  `停猎 300 天后累计量仍是 3（实 ${fauna.state.global.pressure.human.toFixed(2)}）`);

console.log('\n--- 5. 闭式求值 → 与调用顺序无关（离线补算先算哪群象都一样）---');
const a1 = fauna.recentHuntingPressure(T0 + 45 * DAY);
const a2 = fauna.recentHuntingPressure(T0 + 45 * DAY);
const a3 = fauna.recentHuntingPressure(T0 + 45 * DAY);
check(a1 === a2 && a2 === a3, `重复求值不产生副作用（${a1.toFixed(4)}）`);
// 反向：先问远的，再问近的，近的值不该被"提前衰减"掉
const far = fauna.recentHuntingPressure(T0 + 300 * DAY);
const near = fauna.recentHuntingPressure(T0 + 5 * DAY);
check(near > far, `先问远期再问近期，近期值仍然更大（${near.toFixed(3)} > ${far.toFixed(4)}）`);

console.log('\n--- 6. 断续猎杀按"先衰减后叠加"累积 ---');
const T1 = T0 + lv.halfLifeDays * DAY;   // 正好一个半衰期后再杀 2 头
fauna.onHerdLoss(herd.id, 2, { mode: 'trap', now: T1 });
const after = fauna.recentHuntingPressure(T1);
check(Math.abs(after - (1.5 + 2)) < 0.06, `3×0.5 + 2 = 3.5（实 ${after.toFixed(3)}）`);
check(Math.abs(fauna.state.global.pressure.human - 5) < 0.01, `累计量 = 3 + 2 = 5（实 ${fauna.state.global.pressure.human}）`);

console.log('\n--- 7. 参数一律读 config（AGENTS.md：平衡量不许写死）---');
check(typeof lv.alpha === 'number' && typeof lv.saturation === 'number' && typeof lv.halfLifeDays === 'number',
  `config.extinction.lv = { alpha: ${lv.alpha}, saturation: ${lv.saturation}, halfLifeDays: ${lv.halfLifeDays} }`);
const src = _vf.readFileSync(_vpath.join(__dirname, '..', 'fauna.js'), 'utf8');
check(!/LV_ALPHA/.test(src), 'fauna.js 里已无硬编码 LV_ALPHA');
check(!/humanPressure\s*\/\s*200|pressure\.human\s*\/\s*200/.test(src), 'fauna.js 里已无硬编码 /200 归一化');
const wsrc = _vf.readFileSync(_vpath.join(__dirname, '..', 'world.js'), 'utf8');
check(!/pressure\?\.human\s*\|\|\s*0\)\s*\/\s*200/.test(wsrc),
  'world.js 的 HUMAN_IMPACT dendrite 也不再用累计量 /200（否则 neuron 永不回落）');

console.log('\n--- 8. 部落停猎政策仍然生效（D-3 huntBoost）---');
const before = fauna.recentHuntingPressure(T1);
fauna.state.global.tribePolicy = { huntBoost: 0 };
fauna.onHerdLoss(herd.id, 1, { mode: 'trap', now: T1 });
check(Math.abs(fauna.recentHuntingPressure(T1) - before) < 1e-9, 'huntBoost=0 → 近期强度完全不增加');
fauna.state.global.tribePolicy = null;

console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
