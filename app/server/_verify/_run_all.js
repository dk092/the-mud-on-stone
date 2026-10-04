'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const dir = __dirname;
const clientDir = path.join(dir, '..', '..', 'client');
const node = process.execPath;
// 服务端 `server/_verify/_verify_*.js` + **前端** `client/_verify_*.js`（v0.7.16：前端契约零测试是审计点名的坑，
//   之前只有 `client/_verify_keys.js` 孤零零待在 client/ 下，没人跑它 ⇒ 一并纳进来）
const files = [
  ...fs.readdirSync(dir).filter(f => f.startsWith('_verify_') && f.endsWith('.js')).sort()
    .map(f => ({ dir, f })),
  ...(fs.existsSync(clientDir)
    ? fs.readdirSync(clientDir).filter(f => f.startsWith('_verify_') && f.endsWith('.js')).sort()
      .map(f => ({ dir: clientDir, f }))
    : [])
];
let fail = 0;
for (const { dir: d, f } of files) {
  const r = spawnSync(node, [path.join(d, f)], { encoding: 'utf8' });
  // P0 加固（分诊暴露）：原来只匹配大写 FAIL——小写 "fail" / "✗" 会漏判，但也不能简单 i 匹配
  //   （大量脚本末行是 "N passed, 0 failed"，failed 统计词会误伤）。统一失败标记 = "✗ FAIL" 与 "FAILED"。
  const outText = (r.stdout || '') + '\n' + (r.stderr || '');
  const ok = r.status === 0 && !/✗ FAIL|FAILED/.test(outText);
  if (!ok) fail++;
  const lines = outText.split('\n').filter(s => s.trim());
  const line = (lines.pop() || '').trim();
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${f}  ::  ${line}`);
}
const playersDir = path.join(require('../_dataRoot').dataRoot(), 'world', 'players');
const pc = fs.existsSync(playersDir) ? fs.readdirSync(playersDir).filter(f => fs.statSync(path.join(playersDir, f)).isFile()).length : 0;
console.log(`\nreal ${playersDir} = ${pc}`);
console.log(fail ? `\nSUITE: ${fail} FAILED ❌` : '\nSUITE: ALL PASS ✅');
process.exit(fail ? 1 : 0);
