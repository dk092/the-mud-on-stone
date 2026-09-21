'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_shelter_build.js —— 半成品洞施工状态机（P3）
//   要证的几条（对应 README §十五 #1「半成品洞施工状态机」）：
//     ① 远处的半成品洞无法开工（survey 判否）；走近后才能「勘洞」（survey 判可，记录 shelterId）。
//     ② 工序推进（清碎石 → 扩洞膛 → 支顶加固 → 封挡风墙 → 验收）按 1:1 真实时间推进。
//     ③ 完工把该洞 halfBuilt 翻 false，并入庇护所体系：
//        - world.getShelters() 含之、getHalfBuiltShelters() 弃之；
//        - world.inCave(洞心) 由 false 变 true（可归洞 / 御敌）；
//        - 自动登记一处岩洞公共仓（可存粮）。
//     ④ 持久化：shelters_done.json 落盘；重启（world.init 二次）后该洞仍为非半成品。
//
// 【测试口径】构造真实工序时长（跨日），靠"回拨 stageStartedAt + 跑一拍 tick"瞬时完成单道工序，
// 不必真等数小时。与既有 construction 框架的 1:1 真实时钟一致，不引入可注入时钟。
const world = require('../world');
const life = require('../life');
const construction = require('../construction');
const larder = require('../larder');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_shelter_build ==');
world.init();

// 西风荒洞：map.json id 1006，矩形 (180,500,40×50)，洞心约 (200,525)
const CAVE_ID = 'res_1006';
const CAVE_CX = 180 + 40 / 2, CAVE_CY = 500 + 50 / 2;

function mkPlayer(id, x, y) {
  const p = {
    id, name: id, role: 'member', x, y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [{ type: 'stone_axe' }], // 支顶加固需要石斧
    task: null, building: null, craft: null, carveAt: 0,
    online: true, socket: null, offlineSince: 0, offlineSnapshot: null,
    caretaker: null, pendingConfirm: null, pendingNotices: [], tutorial: null,
    createdAt: Date.now(), lastSeen: Date.now()
  };
  world.state.players.set(id, p);
  return p;
}

const DAY = 24 * 3600 * 1000;

// ---- 前置断言：类型已注册、初始为半成品 ----
ok('SHELTER_FINISH 已注册到工序表', !!construction.TYPES.shelter_finish);
ok('初始：西风荒洞为半成品（不在完整洞列表）', !world.getShelters().some(s => s.id === CAVE_ID));
ok('初始：西风荒洞属于半成品列表', world.getHalfBuiltShelters().some(s => s.id === CAVE_ID));
ok('初始：洞心不在庇护区内（半成品不算）', world.inCave(CAVE_CX, CAVE_CY) === false);

// ---- ① 远处无法开工（survey "不宜" 仍返回 ok:true，但不会创建 building）----
const far = mkPlayer('far_1', 1200, 744); // 远离两处半成品洞
const rFar = world.command(far.id, '勘洞');
ok('远处「勘洞」未开工（building 不创建）', rFar && rFar.ok === true && far.building === null);
ok('远处「勘洞」给出"不宜"提示', rFar && /远|没有待开凿|走近/.test((rFar.lines || []).join('')));

// ---- ① 走近后才能开工 ----
const p = mkPlayer('near_1', CAVE_CX, CAVE_CY);
const rNear = world.command(p.id, '勘洞');
ok('洞旁「勘洞」返回 ok:true', rNear && rNear.ok === true);
ok('开工后 building.type = shelter_finish', p.building && p.building.type === 'shelter_finish');
ok('开工后记录 shelterId = 西风荒洞', p.building && p.building.shelterId === CAVE_ID,
   p.building && p.building.shelterId);

// ---- ② 工序推进（回拨时钟 + 跑一拍，逐道完成）----
const STAGES = ['清碎石', '扩洞膛', '支顶加固', '封挡风墙'];
for (const stName of STAGES) {
  const r = world.command(p.id, stName);
  ok(`工序「${stName}」开工 ok`, r && r.ok === true);
  // 回拨当前工序起点，使其瞬时"到时"，再跑一拍 tick 完成本道
  if (p.building) {
    p.building.stageStartedAt = Date.now() - 10 * DAY;
    p.building.startedAtStage = p.building.stageIndex;
    p.building.mileIdx = 0;
    world.tickConstruction([p]);
  }
}
// 末道验收（instant）
const rAccept = world.command(p.id, '验收');
ok('末道「验收」ok', rAccept && rAccept.ok === true);
ok('完工后 building 置空', p.building === null);

// ---- ③ 完工并入庇护所体系 ----
const sh = world.state.shelters.find(s => s.id === CAVE_ID);
ok('该洞 halfBuilt 已翻 false', sh && sh.halfBuilt === false);
ok('并入完整洞列表（getShelters 含之）', world.getShelters().some(s => s.id === CAVE_ID));
ok('移出半成品列表（getHalfBuiltShelters 弃之）',
   !world.getHalfBuiltShelters().some(s => s.id === CAVE_ID));
ok('洞心 now 在庇护区内（可归洞/御敌）', world.inCave(CAVE_CX, CAVE_CY) === true);
ok('自动登记岩洞公共仓（可存粮）', !!larder.get('larder_cave_' + CAVE_ID));

// ---- ④ 持久化落盘 ----
let persisted = false;
try {
  const data = JSON.parse(_vdFs.readFileSync(_vdPath.join(SANDBOX, 'world', 'shelters_done.json'), 'utf8'));
  persisted = Array.isArray(data.ids) && data.ids.includes(CAVE_ID);
} catch (e) {}
ok('shelters_done.json 落盘且含该洞 id', persisted);

// ---- ④ 重启后仍为非半成品（重载 loadMap 翻转）----
world.init();
ok('重启后仍在完整洞列表', world.getShelters().some(s => s.id === CAVE_ID));
ok('重启后仍不在半成品列表', !world.getHalfBuiltShelters().some(s => s.id === CAVE_ID));
ok('重启后洞心仍在庇护区内', world.inCave(CAVE_CX, CAVE_CY) === true);

console.log(`\n== _verify_shelter_build 结果：${pass} 通过 / ${fail} 失败 ==`);
process.exit(fail ? 1 : 0);
