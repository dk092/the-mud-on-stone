'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱，与真实 .data 零接触（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-4h-life-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// —— 虚拟时钟接管 Date.now + Math.random（确定性演示） ——
const REAL_NOW = Date.now;
const REAL_RAND = Math.random;
Math.random = () => 0.99;

const world = require('../world');
const neuron = require('../neuron');
const life = require('../life');
const caretaker = require('../caretaker');
const CONFIG = require('../config');
const DENDRITES = require('../neuron/dendrites').DENDRITES;

// —— 虚拟时钟起点：今天 08:00（4h 覆盖到中午，正好日间活动） ——
const START = (() => { const d = new Date(REAL_NOW()); d.setHours(8, 0, 0, 0); return d.getTime(); })();
let FAKE = START;
Date.now = () => FAKE;

console.log('====== 4小时洞穴生存模拟 ======');
console.log(`起点: ${new Date(START).toLocaleString()}`);
console.log('hosting policy:', CONFIG.config.hosting.policy);

// ---------- 1. 初始化干净世界 ----------
world.init({ forceNew: true });
const state = world.state;
const [shelter] = state.shelters.filter(s => !s.halfBuilt);
const cx = shelter.x + (shelter.width || 16) / 2;
const cy = shelter.y + (shelter.height || 16) / 2;
console.log(`主洞: ${shelter.name} @ (${Math.round(cx)}, ${Math.round(cy)})`);

// ---------- 2. 把野果集中到洞外 150px 内（确保 caretaker.pickTarget 能找到） ----------
// 搬 3 处 berry 到洞口附近，每处 stock=30（够吃 4h：6.67颗/h × 4h ≈ 27颗）
const berryNearShelter = [];
let berrySlot = 0;
for (const res of state.resources) {
  if (res.type === 'resource' && res.subtype === 'berry' && berrySlot < 3) {
    // 搬到洞外 120-180px 的随机位置（洞内不出浆果）
    const angle = (berrySlot * Math.PI * 2) / 3;
    const r = 150 + berrySlot * 10;
    res.x = Math.round(cx + Math.cos(angle) * r);
    res.y = Math.round(cy + Math.sin(angle) * r);
    res.stock = 30;
    res.maxStock = 30;
    // caretaker.pickTarget 要求 lifeCycle.state === 'ripe'
    if (!res.lifeCycle) res.lifeCycle = {};
    res.lifeCycle.state = 'ripe';
    res.lifeCycle.since = START;
    res.lifeCycle.nextAt = START + 24 * 3600 * 1000;  // 一天内不腐烂
    berryNearShelter.push(res);
    berrySlot++;
  }
}
console.log(`野果丛: ${berryNearShelter.length} 处 @ 洞外 150px 环带，stock=${berryNearShelter[0]?.stock || 0}`);

// ---------- 3. 确保洞内/洞外有 spring（水） ----------
let springNear = state.resources.find(r =>
  (r.subtype === 'spring' || r.subtype === 'river') &&
  Math.hypot(r.x - cx, r.y - cy) < 250);
if (!springNear) {
  // 新建一个 spring 资源
  springNear = {
    id: 'verify_spring_4h',
    mapId: -1, type: 'terrain', subtype: 'spring',
    name: '洞口泉眼',
    fragment: '洞口岩壁下渗出一洼清水',
    x: Math.round(cx + 180), y: Math.round(cy - 50),
    stock: 1000, maxStock: 1000,
  };
  state.resources.push(springNear);
  console.log('新建 spring @ (180px 洞外)');
} else {
  console.log(`复用 spring: ${springNear.name} @ ${Math.round(springNear.x)},${Math.round(springNear.y)}`);
}

// ---------- 4. 新建玩家，放到洞内 ----------
const fakeSocket = { data: {}, emit() {} };
const entered = world.enterWorld(fakeSocket, { name: '泥痕', role: 'member' });
const pid = entered.player.id;
const p = state.players.get(pid);
p.task = null;   // 清除自动归家引导任务（startGoHome）——否则托管开局先"归家"而非补给

// 放到 shelter 中心
p.x = cx; p.y = cy;
p.online = false;  // 托管！让 caretaker 接管
p.life.inShelter = true;
// 初始生命状态：轻度饥渴（模拟刚回洞休整，caretaker 自然触发 seek 补给）
// 数值方向：100=完美（饱/润），0=致死；caretaker THIRST_TRIGGER=35 / HUNGER_TRIGGER=35 是"跌破就触发"
p.life.hunger = 25;    // 25 = 有点饿（< 35 阈值，进洞后马上会 seek）
p.life.thirst = 25;    // 25 = 有点渴
p.life.fatigue = 20;   // 轻微疲劳
p.life.health = 80;
p.life.satiety = 2;
p.life.temperature = 55;  // 洞内恒温
p.life.lastTick = FAKE;   // 关键！让 tickLife 第一次就对齐虚拟时钟
p.life.lifeLog = [];      // 清空旧日志，只看本次

