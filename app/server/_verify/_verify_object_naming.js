'use strict';
// ======================================================================
// _verify_object_naming.js — 玩家手动命名接口 + 命名权限域
// ----------------------------------------------------------------------
// M01（中优先级 1+2）：
//   1. 私人命名：玩家「记名 <对象> <名字>」覆盖系统 token（只自己看到），
//      名字过 nameFilter（防现代侮辱词/两到六个汉字/纯汉字）；族人走认领不走此通道。
//   2. 命名权限域：私人命名（observation.renames，随角色存档）vs 族群命名
//      （state.objectNames 投票，过半或单族生效，全族共用；私人名仍优先）。
//   3. 观察输出：objects 的 token = 私人名 > 族群生效名 > 系统 token。
// ======================================================================
const fs = require('fs');
const path = require('path');
const os = require('os');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { fails++; console.log(`  ✗ FAIL: ${name}${extra ? ' — ' + JSON.stringify(extra) : ''}`); }
}

process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'objn-'));
const world = require('../world');
const observeDedup = require('../observe-dedup');
world.init();
const fauna = world.fauna;

console.log('== 1. 私人命名（observe-dedup.renameObject）==');
{
  const p = { id: 'p1' };
  const r1 = observeDedup.renameObject(p, 'herd:h_1', '红牙');
  ok('私人命名成功', r1.ok === true && r1.name === '红牙', r1);
  ok('私人名可查询', observeDedup.privateName(p, 'herd:h_1') === '红牙');
  ok('他对象不受影响', observeDedup.privateName(p, 'herd:h_2') === null);
  // 过滤：侮辱词 / 超长 / 数字
  const bad1 = observeDedup.renameObject(p, 'herd:h_2', '贱人');
  ok('侮辱词被拒', bad1.ok === false);
  const bad2 = observeDedup.renameObject(p, 'herd:h_2', '这个名字太长太长了');
  ok('超长被拒', bad2.ok === false);
  const bad3 = observeDedup.renameObject(p, 'herd:h_2', '红牙2号');
  ok('夹数字被拒', bad3.ok === false);
  // 族人拒绝走私人命名（认领流程专属）
  const bad4 = observeDedup.renameObject(p, 'tribe:p_x', '红牙');
  ok('族人不走私人命名', bad4.ok === false);
  // 覆盖：同一对象二次命名 → 覆盖旧名
  const r2 = observeDedup.renameObject(p, 'herd:h_1', '白牙');
  ok('二次命名覆盖', r2.ok === true && observeDedup.privateName(p, 'herd:h_1') === '白牙');
}

console.log('== 2. 族群命名共识（proposeClanName）==');
{
  const pa = { id: 'pa', online: true, life: {} };
  // 单族：先造一个在线玩家（state 直接用）——用沙箱建人更真实
  const fakeSocket = { data: {}, emit() {} };
  const a = world.enterWorld(fakeSocket, { name: '族甲', avatar: 'spear', gender: 'male', role: 'member' });
  const idA = a.player.id;
  const paReal = world.state.players.get(idA);
  paReal.task = null;
  paReal.online = true;

  const r1 = world.proposeClanName(paReal, 'herd:h_9', '猛犸坡');
  ok('单族命名即生效', r1.ok === true && r1.effective === true, r1);
  ok('族群生效名可查询', world.clanEffectiveName('herd:h_9') === '猛犸坡');
  // 第二人同票（voters 去重，仍生效）
  const b = world.enterWorld(fakeSocket, { name: '族乙', avatar: 'gather', gender: 'female', role: 'member' });
  const idB = b.player.id;
  const pbReal = world.state.players.get(idB);
  pbReal.task = null;
  pbReal.online = true;
  const r2 = world.proposeClanName(pbReal, 'herd:h_9', '猛犸坡');
  ok('同票仍生效', r2.ok === true && r2.effective === true, r2);
  // 不同名字 → 拒绝（不改名投票，本版不做）
  const r3 = world.proposeClanName(pbReal, 'herd:h_9', '象牙坡');
  ok('不同名被拒', r3.ok === false);
  // 族人 key 拒绝
  const r4 = world.proposeClanName(paReal, 'tribe:p_x', '猛犸坡');
  ok('族人 key 拒绝族群命名', r4.ok === false);
  // 清理：让 §3 的族群规模只含指令甲乙
  paReal.online = false; pbReal.online = false;
}

