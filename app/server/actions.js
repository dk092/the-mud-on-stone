'use strict';
// actions.js —— AI 动作原语（Phase 2：契约 2 的通信面）
//   AI 只能发这组原语（经约束校验器），不能自由发挥自然语言动作。
//   mapsTo：校验通过后转成玩家命令文本（Phase 3 LLM 接入后，走与玩家相同的 world.command 通道）。
//   ⛔ 本表只做**定义与映射**，不执行任何世界变更；执行一律走现有命令层。
'use strict';

const ACTIONS = [
  { id: 'move_to',      params: { zone: 'string' }, mapsTo: (a) => `托付族里` /* 迁移/赶路；Phase3细化 */ },
  { id: 'gather',       params: { resource: 'string' }, mapsTo: (a) => `采集 ${a.resource}` },
  { id: 'hunt',         params: { target: 'string', method: 'string' }, mapsTo: (a) => a.method === 'spear' ? '刺杀' : '掷矛' },
  { id: 'shout',        params: {}, mapsTo: () => '呐喊' },
  { id: 'craft',        params: { item: 'string' }, mapsTo: (a) => `制作 ${a.item}` },
  { id: 'rest',         params: {}, mapsTo: () => '托管' },
  { id: 'flee',         params: {}, mapsTo: () => '托管' /* 撤离：Phase3按现场细化 */ },
  { id: 'observe',      params: {}, mapsTo: () => '观察' },
  { id: 'follow_group', params: {}, mapsTo: () => '托付族里' },
  { id: 'avoid_zone',   params: { zone: 'string' }, mapsTo: () => '观察' /* 绕行：Phase3细化 */ },
  { id: 'research',     params: { topic: 'string' }, mapsTo: (a) => `研究 ${a.topic}` }
];

const BY_ID = new Map(ACTIONS.map(a => [a.id, a]));

/**
 * 校验动作是否符合原语 schema（不含约束判定）
 * @returns {{ok:boolean, error?:string}}
 */
function validatePrimitive(action) {
  if (!action || typeof action !== 'object' || typeof action.act !== 'string') {
    return { ok: false, error: 'invalid_action' };
  }
  const def = BY_ID.get(action.act);
  if (!def) return { ok: false, error: 'unknown_action:' + action.act };
  for (const [k, type] of Object.entries(def.params || {})) {
    const v = action[k];
    if (v === undefined) return { ok: false, error: 'missing_param:' + k };
    if (type === 'string' && typeof v !== 'string') return { ok: false, error: 'bad_param:' + k };
  }
  return { ok: true };
}

module.exports = { ACTIONS, BY_ID, validatePrimitive };
