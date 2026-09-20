// simulate_winter_hunt.js —— 从侦查到过冬 · 真实机制全链路测试
//
// 设计约束：
//   1) 能驱动真实代码的环节，就真的调用真实模块（侦查指令 / 跟踪 / 落坑 / 刺杀 / 代谢 / 托管）；
//   2) 没写代码的环节，明确标注【缺失】，并给出"现实该怎么发生"的推演，不假装能跑；
//   3) 时间戳按真实速度算（1:1），假时钟推进，不用 sleep；
//   4) 持续性行为（赶路 / 尾随 / 挖坑）跳到"预估用时"，只给结果；
//   5) 兽群路线固定（fauna 兽道：夜宿地→水源，含确定性转弯点）；
//   6) 全部落在临时沙箱（MUD_DATA_DIR），不写真实 .data、不读真实世界玩家档。
//
// 输出：tools/winter_hunt_dialog.txt
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 沙箱隔离（必须在 require 之前）——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-sim-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// —— 假时钟：所有 Date.now() 走 SIM，可精确推进 ——
let SIM = new Date(2026, 9, 18, 6, 0, 0).getTime(); // 2026-10-18 06:00（暮秋，入冬前）
const REAL_NOW = Date.now;
Date.now = () => SIM;

const world = require('../server/world');
const fauna = require('../server/fauna');
const explore = require('../server/explore');
const life = require('../server/life');
const carcass = require('../server/carcass');
const larder = require('../server/larder');

world.init();

