'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vsFs = require('fs');
const _vsOs = require('os');
const _vsPath = require('path');
const _vsSandbox = _vsFs.mkdtempSync(_vsPath.join(_vsOs.tmpdir(), 'mud-shutdown-'));
process.env.MUD_DATA_DIR = _vsSandbox;
process.on('exit', () => { try { _vsFs.rmSync(_vsSandbox, { recursive: true, force: true }); } catch {} });

// _verify_shutdown.js —— 「关机 / 崩溃时状态必须落盘」（P1-5 / P1-6）防线
// ----------------------------------------------------------------------
// 要防的两件事：
//   ① **清单漏项**：`gracefulShutdown` 原先只 flush players/resources/fauna，
//      其余 9 个模块靠"改动即存"侥幸兜着。关机瞬间正好有一处没落盘 ⇒ 静默丢失。
//      （发版频繁时这个窗口一次次出现，正是"一边开发一边运营"的常态。）
//   ② **崩溃不走关机路径**：定时器 / socket 回调里任何未捕获异常都会让进程直接死，
//      连 gracefulShutdown 都不走 ⇒ 最多丢掉自上一个分钟 tick 以来的世界态。
//
// 【为什么是源码层】require index.js 会真的 `server.listen()`，验证脚本里不能这么干。
//   故本文件用源码扫描——这与 `_verify_contract.js` 第②层（扫 index.js 的 emit）
//   是同一套办法，本项目已把它当作常规手段。
//
// 【清单完整性怎么自动核对】不写死模块名，而是**扫出所有导出了 `save` 的模块**，
//   再要求 index.js 里出现对应的 `<模块>.save(`。这样日后新增一个持久化模块，
//   忘了加进 flush 清单就会在这里 FAIL —— 而不是等到某次发版丢数据。

const SERVER_DIR = _vsPath.join(__dirname, '..');
const srcIndex = _vsFs.readFileSync(_vsPath.join(SERVER_DIR, 'index.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

/** 扫出「导出块里含独立标识符 save」的模块（= 持有需要落盘的状态）。 */
function modulesExportingSave() {
  const out = [];
  for (const f of _vsFs.readdirSync(SERVER_DIR)) {
    if (!f.endsWith('.js')) continue;
    const src = _vsFs.readFileSync(_vsPath.join(SERVER_DIR, f), 'utf8');
    const i = src.lastIndexOf('module.exports');
    if (i < 0) continue;
    const seg = src.slice(i);
    // 工厂/函数式导出（module.exports = function / = (...) => ...）不算"对象导出 save"：
    // 这类模块通过 deps 接收 save，不持有需自行落盘的独立状态（如 faunaPosture）。
    if (/^\s*module\.exports\s*=\s*(function\b|\([^)]*\)\s*=>)/.test(seg)) continue;
    if (/[{,]\s*save\s*[,}]/.test(seg) || /^\s*save\s*[,}]/m.test(seg)) out.push(f.replace(/\.js$/, ''));
  }
  return out.sort();
}

console.log('== 1. 关闭清单完整性（自动发现，不写死模块名） ==');
{
  const mods = modulesExportingSave();
  ok('扫到的持久化模块数合理（>= 8）', mods.length >= 8, 'mods=' + mods.join(', '));
  const missing = mods.filter(m => !new RegExp(m + '\\.save\\(').test(srcIndex));
  ok('所有导出 save 的模块都被 flush 了', missing.length === 0,
    '漏：' + missing.join('、') + ' —— 请加进 index.js 的 flushAllState()');

  // neuron 在子目录，单独确认
  ok('neuron.save 在清单里', /neuron\.save\(/.test(srcIndex));

  // 另外几处"非 save 命名"的落盘点，最容易漏
  ok('角色循环落盘（world.savePlayer）在清单里', /world\.savePlayer\(/.test(srcIndex));
  ok('全局资源（world.saveResources）在清单里', /world\.saveResources\(/.test(srcIndex));
  ok('已完成洞（world.saveCompletedShelters）在清单里', /world\.saveCompletedShelters\(/.test(srcIndex));
  ok('被困个体（fauna.saveTrapped）在清单里', /fauna\.saveTrapped\(/.test(srcIndex));
}

console.log('== 2. 逐个隔离：一个模块存不下来，不带崩整轮关机 ==');
{
  ok('flushAllState 存在', /function flushAllState\s*\(/.test(srcIndex));
  const m = srcIndex.match(/function flushAllState[\s\S]*?\n}/);
  ok('flushAllState 里每个步骤都包在 try/catch 中（逐个隔离）',
    !!m && /try\s*{\s*fn\(\);?\s*}\s*catch/.test(m[0]),
    m ? m[0].replace(/\s+/g, ' ').slice(0, 120) : '（没截到函数体）');
  ok('失败会汇总报出来（不吞掉）', /保存失败/.test(srcIndex));
}

console.log('== 3. 信号 / 崩溃都要走存盘 ==');
{
  ok('SIGINT 接了 gracefulShutdown', /process\.on\('SIGINT'/.test(srcIndex));
  ok('SIGTERM 接了 gracefulShutdown', /process\.on\('SIGTERM'/.test(srcIndex));
  ok('gracefulShutdown 里调了 flushAllState',
    /function gracefulShutdown[\s\S]{0,400}?flushAllState\(\)/.test(srcIndex));
  ok('接了 uncaughtException（原先没有 ⇒ 崩溃直接死、不存盘）',
    /process\.on\('uncaughtException'/.test(srcIndex));
  ok('接了 unhandledRejection', /process\.on\('unhandledRejection'/.test(srcIndex));
  const mFatal = srcIndex.match(/function fatal[\s\S]*?\n}/);
  ok('fatal 先存盘再退出', !!mFatal && /flushAllState\(\)/.test(mFatal[0]) && /process\.exit\(/.test(mFatal[0]));
  ok('fatal 仍以非 0 退出（交给平台重启，不假装没事）', !!mFatal && /process\.exit\(1\)/.test(mFatal[0]));
}

console.log('== 4. 关闭路径必须释放单实例锁（P0-2 联动） ==');
{
  const mShut = srcIndex.match(/function gracefulShutdown[\s\S]*?\n}/);
  ok('gracefulShutdown 里 release 了锁', !!mShut && /lock\.release\(\)/.test(mShut[0]));
  ok('有 process.on(exit) 兜底释放（无论哪条路退出）',
    /process\.on\('exit'[\s\S]{0,80}lock\.release\(\)/.test(srcIndex));
}

console.log(`\n== _verify_shutdown: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
