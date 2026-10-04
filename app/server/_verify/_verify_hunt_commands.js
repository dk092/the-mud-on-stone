'use strict';
// _verify_hunt_commands.js
// A3 正面捕猎成年雄象（command 层）验证 —— 设计锚点：P1 §六 D3
// 覆盖：
//   1) 三种猎杀模式的叙事文案（huntModeFlavor：target / primitive / trap）——互不相同、不含数值
//   2) 正面猎雄人数系数（config.bullPartyFactor）：门槛、单调、满编、刺击组加成、上限 1
//   3) 指令路由：`猎雄` / `集体猎象` 能落到 huntBullCmd（commands/hunt.js 注册）
//   4) 拒绝分支：无石矛 / 无近旁象群 / 无壮年公象 / 人手不足
//   5) 成事：走 onHerdLoss({mode:'target', band:'adult', sex:'male'}) 抽走 1 头成年公象 + 落尸 + 全族公告
//   6) 反扑：成年公象 50% 反伤 1 人（此处把概率钳到 1 以确定性命中）
//   7) 失手：人墙被冲开 → 不减员、不落尸
//   8) 台词不含数值（无数值化铁律）
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离（AGENTS.md §3.3）。
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 必须在 require 之前设定 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-huntcmd-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');
const carcass = require('../carcass');
const config = require('../config');
world.init();

let failures = 0;
function check(cond, msg) {
  if (cond) console.log('  ✓ ' + msg);
  else { console.log('  ✗ FAIL: ' + msg); failures++; }
}
const noDigits = (s) => !/[0-9]/.test(String(s));

const BASE = Date.now();
const HX = 100, HY = 100;        // 测试象群位置
const bullCfg = config.config.hunt.bull;
const savedBull = { ...bullCfg };
function setBull(over) { Object.assign(bullCfg, over); }
function resetBull() { Object.assign(bullCfg, savedBull); }

// —— 造一个合法的猛犸群（ages 总头数 == count）——
function makeHerd(id, count = 12) {
  return {
    id, kind: 'mammoth', name: '测试象群', x: HX, y: HY,
    mode: 'grazing', targetX: HX, targetY: HY,
    nextMoveAt: BASE, updatedAt: BASE,
    count, capacity: 12,
    ages: fauna.initAges(count),
    accum: {}, young: 0, status: 'stable',
    lifeCheckedAt: BASE, stressedUntil: 0, goneAt: 0,
    lastBirthAt: 0, lastDeathAt: 0,
    memory: { dangers: [], abandonedWater: null, abandonedWaterAt: 0, holdUntil: 0, lastRefusalAt: 0 }
  };
}

// —— 玩家：主角（带石矛）+ 11 名可调位的同伴 ——
const r = world.enterWorld({ name: '岩额', role: 'member' });
const SELF = world.state.players.get(r.player.id);
SELF.task = null;   // 清除自动归家引导任务（startGoHome）
SELF.inventory = [{ type: 'stone_spear', quality: 'fair', wear: 0 }];
const MATES = [];
for (const nm of ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸', '甲长']) {
  const rr = world.enterWorld({ name: nm, role: 'member' });
  const m = world.state.players.get(rr.player.id);
  m.task = null;   // 同上
  MATES.push(m);
}

// 把主角与《近旁》的同伴摆到象群边上；其余赶到远角
function positionParty(mateCount) {
  SELF.x = HX; SELF.y = HY; SELF.online = true;
  MATES.forEach((m, i) => {
    if (i < mateCount) { m.x = HX + (i % 4) * 8; m.y = HY + Math.floor(i / 4) * 8; }
    else { m.x = 2000 + i; m.y = 1400; }
    m.online = true;
  });
}

function resetWorld(herdCount = 12) {
  fauna.state.herds.length = 0;
  const h = makeHerd('herd_test_bull', herdCount);
  fauna.state.herds.push(h);
  while (carcass.list().length) carcass.list().pop();
  resetBull();
  positionParty(0);
  return h;
}

// ============ 1. 三种猎杀模式叙事 ============
console.log('== 1. 三种猎杀模式叙事文案（D3）==');
{
  const t = world.huntModeFlavor('target');
  const p = world.huntModeFlavor('primitive');
  const q = world.huntModeFlavor('trap');
  check(!!t && !!p && !!q, '三种模式各有一句叙事');
  check(t !== p && p !== q && t !== q, '三句互不相同（玩家自选 / 托管 primitive / 陷阱随机）');
  check(noDigits(t) && noDigits(p) && noDigits(q), '三句均不含数值');
  check(/公象/.test(t), 'target 叙事点名"公象"（正面出击挑公象）');
}

// ============ 2. 人数系数 ============
console.log('== 2. 正面猎雄人数系数（bullPartyFactor）==');
{
  check(config.bullPartyFactor(7) === 0, '7 人（<minParty 8）→ 系数 0（不给机会）');
  check(config.bullPartyFactor(8) > 0, '8 人 → 开了口子');
  const f11 = config.bullPartyFactor(11);
  const f12 = config.bullPartyFactor(12);
  check(f12 > f11 && f11 > config.bullPartyFactor(8), '8 < 11 < 12 人数越多系数越高（单调）');
  check(Math.abs(config.bullPartyFactor(12) - bullCfg.fullFactor) < 1e-9, `满编 12 → fullFactor=${bullCfg.fullFactor}`);
  check(config.bullPartyFactor(12, true) > config.bullPartyFactor(12, false), '刺击组领队 → 系数加成');
  check(config.bullPartyFactor(99) <= 1, '系数上限不超过 1');
}

