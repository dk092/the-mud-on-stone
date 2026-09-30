'use strict';
const path = require('path');

/**
 * 数据根目录解析。
 *
 * 默认：server/.data
 * 验证脚本可设环境变量 MUD_DATA_DIR 指向临时沙箱，使所有模块的数据读写
 * 与真实 .data 完全隔离（见 AGENTS.md §3.3），根治 _verify 污染真实世界的问题。
 *
 * 重要：各模块在「加载期」即解析此路径，因此 MUD_DATA_DIR 必须在 require 之前设定。
 *
 * @returns {string} 绝对路径
 */
function dataRoot() {
  return process.env.MUD_DATA_DIR
    ? path.resolve(process.env.MUD_DATA_DIR)
    : path.join(__dirname, '.data');
}

module.exports = { dataRoot };
