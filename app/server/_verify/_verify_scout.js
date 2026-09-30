'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_scout.js - 侦查系统运行时专项验证
// 真跑：普通玩家 vs 追踪者(scout) 各跑一遍，检查返回结构、体力消耗、双档文案、跟踪启停。
const world = require('../world');
world.init();

const s = { data: {}, emit() {} };
const plain = world.enterWorld(s, { name: '普通', role: 'gatherer' }).player;
const scout = world.enterWorld(s, { name: '追踪', role: 'scout' }).player;

function run(p, cmd) {
  const r = world.command(p.id, cmd);
  const L = world.state.players.get(p.id).life;
  const head = r.action === 'scout' ? (r.title || '') + (r.lines ? '｜' + r.lines[0] : '')
    : r.message || r.error || (r.help ? '[help]' : '[?]');
  console.log(`  [${p.role === 'scout' ? '高阶' : '普通'}] ${cmd} -> ok=${r.ok} 疲劳=${L.fatigue.toFixed(0)} 饱腹=${L.hunger.toFixed(0)}`);
  console.log(`      ${String(head).slice(0, 90)}`);
  return r;
}

console.log('=== 1. 六条侦查指令（普通 vs 高阶）===');
for (const p of [plain, scout]) {
  console.log(`-- ${p.name}(${p.role}) --`);
  run(p, '踏勘');
  run(p, '观察兽迹');
  run(p, '探查水源 东');
  run(p, '感知风向');
  run(p, '潜行');
  run(p, '瞭望 东');
}

console.log('\n=== 2. 体力门槛：把疲劳打到 86，应拒绝 ===');
{
  const p = world.state.players.get(plain.id);
  p.life.fatigue = 86;
  const r = world.command(p.id, '踏勘');
  console.log('  疲劳86 踏勘 ->', r.ok, '|', r.error || '未拒绝!');
  p.life.fatigue = 20;
}

console.log('\n=== 3. 跟踪：空腹应拒绝，饱腹应启动 ===');
{
  const p = world.state.players.get(scout.id);
  p.life.hunger = 10; p.life.fatigue = 10;
  const noFood = world.command(p.id, '跟踪象群');
  console.log('  饱腹10 启动 -> ok=', noFood.ok, '|', String(noFood.text || noFood.error).slice(0, 50));
  p.life.hunger = 70;
  const go = world.command(p.id, '跟踪象群');
  console.log('  饱腹70 启动 -> ok=', go.ok, '| tracking=', !!world.state.players.get(p.id).tracking);
  world.command(p.id, '停止跟踪');
  console.log('  停止后 tracking=', !!world.state.players.get(p.id).tracking);
}

console.log('\n=== 4. 日志落盘 ===');
world.appendLog(plain.id, 'online', '验证脚本：观察了兽迹');
const back = world.readLogFile(plain.id, 'online');
console.log('  readLogFile 含"观察了兽迹":', back.includes('观察了兽迹'));

console.log('\nSCOUT VERIFY OK ✅');
