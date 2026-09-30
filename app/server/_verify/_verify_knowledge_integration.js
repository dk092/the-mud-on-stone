'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何 server 模块之前设定），与真实 .data 完全隔离 ——
const _kiFs = require('fs');
const _kiOs = require('os');
const _kiPath = require('path');
const _kiSandbox = _kiFs.mkdtempSync(_kiPath.join(_kiOs.tmpdir(), 'mud-knowledge-integ-'));
process.env.MUD_DATA_DIR = _kiSandbox;
process.on('exit', () => { try { _kiFs.rmSync(_kiSandbox, { recursive: true, force: true }); } catch {} });

// _verify_knowledge_integration.js —— C2 · 三大对象接入统一知识层的集成验证
// ============================================================================
// 钉住 docs/19 §4.3「同一机制，三个对象」的落地接线（行为侧不变，知识账本投影正确）：
//   1) 猛犸象群：recordDanger 落坑 ⇒ trap_location 知识项产生，载体=本群；群全灭 ⇒ 知识灭失（铁律4）；
//      披毛犀（hasMemory:false）对照：不产生陷阱知识。
//   2) 部落 L4：knowledgeView 查阅学科 ⇒ lore_subject 知识项产生，载体=该玩家；
//      多人同阅同学 ⇒ 幂并为同一条（carriers 累加 = 知识共享）。
//   3) 文明对抗：A3 战役结算（onBullHuntOutcome）⇒ enemy_habit 情报项自动产生，载体=参战猎人；
//      无人参战负例 ⇒ 情报不创建（从未被发现=不存在）。
// 另钉静态纪律：fauna.recordExtinction 内确有 onCarrierDead 摘挂调用。
// ============================================================================

const SERVER_DIR = _kiPath.join(__dirname, '..');
const world = require('../world');
const fauna = require('../fauna');
const workshop = require('../workshop');
const huntBattle = require('../huntBattle');
const knowledge = require('../knowledge');

world.init();

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓ ' + msg);
  else { console.error('  ✗ FAIL: ' + msg + (extra == null ? '' : ' — ' + extra)); fails++; }
}

// ============================================================================
console.log('== 1) 猛犸象群：落坑记险 ⇒ trap_location 知识项（载体=本群）==');
// ============================================================================
let herdId = null;
{
  const mammoths = fauna.state.herds.filter(h => h.kind === 'mammoth' && h.status !== 'gone');
  ok(mammoths.length >= 1, '地图上有活着的猛犸象群', mammoths.length + ' 群');
  const h = mammoths[0];
  herdId = h.id;
  fauna.drainNotices();
  const now = Date.now();
  const px = Math.round(h.x + 10), py = Math.round(h.y + 10);
  fauna.recordDanger(h, h.x + 10, h.y + 10, now);
  // 行为侧不变：memory.dangers 仍照常记录（红线）
  ok(h.memory.dangers.length >= 1, '行为侧 memory.dangers 仍照常记录（fauna 行为不变）');
  const topic = 'trap:' + px + ',' + py;
  const item = knowledge.query({ kind: knowledge.KIND.TRAP_LOCATION, topic });
  ok(!!item, '落坑 ⇒ trap_location 知识项已产生', topic);
  ok(item && item.carriers.some(c => c.kind === 'herd' && c.id === herdId), '知识项载体 = 本象群',
    item && JSON.stringify(item.carriers));
  const mine = knowledge.have({ kind: 'herd', id: herdId }, { kind: knowledge.KIND.TRAP_LOCATION });
  ok(mine.length >= 1, 'have(本群) 能查到这条陷阱知识');

  // 披毛犀对照：hasMemory:false ⇒ recordDanger 早退 ⇒ 不产生任何知识项
  const rhino = fauna.state.herds.find(x => x.kind === 'rhino' && x.status !== 'gone');
  if (rhino) {
    fauna.recordDanger(rhino, rhino.x, rhino.y, now);
    ok(knowledge.have({ kind: 'herd', id: rhino.id }, { kind: knowledge.KIND.TRAP_LOCATION }).length === 0,
      '披毛犀无危险记忆 ⇒ 不产生陷阱知识（对照成立）');
  } else {
    console.log('  · 沙箱无披毛犀群，跳过对照（不影响主断言）');
  }
}

