'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_camp_defense.js - 营地防御骨架验证（docs/01-核心系统/stoneage-camp-food-defense.md §二/§三）
// 覆盖：搬石头/堆枝堵洞工事、查看洞口双档、掩埋尸体拒活肉/除味、
//       夜袭（在线→决断事件+三选一结算；离线→直接结算掉粮非致死）、defense.json 持久化
const world = require('../world');
const defense = require('../defense');
const larder = require('../larder');
const carcass = require('../carcass');
const explore = require('../explore');
world.init();

let fail = 0;
function assert(cond, msg) {
  if (cond) { console.log('  ok  ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}
const fakeSocket = { data: {}, emit() {} };

// —— 脚本化 Math.random：按队列出数 ——
let q = [];
const realRandom = Math.random;
Math.random = () => (q.length ? q.shift() : 0.999);

// —— 场地：主洞 + 玩家 ——
const sh = world.getShelters()[0];
const cx = sh.x + (sh.width || 16) / 2, cy = sh.y + (sh.height || 16) / 2;
const rm = world.enterWorld(fakeSocket, { name: '守洞人', role: 'member' });
const rs = world.enterWorld(fakeSocket, { name: '察洞人', role: 'scout' });
const mp = world.state.players.get(rm.player.id);
const sp = world.state.players.get(rs.player.id);
for (const p of [mp, sp]) { p.x = cx; p.y = cy; p.task = null; p.life.fatigue = 0; }
// 【口径】分工后置（v0.7.17）后 enterWorld 一律落 member 且不解构 role 选项；
// 本用例要的是"一个真正的 scout 看洞口"，故手搓后显式定岗（同 _verify_smoke.js 的惯例）。
sp.role = 'scout'; sp.roleChosen = true;

// —— 把一块石头和一丛枯木挪到洞口边（保证材料可达）——
const rock = world.state.resources.find(r => r.subtype === 'rock' || r.type === 'rock');
const wood = world.state.resources.find(r => r.subtype === 'wood' || r.subtype === 'bush');
rock.x = cx + 6; rock.y = cy + 6; rock.width = 8; rock.height = 8;
wood.x = cx + 10; wood.y = cy + 10; wood.width = 8; wood.height = 8;

console.log('== 1. 工事：远离洞口被拒 / 缺材料被拒 / 成功堆放 ==');
{
  mp.x = cx + 400; mp.y = cy + 400;
  let r = world.command(mp.id, '搬石头');
  assert(r.ok === false && /洞口/.test(r.error || ''), '远离洞口搬石头被拒');
  mp.x = cx; mp.y = cy;
  const rockSave = rock.x; rock.x = cx + 500; rock.y = cy + 500; // 暂时挪走石头
  r = world.command(mp.id, '搬石头');
  assert(r.ok === false && /石块|砾石/.test(r.error || ''), '附近没石头被拒');
  rock.x = rockSave; rock.y = cy + 6;
  r = world.command(mp.id, '搬石头');
  assert(r.ok === true, '洞口+有石头 → 搬石头成功');
  const fort = defense.fortFor(sh.id);
  assert(fort.stones.length === 1, '石堆 +1');
  r = world.command(mp.id, '堆枝堵洞');
  assert(r.ok === true && fort.branches.length === 1, '堆枝堵洞成功，枝堆 +1');
  assert(mp.life.fatigue > 0, '干重活长疲劳');
}

console.log('== 2. 查看洞口：双档文案，无裸数字 ==');
{
  const m = world.command(mp.id, '查看洞口');
  assert(m.ok === true, '查看洞口受理（member）');
  const mt = (m.lines || []).join('');
  assert(/石头|枯枝/.test(mt), 'member 见工事描述：' + mt.slice(0, 40) + '…');
  assert(!/[0-9]/.test(mt), 'member 文案无裸数字');
  const s = world.command(sp.id, '查看洞口');
  const st = (s.lines || []).join('|');
  assert(/工事|石堆|枝堆/.test(st), 'scout 见原始观测');
  assert(!/[0-9]/.test(st), 'scout 文案无裸数字');
}

console.log('== 3. 掩埋尸体：拒活肉 / 埋净残骸除味 ==');
{
  let r = world.command(mp.id, '掩埋尸体');
  assert(r.ok === false && /残骸/.test(r.error || ''), '附近无尸被拒');
  const c = carcass.spawn({ kind: 'deer', x: cx + 5, y: cy + 5, desc: '一具鹿尸' });
  r = world.command(mp.id, '掩埋尸体');
  assert(r.ok === false && /还有肉/.test(r.error || ''), '带肉残骸拒绝掩埋');
  c.remaining = 0;
  r = world.command(mp.id, '掩埋尸体');
  assert(r.ok === true, '残骨血肉掩埋成功');
  assert(c.buried === true, '尸体标记 buried');
  const att = defense.meatAttraction(cx, cy);
  assert(!att.carcass, '掩埋后不再算气味源');
  const s = world.command(sp.id, '查看洞口');
  assert(!/残骸/.test((s.lines || []).join('')), '查看洞口不再提示残骸');
}

console.log('== 4. 夜袭（在线守洞）：决断事件 + 三选一结算 ==');
{
  // 存粮（气味源）；沙箱无火 → 洞口无火
  // 【v0.7.21】系统不再发仓 ⇒ 自己造一摊（kind:'ground' == 洞内堆放点）
  const store = larder.ensureStore({ id: 'larder_def_test', kind: 'ground', name: '验证洞·堆放点', x: cx, y: cy });
  larder.deposit(store.id, 'meat', 5, Date.now());
  const usedBefore = larder.usedCapacity(store);
  // 造一个离线歇洞者 + 在线守洞者
  const off = {
    id: 'p_off_def', name: '离线歇洞者', role: 'member', online: false,
    x: cx, y: cy, life: { hunger: 50, thirst: 50, fatigue: 0, inShelter: true },
    marks: { confirmed: [], suspected: [], path: [] }, inventory: []
  };
  world.state.players.set(off.id, off);
  mp.life.inShelter = true;
  // 夜里 23:00；tickNight 内部按 5 分钟节流，逐次 +6min 推进
  const d = new Date(); d.setHours(23, 0, 0, 0);
  let now = d.getTime();
  let out = null;
  let raidAt = now; // 夜袭真正落地的时刻：冷却与后续时钟都从这一刻起算（不用真实时钟）
  for (let i = 0; i < 200; i++) {
    const t = now + i * 6 * 60 * 1000;
    q = [0]; // 必中概率 roll
    out = defense.tickNight(t, {
      shelters: world.getShelters().concat(world.getHalfBuiltShelters()).filter(s => s.id === sh.id),
      players: [...world.state.players.values()],
      inCave: () => true,
      savePlayer: (p) => world.savePlayer(p)
    });
    if (out.events.length) { raidAt = t; break; }
  }
  assert(!!out && out.events.length === 1, '夜袭触发在线决断事件');
  const ev = out.events[0].event;
  assert(ev.subtype === 'raid' && ev.choices.join() === '威慑,添加枯枝,躲避', '事件与三选项齐备');
  const watcher = world.state.players.get(out.events[0].playerId);
  assert(watcher && watcher.pendingConfirm && watcher.pendingConfirm.type === 'raid', 'pendingConfirm 已挂到守洞者');
  assert(watcher.online === true, '决断事件只给在线者');
  assert(larder.usedCapacity(store) === usedBefore, '决断前不掉粮');
  // 结算：威慑（火+工事 → 大概率退敌）
  q = [0.1]; // 威慑成功
  const res = world.confirmEvent(watcher.id, '威慑', { now: raidAt + 30 * 60 * 1000 });
  assert(res.ok === true && /退|吼/.test(res.message || ''), '威慑结算：' + (res.message || '').slice(0, 40) + '…');
  assert(watcher.pendingConfirm === null, '决断后事件清空');
  const fort = defense.fortFor(sh.id);
  assert(fort.lastRaidAt > 0 && fort.lastNightText, '夜袭痕迹已记录（查看洞口可见）');
  // 冷却：同一夜不再来第二回
  q = [0];
  const again = defense.tickNight(raidAt + 300 * 60 * 1000, {
    shelters: world.getShelters().filter(s => s.id === sh.id),
    players: [...world.state.players.values()], inCave: () => true
  });
  assert(again.events.length === 0 && again.notices.length === 0, '冷却期内不再触发');
  world.state.players.delete(off.id);
}

console.log('== 5. 夜袭（全员离线）：直接结算，掉粮非致死，工事折损 ==');
{
  const sh2 = world.getShelters()[1] || world.getShelters()[0];
  const c2x = sh2.x + (sh2.width || 16) / 2, c2y = sh2.y + (sh2.height || 16) / 2;
  const store2 = larder.ensureStore({ id: 'larder_def_off', kind: 'ground', name: '验证洞·堆放点', x: c2x, y: c2y });
  larder.deposit(store2.id, 'meat', 4, Date.now());
  const off2 = {
    id: 'p_off_def2', name: '全离线者', role: 'member', online: false,
    x: c2x, y: c2y, life: { hunger: 50, thirst: 50, fatigue: 0, inShelter: true },
    marks: { confirmed: [], suspected: [], path: [] }, inventory: []
  };
  world.state.players.set(off2.id, off2);
  // 次日 23:30：测试4末尾的冷却检查已把内部节流戳推到次日 04:00，须越过它（节流 5 分钟）
  const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(23, 30, 0, 0);
  const now = d.getTime();
  // q: [0]=必中 → [0.1]=叼走 1 份；sh2 无工事 → 折损判定短路，不再消耗随机数
  q = [0, 0.1];
  const out = defense.tickNight(now, {
    shelters: [sh2], players: [...world.state.players.values()], inCave: () => true
  });
  assert(out.events.length === 0, '离线营地不发决断事件');
  assert(out.notices.length >= 1 && /夜半/.test(out.notices[0].text || ''), '有"夜半"全服叙事');
  assert(!/[0-9]/.test(out.notices[0].text.replace(/【夜半】/, '')), '叙事无数值');
  assert(larder.usedCapacity(store2) < 4, '仓里的肉被叼走了（非致死惩罚）');
  const fort2 = defense.fortFor(sh2.id);
  assert(fort2.lastNightText, '离线夜袭留痕（归来查看洞口可见）');
  // 角色没死：非致死
  assert(off2.life && !off2.life.deathCause, '离线角色未受致命伤害');
  world.state.players.delete(off2.id);
}

console.log('== 6. 持久化：工事与夜袭记录落盘 defense.json ==');
{
  defense.save();
  const raw = JSON.parse(_vdFs.readFileSync(defense.FILE, 'utf8'));
  const f = raw.forts[sh.id];
  assert(f && f.stones.length >= 1 && f.branches.length >= 1, '工事已落盘');
  assert(f.lastNightText, '夜袭痕迹已落盘');
}

Math.random = realRandom;
console.log(fail === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fail} FAILED`);
process.exitCode = fail === 0 ? 0 : 1;
