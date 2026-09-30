'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_death_identity.js - 一人一活身份 + 非即时死亡 集成验证
// 断言：
//  1) 同一 identity token 已绑活角色时，再请求新建 → 被拒
//  2) 角色进入濒死、窗口未耗尽前 treat（回洞烤火+进食饮水）→ 不死、恢复
//  3) 濒死窗口耗尽 → dead、deathCause 落定、身份 deceased +1、living 清空
//  4) 死亡后同 token 可新建全新角色、新角色无旧 marks
//  5) 【v0.7.21】死因管理**整体关闭**：不判 / 不统计（判定键不存在）/ 不限制；
//     并就地打开一次证明两条判据（neglect / repeat）完好——是"关掉"不是"删掉"；
//     关掉后残留限制会被 `clearRestriction` 就地解禁（防"开了又关"把人锁在门外）。
const world = require('../world');
const life = require('../life');
const identities = require('../identities');
const death = require('../death');
const larder = require('../larder');
const CONFIG = require('../config');

world.init();

let fails = 0;
function ok(cond, msg) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg); fails++; }
}

// 假 socket（记录 identity:cleared 等推送）
const sock = { data: {}, emits: [], emit(ev, payload) { this.emits.push({ ev, payload }); } };

const tok = 't_' + Date.now() + '_' + Math.floor(Math.random() * 1e6);

console.log('== 1) 一人一活：同一 token 第二次新建被拒 ==');
const r1 = world.enterWorld(sock, { token: tok, name: '甲' + Date.now(), role: 'member' });
ok(r1.ok && r1.isNew, '首次新建成功（isNew=' + r1.isNew + '）');
const pid1 = r1.player.id;
const recAfter1 = identities.claimIdentity(tok);
ok(recAfter1.living === pid1, '身份 livingCharacterId 已指向新角色：' + recAfter1.living);
const r2 = world.enterWorld(sock, { token: tok, name: '乙', role: 'member' });
ok(r2.ok === false, '第二次新建被拒（ok=' + r2.ok + '）：' + r2.error);

console.log('== 2) 濒死窗口：未耗尽前救治 → 恢复 ==');
const p1 = world.state.players.get(pid1);
life.enterWounded(p1.life, 'starvation', { severity: 'natural' });
ok(p1.life.wounded === true, '进入濒死（wounded=true, progress=' + p1.life.woundProgress.toFixed(2) + '）');
// 先无人照看 5 分钟：恶化一点但不该死
p1.life.inShelter = false;
life.tickLife(p1.life, 5 * 60000, { hosted: false, inShelter: false });
ok(!p1.life.dead, '5 分钟无人理仍活着（progress=' + p1.life.woundProgress.toFixed(2) + '）');
// 妥善救治：回洞 + 吃饱 + 喝润 + 睡足
p1.life.inShelter = true;
p1.life.hunger = 80; p1.life.thirst = 80; p1.life.sleep = 80;
life.tickLife(p1.life, 30 * 60000, { hosted: false, inShelter: true });
ok(!p1.life.wounded && !p1.life.dead, '妥善救治后恢复（wounded=' + p1.life.wounded + ', dead=' + p1.life.dead + '）');

console.log('== 3) 濒死窗口耗尽 → 真死 + 身份收尾 ==');
p1.life.inShelter = false;
const w = death.inflictWound(p1.life, { cause: 'wound', severity: 'grave', sourceName: '荒野刀客' });
ok(w.ok && p1.life.wounded, '被人所伤进入重伤濒死（' + (w.text || '') + '）');
// 无人照看 60 分钟：重伤恶化至窗口耗尽
life.tickLife(p1.life, 60 * 60000, { hosted: false, inShelter: false });
ok(p1.life.dead === true, '窗口耗尽 → dead（deathCause=' + p1.life.deathCause + '）');
ok(p1.life.deathCause === 'wound', '死因落定为 wound：' + p1.life.deathCause);
// 死亡收尾（world.tickLife 内对新死亡角色调用同一函数）
world.finalizeDeath(p1);
const deceased = identities.listDeceased(tok);
const recAfterDeath = identities.claimIdentity(tok);
ok(deceased.length === 1, '已故名录多一条（共 ' + deceased.length + ' 条，碑文：' + deceased[0].epitaph + '）');
ok(recAfterDeath.living === null, '身份 living 已清空：' + recAfterDeath.living);
ok(!world.state.players.has(pid1), '角色已从世界摘除');
const clearedEv = sock.emits.find(e => e.ev === 'identity:cleared');
ok(!!clearedEv, '已向原 socket 推送 identity:cleared（epitaph=' + (clearedEv && clearedEv.payload.epitaph) + '）');

