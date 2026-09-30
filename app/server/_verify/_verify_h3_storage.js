'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_h3_storage.js —— H3 公共储藏 + 冬季防腐（README §五）
// 验收：
//   1) 存粮入洞 → 储量增加；取粮 → 减少（先进先出）；
//   2) 腐坏接季节/温度：冻窖冬季近零腐坏、夏季快腐；洞内恒温 moderate；
//   3) G1 plaster 增强工事（洞壁抹浆）提容量档（mud/straw/lime 逐级）；
//   4) 玩家可见文案（member 双档）零阿拉伯数字。
const life = require('../life');
const larder = require('../larder');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

console.log('== _verify_h3_storage ==');

// 1) 存粮/取粮增减（洞内堆放点）
{
  const pile = larder.ensurePile('cave_test', 100, 100, '试洞');
  const before = larder.usedCapacity(pile);
  const r = larder.deposit(pile.id, 'meat', 50);
  ok('存粮入洞成功', r.ok && r.stored === 50, JSON.stringify(r));
  ok('储量相应增加', larder.usedCapacity(pile) === before + 50, 'got ' + larder.usedCapacity(pile));
  const w = larder.withdraw(pile.id, 'meat', 20);
  ok('取粮成功', w.ok && w.portions === 20, JSON.stringify(w));
  ok('储量相应减少', larder.usedCapacity(pile) === before + 30, 'got ' + larder.usedCapacity(pile));
}

// 2) G1 plaster 增强工事提容量档
{
  // 未抹墙：默认 ground 容量
  const plain = larder.ensurePile('cave_plain', 200, 200, '素洞');
  ok('未抹墙堆点容量 = 400', larder.capacityOf(plain) === 400, 'got ' + larder.capacityOf(plain));
  // 抹草筋泥墙后再建堆点 → 容量档提升
  const straw = larder.ensurePile('cave_straw', 300, 300, '草筋洞', 'straw');
  ok('抹草筋泥墙堆点容量 > 素洞', larder.capacityOf(straw) > larder.capacityOf(plain),
    `straw=${larder.capacityOf(straw)} plain=${larder.capacityOf(plain)}`);
  const lime = larder.ensurePile('cave_lime', 400, 400, '钙粉洞', 'lime');
  ok('钙粉泥墙容量 > 草筋泥墙', larder.capacityOf(lime) > larder.capacityOf(straw),
    `lime=${larder.capacityOf(lime)} straw=${larder.capacityOf(straw)}`);
  // 先堆后抹：upgradePileCapacity 把已有堆点提档（只升不降）
  const later = larder.ensurePile('cave_later', 500, 500, '后抹洞');
  const capBefore = larder.capacityOf(later);
  larder.upgradePileCapacity('cave_later', 'lime');
  const upgraded = larder.get(later.id);
  ok('先堆后抹：upgradePileCapacity 提档', larder.capacityOf(upgraded) > capBefore,
    `${capBefore} -> ${larder.capacityOf(upgraded)}`);
  larder.upgradePileCapacity('cave_later', 'mud');   // 更低等级不应降回
  ok('提档只升不降（低等级不回退）', larder.capacityOf(larder.get(later.id)) === larder.pileCapacity('lime'));
}

// 3) 腐坏接季节/温度：冻窖冬季近零、夏季快
{
  // 北境冻窖（y=100）
  const cache = larder.registerCache('cache_season', 50, 100, '试冻窖');
  const Jan = new Date(2026, 0, 15, 12).getTime();   // 冬
  const Jul = new Date(2026, 6, 15, 12).getTime();   // 夏
  ok('冬季冻窖温度 ≤ 0（冻住）', larder.storeTempC(cache, Jan) <= 0, 'got ' + larder.storeTempC(cache, Jan));
  ok('夏季冻窖温度 > 10（暖）', larder.storeTempC(cache, Jul) > 10, 'got ' + larder.storeTempC(cache, Jul));

  // 冬季存肉，放 30 天 → 不馊
  larder.deposit(cache.id, 'meat', 40, Jan);
  larder.decay(Jan + 30 * DAY, true);
  const winterLeft = larder.usedCapacity(larder.get(cache.id));
  ok('冻窖冬季 30 天肉不腐（仍在）', winterLeft === 40, 'left=' + winterLeft);

  // 夏季存肉，放 30 天 → 整批馊掉
  larder.deposit(cache.id, 'meat', 40, Jul);
  larder.decay(Jul + 30 * DAY, true);
  const summerLeft = larder.usedCapacity(larder.get(cache.id));
  ok('冻窖夏季 30 天肉腐坏（被清出）', summerLeft < 40, 'left=' + summerLeft);
}

// 4) 玩家可见文案（member）零阿拉伯数字
{
  const pile = larder.ensurePile('cave_desc', 600, 600, '描述洞');
  larder.deposit(pile.id, 'meat', 10);
  const member = { role: 'member', name: '路人' };
  const lines = larder.describe(pile, member);
  const leaked = (Array.isArray(lines) ? lines : [lines]).join('\n').match(/[0-9]+/g);
  ok('member 仓廪描述无阿拉伯数字', !leaked, 'leaked=' + JSON.stringify(leaked));
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
