'use strict';
// snapshot.js — 区块级关键帧快照（Phase 1c · 2026-09-23）
//
// 【为什么要这模块】
//   Phase 1a 已把 flushAllState 频率从"只关机"提升到"每 10 分钟"——解决了"进程崩丢世界态"的 P0。
//   但 flushAllState 的产物只是**一层薄备份**：崩了之后只能"回到最后一次 flush 的完整世界"，
//   不能"选一个你想要的时间点"，也不能"验证世界态没被篡改/损坏"。
//   本模块在此之上加一层**关键帧快照**：把 .data/world/ 整个目录冻结为一份只读历史版本。
//
// 【快照结构】
//   snapshots/
//   ├─ keyframe_00000001/          # 快照目录名 = keyframe_<计数器>（递增，防时间戳碰撞）
//   │   ├─ meta.json               # { kf, createdAt, fileCount, sha1Hash }
//   │   ├─ world/                  # .data/world/ 的完整拷贝
//   │   │   ├─ players/*.json
//   │   │   ├─ fauna.json
//   │   │   ├─ ⛔ audit.log **不在**（P1 定案 A：审计永不参与回滚，见下）
//   │   │   └─ ...（flushAllState 落的 18 个模块全在这）
//   │   └─ ...
//   ├─ keyframe_00000002/
//   └─ ...
//
// 【★ P1 定案（2026-09-24 · 用户选 A）：审计日志排除在快照之外】
//   冲突：`audit.js` 声明自己是 append-only、永不修改永不删除（历史审计是运维需求）；
//         而快照若把 `audit.log` 一起拷走，`rollbackTo()` 就会把审计历史**倒退抹掉**——
//         而"崩了能追溯因果"正是审计存在的唯一理由，两者目标相反。
//         附带害处：log 只增不减，12 份快照各存一份完整拷贝 ⇒ 磁盘线性膨胀。
//   定案：**A —— 快照排除 `audit.log`**。三条配套动作，缺一不可：
//     ① `copyDirSync` 跳过排除表 ⇒ 快照里根本没有 audit.log；
//     ② `computeHash` 同样跳过 ⇒ 哈希里也不含它（防"拷贝改了、哈希没改"的分裂）；
//     ③ `rollbackTo` **把当前 audit.log 原样带回**新 world/ ⇒ 审计连续，不随回滚倒退
//        （少了这条会变成"回滚后审计文件直接消失"，比回退更糟）。
//   ⛔ 别把它加回来。要改先读 `docs/00-定档与spec/新架构适配评估与开发思路-2026-09-24.md` P1 与 AGENTS.md §3.5。
//
// 【与 Phase 1a 的关系】
//   · Phase 1a 的定期 flushAllState 是快照的前置条件——快照 = flushAllState + 目录拷贝 + 哈希计算。
//   · 触发顺序：flushAllState → captureKeyframe → purgeOldSnapshots。
//   · 快照**不是日常落盘**——日常落盘还是 Phase 1a 的每 10 分钟 flushAllState。
//     快照是**历史版本**，生成后永不修改。
//
// 【定期触发】
//   分钟 tick 每 SNAPSHOT_INTERVAL_SEC（默认 1800 = 30 分钟）触发一次。
//   间隔由 config.persistence.keyframeIntervalSec 控制。与 flushAllState 间隔解耦——
//   flush 每 10 分钟跑，快照每 30 分钟跑，意味着一份快照包含了 3 次 flush 的累积。
//
// 【保留策略】
//   默认保留最近 12 份关键帧（约 6 小时）。更老的自动删。
//   由 config.persistence.maxKeyframes 控制。0 = 不删。
//
// 【CRC / 哈希】
//   meta.json 里存 sha1Hash——对快照目录下所有可读文本文件（JSON / .log / .jsonl）
//   按路径排序后拼接内容，算 SHA1。加载时重算一遍比对。
//   md5 太慢不做，SHA1 足够防篡改和文件损坏（不是加密安全，是数据完整性）。
//
// 【回滚】
//   本模块**只做快照 + 验证 + 回滚函数**。回滚调用方（admin 后台）在确认后调
//   `rollbackTo(keyframeNum)`，内部：备份当前 → 恢复快照 → 重启（由调用方负责）。
//   ⛔ **回滚是运维操作，禁止玩家触发**。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dataRoot } = require('./_dataRoot');
const persist = require('./store');

const SNAPSHOTS_DIR = path.join(dataRoot(), 'snapshots');
const WORLD_DIR = path.join(dataRoot(), 'world');

