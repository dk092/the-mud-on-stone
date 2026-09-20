// server/commands/index.js
// 指令模块汇总入口：每组导出 dispatch(raw, playerId, worldRef) → result|null
// world.js command() 按数组顺序依次调用，不匹配返回 null 则继续走自身硬编码分支
'use strict';

const smoke = require('./smoke');
const transport = require('./transport');
const hunt = require('./hunt');
const craft = require('./craft');
const scout = require('./scout');
const larder = require('./larder');
const hosting = require('./hosting');
const state = require('./state');
const trap = require('./trap');

// 顺序：先跑"高频常用"组，再跑"低频/运维"组
// construction 循环转发 + 分步指令 + chat/movement 留在 world.js
module.exports = [smoke, transport, hunt, craft, scout, larder, hosting, state, trap];
