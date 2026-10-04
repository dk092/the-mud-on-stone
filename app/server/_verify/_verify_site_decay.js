'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const fs = require('fs');
const os = require('os');
const path = require('path');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

// _verify_site_decay.js —— P1 半成品状态机：风化 / 封存 / 遗弃
const world = require('../world');
const construction = require('../construction');
world.init();
const fakeSocket = { data: {}, emit() {} };

let fail = 0;
function assert(cond, msg) {
  if (cond) console.log('  ok  ' + msg);
  else { fail++; console.log('  FAIL ' + msg); }
}

const DAY = 86400000;
const now = Date.now();

// ---------------------------------------------------------------------------
// 1) 辅助：建一个 scout，落到一个非洞、坡缓的落点，开工一处 big_pit
// ---------------------------------------------------------------------------
console.log('== 1. nearStorage 辅助判定 ==');
assert(construction.nearStorage(100, 100, { shelters: [{ x: 95, y: 95, width: 12, height: 12 }] }) === true,
  '洞旁 20px 内 → 近存储 = true');
assert(construction.nearStorage(500, 500, { shelters: [] }) === false,
  '野地无洞无窖 → 近存储 = false');
// larder 储藏点：用一个临时 store 验证「近窖 = true」
try {
  const larder = require('../larder');
  larder.ensureStore({ id: 'vt_store', x: 800, y: 800, name: '测试堆料点', caveId: 'vt' });
  assert(construction.nearStorage(805, 805, { shelters: [] }) === true, '30px 内有堆料点 → 近存储 = true');
  larder.state.stores = larder.state.stores.filter(s => s.id !== 'vt_store'); // 清掉
} catch (e) { console.log('  (larder 不可用，跳过堆料点分支)', e.message); }

// ---------------------------------------------------------------------------
// 2) 真实指令路径：开工 → 停建 → 进入半成品状态机
// ---------------------------------------------------------------------------
console.log('== 2. 指令路径：开工 → 停建 → 半成品状态 ==');
const r = world.enterWorld(fakeSocket, { name: '测风化', role: 'scout' });
const p = world.state.players.get(r.player.id);
p.task = null;   // 清除自动归家引导任务（startGoHome）
let surveyed = false;
for (const [x, y] of [[100, 250], [120, 260], [150, 240], [80, 280]]) {
  p.x = x; p.y = y;
  world.command(p.id, '踏勘挖坑地');
  if (p.building && p.building.type === 'big_pit') { surveyed = true; break; }
}
assert(surveyed, 'player.building 建立为 big_pit');
world.command(p.id, '开始挖坑');
assert(p.building && p.building.startedAtStage === 1, '开始挖坑已下发（startedAtStage=1）');
const stop = world.command(p.id, '停建陷阱');
assert(p.building && p.building.paused === true, '停建第一次＝歇手（paused）');
assert(['stored', 'deteriorating'].includes(p.building.siteState), '歇手即进入 stored/deteriorating 之一');
assert(p.building.siteValue === 1, '刚歇手 siteValue=1');
assert(typeof p.building.investedEffort === 'number' && p.building.investedEffort >= 0 && p.building.investedEffort <= 1, 'investedEffort 为 [0,1] 数值');
assert(typeof p.building.lastDecayAt === 'number' && p.building.lastDecayAt > 0, 'lastDecayAt 已记账');
assert((stop.lines || []).some(l => /洞口收着|野地|料子/.test(l)), '停建文案点出"靠存储保值 / 野地风化"约束');

// ---------------------------------------------------------------------------
// 3) deteriorating：按真实时间风化（甚至离线也推进）
// ---------------------------------------------------------------------------
console.log('== 3. deteriorating 按真实时间风化（含离线）==');
p.building = { type: 'big_pit', stageIndex: 3, stageStartedAt: 0, startedAtStage: 2, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0, paused: true, siteX: 50, siteY: 50, siteState: 'deteriorating', siteValue: 1, lastDecayAt: now - 10 * DAY, investedEffort: 0.3 };
p.online = false; // 离线也要风化
const evsOffline = world.tickSiteDecay([p], { shelters: [] }, now);
assert(evsOffline.length === 0, '离线玩家不推送事件（无 socket）');
assert(p.building.siteValue < 1 && p.building.siteValue > 0.2, '离线 10 天：残值衰减但未到遗弃线（' + p.building.siteValue.toFixed(3) + '）');
assert(p.building.siteState === 'deteriorating', '仍处 deteriorating');

