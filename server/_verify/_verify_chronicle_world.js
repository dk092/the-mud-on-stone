'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vf = require('fs');
const _vpath = require('path');
const _vos = require('os');
const _vSANDBOX = _vf.mkdtempSync(_vpath.join(_vos.tmpdir(), 'mud-verify-chron-'));
process.env.MUD_DATA_DIR = _vSANDBOX;
process.on('exit', () => { try { _vf.rmSync(_vSANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_chronicle_world.js —— T2：季节 / 部落 / 生态大事入史（chronicle.recordWorldEvent 接线）
// 覆盖：
//   1. 季节切换（冬→春）→ 史册出现 type:'season' 条目；同季节内反复 tick 不重复记账；
//   2. 新玩家降临（enterWorld 创建角色）→ 史册出现 type:'world' 条目且带角色名；
//   3. 新庇护所落成（completeHalfBuiltShelter）→ 史册出现 type:'world' 条目；
//   4. 所有世界事件文案零阿拉伯数字（铁律 1）。

const world = require('../world');
const fauna = require('../fauna');
world.init();

const CHRON_DIR = _vpath.join(_vSANDBOX, 'chronicles');

let fail = 0, pass = 0;
function check(cond, msg, detail) {
  if (cond) { console.log(`  ok   ${msg}`); pass++; }
  else { fail++; console.log(`  FAIL ${msg}${detail ? '  :: ' + detail : ''}`); }
}

// 读沙箱里全部世界事件史册（kind==='world_event'），按 ts 排序
function readWorldEvents() {
  if (!_vf.existsSync(CHRON_DIR)) return [];
  return _vf.readdirSync(CHRON_DIR)
    .filter(f => f.endsWith('.json') && f !== 'meta.json')
    .map(f => { try { return JSON.parse(_vf.readFileSync(_vpath.join(CHRON_DIR, f), 'utf8')); } catch { return null; } })
    .filter(e => e && e.kind === 'world_event')
    .sort((a, b) => a.ts - b.ts);
}
function countType(t) { return readWorldEvents().filter(e => e.type === t).length; }

// 冬季（一月中）/ 春季（四月中）/ 夏季（七月中）——JS Date 月从 0 起，seasonOf 内 +1
const WINTER = new Date(2026, 0, 15, 12, 0, 0).getTime();
const SPRING = new Date(2026, 3, 15, 12, 0, 0).getTime();
const SUMMER = new Date(2026, 6, 15, 12, 0, 0).getTime();

console.log('\n========== T2 季节 / 部落 / 生态大事入史 ==========\n');

// ---------- 1. 季节切换 ----------
console.log('--- 1. 季节切换入史（type:season）---');
{
  const before = countType('season');
  // 首 tick：锚定当下季节（冬季），**不**记账
  world.tickDecay(WINTER);
  check(countType('season') === before, '首 tick 锚定基线，不记 season 条目',
    `season 条目数=${countType('season')}（应=${before}）`);

  // 冬→春：应触发一条
  world.tickDecay(SPRING);
  let evs = readWorldEvents().filter(e => e.type === 'season');
  check(evs.length === before + 1, '冬→春切换后记一条 season 条目',
    `now=${evs.length} expect=${before + 1}`);
  const springEv = evs[evs.length - 1];
  check(springEv && /春|解冻|绿/.test(springEv.text), '春讯文案带春意（解冻/绿）',
    springEv && springEv.text);

  // 同季节内再 tick：不应重复记账
  world.tickDecay(SPRING + 3600_000);
  world.tickDecay(SPRING + 2 * 3600_000);
  evs = readWorldEvents().filter(e => e.type === 'season');
  check(evs.length === before + 1, '同季节内反复 tick 不重复记账',
    `season 条目数=${evs.length}（应仍=${before + 1}）`);

  // 春→夏：再触发一条
  world.tickDecay(SUMMER);
  evs = readWorldEvents().filter(e => e.type === 'season');
  check(evs.length === before + 2, '春→夏切换再记一条 season 条目',
    `now=${evs.length} expect=${before + 2}`);
  console.log('  season 文案样例：' + evs.map(e => e.text).join(' ｜ '));
}

// ---------- 2. 新玩家降临 ----------
console.log('\n--- 2. 新玩家降临入史（type:world, event=new_player）---');
{
  const before = countType('world');
  const fakeSocket = { data: {}, emit() {} };
  // 用一个不和种子角色「燧」撞名的名字，避开 globalDedupeName 追加 _2 后缀（那是系统重名消歧，非叙事裸数）
  const entry = world.enterWorld(fakeSocket, { name: '玄鹿', role: 'member' });
  check(entry && entry.ok === true && entry.isNew === true, 'enterWorld 创建新角色成功',
    entry && entry.ok === true ? `name=${entry.player && entry.player.name}` : JSON.stringify(entry && entry.error));
  const evs = readWorldEvents().filter(e => e.type === 'world' && e.meta && e.meta.event === 'new_player');
  check(evs.some(e => /玄鹿/.test(e.text)), '史册出现带角色名「玄鹿」的降临条目', evs.map(e => e.text).join(' ｜ '));
}

// ---------- 3. 新庇护所落成 ----------
console.log('\n--- 3. 新庇护所落成入史（type:world, event=shelter_open）---');
{
  const half = world.getHalfBuiltShelters();
  if (half.length === 0) {
    console.log('  （沙箱无半成品洞，跳过 shelter_open 断言）');
  } else {
    const sid = half[0].id;
    const ok = world.completeHalfBuiltShelter(sid);
    check(ok === true, 'completeHalfBuiltShelter 翻洞成功', sid);
    const evs = readWorldEvents().filter(e => e.type === 'world' && e.meta && e.meta.event === 'shelter_open');
    check(evs.length >= 1, '史册出现 shelter_open 条目', evs.map(e => e.text).join(' ｜ '));
  }
}

// ---------- 4. 文案零阿拉伯数字 ----------
console.log('\n--- 4. 世界事件文案零阿拉伯数字（铁律 1）---');
{
  const all = readWorldEvents();
  const bad = all.filter(e => /[0-9]/.test(e.text));
  check(bad.length === 0, `全部 ${all.length} 条世界事件文案无阿拉伯数字`,
    bad.map(e => `${e.type}:${e.text}`).join(' ｜ '));
  for (const e of all) console.log(`  · [${e.type}] ${e.text}`);
}

// ---------- 总结 ----------
console.log(`\n========== 结果: ${pass} 通过, ${fail} 失败 ${fail === 0 ? '🎉 ALL OK' : '❌ FAILURES'} ==========\n`);
if (fail > 0) process.exitCode = 1;