console.log('== 4) 死后同 token 可新建全新角色，无旧 marks ==');
const r3 = world.enterWorld(sock, { token: tok, name: '丙', role: 'member' });
ok(r3.ok && r3.isNew && r3.player.id !== pid1, '同 token 新建成功，新角色 id 不同：' + r3.player.id);
const p3 = world.state.players.get(r3.player.id);
ok(Array.isArray(p3.marks.confirmed) && p3.marks.confirmed.length >= 1 && p3.marks.confirmed.some(m => m.type === 'cave'), '新角色有预点亮 marks（含就近完整洞，共 ' + p3.marks.confirmed.length + ' 条）');

console.log('== 5) 死因约束：**当前整体关闭**（enforce=false）—— 不判、不统计、不限制 ==');
// 【v0.7.21 用户定案】"先不做死因管理的系统，也不统计……用未来的营运策略来管理。"
//   ⇒ 关闭态下**最坏情形也不判**（不是"判了但从宽"），而且**一个判定字段都不写**。
//   ⇒ 旋钮**不是删掉、是关掉**：下面的 5.6 就地打开一次，验证两条判据仍然完整可用。
const D = CONFIG.config.death;
ok(D.enforce === false, '总开关关闭：config.death.enforce === false（改由营运策略接管）');

// —— 5.1 最坏情形：庇护区内守着粮堆饿死（旧判据必判 neglect）→ 关闭态下同样不判、不留痕、不限制 ——
console.log('  -- 5.1 最坏情形（守着粮堆饿死）：关闭态下也不判 --');
const tNeg = tok + '_neg';
const rg = world.enterWorld(sock, { token: tNeg, name: '守粮乙', role: 'member' });
ok(rg.ok, '5.1 建号成功');
{
  const p = world.state.players.get(rg.player.id);
  const sh = world.getShelter();
  p.x = Math.round(sh.x); p.y = Math.round(sh.y);
  p.life.inShelter = true;
  const store = larder.ensureStore({ id: 'pile_verify_death', kind: 'ground', name: '验证洞·堆放点', x: p.x, y: p.y });
  larder.deposit(store.id, 'meat', Math.max(60, (D.neglectPortions || 0) * 2), Date.now(), p);
  ok(larder.usedCapacity(store) >= (D.neglectPortions || 0),
    '（前置）近旁存粮 ' + larder.usedCapacity(store) + ' 份 ≥ 旧判据阈值 ' + D.neglectPortions + ' —— 关闭前这里必判恶意');
  p.life.dead = true; p.life.deathCause = 'starvation';
  const v = world.judgeDeath(p, tNeg);
  ok(v.malicious === false && v.disabled === true,
    'judgeDeath 直接短路：malicious=false / disabled=true（reason=' + v.reason + '）');
  world.finalizeDeath(p);
  const rs = identities.rebirthStatus(tNeg);
  ok(rs.restricted === false, '身份未受限（restricted=false, until=' + rs.until + '）');
  const again = world.enterWorld(sock, { token: tNeg, name: '守粮乙二世', role: 'member' });
  ok(again.ok && again.isNew, '守粮饿死后**立刻**可重生（关闭前会被拒）');
}