// ★ P1 定案 A：**审计日志不进快照**（理由见文件头「P1 定案」）。
//   加名字到这里 = 它既不进快照、也不参与哈希、也不参与回滚。
const EXCLUDE_FROM_SNAPSHOT = new Set(['audit.log']);

let _keyframeCounter = 0;  // 内存计数器，启动时扫现有快照目录取最大 + 1

function ensureSnapshotsDir() {
  if (!fs.existsSync(SNAPSHOTS_DIR)) fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
}

/** 扫现有快照目录，确定下一个 keyframe 编号 */
function initCounter() {
  if (_keyframeCounter > 0) return;
  ensureSnapshotsDir();
  let maxN = 0;
  for (const entry of fs.readdirSync(SNAPSHOTS_DIR)) {
    const m = /^keyframe_(\d+)$/.exec(entry);
    if (m) { const n = parseInt(m[1], 10); if (n > maxN) maxN = n; }
  }
  _keyframeCounter = maxN + 1;
}

/** 深度复制目录（sync，足够快——< 500 文件 × JSON，几百 KB） */
function copyDirSync(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    // ★ P1：审计日志不进快照（append-only 的历史不该被回滚倒退，也不该被复制 12 份）
    if (EXCLUDE_FROM_SNAPSHOT.has(entry.name)) continue;
    if (entry.name === 'players') {
      // players/ 是子目录，里面可能有约 11 个 JSON，递归
      copyDirSync(path.join(src, 'players'), path.join(dst, 'players'));
      continue;
    }
    if (entry.isDirectory()) {
      copyDirSync(path.join(src, entry.name), path.join(dst, entry.name));
    } else if (entry.isFile()) {
      fs.copyFileSync(path.join(src, entry.name), path.join(dst, entry.name));
    }
  }
}

/** 算快照的 SHA1——**只算 kfDir/world/ 子目录**（排除根目录的 meta.json）
 * 为什么：meta.json 是"快照的标签"，不是快照的数据。
 * captureKeyframe 时 hash 在 meta.json 写入前计算；verifyHash 时 meta.json 已存在——
 * 如果 hash 包含 meta.json，二者不一致，自匹配测试通不过。 */
function computeHash(snapshotDir) {
  const worldDir = path.join(snapshotDir, 'world');
  if (!fs.existsSync(worldDir)) return '';
  const files = [];
  function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      // ★ P1：与 copyDirSync 同一张排除表——哈希里也不含被排除的文件
      //   （否则会出现"拷贝改了、哈希没跟着改"的分裂状态）
      if (EXCLUDE_FROM_SNAPSHOT.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && /\.(json|log|jsonl|txt)$/.test(e.name)) files.push(full);
    }
  }
  walk(worldDir);
  files.sort();
  const h = crypto.createHash('sha1');
  for (const f of files) {
    try { h.update(fs.readFileSync(f, 'utf8')); } catch {}
  }
  return h.digest('hex');
}

/**
 * 触发一次关键帧快照。
 *
 * 前置条件：调用方应先确保 flushAllState() 已执行（磁盘文件是最新的）。
 * 本函数**不自己调 flushAllState**——Phase 1a 已经有定期 flush，让调用方决定何时 flush 更灵活。
 *
 * @returns {{ ok: boolean, keyframe: number, meta: object, error?: string }}
 */
function captureKeyframe() {
  initCounter();
  ensureSnapshotsDir();

  const kf = _keyframeCounter++;
  const kfStr = String(kf).padStart(8, '0');  // keyframe_00000001
  const kfDir = path.join(SNAPSHOTS_DIR, `keyframe_${kfStr}`);

  try {
    // 1. 复制 .data/world/ → kfDir/world/
    fs.mkdirSync(kfDir);
    copyDirSync(WORLD_DIR, path.join(kfDir, 'world'));

    // 2. 算哈希
    const hash = computeHash(kfDir);

    // 3. 写 meta.json（快照目录自己的，不放在 world/ 里）
    const fileCount = countFiles(kfDir);
    const meta = {
      keyframe: kf,
      dir: `keyframe_${kfStr}`,
      createdAt: Date.now(),
      fileCount,
      sha1Hash: hash
    };
    // 写 meta.json（快照目录元数据，不进 flushAllState；用 persist 原子写）
    const metaPath = path.join(kfDir, 'meta.json');
    persist.writeJsonAtomic(metaPath, meta, '[snapshot] 关键帧 meta');

    return { ok: true, keyframe: kf, meta };
  } catch (e) {
    // 失败清理半成品
    try { fs.rmSync(kfDir, { recursive: true, force: true }); } catch {}
    return { ok: false, keyframe: kf, error: e.message };
  }
}

