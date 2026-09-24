'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_h4_preserve.js —— H4 冻窖 / 熏制工序（README §六）
// 验收：
//   1) 冻窖/熏沟/熏房走施工状态机（TYPES 注册、多工序 stage）；
//   2) 熏肉/肉干保质期 > 生肉（脱水延长保质）；
//   3) 冻窖冬季近零腐坏 > 夏季；
//   4) 详情卡可查（冻窖/熏房/熏沟），文案零裸数。
const life = require('../life');
const larder = require('../larder');
const construction = require('../construction');
const detailCards = require('../detailCards');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const DAY = 24 * 3600 * 1000;

console.log('== _verify_h4_preserve ==');

// 1) 冻窖 / 熏沟 / 熏房走施工状态机（TYPES 注册、多工序）
{
  const T = construction.TYPES || {};
  for (const [key, label] of [['cache_pit', '冻窖'], ['smoke_trench', '熏沟'], ['smoke_house', '熏房']]) {
    const r = T[key];
    ok(`${label}（${key}）已注册为施工工序`, !!r, 'missing');
    ok(`${label} 走多工序状态机（≥3 道）`, r && (r.stages || []).length >= 3,
      r ? 'stages=' + r.stages.length : 'n/a');
  }
}

// 2) 熏肉/肉干保质期 > 生肉
{
  const meat = life.FOOD_SPOIL_MS.meat;
  const dried = life.FOOD_SPOIL_MS.dried_meat;
  const half = life.FOOD_SPOIL_MS.half_dried;
  ok('肉干保质期 ≫ 生肉（脱水延长保质）', dried > meat * 10, `dried=${dried/DAY}d meat=${meat/DAY}d`);
  ok('半干肉保质期 > 生肉', half > meat, `half=${half/DAY}d meat=${meat/DAY}d`);
}

// 3) 冻窖冬季近零腐坏 > 夏季
{
  const cache = larder.registerCache('cache_h4', 60, 100, 'H4 试冻窖');
  const Jan = new Date(2026, 0, 15, 12).getTime();
  const Jul = new Date(2026, 6, 15, 12).getTime();
  ok('冬季冻窖结冰（≤0℃）→ 近零腐坏', larder.storeTempC(cache, Jan) <= 0);
  larder.deposit(cache.id, 'meat', 40, Jan);
  larder.decay(Jan + 30 * DAY, true);
  const w = larder.usedCapacity(larder.get(cache.id));
  ok('冻窖冬季 30 天肉仍在', w === 40, 'left=' + w);

  // 夏季同窖同量
  const cache2 = larder.registerCache('cache_h4_s', 60, 400, 'H4 南冻窖');
  larder.deposit(cache2.id, 'meat', 40, Jul);
  larder.decay(Jul + 30 * DAY, true);
  const s = larder.usedCapacity(larder.get(cache2.id));
  ok('冻窖夏季 30 天肉腐坏清空', s < 40, 'left=' + s);
  ok('冬季保留 > 夏季保留', w > s, `winter=${w} summer=${s}`);
}

// 4) 详情卡可查 + 文案零裸数
{
  for (const n of ['冻窖', '熏房', '熏沟']) {
    const card = detailCards.detailCard(n);
    ok(`「${n}」详情卡可查`, !!card && !!card.title, 'missing');
    // 卡面文案零阿拉伯数字（铁律 1）
    const text = card ? JSON.stringify(card) : '';
    const leak = text.match(/[0-9]+/g);
    ok(`「${n}」卡文案无阿拉伯数字`, !leak, 'leaked=' + JSON.stringify(leak));
  }
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
