// caretaker.js - 离线角色托管（玩家下线，角色不下线）
//
// 规则（依用户定案 + docs/03-场景与托管/岩洞庇护区场景规范、野外场景托管规范）：
//   1. 玩家下线，角色留在共享世界继续真实生活（其他玩家仍可见其踪迹，兽群同样会被人惊动）
//   2. 留有托管任务 → 优先执行任务（由 world.tickTasks 推进，途中发现自动绕行）
//   3. 任务结束 / 无任务 → 自动归洞（4km/h 真实步速，1:1 真实时间）
//   4. 洞内休息：inShelter=true（疲劳恢复 x3、体温恒定、消耗减半，由 life.tickLife 处理）
//   5. 渴了/饿了 → 出洞前往"自己记录过的"泉眼/浆果丛补给，再回洞；没有记录过 → 忍着
//      （**是否致死由 config.hosting.policy 决定**：sustain 为默认，粮尽即真死；只有 protect 才"绝不致死"）
//   6. 全程写入 life.log（育婴日志），上线时由回归简报自动回放"洞穴生存日记"
//
// 职责边界：本模块只做"决策 + 移动"；吃喝动作由 world 注入（复用资源状态机与持久化），
// 避免循环依赖与重复实现。托管保证角色不死（v1 约束：非致死）。
//
// ============================================================================
// 【BE-5 · 托管期决策与在线 neuron 的关系：有意降级，不追求逐条对齐】
// ============================================================================
// 一句话：**在线角色的"念头"由 neuron 驱动；离线托管的"念头"由本模块自己判。**
// 两者共用同一套需求（life.thirst / hunger / fatigue）与同一个物理世界，
// 但**决策器是两套**。这是设计上的有意分家，不是漏接线的 bug，请勿"顺手对齐"。
//
// 【先纠正一个常见误解】托管期**并没有**完全绕过 neuron——
//   · neuron/index.js:401 `defaultPlayerSignals` 对离线角色照样喂 `HOSTED = 100`；
//   · neuron/index.js:240 `ensurePlayerCareNeurons` 对**所有**未死角色注册照料神经元
//     （不看 online），所以 `water_seeker` / `food_gather` 在托管期**照样积分、照样 firing**；
//   · 只是它们的轴突被 `neuron/constraints.js` 显式降级为**只出叙事、不出动作**
//     （`WATER_SEEK_GO` / `FOOD_GATHER_GO` 返回 `action: null`），
//     并在 constraints.js:219 留了一句"找水是移动指令，由 caretaker 在后续 tick 里接管"。
//   ⇒ 也就是说：**托管期"想不想喝水"的念头确实来自 neuron，但"去不去、走到哪"由本模块决定。**
//     两者是"同一个念头的两截"，不是"有/无念头"的分叉。
//
// 【降级边界：以下四条是刻意的，不是待办】
//   ① **触发判据不同（最主要的一处）。**
//      neuron 侧是连续积分 + 门控 + 衰减 + 冷却：`water_seeker` 门控 `THIRST ≥ 1`
//      （dendrite 已翻正成"需求度"= 100 − 润泽度，见 dendrites.js:194-198）、
//      阈值 70、decay 0.004、cooldown 10min、minInterval 15min；
//      本模块是**固定标量 + 固定巡检**：`life.thirst < THIRST_TRIGGER`（见下方常量），
//      且只在洞内每 CHECK_INTERVAL_MS 巡检一次。
//      ⇒ 两者本就不可能"同一时刻想到同一件事"，阈值口径也没有对齐的义务。
//   ② **目标池不同，且这一条是原则性的、绝不能对齐。**
//      neuron 侧 `getPlayerSignals`（worldTick.js:465-472）遍历 `state.resources`
//      全局算最近泉眼/浆果——**那是上帝视角**；
//      本模块 `pickTarget` 只从 `player.marks.confirmed / suspected` 里挑
//      ——**那是角色自己记录过的知识**。
//      ⇒ 若改成消费 neuron 的目标信号，等于让离线角色"记起"它从没记过的地方，
//        直接踩 AGENTS 铁律 8 第一类（真实但不被认知）与《需求-响应回路补全》
//        的认知边界。**这条差异是保护，不是缺陷。**
//   ③ **远足能力（§4.9 兜底边界）只在本模块里。**
//      `MAX_SEEK_NO_RATIONS_PX` / `MAX_SEEK_WITH_RATIONS_PX` 表达的是
//      "没有肉干只敢去近旁、有肉干才敢远足"——这是**移动能力约束**（消耗品 + 距离），
//      不是**念头**。neuron 的 `food_gather` 只管"饿不饿、附近有没有果"，
//      它不知道也不该知道背包里有没有肉干。⇒ 这一截留在移动侧是分工，不是重复实现。
//   ④ **睡眠/归洞在 neuron 侧只有旁证，没有接管。**
//      `player_sleep` 会为托管角色 firing（权重含 `HOSTED`），但本模块的
//      `resting` / `returning` 是**无条件兜底**：上线即离洞、任务毕即归洞、归洞即休息，
//      不看睡眠度、不看阈值。这是 v1"托管保证角色不死"约束的兜底实现，
//      刻意做成无门槛——在线期"有人看着，允许试错"的那套门控在托管期不适用。
//
// 【还有两处刻意的口径差异，一并记在此处免得以后被当 bug 报】
//   · **只吃无毒浆果**：`caretakerEat`（worldHostingTick.js:50）明确不碰毒果，
//     而 neuron 的 `food_gather` 只看 `BERRY_NEARBY`（300px 内有果），不辨毒。
//     托管期不做"辨食"这道认知判断（铁律 8 第一类：没有这个知识就没有这个行为）。
//   · **`EAT_UNTIL`（下方）是死常量**：真正的"吃到七成饱"判定在
//     `worldHostingTick.js` 的 `caretakerEat`（`while hunger < 70`）里，
//     且那里的 70 是**就地和玩家采集共用的口径**、不读本模块常量。
//     保留此常量仅为口径可查；**不要**以为改它能改变托管进食行为。
//
// 【为什么选"文档化降级"而不是"让 caretaker 消费 neuron tick"】
//   路径 A（对齐）要把上面 ① 的判据换成积分制、② 的目标池换成上帝视角——
//   而 ② 一旦换上就是**功能回退**（破坏认知边界），① 一旦换上就是**行为改写**
//   （托管期补给节奏、饿死概率、回归简报回放内容全变）。 caretaker 是线上稳定逻辑，
//   收益（口径统一）远小于风险（认知边界破坏 + 托管行为漂移）。故按项目一贯口径：
//   **降级是结论，把边界写清楚就是交付。**
//
// 【将来若真要对齐（作者拍板后）】四步，顺序不能颠倒：
//   ① 先由作者拍板"托管期是否允许知道没记过的水源"（认知边界问题，代码层无权自决）；
//   ② 由 neuron 侧**新增**一个"只喂已记录目标"的信号口径（不要改 getPlayerSignals 的全局口径，
//      它同时服务在线玩家与生态族）；
//   ③ caretaker 只**旁路消费**该信号做优先级排序，`moveToward` / `pickTarget` 的移动与
//      远足边界保持不动（移动永远归移动）；
//   ④ 跑 `_verify/_verify_neuron_registered.js`（dormant ≤ 20% 哨兵）与
//      `_verify/_verify_hosting_policy.js`（政策档位），确认台账与行为都还绿。
// ============================================================================
// 【兜底 · 防"无声饿死/渴死"：认知边界内的主动求生】
// ============================================================================
// 【为什么要加】`sustain` 是默认档，但它**不等于不死**：致死门禁在 `life.js:543`
//   只对 `protect` 放行，`sustain` 下 `hunger<10 → starvation` / `thirst<10 → dehydration`
//   照常生效（`life.js:757-758`）。而旧实现在 `pickTarget` 挑不到已知目标时，
//   只记**一次** warning 就不管了 ⇒ 族人可能真的无声死在洞里，回归简报里还好看。
//
// 【解法：把"忍着"从"被动等死"改成"主动求生"，但一分认知边界都不放宽】
//   ① **目标池仍然只来自 `player.marks`**——绝不读全局 `state.resources` 去找最近的
//      水/果（那是上帝视角，铁律 8 第一类：真实但不被认知）。
//      兜底只让角色在**它自己记过的地方近旁**再低头找找，不是让它去记过以外的地方。
//      ⇒ 上面【BE-5】§② 的"这条差异是保护"依然成立，**勿动**。
//   ② 挑不到已知目标 ⇒ 先在**记忆坐标的近旁**小范围游走搜寻（`SCOUT_*` 三个上限：
//      徘徊半径 / 落脚点数 / 总里程，**不许无限游荡**），每到一个点重跑一次 `pickTarget`。
//   ③ **这条兜底确实救得回来**，不是安慰：远足上限（`MAX_SEEK_*`）是按**角色当前坐标**
//      算的——同一个泉眼，站在洞里够不着（超限），往外挪几十步就够得着了。
//      顺带兜住"记错半步""浆果刚好熟透""泉水重新涌出"这三类失效。
//   ④ 渴/饿压到 `DESPERATE_TRIGGER` 极值 ⇒ 立刻收手**归洞熬着**：`inShelter` 减缓消耗、
//      体温恒定，把死亡窗口尽量拉长。⛔ **本模块不碰 `life.js` 的致死判定**——
//      生死仍归 life 那侧判；本模块只负责"决策 + 移动"（见文件头职责边界）。
//   ⑤ 告警**分级 + 节流**（`WARN_REPEAT_MS` / `WARN_TEXT` 三档）：首次 warning，
//      持续恶化按节奏再记 ⇒ 回归简报看得出"族人快撑不住了"的递进，而不是每分钟刷屏。
// ============================================================================

