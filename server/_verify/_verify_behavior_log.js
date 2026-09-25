'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _blFs = require('fs');
const _blOs = require('os');
const _blPath = require('path');
const _blSandbox = _blFs.mkdtempSync(_blPath.join(_blOs.tmpdir(), 'mud-verify-bl-'));
process.env.MUD_DATA_DIR = _blSandbox;
process.on('exit', () => { try { _blFs.rmSync(_blSandbox, { recursive: true, force: true }); } catch {} });

// _verify_behavior_log.js - L0 行为采集模块（神经元管线最底层）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. 落盘结构 {version:1, updatedAt, entries:[...]}，entry 的 ctx 五件套结构不缺；
//   2. ★隐私铁律：记录里绝不出现玩家输入原文（rawCmd / text / message / args 等键）；
//   3. 滚动窗口：超过 CAP 条后只保留最新 CAP 条；
//   4. extra 白名单透传（knowledge_view 的 subject 字段必须在）。
const fs = require('fs');
const behaviorLog = require('../behavior-log');

const FILE = behaviorLog._internals._filePath;
const CAP = behaviorLog.CAP;

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// 构造 mock player（坐标 + life 体征都齐）
function mockPlayer(id) {
  return {
    id: id || 'p_test',
    token: 'tk_' + (id || 'p_test'),
    x: 30, y: -80,
    life: { hunger: 82, thirst: 64, fatigue: 21, health: 96, temperature: 37 }
  };
}

// ===========================================================================
console.log('== 1) 基本写入：落盘 + 结构完整 ==');
behaviorLog._internals._reset();
behaviorLog.record(mockPlayer('p_alice'), 'move_east', true, {});
behaviorLog.record(mockPlayer('p_alice'), 'gather_berry', true, {});
behaviorLog.record(mockPlayer('p_bob'), 'hunt', false, {});

ok(fs.existsSync(FILE), '文件已落盘：' + _blPath.basename(FILE));
const all = behaviorLog.readAll();
ok(all.version === 1 && Array.isArray(all.entries), 'readAll 返回 {version:1, entries:[...]}');
ok(typeof all.updatedAt === 'number' && all.updatedAt > 0, 'updatedAt 为时间戳');
ok(all.entries.length === 3, '写入三条，entries=' + all.entries.length);

const e0 = all.entries[0];
ok(typeof e0.ts === 'number' && e0.pid === 'p_alice' && e0.action === 'move_east' && e0.ok === true,
  'entry 四元组 {ts,pid,action,ok} 就位：' + JSON.stringify({ ts: e0.ts, pid: e0.pid, action: e0.action, ok: e0.ok }));

// ctx 结构五件套——结构不能缺，值可以是 'unknown' 或推导值
ok(e0.ctx && typeof e0.ctx.region === 'string', 'ctx.region 是字符串（实际：' + e0.ctx.region + '）');
ok(typeof e0.ctx.season === 'string', 'ctx.season 是字符串（实际：' + e0.ctx.season + '）');
ok(typeof e0.ctx.timeOfDay === 'string' && (e0.ctx.timeOfDay === 'day' || e0.ctx.timeOfDay === 'night'),
  'ctx.timeOfDay 是 day/night（实际：' + e0.ctx.timeOfDay + '）');
ok(e0.ctx.nearby && typeof e0.ctx.nearby.berry === 'boolean' && typeof e0.ctx.nearby.herd === 'boolean'
  && typeof e0.ctx.nearby.spring === 'boolean' && typeof e0.ctx.nearby.fire === 'boolean',
  'ctx.nearby 四布尔齐全：' + JSON.stringify(e0.ctx.nearby));
ok(e0.ctx.vitals && typeof e0.ctx.vitals.hunger === 'number' && typeof e0.ctx.vitals.thirst === 'number'
  && typeof e0.ctx.vitals.fatigue === 'number' && typeof e0.ctx.vitals.health === 'number',
  'ctx.vitals 四数值齐全：' + JSON.stringify(e0.ctx.vitals));
ok(e0.ctx.vitals.hunger === 82 && e0.ctx.vitals.health === 96, 'vitals 从 player.life 正确取值（82/96）');
ok(e0.ctx.region === 'north_steppe', 'y=-80 粗粒度映射为 north_steppe（实际：' + e0.ctx.region + '）');

