/**
 * tools/units-selftest.js —— core/units.js 的断言式自测（M0 验收项之一）。
 * 跑法：node web3d/tools/units-selftest.js   （或 npm run selftest）
 * 判据：全绿 = 换算口径与服务端一致；任一红 = 不许开工画场景。
 */
import * as u from '../src/core/units.js';

let pass = 0;
const fails = [];

function ok(name, cond, detail = '') {
  if (cond) { pass++; return; }
  fails.push(`${name}${detail ? ' —— ' + detail : ''}`);
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------- 比例尺 ----------
ok('PX_PER_METER 必须是 5（与 server/explore.js 同源）', u.PX_PER_METER === 5, `实际 ${u.PX_PER_METER}`);
ok('pxToMeters(1) = 5', u.pxToMeters(1) === 5);
ok('pxToMeters(130) = 650（主洞名义宽度）', u.pxToMeters(130) === 650);
ok('metersToPx(650) = 130', u.metersToPx(650) === 130);
ok('世界尺寸 2400×1488px（与 map.json 一致）', u.WORLD_PX.width === 2400 && u.WORLD_PX.height === 1488);

// ---------- World 尺度 ----------
const w = u.worldFromPx(1100, 1240);
ok('worldFromPx 保持 x、y 落到 z', w.x === 1100 && w.z === 1240, JSON.stringify(w));
const back = u.pxFromWorld(w.x, w.z);
ok('World 往返无损', back.x === 1100 && back.y === 1240, JSON.stringify(back));

// ---------- Site 尺度 ----------
const anchor = { x: 1100, y: 1240 };
const s1 = u.siteFromPx(1108, 1248, anchor);
ok('siteFromPx 8px 位移 = 40 个世界单位（1 单位=1m）', s1.x === 40 && s1.z === 40, JSON.stringify(s1));
const s2 = u.pxFromSite(40, 40, anchor);
ok('Site 往返无损', s2.x === 1108 && s2.y === 1248, JSON.stringify(s2));
ok('siteFromPx 缺 anchor 必须抛错（防静默错位）', (() => { try { u.siteFromPx(1, 1); return false; } catch { return true; } })());

// ---------- 八方位 ----------
ok('方位词共八个', u.COMPASS_NAMES.length === 8, u.COMPASS_NAMES.join('/'));
ok('北 → yaw 0（Three.js 默认朝 -Z）', near(u.compassToYaw('北'), 0), String(u.compassToYaw('北')));
ok('东 → yaw -π/2', near(u.compassToYaw('东'), -Math.PI / 2), String(u.compassToYaw('东')));
ok('南 → yaw π', near(Math.abs(u.compassToYaw('南')), Math.PI), String(u.compassToYaw('南')));
ok('西 → yaw +π/2', near(u.compassToYaw('西'), Math.PI / 2), String(u.compassToYaw('西')));

ok('yaw 0 还原为北', u.yawToCompass(0) === '北', u.yawToCompass(0));
ok('yaw -π/2 还原为东', u.yawToCompass(-Math.PI / 2) === '东', u.yawToCompass(-Math.PI / 2));
ok('yaw +π/2 还原为西', u.yawToCompass(Math.PI / 2) === '西', u.yawToCompass(Math.PI / 2));
ok('yaw π 还原为南', u.yawToCompass(Math.PI) === '南', u.yawToCompass(Math.PI));

const se = u.compassVector('东南');
ok('东南向向量归一化 ≈ (0.707, 0.707)', near(se.x, Math.SQRT1_2, 1e-12) && near(se.z, Math.SQRT1_2, 1e-12), JSON.stringify(se));
ok('未知方位必须抛错', (() => { try { u.compassVector('东北偏东'); return false; } catch { return true; } })());

// ---------- 距离 ----------
ok('distancePx (0,0)-(20,0) = 20', u.distancePx({ x: 0, y: 0 }, { x: 20, y: 0 }) === 20);
ok('distanceMeters (0,0)-(20,0) = 100', u.distanceMeters({ x: 0, y: 0 }, { x: 20, y: 0 }) === 100);

// ---------- 报告 ----------
const total = pass + fails.length;
if (fails.length === 0) {
  console.log(`[units-selftest] PASS ${pass}/${total} —— 换算口径与服务端一致`);
} else {
  console.log(`[units-selftest] FAIL ${fails.length}/${total}`);
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exitCode = 1;
}