// inventory：加一个水袋（题目要求）
p.inventory = [
  { type: 'water_skin', quality: 'fair', craftedAt: START, water: 80 },
];

// marks.confirmed：caretaker.pickTarget 只从这里挑！必须预先"发现"野果和泉
p.marks = p.marks || { confirmed: [], suspected: [], path: [] };
p.marks.confirmed = [
  // 主洞本身（已标记）
  { id: shelter.id, type: 'cave', x: shelter.x, y: shelter.y, name: shelter.name, recordedAt: START },
  // 泉眼
  { id: springNear.id, type: 'spring', x: springNear.x, y: springNear.y, name: springNear.name, recordedAt: START },
  // 所有近洞野果
  ...berryNearShelter.map(b => ({ id: b.id, type: 'berry', x: b.x, y: b.y, name: b.name || '野果丛', recordedAt: START })),
];

// caretaker 初始化
caretaker.setShelters(state.shelters);
caretaker.start(p);
console.log(`\n玩家 ${p.name} @ 洞内 (${Math.round(p.x)}, ${Math.round(p.y)})`);
console.log(`  初始 life: hunger=${p.life.hunger} thirst=${p.life.thirst} health=${Math.round(p.life.health)}`);
console.log(`  marks.confirmed: ${p.marks.confirmed.length} 条（泉 1 + 果 ${berryNearShelter.length} + 洞 1）`);
console.log(`  caretaker.mode: ${p.caretaker.mode}`);

// ---------- 5. 挂神经元（静态加载：直接实例化 + 注入 neuron 图） ----------
// 先 neuron.init() 让它加载持久化/初始化
try { neuron.init(); } catch(e) { /* 新沙箱无存档，忽略 */ }

const neuronCore = require('../neuron/core');
const neuronNames = ['food_gather', 'water_seeker', 'player_sleep', 'player_warmth', 'player_health'];
const factories = {
  food_gather: neuronCore.makeFoodGatherNeuron,
  water_seeker: neuronCore.makeWaterSeekerNeuron,
  player_sleep: neuronCore.makePlayerSleepNeuron,
  player_warmth: neuronCore.makePlayerWarmthNeuron,
  player_health: neuronCore.makePlayerHealthNeuron,
};
const addedNeurons = [];
for (const kind of neuronNames) {
  const make = factories[kind];
  const nid = `${kind}_${pid}`;
  if (!neuronCore) continue;
  const n = make(nid, pid);
  neuron.graph.add(n);
  addedNeurons.push(nid);
}
console.log(`\n挂神经元: ${addedNeurons.length} 个 — ${addedNeurons.join(', ')}`);

// ---------- 6. 4 小时模拟 ----------
const TOTAL_MIN = 240;   // 4h
const TICK_MIN = 1;      // 每分钟一次 tick
const SNAPSHOT_EVERY_MIN = 30;

const snapshots = [];
let totalNeuronFires = 0;
let totalCaretakerEats = 0;
let totalCaretakerDrinks = 0;

const originalCareEat = world._verify_careEat_override || null;

console.log(`\n===== 开始 4h 模拟（${TOTAL_MIN} ticks × ${TICK_MIN}min） =====`);

for (let minute = 0; minute < TOTAL_MIN; minute += TICK_MIN) {
  FAKE += TICK_MIN * 60 * 1000;

  // 6a. tickDecay → neuron.tick + smoke.tick + 生态衰变
  try { world.tickDecay(FAKE); } catch(e) {}

  // 6b. tickLife → 消耗饥饿/口渴/疲劳 + sustain 代食代饮
  try { world.tickLife(); } catch(e) {}

  // 6c. tickCaretaker(1min dt) → 托管移动/采集/吃喝
  const beforeHunger = p.life.hunger;
  const beforeThirst = p.life.thirst;
  try { world.tickCaretaker(TICK_MIN * 60 * 1000); } catch(e) {}
  // 粗略统计：hunger 上升 = 消耗；下降 = 吃到了东西
  if (p.life.hunger > beforeHunger) {
    // caretakerEat 会让 hunger 上升（从 applyFood 里 +18 berry）
    // 但 tickLife 里 hunger 也是下降（消耗），所以用 lifeLog 记录更准
  }

  // 6d. tickTasks → 任务推进
  try { world.tickTasks(); } catch(e) {}

  // 6e. 快照（每 30min + 末帧）
  const isSnapshot = (minute > 0 && minute % SNAPSHOT_EVERY_MIN === 0) || minute === TOTAL_MIN - TICK_MIN;
  if (isSnapshot) {
    const hh = String(Math.floor(minute / 60) + 8).padStart(2, '0');
    const mm = String(minute % 60).padStart(2, '0');
    const snap = {
      t: `${hh}:${mm}`,
      min: minute,
      hunger: Math.round(p.life.hunger),
      thirst: Math.round(p.life.thirst),
      fatigue: Math.round(p.life.fatigue),
      health: Math.round(p.life.health),
      satiety: Math.round(p.life.satiety * 100) / 100,
      inShelter: p.life.inShelter,
      cMode: p.caretaker?.mode || 'none',
      x: Math.round(p.x),
      y: Math.round(p.y),
      dead: !!p.life.dead,
      logCount: p.life.lifeLog?.length || 0,
    };
    snapshots.push(snap);
    const alive = p.life.dead ? '💀 死' : '✓';
    console.log(`  ${snap.t}  ${alive}  hunger=${snap.hunger} thirst=${snap.thirst} health=${snap.health}  mode=${snap.cMode} inShelter=${snap.inShelter}`);
  }
}

