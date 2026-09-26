'use strict';
// ======================================================================
// tools/qq_neuron_wiring_audit.js · QQ 阶段（QQ-5）神经元接线取证
// ----------------------------------------------------------------------
// 【为什么需要它】本项目最贵的缺陷类是「写了没接线」：kind 在 KIND_REGISTRY /
//   SCHEMES 里写得有鼻子有眼，但**信号喂不到它**或**它没有出口** ⇒ 它会 firing、
//   会写 totalFired、会落盘，然后**什么都不发生**。全部断言照样绿。
//   2026-09-26 本弧排查出两个实例（meat_process 拿不到 meat_attract / trap_setter 无 axon）。
//
// 【查什么】两条轴线，各查一遍：
//   ① outlet  —— 这个 kind firing 之后有没有地方接？
//                · 在 neuron/index.js 的 GLOBAL_ECOSYSTEM_KINDS 里 ⇒ 自动发全局 notice（有出口）
//                · 否则必须有 axon：AXONS.KIND_TO_AXONS[kind] 非空（pickFor 才返回非空）
//   ② feed    —— 它的 weights / gates 用到的每个 dendrite 键，
//                **在本 kind 实际会走到的那条 feeder 上**有没有被喂？
//                feeder 由 scope 决定（index.js tick 第 2 步的分支顺序）：
//                  playerId ⇒ getPlayerSignals（内部含 defaultPlayerSignals）
//                  shelterId ⇒ getCampSignals（内部含 defaultCampSignals）
//                  herdId ⇒ getHerdSignals（内部 getGlobalSignals + 本群知识）
//                  全局且不在 GLOBAL_ECOSYSTEM_KINDS ⇒ getGlobalSignals
//
// 【纪律】静态扫源码 ⇒ **必须先剥注释**（裸匹配会命中注释里的同名词而假绿）。
//   本脚本只打印取证结果，不做断言（断言在 server/_verify/_verify_qq_neuron_wiring.js）。
// ======================================================================

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const SCHEMES = require(path.join(REPO, 'server/neuron/schemes')).SCHEMES;
const registry = require(path.join(REPO, 'server/neuron/registry'));
const { KIND_TO_AXONS } = require(path.join(REPO, 'server/neuron/axons'));
const { DENDRITES } = require(path.join(REPO, 'server/neuron/dendrites'));
// QQ-10：弧的 kind 清单唯一口径（本文件与 _verify 都从这里取，别另抄一份）
const arcModule = require(path.join(REPO, 'server/neuron/arc'));

// —— 剥注释（块注释 + 行注释；字符串里的 // 不管，本项目没那种写法）——
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}
function read(name) {
  return stripComments(fs.readFileSync(path.join(REPO, name), 'utf8'));
}

// —— 取函数体（大括号配平）——
//   ⚠️ 不能"从 marker 后第一个 `{` 开始配平"：函数签名里的默认参数 `opts = {}`
//      会让那个 `{` 提前配平，函数体被截成一行 ⇒ 后面所有键都查不到（假绿灯）。
//      所以这里**先按括号深度走到参数列表外**，再取函数体的 `{`。
function matchBracket(src, openIdx, open, close) {
  let depth = 0;
  for (let j = openIdx; j < src.length; j++) {
    if (src[j] === open) depth++;
    else if (src[j] === close) { depth--; if (depth === 0) return src.slice(openIdx, j + 1); }
  }
  return src.slice(openIdx);
}
function bodyOf(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return null;
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    // ⚠️ 顺序要紧：**先判"函数体的开括号"**再自增。写成先自增再判，
    //    body 的 `{` 永远被看成 depth+1 后的状态，深度归零一次也等不到 ⇒ 全部空转。
    if (c === '{' && depth === 0) return matchBracket(src, j, '{', '}');
    if (c === '}' && depth === 0) return null;          // 已越过函数体
    if (c === '(' || c === '[' || c === '{') { depth++; }
    // ⚠️ `}` 也必须参与减深度：默认参数 `opts = {}` 里的 `{` 会把深度顶到 2，
    //    而它的 `}` 若不减、只把 `)` 当减号 ⇒ 深度永久偏高 1 ⇒ 后面再也等不到
    //    "深度 0 的 `{`" ⇒ 全部 bodyOf 返回空（取证工具自身变成假绿源）。
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return null; depth--; }
  }
  return null;
}

// —— 一个函数体里用到了哪些 dendrite 键 ——
//   写法有两种：`DENDRITES.HERD_NEARBY` 或（worldTick 局部 `const D = require(...).DENDRITES`）`D.HERD_NEARBY`。
const CONST_OF = new Map();          // snake_key → CONST_NAME
for (const [name, key] of Object.entries(DENDRITES)) CONST_OF.set(key, name);
function keysUsedIn(body) {
  if (!body) return new Set();
  const out = new Set();
  const re = /\b(?:DENDRITES\.|[?]?\bD\.|dendrites\.DENDRITES\.)([A-Z][A-Z0-9_]*)/g;
  let m;
  while ((m = re.exec(body))) out.add(m[1]);
  return out;
}
// 常量名 → snake 键（可能一对一，取 DENDRITES 反查）
const KEY_OF_CONST = new Map();
for (const [name, key] of Object.entries(DENDRITES)) KEY_OF_CONST.set(name, key);

