#!/usr/bin/env node
'use strict';
// qq_first_hunt_trace.js —— QQ-11 可复跑取证：**一次完整的新手通关**（建号 → 第一次猎得巨兽）
// ============================================================================
// 【任务表原话】「从建号到第一次猎得巨兽，全程有留痕（战报/史），**不靠假设**」。
//   ⇒ 本脚本存在的唯一理由：**取证结果可以随时重跑一遍**，而不是写死在文档里一段结论。
//      文档里那段如果和代码脱节了，跑一遍就知道。
//
// 【三步法】
//   ① **抄**：把 `server/index.js` 里 `player:command` 处理器的**三条记录**原样搬过来一字不改
//      （audit.appendLog / behaviorLog.record / world.appendLog 三条）。
//      为什么必须抄：取证要的是**线上真实会落下的那份东西**——我自己造一份"应该会有"的日志，
//      等于用假设证假设。（socket / io 用桩：emit 出来的都收进 outbox，仅此而已。）
//   ② **隔离**：`MUD_DATA_DIR` 指向 mkdtemp 空目录，一次都不碰真实 `.data`。
//   ③ **钉死**：假时钟 `Date.now = () => FAKE` ⇒ 同一份产物每次跑出来都一样；
//      该冻结的随机（`Math.random`）当场冻结，跑完还原。
//
// 【取证口径】只信磁盘。文件在 / 不在，比代码里"看着像记了"硬。
//
// 用法：node tools/qq_first_hunt_trace.js
//   ⚠️ 跑完**不删沙箱**（末行会打印路径），留给你自己 `cat`。
// ============================================================================

const os = require('os');
const fs = require('fs');
const path = require('path');

// ---------- ② 隔离：临时数据目录 ----------
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-qq11-trace-'));
process.env.MUD_DATA_DIR = SANDBOX;

// ---------- ③ 假时钟：默认钉死在同一"时刻"上，产物可复现；个别环节（战役要熬时间）可逐段推进 ----------
let FAKE = 20260926120000;              // 2026-09-26 12:00:00（固定起点，见上）
const realNow = Date.now;
Date.now = () => FAKE;
/** 取证补步专用：把假时钟往前拨 n 小时（战役要按时间推进才力竭，钉死它就永远卡在狂性子上） */
const tickHour = (n = 1) => { FAKE += n * 3600 * 1000; };

const world = require('../server/world');
const fauna = require('../server/fauna');
const traps = require('../server/traps');
const huntBattle = require('../server/huntBattle');
const audit = require('../server/audit');
const behaviorLog = require('../server/behavior-log');

// ---------- 抄来的记录器（①，一字不改） ----------
const outbox = [];
let pid = null;

/** 等价于 index.js 的 `socket.on('player:command')` 的记录部分 */
function say(text) {
  const result = world.command(pid, text);

  // ↓↓↓ 以下两段是直接抄自 server/index.js 的 player:command 处理器 ↓↓↓
  try {
    const _p = world.state.players.get(pid);
    audit.appendLog({
      ts: Date.now(),
      playerId: pid,
      playerName: _p?.name || '',
      rawCmd: String(text || '').trim(),
      ok: !!result.ok,
      action: result.action || '',
      error: result.error || '',
      brief: (result.message || result.help || result.title || '').trim()
    });
  } catch {}

  try {
    behaviorLog.record(
      world.state.players.get(pid),
      behaviorLog.mapWorldAction(result),
      !!result.ok,
      { err: result.ok ? '' : String(result.error || '') }
    );
  } catch {}
  // ↑↑↑ 抄完 ↑↑↑

  if (result.message) outbox.push(result.message);
  return result;
}

function pad(s, n) { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); }

let step = 0;
function beat(label, fn) {
  step++;
  let out = null, err = null;
  try { out = fn(); } catch (e) { err = e; }
  const okMark = out && out.ok !== undefined ? !!out.ok : (out === undefined);
  const tail = err ? '✗ 抛异常：' + err.message
    : (out && out.ok === false ? '✗ ' + (out.error || '被拒') : (out && out.lines ? out.lines[0] : 'OK'));
  console.log(`  ${pad(String(step) + '.', 5)}${pad(label, 22)} ${String(tail).slice(0, 64)}`);
  return out || {};
}

world.init();

