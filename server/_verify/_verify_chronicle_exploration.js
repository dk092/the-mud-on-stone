// _verify_chronicle_exploration.js
// 验证「T1 探索里程碑入史」：
//   a) 首次亲到命名地标 → chronicle 写入 type='exploration_landmark'
//   b) 首次 recordNearby 确认新资源 → type='exploration_resource'
//   c) 首次目视某物种 → type='exploration_species'
//   d) 幂等：重复经过/重复记录/重复目击不重复记账
//   e) 文案零阿拉伯数字（铁律 1）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-chrono-expl-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
const fauna = require('../fauna');
const chronicle = require('../chronicle');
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

const r = world.enterWorld({ name: '匠', role: 'member' });
const pid = r.player.id;
const p = world.state.players.get(pid);
p.online = true;

console.log('== a) 首次点亮命名地标 → exploration_landmark ==');
{
  const lm = world.state.landmarks.find(l => l.name === '白骨河谷');
  // 先把玩家挪远，确保没在范围内
  p.x = 100; p.y = 100;
  world.observe(pid);
  const before = countType('exploration_landmark');
  // 挪到地标正上方
  p.x = lm.x; p.y = lm.y;
  world.observe(pid);
  const after = countType('exploration_landmark');
  ok('首次到地标 → 新增 exploration_landmark 条目', after === before + 1, `before=${before} after=${after}`);
  const entry = readWorldEvents().find(e => e.type === 'exploration_landmark' && e.meta && e.meta.landmarkName === '白骨河谷');
  ok('meta 含 landmarkId/landmarkName/playerId', entry && entry.meta && entry.meta.landmarkId === lm.id && entry.meta.playerId === pid, JSON.stringify(entry && entry.meta));
  ok('文案含地标名且无阿拉伯数字', entry && entry.text.includes('白骨河谷') && !NO_DIGIT.test(entry.text), entry && entry.text);
  // 幂等：再 observe 一次，不应再记
  world.observe(pid);
  const after2 = countType('exploration_landmark');
  ok('重复经过不重复记账（幂等）', after2 === after, `after=${after} after2=${after2}`);
}

console.log('== b) 首次 recordNearby 确认新资源 → exploration_resource ==');
{
  // 找一个玩家尚未确认的资源
  const res = world.state.resources.find(r0 => r0.subtype === 'flint' && !p.marks.confirmed.some(m => m.id === r0.id));
  ok('沙箱里能找到一个未确认的燧石资源', !!res, 'res=' + (res && res.id));
  p.x = res.x; p.y = res.y;
  const before = countType('exploration_resource');
  world.recordNearby(pid);
  const after = countType('exploration_resource');
  ok('首次记录资源 → 新增 exploration_resource 条目', after === before + 1, `before=${before} after=${after}`);
  const entry = readWorldEvents().find(e => e.type === 'exploration_resource' && e.meta && e.meta.resourceId === res.id);
  ok('meta 含 resourceId/subtype/playerId', entry && entry.meta && entry.meta.subtype === 'flint' && entry.meta.playerId === pid, JSON.stringify(entry && entry.meta));
  ok('文案含资源名且无阿拉伯数字', entry && entry.text.includes(res.name) && !NO_DIGIT.test(entry.text), entry && entry.text);
  // 幂等：再 recordNearby 一次
  world.recordNearby(pid);
  const after2 = countType('exploration_resource');
  ok('重复记录不重复记账（幂等）', after2 === after, `after=${after} after2=${after2}`);
}

console.log('== c) 首次目视某物种 → exploration_species ==');
{
  // 找一群还没见过的兽，挪到它跟前（在 sight 范围内）
  const kindsSeen = new Set(p.marks.seenSpecies || []);
  const herd = fauna.state.herds.find(h => h.status !== 'gone' && !kindsSeen.has(h.kind));
  ok('沙箱里能找到一群未见过的兽', !!herd, herd && herd.kind);
  p.x = herd.x; p.y = herd.y; // 正上方，必然在 sight 内
  const before = countType('exploration_species');
  world.observe(pid);
  const after = countType('exploration_species');
  ok('首次目视物种 → 新增 exploration_species 条目', after === before + 1, `before=${before} after=${after}`);
  const entry = readWorldEvents().find(e => e.type === 'exploration_species' && e.meta && e.meta.species === herd.kind);
  ok('meta 含 species/herdId/playerId', entry && entry.meta && entry.meta.herdId === herd.id && entry.meta.playerId === pid, JSON.stringify(entry && entry.meta));
  ok('文案无阿拉伯数字', entry && !NO_DIGIT.test(entry.text), entry && entry.text);
  // 玩家 marks.seenSpecies 已落
  ok('player.marks.seenSpecies 含该物种', (p.marks.seenSpecies || []).includes(herd.kind), String(p.marks.seenSpecies));
  // 幂等：再 observe 一次
  world.observe(pid);
  const after2 = countType('exploration_species');
  ok('重复目击不重复记账（幂等）', after2 === after, `after=${after} after2=${after2}`);
}

console.log('== e) 全量 world_event 文案零阿拉伯数字 ==');
{
  const all = readWorldEvents();
  const bad = all.filter(e => NO_DIGIT.test(e.text || ''));
  ok(`全部 ${all.length} 条 world_event 文案零裸数`, bad.length === 0, bad.map(b => b.text).join(' | '));
}

console.log(`编年史探索入史验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
