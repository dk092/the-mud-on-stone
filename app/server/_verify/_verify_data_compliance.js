'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _dcFs = require('fs');
const _dcOs = require('os');
const _dcPath = require('path');
const _dcSandbox = _dcFs.mkdtempSync(_dcPath.join(_dcOs.tmpdir(), 'mud-verify-dc-'));
process.env.MUD_DATA_DIR = _dcSandbox;
process.on('exit', () => { try { _dcFs.rmSync(_dcSandbox, { recursive: true, force: true }); } catch {} });

// _verify_data_compliance.js — F3 数据合规与匿名回流
// ============================================================================
// 钉住的不变量（docs/19 §六 回流四约束）：
//   1. 默认关闭：不设开关时 exportBatch() 零流出、连文件都不建；
//   2. 单独授权：有行为记录但未授权 pid → 导出 0 条；
//   3. 去标识化：授权后导出记录不含原始 pid（替换为 HMAC 假名）、ts 砍到日桶、
//      字段走白名单、无 rawCmd/text/message 等原文键；
//   4. 服务器不跑游戏 tick：本模块源码静态扫描，不含 setInterval / setTimeout / tickDispatcher；
//   5. 撤销授权后该 pid 不再流出；导出只读 behavior-log，不改写它。
const fs = require('fs');
const path = require('path');
const backfill = require('../data-backfill');

const CONSENT = backfill._internals._consentFile;
const EXPORT = backfill._internals._exportFile;

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

// 模拟一份 L0 behavior-log 条目（与 behavior-log.js schema 对齐）
function fakeEntries(pid, action) {
  return [
    {
      ts: new Date(2026, 8, 25, 14, 30, 12).getTime(),
      pid: pid,
      action: action || 'move_east',
      ok: true,
      ctx: {
        region: 'river_valley', season: 'autumn', timeOfDay: 'day',
        nearby: { berry: true, herd: false, spring: true, fire: false },
        vitals: { hunger: 40, thirst: 55, fatigue: 21, health: 90 }
      },
      subject: 'berry'
    }
  ];
}

// ===========================================================================
console.log('== 1) 默认关闭：不开开关时零流出 ==');
delete process.env.MUD_DATA_BACKFILL;          // 显式关掉（config.dataBackfill.enabled 默认 false）
backfill._internals._reset();
ok(backfill.enabled() === false, 'enabled() 默认为 false（env 未设、config 默认 false）');
const n0 = backfill.exportBatch({ readEntries: () => fakeEntries('p_alice') });
ok(n0 === 0, '默认关闭下 exportBatch() 返回 0（实际：' + n0 + '）');
ok(!fs.existsSync(EXPORT), '默认关闭下导出 staging 文件未被创建');
ok(!fs.existsSync(CONSENT), '默认关闭下授权登记文件也未创建（没被顺手建空壳）');

// ===========================================================================
console.log('\n== 2) 开启后未授权：有记录也零流出 ==');
process.env.MUD_DATA_BACKFILL = '1';           // 作者显式开启
ok(backfill.enabled() === true, 'env MUD_DATA_BACKFILL=1 后 enabled()=true');
ok(backfill.grant('p_alice') === true || backfill.hasConsent('p_alice'),
  'grant(p_alice) 写入授权登记');
// 现在故意 revoke 掉，测试"有记录但未授权"路径
backfill.revoke('p_alice');
ok(!backfill.hasConsent('p_alice'), 'revoke(p_alice) 后未授权');
backfill._internals._reset();
// reset 把授权也清了；这里直接走"从未授权"路径
const n1 = backfill.exportBatch({ readEntries: () => fakeEntries('p_alice') });
ok(n1 === 0, '未授权 pid 的记录导出 0 条（实际：' + n1 + '）');
ok(!fs.existsSync(EXPORT), '零流出时不写 staging 文件');

// ===========================================================================
console.log('\n== 3) 授权后导出：去标识化 + 白名单字段 ==');
backfill._internals._reset();
ok(backfill.grant('p_alice') === true, 'grant(p_alice) 成功');
const entries = [
  ...fakeEntries('p_alice', 'move_east'),
  ...fakeEntries('p_bob', 'gather_berry')       // bob 未授权，应被过滤
];
const n2 = backfill.exportBatch({ readEntries: () => entries });
ok(n2 === 1, '只导出已授权的 alice 1 条（实际：' + n2 + '；bob 未授权被滤掉）');
ok(fs.existsSync(EXPORT), 'staging 文件已写出');
const outObj = JSON.parse(fs.readFileSync(EXPORT, 'utf8'));
ok(outObj.version === 1 && Array.isArray(outObj.records) && outObj.count === outObj.records.length,
  'staging 结构 {version:1, count, records:[...]}');
const outText = JSON.stringify(outObj);
const records = outObj.records;
ok(records.length === 1, '导出记录 1 条（bob 未授权被滤掉）');
const rec = records[0];

