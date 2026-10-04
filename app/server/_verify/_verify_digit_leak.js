'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_digit_leak.js —— 「玩家文案里的阿拉伯数字」体检（任务板 2026-09-22 §十四 N6）
// ----------------------------------------------------------------------
// 铁律 1：面向玩家**不弹数字**（伤势 / 概率 / 攻击力 / 血条 / 百分比 / 进度 / 强度）——
//   一律用处境叙事（夜色、天亮、日头偏西、体感词）。
//
// 【与 _verify_quant_leak 的分工】那条管"**数字 + 份**"（量词口径）；这条管**一切阿拉伯数字**。
//   两条是**互补**的：quant_leak 抓 `2 份`，digit_leak 抓 `疲劳 78` / `（37%）`。
//
// 【两层】
//   ① **出口体检**：驱动真实指令路径，断言玩家可见回话（title / lines / error / message）**无阿拉伯数字**。
//   ② **源码防线**：静态扫 `server/*.js` + `server/commands/*.js` + `server/neuron/*.js` 的
//      **字符串字面量**——**同时含汉字与阿拉伯数字**者算可疑。
//      为什么用"含汉字"当下限：本项目玩家可见文案全是中文；不含汉字的字面量是**结构性**的
//      （键名 / id / 文件名 / 版本号 / 日期模板 / `'%'`），它们本来就有数字，抓它们只会把防线淹掉。
//
// 【逃生口：`// digit-ok: 理由`】字面量**起始行**（或其**紧邻上方 3 行内**）带这条注释就放行。
//   ⛔ **白名单只能以这种"就地署名"的形式存在**——没有集中的白名单文件/正则表，
//   因为集中白名单一旦建起来，日后就会有人往里塞东西而没人看得见；就地署名则强制写出理由，
//   且改动会在 diff 里显形。**写理由时请说清"这条数字为什么不是体感数值"。**
//   为什么允许"上方 3 行内"：**多行模板串**（`` `你是…编年史官。\n…` ``）起于行首 `const x =`，
//   行内插不下注释，没有这条例就只能去改写代码结构——那是本末倒置。3 行是很小的邻域，
//   不会误放行远处的无关字面量。
const world = require('../world');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

/** 阿拉伯数字（0-9） */
const DIGIT = /[0-9]/;
/** 汉字（足以判定"这是给玩家看的中文句子"） */
const CJK = /[\u4e00-\u9fff]/;
/** 玩家可见字段拼成一段文本 */
function playerText(res) {
  if (!res || typeof res !== 'object') return '';
  const parts = [res.title, res.error, res.message];
  if (Array.isArray(res.lines)) parts.push(...res.lines);
  return parts.filter(Boolean).join(' ');
}
function noDigits(name, res) {
  const t = playerText(res);
  ok(name, !DIGIT.test(t), t.slice(0, 160));
}

/**
 * 逐字符扫出**字符串字面量**（单/双引号/模板串），并顺手跳过注释。
 * （与 `_verify_quant_leak.js` 的扫描器同源；那边只关心 `数字+份`，这边关心一切数字。）
 * @returns {Array<{body:string, startLine:number}>}
 */