// ============ 3. 指令路由 ============
console.log('== 3. 指令路由（commands/hunt.js）==');
{
  const dispatch = require('../commands/hunt');
  const h = resetWorld();
  positionParty(11);   // 满编，让命令真的进入判定分支
  setBull({ counterInjureChance: 0, minFactor: 1, fullFactor: 1, spearRoleBonus: 0 });
  const viaCmd = dispatch('猎雄', SELF.id, world);
  check(viaCmd && typeof viaCmd === 'object' && 'ok' in viaCmd, '「猎雄」被 commands/hunt.js 命中（返回结果对象）');
  check(viaCmd && viaCmd.worldNotice && viaCmd.worldNotice.type === 'hunt_success', '「猎雄」满编直达猎杀成功');
  const h2 = resetWorld();
  positionParty(11);
  setBull({ counterInjureChance: 0, minFactor: 1, fullFactor: 1 });
  const viaCmd2 = world.command(SELF.id, '集体猎象 成年雄象');
  check(viaCmd2 && viaCmd2.ok === true, '「集体猎象 成年雄象」可执行');
}

// ============ 4. 拒绝分支 ============
console.log('== 4. 拒绝分支 ==');
{
  // 4a 无石矛
  resetWorld();
  const keepInv = SELF.inventory;
  SELF.inventory = [];
  positionParty(11);
  let res = world.huntBullCmd(SELF.id);
  check(res.ok === false && /石矛/.test(res.error || ''), '无石矛 → 拒绝（要石矛）');
  SELF.inventory = keepInv;

  // 4b 近旁无象群
  resetWorld();
  SELF.x = 2000; SELF.y = 1400;
  res = world.huntBullCmd(SELF.id);
  check(res.ok === false && /象群/.test(res.error || ''), '附近没有象群 → 拒绝');

  // 4c 无壮年公象
  const h3 = resetWorld();
  h3.ages.male.adult = 0;
  res = world.huntBullCmd(SELF.id);
  check(res.ok === false && /壮年公象/.test(res.error || ''), '群里没有壮年公象 → 拒绝');

  // 4d 人手不足（只有主角一人）
  resetWorld();
  positionParty(0);
  res = world.huntBullCmd(SELF.id);
  check(res.ok === false && /汉子/.test(res.error || ''), '人手不足（<8）→ 拒绝');
  check(noDigits(res.error || ''), '拒绝文案不含人数数值（只给定性）');
}

// ============ 5. 成事：抽走成年公象 + 落尸 + 公告 ============
console.log('== 5. 成事（target 模式实际落点）==');
{
  const h = resetWorld(12);
  positionParty(11);              // 主角 + 11 = 12 人满编
  const bullsBefore = h.ages.male.adult;
  const countBefore = h.count;
  const carcassBefore = carcass.list().length;
  setBull({ counterInjureChance: 0, minFactor: 1, fullFactor: 1, spearRoleBonus: 0 });
  const res = world.huntBullCmd(SELF.id);
  check(res.ok === true && res.title === '【猎雄得手】', '满编正面出击 → 猎雄得手');
  check(h.ages.male.adult === bullsBefore - 1, `成年公象 ${bullsBefore} → ${h.ages.male.adult}（减 1）`);
  check(h.count === countBefore - 1, `群内总数 ${countBefore} → ${h.count}（减 1，走 onHerdLoss）`);
  check(carcass.list().length === carcassBefore + 1, '原地落下一具尸体');
  check(carcass.list().some(c => c.kind === 'mammoth' && c.herdId === h.id), '落尸是猛犸、挂在正确兽群上');
  check(res.worldNotice && res.worldNotice.type === 'hunt_success', '带全族公告 hunt_success');
  const text = (res.lines || []).join('');
  check(noDigits(text), '猎杀台词不含数值');
}

// ============ 6. 反扑：成年公象反伤 1 人 ============
console.log('== 6. 反扑伤人 ==');
{
  const h = resetWorld(12);
  positionParty(11);
  setBull({ counterInjureChance: 1, minFactor: 1, fullFactor: 1, spearRoleBonus: 0 }); // 钳到必反伤
  const hpBefore = new Map([SELF, ...MATES].map(p => [p.id, p.life.health]));
  const res = world.huntBullCmd(SELF.id);
  const injured = [SELF, ...MATES].filter(p => p.life.health < (hpBefore.get(p.id) || 0));
  check(res.ok === true, '反扑同时仍可猎杀得手');
  check(injured.length === 1, `恰好 1 人被反伤（实测 ${injured.length} 人）`);
  check((res.lines || []).join('').includes('横扫'), '反扑写进了叙事');
}

// ============ 7. 失手：人墙被冲开 ============
console.log('== 7. 失手 ==');
{
  const h = resetWorld(12);
  positionParty(11);
  const countBefore = h.count;
  const carcassBefore = carcass.list().length;
  setBull({ counterInjureChance: 0, minFactor: -1, fullFactor: -1, spearRoleBonus: 0 }); // 系数为负 → 必失手
  const res = world.huntBullCmd(SELF.id);
  check(res.ok === true && res.title === '【围拦未成】', '系数过低 → 围拦未成');
  check(h.count === countBefore, '失手不减员');
  check(carcass.list().length === carcassBefore, '失手不落尸');
}

resetCfgAndPrintDone();
function resetCfgAndPrintDone() {
  resetBull();
  if (failures === 0) console.log('\nHUNT COMMANDS VERIFY: ALL OK ✅');
  else { console.log(`\nHUNT COMMANDS VERIFY: ${failures} FAILED ❌`); process.exitCode = 1; }
}
