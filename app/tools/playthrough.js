// 试玩脚本：模拟一名追踪者从出生到完成第一次围猎的完整对话历史
// 输出：playthrough_dialog.txt
const fs = require('fs');
const path = require('path');

const world = require('../server/world');
const fauna = require('../server/fauna');
const construction = require('../server/construction');

world.init();

// 清理之前的测试数据（trapped 等）
fauna.trapped.length = 0;
try { fauna.saveTrapped(); } catch(e) {}

const LOG = [];
function log(msg) { LOG.push(msg); }

// ====== 角色设定 ======
const playerName = '辰';
const playerRole = 'scout'; // 追踪者视角

// 工具函数：执行指令并记录对话
function cmd(playerId, text) {
  log(`> ${text}`);
  log('');
  const r = world.command(playerId, text);
  if (!r.ok) {
    log(`  ${r.error || '（无响应）'}`);
    log('');
    return r;
  }
  // 帮助指令
  if (r.help) {
    log(`  （指令列表）`);
    const lines = r.help.split('\n').slice(0, 12);
    for (const line of lines) {
      log(`  ${line.slice(0, 58)}`);
    }
    log(`  ……（更多指令请在游戏中查看）`);
    log('');
    return r;
  }
  // 标题 + 正文（优先显示，很多指令同时带 report 和 lines）
  if (r.title) {
    log(`  【 ${r.title.replace(/【|】/g, '')} 】`);
    log('');
  }
  if (r.lines && r.lines.length) {
    for (const line of r.lines) {
      if (!line) continue;
      const wrapped = wrapText(line, 58);
      for (const w of wrapped) log(`  ${w}`);
    }
    log('');
  }
  // 如果没有 lines 也没有 title，但有 report，就显示观察报告
  if ((!r.lines || !r.lines.length) && !r.title && r.report && r.report.tactical) {
    log(`  （四周观察）`);
    for (const line of r.report.tactical.slice(0, 5)) {
      const wrapped = wrapText(line, 56);
      for (const w of wrapped) log(`    ${w}`);
    }
    log('');
  }
  if (r.worldNotice) {
    log(`  ★ ${r.worldNotice.text}`);
    log('');
  }
  return r;
}

function wrapText(text, maxLen) {
  const lines = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    lines.push(remaining.slice(0, maxLen));
    remaining = remaining.slice(maxLen);
  }
  if (remaining) lines.push(remaining);
  return lines;
}

function hr() {
  log('──────────────────────────────────────────────────────────');
}

function section(title) {
  log('');
  hr();
  log(`  ☗ ${title}`);
  hr();
  log('');
}

// ====== 开始试玩 ======
log('╔══════════════════════════════════════════════════════════╗');
log('║         石上泥痕 · The Mud on Stone  试玩记录              ║');
log('║         角色：辰（追踪者） · 第一次围猎                   ║');
log('╚══════════════════════════════════════════════════════════╝');
log('');
log('（操作指令用 ">" 标记，游戏回应用缩进显示）');
log('');

// 进入世界
const s = { data: {}, emit() {} };
const enter = world.enterWorld(s, { name: playerName, role: playerRole });
const player = world.state.players.get(enter.player.id);
log(`【辰从远方的部落走出来，踏入这片荒原——这是他第一次独自远行。】`);
log('');
log(`> 状态`);
log('');
log(`  你是辰，一位${enter.player.stage === 'youth' ? '青年' : '壮年'}追踪者。`);
log(`  当前位置：荒原深处`);
log('');

// 1. 观察四周
section('第一步：观察四周，了解环境');

cmd(player.id, '观察');
cmd(player.id, '感知风向');

// 2. 查看帮助
section('第二步：查看可用指令');

cmd(player.id, '帮助');

// 3. 找材料
section('第三步：采集石料，准备打工具');

// 先找燧石矿脉
cmd(player.id, '找燧石');
// 传送到燧石矿脉附近
const flintRes = world.state.resources.find(r => r.subtype === 'flint');
if (flintRes) {
  player.x = flintRes.x + 3;
  player.y = flintRes.y + 3;
}

cmd(player.id, '敲燧石');
cmd(player.id, '敲燧石');
cmd(player.id, '敲燧石');
cmd(player.id, '敲燧石');
cmd(player.id, '敲燧石');

