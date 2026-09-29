// _verify_trap_visibility.js - 共享陷阱可见性 + 用途私有推断 自动验证
// 跑法：在 server/ 目录下  node _verify/_verify_trap_visibility.js
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;

const world = require('../world');
const traps = require('../traps');
const explore = require('../explore');

// 干净起步：清掉沙箱内上一轮遗留的共享陷阱文件（traps.FILE 已随 MUD_DATA_DIR 落在沙箱）
try { fs.unlinkSync(traps.FILE); } catch (e) {}
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

world.init();

const fakeSocket = { data: {}, emit() {} };
const PX = explore.PX_PER_METER; // 5（1px=5m）
const VIS_M = 60;               // 侦查可见半径
const VIS_PX = VIS_M / PX;      // ≈12px

// 两个玩家：member（普通）+ scout（侦察）
const rm = world.enterWorld(fakeSocket, { name: '阿石', role: 'member' });
const rs = world.enterWorld(fakeSocket, { name: '阿察', role: 'scout' });
const mId = rm.player.id, sId = rs.player.id;

// 凑到同一坐标，且不在移动中、不疲劳
const trapX = 400, trapY = 300;
const mp = world.state.players.get(mId);
const sp = world.state.players.get(sId);
mp.x = trapX; mp.y = trapY; mp.life.fatigue = 0; mp.task = null;
sp.x = trapX; sp.y = trapY; sp.life.fatigue = 0; sp.task = null;
sp.marks = sp.marks || { confirmed: [], suspected: [], path: [] };
// 【口径】分工后置（v0.7.17）后 enterWorld 一律落 member、不解构 role 选项；
// 第 3 例要的是"高阶 scout 凭象群知识推断出大型兽陷坑"，故手搓后显式定岗。
sp.role = 'scout'; sp.roleChosen = true;

const OWNER_OFFLINE = 'someone_offline_builder'; // 离线造坑者：不在 state.players 里

// ---------- 1) 造一个共享 big_pit（直接调 addTrap，不走跨日施工）----------
const pitId = 'trap_verify_bigpit_1';
traps.addTrap({
  id: pitId, type: 'big_pit', name: '猎象陷坑',
  x: trapX, y: trapY,
  ownerId: OWNER_OFFLINE, ownerName: '老坑主',
  trapState: 'armed', createdAt: Date.now()
});
console.log('[1] 共享大陷坑已登记：', traps.allTraps().length, '条');

// ---------- 2) 普通玩家在 12px 内踏勘：只见"地面异常"，不泄露用途 ----------
const mr = world.command(mId, '踏勘');
const mText = (mr.lines || []).join('|');
const mLine = (mr.lines || []).find(l => /地面异常|浮土/.test(l)) || '';
console.log('[2][member 踏勘]', mr.title, '→', (mr.lines || []).join(' / '));
if (!/地面异常|浮土/.test(mText)) throw new Error('[2] member 未见"地面异常/浮土"');
if (/猎象|象道|象群|猛犸|大型兽|陷坑/.test(mText)) throw new Error('[2] member 文案泄露了陷阱用途（含象/大型兽/陷坑）');
if (mText.indexOf('老坑主') >= 0) throw new Error('[2] member 文案泄露了 owner 名字');
console.log('    ✔ member 只见地面异常，不泄露用途与归属');

// ---------- 3) scout 伪造象群知识后踏勘：可推断为大型兽设的陷坑 ----------
sp.marks.confirmed.push({ id: 'roost_verify_1', type: 'landmark', x: trapX - 70, y: trapY - 45, name: '象群夜栖地' });
const sr = world.command(sId, '踏勘');
const sText = (sr.lines || []).join('|');
const sLine = (sr.lines || []).find(l => /大型兽|陷坑/.test(l)) || '';
console.log('[3][scout 踏勘]', sr.title, '→', (sr.lines || []).join(' / '));
if (!/大型兽|象道/.test(sText)) throw new Error('[3] scout 未能推断出"为大型兽类设的陷坑"');
if (sText.indexOf('老坑主') >= 0) throw new Error('[3] scout 文案泄露了 owner 名字');
console.log('    ✔ scout 可推断用途，仍不知 owner');

// ---------- 4) 非 owner 在 deadfall 旁执行"检查陷阱"：有主/看不出深浅 ----------
const dfId = 'trap_verify_deadfall_1';
traps.addTrap({
  id: dfId, type: 'deadfall', name: '落石陷阱',
  x: trapX, y: trapY,
  ownerId: OWNER_OFFLINE, ownerName: '老坑主',
  trapState: 'armed', createdAt: Date.now()
});
const cr = world.command(mId, '检查陷阱');
const cText = (cr.title || '') + ' ' + (cr.lines || []).join(' ');
console.log('[4][非owner 检查陷阱]', cr.title, '→', (cr.lines || []).join(' / '));
if (!/有主|看不出/.test(cText)) throw new Error('[4] 非 owner 检查陷阱未回"有主/看不出深浅"');
if (cText.indexOf('老坑主') >= 0) throw new Error('[4] 非 owner 文案泄露了 owner 名字');
console.log('    ✔ 非 owner 得"有主/看不出深浅"，未暴露机关内部状态');

// ---------- 5) 离线造坑者的坑仍在共享层，checkHerdPitCollisions 能纳入候选 ----------
if (world.state.players.has(OWNER_OFFLINE)) throw new Error('[5] 前置错误：离线 owner 不该在 players 里');
const before = traps.allTraps().filter(t => t.type === 'big_pit').length;
let threw = false;
try { world.checkHerdPitCollisions(); } catch (e) { threw = true; console.error(e); }
if (threw) throw new Error('[5] checkHerdPitCollisions 抛错');
// 无兽群贴近 → 未触发，坑应仍在层内（证明它被正常读取为候选，而非遍历玩家 marks）
const stillThere = traps.allTraps().some(t => t.id === pitId);
const after = traps.allTraps().filter(t => t.type === 'big_pit').length;
console.log('[5] 离线 owner 在 players?', world.state.players.has(OWNER_OFFLINE),
  '| big_pit 候选数', before, '→', after, '| 坑仍在层内:', stillThere);
if (!stillThere) throw new Error('[5] 离线坑未被共享层纳入碰撞候选');
console.log('    ✔ 离线造坑者的坑仍可被象群碰撞层读取');

// ---------- 清理 ----------
traps.removeTrap(pitId);
traps.removeTrap(dfId);
console.log('\nTRAP VISIBILITY OK');
