'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vkFs = require('fs');
const _vkOs = require('os');
const _vkPath = require('path');
const _vkSandbox = _vkFs.mkdtempSync(_vkPath.join(_vkOs.tmpdir(), 'mud-lock-'));
process.env.MUD_DATA_DIR = _vkSandbox;
process.on('exit', () => { try { _vkFs.rmSync(_vkSandbox, { recursive: true, force: true }); } catch {} });

// _verify_lock.js —— 单实例锁（P0-2）防线
// ----------------------------------------------------------------------
// 要防的事：两个进程共用同一份 `.data` ⇒ 两片各跑各的荒原并互相覆盖存档
//   （违铁律 2「1:1 真实时间」与铁律 4「知识不跨角色继承」）。
//   云平台弹性伸缩默认就会造成这个局面，症状却是"兽群/资源对不上"——极难归因。
//
// 【为什么在同一个进程里测】本沙箱里 `child_process.spawn` 一律 EBUSY（连系统 node
//   都起不来），无法真的拉起第二个进程。于是把决策抽成 `decide(existing, aliveFn)`
//   并允许 `acquire(info, aliveFn)` **注入存活判据**——"另一个进程还活着"这件事
//   本来就是布尔输入，注入它不算作弊，反而让拒绝/接管两条路都被**确定性**地覆盖。
//
// 【仍然真实的部分】落盘行为全部是真的：锁文件真写、真读、真删。

const lock = require('../lock');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function lockRaw() {
  try { return JSON.parse(_vkFs.readFileSync(lock.LOCK_FILE, 'utf8')); } catch { return null; }
}
function wipeLock() { try { _vkFs.unlinkSync(lock.LOCK_FILE); } catch {} }

// ======================================================================
console.log('== 1. 存活探测 pidAlive ==');
{
  ok('自己一定活着', lock.pidAlive(process.pid) === true);
  ok('pid=0 视为不存在（不是合法进程）', lock.pidAlive(0) === false);
  ok('pid=-1 视为不存在', lock.pidAlive(-1) === false);
  ok('pid=NaN 视为不存在', lock.pidAlive(NaN) === false);
  ok('pid="abc" 视为不存在', lock.pidAlive('abc') === false);
  // 往下找一个确定不存在的 pid（避免硬编码某平台"恰好存在"）
  let dead = 999999;
  while (dead > 600000 && lock.pidAlive(dead)) dead--;
  ok('构造出一个确定不存在的 pid（供后续用例）', lock.pidAlive(dead) === false, 'pid=' + dead);
  global.__deadPid = dead;
}

// ======================================================================
console.log('== 2. decide：四条分支（纯函数，确定性） ==');
{
  const me = process.pid;
  ok('没有锁 → take', lock.decide(null, () => false).action === 'take');
  ok('锁内容损坏（无 pid）→ take', lock.decide({ _unreadable: true }, () => true).action === 'take');
  ok('锁是自己持有的 → ours（重入幂等，不该拒绝自己）',
    lock.decide({ pid: me }, () => true).action === 'ours');
  ok('锁被活着的他进程持有 → refuse',
    lock.decide({ pid: 4242 }, () => true).action === 'refuse');
  ok('锁被已死的他进程持有 → steal（不留下死锁）',
    lock.decide({ pid: 4242 }, () => false).action === 'steal');
  ok('refuse 时把持有者信息带回来（便于打印）',
    lock.decide({ pid: 4242, startedAt: 'X' }, () => true).holder.pid === 4242);
}

// ======================================================================
console.log('== 3. acquire / release 真实落盘 ==');
{
  wipeLock();
  const r = lock.acquire({ host: '0.0.0.0', port: 3000 });
  ok('空目录 → 取得锁', r.ok === true);
  const raw = lockRaw();
  ok('锁文件真的写出来了', !!raw);
  ok('锁里记的是本进程 pid', raw && raw.pid === process.pid, raw && String(raw.pid));
  ok('锁里记了数据目录（便于人工判断谁占了）', raw && raw.dataDir === _vkSandbox, raw && raw.dataDir);
  ok('锁里记了监听信息', raw && raw.host === '0.0.0.0' && raw.port === 3000);
  ok('落盘未留 .tmp 残渣', !_vkFs.existsSync(lock.LOCK_FILE + '.tmp'));

  const again = lock.acquire();
  ok('同一进程重复 acquire → 幂等成功（不拒绝自己）',
    again.ok === true && again.reason === 'already-held', JSON.stringify(again));

  lock.release();
  ok('release 后锁文件被删掉', !_vkFs.existsSync(lock.LOCK_FILE));
  lock.release();
  ok('重复 release 不抛错（幂等）', true);
}

