'use strict';
// _verify_hide_crafting.js
// 验证「兽皮获取 → 鞣制 → 衣物」全链路（cloth_craft.md §一～四）：
//   1) 剥皮/刮脂/剥筋三条指令从尸体取料（带副产品产出表）
//   2) 生兽皮入 inventory，带 spoilAt 腐败倒计时（岩洞 72h / 露天 24h）
//   3) 露天尝试鞣制被 caveOnly 拒
//   4) 岩洞分步鞣制（5 步 manualSteps）→ 产物 type='hide', kind='tanned_hide'（非 craftType）
//   5) 分步做斗篷（4 步）→ 产物 type='gear', kind='cloak'（非 craftType）
//   6) 分步做裹腿（3 步）→ 产物 type='gear', kind='leggings'
//   7) 生皮腐败 tick：快进时间后 tickTasks → 生皮自动移除
//   8) 查询兽皮状态指令能正确显示腐败倒计时
//   9) 旧石器分步打制不受影响（回归）

// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

let FAKE = 1_700_000_000_000;
const REAL_NOW = Date.now;
Date.now = () => FAKE;
const REAL_RAND = Math.random;
Math.random = () => 0.99; // > failChance → 不触发崩，保证确定性

const world = require(_vdPath.join(__dirname, '..', 'world'));
const carcass = require(_vdPath.join(__dirname, '..', 'carcass'));
world.init();

let PASS = 0, FAIL = 0;
function assert(cond, msg) {
  if (!cond) { console.error('  FAIL: ' + msg); process.exitCode = 1; FAIL++; }
  else { console.log('  PASS  ' + msg); PASS++; }
}

// —— 测试角色 ——
const r = world.enterWorld({ name: '皮匠', role: 'member' });
const id = r.player.id;
const p = world.state.players.get(id);
assert(!!p, '测试角色进入世界');
p.task = null;   // 清除自动归家引导任务（startGoHome）
p.life.fatigue = 0;

// —— 附近放一具鹿尸（给剥皮/刮脂/剥筋用）——
// 先把玩家移到露天非岩洞位置（x=100,y=100）
p.x = 100; p.y = 100;
const deadDeer = carcass.spawn({ kind: 'deer', x: 102, y: 102, desc: '一具鹿尸' });
assert(!!deadDeer, '鹿尸已创建');
const deerByproduct = carcass.yieldByproduct('deer');
assert(deerByproduct.hide === 1 && deerByproduct.fat === 1 && deerByproduct.sinew === 1,
  `鹿副产品产出 hide/fat/sinew 各 1 (实际 hide=${deerByproduct.hide}, fat=${deerByproduct.fat}, sinew=${deerByproduct.sinew})`);

// —— 需要一把石片才能处理尸体 ——
p.inventory.push({ type: 'stone_flake', quality: 'fair' });

// ============ 1. 剥皮 ============
let flay = world.command(id, '剥皮');
assert(flay && flay.ok === true, '剥皮成功');
assert(p.inventory.some(i => i.type === 'hide' && i.kind === 'raw_hide'), '生兽皮入背包 type=hide kind=raw_hide');
const rawHide = p.inventory.find(i => i.type === 'hide' && i.kind === 'raw_hide');
assert(rawHide && rawHide.spoilAt, '生兽皮带 spoilAt 腐败倒计时');
const spoilHours = Math.round((rawHide.spoilAt - Date.now()) / 3600000);
// 玩家在露天（x=100,y=100 不在岩洞），所以 spoil 应该是 24h
assert(spoilHours === 24, `露天剥皮 → spoilAt = 24h（实际 ${spoilHours}h）`);
assert(deadDeer.flayed === true, '鹿尸标记为已剥皮');

// 再剥一次应被拒
let flayAgain = world.command(id, '剥皮');
assert(flayAgain && flayAgain.ok === false, '已剥过的尸体再剥被拒');

// ============ 2. 刮脂 ============
p.life.fatigue = 0;
let scrapeFat = world.command(id, '刮脂');
assert(scrapeFat && scrapeFat.ok === true, '刮脂成功');
assert((p.materials.fat || 0) >= 1, `materials.fat >= 1（实际 ${p.materials.fat}）`);
assert(deadDeer.fatScraped === true, '鹿尸标记为已刮脂');

