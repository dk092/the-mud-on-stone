// _verify_fauna_init.js
// 验证「F9 初始族群 init 批量生成」（任务 T2 F9 补齐）：
//   1) 初始化后兽群数量 > 0（map.json 预置 / 兜底生成）
//   2) 物种覆盖完整：GENERATION_CARDS 内所有物种都有实例
//   3) K 值约束被遵守：每个兽群 count ≤ 其 capacity（动态承载量；留 0.5 头浮点容差）
//   4) 兜底批量生成：清空 herds 后 ensureInitialHerds() 能凭空补出兽群
//   5) 幂等性：连续两次 init() 不翻倍；连续两次 ensureInitialHerds() 不翻倍
//
// 用 MUD_DATA_DIR 指向临时沙箱，与真实 .data 完全隔离。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-faunainit-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');

function assert(cond, msg) {
  if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; }
  else console.log('  ok: ' + msg);
}
// 浮点容差：grasslandRatio 在月数极小时略小于 1（毫秒级漂移），
// map 预置兽群 count=12/8/6 对应 capacity=11.9999…——按"半头容差"判定 ≤ K
const underK = (h) => h.count <= h.capacity + 0.5;

const ALL_SPECIES = Object.keys(fauna.GENERATION_CARDS);

console.log('== 一、init 后兽群在场（map.json 预置）==');
fauna.init();
const herds0 = fauna.state.herds.length;
assert(herds0 > 0, `init 后兽群数量 ${herds0} > 0`);

const present0 = new Set(fauna.state.herds.map(h => h.kind));
for (const sp of ALL_SPECIES) {
  assert(present0.has(sp), `物种覆盖：${sp} 在场`);
}

console.log('== 二、K 值约束：每群 count ≤ capacity（含半头浮点容差）==');
let kViolation = 0;
for (const h of fauna.state.herds) {
  if (!underK(h)) {
    console.error(`    违例：${h.kind} count=${h.count} > capacity=${h.capacity}`);
    kViolation++;
  }
}
assert(kViolation === 0, `K 约束：${herds0} 群全部 count ≤ capacity（违例 ${kViolation}）`);

console.log('== 三、幂等性：连续两次 init() 不翻倍（干净沙箱）==');
fauna.init();
const afterInit2 = fauna.state.herds.length;
assert(afterInit2 === herds0, `二次 init() 后兽群数 ${afterInit2} = 首次 ${herds0}（不翻倍）`);

console.log('== 四、兜底批量生成：清空 herds 后 ensureInitialHerds() ==');
fauna.state.herds.length = 0;   // 模拟全新世界 / 地图无 fauna 层
const genN = fauna.ensureInitialHerds();
assert(genN > 0, `空世界下 ensureInitialHerds() 生成 ${genN} 群 > 0`);
assert(fauna.state.herds.length === genN, `生成后兽群总数 ${fauna.state.herds.length} = 新增 ${genN}`);

const presentGen = new Set(fauna.state.herds.map(h => h.kind));
let covered = 0;
for (const sp of ALL_SPECIES) if (presentGen.has(sp)) covered++;
assert(covered >= Math.min(ALL_SPECIES.length, 8),
  `兜底生成物种覆盖 ${covered}/${ALL_SPECIES.length}（水源/洞穴锚点不足时允许个别物种落空）`);

console.log('== 五、兜底生成的 K 约束 + 初始密度（≤ K 的 60%）==');
let kViolGen = 0;
for (const h of fauna.state.herds) {
  if (!underK(h)) {
    console.error(`    生成群违例：${h.kind} count=${h.count} > capacity=${h.capacity}`);
    kViolGen++;
  }
}
assert(kViolGen === 0, `兜底生成群 K 约束：${genN} 群全部 count ≤ capacity`);

for (const sp of ALL_SPECIES) {
  const total = fauna.state.herds.filter(h => h.kind === sp).reduce((s, h) => s + h.count, 0);
  if (total === 0) continue;
  const K = fauna.effectiveCapacity(sp);
  assert(total <= K + 0.5, `物种 ${sp} 总头数 ${total} ≤ K=${K.toFixed(1)}`);
  // 初始密度目标 30%~60%：总头数不应超过 K 的 60%（生成时按 50% 目标线封顶）
  assert(total <= K * 0.6 + 0.5, `物种 ${sp} 初始密度 ${(total / K * 100).toFixed(0)}% ≤ K 的 60%`);
}

console.log('== 六、幂等性：连续两次 ensureInitialHerds() 不翻倍 ==');
const before = fauna.state.herds.length;
const again = fauna.ensureInitialHerds();
assert(again === 0, `第二次 ensureInitialHerds() 返回 ${again}（应 0，已有兽群不重复生成）`);
assert(fauna.state.herds.length === before, `兽群数仍为 ${before}，未翻倍`);

console.log('F9 初始族群 init 批量生成验证完成');
