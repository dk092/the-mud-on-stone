'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_injection_guard.js —— world.js 切分「注入清单」的静态守卫
//
// 【为什么要有这条】
//   world.js 切分的做法是：新模块导出工厂 createXxx(deps)，把依赖**注入**进来
//   （而不是 require world —— 那会成环）。代价是：world.js 里改一个函数名/常量名，
//   必须同步改**每一个**引用它的切分模块的注入清单。
//   ⚠️ 漏改**不报编译错**——JS 是 undefined 解引用，运行时才炸，而且往往炸在冷路径上。
//   ⇒ 这条守卫把"注入漂移"变成**立刻红**，而不是等线上炸。
//
// 【它钉住什么】对每个 server/worldXxx.js：
//   ① 解构清单里的每个名字，在 world.js 里确实有**顶层声明**（function / const / let）；
//   ② world.js 的调用点确实**传了**这些名字（防止"声明了但漏传"）；
//   ③ 它**不 require('./world')**（防止有人图省事引回来 ⇒ 循环依赖）。
//
// 【纪律】扫源码必须先剥注释再匹配语法（裸 indexOf 一定命中注释 ⇒ 断言真假颠倒）。
//   见 .workbuddy/memory/ENGINEERING-NOTES.md「静态断言扫源码」条。

const fs = require('fs');
const path = require('path');
const SERVER = path.join(__dirname, '..');
const WORLD_PATH = path.join(SERVER, 'world.js');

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

const worldRaw = fs.readFileSync(WORLD_PATH, 'utf8');
const worldClean = stripComments(worldRaw);

// world.js 的顶层声明名（行首锚定，避免命中缩进代码与注释）
// 覆盖三种形态：
//   ① function foo(...)            → 函数声明（提升，可早于注入点注入）
//   ② const foo = ...              → 普通常量
//   ③ const {\n  a, b,\n} = ...    → **多行解构**（切分模块的返回值就长这样，见 5833 行的 worldHide）
//      不认 ③ ⇒ 把 worldHide 产出的 ensurePileHere 再注入给下一个模块时会被误判成"未声明"。
const top = new Set();
{
  const wl = worldClean.split('\n');
  let depth = 0, buf = '';
  for (const line of wl) {
    if (depth > 0) {
      for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth--; }
      buf += ' ' + line;
      if (depth <= 0) {
        for (const m of buf.matchAll(/[A-Za-z_$][\w$]*/g)) top.add(m[0]);
        depth = 0; buf = '';
      }
      continue;
    }
    let m = /^function ([A-Za-z_$][\w$]*)/.exec(line);
    if (m) { top.add(m[1]); continue; }
    m = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(line);
    if (m) { top.add(m[1]); continue; }
    // ③ 开头：const {  —— 逐字符数括号，直到配平（解构里不会再嵌套 { 以外的东西为声明名）
    m = /^(?:const|let)\s*\{/.exec(line);
    if (m) {
      for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth--; }
      buf = line;
      if (depth <= 0) { for (const x of buf.matchAll(/[A-Za-z_$][\w$]*/g)) top.add(x[0]); depth = 0; buf = ''; }
    }
  }
}

// 自动发现切分模块：server/worldXxx.js（不含 world.js 本身）
const mods = fs.readdirSync(SERVER).filter(f => /^world[A-Z].*\.js$/.test(f)).sort();

console.log('== 0. 发现切分模块 ==');
ok('至少发现 1 个 worldXxx 切分模块', mods.length >= 1, 'found=' + mods.length);
console.log('     ' + mods.join(', '));

for (const mod of mods) {
  const raw = fs.readFileSync(path.join(SERVER, mod), 'utf8');
  const src = stripComments(raw);
  const base = mod.replace(/\.js$/, '');
  console.log('== ' + mod + ' ==');

  // ③ 不 require world（防成环）——这条最要紧，先钉
  ok(mod + ' 不 require("./world")（防循环依赖）',
     !/require\(\s*['"]\.\/world['"]\s*\)/.test(src));

  // ① 解构清单 vs world.js 顶层声明
  const dm = /const\s*\{([\s\S]*?)\}\s*=\s*deps\s*;/.exec(src);
  ok(mod + ' 有 deps 解构清单', !!dm);
  if (!dm) continue;
  const deps = dm[1].split(',').map(s => s.trim()).filter(Boolean);
  ok(mod + ' 解构出至少 1 个依赖', deps.length > 0, 'n=' + deps.length);

  const missing = deps.filter(d => !top.has(d));
  ok(mod + ' 的依赖在 world.js 都有顶层声明', missing.length === 0,
     missing.length ? 'world.js 里找不到：' + missing.join('、') : deps.length + ' 项全在');

  // ② 调用点是否真的传了
  const cm = new RegExp("require\\(\\s*['\"]\\./" + base + "['\"]\\s*\\)\\s*\\(\\s*\\{([\\s\\S]*?)\\}\\s*\\)")
    .exec(worldClean);
  ok(mod + ' 在 world.js 有调用点', !!cm);
  if (cm) {
    const passed = new Set(cm[1].split(',').map(s => s.trim()).filter(Boolean));
    const notPassed = deps.filter(d => !passed.has(d));
    ok(mod + ' 的依赖都被 world.js 真的传入', notPassed.length === 0,
       notPassed.length ? '漏传：' + notPassed.join('、') : deps.length + ' 项全传');
  }
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