// ============ 3. 剥筋 ============
p.life.fatigue = 0;
let stripSinew = world.command(id, '剥筋');
assert(stripSinew && stripSinew.ok === true, '剥筋成功');
assert((p.materials.sinew || 0) >= 1, `materials.sinew >= 1（实际 ${p.materials.sinew}）`);
assert(deadDeer.sinewStripped === true, '鹿尸标记为已剥筋');

// ============ 4. caveOnly 校验：露天鞣制被拒 ============
// 此时玩家在 x=100,y=100（露天），尝试 startCraft('tann_hide')
let tannOutdoor = world.command(id, '鞣制软皮');
// world.command 会返回 startCraft 结果
assert(tannOutdoor && tannOutdoor.ok === false, `露天鞣制被拒（caveOnly），error=${tannOutdoor?.error?.slice?.(0,40) || tannOutdoor?.error || 'null'}`);

// ============ 5. 进入岩洞 → 分步鞣制 ============
// 先把玩家移到一个已知岩洞坐标
// 从世界初始化获取岩洞列表
const shelters = world.getShelters();
assert(shelters.length > 0, `世界有完整岩洞（实际 ${shelters.length}）`);
const cave = shelters[0];
p.x = cave.x; p.y = cave.y;

// 现在玩家在岩洞里，尝试 startCraft('tann_hide') 应该 OK（材料已齐：raw_hide + fat=1）
// 但我们用分步模式走 5 步
const CRAFTS = {
  tann_hide: [
    '清理兽皮，剔除残肉',
    '用石片刮除皮内侧筋膜',
    '涂抹兽脂揉搓皮面',
    '反复拉扯皮张，软化兽皮',
    '岩洞悬挂晾晒兽皮'
  ],
  cloak_hide: [
    '摊开鞣制兽皮，修整边缘',
    '石片在皮上戳穿孔眼',
    '兽筋穿孔，缝合皮边',
    '修剪多余皮料'
  ],
  leggings_hide: [
    '裁切小块兽皮',
    '石片在长条上戳穿孔眼',
    '兽筋缝合，做成绑腿'
  ]
};

// 分步鞣制：走 5 步
const hideBefore = p.inventory.filter(i => i.type === 'hide').length;
for (const cmd of CRAFTS.tann_hide) {
  p.life.fatigue = 0;
  const r = world.command(id, cmd);
  assert(r && r.ok === true, `分步鞣制「${cmd}」成功`);
}
// 完成后：raw_hide 应该已被消耗，tanned_hide 应该出现
assert(!p.inventory.some(i => i.type === 'hide' && i.kind === 'raw_hide'), '分步鞣制完成：raw_hide 已被消耗');
assert(p.inventory.some(i => i.type === 'hide' && i.kind === 'tanned_hide'), '分步鞣制完成：tanned_hide 入背包 type=hide kind=tanned_hide');
const tanned = p.inventory.find(i => i.type === 'hide' && i.kind === 'tanned_hide');
assert(['fine', 'fair', 'rough'].includes(tanned.quality), '鞣皮带 quality 成色');
assert(!!tanned.label && !!tanned.edge, '鞣皮带 label 和 edge 叙事');

// ============ 6. 分步做斗篷 ============
// 补 sinew（之前剥了 1 条，可能被 startCraft 分步模式扣了？不，分步模式只扣第一步的材料）
// 先确认 materials 状态
if ((p.materials.sinew || 0) < 1) p.materials.sinew = 1;
for (const cmd of CRAFTS.cloak_hide) {
  p.life.fatigue = 0;
  const r = world.command(id, cmd);
  assert(r && r.ok === true, `分步斗篷「${cmd}」成功 (ok=${r?.ok})`);
}
// 完成后：tanned_hide 应该被消耗，gear/cloak 应该出现
assert(!p.inventory.some(i => i.type === 'hide' && i.kind === 'tanned_hide'), '分步斗篷完成：tanned_hide 已被消耗');
assert(p.inventory.some(i => i.type === 'gear' && i.kind === 'cloak'), '分步斗篷完成：gear/cloak 入背包 type=gear kind=cloak');
const cloak = p.inventory.find(i => i.type === 'gear' && i.kind === 'cloak');
assert(['fine', 'fair', 'rough'].includes(cloak.quality), '斗篷带 quality 成色');
assert(!!cloak.label && !!cloak.edge, '斗篷带 label 和 edge 叙事');

