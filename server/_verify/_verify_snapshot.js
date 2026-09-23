'use strict';
// _verify_snapshot.js — 关键帧快照（Phase 1c）行为验证
// ----------------------------------------------------------------------
// 覆盖点：
//   ① captureKeyframe → 快照目录存在 + meta.json 正确 + world/ 完整拷贝
//   ② computeHash / verifyHash → 自匹配通过 + 手动篡改后失败
//   ③ listSnapshots → 列出所有 + 倒序
//   ④ purgeOldSnapshots(keep) → 删老的留新的
//   ⑤ 回滚流程：备份当前 → 恢复快照 → 验证（只测试文件系统层，不重启进程）
//   ⑥ flushAllState 里 snapshot.save 是空存根（快照由 index.js 定期触发）
// ----------------------------------------------------------------------
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// 启动最小世界（需要 world 模块加载 map.json 等静态资源）
const world = require('../world');
const snapshot = require('../snapshot');
const { dataRoot } = require('../_dataRoot');

const ok = (name, cond, extra) => {
  console.log((cond ? '  OK   ' : '  FAIL ') + name + (extra ? '  — ' + extra : ''));
  if (!cond) process.exitCode = 1;
};

// 先初始化世界（加载 map / 种子角色）
world.init();

// 触发一次 flushAllState（让磁盘上有内容可供快照）
// 注意：不 require index.js 的 flushAllState——用 world.savePlayer + world.saveResources 手工存
// （index.js 依赖 express/socket 全套启动，太重）
function miniFlush() {
  for (const p of world.state.players.values()) world.savePlayer(p);
  world.saveResources();
  // 存一些假模块到 world 目录（模拟其他 flushAllState 存的文件）
  const persist = require('../store');
  persist.writeJsonAtomic(
    path.join(dataRoot(), 'world', 'fauna.json'),
    { savedAt: Date.now(), herds: world.state.players.size },
    '[snapshot-test] fauna'
  );
  persist.writeJsonAtomic(
    path.join(dataRoot(), 'world', 'ecology.json'),
    { savedAt: Date.now() },
    '[snapshot-test] ecology'
  );
}

miniFlush();

// ======================================================================
console.log('== 1. captureKeyframe → 目录存在 + meta 完整 ==');
{
  const r = snapshot.captureKeyframe();
  ok('capture 返回 ok=true', r.ok);
  ok('keyframe 是正整数', r.keyframe >= 1);
  ok('meta 存在', r.meta);
  ok('meta.fileCount > 0', r.meta.fileCount > 0, '=' + r.meta.fileCount);
  ok('meta.sha1Hash 是 40 字符 hex', /^[0-9a-f]{40}$/.test(r.meta.sha1Hash));

  const kfDir = path.join(dataRoot(), 'snapshots', r.meta.dir);
  ok('快照目录存在', fs.existsSync(kfDir));
  ok('world/ 子目录存在', fs.existsSync(path.join(kfDir, 'world')));
  ok('meta.json 存在', fs.existsSync(path.join(kfDir, 'meta.json')));

  // 验证快照里真的有 players（种子角色应该在）
  const playersDir = path.join(kfDir, 'world', 'players');
  ok('players/ 目录存在（种子角色存档）', fs.existsSync(playersDir));
}

// ======================================================================
console.log('== 2. 多次快照 → 编号递增 + listSnapshots 倒序 ==');
{
  miniFlush();  // 确保磁盘最新
  const r2 = snapshot.captureKeyframe();
  miniFlush();
  const r3 = snapshot.captureKeyframe();

  ok('keyframe 编号递增', r3.keyframe > r2.keyframe);

  const list = snapshot.listSnapshots();
  ok('listSnapshots 返回数组', Array.isArray(list));
  ok('至少 3 份', list.length >= 3, 'n=' + list.length);

  // 倒序：第一份应该是最后生成的（keyframe_数字最大）
  const nums = list.map(s => parseInt(s.name.split('_')[1], 10));
  ok('倒序排列', nums.every((n, i) => i === 0 || n <= nums[i - 1]));
}

// ======================================================================
console.log('== 3. verifyHash → 自匹配通过 + 篡改后失败 ==');
{
  const list = snapshot.listSnapshots();
  const latest = list[0];
  ok('有快照可验', !!latest);

  const v = snapshot.verifyHash(latest.name);
  ok('自匹配通过', v.ok, v.ok ? '' : `expect=${v.expect} actual=${v.actual}`);

  // 篡改快照里的 fauna.json → hash 应该失败
  const faunaPath = path.join(dataRoot(), 'snapshots', latest.name, 'world', 'fauna.json');
  if (fs.existsSync(faunaPath)) {
    const orig = fs.readFileSync(faunaPath, 'utf8');
    fs.writeFileSync(faunaPath, orig.replace('"herds"', '"herds_TAMPERED"'));
    const v2 = snapshot.verifyHash(latest.name);
    ok('篡改后校验失败', !v2.ok);
    // 恢复
    fs.writeFileSync(faunaPath, orig);
  } else {
    console.log('  SKIP 篡改测试（无 fauna.json 可改）');
  }
}

