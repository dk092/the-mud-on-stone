'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vsFs = require('fs');
const _vsOs = require('os');
const _vsPath = require('path');
const _vsSandbox = _vsFs.mkdtempSync(_vsPath.join(_vsOs.tmpdir(), 'mud-store-'));
process.env.MUD_DATA_DIR = _vsSandbox;
process.on('exit', () => { try { _vsFs.rmSync(_vsSandbox, { recursive: true, force: true }); } catch {} });

// _verify_store.js —— 持久化原语（P0-3）防线
// ----------------------------------------------------------------------
// 背景：原先 16 处落盘都是 `fs.writeFileSync(目标, JSON.stringify(...))` **直写目标文件**，
//   读取侧多为 `catch { return null }`（静默）。进程在写盘中途被杀（发版重启 / OOM /
//   容器被回收）⇒ 目标文件半截 ⇒ 角色 / 身份层 / 兽群**凭空消失且无日志**。
//
// 本文件钉住"这件事已经不会再发生"，分两部分：
//   ① 行为：store.writeJsonAtomic / readJson 的真实落盘行为（含"写到一半被杀"的模拟）
//   ② 源码防线：全仓不许再出现"直写 JSON"的模式——否则日后新模块一加，损失面又回来了
//
// 【为什么要 ①+② 两层】只做 ① 只能证明 store 本身对；一个新人（或 AI）照旧
//   `fs.writeFileSync(f, JSON.stringify(x))` 一行，P0 就复活了，而 ① 全绿。
//   本项目的既有教训（`_verify_contract.js` 第②层扫 emit）同理。

const persist = require('../store');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function fresh(name) { return _vsPath.join(_vsSandbox, name); }
function corruptFiles(baseName) {
  const dir = _vsPath.dirname(baseName), pre = _vsPath.basename(baseName) + '.';
  return _vsFs.readdirSync(dir).filter(f => f.startsWith(pre) && f.endsWith('.corrupt'));
}

// ======================================================================
console.log('== 1. writeJsonAtomic：原子替换、不留残渣 ==');
{
  const f = fresh('a.json');
  persist.writeJsonAtomic(f, { a: 1, zh: '甲' });
  ok('写入后目标文件存在', _vsFs.existsSync(f));
  const raw = _vsFs.readFileSync(f, 'utf8');
  ok('内容是合法 JSON 且值正确', JSON.parse(raw).a === 1 && JSON.parse(raw).zh === '甲');
  ok('不留 .tmp 残渣', !_vsFs.existsSync(f + '.tmp'), '残留 ' + f + '.tmp');

  // 覆盖写：内容必须替换为最后一次
  persist.writeJsonAtomic(f, { a: 2 });
  ok('覆盖写生效（读到的是新值）', persist.readJson(f).a === 2);
  ok('覆盖写后仍无 .tmp', !_vsFs.existsSync(f + '.tmp'));
}

// ======================================================================
console.log('== 2. 模拟「写完 .tmp 就被杀」——旧档必须完好（这正是原子换名的意义） ==');
{
  const f = fresh('b.json');
  persist.writeJsonAtomic(f, { v: 'good' });
  // 手工造出"进程在上一步之后、rename 之前被杀"的现场：目标没动，.tmp 是半截
  _vsFs.writeFileSync(f + '.tmp', '{"v": "half', 'utf8');
  const still = persist.readJson(f, '[test] b');
  ok('目标仍是旧的完整内容（没被半截覆盖）', still && still.v === 'good', JSON.stringify(still));
  ok('此时 .tmp 还在（真实场景由下次写入覆盖/清理）', _vsFs.existsSync(f + '.tmp'));
  // 下次正常写入应能顺利换名，不受残留 .tmp 影响
  persist.writeJsonAtomic(f, { v: 'new' });
  ok('残留 .tmp 不影响下次写入', persist.readJson(f).v === 'new');
  ok('写完后 .tmp 被消化掉', !_vsFs.existsSync(f + '.tmp'));
}

// ======================================================================
console.log('== 3. 时序：必须先 fsync 再 rename（顺序颠倒 = 崩溃后可能换上空文件） ==');
{
  const src = _vsFs.readFileSync(_vsPath.join(__dirname, '..', 'store.js'), 'utf8');
  const iSync = src.indexOf('fsyncSync');
  const iRename = src.indexOf('renameSync');
  ok('store.js 里同时出现 fsyncSync 与 renameSync', iSync > 0 && iRename > 0);
  ok('fsync 出现在 rename 之前', iSync > 0 && iRename > 0 && iSync < iRename);
}