// ===========================================================================
console.log('\n== 2) ★隐私铁律：落盘内容不含任何输入原文相关字段 ==');
const rawText = fs.readFileSync(FILE, 'utf8');
for (const bad of ['rawCmd', '"text"', 'message', 'args', 'input', 'content']) {
  ok(!rawText.includes(bad), '落盘内容不含「' + bad + '」');
}
// player 整体没有被展开进 entry（vitals 只收白名单四键，temperature 等 life 杂项不许混入）
const vitalsStr = JSON.stringify(e0.ctx.vitals);
ok(!vitalsStr.includes('temperature'), 'vitals 里没有混入 life.temperature 等额外键');

// ===========================================================================
console.log('\n== 3) 滚动窗口：写入 CAP+1 条后只剩最新 CAP 条 ==');
behaviorLog._internals._reset();
const p = mockPlayer('p_stress');
for (let i = 0; i < CAP + 1; i++) {
  behaviorLog.record(p, 'stress_' + (i % 2), i % 2 === 0, {});
}
const after = behaviorLog.readAll();
ok(after.entries.length === CAP, '写入 ' + (CAP + 1) + ' 条后只剩 ' + CAP + ' 条（实际：' + after.entries.length + '）');
ok(after.entries[0].action === 'stress_1', '最旧的那条被顶掉（首条 action=' + after.entries[0].action + '）');
ok(after.entries[after.entries.length - 1].action === 'stress_0', '最新一条保留在末尾');

// 重启模拟：重新读盘，窗口依旧是 CAP 条
const onDisk = JSON.parse(fs.readFileSync(FILE, 'utf8'));
ok(onDisk.entries.length === CAP, '落盘文件里也是 ' + CAP + ' 条（slice 已写进盘）');

// ===========================================================================
console.log('\n== 4) extra 白名单透传：knowledge_view 带 subject ==');
behaviorLog._internals._reset();
behaviorLog.record(mockPlayer('p_viewer'), 'knowledge_view', true, { subject: 'berry' });
behaviorLog.record(mockPlayer('p_viewer'), 'knowledge_view', true, { subject: 'fire' });
const views = behaviorLog.readAll().entries;
ok(views.length === 2 && views[0].subject === 'berry' && views[1].subject === 'fire',
  'knowledge_view 记录带 subject 字段：' + views.map(v => v.subject).join(','));
// 非白名单 extra 键一律丢弃
behaviorLog.record(mockPlayer('p_viewer'), 'knowledge_view', true, { subject: 'spring', rawCmd: '查看 浆果', evil: 'x' });
const last = behaviorLog.readAll().entries[2];
ok(last.subject === 'spring', '白名单 subject 透传成功');
ok(!('rawCmd' in last) && !('evil' in last) && !('message' in last), '非白名单 extra 键被丢弃（rawCmd/evil/message 均不在 entry 上）');

// ===========================================================================
console.log('\n== 5) 健壮性：player 缺失 / 字段缺失不崩 ==');
behaviorLog._internals._reset();
let crashed = false;
try {
  behaviorLog.record(null, 'null_player', true, {});
  behaviorLog.record({}, 'empty_player', false, null);
  behaviorLog.record({ x: 1, y: 2 }, 'no_life', true, {});
} catch (e) { crashed = true; console.error(e); }
ok(!crashed, 'null / 空对象 / 缺 life 的 player 都不崩');
const robo = behaviorLog.readAll().entries;
ok(robo[0].pid === 'unknown' && robo[0].ctx.region === 'unknown' && robo[0].ctx.vitals.hunger === 0,
  '缺 player 时 pid/region 兜底为 unknown，vitals 兜底为 0（结构仍完整）');

