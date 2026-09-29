'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 任何业务模块之前设定）——
const _fs = require('fs');
const _os = require('os');
const _path = require('path');
const _sandbox = _fs.mkdtempSync(_path.join(_os.tmpdir(), 'mud-verify-know-'));
process.env.MUD_DATA_DIR = _sandbox;
process.on('exit', () => { try { _fs.rmSync(_sandbox, { recursive: true, force: true }); } catch {} });

// ======================================================================
// _verify_ecology_knowledge.js —— P3 知识校正族（D1 ecology_consensus / D2 knowledge_seek_ecology）
// ----------------------------------------------------------------------
// 钉住的闭环不变量：D2(换季) → 在线玩家收到查生态学科的提示 → 玩家去 workshop 查阅生态学
//   → S3 埋点记 L0 knowledge_seek_ecology → L3 behavior-consensus 聚合 consensusEcology
//   → D1 读到 GROUP_ECOLOGY_CONSENSUS(>门) → firing 发叙事 + 落 CONSENSUS_BIAS 先验。
//
// 覆盖：
//   1. 配置层：D1/D2 scheme / gate / axon 映射就位；
//   2. TEMP_TREND 归一化语义（变冷=100/变暖=0）；
//   3. D1 生成端：GROUP_ECOLOGY_CONSENSUS 过门 firing / 过门静息 / axon=CONSENSUS_BIAS；
//   4. D2 生成端：SEASONAL_SHIFT≥40 firing / 季中静息 / axon=KNOWLEDGE_HINT；
//   5. D2 handler：在线玩家推 notice、托管/离线不代劳（notice 为空）；文案零裸数；
//   6. 闭环：L0 埋点 → L3 聚合 → D1 读到共识 firing；
//   7. CONSENSUS_BIAS 全局调制先验读口存在。
// ======================================================================

const behaviorLog = require('../behavior-log');
const consensus = require('../behavior-consensus');
const workshop = require('../workshop');
const constraints = require('../neuron/constraints');
const neuron = require('../neuron');
const { DENDRITES, normalize } = require('../neuron/dendrites');
const { AXONS, pickFor } = require('../neuron/axons');
const {
  makeEcologyConsensusNeuron,
  makeKnowledgeSeekEcologyNeuron,
} = require('../neuron/core');
const { SCHEMES } = require('../neuron/schemes');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

/** 把一个 neuron 推到稳态（喂同一组信号跑很久），返回膜电位。 */
function settle(n, signals, seconds) {
  n.membrane = 0;
  n.lastFireAt = null;
  n.step(seconds, signals);
  return n.membrane;
}

// ===========================================================================
console.log('== 1) 配置层：D1/D2 scheme / gate / axon 映射就位 ==');
ok(SCHEMES.ecology_consensus, 'D1 ecology_consensus scheme 已注册');
ok(SCHEMES.knowledge_seek_ecology, 'D2 knowledge_seek_ecology scheme 已注册');
ok(SCHEMES.ecology_consensus.gates[DENDRITES.GROUP_ECOLOGY_CONSENSUS] === 50,
  'D1 门 GROUP_ECOLOGY_CONSENSUS≥50（实际 ' + SCHEMES.ecology_consensus.gates[DENDRITES.GROUP_ECOLOGY_CONSENSUS] + '）');
ok(SCHEMES.knowledge_seek_ecology.gates[DENDRITES.SEASONAL_SHIFT] === 40,
  'D2 门 SEASONAL_SHIFT≥40（实际 ' + SCHEMES.knowledge_seek_ecology.gates[DENDRITES.SEASONAL_SHIFT] + '）');
ok(pickFor('ecology_consensus', 80) === AXONS.CONSENSUS_BIAS, 'D1 axon=CONSENSUS_BIAS');
ok(pickFor('knowledge_seek_ecology', 80) === AXONS.KNOWLEDGE_HINT, 'D2 axon=KNOWLEDGE_HINT');
ok(SCHEMES.ecology_consensus.scope === 'global', 'D1 scope=global');
ok(SCHEMES.knowledge_seek_ecology.scope === 'player', 'D2 scope=player');

