// _verify_qq_herd_invasion.js
// QQ-4「象群被侵入的文本扩展」——幼崽 / 水源 / 尸体 / 兽道 四类场景的双档呈现，
//   以及「血腥味」这条**真接线**的新红线（此前六条真冲红线里唯独没有它）。
//
// 【为什么要有这个验证器】QQ-5 那轮刚钉死过一条教训："写了没接线"是本项目最贵的缺陷类。
//   QQ-4 要防的是它的两种新形状：① 写了文本、但玩家永远看不到（没接到呈现出口）；
//   ② 帮助里许了机制（detailCards 的"挡水路会惹它跳级"），代码里却只有一句通用的"挡道"。
//   所以这里每条断言都走**真实出口**（fauna.describeInvasion / updateAwareness），
//   不去读内部常量表——读常量表的话，把接线删了照样绿。
//
// 【口径】判定层（fauna.invasionScene）说"你闯进了它的哪一样东西里"；
//   姿态层（fauna.describePosture）说"它对你什么态度"。两件事，本验证器不测姿态阶梯本身
//   （那是 _verify_herd_posture 的活）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// —— 隔离：MUD_DATA_DIR 必须在 require 之前设定 ——
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-qq-invasion-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const fauna = require('../fauna');
const carcass = require('../carcass');
const CONFIG = require('../config');
fauna.init();

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('  ok: ' + msg); }

// QQ-4 定的四类场景键。改动这些键名 = 违约，这里先钉住名字。
const SCENES = ['calf', 'water', 'trail', 'carcass'];

const m = fauna.state.herds.find(h => h.kind === 'mammoth');
assert(!!m, '地图里有一群猛犸（后面四类场景都挂在它身上）');
m.homeX = 400; m.homeY = 240; m.x = 400; m.y = 240;
m.posture = 'unaware'; m.postureAt = Date.now(); m.chargeWhy = null; m.lastDist = null;
m.mode = 'grazing'; m.targetX = 400; m.targetY = 240;
fauna.trapped.length = 0;

/** 造一个"象群每天往返"的兽道（夜宿地 → 拐点 → 水源），折线共线以便压线判定 */
function mkCircuit() {
  m.circuit = {
    roost: { x: 400, y: 240 },
    water: { x: 460, y: 240 },
    wps: [{ x: 430, y: 240 }],
    bends: [{ x: 430, y: 240 }],
    trail: [{ x: 400, y: 240 }, { x: 430, y: 240 }, { x: 460, y: 240 }]
  };
}
mkCircuit();

/** 取"今天早上六点半"的时间戳：legPoints 在此刻是「去水边」那条赶路腿 */
function atHour(hh, mm) {
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}

console.log('\n== 线一：四类场景的双档文本都在（验收标准：每类 member/scout 各一句）==');
for (const k of SCENES) {
  const s = fauna.describeInvasion([k], 'scout');
  const v = fauna.describeInvasion([k], 'member');
  const okKeys = s.keys.length === 1 && v.keys.length === 1 && s.keys[0] === k && v.keys[0] === k;
  assert(okKeys, `「${k}」能被 describeInvasion 认回（未被过滤掉）`);
  assert(Array.isArray(s.lines) && s.lines.length === 1 && typeof s.lines[0] === 'string' && s.lines[0].length > 8,
    `「${k}」scout 档是一句像样的话（不是空串也不是占位）`);
  assert(Array.isArray(v.lines) && v.lines.length === 1 && typeof v.lines[0] === 'string' && v.lines[0].length > 4,
    `「${k}」member 档是一句像样的话`);
  assert(s.lines[0] !== v.lines[0], `「${k}」两档不是同一句话（双档没退化成单档）`);
}

console.log('\n== 线二：零裸数（铁律 1——玩家侧不许出现阿拉伯数字）==');
for (const k of SCENES) {
  const both = fauna.describeInvasion([k], 'scout').lines.concat(fauna.describeInvasion([k], 'member').lines);
  assert(!both.some(l => /[0-9]/.test(l)), `「${k}」双档都不含裸数`);
}

