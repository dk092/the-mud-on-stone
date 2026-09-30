'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_cognitive_boundary.js —— 认知边界两条铁律（AGENTS.md 第 8 条 · 2026-09-22）
// ----------------------------------------------------------------------
// 一类：真实但不被认知（败血症）—— 后端照实算，前端不点病名、不推告警。
// 二类：有需求但无行为（饥饿 ≠ 种植）—— 需求存在，行为不存在于他的认知里。
// 共同根：世界的真实 ≠ 角色的认知。⇒ 分时代行为必须挂 eraGate，门禁读 civilization.js。
//
// 这里断言的都是**关系不变量**，不是"函数没报错"：
//   ① 石器时代 seed_curious 恒 dormant（哪怕信号拉满）
//   ② 文明阶段只评估不翻档（autoAdvance=false），且可持久化追溯
//   ③ 感染/败血的事件文案不含现代病名、不含 Markdown 粗体、且是 event 不是 warning
//   ④ 败血是终态：妥善照料也净恶化；死因落 illness（自然死，不罚）
const CONFIG = require('../config');
const civilization = require('../civilization');
const life = require('../life');
const { makeSeedCuriousNeuron } = require('../neuron/core');
const { DENDRITES } = require('../neuron/dendrites');
const { NeuronGraph } = require('../neuron/core');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}
const T0 = new Date(2026, 3, 1, 12, 0, 0).getTime();
const MODERN = /感染|细菌|败血|病菌|发炎|抗生素/;

// ======================================================================
console.log('=== 1. 文明门禁：石器时代不许出现"想种地"的念头（二类问题）===');
ok('默认 stage = 1（旧石器狩猎）', civilization.stage() === 1, 'stage=' + civilization.stage());
ok('config.civilization.stage 默认 1', (CONFIG.config.civilization.stage || 1) === 1);
ok('eraUnlocked(2) 在 stage 1 = false', CONFIG.eraUnlocked(2) === false);
ok('eraUnlocked(1) 恒 true（基础行为不受限）', CONFIG.eraUnlocked(1) === true);

const nSeed = makeSeedCuriousNeuron('cb_seed_curi', 'p1');
ok('seed_curious 挂了 eraGate = 2', nSeed.eraGate === 2, 'eraGate=' + nSeed.eraGate);
ok('stage 1 下 isDormant()', nSeed.isDormant() === true);

const g = new NeuronGraph();
g.add(nSeed);
// 信号拉满：脚边就是一株从未见过的芽
g.setSignal(nSeed.id, DENDRITES.FIRST_SEED_TRY, 100);
let evs = g.tick(3600, T0, {});
ok('信号拉满也不 firing（膜电位恒 0）', nSeed.membrane === 0, 'membrane=' + nSeed.membrane);
ok('graph.tick 不产出该 neuron 的事件', evs.filter(e => e.neuronKind === 'seed_curious').length === 0);
ok('dormant 期间 checkFire 恒 null', nSeed.checkFire(T0 + 3600_000) === null);

// ======================================================================
console.log('=== 2. 文明阶段状态机：只评估、不翻档、可追溯（V2）===');
ok('持久化文件是 civilization-level.json', /civilization-level\.json$/.test(civilization.FILE), civilization.FILE);

const th2 = CONFIG.config.civilization.thresholds.toStage2;
// 未达标
let r = civilization.evaluate({ populationPressure: 0.1, mammothDensity: 0.9, herdsGone: false }, T0);
ok('生态压力不足 → pending 为空', civilization.pending() === null, r.reason);
ok('未达标不翻档', civilization.stage() === 1);

// 达标但**未持续够天数**
r = civilization.evaluate({ populationPressure: th2.populationPressure, mammothDensity: 0.1, herdsGone: false }, T0);
ok('达标 → 记 pending（toStage 2）', civilization.pending() && civilization.pending().toStage === 2);
ok('刚达标：ready = false（要持续 sustainDays 天）', civilization.pending().ready === false);
ok('autoAdvance=false ⇒ 达标也不翻档', civilization.stage() === 1, r.reason);