// ===========================================================================
console.log('\n== 2) TEMP_TREND 归一化语义（变冷=100 / 变暖=0）==');
ok(normalize(DENDRITES.TEMP_TREND, -20) === 100, '未来大冷(-20℃)→100（实际 ' + normalize(DENDRITES.TEMP_TREND, -20) + '）');
ok(normalize(DENDRITES.TEMP_TREND, 20) === 0, '未来大暖(+20℃)→0（实际 ' + normalize(DENDRITES.TEMP_TREND, 20) + '）');
ok(normalize(DENDRITES.TEMP_TREND, 0) === 50, '平稳(0℃)→50（实际 ' + normalize(DENDRITES.TEMP_TREND, 0) + '）');
ok(normalize(DENDRITES.TEMP_TREND, -16) > normalize(DENDRITES.TEMP_TREND, 16), '变冷比变温暖（驱动南迁/求知）');

// ===========================================================================
console.log('\n== 3) D1 ecology_consensus 生成端 ==');
{
  const n = makeEcologyConsensusNeuron('eco_con_verify');
  ok(n.isDormant() === false, 'D1 无 eraGate，stage1 即活');
  // 群体共识强（100）→ 过门 firing
  const mStrong = settle(n, {
    [DENDRITES.GROUP_ECOLOGY_CONSENSUS]: 100,
    [DENDRITES.SEASON_PHASE]: 50,
  }, 3600);
  ok(mStrong >= n.threshold, '群体共识100 → firing（膜电位 ' + mStrong.toFixed(1) + ' / 阈 ' + n.threshold + '）');
  const fired = n.checkFire(1e12);
  ok(fired !== null, '过门后 checkFire 出事件');
  ok(fired && pickFor(n.kind, fired.strength) === AXONS.CONSENSUS_BIAS, 'D1 事件 axon=CONSENSUS_BIAS');
  // 群体共识弱（30 < 门 50）→ gate 关 → 静息
  const n2 = makeEcologyConsensusNeuron('eco_con_verify2');
  const mWeak = settle(n2, {
    [DENDRITES.GROUP_ECOLOGY_CONSENSUS]: 30,
    [DENDRITES.SEASON_PHASE]: 100,
  }, 3600);
  ok(mWeak < n2.threshold, '群体共识30(<50) → 静息不 firing（膜电位 ' + mWeak.toFixed(1) + '）');
  ok(n2.checkFire(2e12) === null, '弱共识永不 firing');
}

// ===========================================================================
console.log('\n== 4) D2 knowledge_seek_ecology 生成端 ==');
{
  const n = makeKnowledgeSeekEcologyNeuron('know_eco_verify', 'p_verify_d2');
  // 季中平稳（shift20 < 门40）→ 静息
  const mCalm = settle(n, {
    [DENDRITES.SEASONAL_SHIFT]: 20,
    [DENDRITES.TEMP_TREND]: 50,
    [DENDRITES.FIRST_SEED_TRY]: 0,
  }, 3600);
  ok(mCalm < n.threshold, '季中平稳(shift20) → 静息（膜电位 ' + mCalm.toFixed(1) + ' / 阈 ' + n.threshold + '）');
  ok(n.checkFire(1e12) === null, '季中平稳永不 firing');
  // 换季突变（shift100）→ firing
  const mShift = settle(n, {
    [DENDRITES.SEASONAL_SHIFT]: 100,
    [DENDRITES.TEMP_TREND]: 100,
    [DENDRITES.FIRST_SEED_TRY]: 0,
  }, 3600);
  ok(mShift >= n.threshold, '换季突变(shift100) → firing（膜电位 ' + mShift.toFixed(1) + '）');
  const f = n.checkFire(2e12);
  ok(f !== null && pickFor(n.kind, f.strength) === AXONS.KNOWLEDGE_HINT, 'D2 事件 axon=KNOWLEDGE_HINT');
}

// ===========================================================================
console.log('\n== 5) D2 handler：在线推 notice / 托管离线不代劳 ==');
{
  const onlineP = { id: 'p_on', online: true, life: { dead: false }, name: '阿石' };
  const hostedP = { id: 'p_host', online: false, life: { dead: false }, name: '阿木' };
  const deadP = { id: 'p_dead', online: true, life: { dead: true }, name: '阿谷' };
  const state = new Map([['p_on', onlineP], ['p_host', hostedP], ['p_dead', deadP]]);
  const ctx = { world: { state: { players: state } } };

  const rOnline = constraints.handle(AXONS.KNOWLEDGE_HINT, { playerId: 'p_on' }, ctx);
  ok(rOnline.ok === true && typeof rOnline.notice === 'string' && rOnline.notice.length > 0,
    '在线玩家 firing → 推叙事提示（notice 非空）', rOnline.notice);
  // 零裸数：文案不出现阿拉伯数字/百分比（铁律 1）
  ok(rOnline.notice && !/\d/.test(rOnline.notice), 'D2 notice 零裸数（无阿拉伯数字）', rOnline.notice);
  ok(rOnline.notice && /皮子|鸟兽|天时/.test(rOnline.notice), '文案指向 workshop 生态学科记载');

  const rHosted = constraints.handle(AXONS.KNOWLEDGE_HINT, { playerId: 'p_host' }, ctx);
  ok(rHosted.ok === true && !rHosted.notice, '托管/离线 firing → 不代劳（notice 为空）');

  const rDead = constraints.handle(AXONS.KNOWLEDGE_HINT, { playerId: 'p_dead' }, ctx);
  ok(rDead.ok === true && !rDead.notice, '已死玩家 → 不推 notice');
}

