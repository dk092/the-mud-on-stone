'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const fs = require('fs');
const os = require('os');
const path = require('path');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

// _verify_copy_style.js —— 「文案风格体检」（BE-8 验收固化 · 对应 docs/47 §五 检查清单 #1~#2）
// ----------------------------------------------------------------------
// 【背景】BE-8「文案文学化第一批 21 条」做完后，验收口径一度依赖人工 grep。
//   但 _verify_digit_leak.js 的源码静态层只抓「写死的字面数字」，对运行期
//   ${} 算出来的数字有盲区（其 §1 出口体检兜一部分、但只覆盖特定指令路径）；
//   更关键的是：机械词（面板/用法/提示/building/paused/trapState）这一条
//   完全没有脚本守门——docs/47 §五 检查清单 #2 列了，但靠人眼。
//   本脚本把这条固化下来，让「文学化」成果可被 CI 守住、不再回潮。
//
// 【两层】
//   ① 机械词扫描（主）：docs/47 §五 #2 列的 6 个内部概念词，凡出现在
//     「含汉字的玩家文案字面量」里即命中。本项目玩家文案全中文，
//     “含汉字” 当下限可过滤键名/id/版本号/英文注释等结构性字符串。
//       · 中文词（面板/用法/提示）：子串命中即记；
//       · 英文词（building/paused/trapState）：词边界命中即记（避免误伤无关串）。
//   ② 运行期模板数字（补 digit_leak 盲区）：扫模板串里的 ${…} 插值，
//      若插值表达式本身就是纯数字字面量或纯数字表达式（如 危急度 ${3} 级、
//      还差 ${2} 根），静态层也能抓到——这类 digit_leak 的 flattenLiterals 会丢。
//      注：${pct} 这类“变量算出来的数字”静态不可达，仍由 digit_leak 出口体检兜底。
//
// 【逃生口：// mech-ok: 理由】命中字面量的起始行或其上方 3 行内带此注释即放行。
//   ⛔ 与 digit-ok 同样：白名单只能就地署名、不建集中表，改动会显形在 diff 里。

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

const CJK = /[一-鿿]/;
// 中文词：子串命中
const CJK_WORDS = ['面板', '用法', '提示'];
// 英文词：词边界命中（大小写不敏感）
const ENGLISH_WORDS = ['building', 'paused', 'trapState'];
function hasEnglishWord(text) {
  for (const w of ENGLISH_WORDS) {
    if (new RegExp('\\b' + w + '\\b', 'i').test(text)) return w;
  }
  return null;
}

/**
 * 逐字符扫出字符串字面量（单/双引号/模板串），跳过注释与正则字面量。
 * 与 _verify_digit_leak.js 同源，正确性已在该脚本验证过。
 */
function stringLiterals(src) {
  const out = [];
  let i = 0, line = 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') { line++; i++; continue; }
    if (ch === '\\') { i += 2; continue; }
    if (ch === '/' && src[i + 1] !== '/' && src[i + 1] !== '*' && isRegexStart(src, i)) {
      let j = i + 1, inCls = false;
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '\n') { line++; j++; continue; }
        if (c === '[') inCls = true;
        else if (c === ']') inCls = false;
        else if (c === '/' && !inCls) break;
        j++;
      }
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      i = j + 1; continue;
    }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch, startLine = line;
      let j = i + 1, body = '';
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') { body += src[j + 1] || ''; j += 2; continue; }
        if (c === quote) break;
        if (c === '\n') line++;
        body += c; j++;
      }
      out.push({ body, startLine });
      i = j + 1; continue;
    }
    i++;
  }
  return out;
}

/** ${…} 里的表达式代码丢、嵌套字符串字面量递归摊进来（与 digit_leak 同口径） */
function flattenLiterals(body) {
  let out = '', i = 0;
  while (i < body.length) {
    if (body[i] === '$' && body[i + 1] === '{') {
      let depth = 1; i += 2;
      const start = i;
      while (i < body.length && depth > 0) {
        if (body[i] === '{') depth++;
        else if (body[i] === '}') depth--;
        i++;
      }
      const expr = body.slice(start, i - 1);
      let k = 0;
      while (k < expr.length) {
        const q = expr[k];
        if (q === "'" || q === '"' || q === '`') {
          let j = k + 1, sub = '';
          while (j < expr.length && expr[j] !== q) { sub += expr[j]; j++; }
          out += flattenLiterals(sub);
          k = j + 1; continue;
        }
        k++;
      }
      continue;
    }
    out += body[i]; i++;
  }
  return out;
}

/** 提取模板串里 ${…} 的表达式体（不去嵌套字面量），用于「纯数字插值」检查 */
function templateExprs(body) {
  const exprs = [];
  let i = 0;
  while (i < body.length) {
    if (body[i] === '$' && body[i + 1] === '{') {
      let depth = 1; i += 2;
      const start = i;
      while (i < body.length && depth > 0) {
        if (body[i] === '{') depth++;
        else if (body[i] === '}') depth--;
        i++;
      }
      exprs.push(body.slice(start, i - 1));
      continue;
    }
    i++;
  }
  return exprs;
}