// —— 5.2 荒野饿死（本来即判自然）→ 语义不变 ——
console.log('  -- 5.2 荒野饿死：语义不变（本来就非恶意） --');
const tNat = tok + '_nat';
{
  const rn = world.enterWorld(sock, { token: tNat, name: '野饿甲', role: 'member' });
  ok(rn.ok, '5.2 建号成功');
  const p = world.state.players.get(rn.player.id);
  p.x = 60; p.y = 470; p.life.inShelter = false;      // 南境荒野
  p.life.dead = true; p.life.deathCause = 'starvation';
  const v = world.judgeDeath(p, tNat);
  ok(v.malicious === false, '荒野饿死 → 非恶意');
  world.finalizeDeath(p);
  ok(identities.rebirthStatus(tNat).restricted === false, '自然死 → 无重生限制');
}

// —— 5.3 被他人所杀 → 受害者不受罚（不变） ——
console.log('  -- 5.3 被他人所杀：受害者不受罚（不变） --');
const tVic = tok + '_vic';
{
  const rv = world.enterWorld(sock, { token: tVic, name: '受害丙', role: 'member' });
  ok(rv.ok, '5.3 建号成功');
  const p = world.state.players.get(rv.player.id);
  p.life.dead = true; p.life.deathCause = 'wound'; p.life.woundSource = '暴徒丁';
  const v = world.judgeDeath(p, tVic);
  ok(v.malicious === false, '被丁所杀 → 受害者（不受罚）');
  world.finalizeDeath(p);
  const again = world.enterWorld(sock, { token: tVic, name: '受害丙二世', role: 'member' });
  ok(again.ok && again.isNew, '受害者立刻可重生');
}

// —— 5.4 惯犯：窗口内连死三次（旧判 repeat）→ 关闭态下三次全部非恶意，且一次都没被挡 ——
console.log('  -- 5.4 窗口内连死三次（旧判 repeat）：关闭态下全部非恶意 --');
const tRep = tok + '_rep';
const repVerdicts = [];
for (let i = 1; i <= 3; i++) {
  const r = world.enterWorld(sock, { token: tRep, name: '惯犯' + i, role: 'member' });
  if (!r.ok) { ok(false, '5.4 第 ' + i + ' 次建号被拒：' + r.error); break; }
  const p = world.state.players.get(r.player.id);
  p.x = 60; p.y = 470; p.life.inShelter = false;
  p.life.dead = true; p.life.deathCause = 'starvation';
  repVerdicts.push(world.judgeDeath(p, tRep));
  world.finalizeDeath(p);
}
ok(repVerdicts.length === 3, '三次死亡全部走完（没有任何一次被挡在门外）');
ok(repVerdicts.every(v => v.malicious === false && v.disabled === true),
  '三次全部非恶意（旧判据会在第 3 次报 repeat）');
ok(identities.rebirthStatus(tRep).restricted === false, '惯犯身份未受限');

// —— 5.5「也不统计」= 名录里**不存在**判定键（不是写成 false / null） ——
console.log('  -- 5.5「也不统计」= 判定键**不存在**（不是写 false） --');
{
  const rec = identities.listDeceased(tNeg)[0];
  ok(!!rec, '已故名录有记录（碑文：' + (rec && rec.epitaph) + '）');
  ok(!('malicious' in rec) && !('judgedAs' in rec),
    '内存记录里没有 malicious / judgedAs 键（而非 false / null）');
  const recNat = identities.listDeceased(tNat)[0];
  ok(recNat && !('malicious' in recNat), '自然死同样不留痕');
  const onDisk = JSON.parse(_vdFs.readFileSync(identities.FILE, 'utf8'));
  const rawNeg = onDisk.identities[tNeg];
  const e0 = (rawNeg.deceased || [])[0];
  ok(e0 && !('malicious' in e0) && !('judgedAs' in e0), '磁盘 identities.json 里也没有这两个键');
  ok(!rawNeg.restoreAt, '磁盘上 restoreAt 为 0（无人被挡在重生门外）');
}

