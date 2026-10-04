'use strict';
// ======================================================================
// _verify_item_naming.js — 物品接入命名 token 体系（M02 子任务 B：输出层断言）
// ----------------------------------------------------------------------
// 按组织者冻结契约断言（观察输出层由并行子任务 A 在 world.js 实现，本脚本不改 world）：
//   · 物品 key = 'item:' + item.uid；观察 objects 新增 kind:'item' 条目；
//   · 物品显示名链：私人名（observation.renames）> 系统默认名（label/词典/兜底）；
//   · 侦察图层 self.inventory 条目扩展为 {kind,count,name}，纯只读、无副作用；
//   · 物品可记名（复用既有「记名」命令，前缀 token 匹配）；族人 key 仍拒绝；
//   · 物品销毁（吃完/腐坏）→ naming 失效注册表标记，观察/侦察不再引用。
//
// 【本地状态】标「待观察输出层合并」的断言依赖 world.observe() 的物品条目（子任务 A）：
//   合并前这些段会 FAIL，合并后由组织者跑全量；scout 直连 / itemTokens / renameObject /
//   失效注册表直连段本地即绿。
// ======================================================================
const fs = require('fs');
const path = require('path');
const os = require('os');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { fails++; console.log(`  ✗ FAIL: ${name}${extra ? ' — ' + JSON.stringify(extra) : ''}`); }
}

// 沙箱隔离：MUD_DATA_DIR 必须在 require world 之前
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'itemn-'));
const world = require('../world');
const observeDedup = require('../observe-dedup');
const naming = require('../naming');
const itemTokens = require('../itemTokens');
const scoutView = require('../scout-view');
world.init();

// 建人：进世界后清新手引导任务（期间命令被拒），置在线才能走 command/观察链
function makePlayer(name) {
  const fakeSocket = { data: {}, emit() {} };
  const r = world.enterWorld(fakeSocket, { name, avatar: 'spear', gender: 'male', role: 'member' });
  const p = world.state.players.get(r.player.id);
  p.task = null;
  p.online = true;
  return p;
}
function scoutOf(p) {
  return scoutView.buildScout({ player: p, players: [], regionName: () => '中部荒原过渡带', now: Date.now() });
}

console.log('== 物品系统默认名（侦察输出直连）==');
{
  const p = makePlayer('物甲');
  // 夹具物品：ensureItemUid 赋 uid 塞背包（观察/侦察只认带 uid 的物品）
  const axe = { type: 'stone_axe', quality: 'fair', wear: 0 };
  itemTokens.ensureItemUid(axe);
  p.inventory.push(axe);
  const hide = { type: 'hide', kind: 'raw_hide', label: '生兽皮', spoilAt: Date.now() + 3600000 };
  itemTokens.ensureItemUid(hide);
  p.inventory.push(hide);
  const berry = world.addFoodToBag(p, 'berry', '浆果', 1, Date.now());
  itemTokens.ensureItemUid(berry);

  // 直连 itemTokens：系统默认名（label 优先 → kind/type 词典 → 兜底）
  ok('石斧系统默认名', itemTokens.systemItemLabel(axe) === '石斧', itemTokens.systemItemLabel(axe));
  ok('皮件自带 label 优先', itemTokens.systemItemLabel(hide) === '生兽皮', itemTokens.systemItemLabel(hide));
  ok('食物自带 label 优先', itemTokens.systemItemLabel(berry) === '浆果', itemTokens.systemItemLabel(berry));

  // 侦察输出：self.inventory 条目带 name = 系统默认名
  const inv = scoutOf(p).self.inventory;
  const axeRow = inv.find(r => r.kind === 'stone_axe');
  ok('侦察库存含石斧条目', !!axeRow, inv);
  ok('侦察库存石斧名用系统默认名', !!axeRow && axeRow.name === '石斧', axeRow && axeRow.name);
  const hideRow = inv.find(r => r.kind === 'hide');
  ok('侦察库存生兽皮名用系统默认名', !!hideRow && hideRow.name === '生兽皮', hideRow && hideRow.name);
  const foodRow = inv.find(r => r.kind === 'food');
  ok('侦察库存浆果名用系统默认名', !!foodRow && foodRow.name === '浆果', foodRow && foodRow.name);
  ok('侦察库存条目三件套齐全', !!axeRow && typeof axeRow.kind === 'string' && typeof axeRow.count === 'number' && typeof axeRow.name === 'string', axeRow);

  // 观察输出：objects 含 kind=item（待观察输出层合并）
  const ro = world.observe(p.id);
  const oAxe = (ro.report.objects || []).find(o => o.key === 'item:' + axe.uid);
  ok('观察清单含该物品条目（待观察输出层合并）', !!oAxe && oAxe.kind === 'item', (ro.report.objects || []).map(o => o.key));
  ok('观察物品 token 用系统默认名（待观察输出层合并）', !!oAxe && oAxe.token === '石斧', oAxe && oAxe.token);
  ok('观察物品标记 meaningful（待观察输出层合并）', !!oAxe && oAxe.meaningful === true, oAxe && oAxe.meaningful);
}