console.log('\n== 线三：判定层认得出这四类（走 fauna.invasionScene 真实出口）==');
// 1) 幼崽：贴到群中央的身位半径里
m.circuitTravel = false;
let inv = fauna.invasionScene(m, { x: m.x + 6, y: m.y }, Date.now());
assert(inv.keys.includes('calf'), '贴到幼象身位半径内 → 认出「幼崽」场景');
inv = fauna.invasionScene(m, { x: m.x + 40, y: m.y }, Date.now());
assert(!inv.keys.includes('calf'), '退到 40px 外 → 不再算「近幼崽」（场景不是恒真）');

// 2) 水源：挡在「每天去喝水那条道」上（清晨那条赶路腿，锚点＝水源）
m.circuitTravel = true;
m.targetX = 460; m.targetY = 240;                       // 正东＝水源方向
inv = fauna.invasionScene(m, { x: m.x + 14, y: m.y }, atHour(6, 30));
assert(inv.keys.includes('water'), '清晨挡在去水边的道上 → 认出「水源」场景（不是笼统的「挡道」）');

// 3) 兽道：正压在它们当天赶路的那条折线上（黄昏回巢那条腿，锚点＝夜宿地）
m.targetX = 400; m.targetY = 240;
inv = fauna.invasionScene(m, { x: m.x + 15, y: m.y + 4 }, atHour(18, 0));
assert(inv.keys.includes('trail'), '压在它们当天赶路的兽道上 → 认出「兽道」场景');

// 4) 血腥：这一带有带肉的死物
inv = fauna.invasionScene(m, { x: m.x + 40, y: m.y }, Date.now());
assert(!inv.keys.includes('carcass'), '这一带没有肉 → 不认「尸体」场景');
const c = carcass.spawn({ kind: 'mammoth', x: m.x + 10, y: m.y });
assert(c && c.remaining > 0, '造了一具带肉的死物（remaining > 0）');
inv = fauna.invasionScene(m, { x: m.x + 40, y: m.y }, Date.now());
assert(inv.keys.includes('carcass') && inv.scent === true, '象群半径内留着没掩埋的肉 → 认出「尸体」场景');

console.log('\n== 线四：血腥味是真红线，不是装饰（QQ-4 唯一动机制的地方）==');
function resetAwareness() {
  m.posture = 'unaware'; m.postureAt = Date.now(); m.chargeWhy = null; m.lastDist = null;
  m.x = 400; m.y = 240; m.targetX = 400; m.targetY = 240;
  fauna.trapped.length = 0;
}
// 人站在 15px 处：够得着血腥（≤20），但躲开了幼象红线（≤12）——刻意选的"只有血腥会命中"的位置
const byBlood = { x: m.x + 15, y: m.y, online: true };
resetAwareness();
fauna.updateAwareness(Date.now(), [byBlood]);
assert(m.posture === 'charging', `腥味就在跟前（约 15px）→ 真冲（当前：${m.posture}）`);
assert((m.chargeWhy || []).some(w => /血腥/.test(w)), `真冲的由头说的是血腥（${JSON.stringify(m.chargeWhy)}）`);
assert(m.scent === true, '这一带有血腥味 → h.scent 置位（升级会快一半）');

// 腥味在传导半径内、但不够近 ⇒ 不真冲，只让它们更警觉
const saved = c.remaining;
c.remaining = 0;                                        // 只剩骨架 ⇒ 不构成血腥源
resetAwareness();
fauna.updateAwareness(Date.now(), [byBlood]);
assert(m.posture !== 'charging', '只剩骨架的尸体不算血腥源 → 不真冲');
assert(m.scent === false, 'h.scent 随之内清（ scent 不会赖在象群身上不走）');

// 一键关：只抹掉血腥这一条，不偷偷改半径、不额外加成
CONFIG.config.hunt.carcassScent = false;
c.remaining = saved;
resetAwareness();
fauna.updateAwareness(Date.now(), [byBlood]);
assert(m.posture !== 'charging', '关掉 carcassScent → 同样的位置不再因血腥真冲');
assert(m.scent === false, '关掉后 h.scent 也不再置位');
CONFIG.config.hunt.carcassScent = true;