// —— 5.6 旋钮**不是删掉、是关掉**：就地打开 ⇒ 两条判据立刻复活 ——
console.log('  -- 5.6 临时打开开关 ⇒ 判据完整复活（证明是"关掉"不是"删掉"） --');
const tOn = tok + '_on';
try {
  D.enforce = true;
  const rr = world.enterWorld(sock, { token: tOn, name: '开关验', role: 'member' });
  ok(rr.ok, '5.6 建号成功（开关打开）');
  const p = world.state.players.get(rr.player.id);
  const sh = world.getShelter();
  p.x = Math.round(sh.x); p.y = Math.round(sh.y);
  p.life.inShelter = true;
  const store = larder.ensureStore({ id: 'pile_verify_death', kind: 'ground', name: '验证洞·堆放点', x: p.x, y: p.y });
  larder.deposit(store.id, 'meat', Math.max(60, (D.neglectPortions || 0) * 2), Date.now(), p);
  p.life.dead = true; p.life.deathCause = 'starvation';
  const v = world.judgeDeath(p, tOn);
  ok(v.malicious === true && v.reason === 'neglect' && !v.disabled,
    '打开后守粮饿死 = neglect（判定端判据完整保留）');
  world.finalizeDeath(p);
  const rsOn = identities.rebirthStatus(tOn);
  ok(rsOn.restricted === true && rsOn.reason === 'neglect', '打开后限制窗口生效');
  const denied = world.enterWorld(sock, { token: tOn, name: '开关二世', role: 'member' });
  ok(denied.ok === false && /守着满仓|荒原/.test(denied.error || ''),
    '打开后窗口内新建被拒：' + (denied.error || '').slice(0, 30));
  const rawOn = JSON.parse(_vdFs.readFileSync(identities.FILE, 'utf8')).identities[tOn];
  ok(rawOn.deceased[0].malicious === true && rawOn.deceased[0].judgedAs === 'neglect',
    '打开后名录留痕恢复（与 5.5 对照 ⇒ "不写"是开关的效果，不是代码忘了写）');
} finally {
  D.enforce = false;
}

// —— 5.7 关掉开关 ⇒ 残留限制**就地解禁**（否则"营运期开了又关"会把人锁在门外） ——
console.log('  -- 5.7 关掉开关 ⇒ 残留限制就地解禁 --');
{
  ok(D.enforce === false, '开关已复位为 false');
  ok(identities.rebirthStatus(tOn).restricted === true,
    '（前置）磁盘上这条身份确实还带着限制窗口');
  const back = world.enterWorld(sock, { token: tOn, name: '解禁丁', role: 'member' });
  ok(back.ok && back.isNew, '关闭态下不受残留限制阻挡，直接放行');
  ok(identities.rebirthStatus(tOn).restricted === false,
    '并顺手把 restoreAt 清成 0（不必干等 24 小时自愈）');
}

// —— 5.8 静态防线：总开关在 world.js 只有两个可执行读点，不许有第三个 ——
console.log('  -- 5.8 静态防线：world.js 里总开关只有两个可执行读点 --');
{
  const src = _vdFs.readFileSync(_vdPath.join(__dirname, '..', 'world.js'), 'utf8');
  // ⚠️ 先剥注释：本文件里大量"讲这个开关"的注释文字，裸 indexOf 会把注释当代码（本项目已栽过两次）
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  const dHits = (noComments.match(/\bD\.enforce\b/g) || []).length;
  const cHits = (noComments.match(/CONFIG\.config\.death\.enforce/g) || []).length;
  ok(dHits === 1 && cHits === 1,
    '恰好两个可执行读点：判定端 D.enforce ×' + dHits + ' + 出生端 CONFIG.config.death.enforce ×' + cHits);
  ok(/function judgeDeath[\s\S]{0,600}?if\s*\(\s*!D\.enforce\s*\)/.test(noComments),
    '判定端：judgeDeath 首行短路仍在（判据整个不跑 ⇒ 也就不产生任何统计）');
  ok(/const rs = identities\.rebirthStatus\(token\);[\s\S]{0,400}?CONFIG\.config\.death\.enforce/.test(noComments),
    '出生端：门禁在 rebirthStatus 之后判开关');
  ok(typeof world.judgeDeath === 'function' && typeof world.rebirthRestrictionText === 'function'
    && typeof identities.clearRestriction === 'function',
    '三个接口都仍导出（判据 / 文案 / 解禁）—— 接运营策略时不必重写');
}

console.log(fails === 0 ? '\nDEATH IDENTITY OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);

