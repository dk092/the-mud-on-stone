// server/commands/index.js
// 指令模块汇总：每组导出 COMMANDS 数组，由 world.registerCommands() 注册
// 格式：[{ match: (raw)=>bool, handler: (playerId, raw, ctx)=>result }, ...]
'use strict';
const carcassCmds = require('./carcass');
const larderCmds = require('./larder');
const smokeCmds = require('./smoke');
const transportCmds = require('./transport');

module.exports = [
  ...carcassCmds,
  ...larderCmds,
  ...smokeCmds,
  ...transportCmds,
];
