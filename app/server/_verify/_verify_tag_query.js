'use strict';
// _verify_tag_query.js - 科研侧标签查询后台（docs/52 P2-④ / §五）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 输出匿名：samples[].pid 为 p_ 前缀哈希（长度 11），不含原始 pid/token/name/坐标；
//   2. 筛选生效：tag / unit / since / until / action / limit 各参数正确过滤；
//   3. 容量护栏：limit 上限 200；
//   4. 统计口径：stat 按 action#hardTags 分组计数正确。
const path = require('path');
const fs = require('fs');
const os = require('os');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-tq-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

const behaviorLog = require('../behavior-log');
const tagQuery = require('../tag-query');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

function mockPlayer(id, unit) {
  return {
    id, token: 'tk_' + id, x: 30, y: -80,
    life: { hunger: 82, thirst: 64, fatigue: 21, health: 96 },
    nearby: { herd: true },
    unitId: unit
  };
}

const baseCtx = { region: 'river_valley', season: 'winter', timeOfDay: 'day', unit: 'tribe_01',
  nearby: { berry: false, herd: true, spring: false, fire: true },
  vitals: { hunger: 82, thirst: 64, fatigue: 21, health: 96 } };

console.log('== 1) 构造样本 ==');
behaviorLog._internals._reset();
behaviorLog.record(mockPlayer('p_alice', 'tribe_01'), 'hunt', true, {});
behaviorLog.record(mockPlayer('p_bob', 'tribe_01'), 'gather', true, {});
behaviorLog.record(mockPlayer('p_carol', 'tribe_02'), 'hunt', true, {});
ok(behaviorLog.readAll().entries.length === 3, '写入 3 条行为基线');

console.log('\n== 2) 匿名输出 ==');
(async () => {
  const r = await tagQuery.query({});
  ok(r.ok && r.anon === true, 'query 返回 ok + anon 标记');
  ok(r.count === 3, '无筛选命中 3 条');
  const pidList = r.samples.map(s => s.pid);
  ok(pidList.every(p => /^p_[0-9a-f]{10}$/.test(p)), 'pid 全部为 p_+10hex 哈希：' + pidList.join(','));
  ok(!pidList.includes('p_alice') && !pidList.includes('tk_p_alice'), '原始 pid/token 不出现在输出');
  const dumped = JSON.stringify(r);
  ok(!dumped.includes('tk_p_alice') && !dumped.includes('x":30'), '输出不含 token 与坐标键');

  console.log('\n== 3) 筛选 ==');
  const byUnit = await tagQuery.query({ unit: 'tribe_01' });
  ok(byUnit.count === 2, 'unit=tribe_01 命中 2 条（实际 ' + byUnit.count + '）');
  const byAction = await tagQuery.query({ action: 'gather' });
  ok(byAction.count === 1, 'action=gather 命中 1 条');
  // 可回溯标签：RES_COLLECT（gather+ok）
  const byTagRes = await tagQuery.query({ tag: 'RES_COLLECT' });
  ok(byTagRes.count === 1, 'tag=RES_COLLECT 命中 1 条（实际 ' + byTagRes.count + '）');
  // ★设计边界：依赖 prey/detail 的标签（HUNT_LARGE_GAME/HUNT_SMALL/HUNT_TRAP_BUILD 等）
  //   无法从 behavior-log 缺省字段回溯 —— 见 tag-query.js 头注释（后续如需全标签回溯，扩展 entry 承载 detail 白名单）
  const byTagLarge = await tagQuery.query({ tag: 'HUNT_LARGE_GAME' });
  ok(byTagLarge.count === 0, '设计边界确认：HUNT_LARGE_GAME 依赖 prey，日志缺省字段下不可回溯（count=0）');

  console.log('\n== 4) 容量护栏 ==');
  for (let i = 0; i < 250; i++) {
    behaviorLog.record(mockPlayer('p_x' + i, 'tribe_09'), 'move', true, {});
  }
  const capped = await tagQuery.query({ limit: 500 });
  ok(capped.limit === 200, 'limit 上限被钳制到 200（实际 ' + capped.limit + '）');
  ok(capped.samples.length <= 200, '返回样本 ≤ 200');

  console.log('\n== 5) 统计口径 + 可回溯标签复核 ==');
  const st = (await tagQuery.query({})).stat;
  const huntKey = Object.keys(st).find(k => k.startsWith('hunt#'));
  ok(huntKey && st[huntKey] >= 1, 'stat 含 hunt# 分组：' + JSON.stringify(st).slice(0, 120));
  // 现在已有 250 条 move（fatigue<90 + nearby.herd）→ HUNT_PROTECT_SPECIES 可回溯
  const byTagProtect = await tagQuery.query({ tag: 'HUNT_PROTECT_SPECIES' });
  ok(byTagProtect.count >= 1, 'tag=HUNT_PROTECT_SPECIES 命中 ≥1（实际 ' + byTagProtect.count + '）');

  console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('EXC:', e); process.exit(1); });
