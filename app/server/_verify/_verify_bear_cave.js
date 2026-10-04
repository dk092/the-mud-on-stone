'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vfs = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vfs.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-bearcave-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vfs.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_bear_cave.js —— Q2 洞熊玩法化（原型 · 待作者确认）的命门断言
//   ① 占洞判定成立（map 里熊真的贴着一个完整洞）
//   ② 「驱熊」单人失败（叙事分支：熊逼近）/ 双人成功（drivenUntil 进驱离窗）
//   ③ 驱离窗内 fauna.tick 把熊压到占洞圈之外；窗满后恢复占洞
//   ④ 冬眠季驱熊被拒（叫不醒）；身处同洞观察文案双态（鼾声 / 请出去）
//   ⑤ lastDriveBearAt 落盘（savePlayer 白名单——"写了没接线"防线）
//   ⑥ 狩猎闸：驱熊/赶熊 不可托管
const world = require('../world');
const fauna = require('../fauna');
const bearCave = require('../bearCave');
const CONFIG = require('../config');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ::  ' + extra : '')); }
}

const CFG = CONFIG.config.bearCave;

world.init();

// ========== ① config 与占洞判定 ==========
console.log('\n--- 1. config.bearCave 与占洞判定 ---');
ok('config.bearCave 存在且键齐全',
  !!CFG && ['claimRadiusPx', 'driveStandPx', 'driveWindowMs', 'driveCooldownMs',
    'driveMinPeople', 'drivenAwayMs', 'driveOutPx', 'approachPx', 'fatigueCost', 'fatigueMax']
    .every(k => typeof CFG[k] === 'number'),
  JSON.stringify(CFG));
ok('driveOutPx 必须 > claimRadiusPx（否则赶了个寂寞）', CFG.driveOutPx > CFG.claimRadiusPx);

const bears = fauna.state.herds.filter(h => h.kind === 'cave_bear' && h.status !== 'gone');
ok('map 里有洞熊群（1-2 群）', bears.length >= 1 && bears.length <= 2, 'n=' + bears.length);

// 每头熊都贴着一个完整庇护所（占洞判定的地图前提）
const fullShelters = world.getShelters();
const JUL = new Date(2026, 6, 20, 12, 0, 0).getTime();
const FEB = new Date(2026, 1, 20, 12, 0, 0).getTime();
fauna.tick(JUL, []);   // 先走一回非冬眠季，把 hibernating 置 false
let paired = 0;
for (const b of bears) {
  const hit = fullShelters.find(sh => {
    const st = bearCave.caveBearStatus(sh, JUL);
    return st && st.herd.id === b.id;
  });
  if (hit) paired++;
}
ok(`每群洞熊都占着一个完整洞（paired=${paired}/${bears.length}）`, paired === bears.length);

// 挑一对 (熊, 洞) 做后续行为测试
let herd = null, cave = null;
for (const sh of fullShelters) {
  const st = bearCave.caveBearStatus(sh, JUL);
  if (st) { herd = st.herd; cave = sh; break; }
}
ok('找到测试用 (熊, 洞) 对', !!(herd && cave), herd && cave ? '' : 'no pair');

// ========== 进世界：A（member）失败分支 / B（member）协作成功 / C（scout）观测口径 ==========
console.log('\n--- 2. 驱熊：单人失败 / 双人成功 ---');
const fakeSocket = { data: {}, emit() {} };
const rA = world.enterWorld(fakeSocket, { name: '赶熊甲', role: 'member' });
const rB = world.enterWorld({ data: {}, emit() {} }, { name: '赶熊乙', role: 'member' });
const rC = world.enterWorld({ data: {}, emit() {} }, { name: '赶熊丙', role: 'scout' });
const A = world.state.players.get(rA.player.id);
const B = world.state.players.get(rB.player.id);
const C = world.state.players.get(rC.player.id);
for (const p of [A, B, C]) { p.online = true; p.pendingRead = false; p.task = null; }   // task=null：清除自动归家引导任务

