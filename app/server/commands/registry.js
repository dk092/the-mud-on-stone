'use strict';
// server/commands/registry.js
// 运行时指令词收集器 —— 为 world.js command() 的"近邻匹配兜底"提供候选词库。
//
// 【为什么不硬编码】dispatch 链是动态的（construction.COMMANDS 从 TYPES 构建、
//   CRAFTS 的 manualSteps 从工艺表生成），硬编码会漂移。
//
// 【收集策略】
//   1) 扫描 commands/*.js 源码里的 `raw === 'xxx'` 和 `raw === "xxx"`（精确匹配词）
//   2) 扫描 world.js command() 里的硬编码精确匹配
//   3) 运行时 require construction 读 COMMANDS 数组的指令名
//   4) 运行时 require world 读 CRAFTS 的 manualSteps[].cmd
//
// 【使用方式】commands/registry.js 只在 world.js command() 兜底失败时被调用——
//   它不影响正常路由，只是"没听懂要往哪走"之后多给一个"你是不是想敲 xxx"的提示。

const fs = require('fs');
const path = require('path');

let _cache = null;

/** 从源码文件提取所有 `raw === 'xxx'` / `raw === "xxx"` 里的字符串字面量 */
function _extractRawEquals(src) {
  const out = new Set();
  // 单引号和双引号两种
  // digit-ok: 正则反向引用 \1 是语法不是数字，行内无玩家文案
  const re = /raw\s*===\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1/g;
  let m;
  while ((m = re.exec(src))) {
    out.add(m[2]);
  }
  return out;
}

/** world.js command() 里硬编码的精确匹配指令（commands/ 覆盖不到的那些） */
const WORLD_HARDCODE = new Set([
  // 核心路由
  '观察', '查看周围', 'look',
  '帮助', 'help', '指令',
  '饮水', '记录', '停止', '取消',
  '转职', '转换分工', '换分工',
  '说',                                      // 自由文本前缀，提示时要小心
  '添加枯枝', '添加干柴', '补柴',
  '加固火堆', '彻夜稳燃', '彻夜燃火',
  // 转向
  '转身', '回身', '左转', '向左转', '往左转', '右转', '向右转', '往右转',
  // 回家（正则匹配，但列进去做提示）
  // '回家', '回去', '往回走', '回家去', '回洞' —— 被正则 /(回家|回去|往回走|回家去|回洞)/ 捕获
  // 侦察变体（scout.js 已接管，但 commands/scout.js 里 startsWith('瞭望') / /^瞭望/ 是正则）
  // defense 硬编码
  '查看洞口', '掩埋尸体', '搬石头',
]);

// 从 world.js command() 正则里提取的前缀词（不是精确匹配，但提示有用）
const WORLD_REGEX_PREFIXES = [
  '回家', '回去', '往回走', '回家去', '回洞',
  '瞭望', '潜行', '分工', '领活', '集体猎象',
  '刺', '扎', '捅',
];

function collectCommands() {
  if (_cache) return _cache;
  const all = new Set();
  const SERVER_DIR = path.join(__dirname, '..');

  // 1) 扫描 commands/*.js
  const cmdDir = path.join(SERVER_DIR, 'commands');
  if (fs.existsSync(cmdDir)) {
    for (const f of fs.readdirSync(cmdDir)) {
      if (!f.endsWith('.js') || f === 'registry.js') continue;
      const src = fs.readFileSync(path.join(cmdDir, f), 'utf8');
      for (const w of _extractRawEquals(src)) all.add(w);
    }
  }

  // 2) 扫描 world.js
  const worldPath = path.join(SERVER_DIR, 'world.js');
  if (fs.existsSync(worldPath)) {
    const src = fs.readFileSync(worldPath, 'utf8');
    for (const w of _extractRawEquals(src)) all.add(w);
  }

  // 3) world.js 硬编码补充
  for (const w of WORLD_HARDCODE) all.add(w);
  for (const w of WORLD_REGEX_PREFIXES) all.add(w);

  // 4) 运行时：construction.COMMANDS（surveyCmd + stages.name）
  try {
    const construction = require(path.join(SERVER_DIR, 'construction'));
    if (construction && Array.isArray(construction.COMMANDS)) {
      for (const [cmdName] of construction.COMMANDS) {
        all.add(cmdName);
      }
    }
  } catch {}  // require 失败就跳过（某些测试环境可能没有）

  // 5) 运行时：CRAFTS 的 manualSteps（分步工艺链的精确 cmd）
  try {
    // CRAFTS 在 world.js 内部，没有直接导出
    // 但 dispatchManualCraft 会在 world.command() 里被调用，
    // 我们只能扫源码 —— manualSteps 的 cmd 字段用的是 `cmd: 'xxx'` 字面量
    if (fs.existsSync(worldPath)) {
      const src = fs.readFileSync(worldPath, 'utf8');
      // 匹配 manualSteps 里的 cmd: 'xxx'
      const re2 = /cmd\s*:\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1/g;
      let m;
      while ((m = re2.exec(src))) {
        all.add(m[2]);
      }
    }
  } catch {}

  // 6) trapRepair / defense / smoke / haul / transport 等模块的源码扫描
  // （它们也是 raw === 'xxx' 模式，上面的 world.js 扫描已覆盖一部分，
  //   这里再扫一遍各自文件）
  const _extra = ['construction_deadfall', 'transport', 'smoke', 'defense', 'trap_repair', 'haul', 'landmark'];
  for (const mod of _extra) {
    const p = path.join(SERVER_DIR, mod + '.js');
    if (fs.existsSync(p)) {
      const src = fs.readFileSync(p, 'utf8');
      for (const w of _extractRawEquals(src)) all.add(w);
    }
  }

  // 7) 小写英文别名（help/look 等）
  all.add('help');
  all.add('look');

  // 转成数组，按长度排序（短词放前面，编辑距离匹配时更准）
  _cache = Array.from(all).filter(w => w && w.length >= 1);
  return _cache;
}

