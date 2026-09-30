'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_carcass.js —— 尸体实体：真实出肉 / 分割 / 温度相关变质 / 食腐
const life = require('../life');
const carcass = require('../carcass');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const YEAR = 365 * DAY;

console.log('== _verify_carcass ==');

// 0) 季节与气温基线
{
  const Jan = new Date(2026, 0, 15).getTime();   // 冬
  const Jul = new Date(2026, 6, 15).getTime();   // 夏
  ok('冬季北境气温 ≤ 0（可冻）', life.ambientTempC(Jan, 100) <= 0, 'got ' + life.ambientTempC(Jan, 100));
  ok('夏季南境气温 > 10（易腐）', life.ambientTempC(Jul, 400) > 10, 'got ' + life.ambientTempC(Jul, 400));
  ok('冬季比夏季冷', life.ambientTempC(Jan, 250) < life.ambientTempC(Jul, 250));
  // 温度相关腐坏
  const Jan30 = Jan + 30 * DAY;
  ok('肉在严冬 30 天不馊', !life.isFoodSpoiled('meat', Jan, Jan30, { tempC: -20 }));
  ok('肉在盛夏 30 天已馊', life.isFoodSpoiled('meat', Jul, Jul + 30 * DAY, { tempC: 25 }));
  ok('缺省无温度参数时走基准（兼容旧行为）',
     life.isFoodSpoiled('meat', Jan, Jan + 48 * HOUR) === true);
}

// 1) 真实出肉量级
{
  const c = carcass.spawn({ kind: 'mammoth', x: 544, y: 103, desc: '一头壮实母象' });
  ok('猛犸出肉 ≈7200 份（非旧值 12）', c.totalPortions === 7200, 'got ' + c.totalPortions);
  ok('初始剩余 = 总量', c.remaining === 7200);
  ok('鹿出肉 ≈140 份', carcass.yieldFor('deer') === 140, 'got ' + carcass.yieldFor('deer'));
}

// 2) 分割取肉
{
  const c = carcass.spawn({ kind: 'mammoth', x: 0, y: 0 });
  const before = c.remaining;
  const r = carcass.carve(c.id, 8);
  ok('割 8 份成功', r.ok && r.portions === 8, JSON.stringify(r));
  ok('剩余相应减少', c.remaining === before - 8, 'got ' + c.remaining);
  const r2 = carcass.carve(c.id, 999999);
  ok('超额切割被截断到剩余量', r2.ok && r2.portions === before - 8, JSON.stringify(r2));
  ok('割空后再割返回错误', carcass.carve(c.id, 1).ok === false);
  ok('割空后 remaining=0', c.remaining === 0);
}

// 3) 变质与"冻透禁割"（v0.5.1 语义变更：冻住 ≠ 完好保存，而是**切不动 → 作废**）
{
  const Jan = new Date(2026, 0, 15, 12).getTime();   // 冬季
  const Jul = new Date(2026, 6, 15, 12).getTime();   // 夏季

  // 冬季北境尸体（y=100 → 约 −24℃）：倒毙 30 天 ≫ 12h 冻透宽限
  const cold = carcass.spawn({ kind: 'mammoth', x: 10, y: 100 });
  cold.killedAt = Jan - 30 * DAY; cold.lastDecayAt = cold.killedAt;
  const coldEvs = carcass.decay(Jan);
  ok('冻透后 remaining 归零（剩肉作废，非"完好保存"）', cold.remaining === 0, 'got ' + cold.remaining);
  ok('冻透后 frozenHard=true', cold.frozenHard === true);
  ok('冻透未判腐烂（是冻废，不是烂掉）', cold.rotten === false);
  ok('产生 frozen_waste 事件（供全服广播）', coldEvs.some(e => e.type === 'frozen_waste'));
  ok('冻透后 carve 被拒且带 frozenHard 标记',
     (() => { const r = carcass.carve(cold.id, 1); return r.ok === false && r.frozenHard === true; })());

  // 冬季尸体仍在 12h 宽限内：还能下刀
  const grace = carcass.spawn({ kind: 'mammoth', x: 10, y: 100 });
  grace.killedAt = Jan - 6 * HOUR; grace.lastDecayAt = grace.killedAt;
  carcass.decay(Jan);
  ok('宽限期内可割（frozenHard=false）', carcass.canCarve(grace, Jan).ok === true && grace.frozenHard === false);

  // 夏季南境尸体（y=400 → 约 20℃），倒毙 6 小时（仍在保质窗内）
  const warm = carcass.spawn({ kind: 'mammoth', x: 10, y: 400 });
  warm.killedAt = Jul - 6 * HOUR; warm.lastDecayAt = warm.killedAt;
  carcass.decay(Jul);
  const warmKeep = warm.remaining / warm.totalPortions;
  ok('暖天 6 小时即被食腐削损（<99%）', warmKeep < 0.99, 'kept=' + warmKeep.toFixed(4));
  ok('暖天尚在保质窗内、未整具腐烂', warm.rotten === false && warmKeep > 0.9);
  ok('暖天可割（未冻结）', carcass.canCarve(warm, Jul).ok === true);
}

// 4) 变质到期限 → 烂尽（只剩骨架）
{
  const Jul = new Date(2026, 6, 15, 12).getTime();
  const hot = carcass.spawn({ kind: 'mammoth', x: 10, y: 400 });
  hot.killedAt = Jul - 30 * DAY; hot.lastDecayAt = hot.killedAt;   // 暖天远超保质期
  const evs = carcass.decay(Jul);
  ok('过保后 rotten=true 且 remaining=0', hot.rotten === true && hot.remaining === 0);
  ok('产生 rot 事件', evs.some(e => e.type === 'rot'));
}

// 5) 近旁检索
{
  const c = carcass.spawn({ kind: 'deer', x: 500, y: 500 });
  ok('nearbyWithMeat 命中（20px 内）', carcass.nearbyWithMeat(505, 505, 20).some(x => x.id === c.id));
  ok('nearbyWithMeat 不命中（远离）', !carcass.nearbyWithMeat(0, 0, 20).some(x => x.id === c.id));
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
