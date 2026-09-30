'use strict';
// lock.js — 单实例锁（P0-2）
// ============================================================================
// 【为什么需要它】
//   世界态是**进程内存里的单例**（`world.state.players` / `fauna.state.herds`），
//   落盘只是快照。两个进程共用同一个 `.data` ⇒ **两片各跑各的荒原**：
//   玩家在 A 进程杀了象，B 进程不知道；下次请求落到 B，"刚才那头象不见了"。
//   这直接违反铁律 2（1:1 真实时间——真实时间只有一条）与铁律 4
//   （知识不跨角色继承——前提是只有一片荒原）。
//
//   ⚠️ 这不是虚拟的：README §十 推荐的云平台路径默认**弹性伸缩**，
//   起 2 个实例就是这个后果，而症状（兽群/资源对不上）极难归因到"多实例"。
//
// 【做法】
//   数据目录里放一把 `instance.lock`，记录持有者 pid。
//     · 锁被**活着的**进程持有 ⇒ **拒绝启动**（exit 1），并把持有者信息打出来
//     · 持有者已死 / 锁内容损坏 ⇒ 视为陈旧锁，警告后接管（进程被 kill -9 不会留死锁）
//     · 退出时释放；未正常释放也无妨——pid 检测会兜住
//
// 【为什么是 fail-closed】
//   拒绝启动的代价是"运维多看一眼"；放行的代价是"两片荒原互相覆盖存档"。
//   故障方向必须偏向前者。（对照 P0-4 后台鉴权：那里原本 fail-open 才是问题。）
//
// 【逃生口】`MUD_ALLOW_MULTI=1` —— 显式声明"我知道自己在干什么"。
//   仅在两种场景下用：① 验证脚本模拟多实例；② 极端排障时只读地起第二个进程。
//   它会让两个进程同时写同一份存档，**不要在生产上开**。
//
// 【已知边界】pid 可能被系统复用（旧 pid 恰好被无关进程占用）⇒ 会误判为"有人在跑"而拒绝启动。
//   这是有意选的方向（宁可多问一句），且锁文件里写了 dataDir / startedAt，人工一眼可判。

const fs = require('fs');
const path = require('path');
const { dataRoot } = require('./_dataRoot');
const persist = require('./store');

const LOCK_FILE = path.join(dataRoot(), 'instance.lock');

/** 本进程是否持有锁（release 时用它决定该不该删）。 */
let weHoldIt = false;

/**
 * 某个 pid 是否活着。
 * @returns {boolean}
 */
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  if (n === process.pid) return true;                 // 自己当然活着
  try {
    process.kill(n, 0);                               // 信号 0 = 只做存在性探测，不真的发信号
    return true;
  } catch (e) {
    // EPERM = 进程存在但没权限发信号 ⇒ 活着；ESRCH = 不存在；其余按不存在处理
    return e && e.code === 'EPERM';
  }
}

/**
 * 纯决策：给定锁内容与"pid 是否活着"的判据，决定怎么处理。
 * 抽出来是为了**能测**（真实多进程在本沙箱里起不来，见 _verify_lock.js 说明）。
 * @param {object|null} existing  锁文件内容（读不出/损坏时为 null 或非对象）
 * @param {(pid:number)=>boolean} aliveFn
 * @returns {{action:'take'|'refuse'|'steal'|'ours', holder?:object, reason?:string}}
 */
function decide(existing, aliveFn) {
  if (!existing || typeof existing !== 'object' || !existing.pid) {
    return { action: 'take', reason: existing ? '锁内容损坏（上次写盘被打断？）' : '没有锁' };
  }
  if (Number(existing.pid) === process.pid) {
    return { action: 'ours', holder: existing };   // 重入（同一进程再次 acquire）：幂等，不重写
  }
  if (aliveFn(existing.pid)) {
    return { action: 'refuse', holder: existing };
  }
  return { action: 'steal', holder: existing, reason: `持有者进程 ${existing.pid} 已不存在（陈旧锁）` };
}

