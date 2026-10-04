// _verify_resource_season_graze.js
// E2：资源刷新联动季节 + 生物采食压力（春生夏熟 / 秋敛冬枯，兽群啃食与恢复联动）
//   覆盖验收清单：
//   1) 季节→生命周期状态：同一丛浆果在春/夏/冬注入 now 走到不同状态（春熟/夏熟、冬枯停摆、开春再熟）；
//      成熟窗口随季节（夏窗长、秋窗短）；鱼汛随季节（春夏受惊即回游 active、秋冬受惊滞留 scared 枯水）。
//   2) 采食压力→资源状态：附近有草食兽群时成熟浆果被啃食(eaten)概率更高（同一随机值，无兽群→rotten、
//      有鹿群→eaten）；被采食后 stock 归零；resource 可直接读 fauna.state.herds。
//   3) 恢复路径：eaten/rotten/depleted → growing 按季节恢复时长推进。
//   4) 数字纪律：describeFoodState 各状态玩家可见 label 无阿拉伯数字（本验证器不产出玩家文案）。
// 用 MUD_DATA_DIR 指向临时沙箱；advanceResources(now) 直接注入 now 控制季节，不依赖真实时钟。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-e2-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require(path.join(PROJ, 'world'));
const fauna = require(path.join(PROJ, 'fauna'));
world.init();

// 季节锚点（本地正午，避开月末边界；fauna.seasonOf 用 getMonth()）
const SPRING = new Date(2026, 3, 15, 12).getTime();  // 4 月
const SUMMER = new Date(2026, 6, 15, 12).getTime();  // 7 月
const AUTUMN = new Date(2026, 9, 15, 12).getTime();  // 10 月
const WINTER = new Date(2026, 0, 15, 12).getTime();  // 1 月

let pass = 0, fail = 0;
function check(cond, msg, extra) {
  if (cond) { console.log('  ✓ ' + msg); pass++; }
  else { console.log('  ✗ FAIL: ' + msg + (extra ? '  ::  ' + extra : '')); fail++; }
}
function seasonOf(ts) { return fauna.seasonOf(ts); }

// —— 夹具：清空资源表 / 兽群表，放一丛浆果或一汪鱼汛 ——
function clearWorld() {
  world.state.resources.length = 0;
  if (fauna.state && Array.isArray(fauna.state.herds)) fauna.state.herds.length = 0;
}
function putBerry(x, y, state, triggerAt, stock = 5) {
  const res = {
    id: 'res_e2_berry', subtype: 'berry', name: 'E2·野果丛',
    x, y, stock, maxStock: 5,
    lifeCycle: { state, since: triggerAt - 1, nextAt: triggerAt },
  };
  world.state.resources.push(res);
  return res;
}
function putFish(x, y, triggerAt) {
  const res = {
    id: 'res_e2_fish', subtype: 'fish', name: 'E2·河湾鱼汛',
    x, y, stock: 0, maxStock: 0,
    lifeCycle: { state: 'scared', since: triggerAt - 1, nextAt: triggerAt },
  };
  world.state.resources.push(res);
  return res;
}
function putHerd(kind, x, y, count = 8, status = 'stable') {
  fauna.state.herds.push({ id: 'herd_e2_' + kind + '_' + x, kind, x, y, count, status });
}

console.log('\n== E2：资源季节联动 + 兽群采食压力 ==');

// ── 0. 季节口径自检 ──
check(seasonOf(SPRING) === 'spring', '季节锚点：4月=spring', seasonOf(SPRING));
check(seasonOf(SUMMER) === 'summer', '季节锚点：7月=summer', seasonOf(SUMMER));
check(seasonOf(AUTUMN) === 'autumn', '季节锚点：10月=autumn', seasonOf(AUTUMN));
check(seasonOf(WINTER) === 'winter', '季节锚点：1月=winter', seasonOf(WINTER));

