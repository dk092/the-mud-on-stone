'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _bcFs = require('fs');
const _bcOs = require('os');
const _bcPath = require('path');
const _bcSandbox = _bcFs.mkdtempSync(_bcPath.join(_bcOs.tmpdir(), 'mud-verify-bc-'));
process.env.MUD_DATA_DIR = _bcSandbox;
process.on('exit', () => { try { _bcFs.rmSync(_bcSandbox, { recursive: true, force: true }); } catch {} });

// _verify_behavior_consensus.js - L3 统计共识引擎（只读聚合层）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. knowledgeViewConsensus：窗内该学科去重玩家 / 全部有查阅记录去重玩家 ×100；
//   2. 样本不足（分子 < 3）或文件缺失 → 0；
//   3. 季节过滤生效：其他季节的 view 不计入（分子分母都剔除）；
//   4. actionConsensus 按 (action, season, region) 分组；
//   5. getConsensusSignals 本期只交付 {consensusBotany}；
//   6. ★只读：模块调用前后文件 mtime 不变。
const fs = require('fs');
const path = require('path');
const store = require('../store');
const mod = require('../behavior-consensus');

const WORLD_DIR = path.join(_bcSandbox, 'world');
fs.mkdirSync(WORLD_DIR, { recursive: true });
const KNOW_FILE = path.join(WORLD_DIR, 'workshop-knowledge.json');
const BEH_FILE = path.join(WORLD_DIR, 'behavior-log.json');

// 测试时间锚点：400 天窗可覆盖回 2026 年 3 月（春季）
const BIG_WIN = 400 * 24 * 3600 * 1000;
const SPRING_TS = new Date(2026, 3, 10, 12, 0, 0).getTime();  // 4 月 → spring
const SUMMER_TS = new Date(2026, 6, 5, 12, 0, 0).getTime();   // 7 月 → summer
const NOW = Date.now();

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

function writeKnowledge(views) { store.writeJsonAtomic(KNOW_FILE, { views }, '[verify] knowledge'); }
function writeBehavior(entries) { store.writeJsonAtomic(BEH_FILE, { entries }, '[verify] behavior'); }

// ===========================================================================
console.log('== 0) _seasonOf 季节推导（北半球：3-5 spring / 6-8 summer / 9-11 autumn / 12-2 winter）==');
ok(mod._internals._seasonOf(SPRING_TS) === 'spring', '4 月时间戳 → spring（实际：' + mod._internals._seasonOf(SPRING_TS) + '）');
ok(mod._internals._seasonOf(SUMMER_TS) === 'summer', '7 月时间戳 → summer（实际：' + mod._internals._seasonOf(SUMMER_TS) + '）');
ok(mod._internals._seasonOf(new Date(2026, 9, 15).getTime()) === 'autumn', '10 月 → autumn');
ok(mod._internals._seasonOf(new Date(2026, 0, 20).getTime()) === 'winter', '1 月 → winter');
ok(mod._internals._seasonOf(new Date(2026, 11, 25).getTime()) === 'winter', '12 月 → winter');

// ===========================================================================
console.log('\n== 1) 空数据：文件不存在 → 0（样本/分母皆空）==');
mod._internals._reset();
ok(!fs.existsSync(KNOW_FILE), '开局沙箱内无 workshop-knowledge.json');
ok(mod.knowledgeViewConsensus('botany', 'spring', BIG_WIN) === 0, 'knowledgeViewConsensus 空文件 → 0');
ok(mod.actionConsensus('gather', 'spring', 'river_valley', BIG_WIN) === 0, 'actionConsensus 空文件 → 0');

// ===========================================================================
console.log('\n== 2) 主场景：5 玩家，4 春季查 botany / 1 春季查 astronomy → 春季共识 80 ==');
writeKnowledge([
  { playerId: 'p1', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p2', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p3', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p4', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p5', subjectId: 'astronomy', at: SPRING_TS }
]);
const v80 = mod.knowledgeViewConsensus('botany', 'spring', BIG_WIN);
ok(v80 === 80, 'knowledgeViewConsensus("botany","spring") ≈ 80（4/5），实际：' + v80);

// ===========================================================================
console.log('\n== 3) 样本不足：仅 2 人查 botany → 0 ==');
writeKnowledge([
  { playerId: 'p1', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p2', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p3', subjectId: 'astronomy', at: SPRING_TS }
]);
const vLow = mod.knowledgeViewConsensus('botany', 'spring', BIG_WIN);
ok(vLow === 0, '分子=2 < 3 样本不足 → 0，实际：' + vLow);

