'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdVdPathSafe());
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });
function _vdVdPathSafe() { return _vdPath.join(_vdOs.tmpdir(), 'mud-verify-paused-site-'); }

// _verify_permit_paused_site.js —— 「歇手能续」的第二道门：歇手工地要能活过下线
//
//   起因（docs/42 §五之五「留给后面」+ §七）：QQ-6 给了一条回去路 —— 「停建陷阱」第一次＝歇手，
//   工地留在原处，回头敲一道工序名就能续。但 QQ-6 刻意没动 `permit.js`：
//   `suspendUnpermitted`（角色下线时清场）对 `player.building` 不看语义，只要这项还没解锁
//   （没"独自完整跑完过一次"）就 `player.building = null` —— **歇手工地也躲不过这一刀**。
//   于是「停建陷阱」说了留、实际丢：坐标、工序下标、累计失败一次归零，
//   而玩家唯一的回去路（回头敲工序名＝续接）也就此断掉，退化成 QQ-6 修掉的那个死胡同。
//
//   本项的修法（QQ-9 的纪律：优先只读推导、零新状态字段）——
//   `paused` 就是 QQ-6 立的那个标记，不必新增任何字段：施工主循环对它
//   （`construction.js` 的 `tickConstruction` 开头）一拍都不推进，
//   所以留着它离线也不会"人歇着、坑自己挖完"。
//
// 断言：
//   §1 前置：这一刀本来就是冲"未解锁的活计"来的（否则下面全是无的放矢）
//   §2 ★ 歇手工地活过下线（本项的主断言）
//   §3 歇手期间离线不偷跑（留着 ≠ 自动接着干）
//   §4 落盘取证：存档文件里 grep 得到（"存档里没有，就是没落盘"）
//   §5 回头仍是同一条回去路（续接入口对下过线的角色照样开）
//   §6 反向对照 · A：续接后（paused=false）再下线 ⇒ **照旧作废**（不是"一律放行"）
//   §7 反向对照 · B：已持许可的歇手工地下线 ⇒ **照旧保留**（既有行为不回归）
//   §8 出口没被堵死：想作废依然能填平（第二次「停建陷阱」＝作废）
const world = require('../world');
const permit = require('../permit');
world.init();

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail || ''}`); }
}

const fakeSocket = { data: {}, emit() {} };
const newPlayer = (name, role) => {
  const r = world.enterWorld(fakeSocket, { name, role });
  const P = world.state.players.get(r.player.id);
  P.task = null;   // 清除自动归家引导任务（startGoHome）
  return P;
};

/** 找一块能定址的平缓荒地；返回 true 表示工地已经立起来了 */
function surveyBigPit(p) {
  for (const [x, y] of [[100, 250], [120, 260], [150, 240], [80, 280], [200, 250]]) {
    p.x = x; p.y = y;
    world.command(p.id, '踏勘挖坑地');
    if (p.building && p.building.type === 'big_pit') return true;
  }
  return false;
}

// =====================================================================
console.log('\n[§1] 前置：这一刀冲的是"没解锁的活计"');
const p = newPlayer('歇手人', 'member');
{
  const key = permit.constructionKeyOf('big_pit');
  ok('新角色没拿到施工的离线许可（hasPermit 为假）', permit.hasPermit(p, key) === false);
  ok('总开关开着（否则这条线根本不生效）', permit.enabled() === true);
  ok('新角色手上没活', p.building === null);
  ok('§1 能通过选址立起工地', surveyBigPit(p));
  ok('前置成立：手上确实有一处未解锁的在建工程',
    !!p.building && permit.hasPermit(p, permit.constructionKeyOf(p.building.type)) === false);
}

// =====================================================================
console.log('\n[§2] ★ 歇手工地活过下线（本项主断言）');
const snapBefore = JSON.parse(JSON.stringify(p.building));
{
  const rStop = world.command(p.id, '停建陷阱');
  ok('「停建陷阱」受理', rStop.ok === true);
  ok('工地留在原处（paused 为真）', !!p.building && p.building.paused === true);

  // 走玩家真会走的下线路：下线由 world.leaveWorld 收口（socket 断开 → 托管接管）
  const rLeave = world.leaveWorld(p.id);
  ok('下线受理（角色没被带走）', !!rLeave && p.online === false);
  ok('★ 歇手工地没有被下线抹掉', p.building !== null,
    p.building ? '' : '工地下线即丢 —— 正是本项要修的缺陷');
  ok('★ 它还是"歇手中"（没被顺手续上）', !!p.building && p.building.paused === true);
  ok('工序下标没退回', !!p.building && p.building.stageIndex === snapBefore.stageIndex,
    `${snapBefore.stageIndex} → ${p.building && p.building.stageIndex}`);
  ok('坑址坐标还在', !!p.building && p.building.siteX === snapBefore.siteX && p.building.siteY === snapBefore.siteY);
  ok('累计失败次数没清零', !!p.building && p.building.fails === snapBefore.fails);
  ok('里程碑进度没退', !!p.building && p.building.mileIdx === snapBefore.mileIdx);
  ok('没被写成"已开工"（否则续接会跳工序）', !!p.building && p.building.startedAtStage === snapBefore.startedAtStage);
}

// =====================================================================
console.log('\n[§3] 歇手期间离线不偷跑（留着 ≠ 自己接着干）');
if (!p.building || p.building.paused !== true) {
  // 上一节已经把工地弄没了 ⇒ 这里是空转，必须记红，不能"跳过即过"
  ok('前置：这一节的工地确实歇在这儿（否则下面是假绿）', false);
} else {
  p.building.stageStartedAt = Date.now() - 24 * 3600 * 1000;  // 回拨到"已开工很久"
  p.building.startedAtStage = p.building.stageIndex;
  const stIdx = p.building.stageIndex;
  const fatigue0 = p.life.fatigue;
  const evs = world.tickConstruction([p]);
  ok('离线期间 tick 不产出施工事件', !evs || evs.length === 0, `事件数 ${evs && evs.length}`);
  ok('工序下标没动', p.building.stageIndex === stIdx);
  ok('这一拍没偷耗疲劳', Math.abs(p.life.fatigue - fatigue0) < 1e-9);
}

// =====================================================================
console.log('\n[§4] 落盘取证：存档里 grep 得到（不看代码，只看磁盘）');
{
  const dir = _vdPath.join(_vdSandbox, 'world', 'players');
  const f = _vdPath.join(dir, p.id + '.json');
  ok('下线时确实写过存档', _vdFs.existsSync(f));
  if (_vdFs.existsSync(f)) {
    const txt = _vdFs.readFileSync(f, 'utf8');
    ok('存档里有 building', /"building"/.test(txt));
    ok('★ 存档里带着 paused（歇手状态真的上盘了）', /"paused"\s*:\s*true/.test(txt));
    ok('存档里的坑址是本轮那处', txt.includes(String(snapBefore.siteX)));
  }
}

// =====================================================================
console.log('\n[§5] 回头仍是同一条回去路（续接入口对下过线的角色照样开）');
{
  p.online = true;   // 重新上线（门禁本来就认 online，这里不是放宽门禁）
  const rResume = world.command(p.id, '踏勘挖坑地');
  ok('重发选址令受理', rResume.ok === true);
  ok('paused 翻回 false（接着干，不是从头开工）', !!p.building && p.building.paused === false);
  ok('工序下标原样保留', !!p.building && p.building.stageIndex === snapBefore.stageIndex);
  ok('续接文案给了下一道工序名', /接着干/.test((rResume.lines || []).join('')));
}

// =====================================================================
console.log('\n[§6] 反向对照 · A：续接后（未解锁）再下线 ⇒ 照旧作废');
{
  const q = newPlayer('歇而复干', 'member');
  ok('对照组立起了工地', surveyBigPit(q));
  world.command(q.id, '停建陷阱');          // 歇手
  world.command(q.id, '踏勘挖坑地');        // 续接 ⇒ paused 翻回 false
  ok('对照组已续接（paused 为假）', !!q.building && q.building.paused === false);
  world.leaveWorld(q.id);
  ok('★ 没星的那一支仍然作废（本项不是"一律放行"）', q.building === null,
    q.building ? '' : '未解锁的活离线照旧作废 —— 原语义未回归');
}

// =====================================================================
console.log('\n[§7] 反向对照 · B：已持许可的歇手工地下线 ⇒ 照旧保留');
{
  const r = newPlayer('持证人', 'member');
  ok('对照组立起了工地', surveyBigPit(r));
  const key = permit.constructionKeyOf(r.building.type);
  ok('许可发得下去', permit.grant(r, key) === true);
  world.command(r.id, '停建陷阱');           // 歇手
  ok('对照组处于歇手中', !!r.building && r.building.paused === true);
  world.leaveWorld(r.id);
  ok('★ 已解锁的歇手工地照旧保留（既有行为不回归）', !!r.building && r.building.paused === true);
}

// =====================================================================
console.log('\n[§8] 出口没被堵死：两条都还在（歇手可反复，填平靠第二次）');
{
  // ① 两条出口的原来那个形状：第一次＝歇手，第二次＝填平
  const s = newPlayer('填平者', 'member');
  ok('对照组立起了工地', surveyBigPit(s));
  const rStop1 = world.command(s.id, '停建陷阱');
  ok('第一次「停建陷阱」＝歇手（工地留着）', rStop1.ok === true && !!s.building && s.building.paused === true);
  const rStop2 = world.command(s.id, '停建陷阱');   // 再发一次＝填平作废
  ok('第二次「停建陷阱」受理', rStop2.ok === true);
  ok('工地被填平作废（另一条出口没被本项堵死）', s.building === null);
  ok('填平文案说清了"算废了"', /废了/.test((rStop2.lines || []).join('')));

  // ② 歇手是**可以反复**的：续接之后再歇一次，仍然留得下（不是一次性配额）
  const t = newPlayer('复歇者', 'member');
  ok('对照组立起了工地', surveyBigPit(t));
  world.command(t.id, '停建陷阱');           // 歇手
  world.command(t.id, '踏勘挖坑地');         // 续接
  const rStop3 = world.command(t.id, '停建陷阱');
  ok('续接后再歇手照样成立（歇手不是一次性配额）',
    rStop3.ok === true && !!t.building && t.building.paused === true);
}

console.log(`\n歇手工地活过下线（permit 歇手语义）：${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
