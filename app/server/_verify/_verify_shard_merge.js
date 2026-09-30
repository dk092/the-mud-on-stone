'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-shard-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_shard_merge.js —— B2 · 区域分片注册表 + 战役临时合并/还原
// ----------------------------------------------------------------------
// 钉住的不变量（docs/19 §五 + docs/27 §3.5）：
//   ① 开关关闭（现状）：shardAt 恒 'world'，战役钩子为空，行为与不分片时一致；
//   ② 开关开启：坐标→片路由正确，事件默认不出片（片间交互最少化）；
//   ③ 战役临时合并复用 battleRuntime 的 spec.shards 契约：启动并片、结算还原，
//      全程走真实 battleRuntime 生命周期（不另起炉灶）；
//   ④ 合并窗口内：审计照常落盘不丢/不重，持久化（store 原语写的片内状态）不丢；
//   ⑤ 异常路径（结算钩子炸 / 重复并片冲突 / 重复还原）也无残留状态。

const CFG = require('../config');
const shard = require('../sharding');
const battle = require('../battleRuntime');
const audit = require('../audit');
const persist = require('../store');

let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) fails++;
}

function mkBattle(specOver) {
  return battle.start(Object.assign({
    kind: 'hunt_mammoth',
    participants: { attacker: ['p1'], defender: ['herd1'] },
    target: { kind: 'herd', entityId: 'm1', label: '猛犸群' },
    battlefield: { x: 200, y: 100, radiusPx: 200, terrain: 'steppe' },
    settlement: { hooks: {} }
  }, specOver));
}

// ======================================================================
console.log('=== 1. 开关关闭（现状回归）：与不分片时行为完全一致 ===');
ok('默认 isEnabled() === false', shard.isEnabled() === false);
ok('关闭态 shardAt 恒为 world', shard.shardAt(0, 0) === 'world' && shard.shardAt(799, 495) === 'world');
ok('关闭态 shardsNear 只返 world', shard.shardsNear(100, 100, 50).join() === 'world');
const offHooks = shard.prepareBattleMerge(['nw', 'ne'], 'btl_off');
ok('关闭态战役钩子为空（onMerge/onRestore=null）', offHooks.onMerge === null && offHooks.onRestore === null);
const bOff = mkBattle({ shards: offHooks });
ok('关闭态起战役后 mergeOf 全空', shard.mergeOf('nw') === null && shard.mergeOf('ne') === null);
ok('关闭态 listMerges() 为空', shard.listMerges().length === 0);
battle.settle(bOff.id, 'victory');
ok('关闭态结算后仍无合并残留', shard.listMerges().length === 0);
battle._reset();

// ======================================================================
console.log('=== 2. 开启后布局与片间路由（片间交互最少化）===');
CFG.config.sharding.enabled = true;
shard._reset();
const all = shard.shards();
ok('缺省 2×2 网格 = 4 片', all.length === 4, all.map(s => s.id).join(','));
ok('坐标→片：西北角 nw', shard.shardAt(10, 10) === 'nw');
ok('坐标→片：东北角 ne', shard.shardAt(790, 10) === 'ne');
ok('坐标→片：西南 sw', shard.shardAt(10, 490) === 'sw');
ok('坐标→片：东南 se', shard.shardAt(790, 490) === 'se');
ok('战场半径 300 覆盖中心 → 四片都碰到',
  shard.shardsNear(400, 248, 300).sort().join(',') === 'ne,nw,se,sw');

// —— 事件路由：默认不出片 ——
let nwHits = 0, globalHits = 0;
shard.on('drums', () => { nwHits++; }, { shard: 'nw' });
shard.on('drums', () => { globalHits++; });
shard.emit({ type: 'drums', x: 10, y: 10 });       // 在 nw
ok('nw 片事件 → nw 片订阅者收到', nwHits === 1);
ok('nw 片事件 → 全局订阅者收到', globalHits === 1);
shard.emit({ type: 'drums', x: 790, y: 490 });     // 在 se
ok('se 片事件 → nw 片订阅者**不**收到（片间不互通）', nwHits === 1);
ok('se 片事件 → 全局订阅者仍收到', globalHits === 2);

// ======================================================================
console.log('=== 3. 战役临时合并：真 battleRuntime 全链（启动→合并→合并窗口→结算→还原）===');
const hooks = shard.prepareBattleMerge(['nw', 'ne']);
ok('开启态钩子形状 = { merged, onMerge, onRestore }',
  Array.isArray(hooks.merged) && typeof hooks.onMerge === 'function' && typeof hooks.onRestore === 'function');
const b = mkBattle({ shards: hooks });
ok('合并后 mergeOf(nw) 指向本战役', shard.mergeOf('nw') === b.id);
ok('合并后 mergeOf(ne) 指向本战役', shard.mergeOf('ne') === b.id);
ok('sw 未被并（隔离）', shard.mergeOf('sw') === null);
ok('listMerges 登记一场合并', shard.listMerges().length === 1 && shard.listMerges()[0].shards.join(',') === 'nw,ne');