const explore = require('./explore');
const life = require('./life');

// 岩洞系统（多洞版）：CAVE_CENTER/CAVE_AREA 是旧单洞口径保留给 exports 兼容
let SHELTERS = []; // 由 world 在 loadMap 后注入所有完整洞
// 向后兼容导出变量：setCave / setShelters 会覆写它们
let CAVE_CENTER = { x: 1165, y: 1315 }; // 主洞中心（南境主洞 (1100+65, 1240+75)）
let CAVE_AREA = { x: 1100, y: 1240, width: 130, height: 150 };

// 真实步速：4km/h = 1.111 m/s ÷ 5(px/m) ≈ 0.222 px/s
const PX_PER_SEC = explore.WALK_SPEED_MPS / explore.PX_PER_METER;

// §4.9 兜底生存能力边界："没有远足能力（没有肉干）则可能会饿死"
const MAX_SEEK_NO_RATIONS_PX = 300;   // 没肉干只敢去 ≤150m（≈5min 单程）——近旁
const MAX_SEEK_WITH_RATIONS_PX = 600; // 有肉干敢去 ≤300m（≈10min 单程）——远足
const MEAT_KIND_RATIONS = new Set(['dried_meat', 'half_dried']);   // 能当远足口粮的（鲜肉不耐放，不算）