// ======================================================================
console.log('== 4. purgeOldSnapshots(keep=2) → 只留 2 份最新 ==');
{
  const before = snapshot.listSnapshots().length;
  ok('至少 3 份可清理', before >= 3, 'before=' + before);

  const purged = snapshot.purgeOldSnapshots(2);
  ok('返回删除数量', purged >= before - 2, `purged=${purged}`);

  const after = snapshot.listSnapshots().length;
  ok('清理后 ≤ 2 份', after <= 2, 'after=' + after);

  // 保留最新的两份
  const keptNames = snapshot.listSnapshots().map(s => s.name);
  const maxKf = parseInt(keptNames[0].split('_')[1], 10);
  const minKf = parseInt(keptNames[keptNames.length - 1].split('_')[1], 10);
  ok('保留的是最新编号', maxKf > minKf);
}

// ======================================================================
console.log('== 5. purgeOldSnapshots(keep=0) → 不删 ==');
{
  const before = snapshot.listSnapshots().length;
  const purged = snapshot.purgeOldSnapshots(0);
  ok('keep=0 → 返回 0（不删）', purged === 0);
  const after = snapshot.listSnapshots().length;
  ok('文件数没变', after === before, `before=${before} after=${after}`);
}

// ======================================================================
console.log('== 6. rollbackTo → 文件系统层备份 + 恢复（不重启进程）==');
{
  // 先生成一份可回滚的快照
  miniFlush();
  const r = snapshot.captureKeyframe();
  ok('有回滚目标', r.ok);
  const target = snapshot.listSnapshots()[0];

  // 先在当前 world 目录下写一个标记文件
  const markerPath = path.join(dataRoot(), 'world', 'pre_rollback_marker.json');
  fs.writeFileSync(markerPath, JSON.stringify({ ts: Date.now(), marker: 'current' }));
  ok('标记文件已写入', fs.existsSync(markerPath));

  const rb = snapshot.rollbackTo(target.name);
  ok('rollback 返回 ok=true', rb.ok, rb.error || '');
  ok('有回滚路径', rb.rollbackBackup && rb.rollbackBackup.includes('pre_rollback'));

  // 验证：world 目录应该恢复到快照状态（标记文件被覆盖/删除）
  ok('回滚后标记文件应该已消失', !fs.existsSync(markerPath));

  // 回滚后的 world 目录应该有快照里的 fauna.json
  const faunaAfter = path.join(dataRoot(), 'world', 'fauna.json');
  ok('回滚后 fauna.json 存在（来自快照）', fs.existsSync(faunaAfter));

  // 回滚备份目录应该存在（含标记文件）
  ok('备份目录存在', fs.existsSync(rb.rollbackBackup));
  ok('备份目录里有 pre_rollback_marker', fs.existsSync(path.join(rb.rollbackBackup, 'pre_rollback_marker.json')));
}

// ======================================================================
console.log('== 7. 回滚到不存在的快照 → 返回 ok=false ==');
{
  const rb = snapshot.rollbackTo('keyframe_99999999');
  ok('不存在的快照被拒', rb.ok === false);
  ok('有 error 字段', rb.error && rb.error.length > 0);
}

// ======================================================================
console.log('== 8. snapshot.save 是空存根（flushAllState 统一调）==');
{
  ok('snapshot.save 是函数', typeof snapshot.save === 'function');
  // 不应该有副作用（空函数）
  snapshot.save();
}

// ======================================================================
console.log('== 9. ★ P1 定案 A：审计日志不进快照、且不随回滚倒退 ==');
{
  const WORLD_DIR = path.join(dataRoot(), 'world');
  const auditPath = path.join(WORLD_DIR, 'audit.log');
  fs.mkdirSync(WORLD_DIR, { recursive: true });
  fs.writeFileSync(auditPath, '{"ts":1,"pid":"p","cmd":"x","ok":true}\n');
  const before = fs.readFileSync(auditPath, 'utf8');

  const r = snapshot.captureKeyframe();
  ok('captureKeyframe 成功', r.ok, r.error || '');
  const kfDir = path.join(dataRoot(), 'snapshots', r.meta.dir);
  ok('★ 快照里没有 audit.log（排除表生效）', !fs.existsSync(path.join(kfDir, 'world', 'audit.log')));
  ok('快照里仍有 world/ 其它内容（没把整个世界一起排除掉）',
     fs.existsSync(path.join(kfDir, 'world')) && fs.readdirSync(path.join(kfDir, 'world')).length > 0);

  // 回滚：audit.log 必须被原样带回 —— 既不能消失，也不能被倒退
  const rb = snapshot.rollbackTo(r.meta.dir);
  ok('rollback 成功', rb.ok, rb.error || '');
  ok('★ 回滚后 audit.log 仍在（不会因"快照里没有"而被连带抹掉）', fs.existsSync(auditPath));
  if (fs.existsSync(auditPath)) {
    ok('★ 回滚后 audit.log 内容不变（审计是 append-only，不随回滚倒退）',
       fs.readFileSync(auditPath, 'utf8') === before);
  }
}

// ======================================================================
console.log('\n== _verify_snapshot 完成 ==');
if (process.exitCode) console.log('FAIL ❌');
else console.log('ALL OK ✅');