console.log('== 私人命名覆盖（只自己看见）==');
{
  // —— 直连链路（本地即绿）：renameObject / privateName / 侦察显示名 ——
  const pa = makePlayer('名甲');
  const axe = { type: 'stone_axe', quality: 'fine' };
  itemTokens.ensureItemUid(axe);
  pa.inventory.push(axe);
  const key = 'item:' + axe.uid;

  const r = observeDedup.renameObject(pa, key, '老伙计');
  ok('物品私人命名成功', r.ok === true && r.name === '老伙计', r);
  ok('私人名可查询', observeDedup.privateName(pa, key) === '老伙计');
  ok('itemDisplayName 私人名优先', itemTokens.itemDisplayName(pa, axe) === '老伙计');
  const row = scoutOf(pa).self.inventory.find(x => x.kind === 'stone_axe');
  ok('侦察库存名用私人名', !!row && row.name === '老伙计', row && row.name);

  // —— 「记名」命令链路（待观察输出层合并：先观察出物品 token 才能前缀匹配）——
  const pc = makePlayer('名乙');
  const axe2 = { type: 'stone_axe', quality: 'fine' };
  itemTokens.ensureItemUid(axe2);
  pc.inventory.push(axe2);
  world.observe(pc.id); // 前置：把物品带进观察清单
  const rc = world.command(pc.id, '记名 石斧 老伙计');
  ok('记名指令返回成功且带名（待观察输出层合并）', rc.ok === true && /老伙计/.test(rc.message || ''), rc);
  ok('记名写入私人名（待观察输出层合并）', observeDedup.privateName(pc, 'item:' + axe2.uid) === '老伙计');
  const ro2 = world.observe(pc.id);
  const o2 = (ro2.report.objects || []).find(x => x.key === 'item:' + axe2.uid);
  ok('再观察物品 token 用私人名（待观察输出层合并）', !!o2 && o2.token === '老伙计', o2 && o2.token);
  const row2 = scoutOf(pc).self.inventory.find(x => x.kind === 'stone_axe');
  ok('侦察库存随之改用私人名（待观察输出层合并）', !!row2 && row2.name === '老伙计', row2 && row2.name);

  // —— 第二玩家：同一物品仍看系统默认名（私人名只自己心里有）——
  const pb = makePlayer('名丙');
  pb.inventory.push({ type: 'stone_axe', quality: 'fine', uid: axe.uid }); // 同 uid，独立对象
  ok('他人 itemDisplayName 仍系统名', itemTokens.itemDisplayName(pb, pb.inventory[0]) === '石斧');
  const roB = world.observe(pb.id);
  const oB = (roB.report.objects || []).find(x => x.key === 'item:' + axe.uid);
  ok('他人观察物品 token 仍系统名（待观察输出层合并）', !!oB && oB.token === '石斧', oB && oB.token);
}

