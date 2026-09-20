'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_hosting_policy.js —— 三档托管策略（config.hosting.policy）
//   protect 离线免疫（旧基线）/ sustain 粮尽真死（当前默认）/ harsh 离线与在线同权
//   这一条把"下线逃避"从"免费保命"改成"要吃饭"——是本阶段最关键的一次规则级改动。
const world = require('../world');
const life = require('../life');
const larder = require('../larder');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_hosting_policy ==');
world.init();

const H = CONFIG.config.hosting;
const ORIGINAL_POLICY = H.policy;

/** 造一个离线角色放进世界（绕过 enterWorld，直接构造最小可用对象） */
function makeOffline(id, x = 300, y = 300) {
  const p = {
    id, name: id, role: 'scout', x, y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    materials: { pebble: 0, flint: 0, wood: 0, rope: 0 },
    inventory: [], task: null, building: null, craft: null, carveAt: 0,
    online: false, socket: null, offlineSince: Date.now(), offlineSnapshot: null,
    caretaker: null, pendingConfirm: null, pendingNotices: [], tutorial: null,
    createdAt: Date.now(), lastSeen: Date.now()
  };
  world.state.players.clear();     // 只留本场景的角色，保证断言不被干扰
  world.state.players.set(id, p);
  return p;
}

/**
 * 逐小时推进（模拟真实主循环）：真实时间在测试里不流动，故手工把 lastTick 拨回 1 小时。
 * @returns {number} 第几小时死的；没死返回 -1
 */
function simulate(p, days) {
  const steps = days * 24;
  for (let i = 0; i < steps; i++) {
    p.life.lastTick = Date.now() - 3600 * 1000;
    world.tickLife();
    if (p.life.dead) return i;
  }
  return -1;
}

// ─────────────────────────────────────────────────────────────
// A) protect：离线免疫——没有一粒存粮，10 天照样活着
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'protect';
  const p = makeOffline('p_protect');
  const died = simulate(p, 10);
  ok('protect：空粮仓离线 10 天 → 活着', died === -1 && !p.life.dead);
  ok('protect：饥饿被托底（≥50）', p.life.hunger >= 50, 'hunger=' + p.life.hunger.toFixed(1));
  ok('protect：健康不降反升', p.life.health > 90, 'health=' + p.life.health.toFixed(1));
}

// ─────────────────────────────────────────────────────────────
// B) sustain（默认）：空粮仓 → 真会饿死
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'sustain';
  const p = makeOffline('p_sustain_empty');
  const died = simulate(p, 12);
  ok('sustain：空粮仓离线 → 真死（下线不再免费）', p.life.dead === true, 'diedAtHour=' + died);
  ok('sustain：死因是饥饿（starvation）', p.life.deathCause === 'starvation', 'cause=' + p.life.deathCause);
  ok('sustain：死得不算太快（给了几天的缓冲）', died > 24, 'diedAtHour=' + died);
}

// ─────────────────────────────────────────────────────────────
// C) sustain + 有存粮 → 族人代食，活得下来（且真的在吃仓里的粮）
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'sustain';
  const p = makeOffline('p_sustain_fed', 300, 300);
  const store = larder.ensureCaveStore(300, 300);   // 就在他"躺"的地方
  // 清空并放入 200 份熟肉
  store.items = [{ kind: 'meat', portions: 200, storedAt: Date.now() }];
  const before = larder.usedCapacity(store);
  const died = simulate(p, 10);
  const after = larder.usedCapacity(store);
  ok('sustain：粮仓有粮 → 活过 10 天', died === -1 && !p.life.dead, 'diedAtHour=' + died);
  ok('sustain：确实从粮仓里取了粮（减少了 ≥40 份）', before - after >= 40,
     `before=${before} after=${after} used=${before - after}`);
  ok('sustain：代食留下了"族人张罗过吃食"的痕迹', !!p.life.lastFedByKinAt);
}

// ─────────────────────────────────────────────────────────────
// D) harsh：离线与在线同权——粮仓再满也无人代劳
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'harsh';
  const p = makeOffline('p_harsh', 300, 300);
  const store = larder.get('larder_cave');
  store.items = [{ kind: 'meat', portions: 200, storedAt: Date.now() }];
  const before = larder.usedCapacity(store);
  const died = simulate(p, 12);
  const after = larder.usedCapacity(store);
  ok('harsh：离线 → 真死', p.life.dead === true, 'diedAtHour=' + died);
  ok('harsh：粮仓里的肉一份没动（无人代食）', before === after, `before=${before} after=${after}`);
}

// ─────────────────────────────────────────────────────────────
// E) 重启补算：settleOfflineLife 必须**分段**——否则"仓里有粮人却饿死"
//    （这是本轮踩过的真实坑，专门留一条断言防回归）
// ─────────────────────────────────────────────────────────────
{
  H.policy = 'sustain';
  const p = makeOffline('p_restart', 300, 300);
  const store = larder.ensureCaveStore(300, 300);
  store.items = [{ kind: 'meat', portions: 300, storedAt: Date.now() }];
  // 一次补算 5 天（模拟"服务器停了 5 天"）
  world.settleOfflineLife(p, 5 * 24 * 3600 * 1000);
  ok('重启补算（sustain，仓中有粮）→ 没饿死', !p.life.dead, 'health=' + p.life.health.toFixed(1));
  ok('重启补算分段推进：饥饿值合理（不是 0）', p.life.hunger > 0, 'hunger=' + p.life.hunger.toFixed(1));
  ok('重启补算期间也确实取用了粮仓', larder.usedCapacity(store) < 300,
     'left=' + larder.usedCapacity(store));

  // 对照：同样 5 天，仓里没粮 → 该走完濒死窗口
  const p2 = makeOffline('p_restart_empty', 300, 300);
  larder.get('larder_cave').items = [];
  world.settleOfflineLife(p2, 5 * 24 * 3600 * 1000);
  ok('重启补算（sustain，空仓）→ 真死', p2.life.dead === true, 'stage=' + p2.life.stage);
}

// ─────────────────────────────────────────────────────────────
// F) 向后兼容：不传 policy 时 = protect（既有 _verify / 旧调用不受影响）
// ─────────────────────────────────────────────────────────────
{
  const l = life.createLifeState({});
  life.tickLife(l, 3 * 24 * 3600 * 1000, { hosted: true });   // 故意不传 policy
  ok('缺省 policy = protect（旧调用行为不变）', !l.dead && l.hunger >= 50, 'hunger=' + l.hunger.toFixed(1));
}

H.policy = ORIGINAL_POLICY;   // 复原，避免影响同进程其他测试
console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
