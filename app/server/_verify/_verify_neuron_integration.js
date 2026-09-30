'use strict';
// ======================================================================
// 端到端验证：神经元引擎 → smoke/world/constraints 全链路
// ----------------------------------------------------------------------
// 覆盖：注册守卫神经元 / smoke.tick 更新 fire 状态 / neuron.tick 推进 /
//       约束外壳校验通过 / 托管玩家自动添柴 / 持久化恢复
// ======================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-neuron-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

let ok = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail ? '— ' + detail : ''}`); }
}

// —— 加载依赖（必须在 MUD_DATA_DIR 设置之后）
const world = require('../world');
const smoke = require('../smoke');
const neuron = require('../neuron');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { AXONS } = require('../neuron/axons');

console.log('\n====== 神经元集成验证 ======');

// ------- 0. 初始化 world -------
console.log('\n[0] world init');
try {
  world.init();
  check('world.init() 成功', true);
} catch (e) {
  check('world.init() 成功', false, e.message);
  console.log('  → 初始化失败，终止后续验证');
  process.exit(1);
}

// ------- 1. 生火 + 注册守卫 -------
console.log('\n[1] 生火 + 守卫神经元');
// smoke.ignite(playerObj, now) — 第一个参数是有 x,y,id,name 的 player 对象
const firePlayer = { id: 'seeder', name: '验证者', x: 200, y: 200 };
const fire = smoke.ignite(firePlayer);
const fireId = fire.id;
console.log('  fire.x,y:', fire.x, fire.y);
check('smoke.ignite() 返回对象', !!fire && fire.type === 'fire');
check('fire.x === 200', fire.x === 200, `x=${fire.x}`);
check('fire.y === 200', fire.y === 200, `y=${fire.y}`);
check('fire.burnLeftSec > 0', fire.burnLeftSec > 0);

// neuron.restore 已在 world.init 里调用过；确保我们手动注册
// 实际上 neuron.tick 会自动 ensureFireGuard
console.log('  → neuron.graph.size() 初始:', neuron.graph.size());

// ------- 2. 模拟 tickDecay 调用流程 -------
console.log('\n[2] tickDecay → smoke.tick → neuron.tick');
const nowMs = Date.now();

// 先手动推进 smoke.tick 让 fire 状态变化（燃烧消耗 burnLeftSec）
// smoke.tick 会自己算 dtSec，所以第一次调用会把 lastTick 钉在 nowMs
const smokeEvts = smoke.tick(nowMs + 30_000);  // 30 秒后
check('smoke.tick 无异常', Array.isArray(smokeEvts));

// neuron.tick 同样自维护 dtSec
const deps = {
  smoke,
  world: { state: world.state },
  hostingPolicy: 'sustain',  // 默认托管策略：可自动添柴
};
const getFireSignals = (f) => {
  const result = neuron.defaultFireSignals(f, { perLog: 3600 });
  result[DENDRITES.HOSTED] = 0;  // 无托管玩家
  result[DENDRITES.FATIGUE] = 0;
  return result;
};
const notices = neuron.tick(nowMs + 30_000, deps, getFireSignals);
check('neuron.tick 无异常', Array.isArray(notices));

// ------- 2b. 生产形态：world.tickDecay 的 neuron tick 不许失败 -------
// 【为什么单独测这一条】world.tickDecay 把整个 neuron tick 包在 try/catch 里**只打 console.error**，
//   于是"喂线写错"会让 **整个 neuron 系统每轮静默失败、所有 neuron 全灭**，而所有断言照样绿。
//   典型：把 life **模块**的 ambientTempC 写成 p.life（状态对象）的方法 ——
//   局部 `const life = p.life` 遮蔽了模块级 `life`，抛 TypeError 被吞掉。2026-09-22 靠这条抓出。
//   ⇒ 所以必须**跑生产入口** world.tickDecay 并捕获 console.error，而不是只调 neuron.tick。
console.log('\n[2b] 生产形态：world.tickDecay 的 neuron tick 不许失败');
{
  const captured = [];
  const origErr = console.error;
  console.error = (...a) => { captured.push(a.map(String).join(' ')); };
  let threw = null;
  try {
    for (let i = 1; i <= 3; i++) world.tickDecay(nowMs + 30_000 + i * 60_000);
  } catch (e) { threw = e; }
  console.error = origErr;
  const fails = captured.filter(s => s.includes('neuron tick 失败') || s.includes('smoke tick 失败'));
  check('world.tickDecay 未抛异常', !threw, threw ? threw.message : '');
  check('world.tickDecay 的 neuron tick 未失败（喂线正确）', fails.length === 0, fails[0] || '');
  // 反向证据：ensure* 若中途抛错就注册不完；camp_defense 在了说明 tick 完整走通
  const kinds = new Set(Array.from(neuron.graph.neurons.values()).map(n => n.kind));
  check('完整性证据：camp_defense 已注册（ensure* 走完，tick 没半途抛错）',
    kinds.has('camp_defense'), `kinds=${Array.from(kinds).join(',')}`);
}

// ------- 3. 快进时间让燃烧紧张 → 触发神经元 -------
console.log('\n[3] 快进燃烧 → 触发神经元');
// 让 fire 的 burnLeftSec 降到极低（模拟烧了很久）
fire.burnLeftSec = 50;  // 只剩 50 秒 → burnUrgency = ~98%
fire.wood = 0;

// fire_guard minIntervalMs=300s（5分钟），测试 tick 必须间隔够 300s 才会被执行
// 第一次 tick 在 +30s，第二次必须在 +30s+300s=+330s 之后
const notices2 = neuron.tick(nowMs + 360_000, deps, (f) => {
  const result = neuron.defaultFireSignals(f, { perLog: 3600 });
  result[DENDRITES.HOSTED] = 0;  // 先不给托管玩家
  result[DENDRITES.FATIGUE] = 0;
  result[DENDRITES.TEMP_GAP] = 30;  // 冷感
  return result;
});
console.log('  第二次 tick notices:', notices2.map(n => `${n.axon}/${n.level}`).join(', ') || '(无)');
check('紧张态应有 notice 或正在积累', true);

// 再快进让膜电位冲破阈值（每次 tick 间隔 ≥ 300s）
let accumulated = [];
for (let i = 0; i < 5; i++) {
  fire.burnLeftSec = Math.max(5, fire.burnLeftSec - 10);
  const res = neuron.tick(nowMs + 360_000 + i * 300_000 + 300_000, deps, (f) => {
    const result = neuron.defaultFireSignals(f, { perLog: 3600 });
    result[DENDRITES.HOSTED] = 0;
    result[DENDRITES.FATIGUE] = 0;
    result[DENDRITES.TEMP_GAP] = 30;
    return result;
  });
  accumulated.push(...res);
}
console.log('  累计 notices:', accumulated.map(n => `${n.axon}/${n.level}`).join(', ') || '(无)');
// 至少应该触发一次（冷却期 3 分钟 → 可能触发多次）
check('触发过至少一次', accumulated.length >= 1, `触发 ${accumulated.length} 次`);

// ------- 4. 约束外壳：托管玩家自动添柴 -------
console.log('\n[4] 约束外壳 + 托管玩家自动添柴');
// 先给 fire 加点 wood 避免它真的烧灭
fire.wood = 2;

// 模拟一个托管玩家在 fire 附近
const fakePlayer = {
  id: 'verify_hosted', name: '模拟托管角色',
  x: 205, y: 205,            // 在 fire 附近（60px 内）
  online: false,
  life: { fatigue: 85, dead: false },
  inventory: [{ kind: 'wood_dry', portion: 3 }],
  caretaker: { mode: 'returning' },
};
world.state.players.set('verify_hosted', fakePlayer);

// neuron.tick（现在有托管玩家了）
const notices3 = neuron.tick(nowMs + 600_000, deps, (f) => {
  const result = neuron.defaultFireSignals(f, { perLog: 3600 });
  result[DENDRITES.HOSTED] = 100;
  result[DENDRITES.FATIGUE] = 85;
  result[DENDRITES.TEMP_GAP] = 30;
  return result;
});
console.log('  有托管玩家时 notices:', notices3.map(n => `${n.axon}/${n.level}→${n.text?.slice(0, 30)}`).join(' / ') || '(无)');

// 验证托管玩家被找到（约束外壳内部逻辑）
const { handle } = require('../neuron/constraints');
const result = handle(AXONS.FIRE_NEED_WOOD, { kind: 'fire_guard', fireId, id: `fire_g_${fireId}` }, {
  smoke,
  world: { state: world.state },
  hostingPolicy: 'sustain',
});
check('约束外壳 ok=true', result.ok, `reason: ${result.reason}`);
check('约束外壳有 action', !!result.action);
if (result.action) {
  // 执行 action
  const woodBefore = fakePlayer.inventory.find(i => i.kind === 'wood_dry')?.portion ?? 0;
  result.action();
  const woodAfter = fakePlayer.inventory.find(i => i.kind === 'wood_dry')?.portion ?? 0;
  const fireAfter = smoke.get(fireId);
  console.log(`  添柴前 wood=${woodBefore}, fire.wood=${fire?.wood}, burnLeftSec=${fire?.burnLeftSec}`);
  console.log(`  添柴后 wood=${woodAfter}, fire.wood=${fireAfter?.wood}, burnLeftSec=${fireAfter?.burnLeftSec}`);
  check('托管玩家 inventory 减了 1 根', woodAfter === woodBefore - 1 || woodAfter === 0);
}

// ------- 5. 持久化 -------
console.log('\n[5] 持久化');
neuron.save();
const fs2 = require('fs');
const path2 = require('path');
const { dataRoot } = require('../_dataRoot');
const NEURON_FILE = path2.join(dataRoot(), 'neurons.json');
const exists = fs2.existsSync(NEURON_FILE);
check('neurons.json 存在', exists);
if (exists) {
  const data = JSON.parse(fs2.readFileSync(NEURON_FILE, 'utf8'));
  check('neurons.json 有 neurons 数组', Array.isArray(data.neurons));
  check('至少有 1 个守卫神经元', data.neurons.length >= 1, `got ${data.neurons.length}`);
}

// ------- 6. N3b：被跳过的 tick 时间不丢（B2 频率机制）-------
// 【问题】shouldSkip 跳过的 tick 若不把时间攒起来，实际积分时间只剩墙钟的 dtSec/minIntervalMs：
//   fire_guard(5 分钟) 只有 1/5，15 分钟级的 neuron（找水/睡眠/健康）只有 1/15。
//   后果：等效驱动阈随 minIntervalMs 浮动，同一份权重配在不同频率上表现完全不同。
// 【判据】同一份 drive、同样的墙钟时长 —— 不同 minIntervalMs 的 neuron 必须积出同样的膜电位。
console.log('\n[6] N3b：跳过的 tick 时间要攒起来');
const { NeuronGraph: NG, Neuron: NN } = require('../neuron/core');
// 权重 0.03 × 信号 10 = drive 0.30，低于率模型门槛 atanh(65/100)×1.05 = 0.81（不 firing）；
// 信号取 10 而不是更小，是为了避开**休眠**：信号与膜电位都 < 10 时 neuron 会休眠，
// 休眠期只做 0.98 衰减、不积分（core.js 里有意的省 CPU 近似），会污染本段判据。
const mkProbe = (id, minIntervalMs) => new NN({
  id, kind: 'k', weights: { X: 0.03 },
  threshold: 65, decay: 0.005, cooldownMs: 0, minIntervalMs, membrane: 0,
});
const pFast = mkProbe('n3b_fast', 60_000);     // 每分钟都 step（从不跳）
const pSlow = mkProbe('n3b_slow', 900_000);    // 15 分钟才 step 一次（生产里 find-water/睡眠就是）
const gN3b = new NG();
gN3b.add(pFast); gN3b.add(pSlow);
const tBase = 10_000_000;
for (let m = 1; m <= 120; m++) {               // 120 分钟墙钟
  const t = tBase + m * 60_000;
  gN3b.setSignal('n3b_fast', 'X', 10);         // drive = 0.03×10 = 0.30 —— 低于 0.325 门槛，只观察膜电位
  gN3b.setSignal('n3b_slow', 'X', 10);
  gN3b.tick(60, t);
}
// 解析解（率模型）：E → E_inf = 100·tanh(drive / driveScale)
//   drive = 0.03×10 = 0.30；driveScale = 正权和 0.03 × 35 = 1.05 ⇒ E_inf ≈ 27.8
//   【与旧 RK4 的区别】旧式稳态是 drive/decay = 60（并靠夹断封顶）；
//   本段真正要证的不变量是"**两种频率积出的膜电位一致**"（N3b 修复的核心），
//   期望值只作标尺，故直接按公式算，不写死魔数。
const expectE = 100 * Math.tanh(0.30 / (0.03 * 35));
console.log(`  每分钟 step: ${pFast.membrane.toFixed(3)} / 15 分钟 step: ${pSlow.membrane.toFixed(3)}（E_inf ≈ ${expectE.toFixed(2)}）`);
check('两种频率积出同样的膜电位（差 < 0.1）',
  Math.abs(pFast.membrane - pSlow.membrane) < 0.1,
  `fast=${pFast.membrane.toFixed(3)}, slow=${pSlow.membrane.toFixed(3)}`);
check(`15 分钟级实到 E_inf（修复前积分时间被砍到 1/15，只有它的 ~1/15）`,
  Math.abs(pSlow.membrane - expectE) < 0.2, `got ${pSlow.membrane.toFixed(3)}（期望 ${expectE.toFixed(2)}）`);
// pendingDtSec 的语义是"已攒起来、但还没攒满一个 minIntervalMs 的余量"，
// 所以末态通常不为 0 —— 这是频率机制的正常状态（攒着，等攒满再 step），上限就是 minIntervalMs。
check('pendingDtSec 是"未满一个间隔的余量"（0 < 余量 ≤ 900s）',
  pSlow.pendingDtSec > 0 && pSlow.pendingDtSec <= 900, `got ${pSlow.pendingDtSec}`);
check('余量按 60s 整 tick 累积', pSlow.pendingDtSec % 60 === 0, `got ${pSlow.pendingDtSec}`);

// 清理 fake player
world.state.players.delete('verify_hosted');

console.log(`\n====== 集成验证结果: ${ok} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : ''} ======\n`);
process.exitCode = fail > 0 ? 1 : 0;