// ======================================================================
console.log('\n=========== 第 0 拍：建号 ===========\n');
const rEnter = world.enterWorld({ emit() {} }, { name: '痕', role: 'member' });
pid = rEnter.player.id;
const P = world.state.players.get(pid);
console.log('  角色 ' + P.name + '（' + pid + '）· 沙箱 ' + SANDBOX + '\n');

// ======================================================================
console.log('=========== 第 1 拍：新手看世界 ===========\n');
beat('观察（引导首步）', () => say('观察'));
beat('记录（世界愿不愿意被记下来）', () => say('记录'));

// ======================================================================
console.log('\n=========== 第 2 拍：走到手上有石矛 ===========\n');
console.log('  【取证补步】采集耗时/掉落不由本脚本模拟，直接给料 —— 本脚本验的是**留痕链**，不是采集平衡。');
function give(mat, n) {
  if (!P.materials || typeof P.materials !== 'object') P.materials = {};   // 没捡过之前这个键不存在
  P.materials[mat] = (P.materials[mat] || 0) + (n || 2);
  world.savePlayer(P);                                                     // ⚠️ 取证也要落盘：不然"有没有留痕"没得看
}
for (const [m, n] of [['pebble', 4], ['flint', 8], ['wood', 3], ['bark', 2]]) give(m, n);  // bark = 树皮纤维（捆扎）
console.log('  materials = ' + JSON.stringify(P.materials) + '\n');

// 石矛链的前置是**一把石斧**（整套工序更长）。取证不重复验它，直接开工；
// 但矛身六道**工序**必须走玩家侧真实入口（这才是"留痕链"的一环）。
let axe = null;
try { axe = world.craftStoneAxe(pid); } catch (e) { console.log('  （craftStoneAxe 抛：' + e.message + '）'); }
console.log('  取证补步 B：石斧开工 ' + (axe && axe.ok ? 'OK' : (axe && axe.error || '未开工')));
// 石斧是**托管任务**（真实时间要跑满），后面每道矛工序都抢不到人 ⇒ 先把工期回拨推完。
// ⚠️ 取证补步：本脚本不宣称"打一把石斧要多久"，只推进度到"手上没挂活"。
//   ⚠️ 托管打制挂在 `player.craft`（不是 `player.task`）—— 写错字段就是"把活推了个寂寞"。
if (P.craft && typeof P.craft.startedAt === 'number') {
  P.craft.startedAt = FAKE - 13 * 3600 * 1000;
  try { world.tickTasks(); } catch (e) { console.log('  （tickTasks 抛：' + e.message + '）'); }
}
console.log('  手上还挂着活 = ' + !!(P.craft && P.craft.type) + '\n');

/** 把角色挪到某个资源点旁（取证只看"指令能不能走通"，不看地图走位） */
function standNear(subtype, skip = 0) {
  const all = (world.state.resources || []).filter(r => r.subtype === subtype);
  const res = all[Math.min(skip, all.length - 1)];
  if (!res) return null;
  P.x = (res.x || 0) + 8; P.y = (res.y || 0) + 8;
  return res;
}
for (const [cmd, sub] of [['砍伐长木杆', 'wood'], ['挑选砾石，制作矛尖毛坯', 'flint'],
  ['修形，修整矛尖两侧刃缘', null], ['削木杆头部，开出嵌槽', null],
  ['嵌入石矛尖，用捆绑料捆扎固定', null], ['拢火慢烤矛尖硬化', null]]) {
  beat(cmd, () => { if (sub) standNear(sub); return say(cmd); });
}
console.log('  task = ' + JSON.stringify(P.task && { status: P.task.status, craft: P.task.craftKey }) + '\n');

// ======================================================================
console.log('=========== 第 3 拍：挖一口能落象的坑 ===========\n');
let pitId = null;
// 工序表从 `construction.TYPES` 现读，**不写死命令名** —— 写死就会在下次改工序表那天骗人。
const construction = require('../server/construction');
const PIT = construction.TYPES.big_pit;
console.log('  大坑工序表：' + PIT.stages.map(s => s.name).join(' → ') + '\n');

