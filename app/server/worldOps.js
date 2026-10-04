'use strict';
// worldOps.js —— 火堆 / 运维 / 托管剧本（找水 · 喝水 · 看状态 · 记资源 · 托管清单 · 今日日志 · 停手 · 起托管）
//   （自 world.js 第 3111-3315 行整段搬出；world.js 切分 · **第 6 刀**，2026-09-24）
//
// 【为什么切得动】这 8 个函数在 world.js 内**零内部调用者**——各只出现 2 次（定义 + 导出表）；
//   命令路由走 w.filterWater / w.startCraftFromHosting 这些，**对外导出面一个字段都没变**。
//   ⚠️ 段首的 igniteOrFeed 有真实内部调用者（被两处指令表引用），留在 world.js，本刀没动它。
//
// 【本刀最要紧的一个函数】startCraftFromHosting = 「托管 XXX」的入口，里面压着
//   **狩猎不可托管**那道闸（围猎/狩猎/驱赶/刺杀/呐喊/投放滚石/猎雄一律拒）。
//   _verify_hunt_not_hostable 会钉它（19 断言，含别把维护陷阱/搬运石球也一起拒了的正向对照）。
//
// 【依赖注入】本模块**不 require world**（会成环）。
//   path / life / construction / trap_repair / carcass / quant / haul 都是叶子模块（均不 require world），直接 require；
//   其余 11 件由 world.js 注入。注入点在第 3111 行：
//   readLogBody(112 fn) / CRAFTS(254 const) / state(638 const) / savePlayer(914 fn) / observe(1490 fn)
//   addFoodToBag(2885 fn) / startCraft(4162 fn) / hostAllocate(4951 fn) / stopAllocate(4963 fn)
//   —— 后三个定义在注入点**之后**，但都是函数声明（已提升）⇒ 可以注入。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const path = require('path');
const life = require('./life');
const construction = require('./construction');
const trapRepair = require('./trap_repair');
const carcass = require('./carcass');
const quant = require('./quant');
const haul = require('./haul');

/**
 * @param {object} deps  { readLogBody, CRAFTS, state, savePlayer, observe, addFoodToBag,
 *                         startCraft, hostAllocate, stopAllocate, emitItemDestroy }
 */
module.exports = function createWorldOps(deps) {
  const { readLogBody, CRAFTS, state, savePlayer, observe, addFoodToBag,
          startCraft, hostAllocate, stopAllocate, emitItemDestroy } = deps;

function filterWater(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你太累了，连蹲下来舀水都费劲，先歇歇。' };
  // 附近必须有水源（river/spring 资源点）
  const near = state.resources.find(r =>
    (r.subtype === 'river' || r.subtype === 'spring') &&
    Math.hypot(player.x - r.x, player.y - r.y) < 120);
  if (!near) return { ok: false, error: '附近没有浅水可滤——走到河道/泉眼边上再滤。' };
  addFoodToBag(player, 'spring', '洁净储备清水', 2);
  life.addFatigue(player.life, 1);
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【净水过滤】',
    lines: [ '你在浅水处用石片滤掉泥沙，沉淀一刻钟，取得两份洁净的储备清水入皮囊。' ], ...observe(playerId) };
}

/** 饮水：从 inventory 取 spring 喝 → 补 thirst */
function drinkWater(playerId) {
  const player = state.players.get(playerId);
  const item = (player.inventory || []).find(i => i.type === 'food' && i.kind === 'spring');
  if (!item) return { ok: false, error: '皮囊里没净水了——去「过滤储备清水」取两份。' };
  const eaten = life.applyFood(player.life, 'spring');
  item.portions -= 1;
  if (item.portions <= 0) {
    if (emitItemDestroy) emitItemDestroy(item);   // M02：净水喝尽移除前 → token 失效
    player.inventory.splice(player.inventory.indexOf(item), 1);
  }
  savePlayer(player);
  return { ok: true, action: 'message', message: `你拿起皮囊咕嘟灌了一口——清凉。${eaten.text}`, ...observe(playerId) };
}