// —— 载入四处 feeder ——
const tickSrc = read('server/neuron/index.js');
const WTSrc = read('server/worldTick.js');

const FEEDERS = {
  getPlayerSignals: [
    bodyOf(WTSrc, 'const getPlayerSignals = (playerId) =>'),
    bodyOf(tickSrc, 'function defaultPlayerSignals(player, opts'),
  ],
  getCampSignals: [
    bodyOf(WTSrc, 'const getCampSignals = (shelterId) =>'),
    bodyOf(tickSrc, 'function defaultCampSignals('),
  ],
  getGlobalSignals: [
    bodyOf(WTSrc, 'deps.getGlobalSignals = () =>'),
  ],
  getHerdSignals: [
    bodyOf(WTSrc, 'deps.getHerdSignals = (herdId) =>'),
  ],
  getFireSignals: [
    bodyOf(WTSrc, 'const getFireSignals = (fire) =>'),
    bodyOf(tickSrc, 'function defaultFireSignals(fire, opts'),
  ],
};
const FED = {};
for (const [k, bodies] of Object.entries(FEEDERS)) {
  const set = new Set();
  for (const b of bodies) for (const c of keysUsedIn(b)) if (KEY_OF_CONST.has(c)) set.add(KEY_OF_CONST.get(c));
  FED[k] = set;
}
// getHerdSignals 的第一句就是 `const sig = deps.getGlobalSignals();` ⇒ 键集是
//   getGlobalSignals 的超集。不并进来，所有 herd 念头会被误判成"整片缺喂"。
for (const key of FED.getGlobalSignals) FED.getHerdSignals.add(key);

// —— GLOBAL_ECOSYSTEM_KINDS（index.js 里的白名单集合；按方括号配平取，别按大括号）——
const gIdx = tickSrc.indexOf('const GLOBAL_ECOSYSTEM_KINDS = new Set([');
const GLOBAL_KINDS = new Set();
if (gIdx >= 0) {
  const br = tickSrc.indexOf('[', gIdx);
  for (const m of matchBracket(tickSrc, br, '[', ']').matchAll(/'([a-z0-9_]+)'/g)) GLOBAL_KINDS.add(m[1]);
}

// —— 每条 kind 实际会走到的 feeder（照 index.js tick 第 2 步的**分支顺序**）——
//   ⚠️ 顺序不能倒：herd 念头虽同时列在 GLOBAL_ECOSYSTEM_KINDS 里，但它带 herdId，
//      分支 4（getHerdSignals）排在分支 5（getGlobalSignals）之前 ⇒ 走 getHerdSignals。
//      上一版把 GLOBAL 放前面，导致 4 个兽群念头被判成"喂线全缺"（假红）。
const KIND_SCOPE = {
  // player 级
  player_health: 'player', player_warmth: 'player', player_sleep: 'player', water_seeker: 'player',
  food_gather: 'player', trap_setter: 'player', meat_process: 'player', food_rot_guard: 'player',
  forage_broaden: 'player', selective_hunt_hint: 'player', corpse_hygiene: 'player',
  tribe_vigilant: 'player', knowledge_seek_ecology: 'player', name_observer: 'player',
  seed_curious: 'player', tend_sprout: 'player', domestication_drift: 'player',
  // camp 级
  camp_defense: 'camp', shelter_repair: 'camp', medical_treat: 'camp',
  // global 级
  hunter_pressure: 'global', predator_follow_prey: 'global', scavenger_attracted: 'global',
  ecosystem_cascade: 'global', herd_migrate_pressure: 'global', winter_scarcity: 'global',
  overhunt_warn: 'global', ecology_consensus: 'global',
  // herd 级
  seasonal_breeder: 'herd', prey_flight_stress: 'herd', hibernation_seek: 'herd', herd_trap_avoid: 'herd',
  // fire 级 —— ⚠️ 2026-09-26（QQ-10）补：fire_guard 的 scheme 里**没写 scope**，
  //   看上去该落默认 player；但生产里 `neuron/index.js:264` 是按 `kind === 'fire_guard'`
  //   **硬分支**喂线的，走的是 getFireSignals（wood_left / burn_urgency 都在那里）。
  //   这张表是"预测 feeder"的口径，⛔ 漏了这条硬分支就会报假红 ——
  //   而假红的代价是**有人去"修"本来正确的生产代码**。
  fire_guard: 'fire',
};
const SCOPE_FEEDER = {
  player: 'getPlayerSignals',
  camp: 'getCampSignals',
  global: 'getGlobalSignals',
  herd: 'getHerdSignals',
  fire: 'getFireSignals',
};
function feederOf(kind, scheme) {
  const scope = KIND_SCOPE[kind] || scheme.scope || 'player';
  return SCOPE_FEEDER[scope] || 'getPlayerSignals';
}