/**
 * 尝试取得锁。
 * @param {{host?:string, port?:number}} [info] 写进锁里便于人工判断
 * @param {(pid:number)=>boolean} [aliveFn] 存活判据，**仅供验证脚本注入**（默认走真实探测）
 * @returns {{ok:boolean, holder?:object, bypass?:boolean, reason?:string}}
 */
function acquire(info, aliveFn) {
  if (process.env.MUD_ALLOW_MULTI === '1') {
    console.warn('[lock] ⚠️ MUD_ALLOW_MULTI 已开启 —— 已跳过单实例检查。' +
      '两个进程若共用同一份 .data，会各自跑出一片荒原并互相覆盖存档。仅供验证/排障。');
    return { ok: true, bypass: true };
  }

  let existing = null;
  try {
    if (fs.existsSync(LOCK_FILE)) existing = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  } catch { existing = { pid: 0, _unreadable: true }; }   // 读不动/解析失败 ⇒ 当损坏处理

  const d = decide(existing, aliveFn || pidAlive);
  if (d.action === 'refuse') return { ok: false, holder: d.holder };
  if (d.action === 'ours') { weHoldIt = true; return { ok: true, reason: 'already-held' }; }

  if (d.action === 'steal') {
    console.warn(`[lock] ${d.reason} —— 接管。` +
      (d.holder ? `（原记录：pid=${d.holder.pid} dataDir=${d.holder.dataDir || '?'} 起于 ${d.holder.startedAt || '?'}）` : ''));
  }

  try {
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    persist.writeJsonAtomic(LOCK_FILE, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      dataDir: dataRoot(),
      host: (info && info.host) || null,
      port: (info && info.port) || null
    }, '[lock] 实例锁');
  } catch (e) {
    // 写不进锁（只读卷 / 权限）不该让服务起不来 —— 但必须说清楚现在没有保护
    console.error(`[lock] 无法写实例锁（${e.message}）：本次启动**没有**多实例保护，请确保只有一个进程在用 ${dataRoot()}`);
    return { ok: true, reason: 'lock-write-failed' };
  }
  weHoldIt = true;
  return { ok: true };
}

/** 释放锁（仅当我们持有，且锁仍属于本进程时）。 */
function release() {
  if (!weHoldIt) return;
  weHoldIt = false;
  try {
    if (!fs.existsSync(LOCK_FILE)) return;
    const cur = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    if (cur && cur.pid === process.pid) fs.unlinkSync(LOCK_FILE);
  } catch { /* 释放失败无害：下次启动靠 pid 检测接管 */ }
}

/** 拒绝启动时要说的话（抽成数组，便于验证脚本核对内容而无需真的退出进程）。 */
function refusalLines(holder) {
  const h = holder || {};
  return [
    '',
    '╔════════════════════════════════════════════════════════════════╗',
    '║  拒绝启动：这片荒原已经有一个进程在跑了                        ║',
    '╚════════════════════════════════════════════════════════════════╝',
    `  数据目录：${dataRoot()}`,
    `  持有者 pid：${h.pid}（起于 ${h.startedAt || '?'}${h.host ? '，监听 ' + h.host + ':' + h.port : ''}）`,
    '',
    '  世界态是进程内存里的单例，两个进程共用同一份存档会各自跑出一片荒原，',
    '  并互相覆盖角色 / 兽群 / 资源。这不是配置问题，是设计约束（单一世界铁律）。',
    '',
    '  该怎么办：',
    '    · 云平台：把实例数上限锁死（关闭自动扩缩，只允许一个实例）；',
    '    · 本机：确认没有另一个 node server/index.js 在跑，再重试；',
    `    · 确认那个进程已经死了：删掉 ${LOCK_FILE} 后重试；`,
    '    · 明知后果仍要起第二个（只读排障）：设 MUD_ALLOW_MULTI',
    ''
  ];
}

/** 拒绝启动时的统一走法：把话说清楚，然后退出。 */
function refuseAndExit(holder) {
  for (const line of refusalLines(holder)) console.error(line);
  process.exit(1);
}

module.exports = { acquire, release, decide, pidAlive, refuseAndExit, refusalLines, LOCK_FILE };
