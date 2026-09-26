'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _klFs = require('fs');
const _klOs = require('os');
const _klPath = require('path');
const _klSandbox = _klFs.mkdtempSync(_klPath.join(_klOs.tmpdir(), 'mud-knowledge-'));
process.env.MUD_DATA_DIR = _klSandbox;
process.on('exit', () => { try { _klFs.rmSync(_klSandbox, { recursive: true, force: true }); } catch {} });

// _verify_knowledge_lifecycle.js —— C1 · 统一知识层全链防线
// ---------------------------------------------------------------------------
// 钉住 docs/19 §4.2 的四阶段 + 两大灭失条件：
//   产生（事件被观察，至少一个载体）→ 存储（carriers）→ 传播（latencyMs 参数化）
//   → 灭失（① 载体全灭 = 知识消失；② 从未被发现 = 知识不存在）
// 另钉工程纪律：本模块不 require world（§1.8 布景不是角色：载体只是弱引用）。
//
// 断言结构：
//   1. 负例先行：从未被发现 ⇒ 不存在
//   2. 产生 → 3. 传播（速度=latencyMs，用大 dt 快进）→ 4. 死亡摘挂 → 5. 载体全灭=灭失
//   6. 灭失不复活（铁律 4：死亡即失）→ 7. 落盘往返 → 8. 静态纪律

const fs = require('fs');
const path = require('path');
const SERVER_DIR = path.join(__dirname, '..');
const knowledge = require('../knowledge');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

const T0 = 1_000_000;          // 固定时钟起点（单元测试大 dt 快进，不改玩法层 1:1）
const herdA = { kind: 'herd', id: 'mammoth-1' };
const herdB = { kind: 'herd', id: 'mammoth-2' };
const herdC = { kind: 'herd', id: 'mammoth-3' };
const herdD = { kind: 'herd', id: 'mammoth-4' };

// ===========================================================================
console.log('== 1) 负例 · 从未被发现 = 知识根本不存在 ==');
// ===========================================================================
{
  // 一处陷阱摆在 (500,500)，从未被任何兽群目睹/踩过：
  const neverTopic = 'trap:500,500';
  const rEmpty = knowledge.emit({
    kind: knowledge.KIND.TRAP_LOCATION, topic: neverTopic,
    payload: { x: 500, y: 500 }, carriers: [], nowMs: T0
  });
  ok(rEmpty === null, 'emit 零载体 ⇒ 返回 null（不创建知识项）');
  const rNoCarriers = knowledge.emit({
    kind: knowledge.KIND.TRAP_LOCATION, topic: neverTopic + '-2',
    payload: { x: 500, y: 500 }, nowMs: T0
  });
  ok(rNoCarriers === null, 'emit 缺省 carriers ⇒ 返回 null');
  ok(knowledge.query({ kind: knowledge.KIND.TRAP_LOCATION, topic: neverTopic }) === null,
    '未暴露的陷阱：query 永远是 null（威胁知识为零）');
  ok(knowledge.have(herdA).length === 0, '没有任何载体"知道"这处未暴露的陷阱');
}

// ===========================================================================
console.log('== 2) 产生：象群A目睹同伴落坑 ⇒ 陷阱位置知识成立 ==');
// ===========================================================================
let kid = null;
{
  const it = knowledge.emit({
    kind: knowledge.KIND.TRAP_LOCATION, topic: 'trap:1200,800',
    payload: { x: 1200, y: 800 },
    carriers: [herdA],
    propagation: { scope: knowledge.SCOPE.WITHIN_GROUP, latencyMs: 1000, trigger: knowledge.TRIGGER.EVENT_SEEN },
    nowMs: T0
  });
  ok(it && it.kid, '产生成功，拿到 kid', it && it.kid);
  kid = it.kid;
  ok(it.carrierCount === 1, '初挂载体 = 1（只有象群A）');
  ok(knowledge.have(herdA).length === 1, 'have(象群A) 能查到这条知识');
  ok(knowledge.have(herdB).length === 0, '象群B 还不知道');
}

// ===========================================================================
console.log('== 3) 传播：警告在群内扩散，速度由 latencyMs 参数化 ==');
// ===========================================================================
{
  // 中途只有 500ms（< 1000ms）⇒ 还在"传"的路上，不算学会
  const r = knowledge.transmit(kid, herdA, [herdB, herdC], { nowMs: T0 });
  ok(r.scheduled === 2 && r.immediate === 0, 'latency=1000ms：两家排进 pending（scheduled=2）', JSON.stringify(r));
  knowledge.settle(T0 + 500);
  ok(knowledge.have(herdB).length === 0 && knowledge.have(herdC).length === 0,
    '未满 latencyMs：B/C 尚未学会（传播需要时间）');
  knowledge.settle(T0 + 1500);
  ok(knowledge.have(herdB).length === 1 && knowledge.have(herdC).length === 1,
    '满 latencyMs 后：B、C 都学会了');
  // 幂等：重复 transmit 不重复挂
  const r2 = knowledge.transmit(kid, herdA, [herdB], { nowMs: T0 + 2000 });
  ok(r2.immediate === 0 && r2.scheduled === 0, 'B 早已会了，重复传播幂等');
}

