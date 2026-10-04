'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _qfFs = require('fs');
const _qfOs = require('os');
const _qfPath = require('path');
const _qfSandbox = _qfFs.mkdtempSync(_qfPath.join(_qfOs.tmpdir(), 'mud-qq-spear-'));
process.env.MUD_DATA_DIR = _qfSandbox;
process.on('exit', () => { try { _qfFs.rmSync(_qfSandbox, { recursive: true, force: true }); } catch {} });

// _verify_qq_first_spear.js —— QQ 弧 B「第一次得手」的两拍（QQ-3，2026-09-26）
// ----------------------------------------------------------------------
// 【它防的是什么】QQ 弧 B 的心智目标是"我做成了一件事——我手里有家伙了"。它有**两拍**：
//   拍① 打制石矛成功（我手里有家伙了）· 拍② 第一次用这根矛扎中/放倒（成了）。
//   这两拍原本都被随机性压着：石矛四个工序节点各三成崩裂（首次一次过只有 0.7^4 ≈ 24%），
//   第一次刺杀又可能被概率否掉。新手的"第一次"不该交给骰子。
//
// 【四条断言线】
//   ① 拍①：首矛必定一次过（关掉开关后**必须能崩回去**——保底不许变成硬编码）；
//           第一次完工多一句"落点"，member / scout 双档各一份；记 firstSpearAt 且落盘。
//   ② 拍②：attemptSpear 的 guaranteedHit 口子只顶命中骰、不越过位置硬挡、不保证致命。
//   ③ 拍②端到端：world.spearKillCmd 第一次扎中之前必中；记账后**不再**保底；首杀文案双档。
//   ④ 契约：新增文案零裸数；开关都在 CONFIG 里；老档无字段 ⇒ 给保底（不报错、不误伤）。
//
// ⚠️ 本文件会**真的**走完石矛五道工序（分步打制），不是只调内部函数。
const CONFIG = require('../config');
const world = require('../world');
const fauna = require('../fauna');

world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

// —— 随机冻结（本项目既有惯用法：`_verify_qq_first_hunt` 同款）——
//    ⚠️ 冻结的是**测试隔离**，不是游戏逻辑；用完立刻解冻。
const _realRandom = Math.random;
const freeze = (v) => { Math.random = () => v; };
const thaw = () => { Math.random = _realRandom; };

const SPEAR_STEPS = [
  '挑选砾石，制作矛尖毛坯',
  '修形，修整矛尖两侧刃缘',
  '削木杆头部，开出嵌槽',
  '嵌入石矛尖，用捆绑料捆扎固定',
  '拢火慢烤矛尖硬化'
];

function newPlayer(role, name) {
  const r = world.enterWorld({ emit() {} }, { name, role });
  if (!r || !r.ok) throw new Error('进不去世界：' + JSON.stringify(r));
  const P = world.state.players.get(r.player.id);
  P.task = null;   // 清除新角色自动归家引导任务（startGoHome）——测试场景玩家已就位
  // ⚠️ `enterWorld` 会把 role 一律写成 'member'（它只认创建选项里的分工，不认 member/scout）
  //    ⇒ 双档验证必须在这里手动切 voice，否则两档跑出来是同一句话，断言假绿。
  P.role = role;
  return P;
}

/** 从**磁盘**把角色存档读回来。
 *  ⚠️ 2026-09-26（QQ-11 取证）立的规矩：`savePlayer`（world.js:956）是一张白名单，
 *     没列进去的字段 —— 内存里赋了值、`savePlayer` 也调了，**照样一个字都没留下**。
 *     只在内存对象上断言 ⇒ 字段丢了也绿。本验证器就是这么假绿过的：注释写着
 *     「跨重启保留用」，断言打在 P1 上，而磁盘上压根没这个键。
 *   ⇒ 凡"记下了 X"这类判据，一律改成从磁盘读回来再看。 */
function onDisk(pid) {
  const f = _qfPath.join(_qfSandbox, 'world', 'players', pid + '.json');
  return JSON.parse(_qfFs.readFileSync(f, 'utf8'));
}

/** 把材料直接塞给取证角色（本验证器盯的是"第一次"的判定，不是经济循环）
 *  ⚠️ 这里只给**树皮纤维、不给皮绳**——刻意走 needEither 的 bark 分支，
 *     证明"手边有树皮纤维就够了"，皮绳不再被硬卡在门口。 */