// ======================================================================
console.log('== 4. 拒绝启动：另一个活着的进程持有锁 ==');
{
  wipeLock();
  _vkFs.writeFileSync(lock.LOCK_FILE, JSON.stringify({
    pid: 4242, startedAt: '2026-09-23T00:00:00Z', dataDir: _vkSandbox, host: '0.0.0.0', port: 3000
  }), 'utf8');
  const before = _vkFs.readFileSync(lock.LOCK_FILE, 'utf8');

  const r = lock.acquire({ host: '0.0.0.0', port: 3001 }, () => true);
  ok('另一个活进程持锁 → 拒绝启动', r.ok === false, JSON.stringify(r));
  ok('拒绝时回传持有者 pid', r.holder && r.holder.pid === 4242);
  ok('拒绝时**不动**别人的锁（不能把活着的持有者挤掉）',
    _vkFs.readFileSync(lock.LOCK_FILE, 'utf8') === before);

  const lines = lock.refusalLines(r.holder).join('\n');
  ok('拒绝信息说清了后果（单一世界铁律）', /单一世界铁律/.test(lines));
  ok('拒绝信息给了云平台的正确做法（实例数锁死）', /实例数上限锁死/.test(lines));
  ok('拒绝信息给了逃生口与锁文件路径', /MUD_ALLOW_MULTI/.test(lines) && lines.includes(lock.LOCK_FILE));
}

// ======================================================================
console.log('== 5. 陈旧锁接管：持有者已死不该把服务永久挡在门外 ==');
{
  wipeLock();
  const dead = global.__deadPid;
  _vkFs.writeFileSync(lock.LOCK_FILE, JSON.stringify({
    pid: dead, startedAt: '2026-09-22T00:00:00Z', dataDir: _vkSandbox
  }), 'utf8');
  const r = lock.acquire();
  ok('持有者已死 → 接管成功（kill -9 不会留下死锁）', r.ok === true, JSON.stringify(r));
  const raw = lockRaw();
  ok('接管后锁归本进程', raw && raw.pid === process.pid);
  // 用真的死 pid 走一遍真实探测（不注入 aliveFn）
  lock.release();
  ok('release 后锁文件消失', !_vkFs.existsSync(lock.LOCK_FILE));
}

// ======================================================================
console.log('== 6. 逃生口 MUD_ALLOW_MULTI=1 ==');
{
  wipeLock();
  _vkFs.writeFileSync(lock.LOCK_FILE, JSON.stringify({ pid: 4242, startedAt: 'X' }), 'utf8');
  const before = _vkFs.readFileSync(lock.LOCK_FILE, 'utf8');
  process.env.MUD_ALLOW_MULTI = '1';
  const r = lock.acquire({}, () => true);
  delete process.env.MUD_ALLOW_MULTI;
  ok('MUD_ALLOW_MULTI=1 → 放行并标记 bypass', r.ok === true && r.bypass === true, JSON.stringify(r));
  ok('bypass 时不动别人的锁文件', _vkFs.readFileSync(lock.LOCK_FILE, 'utf8') === before);
  lock.release();
  ok('bypass 下 release 不该删掉别人的锁文件（未持有即不释放）',
    _vkFs.existsSync(lock.LOCK_FILE));
}

// ======================================================================
console.log('== 7. 下线接线：index.js 真的用了这把锁 ==');
{
  const srcIndex = _vkFs.readFileSync(_vkPath.join(__dirname, '..', 'index.js'), 'utf8');
  ok('index.js require 了 lock', /require\('\.\/lock'\)/.test(srcIndex));
  ok('index.js 调用了 acquire', /lock\.acquire\(/.test(srcIndex));
  ok('index.js 调用了 refuseAndExit（拒绝即退出）', /refuseAndExit/.test(srcIndex));
  ok('index.js 调用了 release（正常退出要放锁）', /lock\.release\(/.test(srcIndex));
  // acquire 必须早于 world.init()：否则已经读过存档了才拒绝，白读一趟还留了内存态
  // （用行首锚定找**真正的调用**，避免撞上注释里提到的 `world.init`）
  const iAcq = srcIndex.indexOf('lock.acquire(');
  const mInit = srcIndex.match(/^world\.init\(\)/m);
  const iInit = mInit ? srcIndex.indexOf(mInit[0], mInit.index) : -1;
  ok('acquire 出现在真正的 world.init() 调用之前', iAcq > 0 && iInit > 0 && iAcq < iInit,
    `acquire@${iAcq} init@${iInit}`);
}

console.log(`\n== _verify_lock: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