// ===========================================================================
console.log('\n== 6) D1 · mapWorldAction：宽伞 scout 按 title 二级分流 ==');
const MW = behaviorLog.mapWorldAction;
// 直取动作
ok(MW({ action: 'move' }) === 'move', "result.action='move' → move");
ok(MW({ action: 'drink' }) === 'drink', "'drink' → drink");
ok(MW({ action: 'harvest' }) === 'eat', "'harvest'（进食）→ eat");
ok(MW({ action: 'cancelled' }) === 'rest', "'cancelled'（停下）→ rest");
ok(MW({ action: 'left_world' }) === 'host', "'left_world'（托付族里）→ host");
// scout 伞形分流：title 关键词
ok(MW({ action: 'scout', title: '【打制石斧】' }) === 'craft', "scout【打制…】→ craft");
ok(MW({ action: 'scout', title: '【搓皮绳】' }) === 'craft', "scout【搓皮绳】→ craft");
ok(MW({ action: 'scout', title: '【掷矛】' }) === 'hunt', "scout【掷矛】→ hunt");
ok(MW({ action: 'scout', title: '【猎雄得手】' }) === 'hunt', "scout【猎雄得手】→ hunt");
ok(MW({ action: 'scout', title: '【托管 · 搬运石球】' }) === 'host', "scout【托管 · …】→ host");
ok(MW({ action: 'scout', title: '【兽皮晾晒托管】' }) === 'host', "scout【…晾晒托管】→ host");
ok(MW({ action: 'scout', title: '【瞭望】' }) === 'observe', "scout【瞭望】→ observe");
ok(MW({ action: 'scout', title: '【水源探查观测报告｜东】' }) === 'observe', "scout【水源…】→ observe");
ok(MW({ action: 'scout', title: '【生火】' }) === 'fire_start', "scout【生火】→ fire_start");
ok(MW({ action: 'scout', title: '【添柴】' }) === 'fire_add', "scout【添柴】→ fire_add");
ok(MW({ action: 'scout', title: '【捡食】' }) === 'gather', "scout【捡食】→ gather");
// 兜不住的 scout → other（菜单/行囊/日志类不喂核心共识）
ok(MW({ action: 'scout', title: '【行囊】' }) === 'other', "scout【行囊】→ other");
ok(MW({ action: 'scout', title: '【当日日志】' }) === 'other', "scout【当日日志】→ other");
// 系统/查询类 → other
ok(MW({ action: 'chat' }) === 'other', "action='chat' → other");
ok(MW({ action: 'error' }) === 'other', "action='error' → other");
ok(MW({}) === 'other', "空 result → other（不崩）");

// ===========================================================================
console.log('\n== 7) D1 · ctx.unit 文明单元指纹（B1 挂钩）==');
behaviorLog._internals._reset();
behaviorLog.record(mockPlayer('p_u1'), 'hunt', true, {});
const eUnit = behaviorLog.readAll().entries[0];
ok(eUnit.ctx && typeof eUnit.ctx.unit === 'string' && eUnit.ctx.unit === 'default',
  '无 unitId 的玩家 ctx.unit 落默认单元 default（实际：' + eUnit.ctx.unit + '）');
// 玩家挂了 unitId → 随埋点进日志
const pUnit = mockPlayer('p_u2'); pUnit.unitId = 'clan_mammoth';
behaviorLog.record(pUnit, 'craft', true, {});
const eUnit2 = behaviorLog.readAll().entries[1];
ok(eUnit2.ctx.unit === 'clan_mammoth', 'p.unitId=clan_mammoth → ctx.unit 透传（实际：' + eUnit2.ctx.unit + '）');

// ===========================================================================
console.log('\n== 8) D1 · err 失败短码白名单（仅 ok=false 时落，≤40 字截断）==');
behaviorLog._internals._reset();
behaviorLog.record(mockPlayer('p_e1'), 'hunt', false, { err: '猎物跑了' });
behaviorLog.record(mockPlayer('p_e2'), 'hunt', true, { err: '成功了不该带' });
const eErr = behaviorLog.readAll().entries;
ok(eErr[0].err === '猎物跑了', '失败记录带 err 短码：' + eErr[0].err);
ok(!('err' in eErr[1]), '成功记录不带 err（即便调用方误传）');
// 长短码截断 + 不抄原文
behaviorLog.record(mockPlayer('p_e3'), 'hunt', false, { err: '一'.repeat(80), rawCmd: '我要猎杀那头猛犸象因为它…' });
const eLong = behaviorLog.readAll().entries[2];
ok(typeof eLong.err === 'string' && eLong.err.length <= 40, 'err 截断到 ≤40 字（实际长度：' + (eLong.err && eLong.err.length) + '）');
ok(!('rawCmd' in eLong), '失败记录也绝不带 rawCmd 原文');

console.log(fails === 0 ? '\nBEHAVIOR LOG OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
