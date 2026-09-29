'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_selective_hunt.js —— Q1-C4：带崽母兽克制念头（**方案 A**：落坑个体带 sex/band）
// ---------------------------------------------------------------------------
// 背景（2026-09-25 审查发现，同类"写了没接线"第三例）：
//   · 神经元 selective_hunt_hint 的驱动 dendrite SELECTIVE_HUNT_RISK **全仓没人喂**
//     ⇒ gate(≥1) 永不满足 ⇒ C4 在生产里**从未 firing 过**；
//   · 更硬的障碍：落坑个体（trapFromHerd 造的 victim）只有 id/herdId/stage/health，
//     **没有 sex / band** ⇒ "这头是不是带崽母兽"根本判不出来 ⇒ 就算喂了也没数据源。
//
// 本文件的断言分七层：
//   ① 接线层：真的喂了 dendrite、真的在刺杀时记了判据、真的落盘（静态，扫源码**先剥注释**）；
//   ② 抽样层：按 ages[sex][band] 存量加权，不越界、不偏档、空群不炸；
//   ③ 判据层：只有"育龄母兽 + 群里还有幼崽"才记，**老档无身份一律不记**（⛔ 不许猜、不许误报）；
//   ④ 减员层：死在账上的就是**那一头**（抽到母象不能记成公象），档位已空则退化 trap 口径；
//   ⑤ 归一化层：bool → 0/100；
//   ⑥ 落盘层：selectiveKillAt 跨重启保留（漏了 = 每次发版重启就忘干净）；
//   ⑦ 呈现层：C4 是**纯叙事**提示（action 为 null，不禁止玩家再杀 —— AGENTS.md §1.7）。
const world = require('../world');
const fauna = require('../fauna');
const life = require('../life');
const constraints = require('../neuron/constraints');
const { AXONS } = require('../neuron/axons');
const D = require('../neuron/dendrites');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
/** 扫源码：⚠️ 必须**先剥注释**（本仓注释里到处是反面例句，裸 indexOf 会让断言真假颠倒） */
function src(f) {
  return _vdFs.readFileSync(_vdPath.join(__dirname, '..', f), 'utf8');
}
function bare(f) {
  return src(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

console.log('== _verify_selective_hunt ==');
world.init();

// ─────────────────────────────────────────────────────────────
// ① 接线层
// ─────────────────────────────────────────────────────────────
console.log('== 1. 接线层：dendrite 真的有人喂 / 判据真的有人记 / 真的落盘 ==');
{
  ok('1.1 fauna 导出 sampleIndividual', typeof fauna.sampleIndividual === 'function');
  ok('1.2 fauna 导出 isMotherWithCalves', typeof fauna.isMotherWithCalves === 'function');
  ok('1.3 fauna 导出 calfCount', typeof fauna.calfCount === 'function');

  const t = bare('worldTick.js');
  ok('1.4 worldTick 真的喂了 SELECTIVE_HUNT_RISK',
    /sig\[D\.SELECTIVE_HUNT_RISK\]\s*=/.test(t));
  ok('1.5 判据是"还在窗口内吗"（用 nowMs - p.selectiveKillAt，不是重算那头是不是母兽）',
    /sig\[D\.SELECTIVE_HUNT_RISK\][\s\S]{0,400}?nowMs\s*-\s*p\.selectiveKillAt/.test(t));

  const w = bare('world.js');
  ok('1.6 刺杀击杀时写入 selectiveKillAt（判据走 fauna，不另写一把尺子）',
    /isMotherWithCalves\(victim\)[\s\S]{0,160}?player\.selectiveKillAt\s*=\s*Date\.now\(\)/.test(w));
  ok('1.7 savePlayer 落盘 selectiveKillAt',
    /selectiveKillAt:\s*player\.selectiveKillAt/.test(w));

  ok('1.8 config 里窗口天数可调',
    /selectiveHuntWindowDays/.test(bare('config.js')));

  const ft = bare('faunaTrapped.js');
  ok('1.9 落坑 victim 真的带上了 sex/band',
    /sex:\s*who \? who\.sex : null/.test(ft) && /band:\s*who \? who\.band : null/.test(ft));
  const fs2 = bare('faunaSpear.js');
  ok('1.10 刺杀减员走 exactLossOpts（与困死共用同一把尺子）',
    /onHerdLoss\(victim\.herdId,\s*1,\s*exactLossOpts\(victim\)\)/.test(fs2));

  const c = bare('neuron/constraints.js');
  ok('1.11 C4 handler 存在', /function handleSelectiveHuntHint/.test(c));
  ok('1.12 ★ C4 是纯叙事（action 为 null，不强制、不禁止玩家再杀）',
    /function handleSelectiveHuntHint[\s\S]{0,400}?action:\s*null/.test(c));
  ok('1.13 CULL_WARNING 轴突接到了这个 handler',
    /case AXONS\.CULL_WARNING[\s\S]{0,80}?handleSelectiveHuntHint/.test(c));
}

// ─────────────────────────────────────────────────────────────
// ② 抽样层
// ─────────────────────────────────────────────────────────────
console.log('== 2. 抽样层：按存量加权，困谁是谁 ==');
const AGE_BANDS = ['calf', 'juvenile', 'adolescent', 'adult', 'elder'];

function mkHerd(ages, id) {
  return {
    id: id || ('h_sel_' + Math.random().toString(36).slice(2, 6)),
    kind: 'mammoth', name: '试群', x: 400, y: 400,
    count: fauna.agesTotal(ages), ages, accum: {}, young: 0,
    status: 'stable', memory: { dangers: [] }
  };
}
{
  const h = mkHerd(fauna.initAges(12));
  const total = fauna.agesTotal(h.ages);
  let bad = 0, fa = 0;
  const N = 6000;
  for (let i = 0; i < N; i++) {
    const r = fauna.sampleIndividual(h);
    if (!r || !AGE_BANDS.includes(r.band) || (r.sex !== 'female' && r.sex !== 'male')) { bad++; continue; }
    const cell = (h.ages[r.sex] || {})[r.band] || 0;
    if (cell <= 0) bad++;                      // ⛔ 抽到空档 = 抽了个不存在的人
    if (r.sex === 'female' && r.band === 'adult') fa++;
  }
  ok('2.1 抽样永不越界（不出 AGE_BANDS / 不抽空档）', bad === 0, 'bad=' + bad);
  const expect = (h.ages.female.adult || 0) / total;
  const got = fa / N;
  ok('2.2 按存量加权（成年母兽命中率 ≈ 其占比）', Math.abs(got - expect) < 0.05,
    'got=' + got.toFixed(3) + ' expect=' + expect.toFixed(3));
  ok('2.3 抽样不改变群的存量（只读）', fauna.agesTotal(h.ages) === total);

  // 只有一个格非空 ⇒ 必中它（"困谁是谁"在极端分布下仍然对）
  const only = mkHerd({ female: { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 2 },
                        male:   { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 0 } });
  let allElder = true;
  for (let i = 0; i < 50; i++) {
    const r = fauna.sampleIndividual(only);
    if (!r || r.band !== 'elder' || r.sex !== 'female') allElder = false;
  }
  ok('2.4 只剩一格 ⇒ 必中那一格', allElder);

  const empty = mkHerd({ female: { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 0 },
                         male:   { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 0 } });
  ok('2.5 空群 ⇒ null（不炸热路径）', fauna.sampleIndividual(empty) === null);
  ok('2.6 h 为 null ⇒ null', fauna.sampleIndividual(null) === null);
}
{
  // 真实链路：走过 trapFromHerd 的 victim 必须带得住身份
  const mammoth = fauna.state.herds.find(h => h.kind === 'mammoth');
  ok('2.7 地图里加载出猛犸群', !!mammoth);
  if (mammoth) {
    const v = fauna.trapFromHerd(mammoth,
      { id: 'pit_sel', name: '猎象陷坑', x: mammoth.x, y: mammoth.y, ownerId: 'o', ownerName: '辰' },
      'direct');
    ok('2.8 落坑 victim 带上 sex', v.sex === 'female' || v.sex === 'male', 'sex=' + v.sex);
    ok('2.9 落坑 victim 带上 band', AGE_BANDS.includes(v.band), 'band=' + v.band);
    ok('2.10 抽中的那一格里有头数（不是凭空造的身份）',
      ((mammoth.ages[v.sex] || {})[v.band] || 0) > 0,
      v.sex + '.' + v.band + '=' + ((mammoth.ages[v.sex] || {})[v.band] || 0));
  }
}

// ─────────────────────────────────────────────────────────────
// ③ 判据层
// ─────────────────────────────────────────────────────────────
console.log('== 3. 判据层：只有"育龄母兽 + 群里还有幼崽"才记 ==');
{
  const withCalf = mkHerd({
    female: { calf: 2, juvenile: 1, adolescent: 1, adult: 2, elder: 1 },
    male:   { calf: 1, juvenile: 1, adolescent: 1, adult: 2, elder: 1 } }, 'h_sel_calf');
  const noCalf = mkHerd({
    female: { calf: 0, juvenile: 1, adolescent: 1, adult: 2, elder: 1 },
    male:   { calf: 0, juvenile: 1, adolescent: 1, adult: 2, elder: 1 } }, 'h_sel_nocalf');
  fauna.state.herds.push(withCalf, noCalf);

  const V = (o) => Object.assign({ herdId: 'h_sel_calf', kind: 'mammoth' }, o);
  ok('3.1 成年母兽 + 群里有崽 ⇒ 记', fauna.isMotherWithCalves(V({ sex: 'female', band: 'adult' })) === true);
  ok('3.2 青年母兽（adolescent，BREEDER_BANDS 内）+ 有崽 ⇒ 记',
    fauna.isMotherWithCalves(V({ sex: 'female', band: 'adolescent' })) === true);
  ok('3.3 ★ 群里没崽 ⇒ 不记',
    fauna.isMotherWithCalves({ sex: 'female', band: 'adult', herdId: 'h_sel_nocalf' }) === false);
  ok('3.4 公象 ⇒ 不记', fauna.isMotherWithCalves(V({ sex: 'male', band: 'adult' })) === false);
  ok('3.5 幼崽 / 少年 / 老象（不在育龄档）⇒ 不记',
    ['calf', 'juvenile', 'elder'].every(b =>
      fauna.isMotherWithCalves(V({ sex: 'female', band: b })) === false));
  ok('3.6 ⛔ 老档 victim（无 sex/band）⇒ 不记（不许猜、不许误报）',
    fauna.isMotherWithCalves(V({})) === false &&
    fauna.isMotherWithCalves(V({ sex: null, band: null })) === false);
  ok('3.7 群已不在（找不到 herdId）⇒ 不记',
    fauna.isMotherWithCalves({ sex: 'female', band: 'adult', herdId: 'h_不存在的群' }) === false);
  ok('3.8 victim 为 null ⇒ 不记', fauna.isMotherWithCalves(null) === false);
  ok('3.9 calfCount 结构口径（雌雄幼崽都算）', fauna.calfCount(withCalf) === 3, 'n=' + fauna.calfCount(withCalf));
  ok('3.10 calfCount 兼容旧扁平结构', fauna.calfCount({ ages: { calf: 4 } }) === 4);
}

// ─────────────────────────────────────────────────────────────
// ④ 减员层：死在账上的就是那一头
// ─────────────────────────────────────────────────────────────
console.log('== 4. 减员层：精确减那一头 / 档位已空则退化 ==');
{
  const h = mkHerd({
    female: { calf: 1, juvenile: 1, adolescent: 1, adult: 3, elder: 1 },
    male:   { calf: 1, juvenile: 1, adolescent: 1, adult: 2, elder: 1 } }, 'h_sel_loss');
  fauna.state.herds.push(h);

  const before = fauna.agesTotal(h.ages);
  const r1 = fauna.onHerdLoss(h.id, 1, { mode: 'target', sex: 'female', band: 'adult' });
  ok('4.1 target 档位有人 ⇒ 减**那一格**', h.ages.female.adult === 2, 'female.adult=' + h.ages.female.adult);
  ok('4.2 只减一头', r1 && r1.killed === 1 && fauna.agesTotal(h.ages) === before - 1);

  // ★ 关键：那一格空了 ⇒ 不能静默减 0（"死了一头"会在账上凭空消失）
  h.ages.female.adult = 0;
  const before2 = fauna.agesTotal(h.ages);
  const r2 = fauna.onHerdLoss(h.id, 1, { mode: 'target', sex: 'female', band: 'adult' });
  ok('4.3 ★ target 档位已空 ⇒ 退化到 trap 口径，仍然减一头（不减 0）',
    r2 && r2.killed === 1 && fauna.agesTotal(h.ages) === before2 - 1,
    'killed=' + (r2 && r2.killed) + ' total=' + fauna.agesTotal(h.ages) + ' before=' + before2);
}
{
  // 困死（tickTrapped）也要精确减那一头
  const h = mkHerd({
    female: { calf: 1, juvenile: 1, adolescent: 1, adult: 2, elder: 1 },
    male:   { calf: 1, juvenile: 1, adolescent: 1, adult: 2, elder: 1 } }, 'h_sel_starve');
  fauna.state.herds.push(h);
  const now = Date.now();
  const base = {
    id: 't_sel', herdId: h.id, herdName: h.name, kind: 'mammoth',
    x: 400, y: 400, pitId: 'p', pitOwnerId: 'o', pitOwnerName: 'x', impact: 'direct',
    stage: 'dying',                                   // 绝望期（TRAP_STAGE_ORDER 末档）
    stageStartedAt: now - 25 * 3600 * 1000,           // ⚠️ 绝望期时长 24h ⇒ 必须推过 24h 才会困死
    trappedAt: now - 25 * 3600 * 1000,
    health: 1, strength: 0, dead: false, escaped: false,
    rescueProgress: 0, deterUntil: 0, updatedAt: now - 60000
  };
  fauna.trapped.length = 0;
  fauna.trapped.push(Object.assign({}, base, { sex: 'female', band: 'adult' }));
  const fa0 = h.ages.female.adult;
  fauna.tickTrapped(now);
  ok('4.4 困死 ⇒ 精确减那一头（成年母象 -1）', h.ages.female.adult === fa0 - 1,
    'female.adult=' + h.ages.female.adult + ' was=' + fa0);

  // 老档 victim（无身份）⇒ 退化、仍然减一头、不炸
  const h2 = mkHerd({
    female: { calf: 0, juvenile: 1, adolescent: 1, adult: 2, elder: 1 },
    male:   { calf: 0, juvenile: 1, adolescent: 1, adult: 2, elder: 1 } }, 'h_sel_legacy');
  fauna.state.herds.push(h2);
  fauna.trapped.length = 0;
  const t2 = fauna.agesTotal(h2.ages);
  fauna.trapped.push(Object.assign({}, base, { id: 't_sel2', herdId: h2.id }));
  let threw = false;
  try { fauna.tickTrapped(now); } catch (e) { threw = true; }
  ok('4.5 老档 victim（无 sex/band）⇒ 退化 trap 口径仍减一头，且不抛异常',
    !threw && fauna.agesTotal(h2.ages) === t2 - 1,
    'total=' + fauna.agesTotal(h2.ages) + ' was=' + t2);
  fauna.trapped.length = 0;
}

// ─────────────────────────────────────────────────────────────
// ⑤ 归一化层
// ─────────────────────────────────────────────────────────────
console.log('== 5. 归一化：bool → 0/100 ==');
{
  const K = D.DENDRITES.SELECTIVE_HUNT_RISK;
  ok('5.1 1 ⇒ 100（gate ≥1 满足）', D.normalize(K, 1) === 100);
  ok('5.2 true ⇒ 100', D.normalize(K, true) === 100);
  ok('5.3 0 ⇒ 0（gate 关 ⇒ 静息）', D.normalize(K, 0) === 0);
  ok('5.4 false ⇒ 0', D.normalize(K, false) === 0);
  ok('5.5 老档 undefined ⇒ 0（不会因为缺字段就误 firing）', D.normalize(K, undefined) === 0);
  ok('5.6 窗口天数从 config 读得到',
    (CONFIG.config.ecosystem && CONFIG.config.ecosystem.selectiveHuntWindowDays) > 0);
}

// ─────────────────────────────────────────────────────────────
// ⑥ 落盘层
// ─────────────────────────────────────────────────────────────
console.log('== 6. 落盘：selectiveKillAt 跨重启保留 ==');
{
  const mkP = (id, extra) => Object.assign({
    id, name: id, role: 'member', x: 300, y: 300,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [], task: null, building: null, craft: null, carveAt: 0,
    online: false, socket: null, pendingNotices: [], createdAt: Date.now(), lastSeen: Date.now()
  }, extra);

  function savedOf(id) {
    const hit = [];
    (function walk(d) {
      for (const f of _vdFs.readdirSync(d)) {
        const p = _vdPath.join(d, f);
        if (_vdFs.statSync(p).isDirectory()) walk(p);
        else if (f === id + '.json') hit.push(p);
      }
    })(SANDBOX);
    return hit.length ? JSON.parse(_vdFs.readFileSync(hit[0], 'utf8')) : null;
  }

  const p1 = mkP('p_sel_hit', { selectiveKillAt: 1234567890 });
  world.savePlayer(p1);
  const s1 = savedOf('p_sel_hit');
  ok('6.1 ★ 杀过带崽母兽 ⇒ 落盘保留了时刻', s1 && s1.selectiveKillAt === 1234567890,
    JSON.stringify(s1 && s1.selectiveKillAt));

  const p2 = mkP('p_sel_clean', {});
  world.savePlayer(p2);
  const s2 = savedOf('p_sel_clean');
  ok('6.2 没杀过 ⇒ 落盘 0（不是 undefined，读档后窗口判定不会算炸）',
    s2 && s2.selectiveKillAt === 0, JSON.stringify(s2 && s2.selectiveKillAt));
}

// ─────────────────────────────────────────────────────────────
// ⑦ 呈现层
// ─────────────────────────────────────────────────────────────
console.log('== 7. 呈现层：纯叙事，零裸数 ==');
{
  const p = {
    id: 'p_sel_hint', name: '辰', role: 'member', x: 300, y: 300,
    life: life.createLifeState({}), inventory: [], selectiveKillAt: Date.now()
  };
  world.state.players.set(p.id, p);
  const ctx = { world: { state: { players: world.state.players } } };
  const r = constraints.handle(AXONS.CULL_WARNING,
    { playerId: p.id, axon: AXONS.CULL_WARNING }, ctx);
  ok('7.1 C4 firing ⇒ 有 notice', typeof r.notice === 'string' && r.notice.length > 0, JSON.stringify(r));
  ok('7.2 ★ 不带 action（纯念头，不替玩家做任何决定）', r.action === null);
  ok('7.3 文案零裸数（铁律 1：无阿拉伯数字）', !/[0-9]/.test(r.notice || ''), r.notice);
  ok('7.4 文案说的是"护着崽的母兽"这件事', /母兽|崽/.test(r.notice || ''), r.notice);
}

console.log(`\n== _verify_selective_hunt 结果：pass=${pass} fail=${fail} ==`);
if (fail) { console.log('RESULT: FAIL'); process.exitCode = 1; }
else console.log('RESULT: OK');