// 持续够天数后 ready，但仍不自动翻档
r = civilization.evaluate({ populationPressure: th2.populationPressure, mammothDensity: 0.1, herdsGone: false },
  T0 + (th2.sustainDays + 5) * 86400000);
ok('持续够天数 → pending.ready = true', civilization.pending().ready === true);
ok('即便 ready，autoAdvance=false 仍不翻档（等运营指令）', civilization.stage() === 1);

// 压力回落 ⇒ 计时清零（不是欠着，与 D2"停猎可恢复"一致）
civilization.evaluate({ populationPressure: 0.05, mammothDensity: 0.95 }, T0 + 200 * 86400000);
ok('压力回落 → pending 清零（不是欠着）', civilization.pending() === null);

// 手动翻档：可追溯
const before = civilization.history().length;
civilization.setStage(2, 'verify: 手动翻档', T0);
ok('手动翻档生效', civilization.stage() === 2);
ok('history 追加一条（可追溯）', civilization.history().length === before + 1);
ok('history 记了原因', civilization.history().slice(-1)[0].reason.includes('手动翻档'));
ok('翻档后 pending 清空', civilization.pending() === null);
ok('翻档后 eraUnlocked(2) = true', CONFIG.eraUnlocked(2) === true);
ok('同一 neuron 立刻醒过来', nSeed.isDormant() === false);

// 醒后确实能 firing（接口是通的，只是门此前关着）
g.setSignal(nSeed.id, DENDRITES.FIRST_SEED_TRY, 100);
evs = g.tick(3600, T0 + 3600_000, {});
ok('stage 2：同样的信号现在能 firing', evs.some(e => e.neuronKind === 'seed_curious'), 'membrane=' + nSeed.membrane.toFixed(1));

// 落盘可追溯：文件里真的写了
const onDisk = JSON.parse(_vdFs.readFileSync(civilization.FILE, 'utf8'));
ok('落盘 stage 与内存一致', onDisk.stage === 2, 'disk=' + onDisk.stage);
ok('落盘 history 非空', Array.isArray(onDisk.history) && onDisk.history.length > 0);

// 还原（别影响别的脚本）
civilization.setStage(1, 'verify: 还原', T0);
ok('还原回 stage 1', civilization.stage() === 1 && CONFIG.eraUnlocked(2) === false);

// ======================================================================
console.log('=== 3. 感染：真实但不被认知（一类问题）===');
const origRandom = Math.random;
function wounded(severity) {
  const l = life.createLifeState({ startAgeMs: 30 * 365 * 86400000 });
  life.enterWounded(l, 'wound', { severity: severity || 'natural' });
  return l;
}

// 感染触发：随机归零 ⇒ 必中
Math.random = () => 0;
const L1 = wounded('natural');
L1.lifeLog = [];
life.tickLife(L1, 10 * 60000, { policy: 'sustain' });   // 10 分钟，非托管
ok('感染会被触发（后端照实算）', L1.infected === true);
const infLog = L1.lifeLog.filter(e => /烫/.test(e.desc)).slice(-1)[0];
ok('感染写进了生命事件流', !!infLog, infLog && infLog.desc);
ok('感染是 event 不是 warning（**不主动分散玩家精力**）', infLog && infLog.type === 'event', infLog && infLog.type);
ok('感染文案不含现代病名', infLog && !MODERN.test(infLog.desc), infLog && infLog.desc);
Math.random = origRandom;

// 检视文案
const L2 = wounded('natural');
L2.infected = true; L2.infectedSince = Date.now();
const dw = life.describeWound(L2, true) + '|' + life.describeWound(L2, false);
ok('检视文案不含现代病名', !MODERN.test(dw), dw.slice(0, 60));
ok('检视文案不含 Markdown 粗体（玩家看不到渲染）', !/\*\*/.test(dw));
ok('检视文案讲身体感受（烫 / 浑水）', /烫|浑水/.test(dw));

