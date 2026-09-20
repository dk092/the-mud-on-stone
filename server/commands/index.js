// server/commands/index.js
// 指令模块汇总入口：每组导出 dispatch(raw, playerId, worldRef) → result|null
// world.js command() 按数组顺序依次调用，不匹配返回 null 则继续走自身硬编码分支
'use strict';

const smoke = require('./smoke');
const transport = require('./transport');
const hunt = require('./hunt');
const craft = require('./craft');

module.exports = [smoke, transport, hunt, craft];
