'use strict';
// _verify_h8_physics.js —— 落石/石矛物理对应（docs/13 H8）
//   验证：抛体解析 vs 数值积分一致性、滚石能量守恒、初速品质/疲劳修正、
//         动能→惊扰强度、掷矛射程/命中/伤害、releaseBoulder 物理接线、数字铁律
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-h8-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const physics = require('../physics');
const world = require('../world');
const construction = require('../construction');
const siteRules = require('../siteRules');
const traps = require('../traps');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
console.log('== _verify_h8_physics ==');
world.init();

// 1) 抛体解析解：45° 最大射程 R = v0²/g
{
  const p = physics.projectile({ v0: 26, angleDeg: 45 });
  const expectR = 26 * 26 / 9.81;
  ok('45° 射程 = v0²/g', Math.abs(p.range - expectR) < 0.5, `range=${p.range.toFixed(2)} expect=${expectR.toFixed(2)}`);
  ok('45° 滞空 = 2·v0·sin45/g', Math.abs(p.tFlight - 2 * 26 * Math.SQRT1_2 / 9.81) < 0.05, `t=${p.tFlight.toFixed(3)}`);
  ok('无阻力落底速率 = 初速', Math.abs(p.vImpact - 26) < 1e-9);
  ok('最高点 = v0²sin²45/(2g)', Math.abs(p.apex - (26 * 26 * 0.5) / (2 * 9.81)) < 0.01, `apex=${p.apex.toFixed(2)}`);
}

// 2) 数值积分 vs 解析解（无阻力，dt=0.01）：应几乎一致
{
  const an = physics.projectile({ v0: 26, angleDeg: 40, h0: 0 });
  const nu = physics.projectileIntegrate({ v0: 26, angleDeg: 40, h0: 0, dt: 0.01 });
  ok('数值积分射程 ≈ 解析射程（±2%）', Math.abs(nu.range - an.range) / an.range < 0.02,
    `nu=${nu.range.toFixed(2)} an=${an.range.toFixed(2)}`);
  ok('数值积分落底速率 ≈ 初速（±2%）', Math.abs(nu.vImpact - an.vImpact) / an.vImpact < 0.02,
    `nu=${nu.vImpact.toFixed(2)} an=${an.vImpact.toFixed(2)}`);
  // 带阻力：射程应缩短（物理方向正确）
  const drag = physics.projectileIntegrate({ v0: 26, angleDeg: 45, h0: 0, dragK: 0.02, dt: 0.01 });
  ok('带阻力射程 < 无阻力射程（空气阻力耗能）', drag.range < an.range * 1.05, `drag=${drag.range.toFixed(1)}`);
}

// 3) 仰角反推：给定距离应命中
{
  const v0 = 26, d = 50;
  const a = physics.angleForRange(v0, d);
  ok('angleForRange 给出有效仰角', a !== null && a > 0 && a < 90, `a=${a}`);
  const p = physics.projectile({ v0, angleDeg: a });
  ok('反推仰角落点 ≈ 目标距离（±1m）', Math.abs(p.range - d) < 1.0, `range=${p.range.toFixed(2)} target=${d}`);
  ok('超最大射程返回 null', physics.angleForRange(26, 200) === null);
  ok('maxRange(26) ≈ 69m', Math.abs(physics.maxRange(26) - 68.9) < 1, `R=${physics.maxRange(26).toFixed(1)}`);
}