console.log('== 命名过滤与权限域 ==');
{
  const p = makePlayer('过滤甲');
  const it = { type: 'food', kind: 'berry', label: '浆果' };
  itemTokens.ensureItemUid(it);
  p.inventory.push(it);
  const key = 'item:' + it.uid;
  ok('侮辱词被拒', observeDedup.renameObject(p, key, '贱人').ok === false);
  ok('夹数字被拒', observeDedup.renameObject(p, key, '红牙2号').ok === false);
  ok('超长被拒', observeDedup.renameObject(p, key, '这个名字太长太长了').ok === false);
  ok('族人 key 不走私人命名', observeDedup.renameObject(p, 'tribe:p_x', '红牙').ok === false);
}

console.log('== 销毁与失效注册表 ==');
{
  // 食物吃完 → 条目移除且 item key 失效（吃完埋点待观察输出层/生命周期合并）
  const p = makePlayer('食甲');
  const food = world.addFoodToBag(p, 'berry', '浆果', 1, Date.now());
  itemTokens.ensureItemUid(food);
  const fKey = 'item:' + food.uid;
  ok('未销毁物品不失效', naming.isTokenInvalid(fKey) === false);
  const ate = world.eatFromBag(p.id, 'berry');
  ok('吃食物命令成功', ate.ok === true, ate.error);
  ok('吃完后条目移出背包', !p.inventory.includes(food));
  ok('吃完物品 token 失效（待生命周期埋点合并）', naming.isTokenInvalid(fKey) === true);

  // 对照组：另一份没吃 → 不失效
  const food2 = world.addFoodToBag(p, 'berry', '浆果', 2, Date.now());
  itemTokens.ensureItemUid(food2);
  ok('未吃食物仍不失效', naming.isTokenInvalid('item:' + food2.uid) === false);

  // 销毁事件总线 → 失效注册表联动（直连，本地即绿）
  const hide = { type: 'hide', kind: 'raw_hide', label: '生兽皮', spoilAt: Date.now() - 1000 };
  itemTokens.ensureItemUid(hide);
  const hKey = 'item:' + hide.uid;
  ok('腐坏物品事前不失效', naming.isTokenInvalid(hKey) === false);
  world.emitEntityDestroy(hKey, 'item');
  ok('销毁事件标记 item key 失效', naming.isTokenInvalid(hKey) === true);
}

console.log('== 侦察无副作用与观察隔离 ==');
{
  const p = makePlayer('影甲');
  const axe = { type: 'stone_axe', quality: 'fair' };
  itemTokens.ensureItemUid(axe);
  p.inventory.push(axe);
  const uidBefore = axe.uid;
  const obsBefore = JSON.stringify(p.observation || {});
  scoutOf(p);
  scoutOf(p);
  ok('侦察不写 observation（只读别名/显示名）', JSON.stringify(p.observation || {}) === obsBefore);
  ok('侦察不重新分配物品 uid', axe.uid === uidBefore);

  // 旁观玩家：甲观察不往乙的 observation 里写东西
  const by = makePlayer('旁乙');
  const byBefore = JSON.stringify(by.observation || {});
  world.observe(p.id);
  ok('观察他人不碰旁观者 observation', JSON.stringify(by.observation || {}) === byBefore);
}

console.log('== 数字纪律 ==');
{
  // 侦察图层本次新增：无中文+阿拉伯数字混合的字符串字面量
  let src = fs.readFileSync(path.join(__dirname, '..', 'scout-view.js'), 'utf8');
  src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const cnNum = src.match(/['"][^'"\n]*[\u4e00-\u9fff][^'"\n]*\d[^'"\n]*['"]/g) || [];
  ok('scout-view.js 字符串无中文+阿拉伯数字混合', cnNum.length === 0, cnNum.join(','));
}

console.log(fails ? `\nITEM_NAMING: ${fails} FAILED ❌` : '\nITEM_NAMING: ALL PASS ✅');
process.exit(fails ? 1 : 0);
