'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_construction.js - 陷阱施工链路验证（原 _tmp_construction_test.js 提升）
const world = require('../world');
const learn = require('../learn');
world.init();
Math.random = () => 1; // 确定性：fail = rand<chance，取 1 表示"永远成功"（走成功链路）
const fakeSocket = { data: {}, emit() {} };

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

// 1) 新角色 scout
const r = world.enterWorld(fakeSocket, { name: '测坑', role: 'scout' });
const p = world.state.players.get(r.player.id);
p.task = null;   // 清除自动归家引导任务（startGoHome）
console.log('== 1. 踏勘挖坑地 ==');
// 找一个不在洞里、坡缓的落点：随机试几个坐标
let surveyed = false;
for (const [x, y] of [[100, 250], [120, 260], [150, 240], [80, 280], [200, 250]]) {
  p.x = x; p.y = y;
  const res = world.command(p.id, '踏勘挖坑地');
  if (p.building && p.building.type === 'big_pit') {
    console.log('  选址成功于', x, y, '| 文案首行:', res.lines[0]);
    surveyed = true;
    break;
  }
}
assert(surveyed, 'player.building 建立为 big_pit');
assert(p.building && p.building.stageIndex === 1, '选址后 stageIndex=1（指向挖坑）');

console.log('== 2. 未选址直接喊工序应被拒 ==');
world.command(p.id, '停建陷阱'); // 歇手（QQ-6：工地留在原处），模拟"手上还有活"的状态
const before = world.command(p.id, '运土出坑');
assert(before.ok === false, '未开工喊"运土出坑"被拒');

console.log('== 3. 重新选址 + 开始挖坑 ==');
p.x = 100; p.y = 250;
world.command(p.id, '踏勘挖坑地');
assert(p.building && p.building.stageIndex === 1, '重选后 building 存在');
const dig = world.command(p.id, '开始挖坑');
assert(dig.ok === true, '"开始挖坑" 受理');
assert(p.building && p.building.startedAtStage === 1, '挖坑工序已下发（startedAtStage=1）');
console.log('  开工文案:', dig.lines[0]);

console.log('== 4. 回拨 startedAt 后 tick，应产出里程碑+完工事件 ==');
p.building.stageStartedAt = Date.now() - 12 * 3600 * 1000; // 回拨满 12h
const evs = world.tickConstruction([p]);
const texts = evs.map(e => e.title + ' :: ' + e.lines[0]);
console.log('  tick 事件数:', evs.length);
texts.forEach(t => console.log('   -', t));
assert(evs.length >= 3, '至少产出表土/深壁/T沟里程碑或完工事件');
assert(evs.some(e => e.title.includes('挖坑')), '含挖坑工序事件');
assert(p.building && p.building.stageIndex === 2, '挖坑完成后 stageIndex 推进到运土出坑');
assert(!evs.some(e => e.mark), '挖坑阶段不应写地图 mark（mark 只在验收时）');

console.log('== 5. 死档表注册 & deadfall 选址 ==');
const member = world.enterWorld(fakeSocket, { name: '测阱', role: 'member' });
const q = world.state.players.get(member.player.id);
q.task = null;   // 清除自动归家引导任务（startGoHome）
q.x = 250; q.y = 300;
const surv = world.command(q.id, '看坡设阱');
console.log('  看坡设阱 ok=', surv.ok, '| building=', q.building && q.building.type, '| 文案:', surv.lines[0]);
assert(surv.ok === true, 'deadfall 选址指令受理');
assert(q.building && q.building.type === 'deadfall', 'deadfall building 建立');

