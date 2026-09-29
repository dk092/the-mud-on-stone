'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_transport.js —— 拖架（印第安雪橇）：搬运工具把"注定浪费"变成"收得完"
//   现实锚点：背运 45–50 kg；人力拖曳常态 90–160 kg；拖行 16–24 km/日 ≈ 2–3 km/h。
//   设计结论：拖架把"收得完一头象"的最低人数从 5 人降到 2 人 —— 但**围猎人数曲线不动**
//   （2 人备好工具也收得完，可 2 人根本围不住象）。两把锁各管一段。
const world = require('../world');
const life = require('../life');
const carcass = require('../carcass');
const larder = require('../larder');
const transport = require('../transport');
const CONFIG = require('../config');
const explore = require('../explore');
const skills = require('../skills');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_transport ==');
world.init();

/** 造一个最小可用角色放进世界 */
function mkPlayer(id, x, y) {
  const p = {
    id, name: id, role: 'scout', x, y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [], task: null, building: null, craft: null, carveAt: 0,
    online: true, socket: null, offlineSince: 0, offlineSnapshot: null,
    caretaker: null, pendingConfirm: null, pendingNotices: [], tutorial: null,
    createdAt: Date.now(), lastSeen: Date.now()
  };
  world.state.players.set(id, p);
  return p;
}

const T = CONFIG.config.transport;
const H = CONFIG.config.hunt;

// ======================================================================
// 0) 参数标定：现实量级是否落在合理区间
// ======================================================================
{
  ok('拖架启用', CONFIG.transportEnabled() === true);
  ok('背运上限落在现实负重行军区间（40–60 kg）',
     CONFIG.config.carry.maxKg >= 40 && CONFIG.config.carry.maxKg <= 60, 'got ' + CONFIG.config.carry.maxKg);
  ok('拖曳上限落在人力拖曳常态区间（90–200 kg）',
     T.maxKg >= 90 && T.maxKg <= 200, 'got ' + T.maxKg);
  ok('拖行速度倍率对应 2–3 km/h（步速 4 km/h 的 0.5–0.75）',
     T.speedMul >= 0.5 && T.speedMul <= 0.75, 'got ' + T.speedMul);
  ok('一人一趟 = 背 + 拖 = 200 kg', CONFIG.kgPerHaulerTrip() === 200, 'got ' + CONFIG.kgPerHaulerTrip());
  ok('拖架容量 150 kg ≈ 400 份', CONFIG.travoisPortions() === 400, 'got ' + CONFIG.travoisPortions());
  ok('无拖架时速度倍率 = 1（向后兼容）', CONFIG.haulSpeedMul(false, false) === 1);
  ok('满载拖行比空架慢', CONFIG.haulSpeedMul(true, true) < CONFIG.haulSpeedMul(true, false));
}

// ======================================================================
// 1) 造拖架：工序 / 用料 / 石斧门槛 / 完工产出**世界实体**（不是背包物品）
// ======================================================================
{
  const p = mkPlayer('t_craft', 300, 300);
  world.state.players.clear(); world.state.players.set(p.id, p);

  // 没有石斧 → 拒绝开工
  p.materials = { pebble: 0, flint: 0, wood: 5, rope: 5 };
  const noAxe = world.craftTravois(p.id);
  ok('无石斧 → 拒绝开工（削不动长杆）', noAxe.ok === false, JSON.stringify(noAxe));

  // 有石斧但木杆不够 → 拒绝
  p.inventory = [{ type: 'stone_axe', craftedAt: Date.now(), quality: 'fine', edge: '月弧光洁' }];
  p.materials = { pebble: 0, flint: 0, wood: 1, rope: 5 };
  const noWood = world.craftTravois(p.id);
  ok('木杆不够（1/2）→ 拒绝开工', noWood.ok === false, JSON.stringify(noWood));

  // 备足料 → 开工
  p.materials = { pebble: 0, flint: 0, wood: 5, rope: 5 };
  const started = world.craftTravois(p.id);
  ok('备足料 → 开工成功', started.ok === true && !!p.craft, JSON.stringify(started).slice(0, 120));
  ok('工序表是"削直长杆 → 捆扎框架"',
     !!p.craft && p.craft.type === 'travois');

  // 快进到完工（把 startedAt 拨回去，走真实 advanceCraft → finishCraft）
  // mock Math.random 恒 0.999 跳过打制失手：travois failChance=0.15，失手+无返工料会
  // out_of_material 前功尽弃——本段只测拖架产出链路，不测失手分支（15% flaky 根治）
  const _realRnd = Math.random; Math.random = () => 0.999;
  p.craft.startedAt = Date.now() - p.craft.durationMs - 1;
  world.tickTasks();
  Math.random = _realRnd;
  const mine = transport.attachedOf(p.id);
  ok('完工后产出**世界实体**拖架（而非背包物品）', !!mine, 'attachedOf=null');
  ok('完工后自动挂上肩索（attachedTo = 自己）', !!mine && mine.attachedTo === p.id);
  ok('拖架落在主人脚下', !!mine && mine.x === Math.round(p.x) && mine.y === Math.round(p.y));
  ok('背包里没有多出"拖架"物品', !(p.inventory || []).some(i => i.type === 'travois'));
  ok('新架是空的', !!mine && transport.loadKg(mine) === 0);
  ok('一人同时只拖一架（craft 会先解下旧的）', transport.state.travois.filter(t => t.attachedTo === p.id).length === 1);
}

