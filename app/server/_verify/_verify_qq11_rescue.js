'use strict';
// _verify_qq11_rescue.js —— QQ-11 收尾：单人围困 → 象群救援的可玩闭环
//   【要钉住的死结（2026-09-26 取证 §六）】单人围困收尾跑不过象群救援：
//     愤怒期 6h 内刺杀命中≈0（belly/armpit 硬挡，tendon 5%），而象群救援 2h 就成功 ⇒ outcome 恒 defeat。
//   【收尾机制】守坑牵制：坑边 30px 内有在线玩家守着 → 救援速率 ×0.1。
//     语义：人守在坑边，象群不敢全力填土；玩家离开/托管后象群恢复全力救援。
//   【不改的】落坑概率 / 刺杀伤害 / 阶段时长 / 反扑——只放缓"被守"时的救援。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qq11_'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch (e) {} });

const fauna = require('../fauna');
const explore = require('../explore');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

// —— 造一头落坑猛犸（herd 放在坑边 10px，进入救援判定范围）——
function setup() {
  const pit = { id: 'pit_q11', x: 500, y: 500, ownerId: 'p1', ownerName: '守坑者' };
  const herd = { id: 'herd_q11', name: '猛犸群', kind: 'mammoth', x: 510, y: 500 };
  fauna.state.herds.push(herd);
  const victim = fauna.trapFromHerd(herd, pit, 'full');
  // 清掉随机阶段干扰：钉死愤怒期起点
  victim.stage = 'angry';
  victim.stageStartedAt = Date.now();
  victim.rescueProgress = 0;
  victim.deterUntil = 0;
  return { pit, herd, victim };
}

console.log('== QQ-11 守坑牵制：单人围困 vs 象群救援 ==');

// §1 无人守坑：救援全力推进（复现原矛盾）——2h05m 被救走
//   ⚠️ 分段推进（每步 ≤15min）：一次拨 125min 会把愤怒期挣脱骰放大到 23%（0.002×125），
//      挣脱 ≠ 救援成功，断言会误红。挣脱概率低（3%/段），用重试兜住。
{
  let r = null;
  for (let trial = 0; trial < 5 && !r; trial++) {
    const { herd, victim } = setup();
    const t0 = Date.now();
    let t = t0;
    while (t - t0 < 125 * 60 * 1000 && !victim.escaped) {
      t += 15 * 60 * 1000;
      fauna.tickTrapped(t, []);
    }
    if (victim.escaped && victim.escapedBy === 'herd_rescue') r = victim;
    else fauna.state.herds = fauna.state.herds.filter(h => h.id !== herd.id);
  }
  ok('无人守坑：2h05m 救援成功（escapedBy=herd_rescue）',
    !!r, r ? `escapedBy=${r.escapedBy}` : '5 次尝试均被挣脱骰干扰');
}

// §2 有人守坑：救援被牵制——愤怒期 ×0.1，跨阶段大步进（挣脱骰只在 angry 期掷，
//   大步进跨过 6h 边界后阶段推进先行 ⇒ 无挣脱干扰，断言确定性高）
{
  const { herd, victim } = setup();
  const t0 = Date.now();
  // 大步进 1：6h05m（angry 6h 满 → exhausted）。⚠️ tickTrapped 的阶段推进用 dtMs 全段推完，
  //   救援速率按**推进后**的 stage 计全程 ⇒ ≈ 0.03%/min×365 ≈ 11%（无人守坑 2h 就已 100%，牵制显著）
  fauna.tickTrapped(t0 + (6 * 60 + 5) * 60 * 1000, [{ x: 500, y: 500 }]);
  const p6 = victim.rescueProgress;
  ok('有人守坑：6h05m 未逃，救援被牵制到 ≈11%（愤怒期撑满，玩家等到疲惫期可收尾）',
    !victim.escaped && p6 > 5 && p6 < 20, `rescue=${p6.toFixed(1)}% escaped=${victim.escaped}`);
  // 大步进 2：从 6h05m 续推到 20h05m（dt=14h，仍在 exhausted 18h 内）——累计 ≈ 10.9 + 0.03×14h ≈ 36%
  fauna.tickTrapped(t0 + (20 * 60 + 5) * 60 * 1000, [{ x: 500, y: 500 }]);
  ok('有人守坑：20h05m 仍未逃（牵制非豁免但足够宽，24h 内玩家都有收尾窗口）',
    !victim.escaped && victim.rescueProgress > 25 && victim.rescueProgress < 50,
    `rescue=${victim.rescueProgress.toFixed(1)}% escaped=${victim.escaped}`);
  fauna.state.herds = fauna.state.herds.filter(h => h.id !== herd.id);
}

// §3 守坑者离开 → 恢复全力救援：2h05m 被救走（不设硬上限）
//   守坑 30min（×0.1 → +2.4%）后离开，全速推进（挣脱重试同 §1）
{
  let r = null;
  for (let trial = 0; trial < 5 && !r; trial++) {
    const { herd, victim } = setup();
    const t0 = Date.now();
    let t = t0;
    while (t - t0 < 30 * 60 * 1000) { t += 15 * 60 * 1000; fauna.tickTrapped(t, [{ x: 500, y: 500 }]); }
    const guardedProgress = victim.rescueProgress;
    while (t - t0 < 155 * 60 * 1000 && !victim.escaped) { t += 15 * 60 * 1000; fauna.tickTrapped(t, []); }
    if (victim.escaped && victim.escapedBy === 'herd_rescue') r = { v: victim, gp: guardedProgress };
    else fauna.state.herds = fauna.state.herds.filter(h => h.id !== herd.id);
  }
  ok('守坑 30min 后离开 → 恢复全力，2h05m 后仍被救走（牵制非豁免）',
    !!r, r ? `guarded@30min=${r.gp.toFixed(1)}% escapedBy=${r.v.escapedBy}` : '5 次尝试均被挣脱骰干扰');
}

// §4 契约：不碰落坑概率 / 刺杀伤害 / 阶段时长 / 反扑
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'faunaTrapped.js'), 'utf8');
  const srcF = fs.readFileSync(path.join(__dirname, '..', 'fauna.js'), 'utf8');
  const srcS = fs.readFileSync(path.join(__dirname, '..', 'faunaSpear.js'), 'utf8');
  ok('阶段时长常量原样（angry 6h / exhausted 18h / dying 24h）',
    /angry:\s*6 \* 3600 \* 1000/.test(srcF) && /exhausted:\s*18 \* 3600 \* 1000/.test(srcF) && /dying:\s*24 \* 3600 \* 1000/.test(srcF));
  ok('守坑牵制只作用于救援推进（tickTrapped 内），不碰刺杀/落坑',
    /guards\.some/.test(src) && !/guards/.test(srcS));
  ok('世界层每 tick 传入在线玩家坐标（world.js tickTrapped 包装）',
    /tickTrapped: \(\) =>/.test(fs.readFileSync(path.join(__dirname, '..', 'world.js'), 'utf8')));
}

console.log(fails ? `\nQQ11: ${fails} FAILED ❌` : '\nQQ11: ALL PASS ✅');
process.exit(fails ? 1 : 0);
