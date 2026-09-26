// server/commands/research.js
// F7 私有技能（docs/07）：「研究 <做法描述>」→ 模板白名单+超纲否决+试错门槛 → 私有配方
//                     「教 <技能名>」→ 当面教学传播（教者近旁在线玩家习得，taughtTo 留痕）
'use strict';

module.exports = function dispatch(raw, playerId, world) {
  const m = /^(研究)\s*(.+)$/.exec(raw);
  if (m) return world.researchCmd(playerId, m[2].trim());
  const t = /^(教)\s*(.+)$/.exec(raw);
  if (t) return world.teachSkillCmd(playerId, t[2].trim());
  return null;
};