// ======================================================================
// 2) 容量：150 kg 是硬顶，超载被拒（不是静默变慢）
// ======================================================================
{
  const p = mkPlayer('t_cap', 300, 300);
  world.state.players.clear(); world.state.players.set(p.id, p);
  const t = transport.craft(p);

  const full = transport.addLoad(t, 'meat', '猛犸肉', 400, CONFIG.KG_PER_PORTION);
  ok('装 400 份（=150 kg）成功', full.ok === true && full.loaded === 400, JSON.stringify(full));
  ok('装满后 loadKg = 150', Math.abs(transport.loadKg(t) - 150) < 1e-9, 'got ' + transport.loadKg(t));
  ok('装满后 freePortions = 0', transport.freePortions(t, CONFIG.KG_PER_PORTION) === 0);

  const over = transport.addLoad(t, 'meat', '猛犸肉', 10, CONFIG.KG_PER_PORTION);
  ok('再装 10 份 → 一律拒绝（loaded=0, full=true）',
     over.ok === false && over.loaded === 0 && over.full === true, JSON.stringify(over));
  ok('拒绝后总量仍是 400 份（没被偷偷截断）', transport.loadSummary(t).meat === 400);

  // 只能装下一部分的情形：先清空，装 350，再请求 100 → 只收 50
  t.load = [];
  transport.addLoad(t, 'meat', '猛犸肉', 350, CONFIG.KG_PER_PORTION);
  const partial = transport.addLoad(t, 'meat', '猛犸肉', 100, CONFIG.KG_PER_PORTION);
  ok('剩余空间只够 50 份时，装入 50 并标记 full',
     partial.loaded === 50 && partial.full === true, JSON.stringify(partial));
}

// ======================================================================
// 3) 从尸体**直接上架**：省掉"先塞满背包再倒出来"
// ======================================================================
{
  const p = mkPlayer('t_load', 544, 103);
  world.state.players.clear(); world.state.players.set(p.id, p);
  const t = transport.craft(p);
  const c = carcass.spawn({ kind: 'mammoth', x: 544, y: 103, desc: '一头壮年母象' });
  const before = c.remaining;

  // 分割有限速：先攒够额度（真实里就是"站在那儿割足时辰"）
  p.carveAt = Date.now() - CONFIG.config.butcher.maxBankSec * 1000;
  const r1 = world.command(p.id, '上架 300');
  ok('上架成功', r1.ok === true, JSON.stringify(r1).slice(0, 160));
  ok('架上有了 300 份', transport.loadSummary(t).meat === 300, JSON.stringify(transport.loadSummary(t)));
  ok('尸体剩余相应减少 300 份', c.remaining === before - 300, `before=${before} after=${c.remaining}`);
  ok('肉直接进了皮兜，**没有**占背包', (p.inventory || []).filter(i => i.type === 'food').length === 0);

  // 额度用光 → 拒绝（1:1 真实时间的限速）
  const r2 = world.command(p.id, '上架 10');
  ok('额度用尽 → 续割被拒（分割要时间）', r2.ok === false, JSON.stringify(r2).slice(0, 120));

  // 装到满 → 再上架应给出"要散架"的提示且不报错
  p.carveAt = Date.now() - CONFIG.config.butcher.maxBankSec * 1000;
  world.command(p.id, '上架 200');   // 400 封顶
  p.carveAt = Date.now() - CONFIG.config.butcher.maxBankSec * 1000;
  const r3 = world.command(p.id, '上架 100');
  ok('装满后再上架：给出提示而非静默失败',
     r3.ok === true && Array.isArray(r3.lines) && r3.lines.join('').includes('散'),
     JSON.stringify(r3).slice(0, 180));
}

