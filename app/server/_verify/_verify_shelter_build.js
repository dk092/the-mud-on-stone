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
//        - ⛔ **不**自动发仓（v0.7.21 用户定案"游戏初期不设置公共粮仓"，旧 registerShelterStore 已删）
//          —— 洞里那摊东西要**玩家真往里放**才出现（懒创建）；本文件顺带走一遍"挖成 → 能存了"。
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

// ---- ③b 洞挖成后：**系统不发仓**，但"人能往里放东西了"（懒创建 + 洞口也够得着）----
// 【v0.7.21 用户定案】"游戏初期不设置公共粮仓，玩家自己的洞穴内的东西，任何人都可以拾取。"
//   ⇒ 世界启动、洞开凿完成，这两处都**不再**自动登记储藏点；唯一的诞生地是"有人真放下东西"。
ok('挖成后洞里仍然什么都没有（系统不发仓）', larder.nearby(CAVE_CX, CAVE_CY, 60).length === 0,
  JSON.stringify(larder.list().map(s => s.id)));

const g = mkPlayer('pile_1', 180 + 1, 500 + 1);   // 站在洞**角上**：离洞心 ≈32px
g.inventory = [{ type: 'food', kind: 'meat', label: '兽肉', portions: 5, storedAt: Date.now() }];
{
  const rPut = world.command(g.id, '存窖');
  ok('洞里「存窖」成功（就地腾出一摊）', rPut && rPut.ok === true, JSON.stringify(rPut).slice(0, 140));
  const pile = larder.get('pile_' + CAVE_ID);
  ok('堆放点懒建成，id 绑该洞（一洞一堆）', !!pile && pile.kind === 'ground' && pile.id === 'pile_' + CAVE_ID,
    pile && pile.id);
  ok('堆放点落在洞心', !!pile && pile.x === CAVE_CX && pile.y === CAVE_CY, pile && (pile.x + ',' + pile.y));
  ok('吃食真进了那摊', !!pile && larder.stockSummary(pile).meat === 5, pile && JSON.stringify(larder.stockSummary(pile)));
  ok('身上那几份已卸下', g.inventory.filter(i => i.type === 'food').length === 0);

  // ★ 这条钉的是旧版的一个坑：堆放点登记在**洞心**，而洞是 40×50 的矩形 —— 站在洞角离洞心
  //   ≈32px，旧版 `larder.nearby(20)` **永远够不着自己洞里的东西**。判据改成"人在哪个洞里"。
  ok('站在洞里就够得着洞中的堆放点（不受 20px 半径限制）', world.storeAt(g).store === pile);
  const rInspect = world.command(g.id, '盘点');
  ok('「盘点」读得到', rInspect && rInspect.ok === true, JSON.stringify(rInspect).slice(0, 140));
  const rTake = world.command(g.id, '取窖 肉');
  // ⚠️ 判据写 `!(x > 0)` 而不是 `=== 0`：取空之后 stockSummary 里**没有 meat 这个键**
  //   （`{}.meat === undefined`），写成 `=== 0` 会永远失败 —— 本项目栽过同类"断言写反"的坑。
  ok('「取窖」取得回（那摊清空、肉回到身上）',
    rTake && rTake.ok === true && !(larder.stockSummary(pile).meat > 0)
      && g.inventory.filter(i => i.type === 'food').reduce((s, i) => s + i.portions, 0) === 5,
    JSON.stringify(larder.stockSummary(pile)));

  // 半成品洞（1007 东南谷洞）里还不能存：没挖完的洞不挡风，也不进 whichCave
  const h = mkPlayer('pile_half', 2100 + 1, 1280 + 1);
  h.inventory = [{ type: 'food', kind: 'meat', label: '兽肉', portions: 2, storedAt: Date.now() }];
  const rHalf = world.command(h.id, '存窖');
  ok('半成品洞里「存窖」被拒（洞还没挖完）', rHalf && rHalf.ok === false, JSON.stringify(rHalf).slice(0, 120));
  ok('半成品洞也没被凭空建出一摊', larder.get('pile_res_1007') === null);
}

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