/** 查询体力/饥饿/体温/伤势状态（荒原一日剧本里的"查询当前体力饥饿状态"） */
function viewLifeStatus(playerId) {
  const player = state.players.get(playerId);
  const l = player.life;
  // 【N6】分段描述的唯一出处是 `life.describeLife`（life.js「像带婴儿一样，只给感受描述，让玩家自己判断」）。
  //   本面板曾自己另写一套档位，既绕开了那套词、又把**饥饿档位写反了**——
  //   `life.hunger` 是**饱腹度**（越大越饱），旧代码 `hunger < 30 ? '饱腹'` ⇒ 饱汉被报成"饿了，该吃"。
  //   ⇒ 一律改走 describeLife，别再在 world 里自建档位。
  const d = life.describeLife(l);
  const temp = l.hypothermic ? '手脚冰凉，体温偏低' : (l.fever ? '身上发烫' : '体温如常');
  const lines = [
    `💪 疲劳：${d.fatigue}`,
    `🍖 饱腹：${d.hunger}`,
    `🥤 口干：${d.thirst}`,
    `❤️ 生命体征：${d.health}`,
    `🌡️ 体温：${temp}`,
  ];
  if (l.illness) lines.push('⚠️ 有病在身');
  if (l.sleepDrops && l.sleepDrops > 0) lines.push('💤 困意一层层压上来——再熬下去就该栽倒了');
  return { ok: true, action: 'scout', title: '【当前状态】', lines, ...observe(playerId) };
}

/** 标记果林/水源点位 → 写入 player.marks.confirmed 私人地图。 */
function markResource(playerId, raw) {
  const player = state.players.get(playerId);
  player.marks = player.marks || { confirmed: [], suspected: [], path: [] };
  const type = raw.includes('水源') ? 'water' : (raw.includes('果林') || raw.includes('野果') ? 'berry' : 'resource');
  const name = type === 'water' ? '一处浅水' : type === 'berry' ? '一片果林' : '一处资源点';
  player.marks.confirmed.push({ id: `m_${Date.now()}_${Math.random().toString(36).slice(2,6)}`, type, x: player.x, y: player.y, at: Date.now() });
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【标记完成】',
    lines: [ `你把脚下${name}默默记在心里。坐标已入私人地图，以后查「我的标记」就能回来。` ], ...observe(playerId) };
}

/** 查看托管任务列表：player.craft / player.manualCraft / 半成品工序 */
function listHostingTasks(playerId) {
  const player = state.players.get(playerId);
  const lines = [];
  if (player.craft) {
    const cfg = CRAFTS[player.craft.type];
    // 【N6】不报「已走 37%」（进度不是"世界里的量"，它替玩家判断还要等多久）；改给处境词
    const r = Math.min(1, (Date.now() - player.craft.startedAt) / player.craft.durationMs);
    lines.push(`🔨 托管中：${cfg.label}（${quant.progressWord(r)}）`);
  }
  if (player.manualCraft) {
    const cfg = CRAFTS[player.manualCraft.craftType];
    const done = player.manualCraft.doneSteps;
    // 【N6】不报「已完成 2/4 步」；改说"做到哪一步了"——信息量更大，也更像人话
    const last = done[done.length - 1];
    lines.push(last ? `✋ 分步中：${cfg.label}（做到「${last}」了）` : `✋ 分步中：${cfg.label}（还没下第一步）`);
  }
  // S5 狩猎侧离合托管（在线专属；走开即停）
  if (player.repairTask) lines.push('🧱 托管中：维护陷阱（人在跟前，一道接一道）');
  if (player.ballHaulTask) lines.push('🪨 托管中：搬运石球（人在堆边，顺手卸进去）');
  if (player.allocTask) {
    const _c = carcass.get(player.allocTask.carcassId);
    lines.push(`🥩 托管中：分肉（按说好的成数割自己那份${_c ? '' : '——那具尸首已不在了'}）`);
  }
  const inv = (player.inventory || []).filter(i => i.type && i.edge);
  if (inv.length) {
    lines.push(`📦 行囊半成品：${inv.map(i => `${i.quality === 'rough' ? '粗' : i.quality === 'fair' ? '尚' : '精'}·${i.type}`).join('、')}`);
  }
  if (!lines.length) lines.push('你手头没活在跑，干干净净。');
  lines.push('（托管按真实时辰推进；狩猎侧的活计得人在跟前，走开即停。）');
  return { ok: true, action: 'scout', title: '【托管任务列表】', lines, ...observe(playerId) };
}

