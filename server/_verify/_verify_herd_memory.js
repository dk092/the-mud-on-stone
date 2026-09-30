'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_herd_memory.js - 猛犸象危险记忆验证（docs/trap-reuse-and-mammoth-memory.md §三）
// 覆盖：落坑记险 / 两天短期记险绕行 / 同地反复损失→永久弃水换道 / 拒绝前进驻足 /
//       鹿群七日即忘 / 老象死亡丢失最旧记忆 / 记忆随 fauna.json 持久化
const world = require('../world');
const fauna = require('../fauna');
const explore = require('../explore');
world.init();

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

const mammoths = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
assert(mammoths.length >= 1, '地图上有活着的猛犸象群（' + mammoths.length + ' 群）');
const h = mammoths[0];
const water = h.circuitWater;
assert(!!water, '该象群有兽道水源：' + (water && water.name || '?'));

console.log('== 1. 落坑记险（trapFromHerd 语义）：亲眼目睹 → weight1，两天记险 ==');
fauna.drainNotices();
const now = Date.now();
fauna.recordDanger(h, water.x, water.y, now);
assert(h.memory.dangers.length === 1, '危险点已记录');
assert(h.memory.dangers[0].weight === 1, '首次记险 weight=1');
assert(fauna.dangerActive(h, h.memory.dangers[0], now) === true, '记险处于活跃期');
let notices = fauna.drainNotices();
assert(notices.some(n => n.type === 'herd_memory' && /绕开/.test(n.text)), '首次记险有"绕开"广播');
assert(notices.every(n => !/[0-9]/.test(n.text.replace(/【荒原】/, ''))), '广播文案无数值');

console.log('== 2. 短期记险绕行：饮水锚点危险 → grazeNear 避让到记险半径外 ==');
{
  // 白天(10:00)：锚点=水源=危险点；游荡目标应避开危险点半径
  const d = new Date(); d.setHours(10, 0, 0, 0);
  const now10 = d.getTime();
  h.updatedAt = now10; h.mode = 'grazing'; h.nextMoveAt = 0;
  fauna.tick(now10, []);
  const dist = explore.distancePx(h.targetX, h.targetY, h.memory.dangers[0].x, h.memory.dangers[0].y);
  assert(dist >= 25, `游荡目标在记险半径外（距离 ${Math.round(dist)}px）`);
}

console.log('== 3. 拒绝前进：行进腿下一站=危险点 → 原地驻足，不推进兽道 ==');
{
  const d = new Date(); d.setHours(6, 0, 0, 0);
  const now6 = d.getTime();
  h.updatedAt = now6; h.mode = 'grazing'; h.nextMoveAt = 0;
  // 行进腿最后一站=水源=危险点
  const lpMorning = [ { x: h.circuit.roost.x, y: h.circuit.roost.y }, ...h.circuit.wps, { x: h.circuit.water.x, y: h.circuit.water.y } ];
  h.circuitIdx = lpMorning.length - 1;
  fauna.drainNotices();
  fauna.tick(now6, []);
  assert(h.memory.holdUntil > now6, '驻足期已设置');
  const stayed = explore.distancePx(h.targetX, h.targetY, h.x, h.y) < 1;
  assert(stayed, '目标=原地（驻足）');
  assert(h.circuitIdx === lpMorning.length - 1, '兽道 index 未推进');
  notices = fauna.drainNotices();
  assert(notices.some(n => n.type === 'herd_refusal' && /不肯再往前走|停住/.test(n.text)), '有"拒绝前进"广播');
}

console.log('== 4. 同地反复损失 → 永久记险 + 弃水换道 ==');
{
  const oldWater = { x: h.circuitWater.x, y: h.circuitWater.y };
  fauna.recordDanger(h, water.x, water.y, Date.now());
  const dg = h.memory.dangers[0];
  assert(dg.weight >= 2 && dg.permanent === true, 'weight≥2 → 永久记险');
  assert(!!h.memory.abandonedWater, '已记下放弃的水源');
  if (h.circuitWater) {
    const wd = explore.distancePx(h.circuitWater.x, h.circuitWater.y, dg.x, dg.y);
    assert(wd > 30, `换道：新水源远离险地（${Math.round(wd)}px）`);
  } else {
    console.log('  info 所有水源均被记险 → 无可用兽道（允许）');
  }
  notices = fauna.drainNotices();
  assert(notices.some(n => n.type === 'herd_memory' && /换|老路/.test(n.text)), '有"换道"广播');
}