function grantSpearMaterials(P) {
  P.materials = P.materials || {};
  P.materials.flint = 6;
  P.materials.wood = 3;
  P.materials.bark = 3;
  P.materials.rope = 0;
  // 石矛的 requiresAxe：背包里得真有一把石斧（否则第一步就被"你得先有石斧"挡回来）
  P.inventory = P.inventory || [];
  if (!P.inventory.some(i => i && i.type === 'stone_axe')) {
    P.inventory.push({ type: 'stone_axe', label: '石斧', quality: 'fine', craftedAt: Date.now(), wear: 0 });
  }
}

/** 走完石矛五道工序，返回最后一步的返回值 */
function forgeSpear(P) {
  let out = null;
  for (const cmd of SPEAR_STEPS) {
    try { out = world.command(P.id, cmd); } catch (e) { out = { ok: false, error: e.message }; }
    if (!out || !out.ok) break;
  }
  return out;
}

function invSpear(P) {
  return (P.inventory || []).find(i => i && i.type === 'stone_spear');
}
function allText(out) {
  if (!out) return '';
  return [out.title, out.error, ...(out.lines || [])].filter(Boolean).join('\n');
}

console.log('\n===== 1. 拍①：头一根石矛必定一次过，并且有落点 =====');

// —— 1a 开关在位 ——
ok('CONFIG 里两条保底开关都在（QQ-3 的机制节奏层）',
  typeof CONFIG.config.craft.firstSpearNoCrack === 'boolean' &&
  typeof CONFIG.config.hunt.firstSpearGuarantee === 'boolean',
  `craft.firstSpearNoCrack=${CONFIG.config.craft.firstSpearNoCrack}, hunt.firstSpearGuarantee=${CONFIG.config.hunt.firstSpearGuarantee}`);

// —— 1b 默认开：member 走完全程 ——
const P1 = newPlayer('member', '燧');
grantSpearMaterials(P1);
// 随机冻在 0（= 每次都判崩裂）也**不该崩**——这就是保底
freeze(0);
const r1 = forgeSpear(P1);
thaw();
// ⚠️ 判据要挑**失败专属签名**（title「【出岔子了】」+「再敲一遍」），不能拿"崩/废"这种字去搜：
//    成功的落点文案自己就写着"一次没崩"，拿它做负向判据会把自己的成功文案咬成失败（本条就是这么栽的）。
ok('★ 首矛在"必定崩裂"的随机下依然一次过（旧行为：0.7^4≈24% 才过）',
  !!(r1 && r1.ok) && !/出岔子了|再敲一遍/.test(allText(r1)), allText(r1).slice(0, 200));
ok('首矛落成精装（failures=0 ⇒ fine，不再额外加成）',
  (() => { const s = invSpear(P1); return !!(s && s.quality === 'fine'); })(),
  JSON.stringify(invSpear(P1) || null));
const dSpear = onDisk(P1.id);
ok('★ firstSpearAt 真落了盘（跨重启保留用）—— ⛔ 只验内存是假绿：白名单漏了也绿',
  dSpear.firstSpearAt === P1.firstSpearAt && dSpear.firstSpearAt > 0,
  JSON.stringify({ mem: P1.firstSpearAt, disk: dSpear.firstSpearAt }));
ok('member 的落点在完工文案里（指向下一拍：有兽落了坑）',
  !!(r1 && /头一回把一件东西从头做到底/.test(allText(r1))), allText(r1).slice(0, 300));

// —— 1c scout 双档 ——
const P2 = newPlayer('scout', '瞭');
grantSpearMaterials(P2);
freeze(0);
const r2 = forgeSpear(P2);
thaw();
ok('★ 落点是双档的：scout 走原始观测口（【成品观测】首件）',
  !!(r2 && r2.ok && /【成品观测】首件/.test(allText(r2))), allText(r2).slice(0, 300));
ok('两档落点不是同一句话（铁律 3）',
  !!(r1 && r2 && allText(r1) !== allText(r2)));