/** 表达式体是否「纯数字字面量或纯数字表达式」（如 3 / n+1 / 2*3）——这类可被静态抓到 */
function isNumericExpr(expr) {
  const s = expr.replace(/'[^']*'|"[^"]*"/g, ''); // 先去掉里面的字符串
  return /^[0-9]/.test(s) || (/[0-9]/.test(s) && /^[\s0-9+\-*/%.()]+$/.test(s));
}

function linesOf(src) { return src.split('\n'); }

// 目标文件范围与 digit_leak 对齐：server 顶层 + commands/ + neuron/
const serverDir = path.join(__dirname, '..');
const targets = [];
for (const f of fs.readdirSync(serverDir)) {
  if (f.endsWith('.js')) targets.push(path.join(serverDir, f));
}
for (const d of ['commands', 'neuron']) {
  const dir = path.join(serverDir, d);
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.js')) targets.push(path.join(serverDir, f));
  }
}

console.log('== 1. 机械词扫描：含汉字的玩家文案里不得出现内部概念词 ==');
{
  const mechHits = [];
  const mechAllowed = [];
  for (const file of targets) {
    let src;
    try { src = fs.readFileSync(file, 'utf8'); }
    catch (e) { continue; } // 跳过读不开的条目（临时文件/断链，如某测试运行期创建的 conflict.js）
    const srcLines = linesOf(src);
    for (const lit of stringLiterals(src)) {
      const text = flattenLiterals(lit.body);
      if (!CJK.test(text)) continue;          // 玩家文案下限：含汉字
      let word = null;
      for (const w of CJK_WORDS) if (text.includes(w)) { word = w; break; }
      if (!word) { const e = hasEnglishWord(text); if (e) word = e; }
      if (!word) continue;
      const lineText = srcLines[lit.startLine - 1] || '';
      const near = srcLines.slice(Math.max(0, lit.startLine - 4), lit.startLine).join('\n');
      const entry = path.basename(file) + ':' + lit.startLine + ' [' + word + '] ' + lit.body.replace(/\s+/g, ' ').slice(0, 72);
      if (/mech-ok/.test(lineText) || /mech-ok/.test(near)) mechAllowed.push(entry);
      else mechHits.push(entry);
    }
  }
  ok('扫到的文件数合理（> 30，确认没扫空）', targets.length > 30, 'files=' + targets.length);
  ok('含汉字的玩家文案里没有机械词', mechHits.length === 0, mechHits.join('\n        | '));
  console.log('     已就地署名放行 ' + mechAllowed.length + ' 条（注释 // mech-ok:）：');
  for (const a of mechAllowed) console.log('        · ' + a);
}

console.log('== 2. 运行期模板数字：模板串里不得出现纯数字插值（补 digit_leak 盲区） ==');
{
  const numHits = [];
  const numAllowed = [];
  for (const file of targets) {
    let src;
    try { src = fs.readFileSync(file, 'utf8'); }
    catch (e) { continue; } // 跳过读不开的条目（临时文件/断链，如某测试运行期创建的 conflict.js）
    const srcLines = linesOf(src);
    for (const lit of stringLiterals(src)) {
      if (lit.body[0] !== '`' && !lit.body.includes('${')) continue; // 只关心模板串
      const text = flattenLiterals(lit.body);
      if (!CJK.test(text)) continue;           // 玩家文案下限：含汉字
      let flagged = false;
      for (const ex of templateExprs(lit.body)) {
        if (isNumericExpr(ex)) { flagged = true; break; }
      }
      if (!flagged) continue;
      const lineText = srcLines[lit.startLine - 1] || '';
      const near = srcLines.slice(Math.max(0, lit.startLine - 4), lit.startLine).join('\n');
      const entry = path.basename(file) + ':' + lit.startLine + ' ' + lit.body.replace(/\s+/g, ' ').slice(0, 72);
      if (/mech-ok/.test(lineText) || /mech-ok/.test(near)) numAllowed.push(entry);
      else numHits.push(entry);
    }
  }
  ok('模板串玩家文案里没有纯数字插值', numHits.length === 0, numHits.join('\n        | '));
  console.log('     已就地署名放行 ' + numAllowed.length + ' 条（注释 // mech-ok:）：');
  for (const a of numAllowed) console.log('        · ' + a);
}

console.log('\n== _verify_copy_style: ' + pass + ' passed, ' + fail + ' failed ==');
process.exit(fail ? 1 : 0);

/** 判断 src[i] 的 '/' 是否开启正则字面量（启发式，与 digit_leak 同源） */
function isRegexStart(src, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(src[k])) k--;
  if (k < 0) return true;
  const prev = src[k];
  if (/[A-Za-z0-9_$\])]/.test(prev)) {
    let s = k;
    while (s >= 0 && /[A-Za-z0-9_$]/.test(src[s])) s--;
    const word = src.slice(s + 1, k + 1);
    if (['return', 'case', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await'].includes(word)) return true;
    return false;
  }
  return true;
}
