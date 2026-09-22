// server/commands/index.js
// 指令模块汇总入口：每组导出 dispatch(raw, playerId, worldRef) → result|null
// world.js command() 按数组顺序依次调用，不匹配返回 null 则继续走自身硬编码分支
'use strict';

const smoke = require('./smoke');
const transport = require('./transport');
const hunt = require('./hunt');
const haul = require('./haul');
const craft = require('./craft');
const learn = require('./learn');
const scout = require('./scout');
const larder = require('./larder');
const hosting = require('./hosting');
const state = require('./state');
const trap = require('./trap');
const conflict = require('./conflict');
const medical = require('./medical');
const repair = require('./repair');
const defense = require('./defense');

// 顺序：高频常用 → 低频运维 → 医疗/维修 → 营地防御 → 冲突（最后匹配，避免覆盖）
//   learn 紧跟在 craft 后：`教 / 观摩 / 试做 / 停止教学` 与打制同族，且不与其他组抢字头
module.exports = [smoke, transport, hunt, haul, craft, learn, scout, larder, hosting, state, trap, medical, repair, defense, conflict];