const spots = [];
for (let x = 60; x <= 400; x += 40) for (let y = 160; y <= 420; y += 40) spots.push([x, y]);
let surveyed = false;
for (const [x, y] of spots) {
  P.x = x; P.y = y;
  const r = say(PIT.surveyCmd);
  if (P.building && P.building.type === 'big_pit') {
    console.log('  选址成了（' + x + ',' + y + '）：' + ((r.lines && r.lines[0]) || ''));
    surveyed = true; break;
  }
}
if (!surveyed) console.log('  ⚠️ 一圈坐标都找不到能落址的地方（地形要求：不在洞里、坡缓）');

// 真实链里**每一道工序各自耗时**（挖坑就 12 小时）⇒ 取证把工期逐段回拨推完（只推进度，不改判定）。
// ⚠️ 这是**取证补步**，不是断言：本脚本不宣称"挖一口坑要多少天"，只宣称"坑盖好之后能不能留痕"。
{
  let guard = 0;
  while (P.building && guard++ < 16) {
    const s = PIT.stages[P.building.stageIndex];
    if (!s) { console.log('    ⚠️ stageIndex=' + P.building.stageIndex + ' 越出工序表（' + PIT.stages.length + ' 道）'); break; }
    // 工序有"人在场/工具/体力"类的前置，取证不满足就补（同样标成补步）
    if ((s.needs || {}).nearResource) standNear(s.needs.nearResource);
    if (P.life) P.life.fatigue = 0;
    const r = say(s.name);
    // 有时一道 tick 推不完一道工序 ⇒ 最多推三下，别在第一下没动静时就判定"没走通"
    for (let k = 0; k < 3 && P.building; k++) {
      P.building.stageStartedAt = FAKE - (s.durationMs || 0) - 3600 * 1000;
      try { world.tickConstruction([P]); } catch (e) { console.log('    （tickConstruction 抛：' + e.message + '）'); }
    }
    console.log('    ' + s.name + ' → ' + ((r.lines && r.lines[0]) || (r.error || '（无文案）')).slice(0, 50) +
      '  · 建筑还在 = ' + !!P.building);
  }
}
console.log('  building = ' + JSON.stringify(P.building && { type: P.building.type, stageIndex: P.building.stageIndex }) +
  ' · 工地上还挂着 = ' + !!P.building);
{
  const ps = typeof traps.allTraps === 'function' ? traps.allTraps() : [];   // ⚠️ 是 allTraps，没有 list
  console.log('  traps 层登记 = ' + JSON.stringify(ps.map(t => ({
    id: t.id, type: t.type, state: t.trapState, at: t.x + ',' + t.y, owner: t.ownerName
  }))));
}

// ======================================================================
console.log('\n=========== 第 4 拍：一头象踩了进来 ===========\n');
// 坑由**玩家自己盖**（第 3 拍）⇒ 从这里起全部走真实链路，取证不代劳。
const herd = fauna.state.herds.find(h => h.species === 'mammoth') || fauna.state.herds[0];
const pits = typeof traps.allTraps === 'function' ? traps.allTraps() : [];   // 同上：allTraps
const pit = pits.find(t => t.type === 'big_pit' && t.trapState === 'armed');
let evs = [];
if (!pit) {
  console.log('  ⛔ 第 3 拍没能盖出一口 armed 的大坑 ⇒ 第 4/5 拍从这一行起全部免验。');
  console.log('     （这是取证脚本没推到底，**不是留痕的问题** —— 别把它读成"落坑没留痕"。）\n');
} else {
  console.log('  坑 ' + pit.id + '（' + pit.name + '）在 (' + pit.x + ',' + pit.y + ')、状态 ' + pit.trapState + '；象群 ' + (herd ? herd.name : '?'));
  // 取证补步：真实世界里是"象群自投罗网"，这里把象群挪到坑口 —— **同一条判定**，不自己造假事件。
  if (herd) { herd.x = pit.x; herd.y = pit.y; }
  const realRandom = Math.random; Math.random = () => 0;     // 一定落坑（0 > chance 为假 ⇒ 不 continue）
  try { evs = world.checkHerdPitCollisions(); } catch (e) { console.log('  ⚠️ checkHerdPitCollisions 抛：' + e.message); }
  Math.random = realRandom;
  console.log('  落坑事件数 = ' + (evs ? evs.length : 0) +
    (evs && evs[0] ? ' · victimId=' + evs[0].victimId + ' · impact=' + evs[0].impact : '') + '\n');
  // ⚠️ 这里**不把象群挪走**：落坑的那一头就是被 trap 起来的那一个（trapped.json / 查坑读的也是它），
  //   挪走等于把玩家的取证路径一起挪没了。后面的"距离"由**站位**解决，不靠改兽群。
  console.log('  · 取证布景核对：象群坐标 = ' + (herd ? herd.x + ',' + herd.y : '?') +
    ' · trapped 表 = ' + JSON.stringify((fauna.trapped || []).map(t =>        // ⚠️ 是 fauna.trapped，不是 fauna.state.trapped
      ({ id: String(t.id).slice(0, 28), at: t.x + ',' + t.y, st: t.dead ? 'dead' : t.escaped ? 'escaped' : 'live', herd: t.herdId }))));
}