// 补给触发阈值（预留足够往返余量）与吃到饱的停止线
// ⚠️ 口径说明（BE-5）：这三个阈值是**本模块自有的固定标量**，与 neuron/schemes.js 里
//   `water_seeker`/`food_gather` 的"积分 + 衰减 + 冷却"判据**刻意不同口径**。
//   离线角色的念头确实会由 neuron 积分出来（离线也喂 HOSTED=100、也照常 firing），
//   但"去不去"由这里定 ⇒ 不要拿 schemes 的阈值来"校准"这几个常量，反之亦然。
//   详见文件头部【BE-5 · 有意降级】§①。
const THIRST_TRIGGER = 35;
const HUNGER_TRIGGER = 35;
const EAT_UNTIL = 70;          // ⚠️ 死常量：实际进食判定在 worldHostingTick.caretakerEat（和到 70）
const CHECK_INTERVAL_MS = 60 * 1000;   // 洞内阈值检查频率（1 分钟）

// ---------------------------------------------------------------------------
// 【兜底 · 记忆范围搜寻】挑不到已记录目标时的"主动求生"参数（详见文件头兜底块）
// ---------------------------------------------------------------------------
// 徘徊半径：记忆坐标近旁转悠的圈大小。刻意很小——只在"去过的地方"附近兜，
//   绝不越界到"没去过的地方"（那会踩铁律 8）。
const SCOUT_RADIUS_PX = 60;
// 单次搜寻最多踩几个"记忆落脚点"。有上限 ⇒ 不许无限游荡。
const SCOUT_MAX_STOPS = 3;
// 单次搜寻的总步行预算（px）。约等于 4~5 分钟真实步速，够在记忆近旁兜一圈。
const SCOUT_MAX_TRAVEL_PX = 260;
// 极值线：渴/饿低于此值 ⇒ 腿已经软了，不许再出门搜，立刻归洞熬着（把消耗压到最低）。
const DESPERATE_TRIGGER = 15;
// 落脚点偏移的方位序列（弧度）。刻意**固定**而非随机：同一条托管轨迹可复现、可回归。
const SCOUT_SPREAD = [0, 2.1, 4.2];
// 告警节流：两次"忍着"告警之间的最小间隔（ms）。洞内每分钟查一次，不节流就是每分钟刷屏。
const WARN_REPEAT_MS = 30 * 60 * 1000;
// 分级告警文案（三档，按 c.warnLevel 递进；⛔ 全是汉字，禁阿拉伯数字——铁律 1）
const WARN_TEXT = [
  '族群记忆里翻不出能去的水源或食物，族人只得出洞在自己记过的地方附近低头找。',
  '一趟趟在记忆里来回找不着水源，族人的脚步开始发虚。',
  '族人的嘴唇干裂、脚下打晃——记忆里能去的地方都快走遍了，还是没水。',
];