// ===========================================================================
console.log('== 4) 载体死亡：摘挂，知识仍在（还有别的载体） ==');
// ===========================================================================
{
  const dead = knowledge.onCarrierDead(herdA);
  ok(dead.extinct.length === 0, '象群A 覆灭 ⇒ 知识未灭失（B/C 还记着）');
  ok(knowledge.query({ kind: knowledge.KIND.TRAP_LOCATION, topic: 'trap:1200,800' }) !== null,
    '知识项仍活跃');
  ok(knowledge.have(herdA).length === 0, '死了的象群A 不再"知道"任何事');
}

// ===========================================================================
console.log('== 5) 载体全灭：最后两个载体死 ⇒ 知识灭失 ==');
// ===========================================================================
{
  knowledge.onCarrierDead(herdB);
  const deadC = knowledge.onCarrierDead(herdC);
  ok(deadC.extinct.includes(kid), '象群C 覆灭（最后载体）⇒ 本知识项灭失');
  ok(knowledge.isExtinct(kid), 'isExtinct = true');
  ok(knowledge.query({ kind: knowledge.KIND.TRAP_LOCATION, topic: 'trap:1200,800' }) === null,
    '灭失后 query 再查不到它（= 知识消失）');
  ok(knowledge.have(herdB).length === 0 && knowledge.have(herdC).length === 0,
    '所有载体的 have() 都是空');
  ok(knowledge.listExtinct().some(e => e.kid === kid && e.extinctReason === 'all_carriers_dead'),
    '灭失墓碑留档可审计（extinctReason=all_carriers_dead）');
}

// ===========================================================================
console.log('== 6) 铁律 4：灭失不复活 · 重新发现 = 新的一条知识 ==');
// ===========================================================================
{
  // 多年后另一群又在同一处发现了这坑 —— 那是**新**知识，旧墓碑不许被"唤醒"
  const it2 = knowledge.emit({
    kind: knowledge.KIND.TRAP_LOCATION, topic: 'trap:1200,800',
    payload: { x: 1200, y: 800 }, carriers: [herdD], nowMs: T0 + 86_400_000
  });
  ok(it2 && it2.kid !== kid, '同 topic 重新发现 ⇒ 新 kid（不复活旧墓碑）',
    it2 && it2.kid);
  ok(knowledge.isExtinct(kid), '旧墓碑仍是 extinct（不借尸还魂）');
  ok(knowledge.have(herdD).length === 1, '新发现者 herdD 自己知道');
  // 顺手收尾：灭掉 herdD，保持沙箱干净
  knowledge.onCarrierDead(herdD);
}

// ===========================================================================
console.log('== 7) 落盘往返：save → load 不丢状态，墓碑仍不可见 ==');
// ===========================================================================
{
  // 再造一条活知识用于验证"活跃项存活"
  const live = knowledge.emit({
    kind: knowledge.KIND.THREAT_WARNING, topic: 'humans:camp-south',
    payload: { note: '南边来了拿火把的人' }, carriers: [herdA, herdB], nowMs: T0
  });
  knowledge.save();
  knowledge.load();   // 模拟重启：内存态整盘换掉
  const back = knowledge.query({ kind: knowledge.KIND.THREAT_WARNING, topic: 'humans:camp-south' });
  ok(back && back.carrierCount === 2, '重启后活跃知识项及其载体集合完整恢复',
    back && JSON.stringify(back.carriers));
  ok(knowledge.isExtinct(kid), '重启后旧墓碑仍是 extinct');
  ok(knowledge.query({ kind: knowledge.KIND.TRAP_LOCATION, topic: 'trap:1200,800' }) === null,
    '重启后灭失知识依旧查不到');
}

// ===========================================================================
console.log('== 8) 静态纪律：不 require world（§1.8 / 防成环） ==');
// ===========================================================================
{
  const src = fs.readFileSync(path.join(SERVER_DIR, 'knowledge.js'), 'utf8');
  ok(!/require\(\s*['"]\.\.?\/world['"]\s*\)/.test(src), 'knowledge.js 不 require world（载体只是弱引用）');
  ok(!/setInterval/.test(src), '没有裸 setInterval（传播到期靠惰性 settle）');
  ok(!/fs\.writeFileSync\([^,]*JSON\.stringify/.test(src), '落盘只走 persist（不直写 JSON）');
}

console.log(`\n== _verify_knowledge_lifecycle: ${fails === 0 ? 'ALL OK' : fails + ' FAILED'} ==`);
process.exit(fails ? 1 : 0);