// ======================================================================
console.log('== 4. readJson：坏档不静默，且留证 ==');
{
  // 4.1 缺失文件：正常情形，不该被当成"损坏"
  const miss = fresh('missing.json');
  const errs = [];
  const origErr = console.error;
  console.error = (...a) => { errs.push(a.join(' ')); };
  let r1;
  try { r1 = persist.readJson(miss, '[test] 缺失'); } finally { console.error = origErr; }
  ok('文件不存在 → null', r1 === null);
  ok('文件不存在 → 不刷错误日志（不是异常）', errs.length === 0, errs.join('|'));
  ok('文件不存在 → 不产生 .corrupt', corruptFiles(miss).length === 0);

  // 4.2 截断的 JSON（"写到一半被杀"的产物）
  const bad = fresh('c.json');
  const badRaw = '{"id":"p_1","life":{"hunger":42';
  _vsFs.writeFileSync(bad, badRaw, 'utf8');
  const errs2 = [];
  console.error = (...a) => { errs2.push(a.join(' ')); };
  let r2;
  try { r2 = persist.readJson(bad, '[test] 截断档'); } finally { console.error = origErr; }
  ok('截断档 → null（调用方按无存档继续）', r2 === null);
  ok('截断档 → 打了错误日志（不静默）', errs2.length === 1 && /\[store\]/.test(errs2[0]), errs2.join('|'));
  const ck = corruptFiles(bad);
  ok('截断档 → 生成了 .corrupt 留证', ck.length === 1, '找到 ' + ck.length + ' 个');
  if (ck.length === 1) {
    ok('.corrupt 内容与原文件逐字节一致（可事后捞人）',
      _vsFs.readFileSync(_vsPath.join(_vsSandbox, ck[0]), 'utf8') === badRaw);
  }

  // 4.3 空文件（截断的最极端形态）
  const empty = fresh('d.json');
  _vsFs.writeFileSync(empty, '', 'utf8');
  const errs3 = [];
  console.error = (...a) => { errs3.push(a.join(' ')); };
  let r3;
  try { r3 = persist.readJson(empty, '[test] 空档'); } finally { console.error = origErr; }
  ok('空文件 → null', r3 === null);
  ok('空文件 → 打了错误日志', errs3.length === 1 && /\[store\]/.test(errs3[0]), errs3.join('|'));
  ok('空文件 → 生成 .corrupt', corruptFiles(empty).length === 1);

  // 4.4 正常文件
  const good = fresh('e.json');
  persist.writeJsonAtomic(good, { ok: true, zh: '乙' });
  ok('正常文件 → 正常解析', persist.readJson(good).zh === '乙');
}

// ======================================================================
console.log('== 5. 源码防线：全仓不许再「直写 JSON」 ==');
{
  const serverDir = _vsPath.join(__dirname, '..');
  const dirs = [serverDir];
  for (const d of ['commands', 'neuron']) {
    const p = _vsPath.join(serverDir, d);
    if (_vsFs.existsSync(p)) dirs.push(p);
  }
  // 直写模式：writeFileSync(<任意>, JSON.stringify(   —— 只可能是状态落盘，没有正当用途
  const DIRECT = /fs\.writeFileSync\s*\([^;]*?JSON\.stringify/s;
  const hits = [];
  let scanned = 0;
  for (const d of dirs) {
    for (const f of _vsFs.readdirSync(d)) {
      if (!f.endsWith('.js')) continue;
      const p = _vsPath.join(d, f);
      if (d === serverDir && f === 'store.js') continue;   // 原语自身不适用
      scanned++;
      const src = _vsFs.readFileSync(p, 'utf8');
      // 允许就地署名逃生（与 digit_leak 同款纪律：必须写出理由，改动在 diff 里显形）
      if (/store-exempt/.test(src)) continue;
      if (DIRECT.test(src)) hits.push(f);
    }
  }
  ok('扫到的文件数合理（> 30，确认没扫空）', scanned > 30, 'files=' + scanned);
  ok('没有模块再直写 JSON（一律走 store）', hits.length === 0,
    '仍在直写：' + hits.join('、') + ' —— 请改用 persist.writeJsonAtomic');
}

console.log(`\n== _verify_store: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
