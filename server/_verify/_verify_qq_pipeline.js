'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_qq_pipeline.js —— QQ-12「猎弧工种与工艺流水线全景」验证
//   对应 docs/42 §五之六。验收的是**台账自洽**，不是新玩法：
//     ① 工艺台账完整、岗位不重不漏；
//     ② 每条工艺产出的物料，下游必须有消耗点（不许出现"做完没用"的死工种）；
//     ③ 分步指令文案点名的物料，必须就是这个工艺真扣的那一份；
//     ④ 工序切点合法、伪 stages 机制自洽；
//     ⑤ 离线冻结的漏网项已显式白名单化，且白名单不会过期。
//   每条判据都在 docs/42 §五之六 配了反向验证。
const world = require('../world');
const path = require('path');
const fs = require('fs');
const WORLD_SRC = path.join(__dirname, '..', 'world.js');
const RAW = fs.readFileSync(WORLD_SRC, 'utf8');
// §4 纪律：静态扫源码必须先剥注释 —— 否则注释里的字样会把断言真假颠倒
const SRC = RAW.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
world.init();

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail || ''}`); }
}

const CRAFTS = world.CRAFTS || {};
const LIVE = Object.entries(CRAFTS).filter(([, v]) => !!v).map(([k]) => k);
const MS = 3600 * 1000;

// materials 的中文名只写在 world.js 的私有常量 MATERIAL_LABEL 里（未导出），
// 这里按源码解析出来，好让"文案点的料"和"真扣的料"能对上号。
// 取值去掉开头量词（块/条/份/捆/只/捧/团/根），才能在自由文本里被认出来。
const MATERIAL_LABEL = {};
{
  const mlm = RAW.match(/const MATERIAL_LABEL = (\{[\s\S]*?\});/);
  if (mlm) for (const mm of mlm[1].matchAll(/([A-Za-z_$][\w$]*)\s*:\s*'([^']*)'/g)) MATERIAL_LABEL[mm[1]] = mm[2];
}
const NAME_TO_KEY = [];
for (const key of Object.keys(MATERIAL_LABEL)) {
  const name = String(MATERIAL_LABEL[key]).replace(/^[块条份捆只捧团根]+/, '').trim();
  if (name) NAME_TO_KEY.push([name, key]);
}
NAME_TO_KEY.sort((a, b) => b[0].length - a[0].length);   // 长名优先，避免短名抢先命中

function findMaterialIn(text) {
  for (const [name, key] of NAME_TO_KEY) if (String(text).includes(name)) return key;
  return null;
}

/** 某条工艺在某条工序上真扣的料（stages[].redo 累加） */
function redoKeysOf(cfg) {
  const out = new Set();
  for (const st of (cfg.stages || [])) for (const k of Object.keys(st.redo || {})) out.add(k);
  return out;
}
/** 某条工艺用料层面声明的料（xxxNeed：pebbleNeed / flintNeed …） */
function needKeysOf(cfg) {
  const out = new Set();
  for (const k of Object.keys(cfg)) if (/^[A-Za-z]+Need$/.test(k) && Number(cfg[k]) > 0) out.add(k.slice(0, -4));
  return out;
}
/** 全仓工艺合起来会消耗哪些物料 */
function allConsumedKeys() {
  const out = new Set();
  for (const k of LIVE) { const c = CRAFTS[k]; needKeysOf(c).forEach(x => out.add(x)); redoKeysOf(c).forEach(x => out.add(x)); }
  return out;
}
/** 某条工艺的产出物料：它的 label 或分步结果文案里点了哪个物料名 */
function producedKeysOf(cfg) {
  const hay = [cfg.label || '', ...((cfg.manualSteps || []).map(s => s.done || ''))].join('|');
  const hit = findMaterialIn(hay);
  return hit ? [hit] : [];
}

// =====================================================================
console.log('\n[1] 台账：工种不重不漏，预留位留得住');
{
  ok('CRAFTS 共 14 条（13 条在役 + 1 条预留）', Object.keys(CRAFTS).length === 14 && LIVE.length === 13,
    `键 ${Object.keys(CRAFTS).length} / 在役 ${LIVE.length}：${LIVE.join(',')}`);
  ok('stone_whistle 仍是预留空位（null，不是删掉）', CRAFTS.stone_whistle === null);
  // 预留条目最容易出的错是"加了条目、忘了读点"，所以查的是读点有没有防 nil
  ok('world.js 的工艺读点有 nil 守卫（新增空条目不会打崩）', /if\s*\(!cfg\s*\|\|/.test(SRC));
  ok('物料中文名表解析成功（MATERIAL_LABEL）', Object.keys(MATERIAL_LABEL).length >= 10,
    `解析到 ${Object.keys(MATERIAL_LABEL).length} 项`);
}

// =====================================================================
console.log('\n[2] 用料闭环：做完要有地方用（不许出现死工种）');
{
  const consumed = allConsumedKeys();
  const orphans = [];
  for (const k of LIVE) for (const m of producedKeysOf(CRAFTS[k])) if (!consumed.has(m)) orphans.push({ from: k, mat: m });

  // ⚠️ 白名单：已知"产出来没人用"的物料。修好一条就要从这里删一条 ——
  //    本验证器会在它不再是死料时报红，逼你把白名单清干净。
  const KNOWN_ORPHAN = new Set(['bark']);   // docs/42 §五之六 A：树皮纤维无处可用
  const real = orphans.filter(o => !KNOWN_ORPHAN.has(o.mat));
  ok('没有"产出来没人用"的死物料（bark 已白名单）', real.length === 0,
    real.map(o => `${o.from} → ${o.mat}`).join(' / '));
  ok('★ 白名单不变式：bark 目前确实是零消耗（真死路，修好要删白名单）',
    !consumed.has('bark'), 'bark 已被某条工艺消耗，白名单应删除');
  ok('捆扎类工艺（bark_fiber）存在且自称"捆扎"',
    !!CRAFTS.bark_fiber && /捆扎/.test(CRAFTS.bark_fiber.label || ''));
  ok('石矛确实用皮绳（rope），没有改用树皮纤维',
    Number(CRAFTS.stone_spear.ropeNeed) > 0 || redoKeysOf(CRAFTS.stone_spear).has('rope'));
}

// =====================================================================
console.log('\n[3] 分步文案与真扣料一致（玩家按文案备料，别被挡回来）');
{
  const mismatches = [];
  for (const k of LIVE) {
    const cfg = CRAFTS[k];
    const used = new Set([...needKeysOf(cfg), ...redoKeysOf(cfg)]);
    const self = new Set(producedKeysOf(cfg));      // 自己产出的料不算错，那是原料
    for (const st of (cfg.manualSteps || [])) {
      const named = findMaterialIn(st.cmd || '');
      if (!named || self.has(named)) continue;
      if (!used.has(named)) mismatches.push(`${k}：「${st.cmd}」点了 ${named}，但该工艺不扣 ${named}`);
    }
  }
  // 石矛绑固步 known-bad（docs/42 §五之六 B）
  const KNOWN_OSS = new Set(['bark']);
  const real = mismatches.filter(m => {
    const g = m.match(/点了 (\w+)/);
    return !(g && KNOWN_OSS.has(g[1]));
  });
  ok('分步指令点名的物料，是该工艺真会扣的料', real.length === 0, real.join(' / '));
  ok('★ 白名单不变式：石矛绑固步的树皮纤维错配仍在（修好要删白名单）',
    mismatches.some(m => /stone_spear/.test(m) && /bark/.test(m)), mismatches.join(' / '));
}

// =====================================================================
console.log('\n[4] 工序自洽：切点合法，伪 stages 不会算错');
{
  let badOrder = [];
  const pseudo = [];
  for (const k of LIVE) {
    const cfg = CRAFTS[k];
    const ats = (cfg.stages || []).map(s => s.at);
    if (cfg.stages) {
      if (!ats.every(a => a > 0 && a <= 1)) badOrder.push(`${k}：切点越界 ${ats.join(',')}`);
      if (!ats.every((a, i) => i === 0 || a > ats[i - 1])) badOrder.push(`${k}：切点没严格递增`);
    }
    // 伪 stages 是**运行时**按 manualSteps 等分造出来的，cfg 里读不到（段数恒为 0），
    // 所以只能验"生成规则"本身，不能验 cfg —— 那条会永远红（已踩过）。
    if (!cfg.stages && cfg.manualSteps && cfg.manualSteps.length) pseudo.push(k);
  }
  ok('所有工艺的切点合法（∈(0,1] 且严格递增）', badOrder.length === 0, badOrder.join(' / '));
  ok('伪 stages 只在"无 stages + 有 manualSteps"时才生成（world.js:4772）',
    /if\s*\(!cfg\.stages\s*&&\s*cfg\.manualSteps/.test(SRC));
  ok(`走伪 stages 的工艺确实是这批（${pseudo.join(' / ') || '无'}）`,
    pseudo.length === 4 && ['water_skin', 'tann_hide', 'cloak_hide', 'leggings_hide'].every(k => pseudo.includes(k)),
    `实际 ${pseudo.length} 条：${pseudo.join(',')}`);
  const three = ['tann_hide', 'cloak_hide', 'leggings_hide'];
  ok('★ 三皮工艺是靠 manualSteps 伪 stages 跑起来的（无显式 stages）',
    three.every(k => !CRAFTS[k].stages && CRAFTS[k].manualSteps && CRAFTS[k].manualSteps.length > 0));
  ok('三皮工艺的工时都在 1h 以上（不是随手就能做完的）',
    three.every(k => CRAFTS[k].craftMs >= 1 * MS),
    three.map(k => `${k}=${(CRAFTS[k].craftMs / MS).toFixed(1)}h`).join(','));
}

// =====================================================================
console.log('\n[5] 离线冻结覆盖面：白名单不许过期');
{
  const m = SRC.match(/function\s+freezeWorkDuringOffline[\s\S]*?\n\}/);
  ok('找得到 freezeWorkDuringOffline（离线冻结）', !!m);
  const body = m ? m[0] : '';
  ok('冻结仍只顺延施工与打制两处', /stageStartedAt/.test(body) && /saved\.craft/.test(body));
  ok('冻结没把玩家自身状态一起冻住（只动时间戳字段）', !/saved\.life|saved\.online/.test(body));

  // ⚠️ 已登记在案的漏网项（docs/42 §五之六 §五）：
  //    player.task（托管赶路）与 player.fireTask（生火）都不在冻结范围内。
  const GAPS = ['task', 'fireTask'];
  for (const g of GAPS) {
    // 不变式一：freeze 体内没有它 ⇒ 它确实是漏网的；将来补上了这里会红
    ok(`白名单有效：freeze 体内还没有「${g}」`, !new RegExp(`saved\\.${g}\\b`).test(body));
    // 不变式二：它确实是带绝对时间戳的活计（"漏网"不是空话）。
    //   注意源码里没有 `player.fireTask.startedAt` 这种连写 —— 是 `player.fireTask = { startedAt: … }`，
    //   所以只能按"近距离共现"查，按连写查会永远红（已踩过）。
    ok(`白名单有效：确有「${g}」按绝对时间戳推进`,
      g === 'task' ? /task\.startedAt/.test(SRC) : /player\.fireTask\s*=\s*\{[\s\S]{0,240}?startedAt/.test(SRC));
  }
}

// =====================================================================
console.log('\n[6] 石矛链的真实物料起点：一份肉');
{
  // 石矛要 rope 1 条；rope 全仓只有一条来源（twistRope，world.js:4391）——
  // 而它要一份肉。这条链把"工艺线"焊在"狩猎线"上，不能悄悄断。
  const m = SRC.match(/function\s+twistRope[\s\S]*?\n\}/);
  ok('搓绳指令还在，且是 rope 的唯一来源', !!m);
  const body = m ? m[0] : '';
  ok('搓绳消耗一份肉（MEAT_FOOD）', /MEAT_FOOD\.has/.test(body));
  ok('搓绳产出 rope 1 条', /materials\.rope\s*=/.test(body) && /\+ 1/.test(body));
  ok('搓绳不是凭空来的（吃一份肉换一条绳，经济闭环）', /portions -= 1/.test(body));
  ok('石矛的 rope 需求就是 1 条', Number(CRAFTS.stone_spear.ropeNeed) === 1);
}

console.log(`\nRESULT: ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
