// server/commands/index.js
// 指令模块汇总（预留入口）：每组导出 dispatch(raw, playerId, worldRef) → result|null
// world.js 当前直接 require('./commands/smoke')，此文件为未来批量迁移后统一入口
'use strict';

// 已迁移的指令组（handler 内联在 commands/*.js，通过 worldRef 访问 world 内部）
const smokeDispatch = require('./smoke');

// 迁移顺序：smoke ✅ → carcass → larder → transport → hunt → craft → inventory → state

module.exports = [
  smokeDispatch,
  // 后续组迁移后追加：...carcassDispatch, ...larderDispatch, ...transportDispatch, ...
];