console.log('== 5. 记忆淡忘：猛犸两天 / 鹿群七日 ==');
{
  const dg = h.memory.dangers[0];
  assert(fauna.dangerActive(h, dg, Date.now() + 3 * 24 * 3600 * 1000) === true, '永久记险三天后仍活跃');
  // 造一个远处的 weight1 险点验证淡忘
  fauna.recordDanger(h, h.x + 300, h.y + 300, Date.now() - 3 * 24 * 3600 * 1000);
  const dg2 = h.memory.dangers.find(x => !x.permanent);
  assert(fauna.dangerActive(h, dg2, Date.now()) === false, '猛犸 weight1 三天后淡忘');
  // 鹿群
  const deer = fauna.state.herds.find(x => x.kind === 'deer');
  assert(!!deer, '地图上有鹿群');
  fauna.recordDanger(deer, deer.x, deer.y, Date.now() - 6 * 24 * 3600 * 1000);
  const ddg = deer.memory.dangers[0];
  assert(fauna.dangerActive(deer, ddg, Date.now()) === true, '鹿群六天前记险仍活跃');
  assert(fauna.dangerActive(deer, ddg, Date.now() + 2 * 24 * 3600 * 1000) === false, '鹿群八天后即忘');
  assert(fauna.dangerRefusal(deer, { x: ddg.x + 1, y: ddg.y + 1 }, Date.now()) === null, '低记忆鹿群不会"拒绝前进"');
}

console.log('== 6. 永久记险半径更大：35px 处仍拒绝 ==');
{
  const dg = h.memory.dangers[0];
  const probe = { x: dg.x + 35, y: dg.y };
  assert(fauna.dangerRefusal(h, probe, Date.now()) !== null, '永久险地 35px 处仍命中拒绝');
}

console.log('== 7. 老象死亡 → 丢失最旧一段记忆 ==');
{
  // 造一个合成象群做代际记忆测试（测试后移除）
  // ages 用 Level A 后的嵌套结构 {female,male}，count 与 ages 总头数保持一致
  // （避免 onHerdLoss 的升级迁移把不一致的头数塌掉，导致象群被误判灭绝）
  const synth = {
    id: 'herd_synth_memory', mapId: 99990, kind: 'mammoth', name: '合成象群', sizeText: '十余头',
    x: 600, y: 300, homeX: 600, homeY: 300, roamRadius: 130, mode: 'grazing',
    targetX: 600, targetY: 300, nextMoveAt: Date.now() + 3600e3, updatedAt: Date.now(),
    count: 3, capacity: 12,
    ages: { female: { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 2 },
            male:   { calf: 0, juvenile: 0, adolescent: 0, adult: 0, elder: 1 } },
    accum: {}, young: 0, status: 'stable', lifeCheckedAt: Date.now(), stressedUntil: 0,
    goneAt: 0, lastBirthAt: 0, lastDeathAt: 0,
    circuitWater: null, circuit: null, circuitIdx: 0, circuitTravel: false,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
  fauna.state.herds.push(synth);
  fauna.recordDanger(synth, 500, 200, Date.now() - 10 * 24 * 3600 * 1000); // 最旧
  fauna.recordDanger(synth, 700, 400, Date.now());                          // 最新
  assert(synth.memory.dangers.length === 2, '合成象群有两段记忆');
  const elderBefore = (synth.ages.female.elder || 0) + (synth.ages.male.elder || 0);
  fauna.onHerdLoss('herd_synth_memory', 1); // 无 adult/adol → trap 取 elder
  const elderAfter = (synth.ages.female.elder || 0) + (synth.ages.male.elder || 0);
  assert(elderAfter === elderBefore - 1, `老象被抽走（elder ${elderBefore}→${elderAfter}）`);
  assert(synth.memory.dangers.length === 1, '老象死亡丢失最旧记忆');
  assert(synth.memory.dangers[0].x === 700, '保留的是最新记忆');
  // 清理合成群
  const idx = fauna.state.herds.indexOf(synth);
  if (idx >= 0) fauna.state.herds.splice(idx, 1);
}

console.log('== 8. 记忆随 fauna.json 持久化 ==');
{
  const raw = JSON.parse(_vdFs.readFileSync(require('path').join(process.env.MUD_DATA_DIR, 'world', 'fauna.json'), 'utf8'));
  const saved = (raw.herds || []).find(x => x.id === h.id);
  assert(saved && Array.isArray(saved.memory.dangers) && saved.memory.dangers.length >= 1, 'memory.dangers 已落盘');
  assert(saved.memory.dangers.some(d => d.permanent), '永久记险标记落盘');
}

// —— 清理：还原被测象群的记忆（沙箱环境，保持世界干净）——
h.memory = { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 };
const deer = fauna.state.herds.find(x => x.kind === 'deer');
if (deer) deer.memory = { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 };

console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
