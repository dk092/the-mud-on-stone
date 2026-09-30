'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_persistence.js
// 验证「施工 / 打制进度跨重启持久化」：
//   1) 进行中的 building（落石陷阱）与 craft（石斧）能随玩家存档落盘，重启后仍在；
//   2) 重启时把起始时间戳顺延"离线时长"，真实停机期间进度冻结——
//      回归后从离开处续作，既不白送、也不丢失。
//
// 用假时钟控制 Date.now，使"已挖 X 分钟 + 停机 D 分钟"可确定性复现。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJ = path.join(__dirname, '..');

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
const DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// —— 假时钟 ——
let FAKE = 1_700_000_000_000; // 固定锚点，便于推理
const REAL_NOW = Date.now;
Date.now = () => FAKE;
const REAL_RAND = Math.random;
Math.random = () => 0.99; // 杜绝工序失败分支干扰 stageIndex 判定（保证确定性推进）

const world = require(path.join(PROJ, 'world'));
world.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

// 进入一名测试角色
const r = world.enterWorld({ name: '持', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
assert(!!p, '测试角色进入世界');

// ===== 设定"进行中"的施工与打制 =====
const W = 25 * 60 * 1000;   // 真实已施工 25 分钟（落石 stage1 搭石台=20min，已进 stage2）
const D = 10 * 60 * 1000;   // 模拟服务器停机 10 分钟
const bStart = FAKE - W;    // 施工开始于 W 分钟前（假时钟）
const cStart = FAKE - 90 * 60 * 1000; // 石斧已打 90 分钟（craftMs=3h，进度 0.5）

p.building = {
  type: 'deadfall', stageIndex: 1, stageStartedAt: bStart, startedAtStage: 1,
  auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0
};
p.craft = {
  type: 'stone_axe', startedAt: cStart, durationMs: 3 * 3600 * 1000,
  stage: 0, spendPebble: 2, spendFlint: 3, failures: 0
};
p.materials = { pebble: 99, flint: 99, wood: 99, rope: 99 }; // 备足，避免崩刃导致提前报废
world.savePlayer(p); // 写盘（lastSeen = 当前假时钟 FAKE）

// 落盘后再读一次，确认存档里确有 building / craft（① 持久化基础）
const file = path.join(DATA_DIR, 'world', 'players', id + '.json');
const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
assert(onDisk.building && onDisk.building.type === 'deadfall', 'building 已落盘（重启前）');
assert(onDisk.craft && onDisk.craft.type === 'stone_axe', 'craft 已落盘（重启前）');

// ===== 模拟"重启"：假时钟推进 D 分钟，重新从磁盘加载 =====
FAKE += D;
world.state.players.delete(id); // 清内存，逼 enterWorld 走"存档兜底回归"分支
world.enterWorld(null, { playerId: id }); // 该分支应用 freezeWorkDuringOffline
const re = world.state.players.get(id);
assert(!!re, '重启后角色从磁盘重新加载');

// ② 冻结：起始时间戳应被顺延停机时长
assert(re.building.stageStartedAt === bStart + D, '施工 stageStartedAt 顺延停机时长（进度冻结，不外送）');
assert(re.craft.startedAt === cStart + D, '打制 startedAt 顺延停机时长（进度冻结，不外送）');

// ③ 续作正确：elapsed 只算真实施工时长，不含停机
//    施工：25min 内 stage1(20min) 完成 → 停在 stage2；不应再多推进
world.tickConstruction([re]);
assert(re.building.stageIndex === 2, '施工续作：stage1 完成、停在 stage2（未被停机时长白送）');

//    打制：90min / 3h = 0.5 → 通过 0.25(剥毛坯) 与 0.50(修形) 两个节点 → stage=2
world.tickTasks();
assert(re.craft && re.craft.stage === 2, '打制续作：到达 stage2（未被停机时长白送）');

// ===== 反向对照（无冻结会怎样）：直接注释掉 freezeWorkDuringOffline 时，上面两处应分别为 3 / 3 =====
// （此处仅记录期望值，不运行时强校验实现细节）
console.log('对照：若无冻结，elapsed 将含停机 → 施工 stageIndex=3、打制 stage=3（白送一整道工序）');

Date.now = REAL_NOW;
Math.random = REAL_RAND;

if (process.exitCode) { console.log('\nPERSISTENCE VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nPERSISTENCE VERIFY: ALL OK ✅');