// ======================================================================
// 4) 装架 / 卸架：皮囊 → 拖架 → 仓（窖）
// ======================================================================
{
  const p = mkPlayer('t_mv', 300, 300);
  world.state.players.clear(); world.state.players.set(p.id, p);
  const t = transport.craft(p);

  // 背上带 100 份鲜肉 → 装架
  world.addFoodToBag(p, 'meat', '猛犸肉', 100);
  const bagBefore = world.state.players.get(p.id).inventory
    .filter(i => i.type === 'food').reduce((s, i) => s + i.portions, 0);
  const rBag = world.command(p.id, '装架');
  const bagAfter = p.inventory.filter(i => i.type === 'food').reduce((s, i) => s + i.portions, 0);
  ok('装架成功', rBag.ok === true, JSON.stringify(rBag).slice(0, 150));
  ok('背包里的 100 份转到架上', transport.loadSummary(t).meat === 100 && bagAfter === 0,
     `bag ${bagBefore}->${bagAfter}, 架=${JSON.stringify(transport.loadSummary(t))}`);

  // 走到岩洞里 → 卸架（洞里的堆放点是"卸架"这一下就地腾出来的，v0.7.21 起不再有公共仓）
  const cave = world.getShelter();
  ok('岩洞坐标可用', !!cave && typeof cave.x === 'number' && typeof cave.y === 'number', JSON.stringify(cave));
  p.x = cave.x; p.y = cave.y;
  ok('（前置）洞挖好了，但里面还没有堆放点（系统不发仓）',
    !larder.get('pile_' + cave.id),
    JSON.stringify(larder.list().map(s => s.id)));
  const rUn = world.command(p.id, '卸架');
  ok('卸架成功', rUn.ok === true, JSON.stringify(rUn).slice(0, 180));
  ok('架上清空', transport.loadSummary(t).meat === undefined && transport.loadKg(t) === 0,
     JSON.stringify(transport.loadSummary(t)));
  // ⚠️ 判据用 `world.storeAt(p)` 而不是 `larder.nearby(...,20)`：堆放点登记在**洞心**，
  //   人站在洞角离洞心 60–70px，旧版那种"20px 半径"的写法在这里永远找不到自己的东西。
  const store = world.storeAt(p).store;
  ok('洞里那摊（卸架时懒建成）收到了 100 份', !!store && larder.stockSummary(store).meat === 100,
     store ? JSON.stringify(larder.stockSummary(store)) : 'no store');
  ok('它是"洞内堆放点"（kind=ground，无归属、人人可取）',
    !!store && store.kind === 'ground' && /^pile_/.test(store.id), store && store.id);

  // 空架卸货 → 明确报错，不是静默
  const rEmpty = world.command(p.id, '卸架');
  ok('空架再卸 → 明确报错', rEmpty.ok === false, JSON.stringify(rEmpty).slice(0, 120));
}

// ======================================================================
// 5) 松架 / 拉起：拖架是**公共工具**（撂在原地，谁都能拖走）
// ======================================================================
{
  const a = mkPlayer('t_a', 200, 200);
  const b = mkPlayer('t_b', 200, 200);
  world.state.players.clear();
  world.state.players.set(a.id, a); world.state.players.set(b.id, b);
  const t = transport.craft(a);
  transport.addLoad(t, 'meat', '猛犸肉', 50, CONFIG.KG_PER_PORTION);

  const rOff = world.command(a.id, '松架');
  ok('松架成功', rOff.ok === true, JSON.stringify(rOff).slice(0, 120));
  ok('松架后没人拖着它', transport.attachedOf(a.id) === null && t.attachedTo === null);
  ok('撂在原地 = 别人也能找到它', transport.nearbyIdle(b.x, b.y, 20) !== null);

  const rOn = world.command(b.id, '拉起');
  ok('另一个人能把这架拖走（公共工具，非私产）', rOn.ok === true && t.attachedTo === b.id,
     JSON.stringify(rOn).slice(0, 130));
  ok('拉起后仍带着原来的货（货跟着架子走）', transport.loadSummary(t).meat === 50);
  ok('同一个人不会同时拖两架',
     world.command(b.id, '拉起').ok === false || transport.state.travois.filter(x => x.attachedTo === b.id).length === 1);
}