console.log('== 3. 记名指令（command 路由）==');
{
  const fakeSocket = { data: {}, emit() {} };
  const a = world.enterWorld(fakeSocket, { name: '指令甲', avatar: 'spear', gender: 'male', role: 'member' });
  const idA = a.player.id;
  const pa = world.state.players.get(idA);
  pa.task = null;
  // 找一个兽群并站过去
  const herds = world.fauna.state.herds || [];
  let herd = null;
  for (const h of herds) { if (h.status !== 'gone') { herd = h; break; } }
  if (!herd) { ok('沙箱有兽群可测（记名指令）', false); return; }
  pa.x = herd.x; pa.y = herd.y;
  pa.online = true;

  // 先观察（生成系统 token）
  const rObs = world.observe(idA);
  const hObj = (rObs.report.objects || []).find(o => o.key === 'herd:' + herd.id);
  ok('观察清单含该兽群', !!hObj && !!hObj.token, hObj && hObj.token);

  // 私人记名
  const r = world.command(idA, `记名 ${hObj.token} 红牙`);
  ok('记名指令返回成功', r.ok === true && /红牙/.test(r.message || ''), r);
  ok('私人名已写入', observeDedup.privateName(pa, 'herd:' + herd.id) === '红牙');
  // 再次观察 → objects token 用私人名
  const rObs2 = world.observe(idA);
  const hObj2 = (rObs2.report.objects || []).find(o => o.key === 'herd:' + herd.id);
  ok('观察输出用私人名', hObj2 && hObj2.token === '红牙', hObj2 && hObj2.token);
  // 他人观察 → 仍系统 token（私人名只自己看到）
  const b = world.enterWorld(fakeSocket, { name: '指令乙', avatar: 'gather', gender: 'female', role: 'member' });
  const idB = b.player.id;
  const pb = world.state.players.get(idB);
  pb.task = null; pb.x = herd.x; pb.y = herd.y; pb.online = true;
  const rObsB = world.observe(idB);
  const hObjB = (rObsB.report.objects || []).find(o => o.key === 'herd:' + herd.id);
  ok('他人观察仍系统 token', hObjB && hObjB.token === hObj.token, hObjB && hObjB.token);
  // 族群记名 → 全族共用（对象引用用当前可见名：私人名"红牙"）
  const rClan = world.command(idA, `记名 ${hObj2.token} 猛犸坡 族群`);
  ok('族群记名指令成功', rClan.ok === true, rClan);
  const rObsB2 = world.observe(idB);
  const hObjB2 = (rObsB2.report.objects || []).find(o => o.key === 'herd:' + herd.id);
  ok('族群生效名被他人观察使用', hObjB2 && hObjB2.token === '猛犸坡', hObjB2 && hObjB2.token);
  // 族人有私人名 → 私人名优先（甲观察仍红牙）
  const rObsA2 = world.observe(idA);
  const hObjA2 = (rObsA2.report.objects || []).find(o => o.key === 'herd:' + herd.id);
  ok('私人名优先于族群名', hObjA2 && hObjA2.token === '红牙', hObjA2 && hObjA2.token);
  // 无效指令：没对象
  const rBad = world.command(idA, '记名 不存在的对象 名字');
  ok('无对象时报错', rBad.ok === false && /先观察/.test(rBad.error || ''));
}

console.log('== 4. 数字纪律（本次修改文件无中文+阿拉伯数字混合文案）==');
{
  for (const f of ['observe-dedup.js']) {
    let src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const cnNum = src.match(/['"][^'"\n]*[\u4e00-\u9fff][^'"\n]*\d[^'"\n]*['"]/g) || [];
    ok(`${f} 字符串无中文+阿拉伯数字混合`, cnNum.length === 0, cnNum.join(','));
  }
}

console.log(fails ? `\nOBJECT_NAMING: ${fails} FAILED ❌` : '\nOBJECT_NAMING: ALL PASS ✅');
process.exit(fails ? 1 : 0);