// —— 1d ★ 反向：开关关掉后必须能崩回去（保底不许硬化成硬编码）——
const P3 = newPlayer('member', '试');
grantSpearMaterials(P3);
CONFIG.config.craft.firstSpearNoCrack = false;
freeze(0);                       // 0 < 0.30 ⇒ 必崩
const r3 = world.command(P3.id, SPEAR_STEPS[0]);
thaw();
CONFIG.config.craft.firstSpearNoCrack = true;
ok('★ 关掉 firstSpearNoCrack 后，首矛照样会崩（保底是一键可关的）',
  !!(r3 && r3.ok && /崩/.test(allText(r3))), allText(r3).slice(0, 200));

console.log('\n===== 2. 拍②：attemptSpear 的 guaranteedHit 口子 =====');

function fakeVictim(stage, health, strength) {
  return {
    id: 'trapped_qq3', herdId: 'herd_qq3', herdName: '试群', kind: 'mammoth',
    sex: null, band: null, description: '一头落了坑的巨兽',
    x: 0, y: 0, pitId: 'pit_qq3', stage, stageStartedAt: Date.now(),
    health, strength, dead: false, impact: 'direct'
  };
}
// 疲惫期扎肌腱：基础命中 0.5，冻在 0.99 ⇒ 自然判定必失手
const _v = fakeVictim('exhausted', 1000, 120);
freeze(0.99);
const noGuard = fauna.attemptSpear(_v, 'tendon', 'fine');
const withGuard = fauna.attemptSpear(fakeVictim('exhausted', 1000, 120), 'tendon', 'fine', { guaranteedHit: true });
thaw();
ok('不加保底时，0.99 的运气就是失手（对照组，证明不是概率恰好选中）', noGuard.hit === false);
ok('★ 加了 guaranteedHit 之后同样运气下扎中了', withGuard.hit === true);
ok('⛔ 保底不保证致命（命中≠放倒，一次放倒会掀翻平衡）', withGuard.killed === false);
// 愤怒期扎腋下：那是"位置够不着"，不是运气问题 ⇒ 硬挡不该被保底越过
const angryBlock = fauna.attemptSpear(fakeVictim('angry', 1000, 120), 'armpit', 'fine', { guaranteedHit: true });
ok('⛔ 保底不越过愤怒期的位置硬挡（只顶命中骰，不顶规则）',
  angryBlock.hit === false && angryBlock.counterAttack === true);
ok('旧调用写法（只传三个参）不炸——导出面兼容',
  typeof fauna.attemptSpear(fakeVictim('exhausted', 1000, 120), 'tendon', 'fine') === 'object');

console.log('\n===== 3. 拍②端到端：world.spearKillCmd 的第一矛 =====');

/** 在玩家脚边放一个被困个体，并把一把矛塞进他手里 */
function stageKill(P, { stage, health } = {}) {
  const v = fakeVictim(stage || 'exhausted', health || 1000, 120);
  v.x = (P.x || 0) + 4; v.y = (P.y || 0) + 4;
  fauna.trapped.push(v);
  P.inventory = P.inventory || [];
  if (!P.inventory.some(i => i && i.type === 'stone_spear')) {
    P.inventory.push({ type: 'stone_spear', label: '石矛', quality: 'fine', craftedAt: Date.now(), wear: 0 });
  }
  return v;
}

// —— 3a member：第一次扎中（运气冻在失手，靠保底命中）——
const P4 = newPlayer('member', '矛');
stageKill(P4);
freeze(0.99);
const k1 = world.spearKillCmd(P4.id, 'tendon');
thaw();
ok('★ 第一次挥矛（运气差）依然扎中了', !!(k1 && k1.ok && k1.lines && k1.lines.some(l => /第一矛，扎中了/.test(l))),
  allText(k1).slice(0, 300));
ok('member 的第一矛文案是直白结论口（不是原始观测）',
  !!(k1 && k1.lines.some(l => /手在抖/.test(l))));
const dHit = onDisk(P4.id);
ok('★ firstSpearHitAt 真落了盘（否则"第一次扎中之前每矛必中"每重登就刷新一次）',
  dHit.firstSpearHitAt === P4.firstSpearHitAt && dHit.firstSpearHitAt > 0,
  JSON.stringify({ mem: P4.firstSpearHitAt, disk: dHit.firstSpearHitAt }));

