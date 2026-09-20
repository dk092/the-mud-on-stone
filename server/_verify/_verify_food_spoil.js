// _verify_food_spoil.js
// 验证「背包食物腐败计时」：
//   1) life.isFoodSpoiled 按类别 + 收储时长判定（野果10h / 鱼6h / 兽肉24h）；
//   2) 行囊双档标注"发馊"；
//   3) 进食腐坏物 → 致病 + 扣健康（且不补饥）；
//   4) 'any' 进食优先挑未腐坏的，实在没有才吃腐坏的（兜底）。
//
// 用假时钟控制 Date.now，使"收储 X 小时"可确定性复现。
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
let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;

const world = require(path.join(PROJ, 'world'));
const life = require(path.join(PROJ, 'life'));
world.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

// 进入一名测试角色
const r = world.enterWorld({ name: '诺', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
assert(!!p, '测试角色进入世界');

const H = 3600 * 1000;
// 手动布置背包：兽肉(超时，应发馊) / 野果(新鲜) / 烤鱼(超时，应发馊)
p.inventory = [
  { type: 'food', kind: 'meat',  label: '兽肉', portions: 2, storedAt: FAKE - 30 * H },
  { type: 'food', kind: 'berry', label: '野果', portions: 1, storedAt: FAKE - 5 * H },
  { type: 'food', kind: 'fish',  label: '烤鱼', portions: 1, storedAt: FAKE - 7 * H }
];

// ===== 1) isFoodSpoiled 判定 =====
assert(life.isFoodSpoiled('meat',  FAKE - 30 * H, FAKE) === true,  '兽肉存放 30h（>24h）判定为发馊');
assert(life.isFoodSpoiled('berry', FAKE - 5 * H,  FAKE) === false, '野果存放 5h（<10h）判定为新鲜');
assert(life.isFoodSpoiled('fish',  FAKE - 7 * H,  FAKE) === true,  '烤鱼存放 7h（>6h）判定为发馊');
assert(life.isFoodSpoiled('meat',  FAKE - 1 * H,  FAKE) === false, '兽肉存放 1h（<24h）判定为新鲜');

// ===== 2) 行囊标注"发馊" =====
let inv = world.command(id, '行囊');
assert(inv && Array.isArray(inv.lines), '行囊查询返回 lines');
const invText = inv.lines.join(' ');
assert(invText.includes('发馊'), '行囊文案标注了"发馊"（兽肉/烤鱼）');

// ===== 3) 'any' 优先挑新鲜的吃（应吃下野果，不致病） =====
const beforeIll = p.life.illness;
let eat1 = world.command(id, '吃一口');
assert(eat1 && eat1.ok, "'any' 进食成功");
assert(p.life.illness === beforeIll && !p.life.illness, "'any' 挑到新鲜野果，未致病");
assert(!eat1.message.includes('发馊'), "'any' 进食新鲜食物文案不含'发馊'");
assert(!p.inventory.some(i => i.kind === 'berry'), '新鲜野果被吃光后从背包移除');

// ===== 4) 指定吃腐坏兽肉 → 致病 + 扣健康 =====
const hpBefore = p.life.health;
let eat2 = world.command(id, '吃肉');
assert(eat2 && eat2.ok, '吃肉指令成功（即便已发馊也会吃下）');
assert(eat2.message.includes('发馊'), '吃下腐坏兽肉文案提示发馊');
assert(p.life.illness === true, '吃下腐坏兽肉导致染病（illness=true）');
assert(p.life.health < hpBefore, '吃下腐坏兽肉扣减健康');

// ===== 5) 无新鲜食物时 'any' 兜底吃腐坏的 =====
let eat3 = world.command(id, '吃一口');
assert(eat3 && eat3.ok, "'any' 兜底进食成功");
assert(eat3.message.includes('发馊'), "'any' 在无新鲜食物时兜底吃下腐坏物，文案提示发馊");

// ===== 6) 连坐修复：新采食物不并入已馊批次（不继承旧 storedAt 被判馊） =====
p.inventory = [{ type: 'food', kind: 'berry', label: '野果', portions: 1, storedAt: FAKE - 30 * H }]; // 先放一份已馊野果
world.addFoodToBag(p, 'berry', '野果', 2); // 再新采 2 份新鲜野果
const batches = p.inventory.filter(i => i.type === 'food' && i.kind === 'berry');
assert(batches.length === 2, '连坐修复：新采野果另起一批，与已馊批次分开（共 2 条）');
const freshBatch = batches.find(b => !life.isFoodSpoiled(b.kind, b.storedAt, FAKE));
assert(freshBatch && freshBatch.portions === 2, '连坐修复：新批次为 2 份且判定新鲜（未继承旧 storedAt）');
const spoiledBatch = batches.find(b => life.isFoodSpoiled(b.kind, b.storedAt, FAKE));
assert(spoiledBatch && spoiledBatch.portions === 1, '连坐修复：旧已馊批次保持 1 份、仍判馊');

// ===== 7) 合并次序修复：已馊批次排在前面时，新采新鲜食物仍并入已有的新鲜批次（不另起碎片） =====
p.inventory = [
  { type: 'food', kind: 'berry', label: '野果', portions: 1, storedAt: FAKE - 30 * H }, // 已馊批次在前
  { type: 'food', kind: 'berry', label: '野果', portions: 3, storedAt: FAKE - 1 * H }   // 新鲜批次在后
];
world.addFoodToBag(p, 'berry', '野果', 2); // 再新采 2 份新鲜野果
const ordered = p.inventory.filter(i => i.type === 'food' && i.kind === 'berry');
assert(ordered.length === 2, '合并次序修复：已馊批次在前时，新采野果并入已有新鲜批次（仍 2 条，不碎片）');
const freshMerged = ordered.find(b => !life.isFoodSpoiled(b.kind, b.storedAt, FAKE));
assert(freshMerged && freshMerged.portions === 5, '合并次序修复：新鲜批次由 3 份合并为 5 份（未另起一份）');
const stillSpoiled = ordered.find(b => life.isFoodSpoiled(b.kind, b.storedAt, FAKE));
assert(stillSpoiled && stillSpoiled.portions === 1, '合并次序修复：已馊批次保持 1 份、未被动到');

Date.now = REAL_NOW;
if (process.exitCode) { console.log('\nFOOD SPOIL VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nFOOD SPOIL VERIFY: ALL OK ✅');