// ======================================================================
// 6) 移动联动：拖行更慢（同样时长走更短）、更费体力、位置跟随
// ======================================================================
{
  const p = mkPlayer('t_speed', 300, 300);
  world.state.players.clear(); world.state.players.set(p.id, p);

  // 直接验算：速度倍率真的作用在里程上
  const walk = explore.computeEndPoint(300, 300, '东', 60 * 60 * 1000, 1);
  const drag = explore.computeEndPoint(300, 300, '东', 60 * 60 * 1000, T.speedMul);
  ok('同样 1 小时：拖行里程 = 步行的 0.6 倍',
     Math.abs(drag.distanceMeters / walk.distanceMeters - T.speedMul) < 1e-9,
     `walk=${walk.distanceMeters}m drag=${drag.distanceMeters}m`);
  ok('步行 1 小时 = 4 km', walk.distanceMeters === 4000, 'got ' + walk.distanceMeters);
  ok('拖行 1 小时 = 2.4 km（现实 2–3 km/h）', drag.distanceMeters === 2400, 'got ' + drag.distanceMeters);
  ok('省略 speedMul 时等同旧行为（向后兼容）',
     explore.computeEndPoint(300, 300, '东', 3600000).distanceMeters === 4000);

  // 空架 vs 满载：haulerState 的倍率
  const t = transport.craft(p);
  let hs = world.haulerState(p);
  ok('空架也算"拖着"（倍率 <1）', hs.t !== null && hs.speedMul < 1 && hs.fatigueMul === 1, JSON.stringify(hs));
  transport.addLoad(t, 'meat', '猛犸肉', 100, CONFIG.KG_PER_PORTION);
  hs = world.haulerState(p);
  ok('满载拖行：速度倍率 = transport.speedMul', Math.abs(hs.speedMul - T.speedMul) < 1e-9, 'got ' + hs.speedMul);
  ok('满载拖行：疲劳倍率 >1', hs.fatigueMul === T.fatigueMul && hs.fatigueMul > 1, 'got ' + hs.fatigueMul);

  // 真的走一趟：拖着走 1 小时，坐标推进距离应等于 2400 m / 5 = 480 px
  p.x = 100; p.y = 100;
  world.command(p.id, '东 走 1小时');
  ok('托管赶路：拖行 1 小时的终点 = 起点 + 480px',
     Math.abs(p.task.endX - (100 + 2400 / explore.PX_PER_METER)) < 1,
     'endX=' + (p.task && p.task.endX));
  ok('task 上记了拖运状态（供 tickTasks 结算疲劳）', p.task.dragging === true && p.task.loaded === true);

  // 快进到抵达 → 拖架跟上主人
  p.task.startedAt = Date.now() - p.task.durationMs - 1;
  world.tickTasks();
  world.tickTasks();
  ok('抵达后拖架坐标跟随主人', t.x === Math.round(p.x) && t.y === Math.round(p.y),
     `tv(${t.x},${t.y}) p(${Math.round(p.x)},${Math.round(p.y)})`);
}

// ======================================================================
// 7) 持久化：跨重启仍认得"谁拖着它、架上还剩什么"
// ======================================================================
{
  const p = mkPlayer('t_persist', 321, 222);
  world.state.players.clear(); world.state.players.set(p.id, p);
  const t = transport.craft(p);
  transport.addLoad(t, 'dried_meat', '肉干', 60, CONFIG.KG_PER_PORTION / 3);
  const id = t.id, pos = { x: t.x, y: t.y };

  // 模拟重启：清空内存态，再从磁盘恢复
  transport.state.travois = [];
  transport.restore();
  const back = transport.get(id);
  ok('重启后拖架还在', !!back, 'id=' + id);
  ok('重启后仍认人（attachedTo 保留）', !!back && back.attachedTo === p.id, back ? String(back.attachedTo) : '-');
  ok('重启后货物还在（含脱水重量口径）', !!back && transport.loadSummary(back).dried_meat === 60,
     back ? JSON.stringify(transport.loadSummary(back)) : '-');
  ok('重启后坐标保留', !!back && back.x === pos.x && back.y === pos.y);
  ok('重启后 loadKg 用对口径（60 份肉干 = 7.5 kg）',
     !!back && Math.abs(transport.loadKg(back) - 60 * (CONFIG.KG_PER_PORTION / 3)) < 1e-9,
     back ? String(transport.loadKg(back)) : '-');
}