// ============ 7. 分步做裹腿 ============
// 放一张新的鞣皮 + sinew
p.inventory.push({ type: 'hide', kind: 'tanned_hide', label: '鞣制软皮', craftedAt: Date.now(), quality: 'fair', edge: 'fair edge' });
if ((p.materials.sinew || 0) < 1) p.materials.sinew = 1;
for (const cmd of CRAFTS.leggings_hide) {
  p.life.fatigue = 0;
  const r = world.command(id, cmd);
  assert(r && r.ok === true, `分步裹腿「${cmd}」成功 (ok=${r?.ok})`);
}
assert(!p.inventory.some(i => i.type === 'hide' && i.kind === 'tanned_hide'), '分步裹腿完成：tanned_hide 已被消耗');
assert(p.inventory.some(i => i.type === 'gear' && i.kind === 'leggings'), '分步裹腿完成：gear/leggings 入背包 type=gear kind=leggings');

// ============ 8. 生皮腐败 tick ============
// 放一张即将腐败的生皮（ spoilAt 在 1h 后）
const soonHide = {
  type: 'hide', kind: 'raw_hide', label: '生鹿皮',
  spoilAt: Date.now() + 3600000, storedAt: Date.now(), size: 'full'
};
p.inventory.push(soonHide);
const hideCountBefore = p.inventory.filter(i => i.type === 'hide').length;
// 快进 2 小时
FAKE += 2 * 3600 * 1000;
world.tickTasks();  // tickHideSpoilage 在 tickTasks 里被调用
const hideCountAfter = p.inventory.filter(i => i.type === 'hide').length;
assert(hideCountAfter === hideCountBefore - 1,
  `腐败 tick 生效：${hideCountBefore} → ${hideCountAfter}（-1 张坏皮）`);
assert(!p.inventory.some(i => i === soonHide), '已过 spoilAt 的生皮被移除');

// ============ 9. 查询兽皮状态 ============
// 放一张新鲜生皮 + 一张鞣皮 + 一件斗篷
p.inventory = p.inventory.filter(i => i.kind !== 'raw_hide');
p.inventory.push({ type: 'hide', kind: 'raw_hide', label: '生兔皮', spoilAt: Date.now() + 48 * 3600000, storedAt: Date.now(), size: 'full' });
const q = world.command(id, '兽皮状态');
assert(q && q.ok === true, '查询兽皮状态 ok');
assert(Array.isArray(q.lines) && q.lines.length > 0, `查询返回 lines 非空（实际 ${q.lines.length}）`);
const rawLine = q.lines.join('\n');
assert(rawLine.includes('生皮'), '查询结果包含"生皮"');
assert(rawLine.includes('鞣软皮') || rawLine.includes('gear') || rawLine.includes('斗篷') || rawLine.includes('兽皮斗篷'), '查询结果包含已鞣皮或衣物');

// ============ 10. 回归：旧石器分步打制不受影响 ============
// 简化：确认 startCraft('stone_axe') 仍能工作
p.inventory = p.inventory.filter(i => i.type !== 'stone_axe');
p.materials = { pebble: 2, flint: 3, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
FAKE = Date.now(); // 回到现在
const axe = world.command(id, '制作石斧');
assert(axe && axe.ok, `旧石器 startCraft 仍能开工（ok=${axe?.ok} error=${axe?.error || ''}）`);
const AXE_MS = 3 * 3600 * 1000;
FAKE += AXE_MS + 1000;
world.tickTasks();
assert(p.inventory.some(i => i.type === 'stone_axe'), '旧石器完工后石斧入背包（type=stone_axe）');

// —— 总结 ——
console.log(`\nHIDE CRAFTING VERIFY: ${PASS} pass / ${FAIL} fail`);
if (FAIL > 0) console.log('RESULT: FAIL ❌');
else console.log('RESULT: ALL OK ✅');