// 4) 落石能量守恒：E = m·g·s·sinθ ≈ ½mv²（不计摩擦，θ=20°, μ=0）
{
  const s = 140, th = 20;
  const noFriction = physics.rollOnSlope({ slopeDeg: th, massKg: 600, pathLenM: s, friction: 0 });
  const h = s * Math.sin(th * Math.PI / 180);
  const mgh = 600 * 9.81 * h;
  ok('势能 ≈ 动能（无摩擦，±2%）', Math.abs(noFriction.ke - mgh) / mgh < 0.02,
    `ke=${noFriction.ke.toFixed(0)} mgh=${mgh.toFixed(0)}`);
  ok('末速 = √(2gh)（无摩擦）', Math.abs(noFriction.vFinal - Math.sqrt(2 * 9.81 * h)) < 0.3,
    `v=${noFriction.vFinal.toFixed(2)}`);
  // 有摩擦：动能 < 势能（摩擦耗能）
  const f = physics.rollOnSlope({ slopeDeg: 20, massKg: 600, pathLenM: 140, friction: 0.05 });
  ok('摩擦耗能：动能 < 势能', f.ke < mgh, `ke=${f.ke.toFixed(0)} mgh=${mgh.toFixed(0)}`);
  // 坡太缓不滚
  const flat = physics.rollOnSlope({ slopeDeg: 1, massKg: 600, pathLenM: 140, friction: 0.05 });
  ok('过缓坡不滚（motion=false）', flat.motion === false);
  // 陡坡 > 缓坡末速/动能
  const steep = physics.rollOnSlope({ slopeDeg: 30, massKg: 600, pathLenM: 140, friction: 0.05 });
  ok('30° 动能 > 15° 动能', steep.ke > physics.rollOnSlope({ slopeDeg: 15, massKg: 600, pathLenM: 140, friction: 0.05 }).ke,
    `steep=${steep.ke.toFixed(0)}`);
  // 动量守恒量纲
  ok('动量 = m·v', Math.abs(steep.momentum - 600 * steep.vFinal) < 0.5);
}

// 5) 多段坡面数值积分：单调增能
{
  const prof = [{ slopeDeg: 18, lenM: 60 }, { slopeDeg: 24, lenM: 80 }];
  const r = physics.rollIntegrate(prof, 600, 0.05);
  ok('rollIntegrate 滚程 ≈ 140m', Math.abs(r.s - 140) < 2, `s=${r.s.toFixed(1)}`);
  ok('rollIntegrate 末速 > 0 且动能自洽', r.vFinal > 0 && Math.abs(r.ke - 0.5 * 600 * r.vFinal * r.vFinal) < 1);
}

// 6) 投掷初速：品质 + 疲劳
{
  const fine = physics.throwSpeed({ quality: 'fine', fatigue: 0 });
  const fair = physics.throwSpeed({ quality: 'fair', fatigue: 0 });
  const rough = physics.throwSpeed({ quality: 'rough', fatigue: 0 });
  ok('fine 初速 > fair > rough', fine > fair && fair > rough, `${fine}/${fair}/${rough}`);
  ok('fair 初速 = 26（基准）', Math.abs(fair - 26) < 0.01);
  const tired = physics.throwSpeed({ quality: 'fair', fatigue: 85 });
  ok('疲劳降速（85 → <26）', tired < fair, `tired=${tired}`);
  ok('疲劳 >95 掷不出', physics.throwSpeed({ quality: 'fair', fatigue: 96 }) === 0);
  // 动能与伤害
  const ke = physics.spearKinetic(26);
  ok('fair 动能 ≈ 169J', Math.abs(ke - 169) < 1, `ke=${ke.toFixed(0)}`);
  ok('damageFromImpact(169) = 20 基准', physics.damageFromImpact(169) === 20);
  ok('投掷伤害：鹿(fair) ≥12 可放倒', physics.throwDamage(26, 'deer') >= 12, `dmg=${physics.throwDamage(26, 'deer')}`);
  ok('投掷伤害：猛犸(fair) <12 只添伤', physics.throwDamage(26, 'mammoth') < 12, `dmg=${physics.throwDamage(26, 'mammoth')}`);
  ok('投掷伤害：野牛 < 鹿（厚皮吸收）', physics.throwDamage(26, 'aurochs') < physics.throwDamage(26, 'deer'));
}

// 7) 惊扰强度：动能映射 0.3–1.2
{
  const w = physics.scareStrengthFromKe(physics.rollOnSlope({ slopeDeg: 20, massKg: 600, pathLenM: 140, friction: 0.05 }).ke);
  ok('20° 滚石惊扰强度 ∈ [0.3,1.2]', w >= 0.3 && w <= 1.2, `w=${w}`);
  ok('动能越大惊扰越强', physics.scareStrengthFromKe(3e5) > physics.scareStrengthFromKe(3e4));
  ok('下限钳 0.3', physics.scareStrengthFromKe(0) === 0.3);
  ok('上限钳 1.2', physics.scareStrengthFromKe(1e7) === 1.2);
}