function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) n += countFiles(full);
    else n++;
  }
  return n;
}

/** 删除超过 keep 份的老快照。keep=0 → 不删。 */
function purgeOldSnapshots(keep) {
  if (keep <= 0) return 0;
  ensureSnapshotsDir();
  const names = fs.readdirSync(SNAPSHOTS_DIR)
    .filter(n => /^keyframe_\d+$/.test(n))
    .sort();
  if (names.length <= keep) return 0;
  const toDelete = names.slice(0, names.length - keep);
  for (const n of toDelete) {
    try { fs.rmSync(path.join(SNAPSHOTS_DIR, n), { recursive: true, force: true }); } catch {}
  }
  return toDelete.length;
}

/** 列出所有快照（按时间排序，新→旧） */
function listSnapshots() {
  ensureSnapshotsDir();
  const names = fs.readdirSync(SNAPSHOTS_DIR)
    .filter(n => /^keyframe_\d+$/.test(n))
    .sort((a, b) => b.localeCompare(a));  // 倒序
  return names.map(name => {
    const kfDir = path.join(SNAPSHOTS_DIR, name);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(path.join(kfDir, 'meta.json'), 'utf8')); } catch {}
    let size = 0;
    try { size = totalSize(kfDir); } catch {}
    return { name, meta, size };
  });
}

function totalSize(dir) {
  let s = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) s += totalSize(full);
    else s += fs.statSync(full).size;
  }
  return s;
}

/**
 * 验证某个快照的 SHA1。返回 { ok, expect, actual }。
 */
function verifyHash(name) {
  const kfDir = path.join(SNAPSHOTS_DIR, name);
  const metaPath = path.join(kfDir, 'meta.json');
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return { ok: false, reason: 'no_meta' }; }
  const actual = computeHash(kfDir);
  return { ok: actual === meta.sha1Hash, expect: meta.sha1Hash, actual };
}

/**
 * 回滚到指定快照。**运维操作，禁止玩家触发**。
 *
 * 流程：
 *   1. 找到快照目录
 *   2. 验证快照哈希（不过就拒绝）
 *   3. 把当前 .data/world/ 重命名为 world.pre_rollback_<ts>（保留回滚点）
 *   4. 把快照里的 world/ 复制到 .data/world/
 *   5. 返回 { ok, rollbackBackup: ..., note: '进程需重启以加载新状态' }
 *
 * ⛔ 不自己重启进程——调用方（admin 后台 / operator）负责重启。
 *    回滚后进程内存里的还是旧状态，必须重启。
 */
function rollbackTo(name) {
  const kfDir = path.join(SNAPSHOTS_DIR, name);
  if (!fs.existsSync(kfDir)) return { ok: false, error: `快照不存在：${name}` };
  const v = verifyHash(name);
  if (!v.ok) return { ok: false, error: `快照哈希不匹配：期望 ${v.expect}，实际 ${v.actual}` };

  const ts = Date.now();
  const backup = path.join(dataRoot(), `world.pre_rollback_${ts}`);
  try {
    // 1. 当前 world → 备份（先 flushAllState 确保磁盘是最新的，但调用方应已调过）
    fs.renameSync(WORLD_DIR, backup);
    // 2. 快照 world/ → 新 .data/world/
    copyDirSync(path.join(kfDir, 'world'), WORLD_DIR);
    // 3. ★ P1：把 audit.log **原样带回**新的 world/ —— 审计是 append-only 的连续历史，
    //    不参与回滚、也不该因为回滚而消失（快照里没有它，不搬回来就没了）。
    const bakAudit = path.join(backup, 'audit.log');
    if (fs.existsSync(bakAudit)) {
      try { fs.copyFileSync(bakAudit, path.join(WORLD_DIR, 'audit.log')); } catch {}
    }
    return {
      ok: true,
      rollbackBackup: backup,
      snapshot: name,
      note: '进程需重启以加载回滚后的世界状态'
    };
  } catch (e) {
    // 失败恢复：把备份挪回来（如果还没动的话）
    try {
      if (!fs.existsSync(WORLD_DIR) && fs.existsSync(backup)) {
        fs.renameSync(backup, WORLD_DIR);
      }
    } catch {}
    return { ok: false, error: e.message };
  }
}

module.exports = {
  captureKeyframe,
  purgeOldSnapshots,
  listSnapshots,
  verifyHash,
  rollbackTo,
  // 暴露给 index.js 做存根占位（快照落盘不是持续任务，是定期触发）
  save: () => {}
};