// 站位：洞边（矩形边缘外 driveStandPx 内）
const cx = cave.x + cave.width / 2, cy = cave.y + cave.height / 2;
function standNear(p, dx, dy) { p.x = Math.round(cx + dx); p.y = Math.round(cy + dy); }
standNear(A, cave.width / 2 + 80, 0);
standNear(B, 0, cave.height / 2 + 80);
standNear(C, -(cave.width / 2 + 90), 0);

// ① 离洞太远 → 拒绝
const farP = { x: cx + CFG.driveStandPx + 400, y: cy };
const savedX = A.x, savedY = A.y;
A.x = farP.x; A.y = farP.y;
let r = bearCave.driveBearCmd(A.id);
A.x = savedX; A.y = savedY;
ok('离洞太远 → ok=false（要摸到洞边）', r.ok === false && /洞边/.test(r.error || ''), JSON.stringify(r && r.error));

// ② 冬眠季先被拒（叫不醒）——用 FEB 时刻把熊置回冬眠
fauna.tick(FEB, []);
ok('冬眠窗 tick 后 hibernating=true', herd.hibernating === true);
r = bearCave.driveBearCmd(A.id);
ok('冬眠季驱熊 → ok=false（睡死了叫不醒）', r.ok === false && /睡死/.test(r.error || ''), JSON.stringify(r && r.error));

// ③ 七月：单人驱熊 → 失败分支（ok=true 叙事失败，熊未让洞）
fauna.tick(JUL, []);
ok('非冬眠季 tick 后 hibernating=false', herd.hibernating === false);
r = bearCave.driveBearCmd(A.id);
ok('单人驱熊 → ok=true（指令本身执行了）', r && r.ok === true, JSON.stringify(r && r.error));
ok('单人驱熊 → 失败叙事（叫上族人一齐来）', /族人一齐来/.test((r.lines || []).join('')), JSON.stringify(r.lines));
ok('单人驱熊 → 熊未进驱离窗', !(herd.drivenUntil > Date.now()));

// ④ lastDriveBearAt 落盘（savePlayer 白名单）
const playerFile = (id) => _vpath.join(_vSANDBOX, 'world', 'players', id + '.json');
let diskA = null;
try { diskA = JSON.parse(_vfs.readFileSync(playerFile(A.id), 'utf8')); } catch (e) {}
ok('lastDriveBearAt 已落盘（savePlayer 白名单）', !!(diskA && diskA.lastDriveBearAt > 0),
  diskA ? ('lastDriveBearAt=' + diskA.lastDriveBearAt) : '读档失败');

// ⑤ 冷却：立刻再吼 → 拒
r = bearCave.driveBearCmd(A.id);
ok('冷却中再吼 → ok=false', r.ok === false && /嗓子还哑/.test(r.error || ''), JSON.stringify(r && r.error));

// ⑥ 协作窗内第二人 → 成功
r = bearCave.driveBearCmd(B.id);
ok('双人驱熊 → ok=true', r && r.ok === true, JSON.stringify(r && r.error));
ok('双人驱熊 → 成功叙事（洞空出来了）', /空出来了/.test((r.lines || []).join('')), JSON.stringify(r.lines));
ok('双人驱熊 → worldNotice 全族广播', !!(r.worldNotice && /赶熊/.test(r.worldNotice.text)), JSON.stringify(r.worldNotice));
ok('双人驱熊 → 熊进驱离窗（drivenUntil）', herd.drivenUntil > Date.now());

// ⑦ 成功后再吼 → 洞已无熊，拒绝（没有熊守着的洞）
r = bearCave.driveBearCmd(C.id);
ok('驱离期内再吼 → ok=false（洞已无主）', r.ok === false && /没有熊守着的洞/.test(r.error || ''), JSON.stringify(r && r.error));

