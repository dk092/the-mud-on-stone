'use strict';
// _verify_physics_rule.js —— 「物理世界规矩」静态防线（docs/13《物理世界规矩-铁律与匹配清单》）
// ----------------------------------------------------------------------
// 铁律 R1/R5：**影响物理世界的动作，计算必须来自 physics.js / lut.js，或就地署名 `// physics-ok: 理由`**。
// 禁止在业务代码里自造魔法数值（凭空写死 伤害 50 / 强度 0.8 / 动能 2e5 之类）。
//
// 【扫描对象】影响物理世界的模块（相对 server/）：commands/ + construction.js + fauna.js +
//   smoke.js + trap_trigger.js + world.js + haul.js + transport.js。
// 【判据】在**强物理结果词**语境（伤害/damage、动能/动量、速度/speed、热量/温度、
//   穿透、射程、滞空、滚程、衰减、功率、冲击、能量、strength 强度）里出现**数字赋值**时：
//   · 该行直接调用 `physics.` / `lut.lookup` / `lut.register` → 放行（物理来源可见）；
//   · 该行或紧邻上方 3 行内带 `// physics-ok: 理由` → 放行（就地署名）；
//   · 都不满足 → 报「未署名的物理魔法数字」。
// 【边界】只测**代码部分**（剥去行尾 `//` 注释与注释行），避免"注释里的 weight/力/强度"误触发。
//   工时/时长/durationMs 暂不算物理结果词（游戏进度参数；物理化见清单 M2），不在此报。
// 【逃生口】`physics-ok:` 与 `digit-ok:` 同机制：就地署名、diff 显形、禁止集中白名单。
// ============================================================================
const fs = require('fs');
const path = require('path');

const PHYS_MODULES = [
  'commands', 'construction.js', 'fauna.js', 'smoke.js',
  'trap_trigger.js', 'world.js', 'haul.js', 'transport.js',
];
// 强物理结果词（几乎只在物理语境出现）——中文 + 英文；刻意不含"力/质量/weight/耗体力"等宽词
const PHYS_WORDS = /伤害|damage|动能|动量|速度|speed|热量|温度|穿透|射程|滞空|滚程|衰减|功率|冲击|能量|energy|strength|强度/;
const DIGIT = /[0-9]/;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '\n        ' + extra : '')); }
}
console.log('== _verify_physics_rule ==');

const serverDir = path.join(__dirname, '..');
const hits = [];
const allowed = [];
const files = [];
for (const rel of PHYS_MODULES) {
  const abs = path.join(serverDir, rel);
  if (!fs.existsSync(abs)) continue;
  if (fs.statSync(abs).isDirectory()) {
    for (const f of fs.readdirSync(abs)) if (f.endsWith('.js')) files.push(path.join(abs, f));
  } else files.push(abs);
}
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const srcLines = src.split('\n');
  for (let i = 0; i < srcLines.length; i++) {
    const raw = srcLines[i];
    const t = raw.trim();
    if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue; // 注释/空行
    const code = raw.split('//')[0]; // 剥去行尾注释
    if (!/伤害|damage|动能|动量|速度|speed|热量|温度|穿透|射程|滞空|滚程|衰减|功率|冲击|能量|strength|强度/.test(code)) continue;
    if (!DIGIT.test(code)) continue;
    if (!/[=:]\s*-?\d/.test(code)) continue; // 只报赋值形态（name: 数 / name = 数 / x ? a : b）
    const entry = `${path.basename(file)}:${i + 1}  ${code.trim().replace(/\s+/g, ' ').slice(0, 60)}`;
    if (/physics\./.test(code) || /lut\.lookup/.test(code) || /lut\.register/.test(code)) { allowed.push(entry + '  [经 physics/lut]'); continue; }
    const near = srcLines.slice(Math.max(0, i - 3), i + 1).join('\n');
    if (/physics-ok/.test(near)) { allowed.push(entry + '  [physics-ok]'); continue; }
    hits.push(entry);
  }
}

ok('扫描覆盖 ≥8 个影响物理世界的模块', files.length >= 8, 'files=' + files.length);
ok('物理魔法数字零未署名（无 physics 来源、无 physics-ok 者）', hits.length === 0, hits.join('\n        | '));
console.log(`     放行 ${allowed.length} 条（` + '`physics-ok:` / 经 physics/lut）：');
for (const a of allowed) console.log('        · ' + a);
console.log(`\n== _verify_physics_rule: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
