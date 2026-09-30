'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-chron-trustee-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_chronicle_trustee.js —— T2 托管大事回声：
//   1. 陷阱修复完工（broken→armed，手动试机关）→ 史册出现 trustee_repair 条目；
//   2. 石球托管卸料归堆（haulTick）→ 史册出现 trustee_haul 条目；
//   3. 分肉割够议定成数（addTaken 越过 shareTarget）→ 史册出现 trustee_butcher 条目；
//   4. 同一目标 id 在节流窗口内重复完工 → 不重复记账；
//   5. 不同目标 id → 各自记账；
//   6. 全部 trustee 文案零阿拉伯数字（铁律 1）。

const world = require('../world');
const traps = require('../traps');
const haul = require('../haul');
const carcass = require('../carcass');
const chronicle = require('../chronicle');
world.init();

const CHRON_DIR = _vpath.join(_vSANDBOX, 'chronicles');

let fail = 0, pass = 0;
function check(cond, msg, detail) {
  if (cond) { console.log(`  ok   ${msg}`); pass++; }
  else { fail++; console.log(`  FAIL ${msg}${detail ? '  :: ' + detail : ''}`); }
}

// 读沙箱里全部世界事件史册（kind==='world_event'），按 ts 排序
function readWorldEvents() {
  if (!_vf.existsSync(CHRON_DIR)) return [];
  return _vf.readdirSync(CHRON_DIR)
    .filter(f => f.endsWith('.json') && f !== 'meta.json')
    .map(f => { try { return JSON.parse(_vf.readFileSync(_vpath.join(CHRON_DIR, f), 'utf8')); } catch { return null; } })
    .filter(e => e && e.kind === 'world_event')
    .sort((a, b) => a.ts - b.ts);
}
const trusteeOf = (t) => readWorldEvents().filter(e => e.type === t);

// —— 造玩家 ——
const fakeSocket = { data: {}, emit() {} };
const rm = world.enterWorld(fakeSocket, { name: '守坑人', role: 'member' });
const pm = world.state.players.get(rm.player.id);
const PX = 600, PY = 500;
pm.x = PX; pm.y = PY; pm.task = null; pm.craft = null; pm.building = null; pm.manualCraft = null;
pm.life.fatigue = 0; pm.online = true;
pm.marks = pm.marks || { confirmed: [], suspected: [], path: [] };

function makeBalls(n) {
  const balls = [];
  for (let i = 0; i < n; i++) balls.push({ kind: 'stone_ball', type: 'stone_ball', quality: 'fair', edge: false });
  return balls;
}

console.log('\n========== T2 托管大事回声（修坑 / 搬石球 / 分肉）==========\n');

// ---------- 1. 陷阱修复完工 → trustee_repair ----------
console.log('--- 1. 陷阱修复完工入史（type:trustee_repair）---');
{
  const pitA = `trap_verify_A`;
  traps.addTrap({ id: pitA, type: 'big_pit', name: '猎象陷坑', x: PX, y: PY, ownerId: pm.id, ownerName: pm.name, trapState: 'broken', createdAt: Date.now() });
  traps.patchTrap(pitA, { repair: { stage: 3, stageStartedAt: null, byId: pm.id } });   // 三道已毕，待试机关

  const before = trusteeOf('trustee_repair').length;
  pm.x = PX; pm.y = PY;
  const r = world.command(pm.id, '试机关');
  check(r.ok === true, '1. 手动「试机关」复坑受理', r && r.error);
  const t = traps.getTrap(pitA);
  check(t && t.trapState === 'armed', '1. 陷阱回到 armed（真正完工）', t && t.trapState);
  const evs = trusteeOf('trustee_repair');
  check(evs.length === before + 1, '1. 复坑完工后记一条 trustee_repair',
    `before=${before} now=${evs.length}`);
  const mine = evs[evs.length - 1];
  check(mine && mine.meta && mine.meta.trapId === pitA, '1. 条目 meta.trapId 指向本坑',
    mine && mine.meta && JSON.stringify(mine.meta));

  // —— 同一口坑再次砸破、再次修好 → 节流窗口内不重复记账 ——
  traps.patchTrap(pitA, { trapState: 'broken', repair: { stage: 3, stageStartedAt: null, byId: pm.id } });
  world.command(pm.id, '试机关');
  const evs2 = trusteeOf('trustee_repair');
  check(evs2.length === before + 1, '1. 同坑短时间内再修好被节流（不重复记账）',
    `now=${evs2.length} expect=${before + 1}`);

  // —— 另一口坑（不同 id）→ 各自记账 ——
  const pitB = `trap_verify_B`;
  traps.addTrap({ id: pitB, type: 'big_pit', name: '猎象陷坑', x: PX + 3, y: PY + 3, ownerId: pm.id, ownerName: pm.name, trapState: 'broken', createdAt: Date.now() });
  traps.patchTrap(pitB, { repair: { stage: 3, stageStartedAt: null, byId: pm.id } });
  world.command(pm.id, '试机关');
  const evs3 = trusteeOf('trustee_repair');
  check(evs3.length === before + 2, '1. 不同坑 id 各自记账',
    `now=${evs3.length} expect=${before + 2}`);
  for (const e of evs3) console.log(`  · [trustee_repair] ${e.text}`);
  traps.removeTrap(pitA); traps.removeTrap(pitB);
}