console.log('== 6. 停建陷阱：歇手留工地，再发一次才填平（QQ-6 · 中断可续）==');
{
  const r6a = world.command(q.id, '停建陷阱');
  assert(q.building !== null && q.building.paused === true,
    '第一次「停建陷阱」＝歇手：工地留在原处（paused），不删状态');
  assert(r6a.ok === true && (r6a.lines || []).some(l => /接着干/.test(l)),
    '歇手文案当场给出续接指令（下一道工序名）');
  const r6b = world.command(q.id, '停建陷阱');
  assert(r6b.ok === true && q.building === null, '第二次「停建陷阱」＝填平作废：building 清空');
}

console.log('== 7. deadfall 试机关：instant 阶段也要掷 fail ==');
// 手动把 deadfall building 推到末道"试机关"(idx5)
q.building = { type: 'deadfall', stageIndex: 5, stageStartedAt: 0, startedAtStage: 4, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0 };
Math.random = () => 0; // 必失败（0<0.35）→ 误触发
let t1 = world.command(q.id, '试机关');
console.log('  误触发文案:', t1.lines[t1.lines.length - 1]);
assert(q.building && q.building.stageIndex === 5, '误触发后停在"试机关"，等玩家重设');
Math.random = () => 1; // 必成功（1<0.35 false）
let t2 = world.command(q.id, '试机关');
console.log('  重设后完工文案:', t2.lines[t2.lines.length - 1]);
assert(q.building === null, '重设后试机关成功 → 完工');
assert(q.marks.confirmed.some(m => m.type === 'landmark' && m.name === '落石陷阱'),
  '落石陷阱 mark 已写入该玩家私有地图（指令路径直接 push）');
assert(learn.madeCountOf(q, 'deadfall') >= 1,
  'deadfall 完工 → markMade 进 craftState（madeCount ≥ 1）');


console.log('== 8. F2 选址映射：冻窖/熏沟/熏房 judge 直测 ==');
{
  const construction = require('../construction');
  const T = construction.TYPES;
  const cacheJ = T.cache_pit.survey.judge;
  const trenchJ = T.smoke_trench.survey.judge;
  const houseJ = T.smoke_house.survey.judge;
  const noDigits = (obj) => !/[0-9]/.test(obj.member + obj.scout.join(''));

  // 冻窖：陡坎急坡(1166,480 坡27°) → ok=false；北境缓坡(200,150 坡11°) → ok=true
  p.x = 1166; p.y = 480;
  const cBad = cacheJ(p, {});
  assert(cBad.ok === false, '冻窖：陡坎急坡选址 ok=false（坡太急）');
  assert(noDigits(cBad), '冻窖反例文案无裸阿拉伯数字 :: ' + cBad.scout.join('|'));
  p.x = 200; p.y = 150;
  const cGood = cacheJ(p, {});
  assert(cGood.ok === true, '冻窖：北境缓坡选址 ok=true');
  assert(noDigits(cGood), '冻窖正例文案无裸阿拉伯数字 :: ' + cGood.scout.join('|'));

  // 熏沟：白骨河谷低地(1000,540 低洼=1) → ok=true
  p.x = 1000; p.y = 540;
  const tOk = trenchJ(p, {});
  assert(tOk.ok === true, '熏沟：河谷低地选址 ok=true（低洼）');
  assert(noDigits(tOk), '熏沟文案无裸阿拉伯数字 :: ' + tOk.scout.join('|'));

  // 熏房：无洞遮蔽 → ok=false；洞近旁遮蔽 → ok=true
  const hNo = houseJ(p, {});
  assert(hNo.ok === false, '熏房：远离岩洞 ok=false');
  const hOk = houseJ(p, { shelters: [{ x: p.x - 5, y: p.y - 5, width: 12, height: 12 }] });
  assert(hOk.ok === true, '熏房：岩洞近旁背风处 ok=true');
  assert(noDigits(hOk), '熏房正例文案无裸阿拉伯数字 :: ' + hOk.scout.join('|'));
}

console.log('\nRESULT: ' + (fail === 0 ? 'ALL OK ✅' : fail + ' FAILED'));
process.exit(fail === 0 ? 0 : 1);