/**
 * 简单 Levenshtein 编辑距离。
 * @returns 0 表示完全相同，>=1 表示差几步
 */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  // 只比前 20 个字符（中文指令都很短，没必要更长）
  if (a.length > 20) a = a.slice(0, 20);
  if (b.length > 20) b = b.slice(0, 20);
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/**
 * 给一个"拼错的指令"找最像的真实指令。
 * @param {string} raw 玩家输入的原始指令
 * @param {number} [maxEdits=2] 允许的最大编辑距离（中文短指令 2 步差不多了）
 * @returns {string|null} 最像的那个；找不到或不唯一返回 null
 */
function suggest(raw, maxEdits) {
  maxEdits = maxEdits || 2;
  const pool = collectCommands();

  // 空输入或单字不提示
  if (!raw || raw.length < 2) return null;

  let best = null, bestDist = maxEdits + 1;
  const candidates = [];  // 并列最像的

  for (const cmd of pool) {
    // 完全匹配不应该走到这里（路由会先接住），但兜底也算
    if (cmd === raw) continue;

    // 前缀匹配（比编辑距离更精准的近邻）
    if (cmd.length >= 2 && cmd.startsWith(raw)) {
      // 输入是某个指令的前缀 → 这个一定比编辑距离好
      candidates.push({ cmd, dist: -1 });
      continue;
    }

    // 编辑距离
    // 剪枝：长度差超过 maxEdits 的不可能在阈值内
    if (Math.abs(cmd.length - raw.length) > maxEdits) continue;

    const d = levenshtein(raw, cmd);
    if (d <= maxEdits) {
      if (d < bestDist) {
        bestDist = d;
        best = cmd;
        candidates.length = 0;
        candidates.push({ cmd, dist: d });
      } else if (d === bestDist && bestDist <= maxEdits) {
        candidates.push({ cmd, dist: d });
      }
    }
  }

  // 有前缀匹配就用它（优先级最高）
  const prefixHits = candidates.filter(c => c.dist === -1);
  if (prefixHits.length === 1) return prefixHits[0].cmd;
  if (prefixHits.length > 1) {
    // 多个前缀都匹配 → 挑最长的那个（信息量最大）
    prefixHits.sort((a, b) => b.cmd.length - a.cmd.length);
    return prefixHits[0].cmd;
  }

  // 编辑距离匹配
  const editHits = candidates.filter(c => c.dist >= 0);
  if (editHits.length === 1) return editHits[0].cmd;

  // 多个并列 → 如果距离是 1 可以多给几个提示，但不唯一就不说
  if (editHits.length > 1 && bestDist === 1) {
    // 距离 1 有多个 → 列前 3 个
    editHits.sort((a, b) => a.cmd.length - b.cmd.length);
    // 让 world.js 来拼接文案
    return { multi: editHits.slice(0, 3).map(c => c.cmd) };
  }

  return best;
}

/** 调试/验证用：强制重建缓存 */
function _resetCache() { _cache = null; }

module.exports = { collectCommands, suggest, _resetCache };