/**
 * 当日劳作日志：把当天的两份日志（亲手记录 / 托管记录）按时间并成一份。
 *
 * ⚠️ 这里**曾经**写的是 `chronicle.recent(player.id, { limit: 12 })` —— 可 world.js 既没 require
 *    chronicle，chronicle 模块也**根本没有 `recent()`**。也就是说「当日日志」「查看日志」
 *    这两条从接线那天起一敲就抛 ReferenceError（托盘在 `commands/hosting.js` 里挂了好几个版本，
 *    没有验证器驱动过它，因此一直没人发现）。
 *    日志**本来就在**（`appendLog` 落的那两份 txt，格式就是 `[HH:MM:SS] 文本`），只是没人去读。
 *    ⇒ 直接按时间合并两份文件即可，不必再引一个不存在的接口。
 */
function todayLog(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  const rows = [];
  for (const channel of ['online', 'offline']) {
    for (const line of readLogBody(playerId, channel).split('\n')) {
      const m = /^\[(\d{2}:\d{2}:\d{2})\]\s*(.*)$/.exec(line.trim());
      if (m) rows.push({ t: m[1], text: m[2] });
    }
  }
  if (!rows.length) {
    return { ok: true, action: 'scout', title: '【当日日志】',
      lines: [ '今天没记下什么，可能是太闲，也可能是还没怎么动。' ], ...observe(playerId) };
  }
  rows.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const shown = rows.slice(-40).map(r => `· ${r.t}  ${r.text}`);
  return { ok: true, action: 'scout', title: '【当日劳作日志】', lines: shown, ...observe(playerId) };
}

/** 停止当前劳作：清 craft / manualCraft / moving task / 狩猎侧离合托管 */
function stopCurrentWork(playerId) {
  const player = state.players.get(playerId);
  const stopped = [];
  if (player.craft) { stopped.push(`托管打制${CRAFTS[player.craft.type].label}`); player.craft = null; }
  if (player.manualCraft) { stopped.push(`分步${CRAFTS[player.manualCraft.craftType].label}（进度丢弃）`); player.manualCraft = null; }
  if (player.task && player.task.status === 'moving') { stopped.push('正在赶路'); player.task = null; }
  // S5 狩猎侧离合托管（在线专属）：一并可停
  if (trapRepair.stopRepairHosting(player)) stopped.push('托管维护陷阱');
  if (haul.stopHaul(player)) stopped.push('托管搬运石球');
  if (stopAllocate(player)) stopped.push('托管分肉');
  savePlayer(player);
  if (!stopped.length) return { ok: true, action: 'scout', title: '【无事可停】',
    lines: [ '你手头正闲着，没有活在跑。' ], ...observe(playerId) };
  return { ok: true, action: 'scout', title: '【已停止】',
    lines: [ `停下了：${stopped.join('、')}。（已消耗的体力不返还，已完成的工序进度保留。）` ], ...observe(playerId) };
}