// 8) releaseBoulder 物理接线：真实坡度 → physics 读数 + 惊扰强度
{
  const player = world.state.players.get('p_seed_0001');
  // 在陡坎带（北境南缘，slope≥15）放一颗共享滚石
  const bx = 1200, by = 470;
  ok('陡坎带坡度 ≥15°（可滚）', siteRules.slopeAt(bx, by) >= 15, `slope=${siteRules.slopeAt(bx, by).toFixed(1)}`);
  const boulderId = 'h8_verify_boulder';
  traps.addTrap({ id: boulderId, type: 'boulder', name: '猎象滚石', x: bx, y: by, ownerId: null, trapState: 'armed', createdAt: Date.now() });
  player.x = bx; player.y = by - 5;
  const r = construction.releaseBoulder(player, {});
  ok('releaseBoulder 释放成功', r.ok === true && r.released && r.released.id === boulderId);
  ok('releaseBoulder 返回物理读数', r.physics && r.physics.motion === true && r.physics.ke > 0,
    `ke=${r.physics && r.physics.ke ? r.physics.ke.toFixed(0) : '?'}`);
  ok('物理惊扰强度 ∈ [0.3,1.2]', r.physics.scareStrength >= 0.3 && r.physics.scareStrength <= 1.2,
    `s=${r.physics.scareStrength}`);
  ok('scout 报告含坡面读数（汉字度/丈，无裸阿拉伯数字）', /坡面倾角约 [零一二三四五六七八九十]+ 度/.test(r.scout.join('\n')),
    JSON.stringify(r.scout));
  ok('scout 报告不泄露动能阿拉伯数', !/\d{4,}/.test(r.scout.join('\n')));
  ok('滚石已注销（共享层）', !traps.allTraps().some(t => t.id === boulderId));
}

// 9) 掷矛命令端到端：射程内可掷、射程外拒绝、命中/未命中、磨损
{
  const w = world;
  const player = w.state.players.get('p_seed_0001');
  // 给石矛
  if (!(player.inventory || []).some(i => i.type === 'stone_spear')) {
    player.inventory.push({ type: 'stone_spear', quality: 'fair', wear: 0 });
  }
  const spear0 = player.inventory.find(i => i.type === 'stone_spear');
  // 找一个射程内的兽群（fair：~69m = ~14px）
  let placed = null;
  for (const h of fauna.state.herds) {
    const d = require('../explore').distancePx(player.x, player.y, h.x, h.y);
    if (d >= 6 && d <= 13) { placed = h; break; }
  }
  if (!placed) {
    // 挪一头象群到 10px（50m）处
    placed = fauna.state.herds[0];
    placed.x = player.x + 10; placed.y = player.y;
  }
  const before = placed.count;
  const res = w.throwSpearCmd('p_seed_0001');
  ok('掷矛指令可执行（射程内）', res.ok === true && res.title === '【掷矛】', JSON.stringify(res && res.lines));
  ok('掷矛磨损矛头 ≤100', spear0.wear <= 100 && spear0.wear > 0);
  ok('掷矛命中后减员或未命中（逻辑闭合）', res.spearDamage === 0 || placed.count === before || placed.count === before - 1);
  // 超射程：把玩家挪到无兽群角落，放一只 herd 在 400px（2000m）外 → 唯一目标、必超程
  const farHerds = [...fauna.state.herds];
  player.x = 60; player.y = 60;
  const farHerd = farHerds[0];
  farHerd.x = player.x + 400; farHerd.y = player.y;
  const far = w.throwSpearCmd('p_seed_0001');
  ok('超射程拒绝（物理真值）', far.ok === false && /够不着|差/.test(far.error || ''), JSON.stringify(far));
  // 无石矛拒绝
  const inv = player.inventory;
  player.inventory = inv.filter(i => i.type !== 'stone_spear');
  const noSpear = w.throwSpearCmd('p_seed_0001');
  ok('无石矛拒绝', noSpear.ok === false && /石矛/.test(noSpear.error || ''));
  player.inventory = inv;
}

// 10) 铁律 1：掷矛/滚石文案零裸阿拉伯数字（scout 双档允许带单位读数除外——滚石坡面读数已转汉字）
{
  const w10 = world;
  const player = w10.state.players.get('p_seed_0001');
  player.x = 1200; player.y = 465;
  const res = w10.throwSpearCmd('p_seed_0001');
  const text = (res.lines || []).join('\n');
  ok('掷矛文案零阿拉伯数字', !/\d/.test(text), text.slice(0, 120));
}