// ---------------------------------------------------------------------------
// 4) deteriorating 久搁 → 遗弃（abandoned）
// ---------------------------------------------------------------------------
console.log('== 4. 久搁 → 遗弃 ==');
p.building.lastDecayAt = now - 100 * DAY;
p.online = true;
const evsAb = world.tickSiteDecay([p], { shelters: [] }, now);
assert(p.building.siteState === 'abandoned', '残值跌破阈值 → abandoned');
assert(evsAb.length === 1 && /遗弃/.test(evsAb[0].title), '在线遗弃推送【遗弃】事件');
// 遗弃后续接被拦
const resumeAb = world.command(p.id, '踏勘挖坑地');
assert(resumeAb.ok === false && /填平/.test(resumeAb.error), '遗弃工地续接被拦（提示填平）');
// 填平作废
const fill = world.command(p.id, '停建陷阱');
assert(fill.ok === true && p.building === null, '第二次停建＝填平，building 清空');

// ---------------------------------------------------------------------------
// 5) stored：靠存储封存保值（不衰减）
// ---------------------------------------------------------------------------
console.log('== 5. stored 封存保值 ==');
p.building = { type: 'big_pit', stageIndex: 3, stageStartedAt: 0, startedAtStage: 2, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0, paused: true, siteX: 50, siteY: 50, siteState: 'stored', siteValue: 1, lastDecayAt: now - 200 * DAY, investedEffort: 0.5 };
world.tickSiteDecay([p], { shelters: [] }, now);
assert(p.building.siteValue === 1 && p.building.siteState === 'stored', 'stored 跨 200 天残值仍 = 1（保值）');

// ---------------------------------------------------------------------------
// 6) abandoned 稳定：不再变化
// ---------------------------------------------------------------------------
console.log('== 6. abandoned 稳定不变 ==');
p.building = { type: 'big_pit', stageIndex: 3, paused: true, siteX: 50, siteY: 50, siteState: 'abandoned', siteValue: 0.1, lastDecayAt: now - 200 * DAY, investedEffort: 0.2 };
world.tickSiteDecay([p], { shelters: [] }, now);
assert(p.building.siteState === 'abandoned' && Math.abs(p.building.siteValue - 0.1) < 1e-9, 'abandoned 跨 200 天仍稳定（不再变）');

// ---------------------------------------------------------------------------
// 7) tickConstruction 不推进歇手工地（风化由 tickSiteDecay 独占）
// ---------------------------------------------------------------------------
console.log('== 7. tickConstruction 跳过 paused ==');
p.building = { type: 'big_pit', stageIndex: 1, stageStartedAt: now - 100 * DAY, startedAtStage: 1, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0, paused: true, siteX: 50, siteY: 50, siteState: 'deteriorating', siteValue: 0.5, lastDecayAt: now - DAY, investedEffort: 0 };
const tevs = world.tickConstruction([p]);
assert(tevs.length === 0, 'paused 工地 tickConstruction 不产出任何推进事件');

// ---------------------------------------------------------------------------
// 8) 老存档兼容：paused 但无 siteState → 按位置补判
// ---------------------------------------------------------------------------
console.log('== 8. 老存档兼容补判 ==');
p.building = { type: 'big_pit', stageIndex: 2, stageStartedAt: 0, startedAtStage: 1, auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0, paused: true, pausedAt: now - 5 * DAY, siteX: 50, siteY: 50, siteValue: 1, investedEffort: 0.2 };
world.tickSiteDecay([p], { shelters: [] }, now); // 无 siteState + 野地 → 应补判 deteriorating 并立即按 5 天风化
assert(p.building.siteState === 'deteriorating', '老档（无 siteState 野地）→ 补判 deteriorating');
assert(p.building.siteValue < 1, '老档补判后立即按真实流逝风化');

console.log('\nRESULT: ' + (fail === 0 ? 'ALL OK ✅' : fail + ' FAILED'));
process.exit(fail === 0 ? 0 : 1);
