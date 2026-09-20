'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_larder.js —— 公共粮仓 / 冻窖：容量 / 存取 / 先进先出 / 温度保鲜
const life = require('../life');
const larder = require('../larder');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const DAY = 24 * 3600 * 1000;
const Jan = new Date(2026, 0, 15, 12).getTime();

console.log('== _verify_larder ==');

// 1) 登记两类储藏点
{
  const cave = larder.ensureCaveStore(330, 340);
  ok('岩洞公共仓已登记（kind=cave）', cave.kind === 'cave');
  ok('岩洞恒温（≈年均气温 2℃，阴凉但非冻窖）', larder.storeTempC(cave, Jan) === 2, 'got ' + larder.storeTempC(cave, Jan));
  const cache = larder.registerCache('cache_test_1', 544, 100, '冻窖');
  ok('冻窖已登记（kind=cache）', cache.kind === 'cache');
  ok('冻窖追随环境气温（严冬 ≤ 0）', larder.storeTempC(cache, Jan) <= 0, 'got ' + larder.storeTempC(cache, Jan));
}

// 2) 存入 / 容量
{
  const s = larder.registerCache('cache_cap', 0, 100);
  const cap = larder.capacityOf(s);
  const r1 = larder.deposit(s.id, 'meat', cap, Jan);
  ok('存满：stored=容量', r1.ok && r1.stored === cap, JSON.stringify(r1));
  ok('存满后 used=容量', larder.usedCapacity(s) === cap);
  const r2 = larder.deposit(s.id, 'meat', 10, Jan);
  ok('超容再存：报满、不存', r2.ok === false && r2.full === true);
}

// 3) 取出：先进先出（先取最早存下的批次）
{
  const s = larder.registerCache('cache_fifo', 0, 100);
  larder.deposit(s.id, 'meat', 5, Jan);          // 最早：肉
  larder.deposit(s.id, 'berry', 5, Jan + DAY);   // 稍晚：野果
  const r = larder.withdraw(s.id, null, 3, Jan + 2 * DAY);
  ok('取 3 份成功', r.ok && r.portions === 3);
  ok('先进先出：取出的是最早的「肉」', r.kind === 'meat', 'got ' + r.kind);
  const sum = larder.stockSummary(s, Jan + 2 * DAY);
  ok('肉剩 2 份', (sum.meat || 0) === 2, JSON.stringify(sum));
  ok('野果未动仍 5 份', (sum.berry || 0) === 5, JSON.stringify(sum));
  const r2 = larder.withdraw(s.id, 'meat', 100, Jan + 2 * DAY);
  ok('取肉不超存量', r2.portions === 2, JSON.stringify(r2));
}

// 4) 温度决定保鲜：深冬冻窖能存 → 开春解冻就坏 → 只有肉干扛得过解冻期
//    （对应现实：秋季猎获靠冻土/积雪地窖存到冬末；开春地表解冻，剩肉很快腐败；
//      真正能"吃到开春"的是风干+熏制出来的肉干。）
{
  const Feb = new Date(2026, 1, 14, 12).getTime();   // 深冬（Jan 15 + 30 天，仍在冬）
  const Mar = new Date(2026, 2, 6, 12).getTime();    // 开春（Jan 15 + 50 天，已回零上）
  const cache = larder.registerCache('cache_winter', 0, 100);   // 北境：冬 ≈ −24℃、春 ≈ +1℃
  const cave = larder.ensureCaveStore(330, 340);                // 洞内恒温 2℃
  larder.deposit(cache.id, 'meat', 100, Jan);
  larder.deposit(cave.id, 'meat', 100, Jan);

  // 深冬：冻窖里的鲜肉冻住了（在）；常温岩洞里的已坏尽
  larder.decay(Feb);
  const cacheFeb = larder.stockSummary(cache, Feb);
  const caveFeb = larder.stockSummary(cave, Feb);
  ok('深冬：冻窖里的鲜肉仍在（冻住了）', (cacheFeb.meat || 0) === 100, JSON.stringify(cacheFeb));
  ok('深冬：常温岩洞里的鲜肉已坏尽', !(caveFeb.meat > 0), JSON.stringify(caveFeb));

  // 开春：北境回到零上 → 冻窖失效，剩下的鲜肉坏掉
  const evs = larder.decay(Mar);
  ok('开春解冻：冻窖里的鲜肉已坏尽（开春之后不能久存）', !(larder.stockSummary(cache, Mar).meat > 0), JSON.stringify(larder.stockSummary(cache, Mar)));
  ok('坏粮产生 larder_rot 事件', evs.some(e => e.type === 'larder_rot'));

  // 肉干（熏制脱水）：比鲜肉耐放一个数量级，足以扛过整冬
  const dry = larder.registerCache('cache_dry', 0, 100);
  larder.deposit(dry.id, 'dried_meat', 200, Jan);
  larder.deposit(cave.id, 'dried_meat', 200, Jan);   // 同一批也放常温岩洞做对照
  larder.decay(Feb);
  ok('肉干：冻窖里放足深冬仍完好', (larder.stockSummary(dry, Feb).dried_meat || 0) === 200, JSON.stringify(larder.stockSummary(dry, Feb)));
  ok('肉干：常温岩洞里同样扛得住深冬（鲜肉早坏了）', (larder.stockSummary(cave, Feb).dried_meat || 0) === 200, JSON.stringify(larder.stockSummary(cave, Feb)));
}

// 5) 双档描述可产出（不抛错、含文字）
{
  const playerMember = { role: 'member' };
  const playerScout = { role: 'scout' };
  const cache = larder.get('cache_winter');
  const m = larder.describe(cache, playerMember);
  const sc = larder.describe(cache, playerScout);
  ok('member 描述为非空数组', Array.isArray(m) && m.length > 0 && typeof m[0] === 'string');
  ok('scout 描述为非空数组', Array.isArray(sc) && sc.length > 0 && typeof sc[0] === 'string');
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