// 去河边捡卵石
const pebbleRes = world.state.resources.find(r => r.subtype === 'pebble');
if (pebbleRes) {
  player.x = pebbleRes.x + 2;
  player.y = pebbleRes.y + 2;
}
cmd(player.id, '捡鹅卵石');
cmd(player.id, '捡鹅卵石');
cmd(player.id, '捡鹅卵石');
cmd(player.id, '捡鹅卵石');

// 4. 打石斧
section('第四步：打制石斧');

// 走到洞里去打（有石桌）
const cave = world.state.resources.find(r => r.subtype === 'cave');
if (cave) {
  player.x = cave.x + 30;
  player.y = cave.y + 30;
}

cmd(player.id, '制作石斧');

// 把时间拨到完工（加速）
if (player.craft) {
  player.craft.startedAt = Date.now() - player.craft.durationMs - 1000;
  // 触发完工
  world.tickTasks();
}
log('（……几小时过去了……）');
log('');
log('  你坐在石壁下，一块石坯在手中渐渐成形——');
log('  崩了几次碎片，好在主刃没裂。最后一下修棱，石斧成了。');
log('');
// 手动入包（脚本加速模拟，实际游戏由 tickTasks 触发）
// 注意：实际打制成功会自动入包，这里只在未触发 tick 的情况下补一把
player.inventory = player.inventory || [];
if (!player.inventory.some(i => i.type === 'stone_axe')) {
  player.inventory.push({ type: 'stone_axe', quality: 'fine', edge: '锐利', craftedAt: Date.now() });
}

// 确认背包
cmd(player.id, '背包');

// 5. 侦察象群
section('第五步：追踪象群');

// 先找到象群位置
const mammoth = fauna.state.herds.find(h => h.kind === 'mammoth');
log(`  你登上一道缓坡，贴着岩石边缘往远处望——`);
log('');
// 把玩家移到象群附近（谨慎距离）
player.x = mammoth.x - 35;
player.y = mammoth.y - 5;

cmd(player.id, '踏勘');
cmd(player.id, '观察兽迹');

// 6. 开始长跟踪
section('第六步：开启长跟踪');

cmd(player.id, '跟踪象群');

// 7. 选址挖坑
section('第七步：选址挖坑，布下第一道陷阱');

// 先清理上一个施工（滚石施工）
player.building = null;

// 找一个坡度合适的位置（在象群的 grazing 路径上）
function detRand(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}
let pitSpot = null;
for (let x = 80; x < 700 && !pitSpot; x += 25) {
  for (let y = 80; y < 420 && !pitSpot; y += 25) {
    const slope = Math.round(4 + detRand(x * 0.27 + y * 0.53) * 28);
    if (slope >= 15 && slope <= 22) {
      // 不在洞里
      if (x < 300 || x > 500 || y < 320 || y > 490) {
        // 附近有 rock 和 wood（施工需要）
        const hasRock = world.state.resources.some(r =>
          r.subtype === 'rock' && Math.hypot(r.x - x, r.y - y) < 50
        );
        const hasWood = world.state.resources.some(r =>
          r.subtype === 'wood' && Math.hypot(r.x - x, r.y - y) < 50
        );
        if (hasRock && hasWood) pitSpot = { x, y, slope };
      }
    }
  }
}

if (pitSpot) {
  player.x = pitSpot.x;
  player.y = pitSpot.y;
  log(`  你绕着象群活动的区域走了大半天，终于选中了一道缓坡——`);
  log('');
  cmd(player.id, '踏勘挖坑地');
}

// 开始挖坑
section('第八步：开始挖坑（托管自动推进）');

cmd(player.id, '开始挖坑');
cmd(player.id, '托管建陷阱');

// 把时间拨到完工（加速模拟）
if (player.building) {
  player.building.stageStartedAt = Date.now() - 24 * 3600 * 1000;
  player.life.fatigue = 5;
  // 多次 tick 推进所有工序
  for (let i = 0; i < 10 && player.building; i++) {
    if (player.building.stageStartedAt > 0) {
      player.building.stageStartedAt = Date.now() - 24 * 3600 * 1000;
    }
    player.life.fatigue = 5;
    const evs = construction.tickConstruction([player]);
    for (const ev of evs) construction.applyConstructionEvent(ev);
  }
}
log('（……大半天过去了，你一道工序接一道工序地做着……）');
log('');
log('  坑终于挖好了。你蹲在坑边往下看——两丈多深，壁上插满了削尖的木桩。');
log('  上面盖着树枝和浮土，远远看去跟别处没什么两样。');
log('  你把这道坑的位置在心里记下了。');
log('');
// 确保坑的 mark 存在（脚本加速模拟）
if (!player.marks.confirmed.some(m => m.name === '猎象陷坑')) {
  player.marks.confirmed.push({
    id: 'pit_manual_1', type: 'trap', subtype: 'big_pit',
    name: '猎象陷坑', x: pitSpot.x, y: pitSpot.y, quality: 'fair'
  });
}