// —— 合并窗口内：事件进合并上下文 ——
shard.emit({ type: 'drums', x: 10, y: 10, payload: '围猎鼓' });
ok('合并窗口：nw 事件流水进战役合并上下文', shard.mergeEvents(b.id).length === 1);

// —— 合并窗口内：审计照常（不丢/不重）——
audit.appendLog({ playerId: 'verify-p', rawCmd: 'verify 扎营', ok: true, brief: '合并窗口内的指令' });
audit.appendLog({ playerId: 'verify-p', rawCmd: 'verify 起矛', ok: true, brief: '合并窗口内的第二条' });
audit.flush();

// —— 合并窗口内：片内状态经 store 原语写盘 ——
const shardStateFile = _vdPath.join(SANDBOX, 'world', 'shard-nw-state.json');
persist.writeJsonAtomic(shardStateFile, { shard: 'nw', mammothHerds: 7 }, '[verify] nw 片状态');

// —— 结算 → 自动还原 ——
battle.settle(b.id, 'victory');
ok('结算后 mergeOf(nw) 还原为 null', shard.mergeOf('nw') === null);
ok('结算后 mergeOf(ne) 还原为 null', shard.mergeOf('ne') === null);
ok('结算后 listMerges() 清空（状态无残留）', shard.listMerges().length === 0);
ok('mergeEvents 随还原清空', shard.mergeEvents(b.id).length === 0);

// —— 还原后审计两条都在、且只有两条（不丢不重）——
const tail = audit.readRecent({ limit: 10 }).filter(r => r.cmd && r.cmd.startsWith('verify'));
ok('合并窗口内审计落盘 2 条', tail.length === 2, 'n=' + tail.length);
ok('审计内容可辨（两条指令都在）', tail.some(r => r.cmd.includes('扎营')) && tail.some(r => r.cmd.includes('起矛')));

// —— 还原后片内状态完整 ——
const back = persist.readJson(shardStateFile, '[verify] nw 片状态');
ok('合并窗口写的片内状态还原后仍在且值正确', back && back.mammothHerds === 7, JSON.stringify(back));

battle._reset();

// ======================================================================
console.log('=== 4. 异常路径：结算钩子炸 / 重复并片冲突 / 重复还原 ===');
// 4a. 结算钩子抛异常 → battleRuntime 兜住，片仍要还原
const boom = mkBattle({
  shards: shard.prepareBattleMerge(['sw', 'se']),
  settlement: { hooks: { onVictory: () => { throw new Error('结算钩子炸了'); } } }
});
ok('钩子战役已合并 sw/se', shard.mergeOf('sw') === boom.id);
battle.settle(boom.id, 'victory');
ok('结算钩子炸了也还原 sw', shard.mergeOf('sw') === null);
ok('结算钩子炸了也还原 se', shard.mergeOf('se') === null);
ok('异常结算后合并列表清空', shard.listMerges().length === 0);

// 4b. 重复并片冲突：battle A 占着 nw，battle B 再并 nw → onMerge 抛冲突，
//     battleRuntime 兜住（记报告"按散地各自为战"），battle A 不受影响
const bA = mkBattle({ shards: shard.prepareBattleMerge(['nw']) });
const bB = mkBattle({
  kind: 'raid',
  shards: shard.prepareBattleMerge(['nw'])   // 与 A 撞片
});
ok('冲突后 battle A 的 nw 合并不受影响', shard.mergeOf('nw') === bA.id);
ok('冲突方没有留下半并状态（listMerges 仍只有 A 一场）', shard.listMerges().length === 1);
ok('冲突方战报里记了"地界并合出岔子"', bB.reports.some(r => r.text.includes('岔子')));
battle.settle(bA.id, 'defeat');
ok('battle A 正常结算还原', shard.mergeOf('nw') === null && shard.listMerges().length === 0);

// 4c. 重复还原幂等：settle 后再 teardown 一次不炸、不改状态
const bC = mkBattle({ shards: shard.prepareBattleMerge(['sw']) });
battle.settle(bC.id, 'draw');
let dupRestore = null;
try { battle.teardown(bC.id); } catch (e) { dupRestore = e; }
ok('重复 teardown 不抛异常', dupRestore === null);
ok('重复 teardown 后 sw 仍保持还原态', shard.mergeOf('sw') === null);

battle._reset();

// ======================================================================
console.log('=== 5. 世界单一性：分片不分裂世界（铁律 2/4）===');
// 关闭开关后，注册行为回到单片——任何消费方按 'world' 取数都与现状一致
CFG.config.sharding.enabled = false;
shard._reset();
ok('开关复位后 shardAt 回 world', shard.shardAt(790, 490) === 'world');
ok('开关复位后 shards() 单片', shard.shards().length === 1 && shard.shards()[0].id === 'world');

console.log(fails === 0 ? '\nRESULT: ALL OK' : `\nRESULT: ${fails} FAILED`);
if (fails) process.exitCode = 1;