// ===========================================================================
console.log('\n== 6) 闭环：workshop 查阅生态学 → L0 埋点 → L3 聚合 → D1 读到 firing ==');
{
  behaviorLog._internals._reset();
  // 模拟 4 个玩家在 workshop 查阅生态学科（走真实 knowledgeView，触发 S3 埋点）
  const now = Date.now();
  for (const pid of ['loop_u1', 'loop_u2', 'loop_u3', 'loop_u4']) {
    const pl = { id: pid, token: 'tk_' + pid, x: 30, y: -80, life: { hunger: 80, thirst: 60, fatigue: 20, health: 95 } };
    workshop.knowledgeView(pl, 'ecology', now);          // 动物行为
    workshop.knowledgeView(pl, 'botany', now + 1000);     // 植物物候
  }
  // 另有 1 个玩家只做无关行为（分母用）
  behaviorLog.record({ id: 'loop_u5', x: 0, y: 0, life: {} }, 'gather', true, {});

  // ① L0：knowledge_seek_ecology 事件确实落了
  const l0entries = behaviorLog.readAll().entries.filter(e => e.action === 'knowledge_seek_ecology');
  ok(l0entries.length >= 8, '① L0 埋点：生态查阅产生 knowledge_seek_ecology 事件（实际 ' + l0entries.length + '）');

  // ② L3：聚合出 consensusEcology（0-100，样本≥3）
  const BIG_WIN = 400 * 24 * 3600 * 1000;
  const consensusEco = consensus.ecologySeekConsensus(null, BIG_WIN);
  ok(consensusEco > 0, '② L3 聚合：consensusEcology > 0（实际 ' + consensusEco + '）');
  ok(consensusEco >= 0 && consensusEco <= 100, '② L3 值在 [0,100]');

  // ③ D1：把 consensusEcology 喂给 GROUP_ECOLOGY_CONSENSUS（经 normalize，生产同路径）
  const nD1 = makeEcologyConsensusNeuron('eco_con_loop');
  const fed = normalize(DENDRITES.GROUP_ECOLOGY_CONSENSUS, consensusEco);
  const mLoop = settle(nD1, {
    [DENDRITES.GROUP_ECOLOGY_CONSENSUS]: fed,
    [DENDRITES.SEASON_PHASE]: 50,
  }, 3600);
  ok(fed >= 50, '③ consensusEcology 经归一化后过 D1 门（' + fed.toFixed(1) + '≥50）');
  ok(mLoop >= nD1.threshold, '③ D1 读到群体生态共识 → firing（膜电位 ' + mLoop.toFixed(1) + '）');

  // ④ 反向：没有生态查阅（样本不足）→ consensusEcology=0 → D1 静息
  behaviorLog._internals._reset();
  const empty = consensus.ecologySeekConsensus(null, BIG_WIN);
  ok(empty === 0, '④ 无生态查阅 → consensusEcology=0（实际 ' + empty + '）');
  const nD1b = makeEcologyConsensusNeuron('eco_con_loop_b');
  const mEmpty = settle(nD1b, {
    [DENDRITES.GROUP_ECOLOGY_CONSENSUS]: normalize(DENDRITES.GROUP_ECOLOGY_CONSENSUS, empty),
    [DENDRITES.SEASON_PHASE]: 50,
  }, 3600);
  ok(mEmpty < nD1b.threshold, '④ 无共识 → D1 静息（膜电位 ' + mEmpty.toFixed(1) + '）');
}

// ===========================================================================
console.log('\n== 7) CONSENSUS_BIAS 全局调制先验读口 ==');
ok(typeof neuron.getConsensusBias === 'function', 'neuron.getConsensusBias() 导出');
ok(neuron.getConsensusBias() === 0, '初始 bias=0（无人形成共识）', 'got ' + neuron.getConsensusBias());

// ===========================================================================
console.log(fails === 0 ? '\nECOLOGY KNOWLEDGE OK' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
