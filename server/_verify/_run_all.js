'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const dir = __dirname;
const node = process.execPath;
const files = fs.readdirSync(dir).filter(f => f.startsWith('_verify_') && f.endsWith('.js')).sort();
let fail = 0;
for (const f of files) {
  const r = spawnSync(node, [path.join(dir, f)], { encoding: 'utf8' });
  const ok = r.status === 0 && !/FAIL/.test(r.stdout + r.stderr);
  if (!ok) fail++;
  const line = (r.stdout.split('\n').pop() || '').trim() || (r.stderr.split('\n').pop() || '').trim();
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${f}  ::  ${line}`);
}
const playersDir = path.join(__dirname, '..', '..', '.data', 'world', 'players');
const pc = fs.existsSync(playersDir) ? fs.readdirSync(playersDir).filter(f => fs.statSync(path.join(playersDir, f)).isFile()).length : 0;
console.log(`\nreal .data/world/players files = ${pc}`);
console.log(fail ? `\nSUITE: ${fail} FAILED ❌` : '\nSUITE: ALL PASS ✅');
process.exit(fail ? 1 : 0);