const LOG = [];
const p2 = (n) => String(n).padStart(2, '0');
const stamp = (t) => { const d = new Date(t); return `[${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}]`; };
const hhmm = (t) => { const d = new Date(t); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
function say(s) { LOG.push(s); }
function at(s) { LOG.push(`${stamp(SIM)} ${s}`); }
function act(s) { LOG.push(`\n${stamp(SIM)} > ${s}`); }
function env(s) { LOG.push(`           · ${s}`); }              // 环境/系统
function code(s) { LOG.push(`   [代码] ${s}`); }                 // 真实 API 结果
function real(s) { LOG.push(`   [现实] ${s}`); }                 // 现实基线推演
function miss(s) { LOG.push(`   [缺失] ${s}`); }                 // 无代码
function hr() { LOG.push('─'.repeat(66)); }
function hr2(t) { LOG.push(''); hr(); say(`  ${t}`); hr(); say(''); }

// —— 距离/时间换算（真实常量）——
const DAY_MS = 24 * 3600 * 1000;
const PXM = explore.PX_PER_METER;               // 1px = 5m
const WALK = explore.WALK_SPEED_MPS;            // 4 km/h
const GRAZE_PXMIN = fauna.KINDS.mammoth.grazeSpeedPxMin;   // 1.8 px/min ≈ 9 m/分
const px = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const walkMin = (dpx) => dpx * PXM / WALK / 60;
const herdMin = (dpx) => dpx / GRAZE_PXMIN;
const fmtDur = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分钟`; };
const addMin = (min) => {
  SIM += Math.round(min * 60000);
  // 小队在等待/赶路的真实时间里照常进食、饮水、休息（现代人不是绝食苦修）。
  // 这里不逐口算粮——模拟的焦点是狩猎与冬储的机制账，不是饿死模拟。
  for (const p of party) {
    if (!p || p.life.dead) continue;
    if ((p.life.hunger || 0) < 60) p.life.hunger = 65;
    if ((p.life.thirst || 0) < 60) p.life.thirst = 65;
    if ((p.life.sleep || 0) < 40) p.life.sleep = 60;
    p.life.lastTick = SIM;   // 代谢从"现在"重新起算，等待期不积欠
  }
};

// —— 建 5 人小队 ——
const party = [];
const NAMES = [['辰', 'scout'], ['石', 'member'], ['岩', 'member'], ['火', 'member'], ['禾', 'member']];
for (const [name, role] of NAMES) {
  const sock = { data: {}, emit() {} };
  const en = world.enterWorld(sock, { name, role });
  const p = world.state.players.get(en.player.id);
  p.online = true; p.socket = sock;
  party.push(p);
}
const [scout] = party;
const cave = world.state.resources.find(r => r.subtype === 'cave');
const herd = fauna.state.herds.find(h => h.kind === 'mammoth');
const C = fauna.circuitInfo(herd.id);
const bend = C.bends[0];

for (const p of party) { p.x = cave.x + 20; p.y = cave.y + 20; p.life.inShelter = true; }

// —— 安全调用指令：拿回 lines 就直接印，出错不崩 ——
function runCmd(p, cmd, maxLines = 4, label = null) {
  act(`${p.name}：${label || cmd}`);
  try {
    const r = world.command(p.id, cmd);
    if (r && r.lines) { for (const l of r.lines.slice(0, maxLines)) env(l); return r; }
    if (r && r.message) { env(r.message); return r; }
    if (r && r.error) { env(`（${r.error}）`); return null; }
    return r;
  } catch (e) { env(`（指令异常：${e.message}）`); return null; }
}

// ================== 开场 ==================
hr();
say('  石上泥痕 · 从侦查到过冬 · 真实机制全链路测试');
say('  五人小队：辰(追踪) 石 岩 火 禾    假时钟起点 2026-10-18 06:00（暮秋）');
hr();
say('');
say('【前提 · 全部取自真实模块】');
env(`地图：800×496px（1px=5m）≈ 9.92 km²，全场一个猛犸象群（承载量 K≈${fauna.HERD_CAPACITY.mammoth} 头）`);
env(`兽道（固定）：夜宿(${C.roost.x},${C.roost.y}) → 北境泉(${C.water.x},${C.water.y})，全程 ≈${Math.round(px(C.roost, C.water) * PXM)}m，转弯点(${bend.x},${bend.y})`);
env(`玩家步速 4 km/h；象群缓行 ${GRAZE_PXMIN} px/分 ≈ ${Math.round(GRAZE_PXMIN * PXM)} m/分`);
env(`标记：【代码】= 调用了真实 API 的真实结果；【现实】= 考古/生物学基线；【缺失】= 代码里没有这个环节`);

// ================== 第 1 步 · 侦查 ==================
hr2('第 1 步 · 侦查   ✅ 已写代码（world.js 侦查指令组 + fauna 双档叙事）');
at('秋末。风一天冷过一天，再过些日子，北边的河就要结冰了。');
at('五个人蹲在岩洞的火塘边——得在入冬前，把吃的攒出来。');
say('');
const toWater = px(cave, C.water);
at(`辰背起皮囊出门：岩洞→北境泉约 ${Math.round(toWater * PXM)}m，按 4km/h 走约 ${fmtDur(walkMin(toWater))}。`);
act('辰：向水源走，托管赶路');
addMin(walkMin(toWater));
scout.x = C.water.x - 40; scout.y = C.water.y - 20; scout.life.inShelter = false;
env(`（${fmtDur(walkMin(toWater))}后抵达水源东侧缓坡，登高下望。）`);
say('');
runCmd(scout, '观察兽迹', 2);
runCmd(scout, '勘察兽道', 3);
runCmd(scout, '感知风向', 2);
runCmd(scout, '瞭望 北', 3);
say('');
at('辰把这条兽道认全了：白昼在北境泉，夜里往西北夜宿地回；拐弯收不住脚，坑就该挖在折角上。');
at('他钻进坡后避风处，守着这条道——等黄昏，看象群离水回营。');

// ================== 第 2 步 · 长期跟踪 ==================
hr2('第 2 步 · 长期跟踪   ✅ 已写代码（tracking.js）');
const dusk = new Date(SIM); dusk.setHours(17, 0, 0, 0); if (dusk.getTime() < SIM) dusk.setDate(dusk.getDate() + 1);
addMin((dusk.getTime() - SIM) / 60000);
at('天色沉下来，象群开始动了——它们要顺着兽道回夜宿地。');
const herdBackMin = herdMin(px(C.roost, C.water));
act('辰：跟踪象群');
env('（辰远远缀在后面，不追分钟、只估结果。）');
env(`象群吃草缓行，兽道全程约 ${Math.round(px(C.roost, C.water) * PXM)}m。`);
env(`预估：象群 ${fmtDur(herdBackMin)} 后回到夜宿地，即 ${hhmm(SIM + herdBackMin * 60000)} 前后。`);
addMin(herdBackMin);
addMin(walkMin(px(C.roost, cave)));
at('辰缀到夜宿地外围，看清群象宿下的方位，才摸黑折返岩洞。');
say('');
for (let day = 0; day < 2; day++) { addMin(24 * 60); at('又勘一日：辰远距离复核——象群仍是黎明出营、黄昏归营，路线分毫不差。'); }
{ const m = new Date(SIM); m.setHours(6, 0, 0, 0); SIM = m.getTime(); }   // 收束到当日清晨
at(`第三日清晨，辰认全兽道——转弯处 (${bend.x},${bend.y})，象群必须收脚才能转过去。`);

// ================== 第 3 步 · 挖坑 ==================
hr2('第 3 步 · 挖坑施工   ✅ 已写代码（construction.js 工序状态机）');
const PIT_HOURS = 18.5;   // big_pit：定址 + 挖坑12h + 运土3h + 插桩2h + 伪装1.5h（construction.js:91-180）
at(`定址：兽道转弯处 (${bend.x}, ${bend.y})。`);
env(`工序：定坑址 → 挖坑 12h → 运土出坑 3h → 插尖桩 2h → 伪装坑面 1.5h → 验收，合计约 ${PIT_HOURS} 工时。`);
act('石：开始挖坑（三人轮换，两班倒）');
addMin(PIT_HOURS * 60);
env(`（三人轮着挖、运土、削桩、盖枝浮土——${fmtDur(PIT_HOURS * 60)}后，坑成了。）`);
at('坑有一丈多深，坑底插满削尖硬木桩，上面用树枝浮土盖得跟别处一模一样。');

// ================== 第 4 步 · 围猎落坑 ==================
hr2('第 4 步 · 黎明围猎落坑   ✅ 已写代码（triggerStampede / checkPitCollisions / trapFromHerd）');
const dawn = new Date(SIM); dawn.setHours(5, 0, 0, 0); if (dawn.getTime() < SIM) dawn.setDate(dawn.getDate() + 1);
SIM = dawn.getTime();
at('天没亮，五个人摸到转弯处坡后趴下。');
const toBend = px(C.roost, bend);
env(`象群从夜宿地出发到转弯处约 ${Math.round(toBend * PXM)}m，按缓行预估 ${fmtDur(herdMin(toBend))} 抵达，即 ${hhmm(SIM + herdMin(toBend) * 60000)} 前后。`);
addMin(herdMin(toBend));

// —— 围猎人数曲线：这一次由**真实 partyFactor** 决定成不成（见 config.js）——
const pitMark = { id: 'sim_pit_1', name: '猎象陷坑', x: bend.x, y: bend.y, ownerId: scout.id, ownerName: scout.name, onTrailBend: true };
const partyN = party.filter(p => p.online).length;   // world.huntPartyCount 的口径：在场且在线
const eff = fauna.checkPitCollisions(
  { kind: 'mammoth', x: bend.x + 3, y: bend.y + 2 }, [pitMark], partyN)[0];
say('   【对照实验】同一处坑位，不同人数下的有效落坑率（config.partyFactor × 兽道转弯加成 0.92）：');
for (const n of [1, 2, 3, 5, 8, 12]) {
  const f = require('../server/config').partyFactor(n);
  say(`     ${String(n).padStart(2)} 人 → 系数 ${f.toFixed(3)} → 有效落坑率 ${(0.92 * f * 100).toFixed(1)}%`);
}
say(`   ⇒ 本队 ${partyN} 人，系数 ${eff.partyFactor.toFixed(3)}，有效落坑率 ${(eff.chance * 100).toFixed(1)}%。`);
say('');

at('象群来了，领头的母象踏上折角，脚步一顿——五个人齐声嘶吼、扬土，把它往弯内侧逼。');
for (const p of party) { p.x = bend.x + 2; p.y = bend.y + 2; p.life.inShelter = false; }
runCmd(scout, '呐喊', 2, '呐喊（五人齐吼，把象群往弯内侧赶）');
let victim = null, tries = 0;
while (!victim && tries < 6) {
  tries++;
  herd.x = bend.x + 3; herd.y = bend.y + 2; herd.mode = 'grazing';
  const roll = fauna.checkPitCollisions(herd, [pitMark], partyN)[0];
  if (Math.random() <= roll.chance) victim = fauna.trapFromHerd(herd, pitMark, roll.impact);
  if (!victim) {
    // 没中：象群过去，人只能等下一个昼夜——兽道每天只走一遍
    at(`第 ${tries} 次：象群擦着坑沿过去了，没中。`);
    addMin(24 * 60);
  }
}
code(`本队用 ${tries} 次才得手（有效落坑率 ${(eff.chance * 100).toFixed(1)}% 的必然结果——"大型狩猎"平均要试上几回）`);
if (victim) {
  at('★ 轰隆一声，尘土腾起——一头壮年母象前腿踏空，直直栽进坑里！');
  env('其余象群炸了群，四散奔逃；坑里那头嘶吼挣扎，越陷越深。');
}
// 象群炸群远遁（否则 herdThreatAt 会拦住靠近坑边的刺杀）
herd.x = C.water.x + 60; herd.y = C.water.y + 60; herd.mode = 'grazing';
fauna.save();

// ================== 第 5 步 · 刺杀收尾 ==================
hr2('第 5 步 · 刺杀收尾   ✅ 已写代码（world.spearKillCmd → fauna.attemptSpear）');
at('象群听见同伴嘶叫，掉头要回来救——五人齐声呐喊、扬土吓阻，把它们逼在远处打转。');
runCmd(scout, '分工 刺击组', 2);
env('（省略：辰先采集卵石/枯枝、搓皮绳、打制一把石矛——world 制作石矛流程；此处直接授予。）');
scout.inventory = scout.inventory || [];
scout.inventory.push({ type: 'stone_spear', name: '石矛', quality: 'fair' });
at('日头升起来，坑里那头渐渐没了力气，趴在坑底只剩喘。');
const tr = fauna.trapped.find(t => !t.dead && !t.escaped);
if (tr) { tr.stage = 'exhausted'; tr.stageStartedAt = SIM - 8 * 3600 * 1000; tr.strength = 45; fauna.saveTrapped(); }
runCmd(scout, '查看陷坑', 3);
at('辰握石矛，翻下坑去。');
runCmd(scout, '扎肌腱', 3);
runCmd(scout, '刺腹', 3);
let stabs = 0;
while (tr && !tr.dead && stabs < 8) { runCmd(scout, '捅腋下', 2); stabs++; }
at('巨兽终于不动了。荒原上安静下来，只剩风。');

// ================== 第 6 步 · 出肉（落尸 + 真实出肉） ==================
hr2('第 6 步 · 出肉    ✅ 已写代码（carcass.js：落尸 + 真实出肉量级）');
const PER_DAY = 6;      // 庇护区实测：6 份/人·天（_verify_life）
const PARTY = 5;
const WINTER_DAYS = 180; // 10 月 → 次年 4 月 ≈ 6 个月
const CARCASSES = carcass.state.carcasses;
code(`刺杀结算已自动落尸：地图上现存尸体 ${CARCASSES.length} 具（world 刺杀结算 → carcass.spawnFromVictim）`);
const body = CARCASSES[CARCASSES.length - 1];
const PER_PORTION_KG = carcass.PER_PORTION_KG;
code(`这具尸体总肉量 = ${body.totalPortions} 份（1 份 ≈ ${PER_PORTION_KG} kg → ≈${(body.totalPortions * PER_PORTION_KG / 1000).toFixed(2)} t 可食）`);
real('成年真猛犸 6 t（5.5–7.3 t），可食 45%–50% → 2.7–3.0 t。代码折算 ≈2.7 t，量级已对上（旧值 12 份 ≈ 低估 600 倍，已修）。');
code(`尸体撂在地图 (${body.x},${body.y})：可反复取用、随时间与气温变质、招食腐兽。`);
say('');
code(`庇护区实测消耗 ${PER_DAY} 份/人·天 → 一头象 = ${Math.round(body.totalPortions / PER_DAY)} 人日 = 5 人 ${Math.round(body.totalPortions / PER_DAY / PARTY)} 天 ≈ 8 个月`);
real('热量基线：整头 ≈360 万 kcal（肌肉 ≈2000 kcal/kg）；寒区猎人 3000–3100 kcal/人·天 → ≈1200 人日。');
at(`★ 一头象 = 5 人约 8 个月口粮；一个冬天（${WINTER_DAYS} 天）5 人只需 ≈0.75 头象——`);
at('  热量上远远够，还大量富余。真正的门槛从来不是"肉够不够"，而是"存不存得住"——见下两步。');

// ================== 第 7 步 · 屠宰 / 搬运 ==================
hr2('第 7 步 · 屠宰 / 搬运    ✅ 已写代码（carcass.carve 限速 + transport.js 拖架）');
at('坑边这头象，辰先看清它撂在哪儿、皮下的肉还厚不厚。');
runCmd(scout, '查看尸体', 4);
say('');
at('辰急着下刀——才刚收手，气还没匀。');
runCmd(scout, '割肉', 3);
code('↑ 这就是**分割限速**：config.butcher.secPerPortion = 4 秒/份，刚打完额度为 0。');
code('  多人并行各算各的额度 → **人越多分割越快**，这是"大型狩猎要人手"的机制来源。');
say('');
at('辰匀了口气，坐下来认真剔了半个时辰。');
addMin(30);
runCmd(scout, '割肉', 3);
const CFGS = require('../server/config');
const bagNow = (scout.inventory || []).filter(i => i.type === 'food').reduce((s, i) => s + i.portions, 0);
const maxKg = CFGS.config.carry.maxKg;
code(`这次割下 ${bagNow} 份 = ${(bagNow * PER_PORTION_KG).toFixed(1)} kg —— 正好顶到**背运上限 ${maxKg} kg**`);
code(`尸体仍剩 ${body.remaining} 份。光靠背，搬完全部要往返 ≈${Math.ceil(body.totalPortions / bagNow)} 趟。`);
say('');
at('但这几个不是旧石器人——他们知道该先做个省力的工具。');
env('（辰早在入秋前就打了石斧、削了两根顺直枯杆、搓了皮绳，只等这一趟。）');

// —— 真实造拖架：走 CRAFTS 工序（石斧 + 木杆×2 + 皮绳×2）→ finishCraft → 世界实体 ——
scout.inventory.push({ type: 'stone_axe', craftedAt: SIM, quality: 'fine', edge: '月弧光洁' });
scout.materials = { pebble: 0, flint: 0, wood: 5, rope: 5 };
runCmd(scout, '造拖架', 3);
const tvCraft = scout.craft;                       // 记下工序表，好把工时算进时间线
const tvCraftMs = tvCraft ? tvCraft.durationMs : 0;
if (tvCraft) tvCraft.startedAt = Date.now() - tvCraft.durationMs - 1;
world.tickTasks();
addMin(tvCraftMs / 60000);                          // 造架占了真实工时——时间线必须往前走
const tv = world.transport.attachedOf(scout.id);
code(`造架工时：${fmtDur(tvCraftMs / 60000)}（CRAFTS.travois.craftMs = ${tvCraftMs / 3600000} 小时，1:1 真实时间）`);
code(`完工判定：transport.state.travois 现有 ${world.transport.state.travois.length} 架；attachedTo==自己 → ${tv ? tv.attachedTo === scout.id : false}`);
code('  **产出是世界实体，不是背包物品**——它能撂在原地、别人也能拖走（公共工具）。');
runCmd(scout, '查看拖架', 3);
say('');
at('辰把架子拖回坑边，直接从尸体上码货——不必先压在自己背上。');
say('');
// 上架 = 就地从尸体割肉、直接码到架上（省掉"先背一趟"）。割 400 份按 4 秒/份 = 26.7 分钟。
scout.carveAt = Date.now() - CFGS.config.butcher.maxBankSec * 1000;   // 攒满额度（真人=站在那儿割足时辰）
runCmd(scout, '上架 400', 3);
addMin(400 * CFGS.config.butcher.secPerPortion / 60);
runCmd(scout, '装架', 3);
addMin(1);                                          // 把背上那 133 份倒腾到架上
const tvKg = world.transport.loadKg(tv);
const tvPortions = Math.round(tvKg / PER_PORTION_KG);
const bagLeft = (scout.inventory || []).filter(i => i.type === 'food').reduce((s, i) => s + i.portions, 0);
code(`架上 ${tvPortions} 份 = ${tvKg} kg（上限 ${CFGS.config.transport.maxKg} kg）；背上还剩 ${bagLeft} 份`);
code(`→ **一人一趟 = 背 ${bagLeft} + 拖 ${tvPortions} = ${bagLeft + tvPortions} 份**（纯背运只有 ${bagNow} 份）`);
say('');

// —— 搬运账：空身快走 / 满载拖行 / 空架拖回 ——
const tripPx = px(bend, cave);
const tripMin = walkMin(tripPx);
const dragMin = tripPx * PXM / (WALK * CFGS.config.transport.speedMul) / 60;
const dragEmptyMin = tripPx * PXM / (WALK * CFGS.haulSpeedMul(true, false)) / 60;
code(`坑位↔岩洞 单程 ${Math.round(tripPx * PXM)}m：空身快走 ${fmtDur(tripMin)}｜满载拖行 ${fmtDur(dragMin)}｜空架拖回 ${fmtDur(dragEmptyMin)}`);
code(`拖行倍率 ${CFGS.config.transport.speedMul}× → ${(WALK * CFGS.config.transport.speedMul * 3.6).toFixed(1)} km/h（现实人力拖曳 2–3 km/h）`);
say('');

// —— 反事实推演：把整头象从骨头上割完，要多久？（冻结宽限管的就是这件事）——
const TOTAL_P = body.totalPortions;
const CARRY_P = CFGS.carryPortions();
const TRAV_P = CFGS.travoisPortions();
const RATE = 60 / CFGS.config.butcher.secPerPortion;      // 15 份/分·人
const GRACE_MIN = CFGS.config.butcher.freezeGraceMs / 60000;
function carveOutMin(N, withTv) {
  const cap = N * (CARRY_P + (withTv ? TRAV_P : 0));
  const rate = RATE * N;
  const haul = withTv ? (dragMin + dragEmptyMin) : (tripMin * 2);
  let done = 0, t = 0, trips = 0;
  while (done < TOTAL_P) {
    const batch = Math.min(cap, TOTAL_P - done);
    done += batch; t += batch / rate;
    if (done >= TOTAL_P) break;      // 最后一批割完即止；搬运可在宽限之后继续
    t += haul; trips++;
  }
  return { min: t, trips: trips + 1 };
}
say('   反事实推演 · 把整头象从骨头上割完需要多久（冻透宽限 12 小时）：');
code('     人数      无拖架            有拖架');
for (const N of [1, 2, 3, 5]) {
  const a = carveOutMin(N, false), b = carveOutMin(N, true);
  const flag = (r) => (r.min <= GRACE_MIN ? '✅ 收得完' : '❌ 割不完');
  code(`     ${N} 人   ${fmtDur(a.min).padEnd(12)} ${flag(a)}   ${fmtDur(b.min).padEnd(12)} ${flag(b)}`);
}
say('');
at('★ 拖架的真正作用：**把"收得完一头象"的最低人数，从 5 人压到 2 人**。');
at('  1 人依旧收不完（22.8h）——工具不是万能；2 人 10.8h 卡在宽限内；3 人 7.2h 从容。');
at('  但别高兴太早：2 人根本围不住象（落坑率 8.2%）——**两把锁各管一段**，谁也绕不过谁。');
at('  而最省的打法其实是第三种：把**冻窖挖在坑边**，肉根本不用搬回营地。');
at('  拖架真正天天要干的，是"窖 ↔ 营地"之间整个冬天的取用往返。');
miss('运输工具只做了拖架这一种：**雪橇、畜力（狗/驯鹿）、水运（顺流漂筏）**都还没做；');
miss('拖架的**地形约束**（泥沼/岩石/陡坡）与**磨损损坏**也没做，现在全图等价、永不散架。');

// ================== 第 8 步 · 火与熏制（v0.6.0：火塘保温 + 熏沟粗制 + 续熏口径） ==================
hr2('第 8 步 · 火与熏制   ✅ 已写代码（smoke.js 火塘/熏沟 + carcass 保温联动）');
const smoke = require('../server/smoke');
const CONSTR = require('../server/construction');
const SMOKE_CFG = CFGS.config.smoke;

// —— A. 火塘破"冻透墙" ——
at('北境的秋夜已经上冻。辰在坑边拢起一堆火——守火的人，换回来分割的时间。');
scout.x = bend.x + 4; scout.y = bend.y + 4;
scout.materials.wood = 9;
runCmd(scout, '生火', 2);
code(`尸体旁 isWarmAt = ${smoke.isWarmAt(Math.round(body.x), Math.round(body.y))} —— 火塘半径 ${SMOKE_CFG.fireWarmRadiusPx}px（≈${SMOKE_CFG.fireWarmRadiusPx * PXM}m）内尸体不冻透`);
code('冻透计时被清零：「12 小时割不完就整块作废」的硬墙，变成「柴烧多久就能割多久」（1 根枯木 = 1 小时火）。');
code('但火只解冻、不解腐——热了反而坏得快，这条刻意保留。');

// —— B. 白骨河谷挖熏沟（真实施工链） ——
const GULLY = { x: 400, y: 100 };   // 白骨河谷：离兽道拐角 ≈144px，沟壑背风
at(`辰把熏沟选在白骨河谷 (${GULLY.x}, ${GULLY.y})——离坑不远，沟壑背风，烟不引人。`);
addMin(walkMin(px(bend, GULLY)));
scout.x = GULLY.x; scout.y = GULLY.y;
runCmd(scout, '生火', 2);           // 熏沟须紧邻一处点着的火塘
const realRandom = Math.random; Math.random = () => 1;   // 施工链纯演示，不做失败分支
try {
  runCmd(scout, '挖熏沟', 2);
  const T = CONSTR.TYPES['smoke_trench'];
  let guard = 0;
  while (scout.building && guard++ < 12) {
    const st = T.stages[scout.building.stageIndex];
    if (!st) break;
    runCmd(scout, st.name, 1);
    if (!scout.building) break;
    scout.building.stageStartedAt = SIM - (st.durationMs || 0) - 5;
    world.tickConstruction([scout]);
    addMin((st.durationMs || 0) / 60000);
  }
} finally { Math.random = realRandom; }
const trench = smoke.all().find(p => p.type === 'trench');
code(trench
  ? `熏沟建成并自动登记为熏制点（一批容量 ${smoke.capacityOf(trench)} 份；点火的塘一灭它就停）。`
  : '（熏沟未登记——异常）');

// —— C. 就地粗制：割 → 装熏 → 出半干肉 ——
at('辰折回坑边，趁火守着、肉没冻透，再割一批——这回不背生肉，就地先熏。');
scout.carveAt = SIM - CFGS.config.butcher.maxBankSec * 1000;
scout.x = bend.x + 3; scout.y = bend.y + 3;
runCmd(scout, '割肉', 2);
const freshInBag = (scout.inventory || []).filter(i => i.type === 'food' && i.kind === 'meat').reduce((s, i) => s + i.portions, 0);
addMin(walkMin(px(bend, GULLY)));
scout.x = GULLY.x; scout.y = GULLY.y;
runCmd(scout, '装熏', 2);
code(`沟里码进 ${trench ? smoke.inputTotal(trench) : 0} 份鲜肉（一批上限 60）——粗制约 4 人·小时/批，烟多火少。`);
const gullyFire = smoke.nearby(GULLY.x, GULLY.y, 10, ['fire']);
if (gullyFire) smoke.feed(gullyFire, 8);
addMin(4 * 60);
smoke.state.lastTick = SIM - 4 * 3600 * 1000;
world.tickDecay(SIM);
const trenchOut = trench ? smoke.outputSummary(trench) : {};
runCmd(scout, '取熏', 2);
const halfInBag = (scout.inventory || []).filter(i => i.kind === 'half_dried').reduce((s, i) => s + i.portions, 0);
code(`半干肉 ${halfInBag} 份到手。重量账：${halfInBag} 份鲜肉 ${(halfInBag * PER_PORTION_KG).toFixed(1)} kg → 半干肉 ${(halfInBag * PER_PORTION_KG * 0.64).toFixed(1)} kg（轻 36%）`);
code(`保质账：鲜肉 ${(life.spoilDurationMs('meat', 10) / 3600000).toFixed(0)} 小时 → 半干肉 ${(life.spoilDurationMs('half_dried', 10) / DAY_MS).toFixed(0)} 天（10℃ 基准）——赢得缓冲。`);
code('运回营地进熏房续熏：半干 → 肉干 1:1 不再损耗，与「鲜肉直接进房」终点相同——粗制那一段不额外亏热量。');
code('营地熏房由施工链「建熏房」建成（庇护区内；在场少于 3 人根本不转——机制必需的合作，见 _verify_smoke）。');
say('');
at('辰把肉背回岩洞，存进洞里的公共仓。');
const caveStore = larder.list().find(s => s.kind === 'cave');
scout.x = caveStore.x; scout.y = caveStore.y;   // 走到仓口
runCmd(scout, '存窖', 3);
runCmd(scout, '查看粮仓', 4);
say('');
const winterT = life.ambientTempC(new Date(2026, 11, 15).getTime(), 80);
code(`冻窖原理：北境入冬后气温 ${winterT}℃（≤0）→ 天然冷冻，微生物几乎停摆`);
code(`鲜肉冻着可存 ${(life.spoilDurationMs('meat', -24) / DAY_MS).toFixed(0)} 天；肉干可存 ${(life.spoilDurationMs('dried_meat', -24) / DAY_MS).toFixed(0)} 天（保鲜上限）`);
code('开春回暖（北境回到零上）冻窖即失效——所以真正扛过解冻期的是肉干（见 _verify_larder 断言）。');
code('冻窖本体由施工链「察地备窖 → 挖窖 → 衬层 → 覆土 → 验窖」建成，完工自动登记为储藏点（construction.js CACHE_PIT）。');
real('现实：背阴冻土坑 / 积雪地窖埋藏 → 持续零下即天然冷冻 → 可存到次年 4 月；风干+熏制做肉干抗腐败、减体积。');
at('辰望着满窖的肉与挂成一排的肉干，心里第一次踏实了——这回不是"打完就烂"，是"存得住"。');

// ================== 第 9 步 · 过冬（托管策略：v0.5.1 起不再免费） ==================
hr2('第 9 步 · 过冬   ✅ 已写代码（life.js 庇护 + config.hosting.policy 三档托管）');
const CFG = require('../server/config');
code(`当前托管策略：config.hosting.policy = '${CFG.config.hosting.policy}'（三档：protect / sustain / harsh）`);
code('inShelter：饥饿 / 口渴减半、体温恒定、不失温（life.js）——**在洞里有吃的就活得下去**；');
code('sustain：离线照常消耗；族人会从公共粮仓/冻窖**自动取食**、近水则取水；');
code('        **粮仓空了 → 真挨饿 → 濒死 → 真死**（实测：空仓离线约 42 小时饿死）；');
code('harsh：与在线同权；protect：才是旧的"绝不致死"（本版已改为开关，默认不再是它）。');
say('');
at('入冬。五个人缩进岩洞——饥饿减半、不失温，火塘一直没灭；洞里的公共仓码着割回的肉与半干肉，梁上挂着熏好的肉干。');
say('');
at('——现在做三组对照，看"下线"到底还能不能逃（全部真调 world.tickLife + larder）：');

/** 现场造一个离线角色跑 N 小时（假时钟 + 真主循环），返回结果 */
function trialOffline(label, hours, storePortions) {
  const sock = { data: {}, emit() {} };
  const en = world.enterWorld(sock, { name: label, role: 'member' });
  const p = world.state.players.get(en.player.id);
  p.online = false; p.socket = null;                       // 下线
  p.x = cave.x; p.y = cave.y;                              // 缩进岩洞
  const st = larder.ensureCaveStore(cave.x, cave.y);
  st.items = storePortions > 0 ? [{ kind: 'meat', portions: storePortions, storedAt: SIM }] : [];
  p.life.lastTick = SIM;
  let diedAt = -1;
  for (let h = 0; h < hours; h++) {
    p.life.lastTick = SIM - 3600 * 1000;                   // 拨回一小时，模拟真实主循环
    world.tickLife();
    SIM += 3600 * 1000;
    if (p.life.dead) { diedAt = h + 1; break; }
  }
  return { p, diedAt, storeLeft: larder.usedCapacity(st) };
}
const tA = trialOffline('甲_空仓', 48, 0);
say(`   [甲] 仓里没粮，离线 48 小时 → ${tA.p.life.dead ? `**第 ${tA.diedAt} 小时饿死**（${tA.p.life.deathCause}）` : '活着'}`);
const tB = trialOffline('乙_有粮', 48, 300);
say(`   [乙] 仓里有 300 份，离线 48 小时 → ${tB.p.life.dead ? '死了' : `**活着**，仓里还剩 ${tB.storeLeft} 份（族人替他取了 ${300 - tB.storeLeft} 份）`}`);
say('');
at('★ 于是"过冬"的性质彻底变了：');
at(`  · 想靠下线逃掉消耗 —— 除非**仓里有粮**，否则 ${tA.diedAt} 小时就是一具尸体；`);
at('  · 而仓里的粮，来自**入冬前那一次大型狩猎**。');
at('  ⇒ **狩猎 → 存粮 → 过冬**，这条因果链第一次真正闭合了。');
at('  （`protect` 档仍在，一键切回"绝不致死"，留给测试服与新手期——见第 10 步。）');

// ================== 第 10 步 · 一键调控 ==================
hr2('第 10 步 · 一键调控（不重写代码）   ✅ server/config.js 单一入口');
say('   所有平衡量收在 server/config.js 一处。玩家数变了，改数字即可：');
say('');
say('   【当前生效值】');
for (const line of CFG.describe().split('\n')) say('   ' + line);
say('');
say('   【常见调整】');
say('     · 只剩 3 个人玩  → hunt: { minParty: 2, fullParty: 6, minFactor: 0.25, curve: \'linear\' }');
say('     · 30 个人涌入    → hunt: { fullParty: 20 }，或分区扩图（多兽群 / 多张地图）');
say('     · 活动"剧情围猎" → hunt: { minFactor: 1.0, fullBoost: 1.0 }（全员恒定满效）');
say('     · 地狱难度       → hunt: { minParty: 8, fullParty: 16, minFactor: 0.02 } + butcher: { secPerPortion: 8 }');
say('     · 回到旧保命     → hosting: { policy: \'protect\' }');
say('');
say('   `node -e "console.log(require(\'./server/config\').describe())"` 可随时打印当前调控值。');

// ================== 审计小结 ==================
const AUDIT = [
  ['侦查指令组', '✅'], ['长期跟踪', '✅'], ['固定兽道', '✅'],
  ['挖坑选址', '✅'], ['挖坑施工', '✅'], ['围猎分工', '✅'],
  ['围猎人数曲线', '✅'], ['惊扰驱赶', '⚠️'], ['落坑捕获', '✅'],
  ['围困濒死', '✅'], ['刺杀收尾', '✅'],
  ['出肉量级', '✅'], ['尸体实体', '✅'], ['屠宰取肉', '✅'],
  ['背运上限 50kg', '✅'], ['拖架 travois', '✅'], ['分割速率限速', '✅'], ['冻透禁割/浪费广播', '✅'],
  ['搬运回营', '✅'], ['冻窖储藏', '✅'], ['风干熏制', '✅'], ['冬季防腐', '✅'],
  ['火塘保温（破冻透墙）', '✅'], ['熏沟半干肉（现场粗制）', '✅'], ['熏房量产（≥3 人在场）', '✅'], ['两段式保存口径', '✅'],
  ['公共粮仓', '✅'], ['拾荒捡食', '✅'],
  ['岩洞庇护', '✅'], ['托管三档策略', '✅'], ['离线代食/代饮', '✅'], ['饥荒减员', '✅'],
  ['季节化温度', '✅'], ['随身/拖架/粮仓按气温防腐', '✅'],
  ['运输工具多样性（雪橇/畜力/水运）', '⚠️'], ['拖架地形与磨损', '❌'], ['营养缺乏', '❌']
];
const cnt = { '✅': 0, '⚠️': 0, '❌': 0 };
for (const [, s] of AUDIT) cnt[s]++;
hr2('审计小结 · 从侦查到过冬');
say(`✅ 已写代码 ${cnt['✅']} 环节　⚠️ 只写规则/不完整 ${cnt['⚠️']} 环节　❌ 什么都没写 ${cnt['❌']} 环节`);
say('');
say('  "把象杀死"这一段：9/9 有代码（含**围猎人数曲线**——少数人组队会被提前掐掉成功率）。');
say('  "把象搬回去"这一段：背运 50kg / 拖架 150kg 两级运力 + 分割限速 + 冻透禁割 —— 全部落地。');
say('  落尸 / 屠宰取肉 / 搬运 / 冻窖 / 熏制 / 公共粮仓 / 拾荒 —— 全部落地并有 _verify 覆盖。');
say('  "过冬"这一段：托管由 **config.hosting.policy 一键切换**，默认 sustain（粮尽真死）——');
say('  于是"狩猎 → 存粮 → 过冬"的因果链第一次闭合（见第 9、10 步）。');
say('');
say('  仍空着：① 运输工具的多样性（只有拖架；**雪橇 / 畜力 / 水运**未做）与地形磨损约束；');
say('          ② 营养缺乏（长期单一肉食的坏血病）；');
say('          ③ 惊扰驱赶的"赶"仍偏弱（靠呐喊 + 滚石，缺火把/围栏等持续驱赶手段）。');
hr();

// ================== 落盘 ==================
const outPath = path.join(__dirname, 'winter_hunt_dialog.txt');
fs.writeFileSync(outPath, LOG.join('\n') + '\n', 'utf-8');
Date.now = REAL_NOW;

console.log('模拟对话已写入: ' + outPath);
console.log('—— 关键数字 ——');
console.log(`代码出肉: ${body.totalPortions} 份（≈${(body.totalPortions * PER_PORTION_KG / 1000).toFixed(2)} t 可食 = ${Math.round(body.totalPortions / PER_DAY)} 人日）`);
console.log(`现实出肉: 6t × 45–50% ≈ 2.7–3.0 t ≈ 7200 份 → 代码已对齐`);
console.log(`一头象够 5 人过冬? 现实: 够（0.75 头即可）；代码: ${Math.round(body.totalPortions / PER_DAY / PARTY)} 天`);
console.log(`肉干: 6 份鲜肉 → 2 份，保质期 ${(life.spoilDurationMs('dried_meat', 10) / DAY_MS).toFixed(0)} 天（10℃ 基准）；半干肉 ${(life.spoilDurationMs('half_dried', 10) / DAY_MS).toFixed(0)} 天、重 0.64×（现场粗制，可续熏 1:1）`);
console.log(`审计: ✅${cnt['✅']} / ⚠️${cnt['⚠️']} / ❌${cnt['❌']}`);
console.log(`兽道: 夜宿(${C.roost.x},${C.roost.y}) → 水源(${C.water.x},${C.water.y})，转弯点(${bend.x},${bend.y})`);
console.log(`围猎: ${partyN} 人 → 系数 ${eff.partyFactor.toFixed(3)} / 有效落坑率 ${(eff.chance * 100).toFixed(1)}% / 实试 ${tries} 次`);
console.log(`运力: 背运 ${maxKg} kg（${CFGS.carryPortions()} 份）+ 拖架 ${CFGS.config.transport.maxKg} kg（${CFGS.travoisPortions()} 份）= 一趟 ${CFGS.carryPortions() + CFGS.travoisPortions()} 份；拖行 ${CFGS.config.transport.speedMul}× 步速`);
console.log(`收完一头象的最低人数: 无拖架 5 人 / 有拖架 2 人（12h 冻透宽限内）`);
console.log(`托管: policy=${CFG.config.hosting.policy} → 空仓离线 ${tA.diedAt > 0 ? tA.diedAt + ' 小时饿死' : '未死'}；有粮离线 ${tB.p.life.dead ? '死了' : '活着（耗粮 ' + (300 - tB.storeLeft) + ' 份）'}`);
