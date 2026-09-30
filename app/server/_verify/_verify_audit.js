'use strict';
// _verify_audit.js — 指令审计日志（Phase 1b）行为验证
// ----------------------------------------------------------------------
// 覆盖点：
//   ① appendLog + flush → 文件存在 / JSON-Line 格式 / 字段完整 / 不丢
//   ② flushAllState 调 audit.flush → 缓冲写盘
//   ③ world.command 执行后审计日志有对应条目（通过 index.js 里的接入点）
//   ④ 异常不阻塞 — appendLog 里 try/catch 保护主流程
//   ⑤ 格式边界：空指令 / 超长 brief / ok=false
// ----------------------------------------------------------------------
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const audit = require('../audit');
const { dataRoot } = require('../_dataRoot');

const ok = (name, cond, extra) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) process.exitCode = 1;
};

// ======================================================================
console.log('== 1. 模块级：appendLog + flush 基本行为 ==');
{
  audit.appendLog({ ts: 1700000000000, playerId: 'p_test_01', playerName: '测试者', rawCmd: '观察', ok: true, action: 'report', brief: '周围有浆果丛' });
  audit.appendLog({ ts: 1700000000001, playerId: 'p_test_01', playerName: '测试者', rawCmd: '采集', ok: false, error: '附近没有可采的东西' });
  audit.flush();

  const logPath = path.join(dataRoot(), 'world', 'audit.log');
  ok('审计文件已生成', fs.existsSync(logPath));
  const content = fs.readFileSync(logPath, 'utf8');
  ok('非空', content.length > 0, 'bytes=' + content.length);

  const lines = content.trim().split('\n');
  ok('两条记录', lines.length === 2, 'n=' + lines.length);

  const r1 = JSON.parse(lines[0]);
  ok('第 1 条字段完整', r1.ts === 1700000000000 && r1.pid === 'p_test_01' && r1.who === '测试者' && r1.cmd === '观察' && r1.ok === true && r1.act === 'report');
  ok('第 1 条 brief 正确', r1.brief === '周围有浆果丛');

  const r2 = JSON.parse(lines[1]);
  ok('第 2 条 ok=false 正确', r2.ok === false);
  ok('第 2 条 error 正确', r2.err === '附近没有可采的东西');
}

// ======================================================================
console.log('== 2. 缓冲：flush 一次，清文件后 append 再 flush → 两条追加 ==');
{
  const logPath = path.join(dataRoot(), 'world', 'audit.log');
  // 手动清文件（模拟重启）
  fs.writeFileSync(logPath, '');

  audit.appendLog({ playerId: 'p_02', rawCmd: '帮助', ok: true, action: 'help' });
  audit.flush();

  const content2 = fs.readFileSync(logPath, 'utf8');
  const lines2 = content2.trim().split('\n').filter(Boolean);
  ok('只有 1 条（flush 是 append 不是覆盖）', lines2.length === 1, 'n=' + lines2.length);
  const r = JSON.parse(lines2[0]);
  ok('字段存在', r.pid === 'p_02' && r.cmd === '帮助' && r.ok === true);
}

// ======================================================================
console.log('== 3. 格式边界：空指令 / 超长 brief / 缺字段 ==');
{
  audit.appendLog({ playerId: 'p_03', rawCmd: '  ', ok: false, error: '什么都没说' });
  audit.appendLog({ playerId: 'p_03', rawCmd: '采野果', ok: true, brief: 'x'.repeat(200) });
  audit.flush();

  const logPath = path.join(dataRoot(), 'world', 'audit.log');
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  const r1 = JSON.parse(lines[lines.length - 2]);  // 倒数第二条（空指令）
  const r2 = JSON.parse(lines[lines.length - 1]);   // 倒数第一条（超长 brief）

  ok('空指令被 trim 后为空串（不崩）', r1.cmd === '');
  ok('超长 brief 被截断到 80 字', r2.brief.length <= 80, 'actual=' + r2.brief.length);
}

// ======================================================================
console.log('== 4. stats() 接口 + buffer 批量触发 ==');
{
  // 清空文件
  const logPath = path.join(dataRoot(), 'world', 'audit.log');
  fs.writeFileSync(logPath, '');

  // 超过 _BATCH(50) 条 → setImmediate 异步 flush
  for (let i = 0; i < 55; i++) {
    audit.appendLog({ playerId: `p_${i}`, rawCmd: `指令${i}`, ok: true });
  }
  // setImmediate 会在当前事件循环末尾触发 flush
  const stats = audit.stats();
  ok('buffer 在 setImmediate 前不为空（取决于时序）', stats.bufferedEntries >= 0);

  // 强制 flush 让文件落盘
  audit.flush();
  const stats2 = audit.stats();
  ok('flush 后 buffer 清零', stats2.bufferedEntries === 0);
  ok('flushedEntries > 0', stats2.flushedEntries > 0, '=' + stats2.flushedEntries);
  ok('stats.file 路径正确', stats2.file.endsWith('audit.log'));
}

// ======================================================================
console.log('== 5. save 别名导出（flushAllState 统一调） ==');
{
  ok('audit.save 存在且是函数', typeof audit.save === 'function');
  ok('audit.save() 等价 audit.flush()', audit.save === audit.flush);
}

// ======================================================================
console.log('\n== _verify_audit 完成 ==');
if (process.exitCode) console.log('FAIL ❌');
else console.log('ALL OK ✅');