console.log('\n== 线五：帮助卡许过的，代码得真有 ==');
// detailCards.herd 此前承诺"挡水路会惹它跳级"，而代码只给一句通用的"挡道"——
// 本轮按作者拍板改成"文案说准"，那么帮助里许的每一条都得在 chargeRedlines 里叫得出名字。
const detailSrc = fs.readFileSync(path.join(__dirname, '..', 'detailCards.js'), 'utf8');
const herdBody = (detailSrc.split(/\r?\n/).find(l => /近幼崽/.test(l)) || '');
assert(/近幼崽/.test(herdBody), '帮助卡仍写"近幼崽会顶上去"');
assert(!/挡水路/.test(herdBody), '帮助卡不再出现"挡水路"这种代码里没有的词（承诺已对齐）');
assert(/没掩埋的肉/.test(herdBody), '帮助卡许了"没掩埋的肉"这一条 ⇔ 代码真有第 7 条红线');

// 反过来钉：代码里叫得出的两种"挡道"，都得是人看得懂的说法
resetAwareness();
m.targetX = 460; m.targetY = 240; m.circuitTravel = true;
// ⚠️ 时刻**必须钉死**，不许用 Date.now()：
//   `fauna.headingToWater()` 按 new Date(now).getHours() 判断象群这一腿的锚点是不是水源
//   ——用当前钟点的话，这条断言会**随跑的时刻翻转**（清晨绿、傍晚红）。
//   2026-09-26 傍晚 17:36 跑全套时它就红了，看着像新引入的回归，其实是断言没钉死。
//   【教训】凡判据依赖一天中的时刻，一律 atHour()，⛔ 别偷懒 Date.now()。
fauna.updateAwareness(atHour(6, 30), [{ x: m.x + 14, y: m.y, online: true }], );
assert((m.chargeWhy || []).some(w => /喝水/.test(w)), `挡在去水边的道上 → 由头说"喝水"（${JSON.stringify(m.chargeWhy)}）`);
// 反面对照：同一群象，**黄昏**（回巢那条腿，锚点是夜宿地）就**不该**提"喝水"——
//   否则上面那条断言会变成"无论什么时刻都说喝水"的假绿。
resetAwareness();
m.targetX = 400; m.targetY = 240; m.circuitTravel = true;
fauna.updateAwareness(atHour(18, 0), [{ x: m.x + 14, y: m.y, online: true }], );
assert(!(m.chargeWhy || []).some(w => /喝水/.test(w)), `黄昏挡道 → 由头不该提"喝水"（${JSON.stringify(m.chargeWhy)}）`);

console.log('\n== 线六：呈现真的接进了玩家看得到的输出（防「写了没接线」复发）==');
// ⚠️ 这条是整套验证器的命门。线一到线五验的都是 fauna 侧，**验不到接线**：
//   把 world.js 里 postureLines 中那三行 try/catch 删了，线一～线五依然全绿。
//   所以这里走 world.postureLines 端到端，只认"玩家那段文字里真的出现了这句话"。
const world = require('../world');
const rr = world.enterWorld({ emit() {} }, { name: 'QQ4', role: 'member' });
const P = world.state.players.get(rr.player.id);
assert(!!P, '端到端建号成功');
P.x = m.x + 5; P.y = m.y;                 // 贴到幼崽身位半径内
m.circuitTravel = false; m.targetX = m.x; m.targetY = m.y;
m.x = P.x - 5;                            // 象群挪到人跟前（postureLines 只认坐标，不推进 tick）
const text = world.postureLines(P, false).join('\n');
assert(text.length > 0, 'postureLines 给得出内容');
assert(/幼象|母象|护崽/.test(text), `贴到幼象身位 → 玩家看到的话点明了幼崽（${text.slice(-60)}）`);
const textScout = world.postureLines(P, true).join('\n');
assert(/幼象|母象/.test(textScout), 'scout 档同样点明了幼崽（双档都接上了，不是只接了 member）');

// 血腥场景同样要出现在玩家的输出里
c.remaining = saved;
m.x = P.x - 15; P.y = m.y;
const text2 = world.postureLines(P, false).join('\n');
assert(/血腥|抢/.test(text2), `象群附近留着肉 → 玩家看到血腥那句（${text2.slice(-60)}）`);

if (process.exitCode) { console.log('\nQQ HERD INVASION VERIFY: FAIL ❌'); process.exit(process.exitCode); }
else console.log('\nQQ HERD INVASION VERIFY: ALL OK ✅');
