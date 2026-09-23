'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_smoke.js —— 火塘 · 熏沟 · 熏房（大型狩猎的"后半场"）
//   要证的两条（对应 v0.5.2 审计 A1 与"冻透墙"）：
//     ① **火解冻透墙**：火塘半径内尸体不冻透（frozenSince 不累积且清零）；
//        半径外照旧 12 小时冻透作废。于是"分割窗口 = 柴烧多久"。
//     ② **熏制解吞吐**：熏沟现场粗制出半干肉（更轻、可放 5 天、可续熏）；
//        熏房量产肉干，但**在场少于 3 人它根本不转**（烟压不住）——"大量合作"是机制必需。
//   另证：入熏留名（A2 的"让谁在养谁可见"）、转移不洗白、燃料守恒、文案不含 Markdown 记号。
//
// 【测试口径的两条纪律（前一轮就是栽在这上面）】
//   1. **时钟必须单调**：`smoke.tick` 把传入的 now 记为 lastTick，往回传会让这一拍静默失效
//      （曾导致"2 人时不累积"假通过）。本文件一律用 advance() 只前进。
//   2. **countNear 必须按坐标过滤**：tick 会对**所有**点调用 countNear，桩函数若无视坐标，
//      一个熏房的在场人数会"隔空"推进到另一个熏房上（曾导致 hs_1 悄悄多出 10 份肉干）。
const world = require('../world');
const life = require('../life');
const carcass = require('../carcass');
const smoke = require('../smoke');
const CONFIG = require('../config');
const explore = require('../explore');
const civ = require('../civilization');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_smoke ==');
world.init();
// #28：熏沟/熏房/入熏均受文明门禁（stage≥2）；验证前先翻档（与 crafts 一致）
civ.setStage(2, 'verify');

