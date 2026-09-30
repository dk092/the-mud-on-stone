// _verify_g1_plaster.js
// 验证「G1 plaster 增强施工」（docs/08/02 §一 / docs/12 G1）：
//   1) 前置：未持私有技能拒绝；持技能无砂浆拒绝；技能+砂浆但近旁无工事拒绝
//   2) 开工：抹墙成功 → 消耗砂浆、plaster=applying（绑定世界坐标实体）
//   3) 状态推进：tickPlaster 按真实时长 applying→smoothing→curing→hardened
//   4) 硬化：实体写入 enhanced{grade,hardenedAt}，**无 owner**（方案 A 无归属）
//   5) 失败分支：户外坑壁 + 冬季落雪 → 冲刷失败可重抹；养护期守着火（fireTask）→ 烤裂失败
//   6) 全服可见：surveyTrapLines 增强行；庇护所 scout 增强行（代码路径）
//   7) 指令层：抹墙 经 command() 可达；详情卡「抹墙」可查
//   8) 铁律 1：全部文案无阿拉伯数字
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-g1-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
world.init();
const traps = require('../traps');
const fauna = require('../fauna');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

const NO_DIGIT = /[0-9]/;
const a = world.enterWorld({ name: '匠', role: 'member' });
const aid = a.player.id;
const pa = world.state.players.get(aid);
pa.online = true;
const b = world.enterWorld({ name: '徒', role: 'member' });
const bid = b.player.id;
const pb = world.state.players.get(bid);
pb.online = true;

// 锚定一个庇护所
const sh = world.state.shelters[0];
if (!sh) { console.log('FAIL 沙箱无庇护所（map 无 cave/shelter？）'); process.exit(1); }

console.log('== 1 前置判定 ==');
pa.x = sh.x; pa.y = sh.y;
pa.materials = pa.materials || {};
pa.materials.mortar = 1;
let r = world.plasterCmd(aid, '抹墙');
ok('未持私有技能 → 拒绝', r.ok === false && /还没琢磨出/.test(r.error), r.error || '');
ok('拒绝文案无数字', !NO_DIGIT.test(r.error));
pa.privateSkills.raw_concrete = { name: '掺草筋的钙粉泥（原始混凝土）' };
pa.materials.mortar = 0;
r = world.plasterCmd(aid, '抹墙');
ok('无砂浆 → 拒绝', r.ok === false && /没有和好的浆/.test(r.error), r.error || '');
pa.materials.mortar = 1;
pa.x = 2300; pa.y = 1400;
r = world.plasterCmd(aid, '抹墙');
ok('近旁无工事 → 拒绝', r.ok === false && /近旁没有可以抹的工事/.test(r.error), r.error || '');

console.log('== 2 开工 ==');
pa.x = sh.x; pa.y = sh.y;
r = world.plasterCmd(aid, '抹墙');
ok('持技能+砂浆+工事在旁 → 开工', r.ok === true && pa.plaster && pa.plaster.stage === 'applying', (r.error || '') + ' / ' + JSON.stringify(pa.plaster).slice(0, 60));
ok('砂浆消耗一团', pa.materials.mortar === 0, `mortar=${pa.materials.mortar}`);
ok('绑定世界坐标实体 id', pa.plaster.entityId === sh.id && pa.plaster.kind === 'shelter');
ok('开工文案无数字', !NO_DIGIT.test(r.lines.join('')), r.lines.join('|'));

console.log('== 3 状态推进（真实时长）==');
pa.plaster.stageStartedAt = Date.now() - 30 * 1000; // 超过 applying 档（25s）
let evs = world.tickPlaster([pa]);
ok('applying→smoothing', pa.plaster.stage === 'smoothing' && evs.length === 1, JSON.stringify(pa.plaster.stage));
pa.plaster.stageStartedAt = Date.now() - 30 * 1000;
evs = world.tickPlaster([pa]);
ok('smoothing→curing', pa.plaster.stage === 'curing', JSON.stringify(pa.plaster.stage));

