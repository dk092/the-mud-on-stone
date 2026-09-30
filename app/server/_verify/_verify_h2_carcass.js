'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_h2_carcass.js —— H2 尸体实体 + 取肉（README §四）
// 验收：
//   1) 落坑困死 → 世界坐标 carcass（source='trap'），无归属（无 ownerId，谁都能割）；
//   2) 取肉多次递减 → 耗尽消失（remaining=0，再割被拒）；
//   3) 冬慢夏快：同等时长内冬季残留 ≫ 夏季（食腐/腐坏随气温）；
//   4) 实体字段含 source(hunt|trap|natural)，自然死亡/围猎来源可辨。
const carcass = require('../carcass');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

console.log('== _verify_h2_carcass ==');

// 1) 落坑困死 → 世界坐标 carcass，带 source='trap'，无归属字段
{
  const victim = { kind: 'mammoth', x: 544, y: 103, description: '一头陷在坑里的猛犸' };
  const c = carcass.spawnFromVictim(victim, { byName: '阿石', source: 'trap' });
  ok('落坑留下世界坐标尸体', typeof c.x === 'number' && typeof c.y === 'number');
  ok('source 标记为 trap（落坑困死）', c.source === 'trap', 'got ' + c.source);
  ok('尸体无归属字段（无 ownerId/owner，方案 A）',
    !('ownerId' in c) && !('owner' in c), 'keys=' + Object.keys(c).join(','));
  ok('byName 仅叙事记录放倒者，不构成归属', c.byName === '阿石');
  // 任何人走到近旁都能检索到、可下刀（carve 不接收玩家身份）
  ok('nearbyWithMeat 不挑人（坐标命中即返回）',
    carcass.nearbyWithMeat(545, 104, 20).some(x => x.id === c.id));
}

// 2) 取肉多次递减 → 耗尽消失
{
  const c = carcass.spawn({ kind: 'deer', x: 10, y: 10, source: 'trap' });
  const total = c.remaining;
  let got = 0;
  let r;
  do { r = carcass.carve(c.id, 3); if (r.ok) got += r.portions; } while (r.ok);
  ok('反复取肉累计取走全部', got === total, `got=${got} total=${total}`);
  ok('耗尽后 remaining=0', c.remaining === 0);
  ok('耗尽后再取被拒', carcass.carve(c.id, 1).ok === false);
  ok('耗尽后 nearbyWithMeat 不再返回（只剩骨架）',
    !carcass.nearbyWithMeat(10, 10, 20).some(x => x.id === c.id));
}

// 3) 冬慢夏快：同等 6 小时（冻透宽限内、未过保），冬季残留 ≫ 夏季
{
  const Jan = new Date(2026, 0, 15, 12).getTime();   // 冬
  const Jul = new Date(2026, 6, 15, 12).getTime();   // 夏
  // —— 冬季：北境冷，倒毙 6h（冻透宽限内）——
  const winter = carcass.spawn({ kind: 'mammoth', x: 10, y: 100 });
  winter.killedAt = Jan - 6 * HOUR; winter.lastDecayAt = winter.killedAt;
  carcass.decay(Jan);
  const wKeep = winter.remaining / winter.totalPortions;   // 立即快照（避免后续 decay 再处理它）
  ok('冬季 6h 几乎不损（>99% 保留）', wKeep > 0.99, 'keep=' + wKeep.toFixed(4));
  ok('冬季 6h 内未冻透（宽限期内可下刀）', winter.frozenHard === false);
  ok('冬季 6h 内未腐烂', winter.rotten === false);

  // —— 夏季：南境暖，倒毙 6h ——
  const summer = carcass.spawn({ kind: 'mammoth', x: 2000, y: 400 });   // 远点，避免与冬季尸体混算
  summer.killedAt = Jul - 6 * HOUR; summer.lastDecayAt = summer.killedAt;
  carcass.decay(Jul);
  const sKeep = summer.remaining / summer.totalPortions;
  ok('夏季 6h 被食腐/暖蚀削损（低于冬季保留率）', sKeep < wKeep, `winter=${wKeep.toFixed(4)} summer=${sKeep.toFixed(4)}`);
  ok('夏季 6h 未过保腐烂（6h 内）', summer.rotten === false);
}

// 4) 三种来源可辨
{
  const trap = carcass.spawn({ kind: 'rhino', x: 1, y: 1, source: 'trap' });
  const hunt = carcass.spawn({ kind: 'aurochs', x: 2, y: 2, source: 'hunt' });
  const natural = carcass.spawn({ kind: 'mammoth', x: 3, y: 3, source: 'natural' });
  ok('trap/hunt/natural 三种来源可辨',
    trap.source === 'trap' && hunt.source === 'hunt' && natural.source === 'natural');
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
