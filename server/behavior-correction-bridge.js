'use strict';
// behavior-correction-bridge.js — D2：L4 校正样本 → C1 知识项 的接口桥
// ============================================================================
// 【定位】L4（behavior-correction.js）与 C1（knowledge.js）之间的**唯一接缝**。
//   任务依据 docs/29 D2：「校正样本 = 知识项来源之一」。本模块不实现任何新校正逻辑，
//   也**不改 knowledge.js 的核心**（硬约束）——它只是一个翻译层：
//   把 L4 落盘的"偏离样本"翻译成一次 knowledge.emit() 调用，让"这一族人在某件事上
//   长期和教科书说的不一样"成为一条可被传播/灭失的知识项。
//
// ---------------------------------------------------------------------------
// 【为什么单独一个桥文件，而不是让 behavior-correction.js 直接 require knowledge】
//   1. behavior-correction.js 的铁律是"只写校正日志、不碰神经元、不产生其它副作用"
//      （_verify_behavior_correction §6 钉死：沙箱 world/ 下只能出现 correction-log.json）。
//      一旦它直接 require knowledge，落盘就会多一个 knowledge.json，破坏该不变量。
//   2. 桥是**显式、按需**的：运营/离线管线决定"把这条偏离样本登记为知识项"时才调；
//      L4 在线跑批时绝不自动 emit（保持 L4 只记日志的克制）。
//
// 【铁律】
//   · ★永不在线改神经元权重：本文件不 require neuron/，不写任何神经元状态；
//   · ★零裸数对玩家：payload 里的 consensusRate/baseline 只活在服务端知识项 JSON，
//     不下发玩家文案（知识项 payload 是黑盒，C3 未来反哺行为时走 gates 不走数值播报）；
//   · 知识私有（铁律 4）：知识项的载体 = 文明单元弱引用 {kind:'unit',id}，
//     单元覆灭 → onCarrierDead('unit:id') 摘挂 → 最后一个载体没了知识灭失，不继承。
// ============================================================================

const knowledge = require('./knowledge');
const l4 = require('./behavior-correction');

/**
 * C1 知识项类别：L4 校正样本登记成的知识项 kind。
 * docs/32 §二明确「KIND，C2 可继续扩展」——这里以消费方身份新增一个 kind 字符串，
 * 不改 knowledge.js 的 KIND 枚举（枚举仅作文档约定）。待 C2 正式登记时可挪进 knowledge.js。
 */
const CORRECTION_KIND = 'l4_correction';

/**
 * 文明单元载体弱引用：{ kind:'unit', id: unitId }。
 * 与 docs/19 §4.4「载体 = 个体或文明单元」对齐；铁律 4：单元死了调 onCarrierDead 摘挂。
 */
function unitRef(unitId) {
  const u = (typeof unitId === 'string' && unitId.trim()) ? unitId.trim() : l4.DEFAULT_UNIT;
  return { kind: 'unit', id: u };
}

/**
 * 把一条 L4 deviation 记录翻译成一次 knowledge.emit()。
 *
 * 幂等：同 kind + topic 已存在活跃项时，knowledge.emit 会自动合并载体（不重复建项），
 *   所以同一单元在同一 action+direction 上反复偏离，只是不断"重触"同一条知识项。
 *
 * @param {object} deviationEntry  correction-log 里 type==='deviation' 的一条记录
 * @param {string} unitId          文明单元 id（缺省 'default'）
 * @returns {object|null} knowledge.emit 的返回（知识项公开形状）；入参不是 deviation ⇒ null
 */
function sampleToKnowledge(deviationEntry, unitId) {
  if (!deviationEntry || deviationEntry.type !== 'deviation') return null;
  const u = unitId || (deviationEntry.unit) || l4.DEFAULT_UNIT;
  const action = String(deviationEntry.action || 'unknown');
  const direction = deviationEntry.deviationDirection === 'above' ? 'above' : 'below';
  // topic 语义键：哪一族 + 在哪个行为上 + 往哪个方向偏离。同键幂等合并。
  const topic = 'correction:' + u + ':' + action + ':' + direction;
  return knowledge.emit({
    kind: CORRECTION_KIND,
    topic,
    payload: {
      source: 'l4_correction',                 // 标记来源（C2/C3 据此分辨校正样本）
      action,
      direction,
      evidenceTier: deviationEntry.evidenceTier || 'inferred',
      baseline: deviationEntry.knowledgeBaseline,
      observed: deviationEntry.consensusRate,
      context: deviationEntry.context || null,
      loggedAt: deviationEntry.ts || Date.now()
    },
    carriers: [unitRef(u)],
    // 校正样本是"一族人的集体经验"——文化级共享、代际相传（teaching），不是当场口耳。
    propagation: {
      scope: knowledge.SCOPE.CULTURAL,
      latencyMs: 0,
      trigger: knowledge.TRIGGER.TEACHING
    }
  });
}

/**
 * 便捷：把某单元**最近的偏离样本**批量登记为知识项（幂等）。
 * @param {string} unitId
 * @param {number} [limit] 最多取最近多少条 deviation（默认 10）
 * @returns {Array<object>} 成功 emit 的知识项（重复合并的也返回）
 */
function exportUnitDeviations(unitId, limit) {
  const rep = l4.unitReport(unitId, limit == null ? 10 : limit);
  const out = [];
  for (const e of rep.recent || []) {
    const item = sampleToKnowledge(e, rep.unit);
    if (item) out.push(item);
  }
  return out;
}

/**
 * 反查：某文明单元目前"知道"的校正样本类知识项（C3 反哺行为 / 运营审计用）。
 * 走 knowledge.have 只读视图，extinct 项自动不返回。
 * @param {string} unitId
 * @returns {Array<object>}
 */
function unitKnowledgeSamples(unitId) {
  return knowledge.have(unitRef(unitId), { kind: CORRECTION_KIND });
}

module.exports = {
  CORRECTION_KIND,
  sampleToKnowledge,
  exportUnitDeviations,
  unitKnowledgeSamples
};