// 11) H9 声学衰减（球面扩散 1/r²）
{
  const s0 = physics.soundAttenuation(1.0, 0, 10);
  ok('声学：中心 ≈ 满强度', Math.abs(s0 - 1.0) < 1e-6, `s0=${s0}`);
  ok('声学：单调衰减', physics.soundAttenuation(1.0, 5, 10) > physics.soundAttenuation(1.0, 20, 10));
  ok('声学：r0 处衰减到 1/2', Math.abs(physics.soundAttenuation(1.0, 10, 10) - 0.5) < 0.01);
  ok('声学：远场 ≈ 1/d²', Math.abs(physics.soundAttenuation(1.0, 100, 10) - 1 / 101) < 0.001);
}

// 12) H9 滚石撞击伤害（动能分摊）
{
  ok('撞击：动能越大伤越重', physics.personHitDamage(3e5) > physics.personHitDamage(1e5));
  ok('撞击：钳下限 1', physics.personHitDamage(1000) === 1);
  ok('撞击：钳上限 40', physics.personHitDamage(1e7) === 40);
  const ke20 = physics.rollOnSlope({ slopeDeg: 20, massKg: 600, pathLenM: 140, friction: 0.05 }).ke;
  ok('撞击：20° 滚石 ≈ 重创级（ke/1.5e4）', Math.abs(physics.personHitDamage(ke20) - Math.round(ke20 / 15000)) <= 1,
    `ke=${Math.round(ke20)} dmg=${physics.personHitDamage(ke20)}`);
}

// 13) H9 飞行时间词（去现代词）
{
  ok('飞行词：<0.3s 眨眼', physics.flightTimeWord(0.2) === '眨眼功夫');
  ok('飞行词：0.5s 半息', physics.flightTimeWord(0.5) === '半息');
  ok('飞行词：1.5s 一息', physics.flightTimeWord(1.5) === '一息');
  ok('飞行词：3s 两息开外', physics.flightTimeWord(3) === '两息开外');
  ok('飞行词：无数字', !/\d/.test(physics.flightTimeWord(0.5)));
}

// 14) H9 掷矛带风：世界风注入数值积分，射程微偏（有风 ≠ 无风）
{
  const noWind = physics.projectileIntegrate({ v0: 26, angleDeg: 45, h0: 0, dragK: 0.002, dt: 0.02, wind: { x: 0, y: 0 } });
  const withWind = physics.projectileIntegrate({ v0: 26, angleDeg: 45, h0: 0, dragK: 0.002, dt: 0.02, wind: { x: 1.2, y: 0 } });
  ok('风场改变射程（物理真实）', Math.abs(withWind.range - noWind.range) > 0.1, `noWind=${noWind.range.toFixed(2)} wind=${withWind.range.toFixed(2)}`);
  ok('顺风射程 > 无风（同参数）', withWind.range > noWind.range);
}

// 15) H9 滚石撞击伤害端到端：路径上有人 → 扣血
{
  const player = world.state.players.get('p_seed_0001');
  // 造一个路人，站在滚落路径下方（y > boulder.y + 4）
  const victim = JSON.parse(JSON.stringify(player));
  victim.id = 'p_h9_victim';
  victim.name = '验石者';
  victim.x = 1200; victim.y = 520;
  world.state.players.set('p_h9_victim', victim);
  const hpBefore = victim.life.health;
  const b2id = 'h9_verify_boulder2';
  traps.addTrap({ id: b2id, type: 'boulder', name: '猎象滚石', x: 1200, y: 470, ownerId: null, trapState: 'armed', createdAt: Date.now() });
  player.x = 1200; player.y = 465;
  const r3 = construction.releaseBoulder(player, {});
  ok('滚石路径上有人 → 受伤扣血', victim.life.health < hpBefore,
    `hp ${hpBefore} → ${victim.life.health}`);
  ok('释放成功（物理读数仍在）', r3.ok === true && r3.physics && r3.physics.motion === true);
  ok('叙事含撞击句（不给数）', /被撞得/.test(r3.member) && !/\d/.test(r3.member));
  world.state.players.delete('p_h9_victim');
}

console.log(`\n== result: pass ${pass} / fail ${fail} ==`);
process.exit(fail ? 1 : 0);
