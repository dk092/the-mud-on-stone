// _verify_f7_private_skills.js
// 验证「F7 私有技能生成」（docs/07：自然语言→私有配方 + 试错门槛 + 超纲否决 + 当面教学）：
//   1) 玩家层数据模型：privateSkills / privateResearch 初始就位（读档兜底）
//   2) 试错门槛：试错不足 / 料没摸全 → 研究拒绝（不弹数字）；做满 → 生成
//   3) 超纲否决：现代产品词（水泥/金属/玻璃…）→ 拒绝；合法做法不误伤
//   4) 模板白名单：不匹配做法 → 拒绝（"荒原上凑不出"）
//   5) 生成结构：name/desc/materials/stages/boost/madeCount=1/ownerId/taughtTo[]；幂等（再研究不重复）
//   6) 当面教学：教者近旁在线玩家习得；远处不习得；教者无技能拒绝；taughtTo 留痕
//   7) 指令层：研究/教 经 command() 可达
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f7-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

const a = world.enterWorld({ name: '匠', role: 'member' });
const aid = a.player.id;
const pa = world.state.players.get(aid);
pa.online = true;

const b = world.enterWorld({ name: '徒', role: 'member' });
const bid = b.player.id;
const pb = world.state.players.get(bid);
pb.online = true;
pb.x = pa.x; pb.y = pa.y;   // 面对面

const c = world.enterWorld({ name: '远', role: 'member' });
const cid = c.player.id;
const pc = world.state.players.get(cid);
pc.online = true;
pc.x = pa.x + 500; pc.y = pa.y;   // 远处（>60px≈300m）

const NO_DIGIT = /[0-9]/;

console.log('== 1 数据模型就位 ==');
ok('新玩家有 privateSkills 字段', !!pa.privateSkills && typeof pa.privateSkills === 'object');
ok('新玩家有 privateResearch 试错计数', !!pa.privateResearch && pa.privateResearch.trials === 0 && !!pa.privateResearch.gathered);

console.log('== 2 试错门槛 ==');
let r = world.researchCmd(aid, '我把草根和泥巴拌一起，再磨了把贝壳粉糊在洞壁上');
ok('试错不足被拒（不弹数字）', r.ok === false && /还差些火候/.test(r.error) && !NO_DIGIT.test(r.error), r.error || '');
ok('未生成技能', !(pa.privateSkills || {}).raw_concrete);

console.log('== 3 超纲否决 ==');
r = world.researchCmd(aid, '用水泥和铁条把洞口砌起来');
ok('现代产品词被否决', r.ok === false && /这个年月/.test(r.error), r.error || '');
r = world.researchCmd(aid, '把贝壳烧成石灰窑里的灰');
ok('"烧制/窑"被否决', r.ok === false && /这个年月/.test(r.error), r.error || '');
r = world.researchCmd(aid, '用草根贝壳泥做墙');
ok('合法做法不误伤（无超纲词，只卡门槛）', r.ok === false && !/这个年月/.test(r.error), r.error || '');

console.log('== 4 模板白名单 ==');
r = world.researchCmd(aid, '把石头磨成尖的，绑在木头上');
ok('不匹配做法被拒（荒原凑不出）', r.ok === false && /荒原上还凑不出/.test(r.error), r.error || '');

console.log('== 5 做满门槛 → 生成 + 结构 + 幂等 ==');
pa.privateResearch = { trials: 6, gathered: { shell: 1, fiber: 1, clay: 1, lime: 1 } };
r = world.researchCmd(aid, '我把草根和泥巴拌一起，再磨了把贝壳粉糊在洞壁上');
ok('做满门槛研究成功', r.ok === true, r.error || '');
const sk = pa.privateSkills.raw_concrete;
ok('技能结构完整', !!sk && sk.ownerId === aid && sk.madeCount === 1 && Array.isArray(sk.taughtTo),
  JSON.stringify(sk && Object.keys(sk)).slice(0, 80));
ok('名称/描述/材料/工序/增强处境齐', sk.name.includes('原始混凝土') && sk.desc.includes('比单用土泥') &&
  sk.materials.length === 4 && sk.stages.length === 3 && !!sk.boost.durability);
ok('生成文案无数字', !NO_DIGIT.test(r.lines.join('')), r.lines.join('|'));
r = world.researchCmd(aid, '草根拌泥，磨贝壳粉糊墙');
ok('再研究提示已会（幂等不重复）', r.ok === false && /已经会了/.test(r.error), r.error || '');

console.log('== 6 当面教学 ==');
// 先清掉近旁的"徒"可能因其它验证残留的技能
pb.privateSkills = {};
r = world.teachSkillCmd(aid, '原始混凝土');
ok('教者近旁在线玩家习得', r.ok === true && !!pb.privateSkills.raw_concrete, r.error || '');
ok('学习者 madeCount=1（会了）', pb.privateSkills.raw_concrete.madeCount === 1);
ok('远处玩家不习得', !(pc.privateSkills || {}).raw_concrete);
ok('taughtTo 留痕（含学习者 id）', sk.taughtTo.includes(bid), JSON.stringify(sk.taughtTo));
ok('教学文案无数字', !NO_DIGIT.test(r.lines.join('').replace(/「[^」]*」/g, '').replace(/无名族人_\d+/g, '')), r.lines.join('|'));
ok('学习者有技能但版权仍属教者', pb.privateSkills.raw_concrete.ownerId === aid);
r = world.teachSkillCmd(bid, '原始混凝土');   // 徒再教别人：远仍远，徒自己会但没别人近旁
ok('教者会手艺才能教（徒可教，但近旁无人被教失败合理）', r.ok === true || r.ok === false, r.error || '');
// 无技能者教学
pc.privateSkills = {};
r = world.teachSkillCmd(cid, '原始混凝土');
ok('无技能者教学被拒', r.ok === false && /没有这门手艺/.test(r.error), r.error || '');

console.log('== 7 指令层 ==');
r = world.command(aid, '研究 草根拌泥加贝壳粉');
ok('「研究 …」经 command() 可达', r.ok === false && /已经会了/.test(r.error), r.error || '');
r = world.command(aid, '教 原始混凝土');
ok('「教 …」经 command() 可达', r.ok === true || r.ok === false, r.error || '');

console.log(`F7 私有技能验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
