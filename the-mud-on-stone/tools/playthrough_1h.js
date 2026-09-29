'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const path = _vdPath;
const SANDBOX = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-1h-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _vdFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// playthrough_1h.js —— 本地服务器 1 小时模拟：在线操作（加速）→ 下线托管（加速）→ 两份汇报
// 时间加速：接管 Date.now 为虚拟时钟（verify 惯例），指令全部走真实 command 路径
const world = require('../server/world');
const life = require('../server/life');
const fauna = require('../server/fauna');
const explore = require('../server/explore');

// —— 虚拟时钟：起点 = 今天 08:00 ——
const REAL_NOW = Date.now;
const START = (() => { const d = new Date(REAL_NOW()); d.setHours(8, 0, 0, 0); return d.getTime(); })();
let FAKE = START;
Date.now = () => FAKE;

// —— 确定性演示：固定随机数（> 所有 failChance），打制工序不失手 ——
const REAL_RAND = Math.random;
Math.random = () => 0.99;

world.init();

const fakeSocket = { data: {}, emit() {} };
const entered = world.enterWorld(fakeSocket, { name: '阿石', role: 'member' });
const pid = entered.player.id;
const p = world.state.players.get(pid);

// —— 对话与汇报收集 ——
const DIALOG = [];
let clockMin = 0;
const stamp = () => {
  const d = new Date(FAKE);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
function say(line) { DIALOG.push(`${stamp()}  ${line}`); }
function hr() { DIALOG.push('-'.repeat(46)); }

function step(min) { FAKE += min * 60 * 1000; clockMin += min; }

/** 执行一条真实指令；推进 tick 完成进行中的任务；对齐 index.js 的日志行为 */
function cmd(text, costMin) {
  say(`> ${text}`);
  const r = world.command(pid, text);
  if (!r.ok) {
    say(`  ✗ ${r.error || '（无响应）'}`);
    world.appendLog(pid, 'online', `> ${text}（未成）${r.error || ''}`);
  } else {
    const logLine = (r.title || '') + ' ' + (r.lines || []).join(' / ');
    world.appendLog(pid, 'online', logLine);
    if (r.title) say(`  ${r.title}`);
    for (const line of (r.lines || [])) if (line) say(`  ${line}`);
    if (!r.lines && r.report && r.report.tactical) {
      for (const line of r.report.tactical.slice(0, 4)) say(`  ${line}`);
    }
    if (r.action === 'task_started') say(`  （已启程）`);
  }
  // 服务器 5s tick 等价物：让移动/打制按当前虚拟时间结算
  world.tickTasks();
  step(costMin == null ? 2 : costMin);
  say('');
  return r;
}

/** 传送到某类资源跟前（加速演示：跳过逐段赶路） */
function goTo(matcher, label) {
  const cands = world.state.resources.filter(matcher)
    .map(r => ({ r, d: Math.hypot((r.x + (r.width || 16) / 2) - p.x, (r.y + (r.height || 16) / 2) - p.y) }))
    .sort((a, b) => a.d - b.d);
  if (!cands.length) { say(`  （附近找不到${label}，作罢）`); return false; }
  const t = cands[0].r;
  // 落点 = 资源中心（采集距离以中心计，偏移会导致「还有约 42m」被拒）
  p.x = t.x + (t.width || 16) / 2;
  p.y = t.y + (t.height || 16) / 2;
  step(20); // 赶路按 20 分钟计（虚拟）
  say(`  （走了约 20 分钟，到「${t.name || label}」跟前）`);
  world.appendLog(pid, 'online', `（赶路）到「${t.name || label}」跟前`);
  return true;
}

// ==================== 在线 1 小时 ====================
say('');
hr(); say('【在线阶段 · 亲手操作 1 小时（加速演示）】'); hr(); say('');
say(`（登录简报）${entered.briefing && entered.briefing.title}`);
for (const t of (entered.briefing && entered.briefing.timeline || []).slice(0, 3)) say(`  · ${typeof t === 'string' ? t : (t.text || t.title || '')}`);
say('');

cmd('观察', 2);            // 环顾四周
cmd('向北', 5);            // 演示一次真实即时移动
goTo(r => /卵石/.test(r.name || ''), '卵石滩');
cmd('捡鹅卵石', 6); cmd('捡鹅卵石', 6); cmd('捡鹅卵石', 6);   // 备打制用卵石
goTo(r => /燧石/.test(r.name || ''), '燧石点');
cmd('找燧石', 5);
cmd('敲燧石', 4); cmd('敲燧石', 4); cmd('敲燧石', 4);          // 打出燧石刃料
goTo(r => (r.subtype || '').includes('water') || /河|泉|水/.test(r.name || ''), '水边');
cmd('过滤储备清水', 4);    // 近水滤水入皮囊
cmd('制作石斧', 3);        // 开工石斧（2.5h 做不完 → 交给托管续作）
cmd('背包', 2);            // 收工清点

say('（天色不早，阿石把家什拢了拢，下线归洞——余下的事交给托管）');
say('');
const left = world.leaveWorld(pid);
for (const line of (left && left.lines) || []) say(`  ${line}`);
step(1);
const hostingStart = stamp();

// ==================== 托管 1 小时 ====================
DIALOG.push(''); hr(); say('【托管阶段 · 离线 1 小时（加速演示，按服务器 5 秒拍节拍推进）】'); hr(); say('');

// 托管指示（v1 规则托管策略：finish_task → returning → resting → seek 状态机）
const HOST_ORDER = '做完手头的活就回洞歇着；饿了渴了按记下的水源果丛自己补；火快熄了添柴；无事不要乱跑。';
world.appendLog(pid, 'offline', `托管指示：${HOST_ORDER}`);
say('（托管指示已下达：收尾 → 归洞 → 歇息 → 自补，状态机接管）');
say('');

const DT = 5 * 60 * 1000; // 每拍 5 分钟（12 拍 = 1 小时）
for (let i = 0; i < 12; i++) {
  FAKE += DT;
  const evs = world.tickTasks();  // 打制/移动推进
  world.tickCaretaker(DT);        // 托管状态机（归洞/休息/觅食）
  world.tickDecay(FAKE);          // 腐坏/生态
  fauna.tick(FAKE, []);
  // 打制进度事件 → 托管记录
  for (const ev of (evs || [])) {
    if (ev.type === 'craft' && ev.player && ev.player.id === pid) {
      const text = [ev.title, ...(ev.lines || [])].filter(Boolean).join(' ');
      say(`  ${text}`);
      world.appendLog(pid, 'offline', text);
    }
  }
  if (i === 5) world.tickLife(); // 半程做一次生命结算
}
world.tickLife();

DIALOG.push(`${hostingStart}-${stamp()}  （洞里炉火明灭，角色由族人照看——打制、进食、歇息照常进行）`);
say('');

// 托管简报（v1 假简报 · 状态机接口，v2 换真 AI）
const briefing = life.generateBriefing(p.life, {
  offlineMs: FAKE - p.offlineSince, isNewMember: false, name: p.name,
  before: p.offlineSnapshot,
  advanced: (p.inventory || []).some(i => i.type === 'food' && ['meat', 'rabbit', 'badger', 'fish', 'dried_meat'].includes(i.kind))
});
say(`（托管简报）${briefing.title}`);
for (const t of (briefing.timeline || []).slice(0, 8)) say(`  · ${typeof t === 'string' ? t : (t.text || t.title || '')}`);
say('');
say('（阿石重新连线——回归简报已备好）');
say('');

// ==================== 产出 ====================
const dialogText = DIALOG.join('\n');
const onlineLog = world.readLogFile(pid, 'online');
const offlineLog = world.readLogFile(pid, 'offline');

const report = [
  '《The Mud on Stone · 1 小时模拟测试报告》',
  `生成于真实 ${new Date(REAL_NOW()).toLocaleString('zh-CN')}｜虚拟时钟 ${new Date(START).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}-${stamp()}`,
  '',
  '═══════════ 一、在线操作汇报（server 日志 · online 通道） ═══════════',
  onlineLog,
  '',
  '═══════════ 二、托管指示与离线记录（server 日志 · offline 通道） ═══════════',
  offlineLog,
  '',
  '═══════════ 三、回归简报（life.generateBriefing · v1 假简报） ═══════════',
  `标题：${briefing.title}｜hostingLevel：${briefing.hostingLevel || 'basic'}`,
  ...(briefing.timeline || []).map((t, i) => `${i + 1}. ${typeof t === 'string' ? t : (t.text || t.title || '')}`),
  '',
  '═══════════ 四、角色终态（服务端内部，仅供测试核对） ═══════════',
  `位置：(${Math.round(p.x)}, ${Math.round(p.y)})｜inShelter：${!!(p.life && p.life.inShelter)}`,
  `疲劳：${p.life ? p.life.fatigue : '?'}｜craft：${p.craft ? p.craft.type : '无'}`,
  `背包：${(p.inventory || []).map(i => `${i.kind || i.type}${i.portions ? '×' + i.portions : ''}`).join('、') || '空'}`,
  `材料：${JSON.stringify(p.materials || {})}`,
  ''
].join('\n');

_vdFs.writeFileSync(path.join(__dirname, 'playthrough_1h_dialog.txt'), dialogText, 'utf-8');
_vdFs.writeFileSync(path.join(__dirname, 'playthrough_1h_report.txt'), report, 'utf-8');
console.log('对话历史 → tools/playthrough_1h_dialog.txt');
console.log('测试报告 → tools/playthrough_1h_report.txt');
console.log(report.split('═══════════ 一、')[1] ? report.split('═══════════ 一、')[0] : report.slice(0, 400));
