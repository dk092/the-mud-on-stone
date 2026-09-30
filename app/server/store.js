'use strict';
// store.js — 持久化原语（全项目**唯一**的落盘入口）
//
// 为什么需要它（P0-3）：
//   原先 16 处落盘各自写成 `fs.writeFileSync(目标, JSON.stringify(x, null, 2))`——
//   **直接写目标文件**。进程若在写盘中途被杀（发版重启 / OOM / SIGKILL / 容器被回收），
//   目标文件就停在半截 ⇒ 下次启动 JSON.parse 失败。
//   更糟的是读取侧大多写成 `catch { return null }`（**静默**）⇒
//   角色档案 / 身份层 / 兽群 / 粮仓就这么"凭空消失"，没有日志、没有痕迹，
//   是线上最难排查的一类事故。
//
// 本模块把这两件事一次做对：
//   · writeJsonAtomic —— 写 `<file>.tmp` → fsync → rename 覆盖。
//     同一文件系统内 rename 是原子操作：观察者要么看到旧的完整文件，要么看到新的完整文件，
//     不存在"半截"的中间态。fsync 必须在 rename **之前**，否则崩溃后可能换上一个空的新文件。
//   · readJson —— 解析失败**不静默**：console.error + 把坏文件另存为
//     `<file>.<时间戳>.corrupt` 留证，然后返回 null（调用方照旧走"没有存档"分支）。
//     0 字节文件单独提示——那正是"写盘被截断"的典型签名。
//
// 铁律：新增任何状态文件，落盘一律走本模块；不要再直接调 `fs.writeFileSync`。
// 静态资源（`map.json` 之类）是只读资产，不属于此列。

const fs = require('fs');

/** 同步等待若干毫秒（rename 在 Windows 上偶发被占用，需要重试时用）。 */
function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* 环境不支持就退化为忙等一次 */ }
}

/**
 * 原子写入 JSON。
 * @param {string} file   目标绝对路径（目录须已存在）
 * @param {*} value       可 JSON 序列化的值
 * @param {string} [label] 日志用标签（如 '[world] 角色存档'）
 */
function writeJsonAtomic(file, value, label) {
  const tag = label || file;
  const tmp = file + '.tmp';
  const text = JSON.stringify(value, null, 2);
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);          // 先落数据再换名，缺这一步等于没原子
  } catch (e) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    throw e;                   // 交给调用方原有的 try/catch（它们会打日志）
  }
  try { fs.closeSync(fd); } catch {}

  // rename 覆盖：POSIX 原子；Windows 走 MoveFileEx(REPLACE_EXISTING)，亦为替换语义。
  // 偶发 EPERM/EBUSY（杀软、索引器、另一进程持有句柄）时重试几次，不降级为直写。
  let lastErr = null;
  for (let i = 0; i < 5; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      lastErr = e;
      if (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES') break;
      sleepMs(5 * (i + 1));
    }
  }
  try { fs.unlinkSync(tmp); } catch {}
  throw lastErr;
}

/**
 * 读取并解析 JSON。**失败不静默**。
 * @param {string} file
 * @param {string} [label]
 * @returns {*|null} 解析结果；文件不存在或已损坏 → null
 */
function readJson(file, label) {
  const tag = label || file;
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;              // 正常：还没有存档
    console.error(`[store] ${tag} 读取失败：${e.message}`);
    return null;
  }

  if (!raw || !raw.trim()) {
    // 空文件 ⇒ 几乎必然是"写盘写到一半被杀"。留证并大声说出来。
    preserve(file, raw);
    console.error(`[store] ${tag} 为空文件（写到一半被杀掉的典型签名）——已留档，本次按「无存档」继续`);
    return null;
  }

  try {
    return JSON.parse(raw);
  } catch (e) {
    const bak = preserve(file, raw);
    console.error(`[store] ${tag} 解析失败：${e.message}；坏文件已留档 ${bak}（${raw.length} 字节），本次按「无存档」继续`);
    return null;
  }
}

/** 把坏文件另存一份，便于事后捞人。返回留档路径（失败则返回 '（留档失败）'）。 */
function preserve(file, raw) {
  const bak = `${file}.${Date.now()}.corrupt`;
  try { fs.writeFileSync(bak, raw); } catch (e) { return '（留档失败：' + e.message + '）'; }
  return bak;
}

module.exports = { writeJsonAtomic, readJson };