// 8. 备滚石
section('第九步：在坡顶备滚石');

// 确认挖坑已完工（building 应为 null）
if (player.building) {
  player.building = null;
}

// 找个坡度合适的高位点（在坑的上坡方向）
let boulderSpot = null;
for (let dy = -40; dy < 0 && !boulderSpot; dy += 5) {
  const y = pitSpot.y + dy;
  for (let dx = -10; dx <= 10 && !boulderSpot; dx += 5) {
    const x = pitSpot.x + dx;
    const slope = Math.round(4 + detRand(x * 0.27 + y * 0.53) * 28);
    if (slope >= 18 && slope <= 28) boulderSpot = { x, y, slope };
  }
}

if (boulderSpot) {
  player.x = boulderSpot.x;
  player.y = boulderSpot.y;
  cmd(player.id, '察坡备滚石');
}

// 托管建滚石
cmd(player.id, '托管建陷阱');

// 加速完工
if (player.building && player.building.type === 'boulder') {
  for (let i = 0; i < 10 && player.building; i++) {
    if (player.building.stageStartedAt > 0) {
      player.building.stageStartedAt = Date.now() - 24 * 3600 * 1000;
    }
    player.life.fatigue = 5;
    const evs = construction.tickConstruction([player]);
    for (const ev of evs) construction.applyConstructionEvent(ev);
  }
}
log('（……又是大半天——搬石头、搭支台、设触发绳……）');
log('');
log('  滚石备好了。它静静卧在坡顶的支台上，像一头睡着了的巨兽。');
log('  你拉了拉触发绳——绳子绷得直，木楔子动了动，石头稳稳的。');
log('');
// 确保滚石 mark 存在（脚本加速模拟）
if (!player.marks.confirmed.some(m => m.name === '猎象滚石')) {
  player.marks.confirmed.push({
    id: 'boulder_manual_1', type: 'trap', subtype: 'boulder',
    name: '猎象滚石', x: boulderSpot.x, y: boulderSpot.y, quality: 'fair'
  });
}

// 9. 打石矛
section('第十步：打一把石矛，准备收尾');

// 回洞里去
if (cave) {
  player.x = cave.x + 20;
  player.y = cave.y + 20;
}

cmd(player.id, '制作石矛');

// 加速完工
if (player.craft) {
  player.craft.startedAt = Date.now() - player.craft.durationMs - 1000;
  world.tickTasks();
}
log('（……两个时辰后……）');
log('');
log('  石矛成了。矛尖锐利，棱线分明，装在木杆上沉甸甸的趁手。');
log('');
// 手动入包（脚本加速模拟）
player.inventory = player.inventory || [];
if (!player.inventory.some(i => i.type === 'stone_spear')) {
  player.inventory.push({ type: 'stone_spear', quality: 'fine', edge: '锐利', craftedAt: Date.now() });
}

// 10. 驱赶象群 → 落坑
section('第十一步：驱赶象群，落坑！');

// 回到坑边
player.x = pitSpot.x - 25;
player.y = pitSpot.y - 5;

// 象群移到坑的上坡方向（驱赶方向从北往南赶）
mammoth.x = pitSpot.x - 20;
mammoth.y = pitSpot.y - 30;
mammoth.mode = 'grazing';
fauna.save();

log('  象群从北边缓缓走来——你屏住呼吸，手心攥出了汗。');
log('');

cmd(player.id, '呐喊');

// 象群惊逃向南，可能踩中坑
log('  象群受惊了，轰隆隆向南奔去——');
log('');

