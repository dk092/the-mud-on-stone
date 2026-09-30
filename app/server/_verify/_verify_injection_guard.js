'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_injection_guard.js —— 「大文件切分」注入清单的静态守卫
//
// 【为什么要有这条】
//   切分的做法是：新模块导出工厂 createXxx(deps)，把依赖**注入**进来
//   （而不是 require 回主文件 —— 那会成环）。代价是：主文件里改一个函数名/常量名，
//   必须同步改**每一个**引用它的切分模块的注入清单。
//   ⚠️ 漏改**不报编译错**——JS 是 undefined 解引用，运行时才炸，而且往往炸在冷路径上。
//   ⇒ 这条守卫把"注入漂移"变成**立刻红**，而不是等线上炸。
//
// 【它钉住什么】对每个分片模块（worldXxx.js / faunaXxx.js …）：
//   ① 解构清单里的每个名字，在主文件里确实有**顶层声明**（function / const / let / 多行解构）；
//   ② 主文件的调用点确实**传了**这些名字（防止"声明了但漏传"）；
//   ③ 它**不 require 主文件**（防止有人图省事引回来 ⇒ 循环依赖）。
//
// 【新增主文件只需改一处】往 PAIRS 里加一对 { base, re } 即可，断言逻辑不用动。
//
// 【纪律】扫源码必须先剥注释再匹配语法（裸 indexOf 一定命中注释 ⇒ 断言真假颠倒）。
//   见 .workbuddy/memory/ENGINEERING-NOTES.md「静态断言扫源码」条。

const fs = require('fs');
const path = require('path');
const SERVER = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

/** 逐字符状态机剥注释（认 // /* *\/ 与三种字符串），保留换行以维持行首锚点 */
function stripComments(src) {
  let out = '', i = 0;
  const n = src.length;
  let inStr = null, inBlock = false, inLine = false;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (inLine) { if (c === '\n') { inLine = false; out += c; } i++; continue; }
    if (inBlock) { if (c === '*' && d === '/') { inBlock = false; i += 2; continue; } i++; continue; }
    if (inStr) {
      out += c;
      if (c === '\\') { out += d; i += 2; continue; }
      if (c === inStr) inStr = null;
      i++; continue;
    }
    if (c === '/' && d === '/') { inLine = true; i += 2; continue; }
    if (c === '/' && d === '*') { inBlock = true; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; out += c; i++; continue; }
    out += c; i++;
  }
  return out;
}

/**
 * 收集一份源码里的所有顶层声明名。覆盖三种形态：
 *   ① function foo(...)           → 函数声明（提升，可早于注入点注入）
 *   ② const foo = ...             → 普通常量
 *   ③ const {\n  a, b,\n} = ...   → **多行解构**（切分模块的返回值就长这样）
 *      不认 ③ ⇒ 把上一个分片产出的名字再注入给下一个分片时会被误判成"未声明"。
 */
function collectTopDecls(cleanSrc) {
  const top = new Set();
  const lines = cleanSrc.split('\n');
  let depth = 0, buf = '';
  const harvest = () => {
    for (const m of buf.matchAll(/[A-Za-z_$][\w$]*/g)) top.add(m[0]);
    depth = 0; buf = '';
  };
  for (const line of lines) {
    if (depth > 0) {
      for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth--; }
      buf += ' ' + line;
      if (depth <= 0) harvest();
      continue;
    }
    let m = /^function ([A-Za-z_$][\w$]*)/.exec(line);
    if (m) { top.add(m[1]); continue; }
    m = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(line);
    if (m) { top.add(m[1]); continue; }
    if (/^(?:const|let)\s*\{/.test(line)) {
      for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth--; }
      buf = line;
      if (depth <= 0) harvest();
    }
  }
  return top;
}

// 主文件 → 它的分片命名规则
const PAIRS = [
  { base: 'world.js', re: /^world[A-Z].*\.js$/ },
  { base: 'fauna.js', re: /^fauna[A-Z].*\.js$/ },
];

console.log('== 0. 发现切分模块 ==');

let anyMod = 0;
for (const { base, re } of PAIRS) {
  const basePath = path.join(SERVER, base);
  if (!fs.existsSync(basePath)) { console.log('  (跳过) ' + base + ' 不存在'); continue; }
  const baseClean = stripComments(fs.readFileSync(basePath, 'utf8'));
  const top = collectTopDecls(baseClean);

  const mods = fs.readdirSync(SERVER).filter(f => re.test(f)).sort();
  console.log('== ' + base + ' → 分片 ' + mods.length + ' 个 ==');
  if (mods.length) console.log('     ' + mods.join(', '));
  anyMod += mods.length;

  for (const mod of mods) {
    const raw = fs.readFileSync(path.join(SERVER, mod), 'utf8');
    const src = stripComments(raw);
    const mbase = mod.replace(/\.js$/, '');
    console.log('-- ' + mod + ' --');

    // ③ 不 require 主文件（防成环）——这条最要紧，先钉
    ok(mod + ' 不 require("./' + base.replace(/\.js$/, '') + '")（防循环依赖）',
       !new RegExp("require\\(\\s*['\"]\\./" + base.replace(/\.js$/, '') + "['\"]\\s*\\)").test(src));

    // ① 解构清单 vs 主文件顶层声明
    const dm = /const\s*\{([\s\S]*?)\}\s*=\s*deps\s*;/.exec(src);
    ok(mod + ' 有 deps 解构清单', !!dm);
    if (!dm) continue;
    const deps = dm[1].split(',').map(s => s.trim()).filter(Boolean);
    ok(mod + ' 解构出至少 1 个依赖', deps.length > 0, 'n=' + deps.length);

    const missing = deps.filter(d => !top.has(d));
    ok(mod + ' 的依赖在 ' + base + ' 都有顶层声明', missing.length === 0,
       missing.length ? base + ' 里找不到：' + missing.join('、') : deps.length + ' 项全在');

    // ② 调用点是否真的传了
    const cm = new RegExp("require\\(\\s*['\"]\\./" + mbase + "['\"]\\s*\\)\\s*\\(\\s*\\{([\\s\\S]*?)\\}\\s*\\)")
      .exec(baseClean);
    ok(mod + ' 在 ' + base + ' 有调用点', !!cm);
    if (cm) {
      const passed = new Set(cm[1].split(',').map(s => s.trim()).filter(Boolean));
      const notPassed = deps.filter(d => !passed.has(d));
      ok(mod + ' 的依赖都被 ' + base + ' 真的传入', notPassed.length === 0,
         notPassed.length ? '漏传：' + notPassed.join('、') : deps.length + ' 项全传');
    }
  }
}

ok('至少发现 1 个切分模块', anyMod >= 1, 'found=' + anyMod);

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