function inCave(x, y) {
  for (const sh of SHELTERS) {
    if (sh.halfBuilt) continue;
    if (x >= sh.x && x <= sh.x + sh.width &&
        y >= sh.y && y <= sh.y + sh.height) return true;
  }
  return false;
}

// 玩家到最近完整洞的中心点
function nearestCaveCenter(px, py) {
  let best = null, bestDist = Infinity;
  for (const sh of SHELTERS) {
    if (sh.halfBuilt) continue;
    const cx = sh.x + sh.width / 2;
    const cy = sh.y + sh.height / 2;
    const d = Math.hypot(cx - px, cy - py);
    if (d < bestDist) { bestDist = d; best = { x: cx, y: cy }; }
  }
  // 兜底（无洞时返回原硬编码坐标，避免归向 0,0）
  return best || { x: 395, y: 415 };
}

// 由 world 在加载地图后注入所有完整洞（多洞数据源）
function setShelters(shelters) {
  SHELTERS = (shelters || []).filter(s => !s.halfBuilt);
  // 向后兼容：取主洞给 CAVE_CENTER / CAVE_AREA 导出
  const primary = SHELTERS.find(s => s.isPrimary) || SHELTERS[0];
  if (primary) {
    CAVE_CENTER.x = primary.x + primary.width / 2;
    CAVE_CENTER.y = primary.y + primary.height / 2;
    CAVE_AREA.x = primary.x;
    CAVE_AREA.y = primary.y;
    CAVE_AREA.width = primary.width;
    CAVE_AREA.height = primary.height;
  }
}
// setCave 保留旧签名：传入单个洞矩形（兼容旧调用）
function setCave(area) {
  if (!area) return;
  // 如果 SHELTERS 还没初始化，就用这一个
  if (SHELTERS.length === 0) {
    SHELTERS = [{
      x: area.x, y: area.y, width: area.width, height: area.height,
      halfBuilt: false, isPrimary: true
    }];
  }
  CAVE_CENTER.x = area.x + area.width / 2;
  CAVE_CENTER.y = area.y + area.height / 2;
  CAVE_AREA.x = area.x;
  CAVE_AREA.y = area.y;
  CAVE_AREA.width = area.width;
  CAVE_AREA.height = area.height;
}

function log(player, type, desc) {
  life.recordLifeEvent(player.life, type, desc);
}

/**
 * 启动 / 重启托管（下线或服务重启后调用）
 * 优先级：执行遗留任务 > 归洞 > 洞内休息
 */
function start(player) {
  player.caretaker = {
    mode: player.task ? 'finish_task'
        : (inCave(player.x, player.y) ? 'resting' : 'returning'),
    seekType: null,     // 'water' | 'food'
    targetId: null,
    lastCheck: 0,
    warned: false,
    // —— 兜底字段（详见文件头【兜底 · 主动求生】块）——
    warnLevel: 0,       // 已记到第几档"忍着"告警（分级递进用）
    lastWarnAt: 0,      // 上次告警的真实时刻（节流用）
    scout: null,        // 记忆范围搜寻的进行中状态
    scoutTravelPx: 0    // 本次搜寻已走的步数（预算用）
  };
  log(player, 'event', modeText(player.caretaker.mode));
  return player.caretaker;
}

function modeText(mode) {
  switch (mode) {
    case 'finish_task': return '族人闭眼睡去，手上的活计还在继续……';
    case 'returning':   return '族人闭眼睡去，凭着刻在心里的方位，独自往岩洞走。';
    case 'resting':     return '族人回到岩洞，蜷进火塘边休息。';
    case 'seek':        return '族人动身寻找补给。';
    case 'scout':       return '族人在记忆里来回摸索。';
    default:            return '族人开始独自生活。';
  }
}

/**
 * 从经验地图中挑选补给目标
 * 水 → 最近的泉眼；食物 → 最近的"成熟且有余量"的浆果
 * §4.9 边界：没肉干 → 只从 confirmed 挑 + 近旁（≤300px）；有肉干 → confirmed+suspected + 允许远足（≤600px）
 * 没有合格目标 → 返回 null（忍着，非致死）
 *
 * 【BE-5 · 认知边界，勿动】候选池**只**来自 `player.marks`（角色自己记录过的知识），
 *   刻意**不**复用 neuron 侧 `getPlayerSignals`（worldTick.js:465-472）那套全局
 *   `state.resources` 最近距离——那是上帝视角。若改吃 neuron 的目标信号，
 *   离线角色会"记起"从没记过的地方，直接踩铁律 8 第一类（真实但不被认知）。
 *   同理这里不辨**毒**果（托管期不做"辨食"这道认知判断，毒果由 caretakerEat 兜底过滤）。
 *   详见文件头部【BE-5 · 有意降级】§②。
 */
