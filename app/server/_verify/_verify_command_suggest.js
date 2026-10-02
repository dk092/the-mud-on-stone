'use strict';
// _verify_command_suggest.js —— P0-4 指令近邻匹配兜底验证
// ===================================================================
// 测试 commands/registry.js 的 suggest() 返回值形状，以及 world.command()
//   在 resolveDirection 失败后的兜底报错里是否正确拼入"你是不是想敲 xxx"提示。
//
// 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）

const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-suggest-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require(path.join(__dirname, '..', 'world'));
const registry = require(path.join(__dirname, '..', 'commands', 'registry'));
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
}

// 进入一个测试角色
const r = world.enterWorld({ name: '测', role: 'member' });
const pid = r.player.id;

// ============ 1. registry.collectCommands() 基础 ============
console.log('\n== 1. 指令注册表基础 ==');
const cmds = registry.collectCommands();
ok('注册表非空（≥100）', cmds.length >= 100, `实际 ${cmds.length}`);
ok('包含已知指令「观察」', cmds.includes('观察'));
ok('包含已知指令「生火」', cmds.includes('生火'));
ok('包含 construction 指令「定坑址」', cmds.includes('定坑址'));
ok('包含分步工艺指令「清理兽皮，剔除残肉」', cmds.includes('清理兽皮，剔除残肉'));

// ============ 2. suggest() 返回值形状 ============
console.log('\n== 2. suggest() 返回值形状 ==');

// 精确匹配不应该命中（路由层先接住了）
ok('空输入返回 null', registry.suggest('') === null);
ok('单字输入返回 null', registry.suggest('挖') === null);
ok('完全无意义返回 null', registry.suggest('xyzabc') === null);

// 前缀匹配
ok('前缀匹配「插削」→ 有结果', typeof registry.suggest('插削') === 'string');
ok('前缀匹配是真实指令', cmds.includes(registry.suggest('插削')));

// 编辑距离 1，唯一候选
const s1 = registry.suggest('吃饭野果');
ok('编辑距离 1 → 返回 string', typeof s1 === 'string');
ok('编辑距离 1 命中真实指令（吃野果）', s1 === '吃野果');

// 编辑距离 1，多候选
const s2 = registry.suggest('打磨石矛');
ok('多候选 → 返回 {multi:[...]}', s2 && Array.isArray(s2.multi));
ok('多候选至少 2 个', s2 && s2.multi.length >= 2);
ok('多候选全是真实指令', s2 && s2.multi.every(c => cmds.includes(c)));

// ============ 3. world.command() 兜底文案 ============
console.log('\n== 3. command() 兜底提示文案 ==');

// 有命中时 → 包含"你是不是想敲"
const res1 = world.command(pid, '插削尖桩');
ok('「插削尖桩」兜底含提示',
  !res1.ok && res1.error.includes('你是不是想敲') && res1.error.includes('插尖桩'));

// 多候选时 → 并列列出
const res2 = world.command(pid, '打磨石矛');
ok('「打磨石矛」多候选兜底',
  !res2.ok && res2.error.includes('你是不是想敲') && res2.error.includes('打石矛'));

// 完全无命中 → 默认文案
const res3 = world.command(pid, 'xyzabc');
ok('「xyzabc」兜底无提示',
  !res3.ok && !res3.error.includes('你是不是想敲'));

// ============ 4. 边界 ============
console.log('\n== 4. 边界（长指令 / 含标点）==');
// 真实指令是「清理兽皮，剔除残肉」（带逗号），玩家敲「清理兽皮残肉」（无逗号）
// 编辑距离超过阈值 → 不给提示（安全退回默认）
const res4 = world.command(pid, '清理兽皮残肉');
ok('「清理兽皮残肉」长指令无近邻 → 默认文案',
  !res4.ok && !res4.error.includes('你是不是想敲'));

// ============ 5. 缓存重置 ============
console.log('\n== 5. 缓存机制 ==');
registry._resetCache();
const a = registry.collectCommands();
registry._resetCache();
const b = registry.collectCommands();
ok('缓存重置后结果一致', JSON.stringify(a.sort()) === JSON.stringify(b.sort()));

console.log(`\n== ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