// —— 3b 记账之后不再保底 ——
freeze(0.99);                    // 同样差运气
const k2 = world.spearKillCmd(P4.id, 'tendon');
thaw();
// ⚠️ 这条必须**同时**证明"确实扎偏了"：只断言"没有第一矛文案"是假绿——
//    那一矛压根没挥中（或压根没挥）也会没有那句话。加个"确实失手"的对照，断言才有牙。
ok('★ 第一次扎中之后，同样的差运气不再被保底（保底只此一次）',
  !!(k2 && k2.lines && k2.lines.some(l => /扎偏|滑了开去/.test(l)) && !k2.lines.some(l => /第一矛，扎中了/.test(l))),
  allText(k2).slice(0, 200));

// —— 3c 第一杀：低血量 ⇒ 保底命中即放倒 ——
const P5 = newPlayer('member', '杀');
stageKill(P5, { stage: 'exhausted', health: 10 });
freeze(0.99);
const k3 = world.spearKillCmd(P5.id, 'tendon');
thaw();
ok('★ 第一次放倒有自己的那一声（firstKill 文案）',
  !!(k3 && k3.ok && k3.lines && k3.lines.some(l => /头一回放倒一头活的/.test(l))), allText(k3).slice(0, 400));
const dKill = onDisk(P5.id);
ok('★ firstKillAt 真落了盘（首杀那一声只在"头一回"给，重登不该重来）',
  dKill.firstKillAt === P5.firstKillAt && dKill.firstKillAt > 0,
  JSON.stringify({ mem: P5.firstKillAt, disk: dKill.firstKillAt }));

// —— 3d scout 双档 ——
const P6 = newPlayer('scout', '望');
stageKill(P6, { stage: 'exhausted', health: 10 });
freeze(0.99);
const k4 = world.spearKillCmd(P6.id, 'tendon');
thaw();
ok('★ 第一杀也是双档：scout 走原始观测口（【猎杀】首杀）',
  !!(k4 && k4.ok && k4.lines && k4.lines.some(l => /【猎杀】首杀/.test(l))), allText(k4).slice(0, 400));

console.log('\n===== 4. 契约：零裸数 / 老档 / 双档完备 =====');

const seen = [];
const collect = (out) => { if (out) seen.push(allText(out)); return out; };
[1, 2, 3].forEach(n => collect(n === 3 ? r3 : (n === 1 ? r1 : r2)));
[k1, k2, k3, k4].forEach(collect);
const digitLeak = seen.filter(t => /[0-9]/.test(t));
ok('新增文案零裸数（不含阿拉伯数字）', digitLeak.length === 0, digitLeak.join(' | ').slice(0, 200));

const freshNoField = newPlayer('member', '档');
ok('老档兼容：没有 firstSpearAt / firstSpearHitAt 的角色不报错、字段不乱码',
  freshNoField.firstSpearAt === undefined && freshNoField.firstSpearHitAt === undefined && freshNoField.firstKillAt === undefined);
// 落盘侧也钉一遍：**0 而不是乱码** —— 判据是 `!player.firstSpearAt`，
//   0 与老档的 undefined 同语义（"还没打过 ⇒ 给保底"），可如果落了个乱码值，
//   老玩家一重登就被判成"已经打过首矛" ⇒ 保底永久作废且无人知晓。
const dFresh = onDisk(freshNoField.id);
ok('★ 老档落盘后三个首次都是 0（⛔ 不许是乱码 —— 否则一重登就被判成"已经打过"，保底永久作废）',
  dFresh.firstSpearAt === 0 && dFresh.firstSpearHitAt === 0 && dFresh.firstKillAt === 0 &&
  !dFresh.firstSpearAt && !dFresh.firstSpearHitAt && !dFresh.firstKillAt,
  JSON.stringify({ firstSpearAt: dFresh.firstSpearAt, firstSpearHitAt: dFresh.firstSpearHitAt, firstKillAt: dFresh.firstKillAt }));

ok('双档完备：每个"第一次"在 member 与 scout 两条线上都有且不同',
  /头一回把一件东西从头做到底/.test(allText(r1)) && /【成品观测】首件/.test(allText(r2)) &&
  /第一矛，扎中了/.test(allText(k1)) && /头一回放倒一头活的/.test(allText(k3)) &&
  /【猎杀】首杀/.test(allText(k4)) &&
  allText(k3) !== allText(k4));

console.log(`\n===== QQ「第一次得手」验证结果: ${pass} 通过, ${fail} 失败 =====`);
if (fail > 0) process.exit(1);
console.log('ALL OK');
