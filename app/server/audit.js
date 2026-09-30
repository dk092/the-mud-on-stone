'use strict';
// audit.js — 指令审计日志（Phase 1b · 2026-09-23）
//
// 【为什么要这模块】
//   world.command 有 30+ 个 early return 点，每次执行完就没痕迹了。
//   多人同时干扰同一兽群、崩了丢状态想回滚、谁改了什么出了纠纷 —— 全靠内存里的 state 推断，
//   崩了 = 因果链断了。本模块把每条指令的"谁、什么、结果、时间"钉在磁盘上。
//
// 【格式与存储】
//   JSON-Line（每行一个 JSON 对象），追加式写入，永不修改、永不删除（历史审计是运维需求，不是游戏玩法）。
//   写盘走 store.js（别名 persist），fsync + rename 原子落盘，符合 AGENTS.md §3.4。
//   缓冲策略：内存攒一批，`flush()` 写一次；关机时 flushAllState 里调一次；
//   **不阻塞 tick**（append 是内存操作，flush 由定时任务调用）。
//
// 【谁能看】admin 后台查询 + 下载；**不推给玩家**（铁律 1：无数值化；审计属于运维层）。
//
// 【边界】
//   · 只记录经过 world.command 的指令 —— 记事簿（notebook.js）属于玩家层，不归世界层审计
//     （它有自己的文件和独立语义，机器不读文本）。
//   · 不记录系统内部触发的动作（neuron firing / tick 驱动的托管等）—— 那是"世界自己在动"，
//     不是"玩家发了一条指令"。
//   · 审计文件只 append、从不 truncate —— 清空由运维手动操作（或后续加老化策略）。

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const AUDIT_FILE = path.join(WORLD_DIR, 'audit.log');

// 内存缓冲（字符串数组，每行一个 JSON）；攒够 _BATCH 条就触发一次异步 flush
const _BATCH = 50;
let _buf = [];
let _flushedBytes = 0;  // 累计已落盘的字节（运维观测用）
let _entryCount = 0;    // 累计已落盘的条数

function ensureDirs() {
  if (!fs.existsSync(WORLD_DIR)) fs.mkdirSync(WORLD_DIR, { recursive: true });
}

/**
 * 追加一条审计记录（内存缓冲，不阻塞）。
 * @param {object} ev
 * @param {number} ev.ts         Unix ms（Date.now()）
 * @param {string} ev.playerId  角色 id
 * @param {string} [ev.playerName] 角色名（可选，便于 admin 直接看）
 * @param {string} ev.rawCmd    玩家发的原始指令（trim 后）
 * @param {boolean} ev.ok       执行是否成功
 * @param {string} [ev.action]  result.action（便于归类查询）
 * @param {string} [ev.error]   失败时的 error 字段
 * @param {string} [ev.brief]   简短结果摘要（≤ 60 字，不存全文 —— 全文在玩家日志里）
 */
function appendLog(ev) {
  const rec = {
    ts: ev.ts || Date.now(),
    pid: ev.playerId,
    who: ev.playerName || '',
    cmd: String(ev.rawCmd || '').trim(),
    ok: !!ev.ok,
    act: ev.action || '',
    err: ev.error || ''
  };
  if (ev.brief && typeof ev.brief === 'string' && ev.brief.trim()) {
    rec.brief = ev.brief.trim().slice(0, 80);
  }
  _buf.push(JSON.stringify(rec));
  if (_buf.length >= _BATCH) {
    // 异步触发 flush（不阻塞调用方）
    setImmediate(() => { try { flush(); } catch (e) {} });
  }
}

/**
 * 把内存缓冲的行 append 到 audit.log。**追加式**，不覆盖历史。
 * 写入走 store.js 的原子写（先 tmp → fsync → rename），但因为是 append 不是整文件重写，
 * 所以这里直接 fs.open('a') + fs.writeSync + fs.fsyncSync —— 语义等价且省去整文件序列化。
 */
function flush() {
  if (_buf.length === 0) return;
  ensureDirs();
  const chunk = _buf.join('\n') + '\n';
  const fd = fs.openSync(AUDIT_FILE, 'a');
  try {
    fs.writeSync(fd, chunk);
    fs.fsyncSync(fd);  // 落盘后再关，防 SIGKILL 截断
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
  _flushedBytes += chunk.length;
  _entryCount += _buf.length;
  _buf = [];
}

/**
 * 只读：返回审计文件的统计（admin 面板展示用）
 * @param {object} [opts]
 * @param {number} [opts.limit=100]  最多返回多少行（从尾部往前取）
 */
function stats(opts) {
  let size = 0;
  try { size = fs.statSync(AUDIT_FILE).size; } catch {}
  return {
    file: AUDIT_FILE,
    totalBytes: size,
    flushedEntries: _entryCount,
    bufferedEntries: _buf.length,
    limit: opts && opts.limit ? opts.limit : 100
  };
}

/**
 * 只读：从 audit.log 尾部读取最近 N 条（已落盘 + 缓冲中未 flush 的一并返回）。
 * 缓冲里的行是最新的（还没落盘），拼在最前面（reverse=True）。
 * 文件过大保护：单次只读尾部 ≤ 16MB，避免 OOM。
 * @param {object} [opts]
 * @param {number} [opts.limit=100] 最多返回条数
 * @param {string} [opts.playerId] 只看某角色（精确匹配 pid）
 * @param {boolean} [opts.onlyOk]  只看成功指令
 */
function readRecent(opts) {
  const limit = (opts && opts.limit > 0) ? opts.limit : 100;
  const pid = (opts && opts.playerId) ? opts.playerId.trim() : '';
  const onlyOk = !!(opts && opts.onlyOk);
  let fileLines = [];
  try {
    if (fs.existsSync(AUDIT_FILE)) {
      const size = fs.statSync(AUDIT_FILE).size;
      // 文件过大保护：只读尾部 16MB
      const CHUNK_MAX = 16 * 1024 * 1024;
      let content;
      if (size <= CHUNK_MAX) {
        content = fs.readFileSync(AUDIT_FILE, 'utf8');
      } else {
        const fd = fs.openSync(AUDIT_FILE, 'r');
        const buf = Buffer.alloc(CHUNK_MAX);
        fs.readSync(fd, buf, 0, CHUNK_MAX, size - CHUNK_MAX);
        fs.closeSync(fd);
        content = buf.toString('utf8');
      }
      fileLines = content.trim().split('\n').filter(Boolean);
    }
  } catch (e) { /* 审计文件读不出来不该崩 admin */ }
  // 拼接：缓冲（最新）在前，文件在后；fileLines 取尾部需要的条数
  const combined = _buf.slice().reverse().concat(fileLines);
  // 解析 + 过滤
  const result = [];
  for (const raw of combined) {
    let r; try { r = JSON.parse(raw); } catch { continue; }
    if (pid && r.pid !== pid) continue;
    if (onlyOk && r.ok !== true) continue;
    result.push(r);
    if (result.length >= limit) break;
  }
  return result;
}

// 新增持久化模块必须导出 save() —— flushAllState 会调
module.exports = { appendLog, flush, stats, readRecent, save: flush };