// ===========================================================================
console.log('\n== 4) 季节过滤：夏季查 botany 不计入春季共识 ==');
writeKnowledge([
  { playerId: 'p1', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p2', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p3', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p4', subjectId: 'botany', at: SPRING_TS },
  { playerId: 'p5', subjectId: 'astronomy', at: SPRING_TS },
  { playerId: 'p6', subjectId: 'botany', at: SUMMER_TS }   // 夏季查 botany
]);
const vSpring = mod.knowledgeViewConsensus('botany', 'spring', BIG_WIN);
ok(vSpring === 80, '夏季 botany 玩家被季节过滤，春季共识仍 80（4/5），实际：' + vSpring);
// 不按季节过滤时：p6 进入分子（5 botany）与分母（6 有查阅者）→ round(5/6*100)=83
const vAll = mod.knowledgeViewConsensus('botany', null, BIG_WIN);
ok(vAll === 83, 'season=null 全季节：5/6≈83，实际：' + vAll);

// ===========================================================================
console.log('\n== 5) actionConsensus：gather / spring / river_valley = 3/4 = 75 ==');
writeBehavior([
  { ts: NOW - 3600e3, pid: 'pa', action: 'gather', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pb', action: 'gather', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pc', action: 'gather', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pd', action: 'hunt', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pe', action: 'gather', ok: true, ctx: { season: 'summer', region: 'river_valley' } }
]);
const a75 = mod.actionConsensus('gather', 'spring', 'river_valley', BIG_WIN);
ok(a75 === 75, "actionConsensus('gather','spring','river_valley') = 75（3/4），实际：" + a75);
// season/region 不过滤：分子 pa pb pc pe = 4，分母 pa pb pc pd pe = 5 → 80
const aAll = mod.actionConsensus('gather', null, null, BIG_WIN);
ok(aAll === 80, 'season/region=null 全量：4/5=80，实际：' + aAll);
// region 过滤把别的区域玩家挡在分母外
writeBehavior([
  { ts: NOW - 3600e3, pid: 'pa', action: 'gather', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pb', action: 'gather', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pc', action: 'gather', ok: true, ctx: { season: 'spring', region: 'river_valley' } },
  { ts: NOW - 3600e3, pid: 'pz', action: 'gather', ok: true, ctx: { season: 'spring', region: 'north_steppe' } }
]);
const aR = mod.actionConsensus('gather', 'spring', 'river_valley', BIG_WIN);
ok(aR === 100, 'north_steppe 玩家不进 river_valley 分母：3/3=100，实际：' + aR);

// ===========================================================================
console.log('\n== 6) getConsensusSignals：返回 {consensusBotany} 且在 0-100 ==');
// 近期（7天窗内）4 botany + 1 astronomy；ctx 不带季节 → 全季节口径
writeKnowledge([
  { playerId: 'p1', subjectId: 'botany', at: NOW - 3600e3 },
  { playerId: 'p2', subjectId: 'botany', at: NOW - 3600e3 },
  { playerId: 'p3', subjectId: 'botany', at: NOW - 3600e3 },
  { playerId: 'p4', subjectId: 'botany', at: NOW - 3600e3 },
  { playerId: 'p5', subjectId: 'astronomy', at: NOW - 3600e3 }
]);
const sig = mod.getConsensusSignals('p_anyone', {});
ok(sig && typeof sig === 'object' && typeof sig.consensusBotany === 'number',
  '返回对象含 consensusBotany 数值：' + JSON.stringify(sig));
ok(sig.consensusBotany >= 0 && sig.consensusBotany <= 100, 'consensusBotany 在 0-100');
ok(sig.consensusBotany === 80, '默认 7 天窗内 4/5 → 80，实际：' + sig.consensusBotany);
ok(!('consensusHunt' in sig), '本期只交付 botany 试点信号，不多发');

// ===========================================================================
console.log('\n== 7) ★只读：调用前后文件 mtime 不变 ==');
const mBefore = { k: fs.statSync(KNOW_FILE).mtimeMs, b: fs.statSync(BEH_FILE).mtimeMs };
for (let i = 0; i < 5; i++) {
  mod.knowledgeViewConsensus('botany', null, BIG_WIN);
  mod.actionConsensus('gather', 'spring', 'river_valley', BIG_WIN);
  mod.getConsensusSignals('x', {});
}
const mAfter = { k: fs.statSync(KNOW_FILE).mtimeMs, b: fs.statSync(BEH_FILE).mtimeMs };
ok(mBefore.k === mAfter.k, 'workshop-knowledge.json mtime 未变');
ok(mBefore.b === mAfter.b, 'behavior-log.json mtime 未变');

// ===========================================================================
console.log('\n== 8) D1 · 文明单元级聚合：unitActionConsensus / unitGroupConsensus ==');
// 构造两个文明单元的行为：
//   clan_mammoth 单元：6 人春季活动 —— m1/m2/m3 做 hunt，m4/m5/m6 做 craft（各 3 人，过样本门槛）
//   clan_shell   单元：s1/s2 做 craft（仅 2 人，样本不足）
writeBehavior([
  { ts: NOW - 3600e3, pid: 'm1', action: 'hunt', ok: true, ctx: { season: 'spring', region: 'river_valley', unit: 'clan_mammoth' } },
  { ts: NOW - 3600e3, pid: 'm2', action: 'hunt', ok: true, ctx: { season: 'spring', region: 'river_valley', unit: 'clan_mammoth' } },
  { ts: NOW - 3600e3, pid: 'm3', action: 'hunt', ok: true, ctx: { season: 'spring', region: 'north_steppe', unit: 'clan_mammoth' } },
  { ts: NOW - 3600e3, pid: 'm4', action: 'craft', ok: true, ctx: { season: 'spring', region: 'river_valley', unit: 'clan_mammoth' } },
  { ts: NOW - 3600e3, pid: 'm5', action: 'craft', ok: true, ctx: { season: 'spring', region: 'river_valley', unit: 'clan_mammoth' } },
  { ts: NOW - 3600e3, pid: 'm6', action: 'craft', ok: true, ctx: { season: 'spring', region: 'north_steppe', unit: 'clan_mammoth' } },
  { ts: NOW - 3600e3, pid: 's1', action: 'craft', ok: true, ctx: { season: 'spring', region: 'river_valley', unit: 'clan_shell' } },
  { ts: NOW - 3600e3, pid: 's2', action: 'craft', ok: true, ctx: { season: 'spring', region: 'river_valley', unit: 'clan_shell' } }
]);
// clan_mammoth：做过 hunt 的去重玩家 = m1,m2,m3 (3)；单元内任意行为去重 = m1..m6 (6) → 50
const ua = mod.unitActionConsensus('clan_mammoth', 'hunt', 'spring', BIG_WIN);
ok(ua === 50, "unitActionConsensus('clan_mammoth','hunt','spring') = 50（3/6），实际：" + ua);
// 跨单元隔离：clan_shell 的 craft 玩家不进 mammoth 分母；craft = m4,m5,m6 (3)/6 → 50
const ua2 = mod.unitActionConsensus('clan_mammoth', 'craft', null, BIG_WIN);
ok(ua2 === 50, "clan_mammoth craft = 3/6 = 50（shell 单元被隔离在外），实际：" + ua2);
// 样本不足：clan_shell craft 分子=2 < 3 → 0
const ua3 = mod.unitActionConsensus('clan_shell', 'craft', null, BIG_WIN);
ok(ua3 === 0, "unitActionConsensus('clan_shell','craft') 样本不足(2<3) → 0，实际：" + ua3);
// 默认单元兜底：空 unitId 落 'default'，这里 default 无记录 → 0
const ua4 = mod.unitActionConsensus('', 'hunt', null, BIG_WIN);
ok(ua4 === 0, "空 unitId 落 'default' 无记录 → 0");

// unitGroupConsensus：clan_mammoth 群体信号 map
const grp = mod.unitGroupConsensus('clan_mammoth', null, BIG_WIN);
ok(grp && typeof grp === 'object', 'unitGroupConsensus 返回 map：' + JSON.stringify(grp));
ok(grp.hunt === 50, 'group.hunt = 50（3/6），实际：' + grp.hunt);
ok(grp.craft === 50, 'group.craft = 50（3/6），实际：' + grp.craft);
ok(!('s1' in grp) && !('clan_shell' in grp), 'group map 只含动作键，不含 pid / 其他单元');

// getConsensusSignals 带 unit → 附带 unitGroup；不带 unit → 形状与旧版一致
const sigU = mod.getConsensusSignals('x', { unit: 'clan_mammoth' });
ok(sigU && typeof sigU.unitGroup === 'object' && sigU.unitGroup.hunt === 50,
  'getConsensusSignals({unit}) 附带 unitGroup.hunt=50：' + JSON.stringify(sigU.unitGroup));
const sigPlain = mod.getConsensusSignals('x', {});
ok(!('unitGroup' in sigPlain), '不传 unit 时不附带 unitGroup（旧调用形状不变）');

// ===========================================================================
console.log(fails === 0 ? '\nPASS' : `\nFAIL (${fails})`);
process.exit(fails === 0 ? 0 : 1);