// ============================================================================
console.log('== 2) 猛犸象群全灭 ⇒ 陷阱知识灭失（铁律 4：死亡即失，不跨代）==');
// ============================================================================
{
  // fauna.recordExtinction 在群 gone 时调 knowledge.onCarrierDead（见静态纪律断言）；
  // 这里直接走同一句，验证"最后一个载体没了 ⇒ 知识立 extinct"。
  knowledge.onCarrierDead({ kind: 'herd', id: herdId });
  ok(knowledge.have({ kind: 'herd', id: herdId }).length === 0, '象群全灭 ⇒ have(该群) 清空');
  const src = _kiFs.readFileSync(_kiPath.join(SERVER_DIR, 'fauna.js'), 'utf8');
  ok(/function recordExtinction[\s\S]{0,600}onCarrierDead/.test(src),
    '静态纪律：fauna.recordExtinction 内确有 onCarrierDead 摘挂调用');
}

// ============================================================================
console.log('== 3) 部落 L4：查阅学科 ⇒ lore_subject 知识项（知识共享=carriers 累加）==');
// ============================================================================
{
  const pA = { id: 'pA_integ' };
  const pB = { id: 'pB_integ' };
  const r1 = workshop.knowledgeView(pA, 'physics', Date.now());
  ok(r1 && r1.ok, 'pA 查阅 physics 成功');
  const item = knowledge.query({ kind: knowledge.KIND.LORE_SUBJECT, topic: 'lore:physics' });
  ok(!!item, '查阅 physics ⇒ lore_subject 知识项产生');
  ok(item && item.carriers.some(c => c.kind === 'player' && c.id === 'pA_integ'), 'pA 是这条学问的载体');

  workshop.knowledgeView(pB, 'physics', Date.now() + 1000);
  const item2 = knowledge.query({ kind: knowledge.KIND.LORE_SUBJECT, topic: 'lore:physics' });
  ok(item2 && item2.carriers.length === 2, 'pB 同阅 physics ⇒ 幂并为同一条，carriers=2（知识共享）',
    item2 && JSON.stringify(item2.carriers));
  ok(knowledge.have({ kind: 'player', id: 'pB_integ' }, { kind: knowledge.KIND.LORE_SUBJECT }).length >= 1,
    'have(pB) 能查到这门学问（代际/同伴教学落点）');
}

// ============================================================================
console.log('== 4) 文明对抗：A3 战役结算 ⇒ enemy_habit 情报项自动产生 ==');
// ============================================================================
{
  huntBattle._reset();
  // 塞一个在线猎人到战役点，让 collectHuntersNear 收进 attacker
  world.state.players.set('pIntel_integ', { id: 'pIntel_integ', name: '燧', x: 300, y: 300, online: true });
  huntBattle.onBullHuntOutcome({
    player: { name: '燧' }, herd: { id: 'herd_intel_integ', name: '测试群', x: 300, y: 300 },
    success: true, lines: ['几支石矛同时递上去。']
  });
  const item = knowledge.query({ kind: knowledge.KIND.ENEMY_HABIT, topic: 'hunt:herd_intel_integ' });
  ok(!!item, '战役结算 ⇒ enemy_habit 情报知识项自动产生');
  ok(item && item.carriers.some(c => c.kind === 'player' && c.id === 'pIntel_integ'), '参战猎人是情报载体',
    item && JSON.stringify(item.carriers));
  world.state.players.delete('pIntel_integ');

  // 负例：无人参战 ⇒ emit 零载体 ⇒ 情报不创建（从未被发现=不存在）
  huntBattle._reset();
  huntBattle.onBullHuntOutcome({
    player: { name: 'x' }, herd: { id: 'herd_nohunter_integ', x: 9999, y: 9999 },
    success: true, lines: []
  });
  ok(knowledge.query({ kind: knowledge.KIND.ENEMY_HABIT, topic: 'hunt:herd_nohunter_integ' }) === null,
    '无人参战 ⇒ 情报不创建（从未被发现=知识不存在）');
}

// ============================================================================
console.log('== 5) 静态纪律：三对象镜像都是 try/catch 兜底、不破坏主流程 ==');
// ============================================================================
{
  const faunaSrc = _kiFs.readFileSync(_kiPath.join(SERVER_DIR, 'fauna.js'), 'utf8');
  const hbSrc = _kiFs.readFileSync(_kiPath.join(SERVER_DIR, 'huntBattle.js'), 'utf8');
  const wsSrc = _kiFs.readFileSync(_kiPath.join(SERVER_DIR, 'workshop.js'), 'utf8');
  ok(/knowledgeMod\.emit/.test(faunaSrc), 'fauna.recordDanger 镜像 emit trap_location');
  ok(/emitIntelligence/.test(hbSrc), 'huntBattle 结算钩子调 emitIntelligence');
  ok(/knowledgeMod\.KIND\.LORE_SUBJECT/.test(wsSrc), 'workshop.knowledgeView 登记 lore_subject');
}

console.log('\n== _verify_knowledge_integration: ' + (fails === 0 ? 'ALL OK' : fails + ' FAILED') + ' ==');
process.exit(fails ? 1 : 0);