// 手动触发落坑（确保戏剧性）
const pitMark = player.marks.confirmed.find(m => m.name === '猎象陷坑');
if (pitMark) {
  // 把象群移到坑边
  mammoth.x = pitMark.x + 5;
  mammoth.y = pitMark.y + 2;
  // 触发碰撞
  const cols = fauna.checkPitCollisions(mammoth, [pitMark]);
  if (cols.length) {
    const c = cols[0];
    // 强制落坑（direct）
    const victim = fauna.trapFromHerd(mammoth, {
      id: pitMark.id, x: pitMark.x, y: pitMark.y,
      ownerId: player.id, ownerName: player.name
    }, 'direct');
    // 从 marks 移除
    player.marks.confirmed = player.marks.confirmed.filter(m => m.id !== pitMark.id);
    world.savePlayer(player);

    log('  ★【轰隆巨响】');
    log('  尘土飞扬中，一声闷响——一头象直直踩塌了浮土，半个身子陷了进去！');
    log('  它嘶吼着、挣扎着，却越陷越深。其余的象群惊散开来。');
    log('');
  }
}

// 11. 象群救援 + 驱赶拉锯
section('第十二步：象群回来救援，拉锯开始');

// 过一会儿，象群回来
fauna.tick(); // 让象群检测到被困同伴
const threat = fauna.herdThreatAt(pitSpot.x, pitSpot.y, 50);
log(`  你刚想靠近坑边，就看见象群掉头回来了——`);
log(`  它们围着坑打转，鼻子卷着土往坑里填，像是要把同伴救出来。`);
log('');
log('  你试着往坑边走——');

cmd(player.id, '查看陷坑');

log('  不行，得把它们赶开——');
log('');

cmd(player.id, '呐喊');

log('  象群被喊声惊退了几步，但没走远——它们在不远处徘徊。');
log('');

// 投放滚石！
player.x = boulderSpot.x - 2;
player.y = boulderSpot.y + 2;
cmd(player.id, '投放滚石');

log('  轰隆隆——巨石顺着山坡滚下去，地面都在发颤。');
log('  象群被这声巨响彻底惊走了，往远处逃去。');
log('');

// 确认现在可以靠近了
player.x = pitSpot.x + 3;
player.y = pitSpot.y + 3;
fauna.tick(); // 象群 flee 走远一点
mammoth.x = pitSpot.x - 50;
mammoth.y = pitSpot.y - 40;

cmd(player.id, '查看陷坑');

// 12. 刺杀收尾
section('第十三步：刺杀收尾');

// 把被困个体推进到疲惫期（方便刺杀演示）
const victim = fauna.trapped.find(t => !t.dead && !t.escaped);
if (victim) {
  victim.stage = 'exhausted';
  victim.stageStartedAt = Date.now() - 8 * 3600 * 1000;
  victim.strength = 45;
  victim.health = 100;
  fauna.saveTrapped();
}

cmd(player.id, '扎肌腱');
log('  （第一矛——扎断肌腱，它挣扎得更弱了……）');
log('');

// 再扎一刀腹
if (victim) {
  victim.health = 60;
  victim.strength = 20;
  victim.stage = 'dying';
  fauna.saveTrapped();
}

cmd(player.id, '刺腹');
log('  （第二矛——深深扎进腹部，血顺着矛杆往下淌……）');
log('');

// 最后一刀腋下致命（如果还没死）
if (victim && !victim.dead) {
  victim.health = 25;
  victim.strength = 5;
  fauna.saveTrapped();
  cmd(player.id, '捅腋下');
} else {
  log('  （第二矛已经结果了它——倒也省了第三下。）');
  log('');
}

// 13. 收获
section('第十四步：收获与归途');

cmd(player.id, '背包');

log('  你摸了摸腰间的皮囊——沉甸甸的，都是猛犸肉。');
log('  这一趟下来，够族里老小吃上好几天了。');
log('');

log('');
hr();
log('');
log('  你背着满满一皮囊猛犸肉，往岩洞的方向走去。');
log('  夕阳把你的影子拉得很长。');
log('  身后的荒原上，象群的低鸣远远传来——');
log('  这是你第一次独自完成围猎。');
log('');
log('  【第一幕 · 完】');
log('');
hr();

// ====== 写入文件 ======
const outPath = path.join(__dirname, 'playthrough_dialog.txt');
fs.writeFileSync(outPath, LOG.join('\n'), 'utf-8');
console.log('对话历史已写入: ' + outPath);
console.log('共 ' + LOG.length + ' 行');
