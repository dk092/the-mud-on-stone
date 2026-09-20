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

console.log('== 5) 死因约束：自然死不受罚，恶意死亡限制重生（config.death） ==');
const D = CONFIG.config.death;
ok(D.naturalCooldownMs === 0 && D.maliciousCooldownMs > 0,
  '调控块就位：自然冷却 0 / 恶意冷却 ' + (D.maliciousCooldownMs / 3600000) + ' 小时（可一键改）');

// —— 5.1 荒野饿死（远离庇护区、近旁无粮）→ 不受限，即刻重生 ——
const tNat = tok + '_nat';
const rn = world.enterWorld(sock, { token: tNat, name: '野饿甲', role: 'member' });
ok(rn.ok, '5.1 建号成功');
{
  const p = world.state.players.get(rn.player.id);
  p.x = 60; p.y = 470; p.life.inShelter = false;      // 南境荒野
  p.life.dead = true; p.life.deathCause = 'starvation';
  const v = world.judgeDeath(p, tNat);
  ok(v.malicious === false, '荒野饿死判为自然死（reason=' + v.reason + '）');
  world.finalizeDeath(p);
  ok(identities.rebirthStatus(tNat).restricted === false, '自然死 → 无重生限制');
  const again = world.enterWorld(sock, { token: tNat, name: '野饿甲二世', role: 'member' });
  ok(again.ok && again.isNew, '自然死后立刻新建成功');
}

// —— 5.2 守粮自绝（洞里 + 近旁存粮充足 + 饿死）→ 判恶意，新建被拒 ——
const tNeg = tok + '_neg';
const rg = world.enterWorld(sock, { token: tNeg, name: '守粮乙', role: 'member' });
ok(rg.ok, '5.2 建号成功');
{
  const p = world.state.players.get(rg.player.id);
  const sh = world.getShelter();
  p.x = Math.round(sh.x); p.y = Math.round(sh.y);
  p.life.inShelter = true;
  const store = larder.ensureCaveStore(p.x, p.y);
  larder.deposit(store.id, 'meat', Math.max(60, D.neglectPortions * 2), Date.now(), p);
  ok(larder.usedCapacity(store) >= D.neglectPortions,
    '近旁存粮 ' + larder.usedCapacity(store) + ' 份 ≥ 阈值 ' + D.neglectPortions + '（阈值可一键改）');
  p.life.dead = true; p.life.deathCause = 'starvation';
  const v = world.judgeDeath(p, tNeg);
  ok(v.malicious === true && v.reason === 'neglect', '守着粮堆饿死判为恶意（neglect）');
  world.finalizeDeath(p);
  const rs = identities.rebirthStatus(tNeg);
  ok(rs.restricted === true && rs.reason === 'neglect', '恶意死 → 身份进入限制窗口');
  const denied = world.enterWorld(sock, { token: tNeg, name: '守粮乙二世', role: 'member' });
  ok(denied.ok === false && /守着满仓|荒原/.test(denied.error || ''), '新建被拒且给出叙事：' + (denied.error || '').slice(0, 40));
}

// —— 5.3 被他人所杀 → 受害者不受罚 ——
const tVic = tok + '_vic';
const rv = world.enterWorld(sock, { token: tVic, name: '受害丙', role: 'member' });
{
  const p = world.state.players.get(rv.player.id);
  p.life.dead = true; p.life.deathCause = 'wound'; p.life.woundSource = '暴徒丁';
  const v = world.judgeDeath(p, tVic);
  ok(v.malicious === false, '被丁所杀判为受害者（不受罚）');
  world.finalizeDeath(p);
  const again = world.enterWorld(sock, { token: tVic, name: '受害丙二世', role: 'member' });
  ok(again.ok && again.isNew, '受害者立刻可重生');
}

// —— 5.4 惯犯：窗口内第 3 次死亡（无论死因）→ 判恶意 ——
const tRep = tok + '_rep';
let repVerdict = null;
for (let i = 1; i <= 3; i++) {
  const r = world.enterWorld(sock, { token: tRep, name: '惯犯' + i, role: 'member' });
  if (!r.ok) { ok(false, '5.4 第 ' + i + ' 次建号被拒：' + r.error); break; }
  const p = world.state.players.get(r.player.id);
  p.x = 60; p.y = 470; p.life.inShelter = false;
  p.life.dead = true; p.life.deathCause = 'starvation';
  const v = world.judgeDeath(p, tRep);
  repVerdict = v;
  world.finalizeDeath(p);
  if (i < 3) ok(v.malicious === false, '第 ' + i + ' 次荒野饿死仍属自然（past=' + identities.deathsWithin(tRep, D.repeatWindowMs) + '）');
}
ok(repVerdict && repVerdict.malicious === true && repVerdict.reason === 'repeat',
  '第 3 次死亡触发惯犯判定（repeat）');
ok(identities.rebirthStatus(tRep).restricted === true, '惯犯 → 身份受限');
const repDenied = world.enterWorld(sock, { token: tRep, name: '惯犯4', role: 'member' });
ok(repDenied.ok === false && /反复来去/.test(repDenied.error || ''), '新建被拒：' + (repDenied.error || '').slice(0, 36));

// —— 5.5 窗口过后自动放行（用未来时钟验证，不动真实时间） ——
{
  const st = identities.rebirthStatus(tRep, Date.now() + D.maliciousCooldownMs + 1000);
  ok(st.restricted === false, '冷却窗口过后自动放行');
}

// —— 5.6 死因与碑文留痕：deceased 记录带 malicious / judgedAs ——
{
  const rec = identities.listDeceased(tNeg)[0];
  ok(rec && rec.malicious === true && rec.judgedAs === 'neglect',
    '已故名录留痕（malicious=true, judgedAs=neglect）');
  const recNat = identities.listDeceased(tNat)[0];
  ok(recNat && recNat.malicious === false, '自然死同样留痕（malicious=false）');
}

console.log(fails === 0 ? '\nDEATH IDENTITY OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);