function pickTarget(player, ctx, type, opts = {}) {
  const hasRations = opts.hasRations || false;
  const maxDist = hasRations ? MAX_SEEK_WITH_RATIONS_PX : MAX_SEEK_NO_RATIONS_PX;
  // 候选池：先 confirmed，再（若有肉干）suspected
  const candidates = [...(player.marks.confirmed || [])];
  if (hasRations) {
    candidates.push(...(player.marks.suspected || []));
  }

  let best = null, bestD = Infinity;
  for (const m of candidates) {
    const res = ctx.resources.find(r => r.id === m.id);
    if (!res) continue;
    if (type === 'water' && res.subtype !== 'spring') continue;
    if (type === 'food') {
      if (res.subtype !== 'berry') continue;
      if (!res.lifeCycle || res.lifeCycle.state !== 'ripe' || res.stock <= 0) continue;
    }
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d > maxDist) continue;
    if (d < bestD) { bestD = d; best = res; }
  }
  return best;
}

/**
 * 列出"记忆里的落脚点"——**只来自 `player.marks`**，即角色自己记录过的坐标。
 *
 * 【兜底 · 认知边界，勿动】这里刻意**不**遍历 `ctx.resources` 找"最近的水"，
 *   也不看 `state.resources` 全局最近点——那是上帝视角（铁律 8 第一类）。
 *   本函数只把**它自己记过的坐标**列出来供下游"在其近旁兜一兜"。
 *   ⚠️ 与 `pickTarget` 的差别：那条要"资源此刻仍合格"，这条只问"我去过这里"。
 *      两者叠加 = "我去过的地方附近，此刻是否恰好有能用的水/果"。
 *
 * @param {object} player
 * @param {number} maxDist  离角色多远算"还回得来"（复用 seek 的远足上限口径）
 * @returns {Array<{x:number,y:number,id:string,name:string}>} 由近及远
 */
function memoryStops(player, maxDist) {
  const marks = [
    ...(player.marks.confirmed || []),
    ...(player.marks.suspected || [])
  ];
  const out = [];
  for (const m of marks) {
    if (!m || typeof m.x !== 'number' || typeof m.y !== 'number') continue;
    // 远到回不来的记忆点不去（去了就是送死，不是求生）
    if (explore.distancePx(player.x, player.y, m.x, m.y) > maxDist) continue;
    out.push({ x: m.x, y: m.y, id: m.id, name: m.name || '' });
  }
  out.sort((a, b) =>
    explore.distancePx(player.x, player.y, a.x, a.y) -
    explore.distancePx(player.x, player.y, b.x, b.y));
  return out;
}

/**
 * 启动一次"记忆范围搜寻"（兜底第一步）。
 * 目标：在**记忆坐标的近旁**（`SCOUT_RADIUS_PX` 圈里）挑一个落脚点走过去，
 *      到了就地重跑 `pickTarget`——位置一变，原来超限的目标可能就够得着了。
 *
 * 【为什么这样救得回来】`MAX_SEEK_*` 是按**当前坐标**算的：同一个泉眼，
 *   站在洞里判定为"太远"而挑不到，往外挪几十步再判就合格了。
 *   这不是"放宽认知边界"，是"在自己的认知范围内多试几个位置"。
 *
 * @returns {boolean} 是否成功启动（false = 记忆里连一个够得着的落脚点都没有）
 */
function startScout(player, type, opts = {}) {
  const hasRations = opts.hasRations || false;
  const maxDist = hasRations ? MAX_SEEK_WITH_RATIONS_PX : MAX_SEEK_NO_RATIONS_PX;
  const stops = memoryStops(player, maxDist).slice(0, SCOUT_MAX_STOPS);
  if (!stops.length) return false;
  const c = player.caretaker;
  c.mode = 'scout';
  c.seekType = type;
  c.targetId = null;
  const p0 = scoutPoint(stops[0], 0);
  c.scout = {
    stops, leg: 0,
    legLen: Math.hypot(p0.x - player.x, p0.y - player.y),
    x: p0.x, y: p0.y
  };
  c.scoutTravelPx = 0;
  return true;
}

