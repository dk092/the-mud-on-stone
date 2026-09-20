'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_food_spoil.js
// 验证「背包食物腐败计时」：
//   1) life.isFoodSpoiled 按类别 + 收储时长判定（野果10h / 鱼6h / 兽肉24h）——不传气温时走基准时长；
//   2) 行囊双档标注"发馊"；
//   3) 进食腐坏物 → 致病 + 扣健康（且不补饥）；
//   4) 'any' 进食优先挑未腐坏的，实在没有才吃腐坏的（兜底）；
//   5) 连坐修复 / 合并次序修复（新采食物不并入已馊批次、也不另起碎片）。
//
// ⚠️ v0.5.2 起背包腐坏**也读环境气温**（原先只有 carcass/larder 读了，world 里 7 处漏传 → 冬季把肉揣兜里 24h 就馊）。
//    所以本测试必须把"季节 + 地点"钉死，否则断言不可复现：统一放在**南境夏季**（≈20℃），
//    此时腐坏倍率 0.6 —— 上面那些阈值（30h 肉 / 7h 鱼 判馊，5h 果 判新鲜）依然成立。
//    冬季的"冻着不坏"与"转移不洗白"另在文件末尾第 8 段单独验。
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

// —— 假时钟（固定在南境夏季：腐坏按环境气温缩放，季节/地点必须钉死才可复现）——
let FAKE = new Date(2026, 6, 15, 12).getTime();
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

// 把温区钉死：中部夏季 = 14℃（地理偏移 0），此时腐坏倍率 4^((10−14)/10) ≈ 0.574 ——
// 恰好让原始阈值全部成立：肉 13.8h(<30h 判馊) / 鱼 3.4h(<7h 判馊) / 果 5.7h(>5h 仍新鲜)。
p.x = 400; p.y = 240;
const AMB = world.ambientHere(p);
assert(AMB >= 12 && AMB <= 15, `测试点在中部夏季暖处（实测 ${AMB}℃，本段断言依赖此温区）`);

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

// ===== 8) v0.5.2：携带环境按气温结算 + 转移不洗白 =====
//   修的是一个真漏洞：v0.5.0 加了温度相关腐坏，却只用在 carcass / larder 上，
//   world.js 里 7 处 isFoodSpoiled 全没传 tempC ——
//   于是"地上零下二十几度的肉能放 60 天，揣进同一片雪地里的皮囊 24 小时就馊"。
{
  // 夏季中部（测试点）vs 严冬北境：同一个"30 小时前的肉"，判定必须相反
  const WINTER = new Date(2026, 0, 15, 12).getTime();
  const northPos = { x: 400, y: 100 };
  const tSummer = world.ambientHere(p, FAKE);
  const tWinterN = world.ambientHere(northPos, WINTER);
  assert(tWinterN <= 0, `北境严冬在冰点以下（实测 ${tWinterN}℃）`);
  assert(tWinterN < tSummer, `严冬北境远比夏季中部冷（${tWinterN}℃ vs ${tSummer}℃）`);

  const aged = FAKE - 30 * H;
  assert(life.isFoodSpoiled('meat', aged, FAKE, { tempC: tSummer }) === true, '暖天：30h 前的肉判发馊');
  assert(life.isFoodSpoiled('meat', aged, FAKE, { tempC: tWinterN }) === false,
         `严冬：同一份肉冻着不坏（${tWinterN}℃）——修复前它会被误判成馊`);

  // 转移不洗白：肉在皮囊 → 拖架 → 皮囊搬一圈，storedAt 必须原样保留
  p.inventory = [{ type: 'food', kind: 'meat', label: '兽肉', portions: 6, storedAt: aged }];
  const tv = world.transport.craft(p);
  world.command(id, '装架');
  assert(world.transport.loadSummary(tv).meat === 6, '封冻的肉能装上拖架');
  const off = world.command(id, '卸架');        // 不在仓边 → 卸回皮囊
  assert(off && off.ok, '卸架成功');
  const back = (p.inventory || []).find(i => i.type === 'food' && i.kind === 'meat');
  assert(!!back, '卸架后肉回到皮囊');
  assert(!!back && Math.abs(back.storedAt - aged) < 1000,
         '卸架没有把收储时刻重置成"刚到手的"（否则反复存取 = 无限保鲜）');
}

Date.now = REAL_NOW;
if (process.exitCode) { console.log('\nFOOD SPOIL VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nFOOD SPOIL VERIFY: ALL OK ✅');
