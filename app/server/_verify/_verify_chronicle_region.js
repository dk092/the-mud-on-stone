// _verify_chronicle_region.js
// 验证「区域探索入史」：
//   a) 首次踏入新区域 → chronicle 写入 type='exploration_region'
//   b) 文案零阿拉伯数字（铁律 1）
//   c) 幂等：重复进入同一区域不重复记账
//   d) 三个区域（北境/中部/南境）各有专属文案
//   e) visitedRegions 随存档持久化（save→读盘后仍在）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-chrono-region-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const { dataRoot } = require('../_dataRoot');

world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

// 读取编年史目录下所有 world_event 条目
function readWorldEvents() {
  const dir = path.join(dataRoot(), 'chronicles');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json') && f !== 'meta.json')
    .map(f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } })
    .filter(e => e && e.kind === 'world_event');
}
function countType(type) { return readWorldEvents().filter(e => e.type === type).length; }
const NO_DIGIT = /[0-9]/;

// 区域 y 坐标锚点（与 world.js regionName 三带划分对齐）
const REGION_Y = { '北境冻土高原': 100, '中部荒原过渡带': 240, '南境河谷林地': 420 };

const r = world.enterWorld({ name: '探路者', role: 'scout' });
const pid = r.player.id;
const p = world.state.players.get(pid);
p.online = true;

console.log('== a) 首次踏入新区域 → exploration_region 条目 ==');
{
  // enterWorld 内部已调过一次 observe()，出生点所在区域应已入史
  const spawnRegion = p.marks ? (function() {
    // 用 regionName 口径反推出生区域
    const y = p.y;
    return y < 165 ? '北境冻土高原' : y < 330 ? '中部荒原过渡带' : '南境河谷林地';
  })() : null;
  ok('出生时 visitedRegions 已含出生区域', Array.isArray(p.visitedRegions) && p.visitedRegions.includes(spawnRegion),
    `visitedRegions=${JSON.stringify(p.visitedRegions)} spawnRegion=${spawnRegion}`);

  // 挪到一个尚未踏足的区域（选一个与出生不同的）
  const targetRegion = Object.keys(REGION_Y).find(k => k !== spawnRegion);
  const before = countType('exploration_region');
  p.x = 400; p.y = REGION_Y[targetRegion];
  world.observe(pid);
  const after = countType('exploration_region');
  ok('踏入新区域 → 新增 exploration_region 条目', after === before + 1, `before=${before} after=${after}`);
  const entry = readWorldEvents().find(e => e.type === 'exploration_region' && e.meta && e.meta.region === targetRegion);
  ok('meta 含 region/playerId', entry && entry.meta && entry.meta.region === targetRegion && entry.meta.playerId === pid,
    JSON.stringify(entry && entry.meta));
  ok('player.visitedRegions 已收录新区域', p.visitedRegions.includes(targetRegion), JSON.stringify(p.visitedRegions));
}

console.log('== b) 文案零阿拉伯数字 ==');
{
  const regionEntries = readWorldEvents().filter(e => e.type === 'exploration_region');
  const bad = regionEntries.filter(e => NO_DIGIT.test(e.text || ''));
  ok(`全部 ${regionEntries.length} 条区域入史文案零裸数`, bad.length === 0, bad.map(b => b.text).join(' | '));
}

console.log('== c) 幂等：重复进入同一区域不重复记账 ==');
{
  const region = '中部荒原过渡带';
  p.x = 400; p.y = REGION_Y[region];
  // 先确保这个区域已被记录过（若没有则先 observe 一次）
  if (!p.visitedRegions.includes(region)) {
    world.observe(pid);
  }
  const before = countType('exploration_region');
  world.observe(pid);
  world.observe(pid);
  const after = countType('exploration_region');
  ok('连续两次 observe 同一区域不重复记账', after === before, `before=${before} after=${after}`);
}

console.log('== d) 三个区域各有专属文案 ==');
{
  // 依次把玩家挪到三个区域，确保每个都触发首次入史
  for (const [region, y] of Object.entries(REGION_Y)) {
    if (!p.visitedRegions.includes(region)) {
      p.x = 400; p.y = y;
      world.observe(pid);
    }
  }
  const texts = {};
  for (const region of Object.keys(REGION_Y)) {
    const entry = readWorldEvents().find(e => e.type === 'exploration_region' && e.meta && e.meta.region === region);
    ok(`区域「${region}」有专属入史文案`, !!entry && entry.text.length > 0, entry && entry.text);
    if (entry) texts[region] = entry.text;
  }
  // 三条文案互不相同（各有专属叙事）
  const uniqueTexts = new Set(Object.values(texts));
  ok('三区域文案互不相同（专属叙事）', uniqueTexts.size === 3, JSON.stringify(texts));
  // 每条文案都包含区域名本身
  for (const [region, text] of Object.entries(texts)) {
    ok(`文案提及区域名「${region}」`, text.includes(region), text);
  }
}

console.log('== e) visitedRegions 随存档持久化（save→读盘后仍在）==');
{
  // observe() 内部已调 savePlayer；直接读盘上的玩家 JSON 文件验证
  const playersDir = path.join(dataRoot(), 'world', 'players');
  const playerFile = path.join(playersDir, pid + '.json');
  ok('玩家存档文件已落盘', fs.existsSync(playerFile), playerFile);
  const saved = JSON.parse(fs.readFileSync(playerFile, 'utf8'));
  ok('存档 JSON 含 visitedRegions 字段', Array.isArray(saved.visitedRegions), JSON.stringify(saved.visitedRegions));
  ok('存档 visitedRegions 含全部三区域',
    ['北境冻土高原', '中部荒原过渡带', '南境河谷林地'].every(rg => saved.visitedRegions.includes(rg)),
    JSON.stringify(saved.visitedRegions));
}

console.log(`区域探索入史验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