/** 第 n 个记忆落脚点的实际坐标 = 记忆坐标 + 一个固定的小偏移（刻意 < SCOUT_RADIUS_PX）。
 *  固定偏移而非随机 ⇒ 同一条托管轨迹可复现、可回归；按序号错开 ⇒ 几个点彼此岔开，
 *  像"在这一片摸索"，而不是在一个点上原地打转。 */
function scoutPoint(stop, n) {
  const r = SCOUT_RADIUS_PX * (0.6 + 0.4 * (n % SCOUT_SPREAD.length));
  const dir = SCOUT_SPREAD[n % SCOUT_SPREAD.length];
  return { x: stop.x + Math.cos(dir) * r, y: stop.y + Math.sin(dir) * r };
}

/**
 * 推进"记忆范围搜寻"的一步。
 * 到达落脚点 → 就地重跑 `pickTarget`（可能捡回"记忆里那点资源"）；
 * 捡不到 → 换下一个记忆落脚点；步数用尽 / 步行预算用尽 / 状态极差 → 归洞熬着。
 *
 * 【上限怎么保证不无限游荡】两道闸：
 *   ① `SCOUT_MAX_STOPS` 落脚点个数——**每一段都必定走完**（走到落点才算一段），
 *      所以不会出现"预算在半路掐断、哪也没去成"的空走；
 *   ② `SCOUT_MAX_TRAVEL_PX` 总步行预算——**在换下一个落点之前**判，
 *      超了就收手回洞。刻意不在半路掐：那样只会白走一趟再原路回来。
 *   单段本身也有界（落点必在 `MAX_SEEK_*` 之内），故总行程天然有上界。
 *
 * @returns {boolean} true = 本 tick 已处理完（调用方不必再往下走）
 */
function stepScout(player, ctx, opts, moveToward) {
  const c = player.caretaker;
  const s = c.scout;
  const needType = c.seekType;

  // 状态极差 ⇒ 腿软了还出门是白送命。收手，回洞把消耗压到最低（inShelter 减缓 + 体温恒定）。
  if (player.life.thirst < DESPERATE_TRIGGER || player.life.hunger < DESPERATE_TRIGGER) {
    endScout(player, WARN_TEXT.length);
    return true;
  }

  if (moveToward(s.x, s.y)) {
    // 到了落脚点：就地重判——位置变了，原来超限的目标可能就合格了
    c.scoutTravelPx = (c.scoutTravelPx || 0) + s.legLen;
    const t = pickTarget(player, ctx, needType, opts);
    if (t) {
      c.mode = 'seek'; c.seekType = needType; c.targetId = t.id;
      c.warned = false; c.warnLevel = 0; c.scout = null; c.scoutTravelPx = 0;
      log(player, 'event', `在记忆里摸到了「${t.name}」，族人顾不得多想，先取了再说。`);
      return true;
    }
    // 这个点没有 → 看预算还够不够再走一段
    if (c.scoutTravelPx > SCOUT_MAX_TRAVEL_PX) {
      endScout(player, 2);
      return true;
    }
    s.leg++;
    if (s.leg < s.stops.length) {
      const p = scoutPoint(s.stops[s.leg], s.leg);
      s.legLen = Math.hypot(p.x - player.x, p.y - player.y);
      Object.assign(s, p);
      return false;
    }
    // 记忆里的落脚点都走遍了 → 回洞熬着（洞内消耗最低，把死亡窗口拉长）
    endScout(player, 2);
    return true;
  }
  return false;
}

/**
 * 【兜底 · 分级告警】把"忍着"从一次性 log 变成有节奏的递进告警。
 *
 * 为什么要分级：旧实现 `!c.warned` 一次性就再也不响 ⇒ 回归简报里只有一条平铺的
 *   "只能忍着"，看不出"从饿到快饿死"的恶化过程。加了 `warnLevel` 后按 `WARN_REPEAT_MS`
 *   逐档升，让简报读得出"族人快撑不住了"。
 * 为什么要节流：**只看 `lastWarnAt` 的时间差**、不看 `c.warned`。
 *   洞内每 `CHECK_INTERVAL_MS` 查一次，且归洞会清 `warned`——若拿 `warned` 当闸门，
 *   每"出洞搜一趟→回洞"就重置一次，等于每 20 分钟刷一条。改用纯时间闸门后，
 *   无论来回几趟，`WARN_REPEAT_MS` 内最多一条。
 *
 * @param {object} player
 * @param {object} c       player.caretaker
 * @param {number} [now]   可注入，便于测试
 * @param {number} [toLevel] 指定升到第几档（不传则逐档 +1）
 */