/** "托管 xxx" 语法：先过**狩猎闸**，再认狩猎侧三件（离合项），再落施工 / 打制 */
function startCraftFromHosting(playerId, raw) {
  const hint = raw.replace(/^托管\s*/, '').trim();
  const player = state.players.get(playerId);

  // —— ⛔ 狩猎闸（S5 · §3.8 第 2 条）：**狩猎本身永不托管** ——
  //   托管服务狩猎的**准备与善后**，唯独替不了"这一仗"。所以这里一律拒，且把话说明白。
  //   （注意：`滚石` 不在此列——那是 construction 的"察坡备滚石"，属可托管施工。）
  if (/狩猎|围猎|驱赶|赶象|驱熊|赶熊|赶洞熊|呐喊|吼叫|吓兽|刺杀|刺|扎|捅|投放|放滚石|猎雄|猎公象|正面捕猎|拦象|围困|落坑|堵截/.test(hint)) {
    return { ok: false, error: '狩猎没法托管——那是要你亲自到场、自己下手的活。' +
      '托管能替你打料、修坑、搬石球、分肉，唯独替不了这一仗。' };
  }

  // —— 狩猎侧三件（**离合项**：在线专属，见 permit.CLUTCH）——
  if (/维护陷阱|修坑|修整坑壁|复坑/.test(hint)) {
    const r = trapRepair.hostRepair(player);
    if (!r.ok) return { ok: false, error: r.error };
    savePlayer(player);
    return { ok: true, action: 'scout', title: r.title || '【托管】', lines: r.lines, ...observe(playerId) };
  }
  if (/搬运石球|搬石球|搬石就位/.test(hint)) {
    const r = haul.hostHaul(player);
    if (!r.ok) return { ok: false, error: r.error };
    savePlayer(player);
    return { ok: true, action: 'scout', title: '【托管 · 搬运石球】', lines: r.lines, ...observe(playerId) };
  }
  if (/分肉|战利品|按分配/.test(hint)) {
    const r = hostAllocate(player);
    if (!r.ok) return { ok: false, error: r.error };
    savePlayer(player);
    return { ok: true, action: 'scout', title: '【托管 · 分肉】', lines: r.lines, ...observe(playerId) };
  }

  // —— 施工：`托管 建陷阱`（★ S5 修复：此前被本函数抢先吞掉 ⇒ 只会回"我不懂"，construction 的 hostHandler 永远到不了）——
  if (/建陷阱|陷阱施工|施工/.test(hint)) {
    if (!player.building) return { ok: false, error: '你还没定下要建什么——先选好址、起了头再说。' };
    const r = construction.hostBuilding(player);
    if (!r.ok) return { ok: false, error: r.error };
    savePlayer(player);
    return { ok: true, action: 'scout', title: r.title || '【托管】', lines: r.lines, ...observe(playerId) };
  }

  // —— 打制（原有）——
  // 关键字映射
  const MAP = {
    '石器': 'stone_flake', '石片': 'stone_flake', '石斧': 'stone_axe', '石矛': 'stone_spear',
    '石球': 'stone_ball', '长木杆': 'wood_handle', '树皮纤维': 'bark_fiber', '皮绳': null,
    '肉干': 'dried_meat', '拖架': 'travois', '雪橇': 'travois'
  };
  let type = null;
  for (const [k, v] of Object.entries(MAP)) {
    if (hint.includes(k)) { type = v; break; }
  }
  if (!type) {
    return { ok: false, error: `「托管 ${hint}」我不懂——想托管什么？敲「查询可用指令」看完整列表。` };
  }
  // 特殊："晾晒兽皮" → 鞣制（轻量提示，暂不对应具体 CRAFT）
  if (hint.includes('兽皮') || hint.includes('晾晒')) {
    return { ok: true, action: 'scout', title: '【兽皮晾晒托管】',
      lines: [ '你把生皮挂在岩洞通风处，让它慢慢晾干。真实时辰里，鞣制得花上大半天工夫。',
        '（兽皮鞣制分步指令将在下一版本上线；当前阶段可托管"半成品工序"续跑。）' ], ...observe(playerId) };
  }
  return startCraft(playerId, type);
}
  return {
    filterWater, drinkWater, viewLifeStatus, markResource,
    listHostingTasks, todayLog, stopCurrentWork, startCraftFromHosting
  };
};
