'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_larder.js —— 储藏点（洞内堆放点 / 冻窖）：容量 / 存取 / 先进先出 / 温度保鲜 / **系统不发仓**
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

// 0) 【v0.7.21 用户定案】游戏初期**不设置公共粮仓**
//    原话："游戏初期不设置公共粮仓，玩家自己的洞穴内的东西，任何人都可以拾取。"
//    ⇒ 世界启动时一处都不该有；唯一诞生地是"有人在完整洞里真放下东西"那一刻。
//    本段只做**纯逻辑 + 源码**两层断言（不启 world，免得被别的初始化掩盖）。
{
  ok('模块刚加载时一处储藏点都没有', larder.list().length === 0, 'len=' + larder.list().length);
  ok('larder 不再导出 ensureCaveStore（系统发仓的入口已删）',
    typeof larder.ensureCaveStore === 'undefined');
  ok('larder 导出 ensurePile / rekindStore（懒创建 + 老档改格）',
    typeof larder.ensurePile === 'function' && typeof larder.rekindStore === 'function');

  const srcWorld = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'world.js'), 'utf8');
  const noComments = srcWorld.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  ok('world.js 里没有 initCaveLarder 了（启动时不再发仓）', !/initCaveLarder\s*\(/.test(noComments));
  ok('world.js 里没有 registerShelterStore 了（挖成洞也不发仓）',
    !/registerShelterStore\s*\(/.test(noComments));
  ok('world.js 不再调用 larder.ensureStore / ensureCaveStore（唯一入口是 ensurePile）',
    !/larder\.ensureStore\s*\(/.test(noComments) && !/larder\.ensureCaveStore\s*\(/.test(noComments));
  // ⚠️ 2026-09-24：world.js 正在按 AGENTS.md §2.1 切分，ensurePileHere 已搬进 server/worldHide.js。
  //    这条断言的**语义**没变（"全服只有一处会凭空建仓"），但扫面必须覆盖**所有 worldXxx 分片**，
  //    否则每切一刀就假红一次——那会训练人去无视红灯（比没断言更糟）。
  const splitSrc = _vdFs.readdirSync(_vdPath.join(__dirname, '..'))
    .filter(f => /^world[A-Z].*\.js$/.test(f)).sort()
    .map(f => _vdFs.readFileSync(_vdPath.join(__dirname, '..', f), 'utf8'));
  const allNoComments = [noComments, ...splitSrc]
    .map(s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')).join('\n');
  const nDef = (allNoComments.match(/function ensurePileHere\s*\(/g) || []).length;
  const nNew = (allNoComments.match(/larder\.ensurePile\s*\(/g) || []).length;
  ok('懒创建入口只有一个（ensurePileHere 在 world.js + 全部分片里只定义一次）', nDef === 1, 'n=' + nDef);
  ok('★ 只有它会真的建仓（larder.ensurePile 在 world.js + 全部分片里只调一次）', nNew === 1, 'n=' + nNew);
  ok('迁移函数只"改格"不"新建"（migrateLegacyLarders 里没有 ensure* 调用）',
    (() => {
      const m = noComments.match(/function migrateLegacyLarders[\s\S]*?\n}/);
      return !!m && !/larder\.ensure/.test(m[0]);
    })());
}

// 0b) 懒创建：一洞一堆、可重复调用；不在洞里就什么都不建
{
  const pile = larder.ensurePile('verify_cave', 330, 340, '验证洞');
  ok('ensurePile 建出洞内堆放点（kind=ground）', !!pile && pile.kind === 'ground', JSON.stringify(pile && pile.kind));
  ok('id 是一洞一档（pile_<洞id>）', pile.id === 'pile_verify_cave', pile.id);
  ok('默认名带洞名', /验证洞/.test(pile.name) && /堆放点/.test(pile.name), pile.name);
  ok('重复调用**不**多建一处', larder.ensurePile('verify_cave', 999, 999, '别的名字') === pile
    && larder.list().filter(s => s.kind === 'ground').length === 1);
  ok('无归属字段 / 无配额字段（铁律 7：这是设计不是欠债）',
    !('owner' in pile) && !('ownerName' in pile) && !('quota' in pile) && !('lock' in pile));
  ok('洞内堆放点容量远小于冻窖（逼出冻窖/肉干工艺）',
    larder.CAPACITY.ground < larder.CAPACITY.cache,
    'ground=' + larder.CAPACITY.ground + ' cache=' + larder.CAPACITY.cache);
  ok('洞内堆放点恒温（≈年均气温 2℃，阴凉但非冻窖）', larder.storeTempC(pile, Jan) === 2, 'got ' + larder.storeTempC(pile, Jan));
}

// 1) 登记另一类：冻窖（玩家挖出来的，仍走老路径）
{
  const cache = larder.registerCache('cache_test_1', 544, 100, '冻窖');
  ok('冻窖已登记（kind=cache）', cache.kind === 'cache');
  ok('冻窖追随环境气温（严冬 ≤ 0）', larder.storeTempC(cache, Jan) <= 0, 'got ' + larder.storeTempC(cache, Jan));
}

// 1b) 老档迁移：系统发的「岩洞公共仓」降格成堆放点，**里面的吃食一份不动**
{
  const legacy = larder.ensureStore({ id: 'larder_cave_old', kind: 'cave', name: '旧洞·公共仓', x: 0, y: 0, capacity: 6000 });
  larder.deposit(legacy.id, 'meat', 3000, Jan);
  const kept = larder.usedCapacity(legacy);
  const out = larder.rekindStore(legacy.id, { id: 'pile_old', kind: 'ground',
    name: '旧洞·堆放点', capacity: larder.CAPACITY.ground });
  ok('改格成功且换了 id', !!out && out.id === 'pile_old' && larder.get('larder_cave_old') === null);
  ok('容量降到堆放点量级', out.capacity === larder.CAPACITY.ground, 'cap=' + out.capacity);
  ok('**存量一份没丢**（迁移不是删档）', larder.usedCapacity(out) === kept, 'kept=' + kept + ' now=' + larder.usedCapacity(out));
  ok('超容的堆放点自然"塞不下了"（不再往里存）',
    larder.deposit(out.id, 'meat', 1, Jan).ok === false);
  ok('目标 id 已被占用时不覆盖（宁可留原名，也不让两摊变一摊）', (() => {
    const a = larder.ensurePile('clash_a', 0, 0, 'A');
    const b = larder.ensurePile('clash_b', 0, 0, 'B');
    larder.rekindStore(b.id, { id: a.id });
    return larder.get(a.id) === a && larder.get(b.id) === b;
  })());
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
  const cave = larder.ensurePile('verify_cave_temp', 330, 340, '验证洞');  // 洞内恒温 2℃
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

// 6) 【v0.7.21 · 铁律 8 第一类】"闻得出馊了"是**学来的**：盘点文案受 `knowsFoodSafety` 门禁
//    用户定案："增加一个判断食物是否可吃的技能"。判据**只落在呈现层**：
//    坏没坏照实算（`stockSummary` 的 `:spoiled` 后缀照出），**说不说**看角色认不认得出。
//    ⛔ 别把判据挪去拦结算（"不会辨食就烂不掉"是把认知边界**反着**用）。
{
  const now = Date.now();
  const pile = larder.ensurePile('verify_cave_fs', 331, 341, '验证洞乙');   // 洞内恒温 2℃（非冻窖）
  larder.deposit(pile.id, 'meat', 5, now - 100 * DAY);   // 久到必然发馊（洞内 2℃，鲜肉约三日即坏）
  const sum = larder.stockSummary(pile, now);
  ok('（对照）后端照实判它馊了 —— 与玩家认不认得出无关',
    Object.keys(sum).some(k => k.endsWith(':spoiled')), JSON.stringify(sum));

  const SK = { food_safety: { learnedAt: 1, taughtBy: '族中长者' } };        // 会辨食
  const knowing = (role) => ({ role, skills: SK, tutorial: { finished: true } });
  const unknowing = (role) => ({ role, tutorial: { finished: false } });      // 引导中 ⇒ 还没学到
  // 两种口径的词不一样（member"闻着不对" / scout"已经馊掉的"）⇒ 判据取并集
  const SMELL = /馊|闻着不对/;

  const mKnow = larder.describe(pile, knowing('member')).join(' ');
  const mNo = larder.describe(pile, unknowing('member')).join(' ');
  ok('认得辨食（member）⇒ 盘点里点出坏味', SMELL.test(mKnow), mKnow);
  ok('★认不出（member，引导中）⇒ 盘点里**只字不提**坏味（那堆肉跟好肉没两样）',
    !SMELL.test(mNo), mNo);

  const sKnow = larder.describe(pile, knowing('scout')).join(' ');
  const sNo = larder.describe(pile, unknowing('scout')).join(' ');
  ok('认得辨食（scout 观测档）⇒ 同样点出', SMELL.test(sKnow), sKnow);
  ok('★认不出（scout 观测档）⇒ 同样不提（原始观测里也只有"有兽肉"，没有"坏了"）',
    !SMELL.test(sNo), sNo);

  // 兼容口径的另一半：**没有** `tutorial` 字段（引导之前的老档 / 验证角色）⇒ 视为认得。
  //   方向是"不收回既有能力"——升级前他本来就能看见"发馊"，不能一升级就给他蒙上。
  //   与 `skills.requireSkill`（"无引导状态一律放行"）同一条口径。
  ok('兼容：无 tutorial 字段（老档 / 验证角色）⇒ 视为认得',
    SMELL.test(larder.describe(pile, { role: 'member' }).join(' ')));
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