function escalateWarn(player, c, now = Date.now(), toLevel = null) {
  if (c.warned && now - (c.lastWarnAt || 0) < WARN_REPEAT_MS) return false;
  c.warned = true;
  c.lastWarnAt = now;
  c.warnLevel = toLevel != null
    ? toLevel
    : Math.min((c.warnLevel || 0) + 1, WARN_TEXT.length);
  log(player, 'warning', WARN_TEXT[c.warnLevel - 1]);
  return true;
}

/**
 * 结束搜寻、回洞熬着（`returning` → 洞内 `inShelter` 减缓消耗 + 体温恒定）。
 * ⛔ **不改生死判定**——这里只把"在外消耗"换成"在洞消耗"，把窗口尽量拉长。
 * @param {number} toLevel 告警升到第几档（走同一道时间闸门，不额外刷屏）
 */
function endScout(player, toLevel) {
  const c = player.caretaker;
  c.mode = 'returning';
  c.scout = null;
  c.scoutTravelPx = 0;
  c.lastCheck = 0;
  escalateWarn(player, c, Date.now(), toLevel);
}

/**
 * 推进一个离线角色（world 每 5 秒调用一次；dtMs 可加大步长用于测试快进）
 * @param {object} player 离线角色（online=false）
 * @param {number} dtMs   距上次推进的真实毫秒
 * @param {object} ctx    world 注入：{ resources, drinkAt(playerId,resId), eatAt(playerId,resId) }
 */
function step(player, dtMs, ctx) {
  const c = player.caretaker;
  if (!c) { start(player); return; }
  if (player.life.dead) { c.mode = 'gone'; return; } // 已长眠，不再行动
  if (c.mode === 'finish_task') return; // 遗留任务由 world.tickTasks 推进

  const stepPx = PX_PER_SEC * dtMs / 1000;

  // 真实步速移动；露天时体温跟随区域、累积疲劳（速率与在线托管一致）
  const moveToward = (tx, ty) => {
    player.life.inShelter = false;
    life.addFatigue(player.life, 0.05 * (dtMs / 5000));
    life.updateTemperature(player.life, player.y);
    const dx = tx - player.x, dy = ty - player.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= Math.max(stepPx, 2)) { player.x = tx; player.y = ty; return true; }
    player.x += dx / d * stepPx;
    player.y += dy / d * stepPx;
    return false;
  };

  // ===== 洞内休息：每分钟检查渴/饿 =====
  // 【BE-5】刻意**无门槛**：不看 neuron `player_sleep` 的睡眠度/阈值就休息。
  //   托管休息是 v1"保证角色不死"的兜底，不是"睡够了才睡"的生理模拟。
  if (c.mode === 'resting') {
    player.life.inShelter = true;
    c.lastCheck += dtMs;
    if (c.lastCheck < CHECK_INTERVAL_MS) return;
    c.lastCheck = 0;
    // §4.9：有肉干 = 远足能力（敢走更远 + 敢去 suspected 的目标）
    const inv = player.inventory || [];
    const hasRations = inv.some(i => i && i.type === 'food' && MEAT_KIND_RATIONS.has(i.kind) && (i.portions || 0) > 0);
    if (player.life.thirst < THIRST_TRIGGER) {
      const t = pickTarget(player, ctx, 'water', { hasRations });
      if (t) {
        c.mode = 'seek'; c.seekType = 'water'; c.targetId = t.id; c.warned = false; c.warnLevel = 0;
        log(player, 'event', `渴意难忍${hasRations ? '，腰间挂着肉干敢走远' : ''}，独自出洞，前往${hasRations && (player.marks.suspected || []).some(m => m.id === t.id) ? '传闻中的' : '记忆中的'}「${t.name}」饮水。`);
        return;
      }
    }
    if (player.life.hunger < HUNGER_TRIGGER) {
      const t = pickTarget(player, ctx, 'food', { hasRations });
      if (t) {
        c.mode = 'seek'; c.seekType = 'food'; c.targetId = t.id; c.warned = false; c.warnLevel = 0;
        log(player, 'event', `饥肠辘辘${hasRations ? '，腰间挂着肉干敢走远' : ''}，独自出洞，前往${hasRations && (player.marks.suspected || []).some(m => m.id === t.id) ? '传闻中的' : '记忆中的'}「${t.name}」采食。`);
        return;
      }
    }

    // ======================================================================
    // 【兜底 · 主动求生】上面两条都没挑到 ⇒ 不再"记一次 warning 就不管了"
    //   行为序列（认知边界**不放宽**：全程只在 player.marks 里打转）：
    //     ① 先分级记一次"忍着"告警（首档；此后按 WARN_REPEAT_MS 节流递进）；
    //     ② 再出洞去"自己记过的坐标近旁"小范围游走搜寻（startScout）；
    //        —— 到了就地重判，可能捡回记忆里那点资源（位置一变，距离口径也变）；
    //     ③ 游走无果 / 步数用尽 / 状态极差 ⇒ 归洞熬着（把消耗压到最低、拉长窗口）。
    //   ⛔ 生命判定仍在 life 那侧（`dehydration`/`starvation` 原样不动），本模块只管决策+移动。
    // ======================================================================
    const needWater = player.life.thirst < THIRST_TRIGGER;
    const needFood = player.life.hunger < HUNGER_TRIGGER;
    if (needWater || needFood) {
      // ② 出洞去"自己记过的坐标近旁"游走搜寻（认知边界内），边走边记首档告警
      if (startScout(player, needWater ? 'water' : 'food', { hasRations })) {
        escalateWarn(player, c);
        return;
      }
      // ③ 记忆里连一个"还回得来的落脚点"都没有 ⇒ 出门也是白出去。
      //   留在洞里熬着（inShelter 减缓消耗），告警直接顶档，让简报一眼看出"撑到头了"。
      escalateWarn(player, c, Date.now(), WARN_TEXT.length);
    }
    return;
  }

  // ===== 兜底：记忆范围搜寻（认知边界内的小范围游走）=====
  if (c.mode === 'scout') {
    const inv = player.inventory || [];
    const hasRations = inv.some(i => i && i.type === 'food' && MEAT_KIND_RATIONS.has(i.kind) && (i.portions || 0) > 0);
    if (stepScout(player, ctx, { hasRations }, moveToward)) return;
    return;
  }

  // ===== 归洞（多洞版：归向最近的完整洞） =====
  if (c.mode === 'returning') {
    const target = nearestCaveCenter(player.x, player.y);
    if (moveToward(target.x, target.y)) {
      c.mode = 'resting';
      c.lastCheck = 0; c.warned = false;
      player.life.inShelter = true;
      log(player, 'rest', '回到岩洞，蜷进火塘边休息。');
    }
    return;
  }

  // ===== 出洞补给 =====
  if (c.mode === 'seek') {
    const res = ctx.resources.find(r => r.id === c.targetId);
    // 目标失效（被啃食/腐烂/采空/标记丢失）→ 重新决策
    const bad = !res || (c.seekType === 'food' && (!res.lifeCycle || res.lifeCycle.state !== 'ripe' || res.stock <= 0));
    if (bad) {
      log(player, 'event', `赶到「${res ? res.name : '记忆中的地方'}」，却发现来晚了，只得重新打算。`);
      start(player);
      player.caretaker.mode = inCave(player.x, player.y) ? 'resting' : 'returning';
      return;
    }
    if (moveToward(res.x + 8, res.y + 8)) {
      if (c.seekType === 'water') ctx.drinkAt(player.id, res.id);
      else ctx.eatAt(player.id, res.id);
      log(player, 'event', '补给完毕，踏上归途。');
      c.mode = 'returning';
      c.targetId = null;
    }
  }
}