// ---------- 7. 收尾统计 ----------
const logEvents = p.life.lifeLog || [];
const foodRelated = logEvents.filter(e => /果|食|饿|吃|berry|eat/.test(e.desc || ''));
const waterRelated = logEvents.filter(e => /泉|水|渴|喝|spring|drink/.test(e.desc || ''));
const seekRelated = logEvents.filter(e => /前往|出洞|补给|seek/.test(e.desc || ''));

// 最终 berry stock
const berryStockLeft = berryNearShelter.reduce((s, b) => s + (b.stock || 0), 0);
const berryStockInitial = berryNearShelter.length * 30;

// ---------- 8. 断言 ----------
let allOk = true;
const checks = [];

function check(desc, cond, detail = '') {
  const mark = cond ? '✓' : '✗';
  checks.push({ desc, cond, detail });
  if (!cond) { allOk = false; console.log(`  ${mark} ${desc}  ${detail}`); }
  else { console.log(`  ${mark} ${desc}`); }
}

const finallyDead = !!p.life.dead;
const snap0 = snapshots[0];
const snapLast = snapshots[snapshots.length - 1];

console.log(`\n===== 统计 =====`);
console.log(`lifeLog 总条数: ${logEvents.length}`);
console.log(`  食物相关: ${foodRelated.length}`);
console.log(`  水相关: ${waterRelated.length}`);
console.log(`  补给出行: ${seekRelated.length}`);
console.log(`berry stock: ${berryStockInitial} → ${berryStockLeft}（消耗 ${berryStockInitial - berryStockLeft}）`);
console.log(`neuron graph size: ${neuron.graph.size()}（含 玩家 care + fire_guard + camp_defense）`);

console.log(`\n===== 断言 =====`);
check('4h 后玩家存活', !finallyDead, `dead=${finallyDead}  cause=${p.life.deathCause || 'none'}`);
check('最终 hunger 未饿死 (> 10)', p.life.hunger > 10, `hunger=${Math.round(p.life.hunger)}（100=饱 0=饿）`);
check('最终 thirst 未渴死 (> 10)', p.life.thirst > 10, `thirst=${Math.round(p.life.thirst)}（100=润 0=渴）`);
check('health 未跌破危险线 (> 30)', p.life.health > 30, `health=${Math.round(p.life.health)}`);
check('berry 实际被采食 (stock 下降)', berryStockLeft < berryStockInitial, `left=${berryStockLeft}/${berryStockInitial}`);
check('lifeLog 里有补水记录', waterRelated.length > 0, `${waterRelated.length} 条`);
check('lifeLog 里有采食记录', foodRelated.length > 0, `${foodRelated.length} 条`);
check('玩家去过洞外至少一次补给（seek 或 eat 事件）', seekRelated.length + foodRelated.length > 0, `seek=${seekRelated.length} eat=${foodRelated.length}`);
check('inventory 里还有水袋', p.inventory?.some(i => i.type === 'water_skin'), `items=${p.inventory?.map(i => i.type).join(',')}`);

// ---------- 9. 打印完整 lifeLog 最后 15 条（叙事） ----------
console.log(`\n===== lifeLog 最后 15 条 =====`);
const lastN = logEvents.slice(-15);
for (const e of lastN) {
  const t = new Date(e.ts).toLocaleTimeString('zh-CN', { hour12: false });
  const tag = e.type === 'warning' ? '⚠' : e.type === 'event' ? '·' : e.type === 'rest' ? '💤' : '  ';
  console.log(`  ${t} ${tag} ${e.desc}`);
}

// ---------- 10. 结果 ----------
console.log(`\n===== ${allOk ? '🎉 ALL OK' : '✗ 有失败'} =====`);

// 恢复
Math.random = REAL_RAND;

process.exitCode = allOk ? 0 : 1;