// ========== ③ 驱离窗内 fauna.tick 压外 ==========
console.log('\n--- 3. 驱离窗：fauna.tick 把熊压出占洞圈 ---');
// tick 的 dtMin 单步上限 5 分钟（fauna.tick 内 Math.min(5,...)）⇒ 熊每 tick 至多挪
// grazeSpeedPxMin×5 ≈ 9px；走满 driveOutPx 需约 40 步——生产 600s/tick 下 ≈ 6 真实小时，
// 恰与驱离窗咬合（熊是"被闹腾得一步步挪走"的，不是瞬移）。验证器用 5 分钟步 × 40 步，
// 全部压在窗内（出窗就走 graze 分支被拉回窝）。
const t0 = Date.now() + 60 * 1000;
const WIN_END = herd.drivenUntil;
ok('前置：40 步 × 5min 仍在驱离窗内', t0 + 60 * 5 * 60 * 1000 < WIN_END);
for (let i = 1; i <= 60; i++) fauna.tick(t0 + i * 5 * 60 * 1000, []);
const dHome = Math.hypot(herd.x - herd.homeX, herd.y - herd.homeY);
ok(`驱离期内熊被压到离窝 ${Math.round(CFG.driveOutPx)}px 外（实际 ${Math.round(dHome)}px）`,
  dHome >= CFG.driveOutPx - 5, 'd=' + Math.round(dHome));
ok('驱离期内不再占洞', bearCave.caveBearStatus(cave, t0 + 60 * 5 * 60 * 1000) === null);

// 窗满：恢复近洞游荡，熊自己溜达回来（可玩事件不是一次性开关）
for (let i = 1; i <= 60; i++) fauna.tick(WIN_END + i * 10 * 60 * 1000, []);
const backSt = bearCave.caveBearStatus(cave, WIN_END + 60 * 10 * 60 * 1000);
ok('窗满后熊溜达回窝、恢复占洞', !!(backSt && backSt.herd.id === herd.id && !backSt.hibernating),
  backSt ? 'd=' + Math.round(backSt.d) : 'status=null');

// ========== ④ 身处同洞的观察文案（双态）==========
console.log('\n--- 4. 身处熊洞的观察文案 ---');
// 把熊摆回窝心 + 清驱离窗（上一段把它赶远过；文案测试只看"洞里有没有熊"）
herd.x = herd.homeX; herd.y = herd.homeY; herd.drivenUntil = 0;
A.x = Math.round(cave.x + cave.width / 2); A.y = Math.round(cave.y + cave.height / 2);   // 洞心必在洞内
const FEB27 = new Date(2027, 1, 20, 12, 0, 0).getTime();
const JUL27 = new Date(2027, 6, 20, 12, 0, 0).getTime();
fauna.tick(FEB27, []);             // 冬眠：借住态
let extra = bearCave.observeExtraLines(A, FEB27);
ok('冬眠同洞 → 鼾声文案', extra.length === 1 && /鼾声/.test(extra[0]), JSON.stringify(extra));
fauna.tick(JUL27, []);             // 翌年七月：醒着占洞
extra = bearCave.observeExtraLines(A, JUL27);
ok('醒熊同洞 → 请出去文案', extra.length === 1 && /请出去/.test(extra[0]), JSON.stringify(extra));
A.x = savedX; A.y = savedY;
ok('洞外 → 无追加文案', bearCave.observeExtraLines(A).length === 0);

// ========== ⑤ 狩猎闸：驱熊不可托管 ==========
console.log('\n--- 5. 狩猎闸（§3.8 狩猎本身永不托管）---');
for (const hint of ['托管 驱熊', '托管 赶熊', '托管 赶洞熊', '托管 驱赶洞熊']) {
  const res = world.startCraftFromHosting(A.id, hint);
  ok(`拒绝「${hint}」→ ok=false 且点明狩猎没法托管`,
    !!(res && res.ok === false && /狩猎没法托管/.test(res.error || '')), JSON.stringify(res && res.error));
}

// ========== 总结 ==========
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