// ---------- 2. 石球托管卸料归堆 → trustee_haul ----------
console.log('\n--- 2. 石球托管卸料入史（type:trustee_haul）---');
{
  haul.state.caches = [];
  // 堆 A 在 (HX, HY)，堆 B 在 (HX+120, HY)
  const HX = PX + 200, HY = PY;
  pm.x = HX; pm.y = HY;
  pm.inventory = makeBalls(4);
  haul.dump(pm);                 // 先就地码一堆 A
  const cacheA = haul.nearest(HX, HY, haul.HAUL_PX);
  check(cacheA != null, '2. 脚边有石球堆 A');

  // 起托管 + 背上有球 → haulTick 卸料归堆 A
  pm.ballHaulTask = { startedAt: Date.now() };
  pm.inventory = makeBalls(3);
  const before = trusteeOf('trustee_haul').length;
  world.tickBallHaul([pm]);
  let evs = trusteeOf('trustee_haul');
  check(evs.length === before + 1, '2. 卸料归堆 A 后记一条 trustee_haul',
    `before=${before} now=${evs.length}`);
  check(evs[evs.length - 1].meta && evs[evs.length - 1].meta.cacheId === cacheA.id,
    '2. 条目 meta.cacheId 指向堆 A', JSON.stringify(evs[evs.length - 1].meta));

  // 同堆 A 再卸一回 → 节流不重复
  pm.inventory = makeBalls(2);
  world.tickBallHaul([pm]);
  evs = trusteeOf('trustee_haul');
  check(evs.length === before + 1, '2. 同堆短时间内再卸料被节流',
    `now=${evs.length} expect=${before + 1}`);

  // 走到另一堆 B（不同 cache id）→ 各自记账
  pm.x = HX + 120; pm.y = HY;
  pm.inventory = makeBalls(3);
  haul.dump(pm);
  const cacheB = haul.nearest(HX + 120, HY, haul.HAUL_PX);
  check(cacheB && cacheB.id !== cacheA.id, '2. 另一堆 B 是不同 id', cacheB && cacheB.id);
  pm.ballHaulTask = { startedAt: Date.now() };
  pm.inventory = makeBalls(3);
  world.tickBallHaul([pm]);
  evs = trusteeOf('trustee_haul');
  check(evs.length === before + 2, '2. 不同堆 id 各自记账',
    `now=${evs.length} expect=${before + 2}`);
  for (const e of evs) console.log(`  · [trustee_haul] ${e.text}`);
  pm.ballHaulTask = null;
}

// ---------- 3. 分肉割够议定成数 → trustee_butcher ----------
console.log('\n--- 3. 分肉完工入史（type:trustee_butcher）---');
{
  const cA = carcass.spawn({ kind: 'deer', x: PX, y: PY, desc: '一头倒毙的鹿', source: 'hunt' });
  carcass.setShare(cA, pm.name, 5);                 // 五成
  const target = carcass.shareTarget(cA, pm.name);
  check(target > 0, '3. shareTarget 为正', String(target));

  const before = trusteeOf('trustee_butcher').length;
  // 先割到差一份（不达成数）→ 不应记
  carcass.addTaken(cA, pm.name, Math.max(0, target - 1));
  let evs = trusteeOf('trustee_butcher');
  check(evs.length === before, '3. 割到差一份时不记账（未完工）',
    `now=${evs.length} expect=${before}`);
  // 再割一份越过成数 → 完工，记一条
  carcass.addTaken(cA, pm.name, 1);
  evs = trusteeOf('trustee_butcher');
  check(evs.length === before + 1, '3. 割够成数后记一条 trustee_butcher',
    `now=${evs.length} expect=${before + 1}`);
  check(evs[evs.length - 1].meta && evs[evs.length - 1].meta.carcassId === cA.id,
    '3. 条目 meta.carcassId 指向本尸', JSON.stringify(evs[evs.length - 1].meta));

  // 同一具尸体再割（已越过成数）→ 不再触发
  carcass.addTaken(cA, pm.name, 5);
  evs = trusteeOf('trustee_butcher');
  check(evs.length === before + 1, '3. 同尸已割足后再割不重复记账',
    `now=${evs.length} expect=${before + 1}`);

  // 另一具尸体（不同 id）→ 各自记账
  const cB = carcass.spawn({ kind: 'deer', x: PX + 40, y: PY, desc: '又一头倒毙的鹿', source: 'hunt' });
  carcass.setShare(cB, pm.name, 10);
  const tB = carcass.shareTarget(cB, pm.name);
  carcass.addTaken(cB, pm.name, tB);
  evs = trusteeOf('trustee_butcher');
  check(evs.length === before + 2, '3. 不同尸体 id 各自记账',
    `now=${evs.length} expect=${before + 2}`);
  for (const e of evs) console.log(`  · [trustee_butcher] ${e.text}`);
}

// ---------- 4. 全部 trustee 文案零阿拉伯数字 ----------
console.log('\n--- 4. trustee 文案零阿拉伯数字（铁律 1）---');
{
  const all = [...trusteeOf('trustee_repair'), ...trusteeOf('trustee_haul'), ...trusteeOf('trustee_butcher')];
  const bad = all.filter(e => /[0-9]/.test(e.text));
  check(all.length >= 3, `至少三类各记一条（实=${all.length}）`, String(all.length));
  check(bad.length === 0, `全部 ${all.length} 条 trustee 文案无阿拉伯数字`,
    bad.map(e => `${e.type}:${e.text}`).join(' ｜ '));
}

// ---------- 总结 ----------
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