// 敷药
Math.random = () => 0;
const dh = life.healWound(L2, 'birchTar');
ok('敷药文案不含现代病名', !MODERN.test(dh.text), dh.text.slice(0, 50));
Math.random = origRandom;

// ======================================================================
console.log('=== 4. 败血症：真实终态（后端算，玩家只看见"人凉下去"）===');
ok('config.sepsis 存在且启用', CONFIG.config.sepsis && CONFIG.config.sepsis.enabled);
ok('生命初始 septic = false', life.createLifeState().septic === false);

// 转败血：感染已持续超过 onsetAfterMs，随机归零 ⇒ 必中
const L3 = wounded('natural');
L3.infected = true;
L3.infectedSince = Date.now() - (CONFIG.config.sepsis.onsetAfterMs + 3600_000);
L3.woundProgress = 0.3;
L3.lifeLog = [];
Math.random = () => 0;
life.tickLife(L3, 60 * 60000, { policy: 'sustain' });
ok('感染持续够久 → 转败血', L3.septic === true);
const sepLog = L3.lifeLog.filter(e => /发昏|往全身走/.test(e.desc)).slice(-1)[0];
ok('败血只写 event，不推 warning', sepLog && sepLog.type === 'event');
ok('败血文案不含现代病名', sepLog && !MODERN.test(sepLog.desc), sepLog && sepLog.desc);
Math.random = origRandom;

// 终态：妥善照料也净恶化（healMul < 1 ⇒ 只能拖，拖不过去）
const L4 = wounded('natural');
L4.infected = true; L4.infectedSince = Date.now() - 3600_000; L4.septic = true;
L4.woundProgress = 0.4;
L4.inShelter = true; L4.hunger = 90; L4.thirst = 90; L4.sleep = 90;   // wellCared 全满足
const p0 = L4.woundProgress;
life.tickLife(L4, 10 * 60000, { policy: 'sustain', inShelter: true });
ok('败血：妥善照料仍**净恶化**（终态，只能拖）', L4.woundProgress > p0,
  `${p0.toFixed(3)} → ${L4.woundProgress.toFixed(3)}`);

// 对照：没败血时，妥善照料应该好转（说明上面的恶化不是"救治机制坏了"）
const L5 = wounded('natural');
L5.woundProgress = 0.4;
L5.inShelter = true; L5.hunger = 90; L5.thirst = 90; L5.sleep = 90;
const p5 = L5.woundProgress;
life.tickLife(L5, 10 * 60000, { policy: 'sustain', inShelter: true });
ok('对照：未败血时妥善照料会好转', L5.woundProgress < p5, `${p5.toFixed(3)} → ${L5.woundProgress.toFixed(3)}`);

// 死因：败血 → illness（自然死，不受重生惩罚）
const L6 = wounded('natural');
L6.infected = true; L6.septic = true; L6.woundProgress = 0.999;
L6.lifeLog = [];
Math.random = () => 0;
const res6 = life.tickLife(L6, 10 * 60000, { policy: 'sustain' });
ok('败血而亡：died = true', res6.died === true);
ok('死因落定为 illness（病痛 = 自然死，不罚）', L6.deathCause === 'illness', 'cause=' + L6.deathCause);
const dLog = L6.lifeLog.slice(-1)[0];
ok('死亡文案不含现代病名', dLog && !MODERN.test(dLog.desc), dLog && dLog.desc);
ok('死亡文案是"人凉下去"（原始人视角）', dLog && /凉/.test(dLog.desc), dLog && dLog.desc);
Math.random = origRandom;

// 新伤 = 干净伤口：不继承感染/败血
const L7 = wounded('natural');
L7.infected = true; L7.septic = true; L7.woundProgress = 0.8;
life.tickLife(L7, 10 * 60000, { policy: 'protect' });  // 先跑一次别让它死
L7.wounded = false; L7.dead = false;
life.enterWounded(L7, 'wound', { severity: 'grave' });
ok('新伤不带感染/败血（接口干净）', L7.infected === false && L7.septic === false);

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