// ── 1. berry growing→ripe 与季节挂钩：春熟、夏熟，冬枯停摆 ──
console.log('\n[1] 浆果成熟与季节挂钩');
{
  clearWorld();
  let b = putBerry(500, 500, 'growing', SPRING);
  world.advanceResources(SPRING);
  check(b.lifeCycle.state === 'ripe', '[1.1] 春季到点 → 青果转熟(ripe)', b.lifeCycle.state);

  clearWorld();
  b = putBerry(500, 500, 'growing', WINTER);
  world.advanceResources(WINTER);
  check(b.lifeCycle.state === 'growing', '[1.2] 冬季到点 → 青果不结果，停摆(growing)', b.lifeCycle.state);
  check(b.lifeCycle.nextAt != null && b.lifeCycle.nextAt > WINTER, '[1.3] 冬枯停摆已续挂 nextAt（未就此停死）', String(b.lifeCycle.nextAt));

  // 开春后再推进 → 终于转熟
  world.advanceResources(new Date(2026, 3, 20, 12).getTime());
  check(b.lifeCycle.state === 'ripe', '[1.4] 停摆到开春 → 转熟(ripe)', b.lifeCycle.state);
}

// ── 2. 成熟窗口随季节：夏窗 > 秋窗 ──
console.log('\n[2] 成熟窗口随季节');
{
  clearWorld();
  let b = putBerry(500, 500, 'growing', SUMMER);
  world.advanceResources(SUMMER);
  const summerWin = b.lifeCycle.nextAt - SUMMER;

  clearWorld();
  b = putBerry(500, 500, 'growing', AUTUMN);
  world.advanceResources(AUTUMN);
  const autumnWin = b.lifeCycle.nextAt - AUTUMN;

  check(summerWin > autumnWin, '[2.1] 夏季成熟窗口 > 秋季成熟窗口（秋短易落）',
    `summer=${summerWin} autumn=${autumnWin}`);
}

// ── 3. 恢复路径：eaten/rotten/depleted → growing ──
console.log('\n[3] 耗竭→生长期恢复');
{
  clearWorld();
  for (const st of ['eaten', 'rotten', 'depleted']) {
    const b = putBerry(500, 500, st, SUMMER, 0);
    world.advanceResources(SUMMER);
    check(b.lifeCycle.state === 'growing', `[3.${{eaten:1,rotten:2,depleted:3}[st]}] ${st} → growing`, b.lifeCycle.state);
    check(b.lifeCycle.nextAt > SUMMER, `[3.x] ${st} 已排定下一次熟成 nextAt`);
  }
}

// ── 4. 鱼汛随季节：春夏受惊即回游，秋冬受惊滞留 ──
console.log('\n[4] 鱼汛季节');
{
  clearWorld();
  let f = putFish(350, 1240, SUMMER);
  world.advanceResources(SUMMER);
  check(f.lifeCycle.state === 'active' && f.lifeCycle.nextAt === null, '[4.1] 夏季受惊 → 回游 active', f.lifeCycle.state);

  clearWorld();
  f = putFish(350, 1240, WINTER);
  world.advanceResources(WINTER);
  check(f.lifeCycle.state === 'scared' && f.lifeCycle.nextAt != null, '[4.2] 冬季受惊 → 滞留 scared 枯水（已续挂）',
    `${f.lifeCycle.state} nextAt=${f.lifeCycle.nextAt}`);

  // 枯水续挂后，推到春季再判 → 回游 active
  world.advanceResources(new Date(2026, 3, 20, 12).getTime());
  check(f.lifeCycle.state === 'active' && f.lifeCycle.nextAt === null, '[4.3] 枯水续挂到春季 → 回游 active', f.lifeCycle.state);
}