function stringLiterals(src) {
  const out = [];
  let i = 0, line = 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') { line++; i++; continue; }
    if (ch === '\\') { i += 2; continue; }
    // 正则字面量整体跳过（/…/flags）——其中的 ['"] 字符类与 \1 反向引用不是字符串，
    // 不跳过会把正则当字符串提取出跨行假字面量（P0 分诊发现，见 docs/p0-fail-triage.md）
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
      while (j < src.length && /[a-z]/i.test(src[j])) j++;   // flags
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

/**
 * 判断 src[i] 的 '/' 是否开启**正则字面量**（而非除法）。
 * 启发式：往前看第一个非空白字符；若是标识符/数字/闭括号 → 除法（a/b）；
 * 若是关键字（return/case/typeof/…）或运算符/开括号 → 正则。
 */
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

/**
 * 把一个字符串字面量的 body 摊平成**真正可能出现在输出里的字面文本**。
 *
 * 规则：
 *   · 普通字符照抄；
 *   · `${…}` 里的**表达式代码**丢掉（那不是发给玩家的字）；
 *   · 但 `${…}` 里**嵌套的字符串字面量**要**递归摊进来**——`${x ? '约 36cm' : '约 8cm'}` 的分支
 *     正是会输出给玩家的字，第一版把整段 `${…}` 一丢，把这类的"36cm"整批漏掉了（假阴性）。
 * 剩下的盲区：`${Math.round(fatigue)}` 这类**算出来的数字**静态扫不到 ⇒ **由出口体检（§1）兜**。
 *   两层并存就是这个原因：源码层抓"写死的字面数字"，出口体检抓"算出来的数字"。
 */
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
      // 把表达式里嵌套的字符串字面量递归摊平（分支文案就在里面）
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

/** 源码行数组（1-based 取用），便于查 `digit-ok` 注释 */
function lines(src) { return src.split('\n'); }

// ======================================================================
console.log('== 1. 出口体检：打制环境面板 / 托管列表 / 打制进度（一律无数字） ==');
const FAKE_SOCK = () => ({ data: {}, emit() {} });
const ent = world.enterWorld(FAKE_SOCK(), { name: '甲', role: 'member' });
const P = world.state.players.get(ent.player.id);
P.x = 700; P.y = 700; P.task = null; P.craft = null; P.manualCraft = null; P.fireTask = null;
P.inventory = []; P.materials = { pebble: 9, flint: 9, wood: 9, rope: 9, bark: 9, fat: 9, sinew: 9 };
P.life.fatigue = 78; P.life.hunger = 82;      // 故意踩在"阈值以上"，逼出最坏的那条文案
{
  noDigits('【打制环境】疲劳/饥饿不再报数（原先报「疲劳 78（>70…）」）', world.querySceneEnv(P.id));
}
{
  world.startCraft(P.id, 'stone_axe');
  const list = world.listHostingTasks(P.id);
  ok('（前置）托管列表确实有活计在跑', /托管中/.test(playerText(list)), playerText(list));
  noDigits('【托管任务列表】进度不再报「（37%）」', list);
  noDigits('【打制进度】不再报「预计还需约 3 小时」', world.queryCraftProgress(P.id));
}

// ======================================================================
console.log('== 2. 源码防线：汉字段里不许出现阿拉伯数字（逃生口 = 起始行 `// digit-ok: 理由`） ==');
{
  const serverDir = _vdPath.join(__dirname, '..');
  const SKIP_TOP = { 'config.js': 'describe() 自述只给运维/文档看，不发给玩家' };
  const targets = [];
  for (const f of _vdFs.readdirSync(serverDir)) {
    if (!f.endsWith('.js')) continue;
    if (SKIP_TOP[f]) continue;
    targets.push(_vdPath.join(serverDir, f));
  }
  for (const d of ['commands', 'neuron']) {
    const dir = _vdPath.join(serverDir, d);
    if (!_vdFs.existsSync(dir)) continue;
    for (const f of _vdFs.readdirSync(dir)) {
      if (f.endsWith('.js')) targets.push(_vdPath.join(dir, f));
    }
  }

  const hits = [];            // 未署名的可疑项
  const allowed = [];         // 已署名的（打印出来让人看得见）
  for (const file of targets) {
    const src = _vdFs.readFileSync(file, 'utf8');
    const srcLines = lines(src);
    for (const lit of stringLiterals(src)) {
      const text = flattenLiterals(lit.body);      // 只看**会输出给玩家的字面文本**（见 flattenLiterals）
      if (!DIGIT.test(text) || !CJK.test(text)) continue;
      const lineText = srcLines[lit.startLine - 1] || '';
      // 署名位置：字面量起始行，或紧邻上方 3 行内（多行模板串插不下行内注释，见文件头说明）
      const near = srcLines.slice(Math.max(0, lit.startLine - 4), lit.startLine).join('\n');
      const entry = `${_vdPath.basename(file)}:${lit.startLine}  ${lit.body.replace(/\s+/g, ' ').slice(0, 64)}`;
      if (/digit-ok/.test(lineText) || /digit-ok/.test(near)) allowed.push(entry);
      else hits.push(entry);
    }
  }

  ok('扫到的文件数合理（> 30，确认没扫空）', targets.length > 30, 'files=' + targets.length);
  ok('汉字段里没有未署名的阿拉伯数字', hits.length === 0, hits.join('\n        | '));
  console.log(`     已就地署名放行 ${allowed.length} 条（` + '`// digit-ok:`' + '）：');
  for (const a of allowed) console.log('        · ' + a);
}

console.log(`\n== _verify_digit_leak: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
