// death.js - 非即时死亡的"受创"入口与叙事层（无环依赖：只单向 require life）
// ============================================================================
// 【定位】health 见底的自然衰竭在 life.js 内部自动跌进濒死窗口；
//   被他人所伤 / 陷阱重伤等"外力"，统一从本模块 inflictWound 入口进入同一濒死流程。
//   - 本模块不认识世界、不认识 socket，只往 life 上挂伤口字段，并给出叙事文案。
//   - 真正"咽气"仍由 life.tickLife 在窗口耗尽时落定（hosted 托管期间冻结，不致死）。
//
// 【概率铁律】本层不写任何攻击/护甲/概率数字：输赢全靠叙事语气
//   （"他扑过来时手里攥着石头""夜色帮了你"），数值只藏在 woundProgress 里。
// ============================================================================

const life = require('./life');

/**
 * 让一名活人受创并进入濒死窗口。
 * @param {object} victimLife 受害者的 life 对象
 * @param {object} opts { cause?, severity?, sourceName? }
 *   - cause       死因同表（默认 'wound'）
 *   - severity    'grave'（近身要害）| 'light'（擦伤，几乎不致命）；默认 grave
 *   - sourceName  下手者名字（用于碑文与预兆）
 * @returns {{ok:boolean, enteredWounded:boolean, text:string, reason?:string}}
 */
function inflictWound(victimLife, { cause = 'wound', severity = 'grave', sourceName = null } = {}) {
  if (!victimLife) return { ok: false, enteredWounded: false, text: '（没有可伤的人）', reason: 'no_life' };
  if (victimLife.dead) return { ok: false, enteredWounded: false, text: '人已经不行了。', reason: 'dead' };
  if (victimLife.wounded) {
    return { ok: false, enteredWounded: false, text: '他已经倒在血泊里，再补也没了动静。', reason: 'already_wounded' };
  }

  const entered = life.enterWounded(victimLife, cause, { severity, sourceName });
  if (!entered) return { ok: false, enteredWounded: false, text: '他躲过了这一下。', reason: 'enter_failed' };

  const who = sourceName ? `${sourceName}` : '暗处来的手';
  const text = severity === 'light'
    ? `你吃了${who}一下，皮肉翻开，疼得眼前发黑——还撑得住，却不敢再动。`
    : `${who}一下撞在你要紧的地方，你只觉得浑身的血一下子往伤口涌，腿一软就栽了下去。`;
  return { ok: true, enteredWounded: true, text };
}

/**
 * 为已故角色写一行叙事碑文（压入身份 deceased.epitaph）。
 * @param {string} name
 * @param {object} lifeState 已死角色的 life 对象（含 deathCause / woundSource）
 * @returns {string}
 */
function woundEpitaph(name, lifeState = {}) {
  // 注意：形参**不可**再叫 life——那会遮蔽模块级的 `const life = require('./life')`，
  // 于是 `life.deathText` 取到的是"角色对象的 deathText"（undefined）→ 自然死必抛 TypeError。
  // 这个坑会让主循环 tickLife → finalizeDeath 在**任何饥荒/寿终**时崩溃，已修（v0.5.1）。
  const cause = lifeState.deathCause;
  if (cause === 'wound' && lifeState.woundSource) {
    return `${name}死在${lifeState.woundSource}手里——血浸透了草叶，再没能回到火堆旁。`;
  }
  // 自然死因：复用 life 模块的叙事
  return `${name}——` + life.deathText(cause);
}

module.exports = {
  inflictWound,
  woundEpitaph
};
