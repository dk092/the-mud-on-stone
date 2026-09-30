'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_h1_meat_scale.js —— H1 出肉量级校准
// 验收（README §三）：
//   1) 猛犸 > 鹿 > 羚羊 量级递减（犀牛千份级、野牛数百、马驴羚百余）；
//   2) 单头猛犸总热量 ≥ 5 人一冬需求（按 1 份≈0.375kg 复算）；
//   3) 玩家可见文案（member 双档）无阿拉伯数字；
//   4) 旧调用点 estimateMeat 签名/返回不破，且按物种折算。
const carcass = require('../carcass');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== _verify_h1_meat_scale ==');

// 1) 量级递减：猛犸 > 犀牛 > 野牛 > 鹿 ≈ 马/驴 > 羚羊 > 小猎物默认
{
  const y = carcass.yieldFor;
  ok('猛犸出肉数千份（≈7200）', y('mammoth') === 7200, 'got ' + y('mammoth'));
  ok('披毛犀千份级（≈2800）', y('rhino') >= 2000 && y('rhino') < 5000, 'got ' + y('rhino'));
  ok('原牛/野牛数百份（≈420）', y('aurochs') >= 300 && y('aurochs') < 1000, 'got ' + y('aurochs'));
  ok('鹿百余份（≈140）', y('deer') >= 100 && y('deer') < 200, 'got ' + y('deer'));
  ok('野马百余份（≈130）', y('wild_horse') >= 100 && y('wild_horse') < 200, 'got ' + y('wild_horse'));
  ok('野驴百余份（≈120）', y('wild_ass') >= 100 && y('wild_ass') < 200, 'got ' + y('wild_ass'));
  ok('羚羊百余份（≈110）', y('antelope') >= 100 && y('antelope') < 200, 'got ' + y('antelope'));
  ok('量级严格递减：猛犸>犀牛>野牛>鹿>羚羊',
    y('mammoth') > y('rhino') && y('rhino') > y('aurochs') &&
    y('aurochs') > y('deer') && y('deer') > y('antelope'),
    `${y('mammoth')}>${y('rhino')}>${y('aurochs')}>${y('deer')}>${y('antelope')}`);
  ok('小猎物（兔/獾）走默认小量（40）', y('rabbit') === 40, 'got ' + y('rabbit'));
}

// 2) 单头猛犸总热量 ≥ 5 人一冬（README：5 人一冬 ≈ 270 万 kcal）
{
  const KG = carcass.PER_PORTION_KG;            // 0.375
  const KCAL_PER_KG = 1900;                     // 野生瘦肉可食部热量（kcal/kg）
  const mammothKcal = carcass.yieldFor('mammoth') * KG * KCAL_PER_KG;
  const WINTER_5P = 2700000;                    // README 口径
  ok(`猛犸总热量 ≈${Math.round(mammothKcal/10000)}万 kcal ≥ 5 人一冬 270 万`,
    mammothKcal >= WINTER_5P, `got ${Math.round(mammothKcal)} kcal`);
  // 交叉验证：落尸实体的 totalPortions 与表一致
  const c = carcass.spawn({ kind: 'mammoth', x: 1, y: 1 });
  ok('落尸实体 totalPortions 与表一致（7200）', c.totalPortions === 7200, 'got ' + c.totalPortions);
}

// 3) 玩家可见文案（member，非 scout 双档）零阿拉伯数字
{
  const c = carcass.spawn({ kind: 'deer', x: 50, y: 50, desc: '一头倒地的赤鹿' });
  const member = { role: 'member', name: '路人' };
  const lines = carcass.describe(c, member);
  const leaked = (Array.isArray(lines) ? lines : [lines])
    .join('\n').match(/[0-9]+/g);
  ok('member 尸体描述无阿拉伯数字', !leaked, 'leaked=' + JSON.stringify(leaked));
  // 取肉反馈同样零裸数
  carcass.carve(c.id, 5);
  const fb = carcass.carveFeedback(c, 5, member);
  const fbLeak = (Array.isArray(fb) ? fb : [fb]).join('\n').match(/[0-9]+/g);
  ok('取肉反馈无阿拉伯数字', !fbLeak, 'leaked=' + JSON.stringify(fbLeak));
}

// 4) 旧调用点 estimateMeat 签名/返回回归（require faunaSpear 工厂注入最小依赖）
{
  const createFaunaSpear = require('../faunaSpear');
  const SPEAR_TARGETS = { belly: { meatMultiplier: 1.2 }, tendon: { meatMultiplier: 0.6 } };
  const fsMod = createFaunaSpear({ onHerdLoss(){}, saveTrapped(){}, SPEAR_TARGETS });
  ok('estimateMeat(mammoth,belly) ≈ 7200×1.2',
    fsMod.estimateMeat({ kind: 'mammoth' }, 'belly') === Math.round(7200 * 1.2),
    'got ' + fsMod.estimateMeat({ kind: 'mammoth' }, 'belly'));
  ok('estimateMeat(rhino,tendon) 千份级且受部位折减',
    fsMod.estimateMeat({ kind: 'rhino' }, 'tendon') === Math.round(2800 * 0.6),
    'got ' + fsMod.estimateMeat({ kind: 'rhino' }, 'tendon'));
  ok('estimateMeat(antelope) 百余份',
    fsMod.estimateMeat({ kind: 'antelope' }, 'belly') === Math.round(110 * 1.2),
    'got ' + fsMod.estimateMeat({ kind: 'antelope' }, 'belly'));
  ok('estimateMeat 签名兼容（缺 target 不抛、走默认倍率）',
    typeof fsMod.estimateMeat({ kind: 'deer' }) === 'number');
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
