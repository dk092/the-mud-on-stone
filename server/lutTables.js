'use strict';
// lutTables.js —— 离散度查表：表注册表（docs/13 H10）
// ============================================================================
// 【定位】所有离散查表在此统一注册（require 本模块即有注册副作用）。
//   表 = 维度（key/min/max/step）× 计算函数（fn，用离散格点值）→ 输出字段。
//   调用方经 lut.lookup(name, params) 查表：命中→预估值；表外→实时算并补表。
// 【无环】只 require lut（无环）+ physics（纯函数）+ layers（无环真值层）。
// ============================================================================

const lut = require('./lut');
const physics = require('./physics');
const layers = require('./layers');

// 1) 滚石物理表：坡度 0–40°（step 0.5°）→ 坡面能量积分全量读数
//    （releaseBoulder 接线：玩家在任一坡位拉绳，slopeDeg 离散到最近 0.5° 直接查表）
lut.register('boulder_roll', {
  desc: '滚石坡面能量积分（末速平方等于二倍加速度乘滚程 → 动能/动量/惊扰强度/撞击伤害）',
  dims: [{ key: 'slopeDeg', min: 0, max: 40, step: 0.5 }],
  fn: (p) => {
    const roll = physics.rollOnSlope({ slopeDeg: p.slopeDeg });
    if (!roll.motion) {
      return { motion: false, vFinal: 0, ke: 0, momentum: 0, tRoll: 0, slopeDeg: p.slopeDeg, scareStrength: 0.4, hitDamage: 1, pathLenM: physics.BOULDER_RUN_LEN_M };
    }
    return {
      motion: true,
      vFinal: roll.vFinal, ke: roll.ke, momentum: roll.momentum, tRoll: roll.tRoll,
      slopeDeg: p.slopeDeg, pathLenM: roll.pathLenM,
      scareStrength: physics.scareStrengthFromKe(roll.ke),
      hitDamage: physics.personHitDamage(roll.ke),
    };
  },
  fields: ['motion', 'vFinal', 'ke', 'momentum', 'tRoll', 'scareStrength', 'hitDamage', 'pathLenM'],
});

// 2) 掷矛弹道表：初速 10–34 m/s（step 1）× 目标距离 5–240 m（step 5）→ 弹道全量
//    （throwSpearCmd 接线：品质×疲劳→v0、目标距离→distM，离散查表免去实时数值积分）
lut.register('spear_throw', {
  desc: '抛体弹道（反推仰角 + 数值积分，无风基础；风修正由调用方用 tFlight 近似）',
  dims: [{ key: 'v0', min: 10, max: 34, step: 1 }, { key: 'distM', min: 5, max: 240, step: 5 }],
  fn: (p) => {
    const angleDeg = physics.angleForRange(p.v0, p.distM);
    if (angleDeg === null) {
      return { reachable: false, angleDeg: null, rangeM: physics.maxRange(p.v0), tFlight: 0, apex: 0 };
    }
    const traj = physics.projectileIntegrate({ v0: p.v0, angleDeg, h0: 1.7, dragK: 0.002, dt: 0.02 });
    return { reachable: true, angleDeg, rangeM: traj.range, tFlight: traj.tFlight, apex: traj.apex };
  },
  fields: ['reachable', 'angleDeg', 'rangeM', 'tFlight', 'apex'],
});

// 3) 声学衰减表：源强度 0.1–1.2（step 0.1）× 归一化距离 xd 0–6（step 0.25）→ 衰减因子
//    （triggerStampede 接线：xd = d / (有效半程)，表内直接给 factor）
lut.register('scare_atten', {
  desc: '惊扰声学球面扩散（远场按距离平方衰减）：因子 = 一除（一加 xd 平方），有效强度 = 源强度 × 因子',
  dims: [{ key: 'strength', min: 0.1, max: 1.2, step: 0.1 }, { key: 'xd', min: 0, max: 6, step: 0.25 }],
  fn: (p) => {
    const factor = 1 / (1 + p.xd * p.xd);
    return { factor, sEff: +(p.strength * factor).toFixed(4) };
  },
  fields: ['factor', 'sEff'],
});

// 4) 地形坡度/海拔表：50px 网格中心采样（H5 军事级真值离散化）
//    （侦察快速读数/管理工具演示用；选址精确判定仍走 layers，不被离散化降级）
lut.register('terrain_slope', {
  desc: '军事级坡度/海拔场（五十乘四十像素网格中心采样；侦察读数用，不替代选址精确判定）',
  dims: [{ key: 'x', min: 25, max: 2375, step: 50 }, { key: 'y', min: 24, max: 1464, step: 40 }],
  fn: (p) => ({ slope: layers.slopeOf(p.x, p.y), elev: layers.elev(p.x, p.y) }),
  fields: ['slope', 'elev'],
});

// 5) 建造工时表（M2）：在场人数 1–20 × 单人基准工时 0.5–12h → 多人协力工时
//    （construction.workHoursFor 接线：阶段开始时按在场人数查本表；
//      fn = 单人基准工时 ÷ 人数边际递减系数 n^0.7，地板 MIN_WORK_HOURS；
//      工具品质/疲劳修正由调用方乘 physics 常数——二者随工序/角色变化，不入表）
lut.register('work_hours', {
  // digit-ok: 表注释里的人数区间与指数是查表维度定义，不发给玩家
  desc: '建造工时：单人基准工时 ÷ 人数边际递减系数 n^0.7（下限 0.5h）；工具品质与疲劳修正由调用方乘 physics 常数',
  dims: [
    { key: 'peopleCount', min: 1, max: 20, step: 1 },
    { key: 'workHoursBase', min: 0.5, max: 12, step: 0.5 },
  ],
  fn: (p) => {
    const crowd = physics.crowdFactor(p.peopleCount);
    const hours = Math.max(physics.MIN_WORK_HOURS, p.workHoursBase / crowd);
    return { hours: +hours.toFixed(4), crowdFactor: +crowd.toFixed(4) };
  },
  fields: ['hours', 'crowdFactor'],
});

module.exports = { tableCount: () => lut.report().tables.length };