function mkPlayer(id, x, y, name) {
  const p = {
    id, name: name || id, role: 'scout', x, y,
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

const S = CONFIG.config.smoke;
const HOUR = 3600 * 1000;
// 严冬正午（北境 y=100 ≈ −24℃），保证"没火必冻透"
const JAN = new Date(2026, 0, 15, 12).getTime();

// 让假时钟可控：这组断言全部围绕"跨 12 小时冻透宽限"，必须钉住 now
const REAL_NOW = Date.now;
let FAKE = JAN;
Date.now = () => FAKE;

/** 唯一的时间推进入口：只前进、且推进即 tick（避免 lastTick 倒退导致静默失效） */
function advance(hours, opts) {
  FAKE += hours * HOUR;
  return smoke.tick(FAKE, opts);
}

/** 生火是**工序**（v0.7.2）：下完指令只是"拢起柴堆开始刮木取火"，火塘还没出现。
 *  要它真的点着，得让工序走够时长 —— 这里把起点退到"已经磨了十来分钟"再推一拍 tick。 */
function finishFire(p) {
  const dur = CONFIG.config.smoke.fireIgniteMs || 10 * 60 * 1000;
  if (!p.fireTask) throw new Error('finishFire: 该角色并不在生火工序中');
  p.fireTask.startedAt = Date.now() - (dur + 1000);
  world.tickTasks();                       // → completeFireTask → smoke.ignite(player, now)
  if (p.fireTask) throw new Error('finishFire: 工序到点却没结算');
}

/** 按坐标过滤的在场者桩：与生产端 world.tickDecay 的 countNear 同语义 */
const tendR = S.tendRadiusPx || S.fireWarmRadiusPx;
function tendersAt(x, y, n, prefix = 'w') {
  const people = [];
  for (let i = 0; i < n; i++) people.push({ id: `${prefix}${i}`, name: `${prefix}${i}`, x: x + i, y });
  return (px, py) => people.filter(q => Math.hypot(q.x - px, q.y - py) <= tendR);
}

// ======================================================================
// 1) 参数标定：三条设施的平衡量是否落在 README §4.8.6 的口径上
// ======================================================================
{
  ok('火塘保温半径 = 45px（≈225m）', S.fireWarmRadiusPx === 45, 'got ' + S.fireWarmRadiusPx);
  ok('1 根枯木 = 1 小时火', S.fireSecPerWood === 3600, 'got ' + S.fireSecPerWood);
  ok('熏沟满批 = 4 人·小时', Math.abs(S.trenchCapacity * S.trenchPersonSecPerPortion / 3600 - 4) < 0.01);
  ok('熏房满批 = 120 人·小时',
     Math.abs(S.houseCapacity * S.housePersonSecPerPortion / 3600 - 120) < 0.01,
     'got ' + (S.houseCapacity * S.housePersonSecPerPortion / 3600));
  ok('熏房最少在场 3 人', S.houseMinTenders === 3);
  ok('熏房满批耗柴 12 根', S.houseWoodPerBatch === 12);
  ok('熏沟转化 1:1（鲜肉 → 半干肉：只脱水，不失热量）',
     S.conversion.trench.in === 1 && S.conversion.trench.out === 1,
     JSON.stringify(S.conversion.trench));
  ok('熏房转化 6:2（鲜肉/半干肉 → 肉干，损耗 ≈50%）',
     S.conversion.house.in === 6 && S.conversion.house.out === 2,
     JSON.stringify(S.conversion.house));
  // 两段式守恒：粗制那一段不额外损耗 ⇒ "先沟后房"必须与"直接进房"总产出一致
  const _direct = CONFIG.smokeYield(60, 'house');
  const _half = CONFIG.smokeYield(60, 'trench');
  const _via = CONFIG.smokeYield(0, 'house', _half);
  ok('两段式（先沟后房）总产出 == 直接熏干', _direct === _via,
     `直接=${_direct} 先沟后房=${_half}→${_via}`);
  ok('半干肉与鲜肉同热量（否则"过一道沟"就是凭空增产）',
     life.FOODS.half_dried.hunger === life.FOODS.meat.hunger,
     `half=${life.FOODS.half_dried.hunger} meat=${life.FOODS.meat.hunger}`);
  ok('熏房效率优于手熏（人·秒/份 更小）',
     S.housePersonSecPerPortion < 10800,
     `house=${S.housePersonSecPerPortion} vs 手熏=10800`);
}

// ======================================================================
// 2) 火塘：生火 → 保温半径 → 添柴 → 烧柴守恒 → 烧尽自灭 → 复燃
// ======================================================================
{
  const p = mkPlayer('u_fire', 300, 100, '辰');
  p.materials.wood = 3;

  // 时钟基准对齐：本组断言要求 tick 从 JAN 起单调推进
  // （smoke.tick 以 lastTick 为原点；把它留在"真实现在"会让 JAN 的推进被判为负数而静默失效）
  smoke.state.lastTick = JAN;

  const r1 = world.command('u_fire', '生火');
  ok('生火指令受理（进入工序，火还没点着）', r1 && r1.ok && !!p.fireTask, JSON.stringify(r1 && r1.error));
  ok('工序未走完时脚下没有火塘', smoke.nearby(300, 100, 5, ['fire']) === null);
  ok('消耗 1 根枯木', p.materials.wood === 2, 'got ' + p.materials.wood);
  finishFire(p);                            // 磨够十来分钟 → 到点点燃
  ok('工序走完即清空 fireTask', p.fireTask === null);

  const f = smoke.nearby(300, 100, 5, ['fire']);
  ok('火塘落在脚下', !!f);
  ok('火塘已点着', smoke.isLit(f));
  ok('点着时就有 1 根在烧（燃 1 小时）', f.burnLeftSec === S.fireSecPerWood, 'left=' + f.burnLeftSec);

  // 保温判定：半径内暖、半径外冷
  ok('灶心处判定为暖', smoke.isWarmAt(300, 100) === true);
  ok('半径内（40px）判定为暖', smoke.isWarmAt(340, 100) === true);
  ok('半径外（60px）判定为冷', smoke.isWarmAt(360, 100) === false);

  // 添柴（先把柴备足，再测燃烧——顺序反了会拿"没柴的火"去算耗柴）
  const added = smoke.feed(f, 5);
  ok('添柴 5 根成功', added === 5, 'got ' + added);
  const woodBeforeCap = f.wood;
  ok('添柴受上限约束（maxFireWood=24），返回值 = 上限 − 已有',
     smoke.feed(f, 999) === 24 - woodBeforeCap, 'wood=' + f.wood);
  ok('柴堆已到上限 24', f.wood === 24, 'wood=' + f.wood);

  // 烧 2 小时：燃料总量应恰好少 2 根（含点着时那根）
  const before = f.wood;
  const fuel0 = smoke.fireSecLeft(f);
  advance(2, { silent: true });
  ok('烧 2 小时后恰好耗 2 根柴', f.wood === before - 2, `before=${before} after=${f.wood}`);
  ok('燃料总量精确减少 2 小时（不多不少一根）',
     Math.abs((fuel0 - smoke.fireSecLeft(f)) - 2 * 3600) < 1,
     `Δ=${fuel0 - smoke.fireSecLeft(f)}s`);
  ok('烧 2 小时后当前这根仍在烧（火仍暖）', f.burnLeftSec > 0 && smoke.isWarmAt(300, 100) === true,
     'left=' + f.burnLeftSec);

  // 烧尽：剩余燃料须在一拍（≤24h 补算上限）之内烧完，故分两拍不必要
  const fuelLeft = smoke.fireSecLeft(f);
  ok('剩余燃料在单拍 24h 补算上限之内', fuelLeft > 0 && fuelLeft <= 24 * 3600, 'left=' + fuelLeft + 's');
  const evOut = advance(24, { silent: false });
  ok('柴尽后火塘熄灭', f.burnLeftSec === 0 && f.wood === 0, `wood=${f.wood} left=${f.burnLeftSec}`);
  ok('产生 fire_out 事件', evOut.some(e => e.type === 'fire_out'), JSON.stringify(evOut.map(e => e.type)));
  ok('灭后不再提供保温', smoke.isWarmAt(300, 100) === false);

  // 复燃：添柴即刻就暖（不必等下一 tick —— 否则"添了柴却还判定为冷"）
  const reAdd = smoke.feed(f, 3);
  ok('灭后添柴 3 根成功', reAdd === 3, 'got ' + reAdd);
  ok('复燃即刻提供保温', smoke.isWarmAt(300, 100) === true, 'left=' + f.burnLeftSec);
}

// ======================================================================
// 3) 核心：火塘解"冻透墙"
// ======================================================================
{
  // —— 对照组：没火 → 12 小时冻透，剩肉作废（既有机制） ——
  const cold = carcass.spawn({ kind: 'mammoth', x: 600, y: 100 });
  cold.killedAt = JAN; cold.lastDecayAt = JAN;
  const evCold = carcass.decay(JAN + 13 * HOUR);
  ok('无火：13 小时后冻透（frozenHard）', cold.frozenHard === true);
  ok('无火：冻透后剩余肉量归零', cold.remaining === 0, 'remaining=' + cold.remaining);
  ok('无火：产生 frozen_waste 事件', evCold.some(e => e.type === 'frozen_waste'));

  // —— 实验组：火塘旁 → 同样 13 小时，一点没冻 ——
  const fp = mkPlayer('u_warm', 200, 100, '辰');
  fp.materials.wood = 20;
  world.command('u_warm', '生火');
  finishFire(fp);                            // 工序化生火：磨完十来分钟才点着
  const fire = smoke.nearby(200, 100, 5, ['fire']);
  smoke.feed(fire, 6);                       // 备足柴：本段要"火一直烧着"
  ok('火塘旁边那具尸体判定为"暖"', smoke.isWarmAt(205, 100) === true);

  const warmC = carcass.spawn({ kind: 'mammoth', x: 205, y: 100 });
  warmC.killedAt = JAN; warmC.lastDecayAt = JAN;
  // 13 小时：横跨 12h 冻透宽限
  const evWarm = carcass.decay(JAN + 13 * HOUR);
  ok('有火：13 小时未冻透', warmC.frozenHard !== true, 'frozenHard=' + warmC.frozenHard);
  ok('有火：frozenSince 未被累积', !warmC.frozenSince, 'frozenSince=' + warmC.frozenSince);
  ok('有火：剩肉仍在（没被冻废）', warmC.remaining > 7000, 'remaining=' + warmC.remaining);
  ok('有火：不产生 frozen_waste 事件', !evWarm.some(e => e.type === 'frozen_waste'));
  ok('有火：仍可下刀（canCarve 通过）', carcass.canCarve(warmC).ok === true);

  // —— 关键：火灭了，倒计时从"火灭那一刻"重新起算，而不是从倒毙起算 ——
  //     这正是"守火的人换来分割时间"的机制表达。
  fire.wood = 0; fire.burnLeftSec = 0;
  const t0 = JAN + 13 * HOUR;
  carcass.decay(t0);                       // 这一拍起，火已灭
  const t1 = t0 + 11 * HOUR;               // 灭后 11 小时：还在 12h 宽限内
  carcass.decay(t1);
  ok('火灭后 11 小时：尚未冻透（倒计时从火灭重算）', warmC.frozenHard !== true);
  const t2 = t0 + 13 * HOUR;               // 灭后 13 小时：越过宽限
  carcass.decay(t2);
  ok('火灭后 13 小时：冻透作废', warmC.frozenHard === true);
}

// ======================================================================
// 4) 熏沟：借火 → 现场粗制半干肉（须紧邻点着的火塘）
// ======================================================================
{
  const p = mkPlayer('u_trench', 100, 100, '辰');
  const tr = smoke.registerTrench({ id: 'tr_1', x: 100, y: 100, ownerId: 'u_trench', ownerName: '辰' });
  ok('熏沟已登记', tr.type === 'trench' && smoke.get('tr_1') === tr);
  ok('熏沟容量 = 60 份', smoke.capacityOf(tr) === 60);

  // 投入 60 份鲜肉（按坐标过滤的在场桩：只有站在沟边的人算数）
  const nearTrench1 = tendersAt(100, 100, 1, 't');
  const dep = smoke.deposit(tr, 'meat', '猛犸肉', 60, JAN, p, JAN);
  ok('入熏 60 份成功', dep.ok && dep.took === 60, JSON.stringify(dep));
  ok('入熏留名（A2：谁在养谁可见）', tr.input[0].byName === '辰', JSON.stringify(tr.input[0].byName));
  ok('入熏记下收储时刻（不洗白）', tr.input[0].storedAt === JAN, 'storedAt=' + tr.input[0].storedAt);
  const dep2 = smoke.deposit(tr, 'meat', '猛犸肉', 10, JAN, p, JAN);
  ok('超容量被截断（60 已是上限）', dep2.took === 0 && dep2.full === true, JSON.stringify(dep2));

  // 没火 → 不推进
  advance(1, { countNear: nearTrench1 });
  ok('缺火：熏沟不推进', tr.progressSec === 0 && tr.lastStall === 'fire', 'stall=' + tr.lastStall);

  // 生火 → 推进
  p.materials.wood = 5;
  world.command('u_trench', '生火');
  finishFire(p);                             // 工序化生火：磨完十来分钟才点着
  const trFire = smoke.litFireNear(100, 100);
  ok('熏沟旁已有明火', !!trFire);
  smoke.feed(trFire, 5);                    // 备柴：本段要让火撑过后面两小时
  advance(2, { countNear: nearTrench1 });
  ok('有火 + 有人在：开始推进', tr.progressSec > 0, 'progress=' + tr.progressSec);

  // 满批需 60×240 = 14400 人·秒；用 forceProgress 精确结算
  const out = smoke.forceProgress(tr, 14400);
  ok('熏沟一批产出 60 份半干肉（1:1 —— 只脱水，份数不变）', out === 60, 'got ' + out);
  ok('投入已清空', smoke.inputTotal(tr) === 0);
  ok('产出为 half_dried', smoke.outputSummary(tr).half_dried === 60, JSON.stringify(smoke.outputSummary(tr)));
  ok('半干肉更轻：同 60 份，22.5 kg → 14.4 kg（减重 36%）',
     Math.abs(60 * world.kgPerPortionOf('meat') - 22.5) < 1e-6 &&
     Math.abs(60 * world.kgPerPortionOf('half_dried') - 14.4) < 1e-6,
     `${(60 * world.kgPerPortionOf('meat')).toFixed(1)} → ${(60 * world.kgPerPortionOf('half_dried')).toFixed(1)} kg`);

  // 换个人再码 → 名字必须跟着换（"谁在养谁"要分得出人）
  const p2 = mkPlayer('u_trench2', 100, 100, '阿岚');
  smoke.deposit(tr, 'meat', '猛犸肉', 5, FAKE, p2, FAKE);
  const names = tr.input.map(i => i.byName);
  ok('换人入熏 → 名字跟着换（谁在养谁分得出）',
     !names.includes('辰') && names.includes('阿岚'), JSON.stringify(names));
}

// ======================================================================
// 5) 熏房：**少于 3 人根本不转**（"大量合作"是机制必需）
// ======================================================================
{
  const hs = smoke.registerHouse({ id: 'hs_1', x: 330, y: 340, ownerId: 'u_house', ownerName: '辰' });
  ok('熏房已登记', hs.type === 'house' && smoke.capacityOf(hs) === 1200);

  smoke.deposit(hs, 'meat', '猛犸肉', 1200, JAN, { id: 'u_house', name: '辰' }, JAN);
  ok('熏房满装 1200 份', smoke.inputTotal(hs) === 1200);

  // 给灶膛备足柴
  smoke.feed(hs, 24);
  const w0 = hs.wood;

  // —— 2 人：不转 ——
  const near2 = tendersAt(330, 340, 2, 'a');
  advance(10, { countNear: near2 });
  ok('只有 2 人：熏房不推进', hs.progressSec === 0, 'progress=' + hs.progressSec);
  ok('只有 2 人：停摆原因 = 人手不足', hs.lastStall === 'tenders', 'stall=' + hs.lastStall);
  ok('只有 2 人：一点柴都不耗', hs.wood === w0, `wood=${hs.wood} vs ${w0}`);

  // —— 3 人：转 ——
  const near3 = tendersAt(330, 340, 3, 'a');
  advance(10, { countNear: near3 });
  ok('满 3 人：开始推进', hs.progressSec > 0, 'progress=' + hs.progressSec);
  ok('满 3 人：不再停摆', hs.lastStall === null, 'stall=' + hs.lastStall);
  ok('满 3 人：按比例耗柴', hs.wood < w0, `wood=${hs.wood} vs ${w0}`);

  // 满批 1200×360 = 432000 人·秒 → 产 400 份肉干
  const out = smoke.forceProgress(hs, 432000);
  ok('熏房一批产出 400 份肉干', out === 400, 'got ' + out);
  ok('产出为 dried_meat', smoke.outputSummary(hs).dried_meat === 400, JSON.stringify(smoke.outputSummary(hs)));
  ok('效率：满批 120 人·小时（vs 手熏 1200 份需 3600 人·小时）',
     S.houseCapacity * S.housePersonSecPerPortion / 3600 === 120);
}

// ======================================================================
// 6) 两段式保存：半干肉 → 肉干（半干肉与鲜肉同热量，按同一条 6:2 折算）
// ======================================================================
{
  const hs = smoke.registerHouse({ id: 'hs_2', x: 335, y: 345, ownerId: 'u_house2', ownerName: '辰' });
  smoke.feed(hs, 24);
  smoke.deposit(hs, 'half_dried', '半干肉', 60, JAN, { id: 'u_house2', name: '辰' }, JAN);
  const out = smoke.forceProgress(hs, 60 * S.housePersonSecPerPortion);
  ok('60 份半干肉续熏 → 20 份肉干（与直接熏 60 份鲜肉同产）', out === 20, 'got ' + out);

  // —— 守恒：鲜肉 60 分两段走，与一步直达，终点必须完全相同 ——
  const hs2 = smoke.registerHouse({ id: 'hs_2b', x: 340, y: 345, ownerId: 'u_house3', ownerName: '辰' });
  smoke.feed(hs2, 24);
  smoke.deposit(hs2, 'meat', '猛犸肉', 60, JAN, { id: 'u_house3', name: '辰' }, JAN);
  const direct = smoke.forceProgress(hs2, 60 * S.housePersonSecPerPortion);
  ok('「先沟后房」与「直接熏干」终点一致（粗制不掉热量）', direct === out,
     `直接=${direct} vs 两段=${out}`);
}

// ======================================================================
// 7) 半干肉的属性与"转移不洗白"
// ======================================================================
{
  const shelfMeat = life.spoilDurationMs('meat', 10);
  const shelfHalf = life.spoilDurationMs('half_dried', 10);
  const shelfDry = life.spoilDurationMs('dried_meat', 10);
  ok('半干肉比鲜肉耐放', shelfHalf > shelfMeat, `${shelfHalf} vs ${shelfMeat}`);
  ok('半干肉不如肉干耐放（是中间产物，不是终品）', shelfHalf < shelfDry, `${shelfHalf} vs ${shelfDry}`);
  ok('半干肉基准保质 ≈5 天', Math.abs(shelfHalf / 86400000 - 5) < 0.01, 'got ' + shelfHalf / 86400000);
  ok('半干肉与鲜肉同热量（45）：粗制只脱水、不掉热量',
     life.FOODS.half_dried.hunger === 45 && life.FOODS.meat.hunger === 45);
  ok('肉干更浓（68 > 45）——重度脱水之后才浓缩',
     life.FOODS.dried_meat.hunger === 68);
  ok('半干肉比鲜肉轻（0.24 vs 0.375 kg/份 = 0.64×）',
     Math.abs(world.kgPerPortionOf('half_dried') - 0.24) < 1e-6 &&
     Math.abs(world.kgPerPortionOf('meat') - 0.375) < 1e-6,
     `${world.kgPerPortionOf('half_dried')} / ${world.kgPerPortionOf('meat')}`);
  ok('半干肉与肉干都比鲜肉轻，且肉干最轻（0.24 > 0.125）',
     world.kgPerPortionOf('half_dried') > world.kgPerPortionOf('dried_meat'));
  ok('热量密度随脱水单调递增（鲜肉 < 半干 < 肉干）',
     Math.abs(life.FOODS.meat.hunger) / 0.375 <
     Math.abs(life.FOODS.half_dried.hunger) / 0.24 &&
     Math.abs(life.FOODS.half_dried.hunger) / 0.24 <
     Math.abs(life.FOODS.dried_meat.hunger) / 0.125,
     `${(45/0.375).toFixed(0)} < ${(45/0.24).toFixed(0)} < ${(68/0.125).toFixed(0)} 饱腹/kg`);

  // 转移不洗白：从熏制点取出的成品，必须带着**出批时刻**（而不是"取出的那一刻"）
  const tr = smoke.get('tr_1');
  const before = smoke.outputTotal(tr);
  ok('熏沟里还有成品可取', before > 0, 'out=' + before);
  const madeAt = tr.output.slice().sort((a, b) => (a.storedAt || 0) - (b.storedAt || 0))[0].storedAt;
  const p = mkPlayer('u_take', 100, 100, '辰');
  const r = world.command('u_take', '取熏');
  ok('取熏成功', r && r.ok, JSON.stringify(r && r.error));
  const got = (p.inventory || []).find(i => i.kind === 'half_dried');
  ok('半干肉进了皮囊', !!got, JSON.stringify(p.inventory));
  ok('取出的半干肉带着出批时刻（没被洗成"刚到手的"）',
     !!got && Math.abs(got.storedAt - madeAt) < 1000,
     `storedAt=${got && got.storedAt} vs 出批=${madeAt}`);
  ok('出批时刻确实早于取出时刻（否则这条断言是空的）', madeAt < FAKE, `madeAt=${madeAt} now=${FAKE}`);
}

// ======================================================================
// 8) 指令层：装熏 / 查看熏制 / 添柴 的双档与不出现数字 / 不出现 Markdown 记号
// ======================================================================
{
  const p = mkPlayer('u_cmd', 330, 340, '辰');
  p.inventory = [{ type: 'food', kind: 'meat', label: '猛犸肉', portions: 30, storedAt: JAN }];
  const r1 = world.command('u_cmd', '装熏');
  ok('装熏成功', r1 && r1.ok, JSON.stringify(r1 && r1.error));
  const hs = smoke.nearbyAll(330, 340, 20, ['house']);
  ok('附近确有熏房可装', hs.length > 0);
  const r2 = world.command('u_cmd', '查看熏制');
  ok('查看熏制成功', r2 && r2.ok, JSON.stringify(r2 && r2.error));
  const txt = (r2 && r2.lines || []).join('\n');
  ok('查看熏制文案不含裸"份"（审计 A3）', !/\d+\s*份/.test(txt), txt.slice(0, 160));
  ok('查看熏制文案不含"人·小时"', !/人·小时/.test(txt), txt.slice(0, 160));
  ok('查看熏制文案不含 Markdown 记号（协议是纯文本）', !/\*\*/.test(txt), txt.slice(0, 200));
  ok('scout 档能看见"谁码的"（入熏留名可读）', /码进去的/.test(txt), txt.slice(0, 200));

  // member 档：同一设施给直白结论
  p.role = 'member';
  const r3 = world.command('u_cmd', '查看熏制');
  const txtM = (r3 && r3.lines || []).join('\n');
  ok('member 档文案也成功返回', r3 && r3.ok);
  ok('双档确实不同（scout ≠ member）', txtM !== txt, '两者相同');
  ok('member 档也不含 Markdown 记号', !/\*\*/.test(txtM), txtM.slice(0, 160));
  p.role = 'scout';
}

// ======================================================================
// 9) 人数门槛的边界：2 人 vs 3 人交替（用远处一座独立熏房，避免串味）
// ======================================================================
{
  const hs = smoke.registerHouse({ id: 'hs_3', x: 600, y: 400, ownerId: 'u_b', ownerName: '辰' });
  smoke.feed(hs, 24);
  smoke.deposit(hs, 'meat', '猛犸肉', 120, JAN, { id: 'u_b', name: '辰' }, JAN);
  advance(1, { countNear: tendersAt(600, 400, 2, 'b') });
  const p2 = hs.progressSec;
  advance(1, { countNear: tendersAt(600, 400, 3, 'b') });
  const p3 = hs.progressSec;
  ok('2 人时不累积（边界严格）', p2 === 0, 'progress=' + p2);
  ok('补到 3 人立刻开动', p3 > 0, 'progress=' + p3);
  ok('远处的熏房没被这伙人"隔空"推进（countNear 按坐标过滤）',
     smoke.get('hs_1').progressSec === 0 && smoke.inputTotal(smoke.get('hs_1')) === 30,
     `hs_1 progress=${smoke.get('hs_1').progressSec} input=${smoke.inputTotal(smoke.get('hs_1'))}`);
}

// ======================================================================
// 10) 持久化：火塘与熏制点跨重启仍在
// ======================================================================
{
  smoke.save();
  const beforeFires = smoke.all().filter(p => p.type === 'fire').length;
  const beforePts = smoke.all().filter(p => p.type !== 'fire').length;
  const hsBefore = JSON.stringify(smoke.outputSummary(smoke.get('hs_1')));
  smoke.state.points = [];
  smoke.restore();
  const afterFires = smoke.all().filter(p => p.type === 'fire').length;
  const afterPts = smoke.all().filter(p => p.type !== 'fire').length;
  ok('重启后火塘数量不变', afterFires === beforeFires, `${beforeFires} → ${afterFires}`);
  ok('重启后熏制点数量不变', afterPts === beforePts, `${beforePts} → ${afterPts}`);
  const hs = smoke.get('hs_1');
  ok('重启后熏房成品保留', !!hs && smoke.outputSummary(hs).dried_meat === 400,
     hs ? JSON.stringify(smoke.outputSummary(hs)) : 'gone');
  ok('重启后成品总量与重启前一致', JSON.stringify(smoke.outputSummary(hs)) === hsBefore,
     `${hsBefore} → ${hs ? JSON.stringify(smoke.outputSummary(hs)) : 'gone'}`);
}

// ======================================================================
// 11) 存量叙事口径（审计 A3）：玩家可见文案不含"裸份 + 数字"
//     —— 口径统一在叶子模块 server/quant.js；这里对**每个叙事出口**逐一体检。
// ======================================================================
{
  const quant = require('../quant');
  const larder = require('../larder');
  const transport = require('../transport');
  const member = { role: 'member', x: 400, y: 100 };
  const scout = { role: 'scout', x: 400, y: 100 };
  const NAKED = /\d+\s*份/;

  const bags = [0, 2, 8, 30, 90, 300].map(n => quant.bagWord(n));
  const carves = [0, 2, 6, 20, 80, 500].map(n => quant.carveWord(n));
  const fills = [[0, 100], [10, 100], [40, 100], [80, 100], [100, 100]].map(([u, c]) => quant.fillWord(u, c));
  ok('bagWord 全档无数字', !bags.some(w => /\d/.test(w)), bags.join('/'));
  ok('carveWord 全档无数字', !carves.some(w => /\d/.test(w)), carves.join('/'));
  ok('fillWord 全档无数字', !fills.some(w => /\d/.test(w)), fills.join('/'));
  ok('carveWord 与 bagWord 分离（动词短语与名词短语不能混用）',
     quant.bagWord(2) !== quant.carveWord(2), `${quant.bagWord(2)} / ${quant.carveWord(2)}`);
  ok('fillWord 端点：空仓=空着、满仓=塞得满满当当',
     quant.fillWord(0, 100) === '空着' && quant.fillWord(100, 100) === '塞得满满当当');
  ok('fireWord 单调（灭<将灭<还旺<正旺）',
     quant.fireWord(0) === '灭' && quant.fireWord(120) === '将灭' &&
     quant.fireWord(900) === '还旺' && quant.fireWord(3600) === '正旺');

  // 熏制点（含房里的成品 + 火塘余焰）
  const hp = smoke.get('hs_1');
  const txtHouse = smoke.describe(hp, scout, Date.now()).concat(smoke.describe(hp, member, Date.now())).join(' ');
  ok('查看熏制（scout + member）不含裸"份"', !NAKED.test(txtHouse), txtHouse.slice(0, 140));
  const fp = smoke.all().find(p => p.type === 'fire');
  if (fp) {
    const txtFire = smoke.describe(fp, scout, Date.now()).concat(smoke.describe(fp, member, Date.now())).join(' ');
    ok('查看火（scout + member）不含裸"份"', !NAKED.test(txtFire), txtFire.slice(0, 140));
  }

  // 仓廪：公共物**只说状态、不报存量**（A2 的治理前提就是"不给账"）
  // 【v0.7.21】系统不再预置公共仓 ⇒ 这里自己造一摊（kind:'ground'），口径与洞内堆放点一致
  const store = larder.ensureStore({ id: 'pile_verify_smoke', kind: 'ground', name: '验证洞·堆放点', x: 330, y: 340 });
  larder.deposit(store.id, 'meat', 37, Date.now());
  const txtStore = larder.describe(store, scout).concat(larder.describe(store, member)).join(' ');
  ok('查看粮仓（scout + member）不含裸"份"', !NAKED.test(txtStore), txtStore.slice(0, 140));
  ok('查看粮仓确实报了"状态"而非数字（含 fillWord 词）',
     fills.some(w => txtStore.includes(w)), txtStore.slice(0, 140));

  // 尸体割肉反馈
  const cc = carcass.spawn({ kind: 'mammoth', x: 500, y: 500 });
  const txtCarve = carcass.carveFeedback(cc, 6, scout).concat(carcass.carveFeedback(cc, 6, member)).join(' ');
  ok('割肉反馈（scout + member）不含裸"份"', !NAKED.test(txtCarve), txtCarve.slice(0, 140));

  // 拖架
  const tv = transport.craft({ id: 'q_tv', name: '辰', x: 500, y: 500 });
  transport.addLoad(tv, 'meat', '生肉', 120, 0.375);
  const txtTv = transport.describe(tv, scout).concat(transport.describe(tv, member)).join(' ');
  ok('查看拖架（scout + member）不含裸"份"', !NAKED.test(txtTv), txtTv.slice(0, 140));
  const txtLoad = transport.loadFeedback(tv, 120, false).join(' ');
  ok('装架反馈不含裸"份"', !NAKED.test(txtLoad), txtLoad.slice(0, 140));
}

Date.now = REAL_NOW;

console.log(`\n== _verify_smoke: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