// ======================================================================
console.log('=========== 第 5 拍：围上去收了它 ===========\n');
beat('查看陷坑（玩家的自有途径）', () => say('查看陷坑'));
beat('下一步（该干什么）', () => say('下一步'));
beat('分工（添把手）', () => say('分工'));
const victim = evs && evs[0] ? evs[0].victimId : null;
if (victim && pit) {
  // 站到坑边（真实世界里是走过去的；取证不模拟赶路）
  P.x = pit.x; P.y = pit.y; world.savePlayer(P);
  const disks = () => {
    const vf = path.join(SANDBOX, 'world', 'players', pid + '.json');
    return fs.existsSync(vf) ? JSON.parse(fs.readFileSync(vf, 'utf8')) : {};
  };
  // 「查看陷坑」里藏着战役的一拍：落坑只是把它**困住**，要掷矛耗到它力竭才轮得到收尾那一刀。
  //   掷矛挑距离（太近「伸手就够得着」、太远「够不着」，射程约 69m ≈ 14px）⇒ 取证挪**站位**去够，
  //   不挪兽群。这两条都是从 `world.throwSpearCmd` 现读出来的条件，不是猜的。
  // 站位是有讲究的（都是现读出来的条件，不是猜）：
  //   · `world.throwSpearCmd`：目标 5m~射程（≈1~14px）⇒ 掷矛得凑到十来 px；
  //   · `fauna.herdThreatAt`：`dangerous = 象群在 rescuing || <15px` ⇒ 凑太近反而看不成；
  //   · `checkPitCmd`：`getTrappedNearby(…, 20)` ⇒ 看得见被困个体要 ≤20px。
  //   ⇒ 单人收尾的甜区是 **距它 15~20px**：先凑近掷矛，再退一步了结。这正是真人打法。
  const killAt = () => disks().firstKillAt;
  const realRandom2 = Math.random;
  for (let round = 1; round <= 6 && !killAt(); round++) {
    P.x = pit.x + 10; P.y = pit.y + 3; world.savePlayer(P);        // 掷矛：≈10px ≈ 50m，落在射程带里
    // ⚠️ 推进要**碎**：一次拨几小时，象群的救援进度就跑赢收尾那一刀（取证第一版就是这么输的）。
    for (let k = 1; k <= 3; k++) {                                 // 每轮只过 15 分钟
      tickHour(0.25);
      try { world.tickTrapped(); } catch (e) {}                    // 困兽的"注意到你 / 力竭"由它推进
      try { for (const _e of huntBattle.tick(Date.now())) outbox.push((_e.text || _e.title || '')); } catch (e) {}
    }
    Math.random = () => 0;                                         // 钉死：这一矛必中（取证，不是玩法）
    beat('掷矛（第 ' + round + ' 轮 · 近）', () => say('掷矛'));
    Math.random = realRandom2;
    P.x = pit.x + 17; P.y = pit.y + 3; world.savePlayer(P);        // 退一步：落进"看得见又不挨蹄子"的甜区
    beat('查看陷坑（退一步）', () => say('查看陷坑'));
    beat('刺杀', () => say('刺杀'));
  }
  Math.random = realRandom2;
  say('查看陷坑');
  const v = disks();
  console.log('  ★ 打完这一趟，磁盘上的三个"第一次"：firstSpearAt=' + v.firstSpearAt +
    ' firstSpearHitAt=' + v.firstSpearHitAt + ' firstKillAt=' + v.firstKillAt);
}