// —— QQ 弧相关 kind（QQ 阶段关注面）——
// ⚠️ 2026-09-26（QQ-10）：这段清单原先写死在**这个文件里**，于是 server/ 与 client/ 各说各话 ——
//    面板看得见全量 39 条 kind，答不出"这条弧涉及的念头在响吗"。
//    现在唯一口径搬到了 `server/neuron/arc.js`（本文件 require 它，单向依赖，无循环）。
//    本文件与 `_verify_qq_neuron_wiring.js` 都从这里取，⛔ 别在本文件里另抄一份。
const ARC_KINDS = arcModule.KINDS;

// —— 本文件既能直接跑（人读的取证报告），也能被验证器 require 复用同一套扫描逻辑
//    （断言的唯一口径必须是这里，否则"修没修好"会按两份不同算法各说各话）——
//    ⚠️ 下面这段打印只在直接执行时跑；产出断言的 _verify_qq_neuron_wiring.js 走 require。
if (require.main !== module) {
  module.exports = { SCHEMES, registry, KIND_TO_AXONS, DENDRITES, FED, GLOBAL_KINDS, ARC_KINDS, KIND_SCOPE, feederOf, stripComments, bodyOf, matchBracket, keysUsedIn };
} else {
console.log('=== QQ-5 神经元接线取证 ===\n');
console.log('[0] feeder 喂线键总览');
for (const [k, set] of Object.entries(FED)) {
  console.log(`    ${k.padEnd(16)} 共 ${set.size} 键：${[...set].slice(0, 12).join(', ')}${set.size > 12 ? ' …' : ''}`);
}
console.log(`    GLOBAL_ECOSYSTEM_KINDS（${GLOBAL_KINDS.size}）: ${[...GLOBAL_KINDS].join(', ')}\n`);

let nOutlet = 0, nFeed = 0;
console.log('[1] outlet：firing 后有没有出口');
for (const kind of registry.listKinds()) {
  if (GLOBAL_KINDS.has(kind)) continue;                 // 走 index.js 的全局 notice 分支，天生有出口
  const has = !!(KIND_TO_AXONS[kind] && KIND_TO_AXONS[kind].length);
  const arc = ARC_KINDS.includes(kind) ? ' ★弧' : '';
  if (!has) { nOutlet++; console.log(`    ⛔ ${kind}${arc} —— 未登记 axon（pickFor 返回 null ⇒ 静默失败）`); }
}

console.log('\n[2] feed：本 kind 会走到的 feeder 上，权重/门控键有没有被喂');
for (const kind of ARC_KINDS) {
  const scheme = SCHEMES[kind] || {};
  const need = new Set([...Object.keys(scheme.weights || {}), ...Object.keys(scheme.gates || {})]);
  if (!need.size) { console.log(`    –  ${kind}：无权重/门控键，跳过`); continue; }
  const feeder = feederOf(kind, scheme);
  const fed = FED[feeder];
  const miss = [...need].filter(k => !fed.has(k));
  if (miss.length) { nFeed++; console.log(`    ⛔ ${kind}（走 ${feeder}）缺喂：${miss.join(', ')}`); }
  else console.log(`    ✓  ${kind}（走 ${feeder}）${need.size} 键全部有喂线`);
}

// —— [3] 区分两种"缺喂"：只有第二种才是缺陷 ——
//   a) 全库无人喂（多半是键还没被实现/还没想好，不算接线问题）
//   b) **喂线错位**：别的 feeder 上有喂、偏偏它自己那条上没有 ⇒ 神经元永不 firing
const ALL_FED = new Set();
for (const set of Object.values(FED)) for (const k of set) ALL_FED.add(k);
console.log('\n[3] 缺喂性质区分（a=全库无人喂，b=喂线错位）');
const missReport = [];
for (const kind of ARC_KINDS) {
  const scheme = SCHEMES[kind] || {};
  const need = new Set([...Object.keys(scheme.weights || {}), ...Object.keys(scheme.gates || {})]);
  if (!need.size) continue;
  const feeder = feederOf(kind, scheme);
  const miss = [...need].filter(k => !FED[feeder].has(k));
  if (!miss.length) continue;
  const misrouted = miss.filter(k => ALL_FED.has(k));
  const unknown = miss.filter(k => !ALL_FED.has(k));
  missReport.push({ kind, feeder, miss, misrouted, unknown });
  console.log(`    ${kind}（${feeder}）缺 ${miss.length}：` +
    (misrouted.length ? ` [b 错位] ${misrouted.join(', ')}` : '') +
    (unknown.length ? ` [a 无人喂] ${unknown.join(', ')}` : ''));
}

console.log(`\n=== 小结：无出口 ${nOutlet} 个 · 喂线错位 ${missReport.filter(r => r.misrouted.length).length} 个 · 无人喂 ${missReport.filter(r => r.unknown.length).length} 个 ===`);
}