// ======================================================================
// 8) 死亡释放：拖着架子死掉，架子必须撂下（否则谁也拖不走）
// ======================================================================
{
  const p = mkPlayer('t_dead', 400, 400);
  world.state.players.clear(); world.state.players.set(p.id, p);
  const t = transport.craft(p);
  ok('死前拖着架子', t.attachedTo === p.id);
  p.life.dead = true;
  p.life.deathCause = 'starvation';
  world.finalizeDeath(p);
  ok('死后架子被释放（attachedTo = null）', t.attachedTo === null, String(t.attachedTo));
  ok('死后架子可被他人拖走', transport.nearbyIdle(400, 400, 20) !== null);
}

// ======================================================================
// 9) 定量：拖架把"收得完一头象"的最低人数从 5 人降到 2 人
//    链：① 能不能杀（围猎人数曲线）② 能不能在冻透前把肉全割完（人手 × 携带量 × 往返耗时）
// ======================================================================
{
  // 现实/地图实测量
  const PX_PER_M = explore.PX_PER_METER;
  const DIST_M = 1600;                                  // 岩洞 ↔ 坑位（1.6 km）
  const WALK_MIN = DIST_M / (4000 / 60);                // 空身 4 km/h
  const DRAG_MIN = DIST_M / (4000 * T.speedMul / 60);   // 满载拖行 2.4 km/h
  const EMPTY_MIN = DIST_M / (4000 * CONFIG.haulSpeedMul(true, false) / 60);
  const TOTAL = carcass.EDIBLE_PORTIONS.mammoth;        // 7200 份
  const CARRY = CONFIG.carryPortions();                 // 133
  const TRAV = CONFIG.travoisPortions();                // 400
  const CARVE_PER_MIN_PER_HEAD = 60 / CONFIG.config.butcher.secPerPortion;  // 15 份/分
  const GRACE_MIN = CONFIG.config.butcher.freezeGraceMs / 60000;            // 720 分

  /**
   * 算"把整头象从骨头上割完"需要多少分钟（冻结宽限管的就是这件事）。
   * 每轮：割满一趟能带走的量 → 搬运往返 → 回来接着割。
   */
  function carveOutMinutes(N, withTravois) {
    const perHead = CARRY + (withTravois ? TRAV : 0);
    const cycleCap = N * perHead;
    const rate = CARVE_PER_MIN_PER_HEAD * N;
    const haulMin = withTravois ? (DRAG_MIN + EMPTY_MIN) : (WALK_MIN * 2);
    let carved = 0, t = 0;
    while (carved < TOTAL) {
      const batch = Math.min(cycleCap, TOTAL - carved);
      carved += batch;
      t += batch / rate;                       // 切割本批
      if (carved >= TOTAL) break;              // 最后一批割完即止（搬运可在宽限之后再发生）
      t += haulMin;                            // 搬走、折返
    }
    return t;
  }

  const r = {
    n1: carveOutMinutes(1, false), n2: carveOutMinutes(2, false), n3: carveOutMinutes(3, false), n5: carveOutMinutes(5, false),
    t1: carveOutMinutes(1, true),  t2: carveOutMinutes(2, true),  t3: carveOutMinutes(3, true),  t5: carveOutMinutes(5, true)
  };
  const hr = (m) => (m / 60).toFixed(1) + 'h';
  console.log(`  [账] 一趟往返：空身 ${WALK_MIN.toFixed(0)}分｜拖行 ${DRAG_MIN.toFixed(0)}分＋空架回 ${EMPTY_MIN.toFixed(0)}分`);
  console.log(`  [账] 割完全象所需：1人 ${hr(r.n1)}/${hr(r.t1)}（无拖架/有拖架） 2人 ${hr(r.n2)}/${hr(r.t2)} 3人 ${hr(r.n3)}/${hr(r.t3)} 5人 ${hr(r.n5)}/${hr(r.t5)}　宽限 ${GRACE_MIN / 60}h`);

  ok('无拖架：3 人收不完（超过冻透宽限）', r.n3 > GRACE_MIN, hr(r.n3));
  ok('无拖架：5 人才收得完', r.n5 < GRACE_MIN, hr(r.n5));
  ok('有拖架：2 人收得完（关键结论：门槛 5 → 2）', r.t2 < GRACE_MIN, hr(r.t2));
  ok('有拖架：1 人仍然收不完（拖架不是万能）', r.t1 > GRACE_MIN, hr(r.t1));
  ok('有拖架后人数越多越快（单调）', r.t2 > r.t3 && r.t3 > r.t5);
}

