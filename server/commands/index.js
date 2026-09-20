// server/commands/index.js
// 指令模块汇总入口：每组导出 dispatch(raw, playerId, worldRef) → result|null
// world.js command() 先依次调用各 dispatch，不匹配则走自身硬编码分支（逐步迁移中）
'use strict';

const smokeDispatch = require('./smoke');
const transportDispatch = require('./transport');
const huntDispatch = require('./hunt');
const craftDispatch = require('./craft');

// 注意：顺序很重要 —— 后注册的组可以覆盖前面的
module.exports = [
  smokeDispatch,
  transportDispatch,
  huntDispatch,
  craftDispatch,
];