// ── 5. 兽群采食压力：同一随机值，无兽群→rotten，有鹿群→eaten ──
console.log('\n[5] 兽群采食压力');
{
  Math.random = () => 0.7;   // 落在 (HARE_EATEN_RATE=0.55, 0.55+0.30=0.85) 之间：无兽群→腐烂，有兽群→啃食
  const X = 500, Y = 500;

  // 5.0 压力判定函数本身
  clearWorld();
  check(world.herdGrazePressureAt(X, Y) === false, '[5.0a] 附近无兽群 → 无采食压力');
  putHerd('deer', X + 10, Y + 10);
  check(world.herdGrazePressureAt(X, Y) === true,  '[5.0b] 鹿群贴脸 → 有采食压力');
  clearWorld();
  putHerd('deer', 2000, 2000);
  check(world.herdGrazePressureAt(X, Y) === false, '[5.0c] 鹿群很远 → 无采食压力');
  clearWorld();
  putHerd('deer', X, Y, 0);           // 头数为 0
  check(world.herdGrazePressureAt(X, Y) === false, '[5.0d] 空群(count=0) → 不计压力');
  clearWorld();
  putHerd('deer', X, Y, 8, 'gone');   // 已绝群
  check(world.herdGrazePressureAt(X, Y) === false, '[5.0e] 绝群(status=gone) → 不计压力');

  // 5.1 无兽群：ripe 到点 → rotten（0.7 ≥ 0.55）
  clearWorld();
  let b = putBerry(X, Y, 'ripe', SPRING, 5);
  world.advanceResources(SPRING);
  check(b.lifeCycle.state === 'rotten', '[5.1] 无兽群 + 同随机值 → 自然腐烂(rotten)', b.lifeCycle.state);
  check(b.stock === 0, '[5.2] 窗口结束后 stock 归零', 'stock=' + b.stock);

  // 5.2 有鹿群：ripe 到点 → eaten（0.7 < 0.55+0.30=0.85）
  clearWorld();
  b = putBerry(X, Y, 'ripe', SPRING, 5);
  putHerd('deer', X, Y, 12);
  world.advanceResources(SPRING);
  check(b.lifeCycle.state === 'eaten', '[5.3] 鹿群在侧 + 同一随机值 → 被啃食(eaten)', b.lifeCycle.state);
  check(b.stock === 0, '[5.4] 被啃食后 stock 归零', 'stock=' + b.stock);
}

// ── 6. 季节系数表集中可调（直读常量，确认方向保守） ──
console.log('\n[6] 季节系数（集中常量，可调）');
{
  const M = world.BERRY_SEASON_GETTER();
  check(M.growMult.winter > M.growMult.spring, '[6.1] 生长期：冬慢于春',
    `grow winter=${M.growMult.winter} spring=${M.growMult.spring}`);
  check(M.ripeMult.autumn < M.ripeMult.summer, '[6.2] 成熟窗：秋短于夏',
    `ripe autumn=${M.ripeMult.autumn} summer=${M.ripeMult.summer}`);
  check(M.recoverMult.winter > M.recoverMult.summer, '[6.3] 恢复期：冬长于夏',
    `recover winter=${M.recoverMult.winter} summer=${M.recoverMult.summer}`);
}

// ── 7. 数字纪律：describeFoodState 各状态玩家可见 label 无阿拉伯数字 ──
console.log('\n[7] 数字纪律');
{
  const DIGIT = /[0-9]/;
  const cases = [
    { subtype: 'berry', lifeCycle: { state: 'growing' } },
    { subtype: 'berry', lifeCycle: { state: 'ripe' }, stock: 5 },
    { subtype: 'berry', lifeCycle: { state: 'eaten' } },
    { subtype: 'berry', lifeCycle: { state: 'rotten' } },
    { subtype: 'berry', lifeCycle: { state: 'depleted' } },
    { subtype: 'fish', lifeCycle: { state: 'active' } },
    { subtype: 'fish', lifeCycle: { state: 'scared' } },
  ];
  let allClean = true; const bad = [];
  for (const c of cases) {
    const info = world.describeFoodState(c);
    if (DIGIT.test(info.label)) { allClean = false; bad.push(info.state + ':' + info.label); }
  }
  check(allClean, '[7.1] 所有食物状态叙事 label 无阿拉伯数字', bad.join(' | '));
}

console.log(`\n== _verify_resource_season_graze: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