// 3a. 原始 pid 不出现
ok(!('pid' in rec), '导出记录不含原始 pid 字段');
ok(!outText.includes('p_alice'), '导出文件全文不含原始 pid 字符串 "p_alice"');
ok(typeof rec.pseudo === 'string' && rec.pseudo.length >= 16,
  '替换为稳定 pseudo 假名：' + rec.pseudo);

// 3b. ts 砍到日桶
ok(!('ts' in rec), '精确 ts 字段不导出');
ok(typeof rec.day === 'number', '导出 day 日桶字段');
const day = new Date(rec.day);
ok(day.getHours() === 0 && day.getMinutes() === 0 && day.getSeconds() === 0,
  'day 对齐到本地零点（' + day.toISOString() + '）');

// 3c. 白名单字段在位
ok(rec.action === 'move_east' && rec.ok === true && rec.subject === 'berry',
  '动作/成败/subject 白名单字段保留');
ok(rec.ctx && rec.ctx.region === 'river_valley' && rec.ctx.nearby
  && rec.ctx.nearby.berry === true && rec.ctx.vitals
  && rec.ctx.vitals.hunger === 40, 'ctx 情境指纹白名单子键保留');

// 3d. 隐私黑名单双保险：导出全文不含原文键
let leak = null;
for (const bad of backfill.FORBIDDEN_KEYS) {
  if (outText.includes('"' + bad + '"')) { leak = bad; break; }
}
ok(!leak, '导出全文不含隐私黑名单键（rawCmd/text/message/args/...）', leak);

// 3e. salt 不随导出离开服务器（consent 文件里有 salt，export 里不该有）
const consentObj = JSON.parse(fs.readFileSync(CONSENT, 'utf8'));
ok(typeof consentObj.salt === 'string' && consentObj.salt.length >= 16,
  'consent 登记里有部署侧 salt（' + consentObj.salt.slice(0, 6) + '…）');
ok(!outText.includes(consentObj.salt), 'salt 不随导出文件离开服务器');

// 3f. 同一 pid 两次导出 pseudo 一致（稳定假名，训练侧可串序列）
const pseudo1 = rec.pseudo;
backfill.exportBatch({ readEntries: () => fakeEntries('p_alice', 'hunt') });
const rec2 = JSON.parse(fs.readFileSync(EXPORT, 'utf8')).records[0];
ok(rec2.pseudo === pseudo1, '同一部署同一 pid 两次导出 pseudo 一致（' + pseudo1 + '）');

// ===========================================================================
console.log('\n== 4) 撤销授权：该 pid 后续不再流出 ==');
backfill.revoke('p_alice');
const n3 = backfill.exportBatch({ readEntries: () => fakeEntries('p_alice', 'move_east') });
ok(n3 === 0, 'revoke 后再导出，该 pid 记录 0 条（实际：' + n3 + '）');

// ===========================================================================
console.log('\n== 5) 服务器不跑游戏 tick：模块源码静态扫描 ==');
const src = fs.readFileSync(path.join(__dirname, '..', 'data-backfill.js'), 'utf8');
ok(!/setInterval\s*\(/.test(src), '源码不含 setInterval（不挂周期定时器）');
ok(!/setTimeout\s*\(/.test(src), '源码不含 setTimeout（不挂延迟任务）');
// 注意：文件头注释里出现 "tickDispatcher" 字样是说明文字，不算调用；只断言没有真实 require / 调用
ok(!/require\(['"][^'"]*tickDispatcher['"]\)/.test(src) && !/tickDispatcher\s*[\.\(]/.test(src),
  '源码不 require / 调用 tickDispatcher（文件头注释提及不算）');
ok(!/require\(['"]\.\/world['"]\)|require\(['"]\.\/worldTick['"]\)/.test(src),
  '源码不依赖 world / worldTick（导出是离线旁路，不跑游戏态）');

// ===========================================================================
console.log('\n== 6) 在线/离线隔离：导出只读 behavior-log，不改写它 ==');
// 用注入式 readEntries 模拟 behavior-log；校验本模块不反向写 behavior-log 文件
backfill._internals._reset();
backfill.grant('p_carol');
const blLike = [
  { ts: Date.now(), pid: 'p_carol', action: 'test', ok: true,
    ctx: { region: 'x', season: 'x', timeOfDay: 'day',
      nearby: { berry: false, herd: false, spring: false, fire: false },
      vitals: { hunger: 0, thirst: 0, fatigue: 0, health: 0 } } }
];
const before = JSON.stringify(blLike);
backfill.exportBatch({ readEntries: () => blLike });
ok(JSON.stringify(blLike) === before, '传入的 behavior-log 条目数组未被导出过程改写');

console.log(fails === 0 ? '\nDATA COMPLIANCE OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