// ======================================================================
// 10) 携带环境按气温结算（v0.5.2 修的真漏洞）+ 转移不得"洗白"保鲜期
//     漏洞原状：v0.5.0 加了温度相关腐坏，却只用在 carcass/larder 上；
//     world.js 里 7 处 isFoodSpoiled 全没传 tempC —— 于是同一个冬天里，
//     "地上的肉能放 60 天，揣进皮囊 24 小时就馊"。整条冬储链被人为掐断。
// ======================================================================
{
  const p = mkPlayer('t_temp', 300, 100);   // y=100 → 北境
  world.state.players.clear(); world.state.players.set(p.id, p);

  const now = Date.now();
  const tNorth = world.ambientHere(p, now);
  const tCave = world.ambientHere({ x: world.getShelter().x, y: world.getShelter().y }, now);
  console.log(`  [温] 北境露天 ${tNorth}℃｜岩洞 ${tCave}℃（洞中比外头暖，故洞里反而存不住）`);
  ok('北境秋季已到冰点以下（严冬更甚）', tNorth <= 0, 'got ' + tNorth);
  ok('岩洞恒温 ≈2℃（比露天暖）', tCave > tNorth, `cave=${tCave} north=${tNorth}`);

  // 30 小时前的肉：按气温（冻结）仍新鲜；按基准时长（24h）早馊了 —— 这正是漏洞所在
  const aged = now - 30 * 3600 * 1000;
  ok('北境的肉 30 小时后仍不算馊（冻结）',
     life.isFoodSpoiled('meat', aged, now, { tempC: tNorth }) === false);
  ok('同一份肉若不传气温则被判馊（= 修复前 world.js 的错判）',
     life.isFoodSpoiled('meat', aged, now) === true);

  // 端到端：world 的「背包」指令必须走带气温的判定（不再出现"发馊"）
  // ⚠️ 前提断言（v0.7.21 补）：从这一版起，"发馊"标记**受 `skills.knowsFoodSafety` 门禁**
  //    （铁律 8 第一类）。若这名角色被判成"不会辨食"，那"没看见发馊"就**不再能证明肉没坏**
  //    —— 断言会变成空洞的真（永远通过）。所以先把前提钉住：他认得辨食。
  //    （本文件的 `mkPlayer` 不写 `tutorial` 字段 ⇒ 走"老档兼容"分支 ⇒ 认得。）
  ok('前提：该角色认得辨食（否则下面那条"没看见发馊"是空洞的真）',
     skills.knowsFoodSafety(p) === true);
  p.inventory = [{ type: 'food', kind: 'meat', label: '猛犸肉', portions: 10, storedAt: aged }];
  const bag = world.command(p.id, '背包');
  ok('「背包」不再把冻着的肉标成发馊', bag.ok === true && !bag.lines.join('').includes('发馊'),
     JSON.stringify(bag.lines || []).slice(0, 160));

  // 转移不洗白：皮囊 → 拖架 → 皮囊，storedAt 必须原样保留
  const t10 = transport.craft(p);
  world.command(p.id, '装架');
  const carried = transport.loadKg(t10) > 0;
  ok('封冻的肉能装上拖架', carried, JSON.stringify(transport.loadSummary(t10)));
  const rUn10 = world.command(p.id, '卸架');   // 不在仓边 → 卸回皮囊
  const backItem = (p.inventory || []).find(i => i.type === 'food' && i.kind === 'meat');
  ok('卸架后回到皮囊', rUn10.ok === true && !!backItem, JSON.stringify(rUn10).slice(0, 160));
  ok('卸架**没有**把收储时刻重置成"刚到手的"（否则反复存取=无限保鲜）',
     !!backItem && Math.abs(backItem.storedAt - aged) < 1000,
     backItem ? `storedAt=${backItem.storedAt} expect≈${aged}` : 'no item');
  ok('转移一圈后仍判定为新鲜（没有因洗白而失真）',
     !!backItem && life.isFoodSpoiled(backItem.kind, backItem.storedAt, Date.now(), world.spoilOpts(p)) === false);
}

console.log(`\n== _verify_transport: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