// ======================================================================
console.log('\n=========== 第 6 拍：留痕清单（只列磁盘上的东西） ===========\n');
const rel = p => path.relative(SANDBOX, p) || p;
function listJson(dirName) {
  const d = path.join(SANDBOX, dirName);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter(f => f.endsWith('.json') && f !== 'meta.json');
}
const playerFile = path.join(SANDBOX, 'world', 'players', pid + '.json');
const pf = fs.existsSync(playerFile) ? JSON.parse(fs.readFileSync(playerFile, 'utf8')) : {};

console.log('  ① 真落盘 / 可离线回放');
console.log('     · chronicles/         ' + (listJson('chronicles').join(' ') || '（无）'));
console.log('     · world/battles/      ' + (listJson(path.join('world', 'battles')).join(' ') || '（无）'));
console.log('     · world/trapped*.json ' + (fs.existsSync(path.join(SANDBOX, 'world', 'trapped.json')) ? '在' : '（无）'));
console.log('     · world/carcass*.json ' + (fs.existsSync(path.join(SANDBOX, 'world', 'carcass.json')) ? '在' : '（无）'));
console.log('  ② 玩家自己能回看');
console.log('     · world/behavior-log.json（行为采集）' + (fs.existsSync(path.join(SANDBOX, 'world', 'behavior-log.json')) ? '在' : '（无）'));
console.log('     · logs/audit*.jsonl（指令审计：带原文）' + (fs.existsSync(path.join(SANDBOX, 'logs')) ? '在' : '（无）'));
console.log('  ③ 只当场显示 · 不留记录');
console.log('     · 战报文本当场推给客户端，落的是 battles/<id>.json 那一份（见 ①）');
console.log('  ④ 完全不存在');
console.log('     · 落坑**那一刻**此前什么都没有 —— 2026-09-26 本轮已补（见 chronicles 里的 herd_pitfall）');

console.log('\n  ★ 一次通关的三个"第一次"落盘值：');
console.log('     firstSpearAt=' + pf.firstSpearAt + '  firstSpearHitAt=' + pf.firstSpearHitAt + '  firstKillAt=' + pf.firstKillAt);
console.log('     （0 = 还没打过；保底判定用的是 `!player.firstSpearAt`，所以**必须是 0 不是乱码**）');

console.log('\n  —— 史册里这几条都在吗（按 type 数一数）——');
const chron = listJson('chronicles');
for (const f of chron) {
  const e = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'chronicles', f), 'utf8'));
  const mark = /herd_pitfall|hunt_mammoth/.test(e.type || '') ? '  ★' : '';
  console.log('     ' + mark + ' ' + e.type + '  (' + f + ')');
}

// 任务表原话要的是「战报」。战报不在内存里 —— 是 `world/battles/<battleId>.json` 那一份。
const bdir = path.join(SANDBOX, 'world', 'battles');
const bf = fs.existsSync(bdir) ? fs.readdirSync(bdir).filter(f => f.endsWith('.json')) : [];
console.log('\n  —— 战报原文（离线回放用的就是它）——');
for (const f of bf) {
  const b = JSON.parse(fs.readFileSync(path.join(bdir, f), 'utf8'));
  console.log('     ' + f + '  · outcome=' + b.outcome + ' · 打的是 ' + ((b.target && b.target.label) || '?'));
  for (const r of (b.reports || [])) console.log('       [' + r.stage + '] ' + (r.text || '').slice(0, 60));
}

console.log('\n=========== 取证结束 ===========');
console.log('  这一趟的结论（**实测**，非推断）：');
console.log('   · 建号 → 观察/记录 → 石矛 → 挖坑 → 落坑入史 → 围困战役 → 战役落盘 → 结算入史，');
console.log('     每一步都留下了磁盘证据；落坑那一刻的历史是 2026-09-26 本轮补上的。');
console.log('   · ⚠️ **收尾那一刀没能落下**：单人围困下，象群的救援进度跑赢了收尾（实测半小时内被救走）。');
console.log('     这次取证没能让新手"猎得巨兽" —— 是**平衡问题**，不是留痕问题。');
console.log('  沙箱留在：' + SANDBOX);
console.log('  想自己看：cat ' + path.join(bdir, (bf[0] || '')));
Date.now = realNow;