/**
 * 遗留任务完成钩子（world.tickTasks 在离线角色到达终点时调用）
 */
function onTaskDone(player) {
  const c = player.caretaker;
  if (!c || c.mode !== 'finish_task') return;
  c.mode = inCave(player.x, player.y) ? 'resting' : 'returning';
  c.lastCheck = 0; c.warned = false;
  log(player, 'event', c.mode === 'resting' ? '手上的活计干完了，回火塘边休息。' : '手上的活计干完了，动身返回岩洞。');
}

/**
 * 服务重启后恢复托管 —— ⛔ **已删除**（v0.7.18）。
 * ---------------------------------------------------------------------------
 * 原来这里有一个 `resumeAll(players)`：遍历离线角色逐个 `start()`。它从来没有被调用过
 * （全仓 grep = 0 处调用），却是一个**绕过"基础托管"门禁的入口**：
 * `world.startCaretakerIfAllowed` 才会判 `steward`（见 world.hostingPolicyFor），
 * 而 `resumeAll` 直接 `start` ⇒ 谁哪天顺手接上它，保护机制就静默失效了。
 * ⇒ 按项目对"说了没做"的一贯口径**删掉**，恢复托管统一走 `world.loadAllPlayers`。
 */

module.exports = {
  start,
  step,
  onTaskDone,
  inCave,
  setCave,
  setShelters,
  nearestCaveCenter,
  CAVE_CENTER,     // 兼容导出（主洞中心）
  CAVE_AREA        // 兼容导出（主洞矩形）
};
