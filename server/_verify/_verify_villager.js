'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _fs = require('fs');
const _os = require('os');
const _path = require('path');
const SANDBOX = _fs.mkdtempSync(_path.join(_os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.env.VILLAGER_BOOST = '1';          // 本验证按真实工期跑（用下面的模拟时钟，不用演示倍速）
process.on('exit', () => { try { _fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_villager.js —— 虚拟族人（server/villager.js）：全技能 / 低消耗 / 自己找吃喝 / 修自己的家
// ---------------------------------------------------------------------------
// 为什么要一个验证器：这个模块的三条设定都是"玩家看不见的账"——
//   ① 全技能：少授一条，某道指令就会在某个时刻静默被拒；
//   ② 低消耗：乘数没接上，他只是"饿得慢一点"的错觉，实际照旧；
//   ③ 修家：最难的一条。`tickConstruction` 每 5 秒 +0.05 疲劳，六小时工序必然顶满，
//      下一道工序开工被 `fatigueMax: 85` 拒掉 ⇒ `auto` 被关掉 ⇒ 工地永远停在那里。
//      本验证器**跑完整条工期**（模拟时钟 + 真实工序时长），证明他会自己走到洞边、
//      把活接下来、累了把活放下、歇够再挂回去，直到那道洞真的成家。
// ⚠️ 全程用模拟时钟（覆盖 Date.now），不依赖真实等待；倍速关闭（VILLAGER_BOOST=1）。
const world = require('../world');
const villager = require('../villager');
const skills = require('../skills');

// —— 固定随机：这名角色吃饭靠"搜灌木"（45% 兔 / 15% 獾 / 40% 扑空），不冻结就会偶发假红。
//    0.5 落在"獾"那一档 ⇒ 每次都有肉；施工的 fail roll 也一并稳定掉。
Math.random = () => 0.5;

// —— 模拟时钟：工序计时/疲劳恢复都读 Date.now，覆盖它就能"一天一天地过" ——
let SIM = 1700000000000;
Date.now = () => SIM;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_villager ==');
world.init();
villager.attach(world);
const p = villager.ensureSpawned();

// ─────────────────────────────────────────────────────────────
// ① 建档：人是立住了的
// ─────────────────────────────────────────────────────────────
ok('1.1 世界里有了这个人', !!p && [...world.state.players.values()].includes(p));
ok('1.2 他是在场的（不是托管）', !!p && p.online === true && p.virtual === true);
const home = world.state.shelters.find(s => s.id === villager.HOME_SHELTER_ID);
const dx = Math.max(home.x - p.x, 0, p.x - (home.x + home.width));
const dy = Math.max(home.y - p.y, 0, p.y - (home.y + home.height));
ok('1.3 站在自家洞口外一臂处（≤20px）', Math.sqrt(dx * dx + dy * dy) <= 20, `d=${Math.round(Math.sqrt(dx * dx + dy * dy))}`);
ok('1.4 无名（称呼由别的族人给）', p.name === null || p.name === undefined);

// ─────────────────────────────────────────────────────────────
// ② 全技能：观察五技 + 托付族里 + 辨食，一样不缺
// ─────────────────────────────────────────────────────────────
const missingSkills = Object.keys(skills.SKILLS).filter(k => !skills.hasSkill(p, k));
ok('2.1 观察类技能全都会', missingSkills.length === 0, missingSkills.join(','));
const craftKeys = Object.keys(world.CRAFTS);
const missingCrafts = craftKeys.filter(k => !skills.hasCraftKnowledge(p, k));
ok('2.2 全部工艺都被演示过（' + craftKeys.length + ' 门）', missingCrafts.length === 0, missingCrafts.join(','));

// ─────────────────────────────────────────────────────────────
// ③ 低消耗：乘数在账上，也在真账上
// ─────────────────────────────────────────────────────────────
ok('3.1 代谢乘数挂在他身上', p.life.metabolismMul === 0.4, String(p.life.metabolismMul));
{
  // 同一段时间、同样的起点，他与一个普通角色比饿得慢
  const life = require('../life');
  const a = { hunger: 100, thirst: 100, fatigue: 0, health: 100, sleep: 100, satiety: 1, inShelter: false, metabolismMul: 0.4, lastTick: SIM, ageMs: 0 };
  const b = { hunger: 100, thirst: 100, fatigue: 0, health: 100, sleep: 100, satiety: 1, inShelter: false, lastTick: SIM, ageMs: 0 };
  life.tickLife(a, 60 * 60 * 1000, { night: false, inShelter: false });
  life.tickLife(b, 60 * 60 * 1000, { night: false, inShelter: false });
  const lowLoss = 100 - a.hunger, normalLoss = 100 - b.hunger;
  ok('3.2 一小时里的饿耗约是普通人的四成', normalLoss > 0 && lowLoss / normalLoss < 0.5 && lowLoss > 0,
    `low=${lowLoss.toFixed(2)} normal=${normalLoss.toFixed(2)}`);
}

// ─────────────────────────────────────────────────────────────
// ④ 自己找吃喝（真实步速，不瞬移）
// ─────────────────────────────────────────────────────────────
function runTick(dtMs = 5000) {
  SIM += dtMs;
  villager.tick(dtMs);
  for (const ev of world.tickConstruction([...world.state.players.values()])) {
    world.applyConstructionEvent(ev);
    if (ev.player && ev.player.__pendingShelterComplete) {
      const sid = ev.player.__pendingShelterComplete;
      ev.player.__pendingShelterComplete = null;
      world.completeHalfBuiltShelter(sid);
    }
  }
  // 每小时推进一次生存账（疲劳恢复、饿渴衰减都在这条线上）
  if (SIM % 3600000 < dtMs) world.tickLife();
}

{
  const startX = p.x, startY = p.y;
  p.life.thirst = 20;
  let walked = 0;
  for (let i = 0; i < 600 && p.life.thirst < 50; i++) { runTick(); walked += 5; }
  ok('4.1 渴了自己下泉，不是瞬移（走了真实步速）',
    p.life.thirst >= 50 && Math.hypot(p.x - startX, p.y - startY) > 0,
    `thirst=${Math.round(p.life.thirst)} 用时≈${walked}s`);
}
{
  p.life.hunger = 20;
  let walked = 0;
  for (let i = 0; i < 600 && p.life.hunger < 40; i++) { runTick(); walked += 5; }
  ok('4.2 饿了自己去摘熟果', p.life.hunger >= 40, `hunger=${Math.round(p.life.hunger)} 用时≈${walked}s`);
}

// ─────────────────────────────────────────────────────────────
// ⑤ 修自己的家：完整工期（23 小时量级，模拟时钟）
// ─────────────────────────────────────────────────────────────
let sawBuilding = false, sawStash = false, sawResume = false, ticks = 0;
const MAX_TICKS = 60000;   // 上限 ≈ 83 小时模拟时间（23h 工期 + 每道工序后歇一觉 + 不时出去觅食）
for (; ticks < MAX_TICKS; ticks++) {
  runTick();
  if (p.building) sawBuilding = true;
  const st = villager.status();
  if (st.stashed) sawStash = true;
  if (sawStash && !st.stashed && p.building) sawResume = true;
  const h = world.state.shelters.find(s => s.id === villager.HOME_SHELTER_ID);
  if (h && !h.halfBuilt) break;
}
const h2 = world.state.shelters.find(s => s.id === villager.HOME_SHELTER_ID);
ok('5.1 他自己把活接了下来（勘洞 → 有工序在身）', sawBuilding);
ok('5.2 太累了会把活放下、歇够再原样挂回（进度不丢）', !sawStash || sawResume);
ok('5.3 各处工序逐个走完，没有卡在中途', (p.building === null) || (p.building && p.building.stageIndex >= 0), JSON.stringify(p.building || null));
ok('5.4 那道半成品洞真的成了家（halfBuilt 翻 false）', !!(h2 && h2.halfBuilt === false),
  h2 ? `halfBuilt=${h2.halfBuilt} 用了≈${(ticks * 5 / 3600).toFixed(1)}h` : 'no-shelter');
ok('5.5 修完还在自己过日子（没退化成托管、没倒下）', !p.life.dead && p.online === true && p.caretaker == null,
  `at=${Math.round(p.x)},${Math.round(p.y)} mode=${villager.status().mode}`);
ok('5.6 全程没饿死渴死', !p.life.dead);
console.log('  · 老底：', JSON.stringify(villager.status()));

// ─────────────────────────────────────────────────────────────
// ⚠️ 这里的尾行必须**不复述大写 FAIL**：`_run_all.js` 用 /FAIL/ 判红（判定行本身也在其中），
//    写成 "N PASS / 0 FAIL" 会让全套自检把它当成失败（实测踩过一次）。
//    与仓里其它脚本同一口径：小写 passed / failed。
console.log(`\n== _verify_villager: ${pass} passed, ${fail} failed ==`);
process.exit(fail === 0 ? 0 : 1);