console.log('== 4 硬化 + 无归属 ==');
pa.plaster.stageStartedAt = Date.now() - 70 * 1000; // 超过 curing 档（60s）
evs = world.tickPlaster([pa]);
const sh2 = world.state.shelters.find(x => x.id === sh.id);
ok('curing→hardened（plaster 清空）', pa.plaster === null && evs.length === 1, JSON.stringify(pa.plaster));
ok('实体写入 enhanced', !!sh2.enhanced && sh2.enhanced.grade === 'mud', JSON.stringify(sh2.enhanced || {}));
ok('增强无归属（无 owner 字段）', !('ownerId' in (sh2.enhanced || {})));
ok('增强叙事无数字', !NO_DIGIT.test(evs[0].lines.join('')), evs[0].lines.join('|'));

console.log('== 5 失败分支 ==');
// 5a 养护期守着火 → 烤裂
pa.materials.mortar = 1;
r = world.plasterCmd(aid, '抹墙');
pa.plaster.stageStartedAt = Date.now() - 30 * 1000; world.tickPlaster([pa]);
pa.plaster.stageStartedAt = Date.now() - 30 * 1000; world.tickPlaster([pa]);
pa.fireTask = { kind: 'fire' };
pa.plaster.stageStartedAt = Date.now() - 70 * 1000;
evs = world.tickPlaster([pa]);
ok('养护期守着火 → 烤裂失败', pa.plaster === null && evs[0].lines[0].includes('烤裂'), evs[0].lines[0]);
ok('烤裂文案无数字', !NO_DIGIT.test(evs[0].lines[0]));
pa.fireTask = null;
// 5b 户外坑壁 + 冬季落雪 → 冲刷失败
const tr = traps.addTrap({ type: 'big_pit', x: sh.x + 12, y: sh.y, name: '猎象大坑', state: 'dug' });
pa.x = tr.x; pa.y = tr.y;
pa.materials.mortar = 1;
r = world.plasterCmd(aid, '坑壁');
ok('坑壁开工（trap 目标）', r.ok === true && pa.plaster.kind === 'trap' && pa.plaster.entityId === tr.id, (r.error || ''));
const origSeason = fauna.seasonOf;
fauna.seasonOf = () => 'winter';
pa.plaster.stageStartedAt = Date.now() - 30 * 1000; world.tickPlaster([pa]);
pa.plaster.stageStartedAt = Date.now() - 30 * 1000; world.tickPlaster([pa]);
pa.plaster.stageStartedAt = Date.now() - 70 * 1000;
evs = world.tickPlaster([pa]);
ok('冬季户外坑壁 → 雪水冲刷失败', pa.plaster === null && evs[0].lines[0].includes('冲开'), evs[0].lines[0]);
ok('冲刷失败文案无数字', !NO_DIGIT.test(evs[0].lines[0]));
fauna.seasonOf = origSeason;

console.log('== 6 全服可见（无归属的增强被他人 scout 看到）==');
// 6a 陷阱增强行：他人「勘察」同实体可见（踏勘输出 lines）
tr.enhanced = { grade: 'lime' };
pb.x = tr.x; pb.y = tr.y;
let ss = world.scoutSurvey(bid);
ok('他人踏勘陷阱看到增强行', (ss.lines || []).some(l => l.includes('坑壁抹着钙粉泥的浆')), (ss.lines || []).join('|'));
// 6b 庇护所增强行：他人「瞭望」主洞附近看到增强行（观察输出 tactical）
sh2.enhanced = { grade: 'lime' };
pb.x = sh.x; pb.y = sh.y;
const rl = world.scoutLook(bid, '');
ok('他人瞭望主洞附近看到增强行', ((rl.report && rl.report.tactical) || []).some(l => l.includes('洞壁抹着钙粉泥的浆')), ((rl.report && rl.report.tactical) || []).join('|'));
delete sh2.enhanced; delete tr.enhanced;

console.log('== 7 指令层 + 详情卡 ==');
pa.x = sh.x; pa.y = sh.y;
pa.materials.mortar = 1;
r = world.command(aid, '抹墙');
ok('「抹墙」经 command() 可达', r.ok === true && pa.plaster && pa.plaster.stage === 'applying', (r.error || ''));
pa.plaster = null;
const card = require('../detailCards').detailCard('抹墙');
ok('详情卡「抹墙」可查', !!card && card.title.includes('增强施工'), (card && card.title) || '');
const cardLines = JSON.stringify(card);
ok('详情卡文案无数字', !NO_DIGIT.test(cardLines));

console.log(`G1 plaster 增强施工验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
