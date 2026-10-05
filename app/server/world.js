// world.js - 全局共享世界（无房间）
// 所有玩家共享同一片荒原：资源（含食物生命周期）、兽群（位置/迁徙全局共享）、全局生态
// 玩家以文字指令行动；具象信息全部文本化，玩家主动"记录"才永久写入个人经验地图
// 玩家下线 ≠ 角色下线：角色留在世界中由 caretaker 托管（归洞/补给/休息，1:1 真实时间）
// 持久化：.data/world/resources.json（全局资源）+ .data/world/players/<id>.json（角色）

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const chronicle = require('./chronicle'); // F5 编年史视频化：导出 10 秒豆包视频提示词（docs/11 F5）   // 持久化原语（原子写 + 读取不静默）；别名避开本文件既有的 `store` 局部量
const life = require('./life');
const explore = require('./explore');
const layers = require('./layers');   // 军事级真值层（docs/09：海拔/坡度/河道/植被/栖息地；无环）
const fauna = require('./fauna');
const caretaker = require('./caretaker');
const tracking = require('./tracking');
const construction = require('./construction');
const trapTrigger = require('./trap_trigger');
const trapRepair = require('./trap_repair'); // 大坑破损→修复→复用状态机（无环依赖）
const defense = require('./defense');        // 营地防御：洞口工事/夜袭判定/掩埋尸体（无环依赖）
const traps = require('./traps'); // 全局共享陷阱物理层（无环依赖）
const identities = require('./identities'); // 一人一活角色身份层（无环依赖）
const death = require('./death'); // 非即时死亡：受创入口 + 叙事碑文
const ecology = require('./ecology');
const carcass = require('./carcass');   // 尸体实体（杀完之后：分割/变质/拾荒/冻透）
const larder = require('./larder');     // 储藏点：洞内堆放点 / 冻窖（冬储；**系统不发仓**）
const smoke = require('./smoke');       // 火塘 / 熏沟 / 熏房（大型狩猎的后半场：保温 + 量产）
const transport = require('./transport'); // 拖架 / 印第安雪橇（搬运工具：背 50kg → 拖 200kg）
const huntBattle = require('./huntBattle'); // A3：猛犸狩猎 ↔ A1 战役运行时 适配层（观察/呈现层，不改结算）
const neuron = require('./neuron');       // 神经中间件 v0.7（神经元引擎：状态机生物化的行为决策层）
const CONFIG = require('./config');     // 运营调控单一入口（托管策略 / 围猎曲线 / 携带上限 / 分割速率 / 拖架）
const quant = require('./quant');       // 存量/量感措辞唯一出处（铁律 1 + 审计 A3：不给裸数）
const learn = require('./learn');       // 学习/教学（S1：状态机 + 面对面传授；只依赖 config/explore，无环）
const permit = require('./permit');     // 离线许可（S4：线上无门槛 / 线下需许可；只依赖 config + 延迟 learn，无环）
const haul = require('./haul');         // 搬运石球（S5：石球堆缓存 + 离合托管；只依赖 config/quant/permit，无环）
const bearing = require('./bearing');     // 相对方位系统（P2：身位/自然/地标参照，内部坐标不变只翻译出口）
const tutorial = require('./tutorial');
const skills = require('./skills');   // 观察类技能 + 工艺"被教"知识（独立于 learn.js 的 madeCount 红线）
const elder = require('./elder');     // 族中长者（**布景**，不是角色：有位置、不可杀、不动、不落盘）
const detailCards = require('./detailCards'); // F1 状态机详情卡注册表（docs/06：key → 文本块，不弹数字）
const physics = require('./physics'); // H8 落石/石矛物理对应（纯函数无环：抛体积分 + 滚石能量积分 + 初速/动能/伤害）
const naming = require('./naming');     // 命名系统：观察—称呼—认领（创建角色不输入名字，由族人称呼）
const observeDedup = require('./observe-dedup'); // 观察去重与认定依据（"心里的名字"+冷却窗口去重）
const { filterName } = require('./nameFilter');  // 命名安全过滤（防现代侮辱词/时代错位/长度/格式）
const nameSemantics = require('./nameSemantics'); // 称呼结构化拆词 + 训练样本（方案 A，不做向量化）
const itemTokens = require('./itemTokens');      // 物品命名 Token 层（M02：uid 幂等赋值 + 系统默认名；导出面冻结勿改）
const ensureItemUid = itemTokens.ensureItemUid;  // 注入别名：切分模块（worldHide）工厂按裸标识符收依赖

// —— 实体销毁事件总线（观察 token 生命周期）——
//   实体消亡（玩家死亡/资源耗尽/兽群灭绝）→ emitEntityDestroy → 订阅方
//   （naming 失效注册表等）把对应 key 标记失效；观察与侦察层据此不再引用已消失对象。
//   纯内存订阅：不落盘、不持久化（世界重启后实体本就重建，旧失效无意义）。
const _destroyHandlers = [];
function onEntityDestroy(handler) {
  if (typeof handler === 'function') _destroyHandlers.push(handler);
}
function emitEntityDestroy(entityKey, kind) {
  for (const h of _destroyHandlers) { try { h(entityKey, kind); } catch (e) {} }
}
// 一次性接线：销毁事件 → 失效注册表
onEntityDestroy((entityKey) => {
  try { naming.markTokenInvalid(entityKey); } catch (e) {}
});

// —— 物品 token 生命周期助手（M02：物品 key = 'item:' + item.uid）——
//   emitItemDestroy：条目从背包移除（吃空/腐坏/打制扣料/石斧崩坏/生皮腐败）前调用；
//   无 uid 的老夹具条目自动跳过（契约：无 uid 条目不进 token 体系）。
//   backfillItemUids：老档加载后逐条幂等补 uid（已有 uid 保留）。
function emitItemDestroy(item) {
  if (item && item.uid) emitEntityDestroy('item:' + item.uid, 'item');
}
function backfillItemUids(inv) {
  if (Array.isArray(inv)) for (const it of inv) itemTokens.ensureItemUid(it);
  return inv;
}
const lut = require('./lut');           // H10 离散度查表系统（预计算网格：命中查表免实时计算，表外实时补表）
const lutTables = require('./lutTables'); // H10 表注册表（require 即注册：boulder_roll/spear_throw/scare_atten/terrain_slope）
// ⚠️ 别名 `sessionReport` 而不是 `report`：本文件 `observe()` 里有一个**同名的局部量**
//    （`const report = explore.generateVisibleReport(...)`，1490 行附近）。
//    模块与局部量同名 = 本项目栽过的隐形 P0（`store` 那次全仓改名 `persist`，见 store.js 头注释）：
//    遮蔽之后读到的永远是局部量，不报错、不告警，验证器也测不出来。别再改回 `report`。
const sessionReport = require('./report');   // 「这一趟 · 交代」（主动下线卡片 + 「报告」回看）；纯函数，无环
const { SEED_PLAYER } = require('./seed');
const { dataRoot } = require('./_dataRoot');
const cmdRegistry = require('./commands/registry'); // P0-4 指令近邻匹配：兜底报错时提示"你是不是想敲 xxx"

// ============ 相对方位：方向解析 / 距离措辞（P2）============
// 内部仍用 explore.DIRECTIONS 八方向向量；这里只负责把"玩家说的话"和"给玩家看的词"翻译。

// ===== 口语化指令 → 玩家经验地图上的 mark 搜索器 =====
// 设计意图：玩家说"右前方有浆果的地方"——系统从 player.marks.confirmed 里
//   找 type=berry 且 bearing 在 22.5°~67.5° 范围内的最近 mark，算出世界方向。
// 这不需要完整 NLP，用正则提取关键词 + 已有坐标数据即可。

// 资源口语词 → marks.confirmed 里的 type 字段（= res.subtype）
const RESOURCE_KEYWORDS = [
  { words: ['浆果', '野果', '果子', '莓'],       type: 'berry' },
  { words: ['鱼', '鱼群', '水塘', '河'],          type: 'fish' },
  { words: ['燧石', '石刃', '燧'],                type: 'flint' },
  { words: ['枯木', '枯枝', '木头', '木柄', '直木'], type: 'wood' },
  { words: ['泉', '水', '水源', '井'],            type: 'spring' },
  { words: ['卵石', '锤石', '石头', '河石'],       type: 'pebble' },
  { words: ['标记', '记号', '标志', '地标'],       type: 'landmark' },
];
// 空间约束词 → 相对玩家 facing 的角度区间（-180° ~ +180°，正=顺时针=身体右侧）
const BEARING_CONSTRAINTS = [
  { words: ['正前方', '前方', '前'],              min: -22.5, max: 22.5 },
  { words: ['右前方', '往右前', '右前'],         min:  22.5, max:  67.5 },
  { words: ['右手边', '往右', '右'],              min:  67.5, max: 112.5 },
  { words: ['右后方', '往右后', '右后'],         min: 112.5, max: 157.5 },
  { words: ['正后方', '身后', '后', '回头'],      min: 157.5, max: 202.5 },
  { words: ['左后方', '往左后', '左后'],         min: -157.5, max: -112.5 },
  { words: ['左手边', '往左', '左'],              min: -112.5, max: -67.5 },
  { words: ['左前方', '往左前', '左前'],         min: -67.5, max: -22.5 },
];

/**
 * 从自然语言里搜索玩家经验地图上的 mark → 返回 { direction, target, keyword, hasConstraint } 或 null
 * @param {string} raw 玩家原始输入
 * @param {object} player { x, y, facing, marks }
 */
function searchMarkFromNatural(raw, player) {
  // 1) 提取资源类型关键词
  let targetType = null, kwUsed = null;
  for (const entry of RESOURCE_KEYWORDS) {
    for (const w of entry.words) {
      if (raw.includes(w)) { targetType = entry.type; kwUsed = w; break; }
    }
    if (targetType) break;
  }
  if (!targetType) return null;

  // 2) 提取空间约束（可选）
  let constraint = null;
  for (const entry of BEARING_CONSTRAINTS) {
    for (const w of entry.words) {
      if (raw.includes(w)) { constraint = { min: entry.min, max: entry.max }; break; }
    }
    if (constraint) break;
  }

  // 3) 在 marks.confirmed 里按 type 过滤 + playerNotes 按名字兜底
  const marks = player.marks?.confirmed || [];
  let pool = marks.filter(m => m.type === targetType);
  // playerNotes 兜底：name 包含 keyword 也算候选（让"往我记的那片熊洞走"能工作）
  const pn = player.marks?.playerNotes || [];
  if (!pool.length && kwUsed && pn.length) {
    pool = pn.filter(m => (m.name || '').includes(kwUsed) || (m.note || '').includes(kwUsed));
  }
  if (!pool.length) {
    // 玩家没见过这种资源的 mark，但地图上可能有——兜底查 state.resources
    const live = state.resources.filter(r => r.subtype === targetType);
    if (live.length) {
      pool = live.map(r => ({ id: r.id, type: r.subtype, x: r.x + 8, y: r.y + 8, name: r.name || kwUsed }));
    }
  }
  if (!pool.length) return null;

  // 4) 按空间约束过滤（如果有），再按距离选最近
  const bearingRel = (mx, my) => {
    const abs = Math.atan2(my - player.y, mx - player.x) * 180 / Math.PI;
    const facingAbs = bearing.facingAngle(player.facing);
    let rel = abs - facingAbs;
    rel = ((rel % 360) + 360) % 360;
    if (rel > 180) rel -= 360;
    return rel;
  };
  if (constraint) {
    const filtered = pool.filter(m => {
      const rel = bearingRel(m.x, m.y);
      return rel >= constraint.min && rel <= constraint.max;
    });
    if (filtered.length) pool = filtered; // 约束内有候选就用约束内的，否则退化到无约束最近
  }
  pool.sort((a, b) =>
    explore.distancePx(player.x, player.y, a.x, a.y) -
    explore.distancePx(player.x, player.y, b.x, b.y)
  );
  const target = pool[0];
  const ang = Math.atan2(target.y - player.y, target.x - player.x) * 180 / Math.PI;
  const dir = explore.angleToDirection(ang);
  return { direction: dir, target, keyword: kwUsed, hasConstraint: !!constraint };
}

/** 把玩家输入解析成内部方向名：自然语言 mark 搜索(口语化) > 精确地标名 > 相对/自然(太阳) > 绝对罗盘兜底 */
function resolveDirection(raw, player) {
  // 0) 口语化自然语言搜索："右前方有浆果的地方" → 玩家经验地图 mark
  const markHit = searchMarkFromNatural(raw, player);
  if (markHit) return markHit.direction;
  // 1) 精确地标名：玩家亲眼记下的 marks 里找名字 → 算出世界方向
  for (const m of (player.marks.confirmed || [])) {
    if (m.name && raw.includes(m.name)) {
      const ang = Math.atan2((m.y + 8) - player.y, (m.x + 8) - player.x) * 180 / Math.PI;
      return explore.angleToDirection(ang);
    }
  }
  // 2) 相对 / 自然（太阳方位）：bearing.js
  const rel = bearing.parseRelativeDirection(raw, { facing: player.facing, now: Date.now() });
  if (rel) return rel;
  // 3) 绝对罗盘词兜底（解析仍兼容旧习惯，但玩家文案不再出现）
  return explore.parseDirection(raw);
}

/** 把行进距离（米）翻译成处境词，绝不报数字（铁律 1） */
function travelDistanceWord(m) {
  if (m == null) return '一段路';
  if (m < 200) return '不远的一段路';
  if (m < 1200) return '挺长一段路';
  if (m < 3000) return '很远的一段路';
  return '不知多远的一段路';
}


// 指令拆分模块（commands/ 目录下每个文件导出 dispatch(raw, playerId, worldRef) → result|null）
// worldRef 暴露 state/observe/savePlayer 等，避免循环依赖
// 所有 dispatch 模块在 commands/index.js 汇总；此处按执行顺序引入
const COMMAND_DISPATCHERS = require('./commands/index');

// ============ 常量 ============
// 世界尺寸从 map.json 动态读取（loadMap 里覆写），此处给测试/兜底初值
let WORLD_W = 800;
let WORLD_H = 496;
let _aiHost = null; // AI 托管宿主单例（Phase 3；默认 off，Phase 4 再 enable）
// 多岩洞：初始空，loadMap 解析所有 cave/shelter 元素后填充。
// state.shelter 保留为"主洞"（第一个或 has_hearth=true 的），作为向后兼容别名
let CAVE_AREA = null; // { x, y, width, height } 主洞
const WORLD_DIR = path.join(dataRoot(), 'world');
const PLAYERS_DIR = path.join(WORLD_DIR, 'players');
const RES_FILE = path.join(WORLD_DIR, 'resources.json');
const DAILY_DIR = path.join(WORLD_DIR, 'daily');
const LOGS_ROOT = path.join(WORLD_DIR, 'logs');

// 当日日志：channel = 'online'（玩家亲手操作）| 'offline'（托管自动）。
// 两份文件同格式（[时间] 文本），按时间天然无缝拼接。
function todayStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function appendLog(playerId, channel, text) {
  try {
    fs.mkdirSync(LOGS_ROOT, { recursive: true });
    const stamp = new Date().toTimeString().slice(0, 8);
    const file = path.join(LOGS_ROOT, `${playerId}_${todayStamp()}_${channel}.txt`);
    fs.appendFileSync(file, `[${stamp}] ${text}\n`, 'utf8');
  } catch (e) { /* 日志落盘失败不影响游戏 */ }
  // 【这一趟 · 交代】亲手做的事同步记进**会话缓冲**（不落盘，只活到角色歇下为止）。
  //   ⚠️ 刻意放在 `appendLog` 内部，而不是在 index.js 的 5 处调用点各加一行：
  //      "登记一处 ≠ 改一处"是本项目的老病（AGENTS.md §1.6）——调用点迟早会漏一个，
  //      而漏掉的那个就是往后"交代里少了一件事"却没人发现的地方。
  if (channel === 'online') noteSessionEvent(playerId, text);
}

/** 读原始日志正文（无表头）；文件不存在/读失败都返回空串 */
function readLogBody(playerId, channel) {
  try {
    const file = path.join(LOGS_ROOT, `${playerId}_${todayStamp()}_${channel}.txt`);
    if (!fs.existsSync(file)) return '';
    return fs.readFileSync(file, 'utf8');
  } catch (e) { return ''; }
}
function readLogFile(playerId, channel) {
  const body = readLogBody(playerId, channel);
  if (!body) return '（今日暂无记录）';
  return `The Mud on Stone · ${channel === 'online' ? '亲手记录' : '托管记录'} · ${todayStamp()}\n${'='.repeat(40)}\n${body}`;
}

// ============ 这一趟 · 交代（主动下线的行动报告）============
// 会话缓冲：**只在内存里活着**，角色一歇下就取走、不落盘。
//   ⚠️ 有意进 `savePlayer` 的白名单之外（那个白名单是逐字段列的）——
//      "这一趟"是**一次在线会话**的概念，跨重启没有意义；重登即新的一趟。
const SESSION_EVENTS_MAX = 40;
function noteSessionEvent(playerId, text) {
  const p = state.players.get(playerId);
  if (!p) return;
  const first = String(text == null ? '' : text).split(' / ')[0].replace(/\s+/g, ' ').trim();
  if (!first) return;
  const buf = p._sessionEvents || (p._sessionEvents = []);
  const last = buf[buf.length - 1];
  // 连着敲同一条（连着两次「观察」）就并成一条，免得交代里全是重复
  if (last && last.text === first && Date.now() - last.at < 60000) return;
  buf.push({ at: Date.now(), text: first.length > 80 ? first.slice(0, 80) + '…' : first });
  if (buf.length > SESSION_EVENTS_MAX) buf.splice(0, buf.length - SESSION_EVENTS_MAX);
}

/** 这一趟记下的动静（副本；给 report.build 用） */
function sessionEventsOf(player) {
  return (player && player._sessionEvents) ? player._sessionEvents.slice() : [];
}

/**
 * 手上正跑着的活计 → `{ carried: [...], dropped: [...] }`（都是**措辞**，不是内部 key）。
 * 分档判据只有一条：**这份活计离线能不能接着做**（`permit.hasPermit`，S4 §3.7）。
 *   - 能 ⇒ 族里接着替你推（`carried`）；
 *   - 不能 ⇒ 人一走就撂下（`dropped`）。
 * ⚠️ 必须在 `leaveWorld` **之前**算：`suspendUnpermitted` 会把不能做的那几样就地清掉，
 *    清完之后再问"你留下了什么"就问不出来了。
 */
function describeRunningWork(player) {
  const carried = [], dropped = [];
  const put = (key, label) => {
    if (!key || !label) return;
    if (permit.hasPermit(player, key)) carried.push(label);
    else dropped.push(label);
  };
  if (player.task && player.task.status === 'moving') put(permit.TRAVEL, '这一趟远路');
  if (player.fireTask) put(permit.FIRE, '守着的那堆火');
  if (player.craft) {
    const c = CRAFTS[player.craft.type];
    put(permit.craftKeyOf(player.craft.type), c ? `托管打制${c.label}` : '手头那件石器');
  }
  if (player.manualCraft) {
    const c = CRAFTS[player.manualCraft.craftType];
    const k = permit.craftKeyOf(player.manualCraft.craftType);
    put(k, c ? `分步打制${c.label}` : '手头那件石器');
  }
  if (player.building) {
    const k = permit.constructionKeyOf(player.building.type);
    put(k, '没干完的那处施工');
  }
  // S5 狩猎侧三件是**离合项**（在线专属、再挣也不给离线做）⇒ 一律落 dropped
  if (player.repairTask) dropped.push('修坑的活计');
  if (player.ballHaulTask) dropped.push('搬石球的活计');
  if (player.allocTask) dropped.push('分肉的活计');
  return { carried, dropped };
}

/** 拼"这一趟"的交代卡片（纯拼装；取数都在这里，文案都在 report.js） */
function buildSessionReport(player, startedAt, work) {
  const d = life.describeLife(player.life);
  return sessionReport.build({
    durText: life.formatDuration(Math.max(0, Date.now() - (startedAt || Date.now()))),
    events: sessionEventsOf(player),
    survival: d.overall,
    shelterText: d.shelterText,
    keptWork: (work && work.carried) || [],
    droppedWork: (work && work.dropped) || [],
    policy: hostingPolicyFor(player)
  });
}

/**
 * 主动下线（叙事名「托付族里」）。
 * 顺序要紧：**先算活计归属 → 再离场 → 最后把交代刻在角色身上**。
 *   · 活计归属必须在 `leaveWorld` 之前（`suspendUnpermitted` 会清掉中止的那几样）；
 *   · `leaveWorld` 之后再拼卡片，卡片里才会是"离场后"的真实光景（托管已起、活计已定格）。
 * @returns {{ok:boolean, error?:string, action?:string, card?:object}}
 */
function stewardLeave(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  if (!player.online) return { ok: false, error: '他已经歇下了——要接着走，敲「回到荒原」。' };
  const startedAt = player.onlineSince || player.lastSeen || Date.now();
  const work = describeRunningWork(player);
  const left = leaveWorld(playerId);
  if (!left) return { ok: false, error: 'not_in_world' };
  const card = buildSessionReport(left, startedAt, work);
  left.lastSessionReport = { at: card.at, title: card.title, lines: card.lines };
  savePlayer(left);
  return { ok: true, action: 'left_world', card };
}

/** 「报告」：把上一次的交代翻出来（没有则给一句说明，**不是**错误） */
function sessionReportFor(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  const r = sessionReport.review(player.lastSessionReport);
  if (!r.ok) return { ok: true, action: 'session_report', note: r.error };
  return { ok: true, action: 'session_report', at: r.at, title: r.title, lines: r.lines };
}

// 食物生命周期（1:1 真实时间；可用 WORLD_TIME_SCALE 加速用于测试）
const TIME_SCALE = parseFloat(process.env.WORLD_TIME_SCALE || '1');
const BERRY_GROW_MS    = 7 * 24 * 3600 * 1000;   // 生长期 7 天（青果→成熟）
const BERRY_RIPE_WIN_MS = 48 * 3600 * 1000;      // 成熟窗口 48 小时（内被啃食/腐烂）
const BERRY_RECOVER_MS = 3 * 24 * 3600 * 1000;   // 耗竭后 3 天重新结果
const HARE_EATEN_RATE = 0.55;                    // 成熟后被野兔啃食概率（否则腐烂）

// 参与生命周期的食物类型（后续可扩展：块根、野果等）
const FOOD_TYPES = new Set(['berry', 'fish']);

// 鱼汛周期：受惊散去后 2 小时回游（文字事件，无数值）
const FISH_SCARED_MS = 2 * 3600 * 1000;

// —— E2（资源刷新联动季节 + 生物采食压力）——
// 把食物生命周期挂到「春生夏熟 / 秋敛冬枯」，并让草食兽群对成熟浆果产生采食压力。
// 全部参数集中于此，保守默认（相对原周期的乘数）；调参只动本表/本块。
//   可调位置：BERRY_SEASON / BERRY_WINTER_STALL_MS / GRAZE_* / FISH_DRY_EXTEND_MS（本块）。
const BERRY_SEASON = {
  // 生长期（青果何时转熟；即 eaten/rotten/depleted→growing 时排的 nextAt）乘数：
  // 春正常、夏长得快、秋转慢、冬几乎停摆。
  growMult:    { spring: 1.0, summer: 0.85, autumn: 1.2, winter: 3.0 },
  // 成熟窗口（ripe 挂枝时长）乘数：秋冬天短易落，窗口收紧。
  ripeMult:    { spring: 1.0, summer: 1.0, autumn: 0.7, winter: 0.5 },
  // 耗竭后恢复期乘数：冬枯，来春再发。
  recoverMult: { spring: 1.0, summer: 0.9, autumn: 1.2, winter: 2.5 },
};
// 冬枯：growing 到点仍不转熟（青果挂枝过冬），停摆这么久后按当时季节再判一次——春来了才熟。
const BERRY_WINTER_STALL_MS = 10 * 24 * 3600 * 1000;
// 草食兽群采食压力：成熟浆果丛半径内有活的草食兽群时，被啃食(eaten)概率在 HARE_EATEN_RATE 上叠加。
const GRAZER_KINDS = new Set(['deer', 'aurochs', 'wild_horse', 'wild_ass', 'mammoth', 'rhino']);
const GRAZE_PRESSURE_PX = 140;      // 采食影响半径（像素，按 tick 采样位置，不做精确路径）
const GRAZE_EATEN_BOOST = 0.30;     // 兽群在侧时 eaten 概率额外加成（与野兔啃食叠加）
const GRAZE_EATEN_CAP   = 0.95;     // 叠加后 eaten 概率上限（留点自然腐烂概率）
// 鱼汛季节：枯水季（秋冬）受惊的鱼群迟迟不回游，续挂 FISH_DRY_EXTEND_MS 后按当时季节再判；
// 汛期（春夏）受惊后照常回游。
const FISH_DRY_EXTEND_MS = 6 * 3600 * 1000;

// 灌木搜索冷却：同一片灌木被搜过后 1 小时内安静
const BUSH_COOLDOWN_MS = 1 * 3600 * 1000;

// suspected（道听途说）上限：超出淘汰最久未验证的一条
const SUSPECTED_CAP = 50;

// 洞狼夜间警戒：夜间洞外在线角色每分钟触发概率（文字事件，无战斗数值）
const WOLF_EVENT_RATE = 0.08;

// 打制石器配置表（1:1 真实时间；测试可用 WORLD_TIME_SCALE 加速）
// 新增石器只需在此追加一项，craftStoneXxx 函数与 advanceCraft 自动适配。
// manualSteps：为每个成品定义分步手动指令（可单独敲），保留一键托管（startCraft）
const CRAFTS = {

  // ============ 材料链：简易工具与原料 ============

  stone_flake: {
    label: '简易石片（刮削器）',
    pebbleNeed: 1,
    craftMs: 30 * 60 * 1000,  // 15~40 分钟 → 取中值
    failChance: 0.25,
    startFatigue: 4,
    stages: [ { at: 0.50, name: '打出台面' } ],
    edge: { fine: '刃口平直，可用来削木、剥皮', fair: '能用，刃口略有崩', rough: '凑合能用，刃口参差' },
    startMember: [ '你捡起一块趁手的卵石，蹲在河边准备打一片能用的刮削石。', '先挑块圆些的握在左手当砧，另一块攥在右手里——第一下敲下去，得打出一块能用的石片。' ],
    startScout: [ '【石片打制记录】', '原料：圆卵石一枚。工艺：硬锤直接砸台面，剥下石片毛坯；边缘轻敲修刃。工时约 15~40 分钟。——开工。' ], // digit-ok: scout 双档工序原始记录（铁律 3：只给原始观测）
    stageScout: { '打出台面': '【工序】锤击剥片。沿脊线下打，剥下一片可用石片——厚薄适中，断口成贝壳状。' },
    stageMember: { '打出台面': '一锤下去，卵石裂成两半——你剥下一块薄而锋利的石片毛坯。' },
    // 分步手动指令（craft_commands.md §二）
    manualSteps: [
      { cmd: '挑选砾石', prereq: null, hint: '检视手上那块卵石，挑块圆些、致密些的', done: '你挑定一块圆卵石，掂了掂——够沉，够圆，适合当坯。' },
      { cmd: '硬锤打击剥片', prereq: '挑选砾石', hint: '左手握坯，右手握锤石，沿脊线下打', done: '一锤下去，石片剥下来了——厚薄凑合，断口成贝壳状，能用。' },
      { cmd: '边缘轻敲修刃', prereq: '硬锤打击剥片', hint: '把刃口轻敲细琢，磨出能用的刃', done: '几处轻敲下去，刃口削出了几道锋利的小棱。你翻来覆去看了看——能用了。', finalStage: true }
    ]
  },

  // ============ 生活工艺：水囊（搬运水的工具，P5）============
  // 须先被教（requireTaught）：原始人不会凭空想到"缝一只不漏水的皮囊"，得有人演示。
  // 引导末步由系统代族长教给玩家（skills.setCraftTaught）。
  water_skin: {
    label: '皮囊（水袋）',
    requireTaught: true,
    inventoryNeed: [{ type: 'raw_hide', count: 1 }],
    ropeNeed: 1,
    craftMs: 30 * 60 * 1000,
    failChance: 0.30,
    startFatigue: 4,
    toBag: { type: 'water_skin', kind: 'water_skin', label: '皮囊', portions: 1 },
    startMember: [
      '你摊开一张生兽皮，借着骨针把边缝起，只留颈口，再用皮绳把口扎紧。',
      '皮囊不漏水，便能随身带水——荒原上的命脉，从此攥在自己手里。'
    ],
    startScout: [
      '【皮囊打制记录】',
      '原料：生兽皮一张、皮绳一束。工艺：缝边留口、皮绳束颈。工时约半个时辰。——开工。'
    ], // digit-ok: scout 双档工序原始记录（铁律 3：只给原始观测）
    stageMember: { '穿针缝口': '针脚密密地缝了一圈，只留了颈口。' },
    stageScout: { '穿针缝口': '【工序】缝边留口：沿生皮边缘行针，收束成囊，颈口留活。' },
    manualSteps: [
      { cmd: '摊皮裁边', prereq: null, hint: '把生皮摊平，沿边裁齐', done: '你摊平生皮，沿边裁齐了。' },
      { cmd: '穿针缝口', prereq: '摊皮裁边', hint: '用骨针把边缝起来，留出颈口', done: '针脚密密地缝了一圈，只留了颈口。' },
      { cmd: '束颈扎绳', prereq: '穿针缝口', hint: '用皮绳把颈口扎紧，按一按试漏', done: '皮绳一扎，囊身鼓起不漏——成了。', finalStage: true }
    ]
  },

  stone_ball: {
    label: '石球（投掷/滚石）',
    pebbleNeed: 1,
    craftMs: 60 * 60 * 1000,  // 30 分钟 ~ 1.5h → 取中间
    failChance: 0.18,
    startFatigue: 5,
    stages: [ { at: 0.55, name: '琢圆' } ],
    edge: { fine: '圆润规整，滚起来不歪', fair: '基本圆，略有棱角', rough: '圆得勉强，滚起来会拐' },
    startMember: [ '你挑了一块圆些的卵石，反复琢它，要磨成个能用的石球——扔出去驱赶象群，或是滚石陷阱的配重。' ],
    startScout: [ '【石球打制记录】', '原料：圆形卵石。工序：反复琢击修圆，把棱角敲掉。工时约 1 小时。——开工。' ], // digit-ok: scout 双档工序原始记录（铁律 3）
    stageScout: { '琢圆': '【工序】琢击修圆。反复锤击，把棱角打掉，石球趋近规整球形。' },
    stageMember: { '琢圆': '你一手握石、一手挥锤，反复琢击——棱角一个个被敲掉，石头越来越圆。' },
    manualSteps: [
      { cmd: '挑选圆形砾石', prereq: null, hint: '挑块圆些的卵石', done: '你挑定一块磨圆了的卵石——圆得刚好，琢几下就能成球。' },
      { cmd: '反复琢击修圆石球', prereq: '挑选圆形砾石', hint: '把棱角敲掉', done: '反复琢击之下，石头越来越圆，最后握在手里沉甸甸的——能用了。', finalStage: true }
    ]
  },

  wood_handle: {
    label: '长木杆（石矛柄）',
    woodNeed: 1,      // 用一根直木枝
    craftMs: 30 * 60 * 1000,  // 砍伐+削削修修
    failChance: 0.10,  // 低：砍直枝不是难活
    startFatigue: 4,
    stages: [ { at: 0.50, name: '削修' } ],
    // 产入口径：不是成品武器，而是 material.wood 加成（默认加 1，本工艺把 1 变 1 根好杆）
    // 但按现有 startCraft 结构，产出口径走 stone_axe → inventory 自动入袋。
    // 我们用一个轻量标记：type='wood_handle'，可在 craftStoneSpear 时 check 用。
    edge: { fine: '顺直无弯，纹理密', fair: '基本直，略有弯', rough: '弯，凑合用' },
    requiresAxe: true,
    startMember: [ '你拎着石斧，在枯木丛里找了根顺直的长枝。' ],
    startScout: [ '【削柄记录】', '原料：枯木顺枝一根。工序：用石斧削去侧枝、修直木纹。' ],
    stageScout: { '削修': '【工序】削修侧枝、木纹顺直化。' },
    stageMember: { '削修': '你把侧枝削掉，顺直木纹修整——握在手里趁手。' },
    manualSteps: [
      { cmd: '砍伐长木杆', prereq: null, hint: '需要石斧；在枯木丛/灌木林附近', done: '你一斧下去，那根顺直的长枝应声而倒——够做一根矛柄。' },
      { cmd: '削去侧枝，修直木纹', prereq: '砍伐长木杆', hint: '把侧枝削掉，木纹顺直化', done: '你把侧枝削光，顺直木纹修整——握在手里沉甸甸的，像根好杆。', finalStage: true }
    ]
  },

  bark_fiber: {
    label: '树皮纤维（捆扎）',
    craftMs: 10 * 60 * 1000,
    failChance: 0.08,
    startFatigue: 2,
    stages: [ { at: 0.50, name: '剥取' } ],
    edge: { fine: '纤维长，扎得紧', fair: '够用', rough: '纤维短，易滑' },
    // 产出口径：type='rope' 轻量标记，作为 wood_handle 的配对
    startMember: [ '你走到灌木林边，挑了些树皮好剥的枝条。' ],
    startScout: [ '【剥纤维记录】', '工艺：挑树皮柔韧的枝条，手撕搓紧。' ],
    stageScout: { '剥取': '【工序】剥树皮，手撕搓成纤维。' },
    stageMember: { '剥取': '你把树皮一条条剥下来，手撕搓紧——成了一小捆能捆东西的纤维。' },
    manualSteps: [
      { cmd: '剥离树皮取纤维', prereq: null, hint: '林地/灌木区', done: '你把树皮一条条剥下来，手撕搓紧——能捆东西了。', finalStage: true }
    ]
  },

  // ============ 核心工具（沿用现有一键托管 + 新增 manualSteps） ============

  stone_axe: {
    label: '石斧',
    pebbleNeed: 2,     // 一块做锤石、一块做斧坯
    flintNeed: 3,      // 打刃口用
    craftMs: 3 * 3600 * 1000,   // 约 3 个真实小时
    failChance: 0.32,            // 每工序节点崩裂概率
    startFatigue: 10,            // 开工一次性耗疲劳
    stages: [
      { at: 0.25, name: '剥毛坯' },
      { at: 0.50, name: '修形' },
      { at: 0.80, name: '打刃' }
    ],
    edge: { fine: '月弧光洁，几无崩缺', fair: '平直，带几处小崩缺', rough: '参差，崩口较多' },
    startMember: [
      '你在背风的石壁下坐定，把一块圆卵石垫在膝头当砧，另一块握在手里做锤。',
      '面前摊开三块燧石——打刃口用。你深吸一口气，第一锤落下去。',
      '这一打要剥坯、修形、开刃，得大半天工夫。你人在，它在你手里一点点成形；你走开，活也搁在这儿，回来接着拿。'
    ],
    startScout: [
      '【打制工艺记录】',
      '你选定一块致密卵石作坯，另一块分量趁手的圆石作锤；膝头垫软皮当砧。',
      '打片策略：沿脊线两侧交替下打，控制角度在三四十度，求连续贝壳状断口。',
      '待料：燧石三块，专取断口平直者打刃。——开工，工时约大半天。'
    ],
    stageScout: {
      '剥毛坯': '【工序】剥毛坯。重锤沿脊线交替下打，剥下的石片厚薄初匀，坯体轮廓初现，尚未修型。',
      '修形':   '【工序】修形。翻面轻敲，控制打片深浅；坯体两面对称度尚可，脊线略偏。',
      '打刃':   '【工序】打刃。沿刃口轻敲细琢，石片沿贝壳状断口连续剥落，刃线初成。'
    },
    stageMember: {
      '剥毛坯': '几下重锤下去，卵石的圆肚子剥出了一个粗坯的轮廓。',
      '修形':   '你换成轻敲，把坯子两面修出对称的弧度，越看越像个样子。',
      '打刃':   '最后对着刃口轻敲细琢，石片层层剥落，露出一道锋利的边。'
    },
    // 分步指令（craft_commands.md §三）—— redo 只在步骤崩裂后玩家重敲时扣
    manualSteps: [
      { cmd: '检视砾石，选定打击台面', prereq: null, hint: '挑块圆卵石当坯，另一块当锤', done: '你挑定两块卵石——一块致密当坯，一块趁手当锤。膝头垫上软皮。' },
      { cmd: '硬锤剥片，剥离砾石外皮', prereq: '检视砾石，选定打击台面', hint: '重锤沿脊线打', done: '几下重锤，卵石的圆肚子剥出一个粗坯轮廓。', redo: { pebble: 1 } },
      { cmd: '两面交替锤击，打出斧形毛坯', prereq: '硬锤剥片，剥离砾石外皮', hint: '翻面轻敲，求对称', done: '你翻面轻敲，两面修出对称弧度——像个斧坯了。' },
      { cmd: '连续轻锤修刃，修整斧刃边缘', prereq: '两面交替锤击，打出斧形毛坯', hint: '沿刃口细敲细琢', done: '刃口轻敲细琢，石片层层剥落——一道锋利的边露了出来。', redo: { flint: 1 }, finalStage: true }
    ]
  },

  stone_spear: {
    label: '石矛',
    flintNeed: 2,      // 燧石片：一片打矛尖，一片备崩
    woodNeed: 1,       // 直木柄一根（需先有石斧才削得动）
    // 捆绑料任选其一：树皮纤维（灌木林现剥，bark_fiber）或皮绳（搓绳得，rope）。
    // 手边有哪种算哪种 —— 不再强制"必须先猎一只小兽换皮绳"。
    needEither: { bark: 1, rope: 1 },
    requiresAxe: true,
    craftMs: 4.5 * 3600 * 1000,
    failChance: 0.30,
    startFatigue: 12,
    finalStageLabel: '拢火慢烤',
    stages: [
      { at: 0.25, name: '剥燧石片', redo: { flint: 1 } },
      { at: 0.50, name: '削直木柄',  redo: { wood: 1 } },
      // 捆绑料在开工时已扣过一份，这里不再设 redo：崩了就是白损失，不重复要料
      { at: 0.75, name: '捆扎固定' },
      { at: 0.92, name: '火烤硬化', redo: { flint: 1 } }
    ],
    fail: {
      '剥燧石片': { title: '【崩了】', member: '咔——一锤落点重了，石片顺着纹裂整片崩脱。另剥一片重来。', scout: '【废品记录】剥片：锤角走陡，一石片整片崩脱。另剥一片。' },
      '削直木柄': { title: '【削歪了】', member: '你削得太急，一斧子走偏，把直木劈出一道斜岔——换一根直木。', scout: '【废品记录】削柄：斧刃沿木纹走偏，木理打弯。另取一根。' },
      '捆扎固定': { title: '【绑松了】', member: '绑松了——一抬手石片就滑了出来。你解开重缠，这回勒得更死。', scout: '【废品记录】绑固：缠绑层打滑，重缠。' },
      '火烤硬化': { title: '【烤焦了】', member: '烤焦了——尖端烤得发乌发脆。拢新火，换片石尖再烤。', scout: '【废品记录】火烤：受热过久碳化发脆。重烤。' }
    },
    edge: {
      fine:  '矛尖笔直如锥，皮绳缠得紧实不滑，木柄顺直无弯，尖端烤得乌黑发亮',
      fair:  '矛尖还算直，皮绳缠得够用，木柄略有弯，尖端烤得成色一般',
      rough: '矛尖歪了，皮绳松松垮垮，木柄打弯，尖端烤得发乌发脆'
    },
    finish: {
      scout: {
        fine:  '【成品观测】精打。刃口均匀，缠绑吃紧，木理顺直，火烤干透。',
        fair:  '【成品观测】修打。刃口较稳，缠绑尚可，木理略弯，火烤偏浅。',
        rough: '【成品观测】粗打。刃口参差，缠绑打滑，木理打弯，火烤过头发脆。'
      },
      member: {
        fine:  '矛成了，尖端烧得乌黑发亮，皮绳缠得死紧——拿得出手的家伙。',
        fair:  '矛成了，尖端烤得尚可，皮绳缠得够用——趁手。',
        rough: '矛成了，就是尖端烤得有点发乌，皮绳也松——能使、但不算体面。'
      }
    },
    startMember: [
      '你把那块长条燧石夹在膝头，先剥下两片合用的矛尖片——要薄、要一边利。',
      '再摸出腰间那把石斧，找根顺直的枯木，一下一下削成趁手的木柄。',
      '接着用皮绳把石片牢牢缠在柄头，最后拢起一小堆火，把尖端慢慢烤硬。这一烤要慢，火急了就焦。'
    ],
    startScout: [
      '【打制工艺记录·石矛】',
      '用料：燧石片两枚，直木柄一根（以石斧削成），捆绑料一条——树皮纤维或皮绳，手边有哪种算哪种。',
      '工序：剥片 → 削柄 → 缠绑 → 火烤硬化。——开工。'
    ],
    stageScout: {
      '剥燧石片': '【工序】剥燧石片。沿脊线交替下打，剥下两片薄而平直的石片。',
      '削直木柄': '【工序】削柄。以石斧削去侧枝，修直木纹——顺直、趁手。',
      '捆扎固定': '【工序】缠绑。捆绑料交叉咬住柄槽，缠绑松紧适当，受力不滑。',
      '火烤硬化': '【工序】火烤硬化。拢小火，矛尖尖端慢慢烤透——火急则焦。'
    },
    stageMember: {
      '剥燧石片': '几下重锤，剥下两片薄而平直的石片毛坯——一片打矛尖，一片备崩。',
      '削直木柄': '你拎起石斧，把枯木削去侧枝、修直木纹——握在手里趁手。',
      '捆扎固定': '你把石片插在柄头，捆绑料交叉缠绑，勒得死死的——扯两下，不动。',
      '火烤硬化': '你拢起一小堆火，把矛尖慢慢凑近——火急了就焦，慢烤半天会乌亮。'
    },
    manualSteps: [
      { cmd: '挑选砾石，制作矛尖毛坯', prereq: null, hint: '剥下两片薄燧石片，一片打矛尖一片备崩', done: '几下重锤，剥下两片薄燧石片毛坯——一片留着当矛尖。', redo: { flint: 1 } },
      { cmd: '修形，修整矛尖两侧刃缘', prereq: '挑选砾石，制作矛尖毛坯', hint: '修整刃缘角度三四十度', done: '你沿两侧刃缘轻敲细琢，角度正好三四十度——刃口锋利。' },
      { cmd: '削木杆头部，开出嵌槽', prereq: '修形，修整矛尖两侧刃缘', hint: '需要石斧削根直木', done: '你拎起石斧，把直木柄削去侧枝、头部开出一个嵌槽。', redo: { wood: 1 } },
      { cmd: '嵌入石矛尖，用捆绑料捆扎固定', prereq: '削木杆头部，开出嵌槽', hint: '树皮纤维或皮绳交叉咬槽，勒得死死的', done: '你把石矛尖嵌进槽，捆绑料交叉缠绑勒得死死的——扯两下不动。' },
      { cmd: '拢火慢烤矛尖硬化', prereq: '嵌入石矛尖，用捆绑料捆扎固定', hint: '火要慢，急了就焦', done: '你拢起一小堆火，把矛尖慢慢凑近烤透——烤了好一会儿，矛尖乌黑发亮。', redo: { flint: 1 }, finalStage: true }
    ]
  },

  // ============ 狩获后加工：熏肉干 / 拖架（沿用） ============

  dried_meat: {
    label: '肉干',
    craftMs: 6 * 3600 * 1000,
    failChance: 0.08,
    startFatigue: 8,
    requireTaught: true,   // 知识私有：得先有人教（仿 辨食；_verify_food_preserve 钉住）
    // eraGate 降到 1（=恒开）—— 作者定案 2026-09-26（QQ-9）：食物保存工艺先用起来。
    //   阶段不会自动翻档 ⇒ 挂 2 等于这两条工艺永远开不了，过冬保存这条路在现网是断的。
    //   原备注（#28"作为文明度解锁的因子"）保留在上面 config.civilization 段的备注里，
    //   等做混合模式时照那里收口。见 _verify_food_preserve。
    eraGate: 1,
    fromBag: { kind: 'meat', portions: 6 }, // 从皮囊取 6 份鲜肉（脱水约 3:1）
    toBag:   { kind: 'dried_meat', label: '肉干', portions: 2 },
    stages: [
      { at: 0.30, name: '挂架' },
      { at: 0.80, name: '翻晾' }
    ],
    // toBag 产出口径，edge 用于兜底 finish 文案（若 cfg.finish 未定义）
    edge: {
      fine:  '条子切得匀、熏得透，干硬起沙',
      fair:  '条子还算齐整，多数干透',
      rough: '条子厚薄不一，外黑里软——得先紧着吃'
    },
    startMember: [ '你在火塘边坐定，把皮囊里的鲜肉取出，一片片切开，准备挂在烟熏架上。' ],
    startScout:  [ '【熏肉记录】原料：鲜肉六份。工序：切条→挂熏架→翻晾→干透。' ],
    stageScout:  { '挂架': '【工序】切条挂熏架。肉片薄厚均匀，间距一指。', '翻晾': '【工序】翻晾。每片翻面，保证均匀熏透。' },
    stageMember: { '挂架': '你把肉片切开，一条条挂在烟熏架上。', '翻晾': '你把每片肉翻了个面，保证都熏得匀。' }
  },

  // ============ 食物保存（#28 起；QQ-9 起 eraGate 降到 1 = 恒开，见上面 dried_meat 的备注） ============
  // 晾肉：背阴通风处（岩洞背阴角落）单人慢干，不靠火。与火制「做肉干」(dried_meat) 同源产出，
  //   但更慢、不需协作、且须岩洞背阴（shadedVentilated）。是"在背阴通风处放置食物"的落点。
  air_dry: {
    label: '晾肉',
    craftMs: 12 * 3600 * 1000,   // 风干比火制慢一倍（无明火加速）
    failChance: 0.05,
    startFatigue: 6,
    fromBag: { kind: 'meat', portions: 6 },   // 同火制：六份鲜肉
    toBag:   { kind: 'dried_meat', label: '肉干', portions: 2 },
    shadedVentilated: true,   // 须岩洞背阴通风，不靠火（见 startCraft）
    requireTaught: true,      // 知识私有：得先有人教
    eraGate: 1,               // 与火制同源产出但更慢、不需协作、不靠火（QQ-9 起恒开）
    stages: [
      { at: 0.30, name: '挂架' },
      { at: 0.80, name: '翻晾' }
    ],
    edge: {
      fine:  '肉条挂得匀、风穿过缝隙，干得透',
      fair:  '肉条大体干了，芯里还润一点',
      rough: '挂得太密，外层干了里头还潮——得先紧着吃'
    },
    startMember: [ '你在岩洞背阴的角落寻了处通风的岩架，把鲜肉一片片挂上去，等风把水汽带走。' ],
    startScout:  [ '【晾肉记录】原料：鲜肉六份。工序：挂架→翻晾→风干。' ],
    stageScout:  { '挂架': '【工序】挂架。肉片薄厚均匀，片间留缝。', '翻晾': '【工序】翻晾。每片翻面，受风匀。' },
    stageMember: { '挂架': '你把肉片挂上岩架，片间留出风道。', '翻晾': '你把每片肉翻了个面，让两面都吹得到风。' }
  },

  travois: {
    label: '拖架',
    craftMs: 2.5 * 3600 * 1000,
    failChance: 0.15,
    startFatigue: 8,
    woodNeed: 2,    // 两根削直长杆（主杆）
    ropeNeed: 2,    // 两条皮绳（捆 A 字头 + 系肩索）
    requiresAxe: true,
    spawns: 'travois',
    stages: [ { at: 0.60, name: '捆绑' } ],
    // spawns 产世界实体，edge 仅用于 finishCraft 的兜底文案
    edge: {
      fine:  '两根长杆笔直，捆得死紧，拖起来几乎不打绊',
      fair:  '长杆大体顺直，有一根略弯，拖起来还行',
      rough: '杆子弯直不一，绳结有松有紧——能拖，但走快了怕散'
    },
    startMember: [ '你把两根长杆并排握好，皮绳绕三圈打一活扣。' ],
    startScout:  [ '【拖架制作记录】原料：直木杆二，皮绳二。工序：A 字框架 + 横档 + 皮兜。' ],
    stageScout:  { '捆绑': '【工序】捆绑。A 字框架成形，横档皮兜固定好。' },
    stageMember: { '捆绑': '你把两根杆捆成 A 字框，横档固定好——架子晃了晃，稳了。' }
  },

  // ============ 兽皮鞣制 / 斗篷 / 裹腿（cloth_craft.md §二～四）============
  tann_hide: {
    label: '鞣制软皮',
    craftMs: 5 * 3600 * 1000,  // 约 5 小时鞣制（分步指令每步各耗疲劳 + 累计）
    // 材料：从 inventory 取 1 张生兽皮 + materials 取 1 份兽脂；岩洞环境才能开（露天腐败加速）
    inventoryNeed: [{ type: 'hide', kind: 'raw_hide', count: 1, consumeOn: 'firstStep' }],
    fatNeed: 1, sinewNeed: 0,
    caveOnly: true,
    failChance: 0.2,  // 露天/连续劳作 2h 以上概率翻倍
    product: { type: 'hide', kind: 'tanned_hide', label: '鞣制软皮' },
    edge: {
      fine:  '皮面揉软，脂吃匀了，拉扯起来像布，不会硬裂。',
      fair:  '皮面大部分吃进脂了，局部还有发硬的地方——晒起来要小心。',
      rough: '硬邦邦的——脂没揉匀，拉扯几次就裂。先别做东西。'
    },
    startMember: [ '你在岩洞深处找了块平坦的地方，把生兽皮摊开。' ],
    startScout:  [ '【鞣制记录】原料：生兽皮一，兽脂一份。工序：清理残肉 → 刮筋膜 → 涂脂 → 拉扯软化 → 悬挂晾晒。' ],
    manualSteps: [
      { cmd: '清理兽皮，剔除残肉', prereq: null, hint: '用石片把皮上的残肉刮干净', done: '你用石片把皮上的残肉一点点刮干净——灰白色的筋膜露出来了。', failLine: '刮破了！石片划透了皮，多了一道裂口——后面拉扯要小心。' },
      { cmd: '用石片刮除皮内侧筋膜', prereq: '清理兽皮，剔除残肉', hint: '刮干净内侧筋膜，不然鞣出来硬', done: '你翻过皮，石片顺着纹理把内侧筋膜刮净——皮变得薄而均匀。', failLine: '刮狠了，皮被刮薄了一层——做不了大斗篷，只能裁小块。' },
      { cmd: '涂抹兽脂揉搓皮面', prereq: '用石片刮除皮内侧筋膜', hint: '取一小块兽脂，先涂内侧再涂外侧', done: '你把兽脂抹在掌心，顺着皮面来回揉搓——油慢慢渗进去，皮变深变润。', failLine: '脂抹多了，沾了一手，浪费了半份。' },
      { cmd: '反复拉扯皮张，软化兽皮', prereq: '涂抹兽脂揉搓皮面', hint: '左右手各扯一头，反复拉长，每拉一段停一停', done: '你把皮绷在两膝之间，反复拉扯——一开始硬得像板，扯到后来手都酸了，忽然就软了下来。', failLine: '扯狠了，皮被撕出一道口子——做斗篷不影响，但做裹腿就差一块。' },
      { cmd: '岩洞悬挂晾晒兽皮', prereq: '反复拉扯皮张，软化兽皮', hint: '挂在岩洞通风处，别晒露天', done: '你把皮挂在岩洞通风处——半柱香后取下来，软而不塌，润而不油。鞣成了！' }
    ]
  },

  cloak_hide: {
    label: '兽皮斗篷',
    craftMs: 2.5 * 3600 * 1000,
    inventoryNeed: [{ type: 'hide', kind: 'tanned_hide', count: 1, consumeOn: 'firstStep' }],
    sinewNeed: 1,
    caveOnly: true,
    failChance: 0.15,
    product: { type: 'gear', kind: 'cloak', label: '兽皮斗篷' },
    edge: {
      fine:  '斗篷针脚匀密，皮面拉顺，穿上身能裹到小腿——北境寒风也挡得住。',
      fair:  '斗篷针脚有疏有密，穿上身能挡风但腰眼漏风——凑合用。',
      rough: '斗篷针脚歪歪扭扭，有几处漏针——风一吹就往里灌。'
    },
    startMember: [ '你在洞口坐下，把鞣好的软皮摊在膝头。' ],
    startScout:  [ '【斗篷制作记录】原料：鞣制软皮一，兽筋一。工序：修整边缘 → 石片穿孔 → 兽筋缝合 → 修剪。' ],
    manualSteps: [
      { cmd: '摊开鞣制兽皮，修整边缘', prereq: null, hint: '用石片把毛茬和不整齐的边缘裁掉', done: '你用石片把皮缘上参差不齐的毛茬裁掉——皮方方正正地铺在膝头。' },
      { cmd: '石片在皮上戳穿孔眼', prereq: '摊开鞣制兽皮，修整边缘', hint: '孔间距约两指宽，沿缝口戳两排', done: '石片尖头依次扎下去——孔眼均匀整齐，两排对齐。' },
      { cmd: '兽筋穿孔，缝合皮边', prereq: '石片在皮上戳穿孔眼', hint: '兽筋浸软了再穿，每孔绕两圈', done: '你把泡软的兽筋穿针般送进孔眼，每绕两圈紧一次——皮边一点点合上了。' },
      { cmd: '修剪多余皮料', prereq: '兽筋穿孔，缝合皮边', hint: '把缝口多余的皮角裁掉，穿上试试', done: '最后裁掉缝口多余的皮角，兜头一披——够大，裹得到小腿。斗篷成了！', finalStep: true }
    ]
  },

  leggings_hide: {
    label: '兽皮裹腿',
    craftMs: 1.5 * 3600 * 1000,
    inventoryNeed: [{ type: 'hide', kind: 'tanned_hide', count: 1, consumeOn: 'firstStep' }],
    sinewNeed: 1,
    caveOnly: true,
    failChance: 0.1,
    product: { type: 'gear', kind: 'leggings', label: '兽皮裹腿' },
    edge: {
      fine:  '裹腿合身，缠紧后不下滑——长途走一天也不磨腿。',
      fair:  '裹腿大体合腿，上端有点松——走久了要往下滑。',
      rough: '裹腿太松太皱，绑紧了硌得慌——走不了长路。'
    },
    startMember: [ '你裁下鞣皮的一小块，打算做对裹腿。' ],
    startScout:  [ '【裹腿制作记录】原料：小块鞣皮一，兽筋一。工序：裁切 → 穿孔 → 缝绑。' ],
    manualSteps: [
      { cmd: '裁切小块兽皮', prereq: null, hint: '裁成小腿长的长条，上下留穿绳孔', done: '你用石片裁下两条长条——比一下长度，正好裹到膝盖。' },
      { cmd: '石片在长条上戳穿孔眼', prereq: '裁切小块兽皮', hint: '上下各戳一排，兽筋穿过去能绑', done: '上下各一排孔，均匀整齐。' },
      { cmd: '兽筋缝合，做成绑腿', prereq: '石片在长条上戳穿孔眼', hint: '浸软兽筋穿孔，最后留一截当绑绳', done: '兽筋穿好，最后多留一截当绑绳——缠到腿上，勒紧，合适！', finalStep: true }
    ]
  }
};
// 简易工具（无 stage、仅一次性原料 + 简单叙事）
CRAFTS.stone_whistle = null; // 预留：骨哨/石哨（以后做声学信号）

// 资源中文名
const RESOURCE_NAMES = {
  spring: '泉眼', berry: '浆果丛', flint: '燧石矿脉',
  wood: '枯木堆', bush: '灌木丛', rock: '岩石', pit: '凹地', cave: '岩洞', fish: '鱼汛',
  pebble: '卵石滩', clay_slope: '缓坡黏土地', shell_bank: '河滩贝滩'
};

// ============ 世界状态 ============
const state = {
  regions: [],
  landmarks: [],  // 命名地标（探索点亮层：正式名亲到才点亮，听来只显示残片）
  resources: [],   // 全局共享资源点（含生命周期）
  shelters: [],   // 多岩洞数组：从 map.json 所有 cave/shelter 元素解析
  shelter: null,  // 主洞别名（shelters 里 has_hearth=true 或第一个），向后兼容
  playerHomes: new Map(), // playerId -> home shelter id（离线归洞的"家"，可由玩家选择/分配）
  players: new Map(),  // 在线玩家 playerId -> player
  objectNames: {},     // 族群命名共识：key -> { name, voters:[], effective:boolean }（非人对象）
};

// ============ 族群命名共识（非人对象）============
//   玩家「记名 … 族群」投票：voters 过半（或族群仅一人）→ 生效；
//   生效后全族观察输出用族群名（私人命名仍优先）。
const OBJECT_NAMES_FILE = path.join(dataRoot(), 'world', 'object-names.json');
function saveObjectNames() {
  ensureDirs();
  persist.writeJsonAtomic(OBJECT_NAMES_FILE, { savedAt: Date.now(), objectNames: state.objectNames }, '[world] 族群命名');
}
function restoreObjectNames() {
  if (!fs.existsSync(OBJECT_NAMES_FILE)) { saveObjectNames(); return; }
  try {
    const data = persist.readJson(OBJECT_NAMES_FILE, '[world] 族群命名') || {};
    if (data.objectNames && typeof data.objectNames === 'object') state.objectNames = data.objectNames;
  } catch (e) { console.error('[world] 族群命名恢复失败：', e.message); }
}

/**
 * 族群命名：给非人对象投"族群公认名"。voters 过半（或族群仅一人）→ 生效。
 * @returns {{ok:boolean, effective:boolean, name?:string, voters?:number, needed?:number, error?:string}}
 */
function proposeClanName(player, key, name) {
  if (!player || !key) return { ok: false, error: '找不着要记名的东西。' };
  if (String(key).startsWith('tribe:')) return { ok: false, error: '族人的名字走认领——「记名」只给草木兽禽用。' };
  const trimmed = String(name || '').trim();
  const f = filterName(trimmed);
  if (!f.ok) {
    return { ok: false, error: {
      insult: '这名字不好听——换个像族人会叫的。',
      anachronism: '这词荒原上没人听得懂——换个像族人会叫的。',
      length: '名字要两到六个字，口口相传才记得住。',
      format: '名字只用汉字，别夹数字、洋字码或记号。'
    }[f.reason] || '这名字不成。' };
  }
  // 族群规模：现阶段单族，取在线活人（同族=全服）
  let n = 0;
  for (const p of state.players.values()) if (p.online && !(p.life && p.life.dead)) n++;
  if (n < 1) return { ok: false, error: '眼下族里没人应声——等人齐了再记。' };

  let rec = state.objectNames[key];
  if (!rec) {
    rec = { name: trimmed, voters: [], effective: false };
    state.objectNames[key] = rec;
  }
  if (rec.name === trimmed) {
    if (!rec.voters.includes(player.id)) rec.voters.push(player.id);
    // 过半（或族群仅一人）→ 生效；首建同样按此判定（n=2 时一人即达半数）
    if (rec.voters.length >= Math.ceil(n * 0.5)) rec.effective = true;
  } else {
    return { ok: false, error: `族里已经有人给它起了名字——「${rec.name}」。这回先记成自己心里的名，等族里改口再说。` };
  }
  saveObjectNames();
  const needed = Math.max(1, Math.ceil(n * 0.5));
  return { ok: true, effective: !!rec.effective, name: trimmed, voters: rec.voters.length, needed };
}

/** 族群生效名（只读）：无则 null。 */
function clanEffectiveName(key) {
  const rec = state.objectNames[key];
  return rec && rec.effective ? rec.name : null;
}

/**
 * 观察输出用名：私人命名 > 族群生效名 > 系统 token（族人保持认领/系统名）。
 */
function effectiveNameFor(player, key, systemToken) {
  const priv = observeDedup.privateName(player, key);
  if (priv) return priv;
  if (String(key).startsWith('tribe:')) return systemToken;
  return clanEffectiveName(key) || systemToken;
}

// ============ 地图加载 ============
// 已开凿完成的半成品洞 id（持久化到 .data/world/shelters_done.json，重启不丢）
let completedShelters = new Set();
const SHELTERS_DONE_FILE = path.join(dataRoot(), 'world', 'shelters_done.json');
function loadCompletedShelters() {
  try {
    const data = persist.readJson(SHELTERS_DONE_FILE, '[world] 已完成洞') || {};
    completedShelters = new Set(data.ids || []);
  } catch { completedShelters = new Set(); }
}
function saveCompletedShelters() {
  try {
    fs.mkdirSync(path.dirname(SHELTERS_DONE_FILE), { recursive: true });
    persist.writeJsonAtomic(SHELTERS_DONE_FILE, { savedAt: Date.now(), ids: [...completedShelters] }, '[world] 已完成洞');
  } catch (e) { console.error('[world] 保存已完成洞失败：', e.message); }
}

function loadMap() {
  try {
    loadCompletedShelters();
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'map.json'), 'utf8'));
    // 世界尺寸：从 map.json 动态读取，全局唯一数据源
    WORLD_W = raw.pixelwidth || 800;
    WORLD_H = raw.pixelheight || 496;
    const regionLayer = raw.layers.find(l => l.name === 'regions');
    const elemLayer = raw.layers.find(l => l.name === 'elements');
    const landmarkLayer = raw.layers.find(l => l.name === 'landmarks');
    const propsOf = (o) => {
      const p = {};
      for (const it of (o.properties || [])) p[it.name] = it.value;
      return p;
    };
    state.regions = (regionLayer?.objects || []).map(o => {
      const p = propsOf(o);
      return { id: o.id, name: o.name, type: o.type, x: o.x, y: o.y, width: o.width, height: o.height, color: p.color, tag: p.tag,
        elevation: p.elevation, water: p.water, landmarkDensity: p.landmark_density,
        // —— F8 军事级地形：数值海拔（docs/09 §一 建设海拔，map.json regions 层）——
        elevMmin: p.elev_m_min ?? null, elevMmax: p.elev_m_max ?? null };
    });
    // 命名地标（白骨河谷、双乳丘…）：无交互功能，承担"先听说、后点亮"的探索成就层
    state.landmarks = (landmarkLayer?.objects || []).map(o => {
      const p = propsOf(o);
      return { id: 'lm_' + o.id, subtype: 'landmark', name: o.name, fragment: p.fragment, desc: p.desc, x: o.x, y: o.y };
    });
    state.resources = (elemLayer?.objects || []).map(o => {
      const p = propsOf(o);
      const res = {
        id: 'res_' + o.id,
        mapId: o.id,
        subtype: o.type,
        type: p.element_type || 'terrain',
        name: o.name,
        fragment: p.fragment || null,
        x: o.x, y: o.y,
        stock: Number(p.stock) || 0,
        maxStock: Number(p.max_stock) || 0
      };
      if (FOOD_TYPES.has(res.subtype)) {
        if (res.subtype === 'fish') {
          res.lifeCycle = { state: 'active', since: Date.now(), nextAt: null };
        } else {
          const ripeAt = Math.random() < 0.25
            ? Date.now() + Math.floor(Math.random() * BERRY_RIPE_WIN_MS * TIME_SCALE)
            : Date.now() + Math.floor((1 + Math.random() * 6) * 24 * 3600 * 1000 * TIME_SCALE);
          res.lifeCycle = { state: 'growing', since: Date.now(), nextAt: ripeAt };
        }
      }
      if (res.type === 'trap') res.trapState = p.state || 'idle';
      return res;
    });

    // ===== 多岩洞解析 =====
    // 收集所有 cave / shelter 类型元素，解析 env 环境参数
    state.shelters = [];
    const isCaveObj = (o) => (o.properties || []).some(p => p.name === 'element_type' && p.value === 'shelter') || o.type === 'cave';
    const allCaves = (elemLayer?.objects || []).filter(isCaveObj);
    for (const caveObj of allCaves) {
      const cp = propsOf(caveObj);
      const shelter = {
        id: 'res_' + caveObj.id, name: caveObj.name,
        x: caveObj.x, y: caveObj.y, width: caveObj.width, height: caveObj.height,
        desc: cp.desc, fragment: cp.fragment,
        isPrimary: cp.is_primary === true || cp.is_primary === 'true', // 是否主洞（粮仓/熏房锚点）
        halfBuilt: cp.half_built === true || cp.half_built === 'true', // 半成品洞：需要玩家施工才能变成真正庇护所
        env: {
          shelter: cp.shelter === true || cp.shelter === 'true',
          noWind: cp.no_wind === true || cp.no_wind === 'true',
          constantTemp: cp.constant_temp === true || cp.constant_temp === 'true',
          hasHearth: cp.has_hearth === true || cp.has_hearth === 'true'
        }
      };
      state.shelters.push(shelter);
    }
    // 把"已开凿完成"的半成品洞翻成完整洞（持久化在 shelters_done.json）
    for (const sh of state.shelters) {
      if (completedShelters.has(sh.id)) sh.halfBuilt = false;
    }
    // 选主洞：优先 isPrimary=true；否则 has_hearth=true；否则第一个
    const primary = state.shelters.find(s => s.isPrimary)
      || state.shelters.find(s => s.env.hasHearth)
      || state.shelters[0]
      || null;
    state.shelter = primary; // 向后兼容别名
    CAVE_AREA = primary ? { x: primary.x, y: primary.y, width: primary.width, height: primary.height } : null;
    // 同步给 caretaker：多洞数组 + 旧兼容单洞
    const fullShelters = state.shelters.filter(s => !s.halfBuilt);
    caretaker.setShelters(state.shelters); // 传全部（含半成品，让 caretaker 自己过滤）
    if (primary) caretaker.setCave({ x: primary.x, y: primary.y, width: primary.width, height: primary.height });

    const mainCount = state.shelters.filter(s => !s.halfBuilt).length;
    const halfCount = state.shelters.filter(s => s.halfBuilt).length;
    console.log(`[world] 世界尺寸 ${WORLD_W}×${WORLD_H}px`);
    console.log(`[world] 岩洞 ${state.shelters.length} 个（完整 ${mainCount} + 半成品 ${halfCount}），主洞：「${primary?.name || '无'}」`);
    console.log(`[world] 地图加载：${state.resources.length} 个资源点，${state.landmarks.length} 个命名地标，${state.regions.length} 个区域`);
    ensureMaterials();
    ensureEcology();
  } catch (e) {
    console.error('[world] 地图加载失败：', e.message);
  }
}

// 半成品洞施工完成：把该洞 halfBuilt 翻 false 并并入庇护所体系
const pendingShelterNotices = [];
// 【v0.7.21 已删 · registerShelterStore】洞开凿完成**不再自动发一座公共仓**。
//   用户定案"游戏初期不设置公共粮仓"：系统不替玩家把仓建好，洞里只有**玩家自己堆出来的**
//   那摊东西（`larder.ensurePile` 懒创建，容量小、无归属、人人可取）。
//   ⛔ 别加回来 —— 缺粮的正面解法是冻窖（`construction.js` CACHE_PIT）与肉干（熏制 / 晾干）。
function completeHalfBuiltShelter(shelterId) {
  const sh = state.shelters.find(s => s.id === shelterId);
  if (!sh || !sh.halfBuilt) return false;
  sh.halfBuilt = false;
  completedShelters.add(sh.id);
  saveCompletedShelters();
  // 重新同步各依赖"完整洞"的子系统（它们按 halfBuilt 过滤）
  caretaker.setShelters(state.shelters);
  defense.setShelters(state.shelters);
  pendingShelterNotices.push({
    type: 'shelter_open',
    text: `【新据点】${sh.name}被族人开凿成了真正的庇护所——从此可在此归洞、避风、抵御夜里的野兽。`
  });
  // —— Level D-1: 新庇护所落成入史（type:'world'）——
  // 这是一次性的世界大事（半成洞→真庇护所），不是每个 tick 的琐碎；completeHalfBuiltShelter
  // 内部已判 halfBuilt 防重入，天然节流。
  try {
    chronicle.recordWorldEvent({
      type: 'world',
      text: `${sh.name}被族人凿成了一处真能安身的洞——往后族里又多了个归处。`,
      ts: Date.now(),
      meta: { event: 'shelter_open', shelterId: sh.id, shelterName: sh.name },
    });
  } catch (err) { console.warn(`[world] 新庇护所入史失败：${err.message}`); }
  console.log(`[world] 半成品洞「${sh.name}」施工完成，并入庇护所体系。`);
  return true;
}
function drainShelterNotices() { return pendingShelterNotices.splice(0); }

// 武器材料点：补进地图，供全族前往采集。
// 河床卵石：河流冲积，天然取之不尽——一个河段足够上百人打造工具，不因玩家多而枯竭。
// 山体燧石：露头有限，可缓慢风化再生。
function ensureMaterials() {
  if (!state.resources.some(r => r.subtype === 'pebble')) {
    state.resources.push({ id: 'res_mat_pebble', mapId: 'mat_pebble', subtype: 'pebble', type: 'material', name: '河床卵石滩', x: 217, y: 142, stock: 99999, maxStock: 99999, infinite: true });
  }
  if (!state.resources.some(r => r.subtype === 'flint')) {
    state.resources.push({ id: 'res_mat_flint', mapId: 'mat_flint', subtype: 'flint', type: 'material', name: '燧石露头', x: 150, y: 100, stock: 60, maxStock: 60 });
  }
}

// ============ 生态程序化补点（不写 map.json；启动时补齐，保证可探索范围内生态自洽） ============
// 一条确定性的河：西→东穿越南境河谷，正弦微弯，沿河等距铺水面/卵石/鱼汛/黏坡。
// 不随机跳动——玩家沿河走，水不会凭空断流；一直走到地图边界才止。
// 新地图 y 范围 0-1488，南境 y=992-1488，河居中：基线 1240
function riverY(x) { return 1240 + 45 * Math.sin(x / 180); }

// 与 loadMap 一致地为程序化新增的食物点初始化生命周期
function mkFoodCycle(kind) {
  if (kind === 'fish') return { state: 'active', since: Date.now(), nextAt: null };
  const ripeAt = Math.random() < 0.25
    ? Date.now() + Math.floor(Math.random() * BERRY_RIPE_WIN_MS * TIME_SCALE)
    : Date.now() + Math.floor((1 + Math.random() * 6) * 24 * 3600 * 1000 * TIME_SCALE);
  return { state: 'growing', since: Date.now(), nextAt: ripeAt };
}

function ensureEcology() {
  const seen = new Set(state.resources.map(r => r.id));
  const pushOnce = (r) => { if (!seen.has(r.id)) { seen.add(r.id); state.resources.push(r); } };

  // (4) 连续河流：水面（spring，可饮水）沿河等距布置，间距 30px，从西岸 x≈30 到东岸 x≈2370
  let riverSegs = 0;
  for (let x = 30; x <= 2370; x += 30) {
    riverSegs++;
    const y = Math.round(riverY(x));
    const tag = riverSegs % 6 === 0 ? '河深潭' : (riverSegs % 3 === 0 ? '河湾回水' : '河浅滩');
    pushOnce({ id: `res_eco_river_${riverSegs}`, mapId: `eco_river_${riverSegs}`, subtype: 'spring',
      type: 'terrain', name: tag, fragment: '南境那条弯弯曲曲的河', x, y, stock: 0, maxStock: 0, infinite: true });
  }
  // 沿河卵石滩（冲积，取之不尽）
  const pebbleXs = [200, 500, 800, 1100, 1400, 1700, 2000, 2300];
  pebbleXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_pebble_${i}`, mapId: `eco_pebble_${i}`, subtype: 'pebble', type: 'material',
      name: '河卵石滩', x, y: Math.round(riverY(x)) + 12, stock: 99999, maxStock: 99999, infinite: true });
  });
  // 沿河鱼汛（深潭回水处）
  const fishXs = [350, 650, 950, 1250, 1550, 1850, 2150];
  fishXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_fish_${i}`, mapId: `eco_fish_${i}`, subtype: 'fish', type: 'resource',
      name: '河湾鱼汛', x, y: Math.round(riverY(x)), stock: 0, maxStock: 0, lifeCycle: mkFoodCycle('fish') });
  });
  // (2) 缓坡黏土地：近水、坡缓、土软——适合挖陷坑
  const clayXs = [100, 300, 500, 700, 900, 1100, 1300, 1500, 1700, 1900, 2100, 2300];
  clayXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_clay_${i}`, mapId: `eco_clay_${i}`, subtype: 'clay_slope', type: 'terrain',
      name: '缓坡黏土地', fragment: '河边一片踩上去软乎乎的胶泥地', x, y: Math.round(riverY(x)) + 18, stock: 0, maxStock: 0 });
  });
  // (1) 猛犸象群活动带：补三处兽道饮水泥洼与啃食草甸
  pushOnce({ id: 'res_eco_mammoth_water1', mapId: 'eco_mam_water1', subtype: 'spring', type: 'terrain',
    name: '北境象群水洼', fragment: '北境象群常去饮水的泥沼洼', x: 260, y: 180, stock: 0, maxStock: 0, infinite: true });
  pushOnce({ id: 'res_eco_mammoth_scrub1', mapId: 'eco_mam_scrub1', subtype: 'bush', type: 'terrain',
    name: '北境象道草甸', fragment: '北境象群来回啃食的高草甸子', x: 450, y: 110, stock: 0, maxStock: 0 });
  pushOnce({ id: 'res_eco_mammoth_water2', mapId: 'eco_mam_water2', subtype: 'spring', type: 'terrain',
    name: '中北象群水洼', fragment: '中北象群饮水的低洼处', x: 1100, y: 500, stock: 0, maxStock: 0, infinite: true });
  pushOnce({ id: 'res_eco_mammoth_scrub2', mapId: 'eco_mam_scrub2', subtype: 'bush', type: 'terrain',
    name: '中北象道草甸', fragment: '中北象群啃食的草甸', x: 900, y: 600, stock: 0, maxStock: 0 });
  // (3) 小灌木/野果散点：北境与中南都补上
  const bushAdd = [{ x: 400, y: 240 }, { x: 1600, y: 550 }, { x: 2000, y: 600 }];
  bushAdd.forEach((b, i) => pushOnce({ id: `res_eco_bush_${i}`, mapId: `eco_bush_${i}`, subtype: 'bush',
    type: 'terrain', name: '疏枝矮灌', fragment: '野兔常钻的矮灌', x: b.x, y: b.y, stock: 0, maxStock: 0 }));
  const berryAdd = [{ x: 500, y: 350 }, { x: 1700, y: 500 }, { x: 300, y: 1050 }];
  berryAdd.forEach((b, i) => pushOnce({ id: `res_eco_berry_${i}`, mapId: `eco_berry_${i}`, subtype: 'berry',
    type: 'resource', name: '坡地野果', fragment: '坡上零星的野果丛', x: b.x, y: b.y, stock: 5, maxStock: 5, lifeCycle: mkFoodCycle('berry') }));
  // 直木林/枯木丛：靠河、近矮灌，取之不尽的直木柄来源（打制石矛削柄用）
  const woodAdd = [{ x: 500, y: 350 }, { x: 1600, y: 1000 }, { x: 2100, y: 650 }, { x: 300, y: 1100 }];
  woodAdd.forEach((b, i) => pushOnce({ id: `res_eco_wood_${i}`, mapId: `eco_wood_${i}`, subtype: 'wood',
    type: 'material', name: i === 1 ? '直木林' : '枯木丛', fragment: '坡上一片顺直的枯枝干', x: b.x, y: b.y, stock: 99999, maxStock: 99999, infinite: true }));
  // (5) 河滩贝滩（F6 拾贝，docs/08 §一）：贝类栖于近水的河床卵石间，沿主河布置；取之不尽（冲积/再生长）。
  //     坐标世界共享、无归属——谁都能来摸，地点全服可见（docs/07 方案 A）。
  const shellXs = [280, 560, 880, 1160, 1460, 1740, 2020, 2280];
  shellXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_shell_${i}`, mapId: `eco_shell_${i}`, subtype: 'shell_bank', type: 'material',
      name: '河滩贝滩', fragment: '河水缓处的卵石滩，贝类栖在石缝里', x, y: Math.round(riverY(x)) + 8, stock: 99999, maxStock: 99999, infinite: true });
  });
  // (6) 河滩草甸（F6 割草筋，docs/08 §二）：禾秆类纤维生于近水湿土，沿河补草甸（bush 子类，草年年生）。
  const meadowXs = [150, 420, 720, 1010, 1320, 1620, 1930, 2240];
  meadowXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_meadow_${i}`, mapId: `eco_meadow_${i}`, subtype: 'bush', type: 'material',
      name: '河滩草甸', fragment: '河边一片齐腰的禾秆草甸子', x, y: Math.round(riverY(x)) + 26, stock: 99999, maxStock: 99999, infinite: true });
  });

  console.log(`[world] 生态程序化补点：河 ${riverSegs} 段水面、卵石 ${pebbleXs.length}、鱼汛 ${fishXs.length}、缓坡黏地 ${clayXs.length}、贝滩 ${shellXs.length}、河滩草甸 ${meadowXs.length}、象群水洼+草甸、散灌 ${bushAdd.length}、野果 ${berryAdd.length}、直木/枯木 ${woodAdd.length}`);
}

// ============ 持久化 ============
function ensureDirs() {
  fs.mkdirSync(PLAYERS_DIR, { recursive: true });
}

function saveResources() {
  ensureDirs();
  persist.writeJsonAtomic(RES_FILE, { savedAt: Date.now(), resources: state.resources }, '[world] 全局资源');
}

function restoreResources() {
  if (!fs.existsSync(RES_FILE)) {
    saveResources();
    return;
  }
  try {
    const data = persist.readJson(RES_FILE, '[world] 全局资源') || {};
    if (Array.isArray(data.resources) && data.resources.length) {
      // 以地图为基准合并（地图新增资源能生效），旧资源恢复生命周期
      const saved = new Map(data.resources.map(r => [r.id, r]));
      for (const r of state.resources) {
        const s = saved.get(r.id);
        if (s) {
          r.stock = s.stock ?? r.stock;
          if (s.lifeCycle) r.lifeCycle = s.lifeCycle;
          if (s.trapState) r.trapState = s.trapState;
        }
      }
    }
    // 启动补算：离线期间生命周期照常演化
    advanceResources(Date.now(), true);
    console.log('[world] 资源状态已恢复并补算离线演化');
  } catch (e) {
    console.error('[world] 资源恢复失败：', e.message);
  }
}

function playerFile(id) {
  return path.join(PLAYERS_DIR, id.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
}

function savePlayer(player) {
  ensureDirs();
  const data = {
    id: player.id, name: player.name, role: player.role,
    // ⚠️⚠️ "分工定过了没有"必须落盘（v0.8.x 补）。漏掉它的后果：
    //   发版重启一次，全体已定过分工的玩家这个标记静默丢失 → index.js 那道
    //   `!player.roleChosen` 闸门失效 → 引导再收尾（或走我的兜底提示）时
    //   又被追问"你在族里干什么"，玩家以为流程卡住了。
    //   教训同 firstSpearAt：这类布尔记账漏了不报编译错、不报错，只静默丢。
    roleChosen: !!player.roleChosen,
    // 命名系统：avatar/gender/naming 必须落盘（重启后称呼与长相不能丢）
    avatar: player.avatar || 'walker',
    gender: player.gender || 'male',
    naming: player.naming || null,
    x: player.x, y: player.y,
    // ⚠️ 归家锚点必须落盘（v0.?.? 补）：新角色进引导时系统托管自动归家，目标就是 home 坐标。
    //   漏了它，重启/重连后载入的 player.home 为 undefined，startGoHome 回退到 nearestShelter()
    //   会抓错洞 → 归家目标跑偏、冻结栏变「家未知」。载入时若缺失，enterWorld 会用 config.newbie.home 兜底。
    home: player.home || null,
    // 多住所列表（v4 新增）：玩家走到任一 shelter 范围内即自动注册（幂等）。
    //   「回家」纯指令 → 选最近的；「回家 2」/「回家 洞名」→ 按编号或名字匹配。
    homes: player.homes || [],
    life: player.life, marks: player.marks, materials: player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, shell: 0, lime: 0, fiber: 0, clay: 0, mortar: 0 },
    inventory: player.inventory || [],
    // 已踏足过的区域名列表（首次抵达入史用；只增不减，幂等）
    visitedRegions: player.visitedRegions || [],
    task: player.task || null,
    building: player.building || null,
    craft: player.craft || null,
    manualCraft: player.manualCraft || null,
    // 学习状态机（S1 §4.1）：谁在哪道工序上做成过几次——**只增不减、不遗忘**
    craftState: player.craftState || {},
    // ⚠️⚠️ 必须落盘（v0.7.18 补）：`skills`（观察类 + steward）与 `learnedCrafts`（被教过的工艺）。
    //   漏了它们的后果是一条 P0：`skills.requireSkill` 的判据是"引导已完成且未授予 ⇒ 拦"，
    //   于是**发版重启一次，全体已完成引导的玩家失明**（观察/踏勘/兽迹/瞭望/找水全被拦），
    //   而且永远学不回来（引导已走完）。见 skills.backfillTutorialGrants 的注释。
    skills: player.skills || {},
    learnedCrafts: player.learnedCrafts || {},
    // 离线许可（S4 §3.7）：哪些可托管项被授权"一个人离线接着干"——**只增不减、不回收**
    offlinePermit: player.offlinePermit || {},
    // ⚠️ S5 狩猎侧**离合**托管（repairTask / ballHaulTask / allocTask）**有意不落盘**：
    //    它们在线专属、`leaveWorld` 必清（permit.CLUTCH）。若落盘，重启后就会把
    //    "人在跟前才走得动"的活计变成"离线还在跑"，与离合语义相抵。
    // 割肉时刻（v0.5.1）：分割按真实时间限速，故须跨重启保留
    carveAt: player.carveAt || 0,
    // ⚠️ C4 判据（方案 A）：上一次猎杀"群里还有幼崽的育龄母兽"的时刻（0 = 从没犯过）。
    //   神经元 selective_hunt_hint 靠它起克制念头——**不落盘 = 每次发版重启就忘干净**，
    //   而这件事恰恰要跨若干天才有意义（窗口见 config.ecosystem.selectiveHuntWindowDays）。
    selectiveKillAt: player.selectiveKillAt || 0,
    // ⚠️⚠️ QQ-3 两个「首次保底」的记账（QQ-11 取证查出，2026-09-26）：
    //   头一根石矛 / 第一次扎中 / 第一次放倒 三个时刻（0 = 还没有）。
    //   `!player.firstSpearAt` 判的就是"还没打过 ⇒ 给保底"，所以**这三个必须落盘**——
    //   不落盘的后果是：「首矛免崩裂」与「第一次扎中之前每矛必中」两个保底
    //   **每重登一次就重新生效**（发版重启一次就白送一次），而且没有任何日志会告诉你。
    //   取证实测：内存里赋了值、`savePlayer` 也调了，三个键从来没上过磁盘。
    //   ⛔ 再加"首次/上次"类记账字段，先来过一遍这张白名单 —— 漏了不报编译错、不报错，只静默丢。
    firstSpearAt: player.firstSpearAt || 0,
    firstSpearHitAt: player.firstSpearHitAt || 0,
    firstKillAt: player.firstKillAt || 0,
    // Q2 洞熊（原型 · 待作者确认）：上一次「驱熊」的时刻——协作窗按它数人头。
    //   漏了 = 发版重启人头清零，正在进行的协作散伙（写法沿 selectiveKillAt 的教训）
    lastDriveBearAt: player.lastDriveBearAt || 0,
    tutorial: player.tutorial || null,
    // 【这一趟 · 交代】上一次主动歇下时留下的那张卡片（「报告」靠它回看）。
    //   它是**角色**的记录（来源就是本文件的日志），不是玩家层的薄子——别混。
    //   ⚠️ 这里连"玩家层那个模块"的名字都不要写出来：有一条防线断言本文件**一个字都不提它**
    //      （层间不渗透）。写注释也不行——那条断言扫的是整份源码，它不认识注释。
    lastSessionReport: player.lastSessionReport || null,
    // 【登录门禁（v0.7.20）】上一趟交代的“已读时刻”——重连/重启后凭它与
    //   lastSessionReport.at 比较，判断这一份交代是否还要读（没读完 = 不能上线）。
    reportSessionReadAt: player.reportSessionReadAt || null,
    online: !!player.online,
    offlineSince: player.offlineSince || null,
    offlineSnapshot: player.offlineSnapshot || null,
    caretaker: player.caretaker || null,
    pendingNotices: player.pendingNotices || [],
    identityToken: player.identityToken || null,
    createdAt: player.createdAt, lastSeen: Date.now()
  };
  // 原子写：写 .tmp → fsync → rename。直写目标文件时，进程若在写盘中途被杀
  // （发版重启 / OOM / 容器被回收）就会留下半截 JSON，下次启动该角色凭空消失。
  persist.writeJsonAtomic(playerFile(player.id), data, `[world] 角色存档 ${player.id}`);
}

// 施工/打制进度跨重启持久化：载入存档时把起始时间戳顺延"离线时长"，
// 使真实停工期间进度冻结、回归后从离开处续作——不白送、不丢失。
// 否则 stageStartedAt 是绝对墙钟，重启后 elapsed 会把停机时长算进去，
// 玩家"凭空"多出一段施工进度（坑自己挖完 / 石斧自己打完）。
function freezeWorkDuringOffline(saved, offlineMs) {
  if (saved.building && typeof saved.building.stageStartedAt === 'number') {
    saved.building.stageStartedAt += offlineMs;
  }
  if (saved.craft && typeof saved.craft.startedAt === 'number') {
    saved.craft.startedAt += offlineMs;
  }
  // 分步工序（task，赶路/施工）与生火工序（fireTask）同样是绝对墙钟：
  // `elapsed = now - startedAt`，漏掉这两处就等于把停机时长算成工期——
  // 离线五天的角色一登录就"顺路走完"了一段远路、柴堆自己烧起来了。
  // （allocTask 不在此列：剥兽皮的活计**有意不落盘**，见 savePlayer 的字段过滤。）
  if (saved.task && typeof saved.task.startedAt === 'number') {
    saved.task.startedAt += offlineMs;
  }
  if (saved.fireTask && typeof saved.fireTask.startedAt === 'number') {
    saved.fireTask.startedAt += offlineMs;
  }
}

function loadPlayer(id) {
  const f = playerFile(id);
  if (!fs.existsSync(f)) return null;
  // 解析失败不再静默返回 null：store.readJson 会打日志并把坏文件留档为 *.corrupt，
  // 便于事后从截断的存档里捞人（原先连"有人丢了"都不知道）。
  return persist.readJson(f, `[world] 角色存档 ${id}`);
}

// ============ 食物生命周期 ============
// growing（青果）→ ripe（成熟可采）→ eaten（野兔啃食）/ rotten（腐烂）/ depleted（采尽）→ growing
function describeFoodState(res) {
  const s = res.lifeCycle?.state;
  if (res.subtype === 'fish') {
    if (s === 'active') return { state: 'active', label: '浅滩银光翻动，鱼群正在游弋', canHarvest: true };
    return { state: 'scared', label: '鱼群受惊散了，水面上只剩气泡', canHarvest: false };
  }
  switch (s) {
    case 'growing':  return { state: 'growing', label: '青果缀枝，尚不可食', canHarvest: false };
    case 'ripe':     return { state: 'ripe', label: `果实饱满，丛中${quant.plantWord(res.stock)}`, canHarvest: true };
    case 'eaten':    return { state: 'eaten', label: '被野兔啃食殆尽，地上有粪便与果柄', canHarvest: false };
    case 'rotten':   return { state: 'rotten', label: '浆果腐烂落地，散发酸甜腐味', canHarvest: false };
    case 'depleted': return { state: 'depleted', label: '已被采摘一空', canHarvest: false };
    default:         return { state: 'unknown', label: '', canHarvest: false };
  }
}

/**
 * 推进所有食物资源生命周期
 * @param {number} now - 当前时间
 * @param {boolean} silent - 启动补算时为 true（不发在线通知，只记录离线通知）
 */
function advanceResources(now = Date.now(), silent = false) {
  let changed = false;
  for (const res of state.resources) {
    // —— 燧石矿脉：缓慢风化再生（v0.6.0）——
    // 叙事承诺"过些日子风化出新的再来"，此前却无代码支撑：全图 3 块燧石采完，
    // 石矛/石斧永远瘫痪。现按 config.resources 的节奏长回来（可采空，不会凭空溢出）。
    if (res.subtype === 'flint') {
      const R = CONFIG.config.resources;
      if (R && R.flintRegrowMs > 0 && (res.stock || 0) < R.flintRegrowCap) {
        if (res.lastRegrowAt == null) { res.lastRegrowAt = now; changed = true; saveResources(); continue; }
        const steps = Math.floor((now - res.lastRegrowAt) / R.flintRegrowMs);
        if (steps > 0) {
          const before = res.stock || 0;
          res.stock = Math.min(R.flintRegrowCap, before + steps);
          res.lastRegrowAt = res.lastRegrowAt + steps * R.flintRegrowMs;
          if (res.stock !== before) {
            changed = true;
            if (!silent) notifyResourceChange(res);
          }
        }
      } else {
        res.lastRegrowAt = now;   // 满仓期间不积攒"欠账"
      }
      continue;
    }
    if (!res.lifeCycle || !res.lifeCycle.nextAt) continue;
    // 可能连续跃迁多次（长期停机）
    let guard = 0;
    while (res.lifeCycle.nextAt && now >= res.lifeCycle.nextAt && guard++ < 20) {
      changed = true;
      transitionResource(res, now);
    }
    if (changed && !silent) notifyResourceChange(res);
  }
  if (changed) saveResources();
}

/** E2：成熟浆果附近是否有活的草食兽群在啃食（按 tick 采样位置，不做精确路径追踪）。 */
function herdGrazePressureAt(x, y) {
  if (!fauna || !fauna.state || !Array.isArray(fauna.state.herds)) return false;
  const r2 = GRAZE_PRESSURE_PX * GRAZE_PRESSURE_PX;
  for (const h of fauna.state.herds) {
    if (!h || h.status === 'gone') continue;
    if (!GRAZER_KINDS.has(h.kind)) continue;
    if ((h.count || 0) <= 0) continue;
    const dx = (h.x || 0) - (x || 0), dy = (h.y || 0) - (y || 0);
    if (dx * dx + dy * dy <= r2) return true;
  }
  return false;
}

function transitionResource(res, now) {
  const sc = TIME_SCALE;
  const lc = res.lifeCycle;
  const season = (fauna && fauna.seasonOf) ? fauna.seasonOf(now) : 'summer';
  // 鱼汛：scared → active（汛期回游）。
  //   E2：枯水季（秋冬）受惊的鱼群不立刻回游——续挂 FISH_DRY_EXTEND_MS 后按当时季节再判，
  //       等汛期（春夏）才回到 active；active 后 nextAt=null，不再自动跃迁（行为同前）。
  if (res.subtype === 'fish') {
    if (season === 'autumn' || season === 'winter') {
      lc.state = 'scared';
      lc.since = now;
      lc.nextAt = now + FISH_DRY_EXTEND_MS * sc;
      return;
    }
    lc.state = 'active';
    lc.since = now;
    lc.nextAt = null;
    return;
  }
  switch (lc.state) {
    case 'growing': {
      // 冬枯：青果跨冬不结果，停摆到开春再判（state 仍是 growing，文案沿用"青果缀枝"）
      if (season === 'winter') {
        lc.state = 'growing';
        lc.since = now;
        lc.nextAt = now + BERRY_WINTER_STALL_MS * sc;
        res.stock = 0;
        break;
      }
      lc.state = 'ripe';
      lc.since = now;
      lc.nextAt = now + BERRY_RIPE_WIN_MS * sc * ((BERRY_SEASON.ripeMult[season] != null) ? BERRY_SEASON.ripeMult[season] : 1);
      res.stock = res.maxStock || 5;
      break;
    }
    case 'ripe': {
      // 成熟窗口结束：被（野兔 + 附近草食兽群）啃食，或自然腐烂。
      //   E2：兽群在侧时 eaten 概率在 HARE_EATEN_RATE 上叠加 GRAZE_EATEN_BOOST（封顶）。
      const pressured = herdGrazePressureAt(res.x, res.y);
      let eatenProb = HARE_EATEN_RATE;
      if (pressured) eatenProb = Math.min(GRAZE_EATEN_CAP, eatenProb + GRAZE_EATEN_BOOST);
      lc.state = (Math.random() < eatenProb) ? 'eaten' : 'rotten';
      lc.since = now;
      // 恢复期随季节；兽群啃食+践踏后恢复略慢（×1.3）。
      const recMult = (BERRY_SEASON.recoverMult[season] != null) ? BERRY_SEASON.recoverMult[season] : 1;
      lc.nextAt = now + BERRY_RECOVER_MS * sc * recMult * (pressured ? 1.3 : 1.0);
      res.stock = 0;
      break;
    }
    case 'eaten':
    case 'rotten':
    case 'depleted': {
      lc.state = 'growing';
      lc.since = now;
      const growMult = (BERRY_SEASON.growMult[season] != null) ? BERRY_SEASON.growMult[season] : 1;
      lc.nextAt = now + BERRY_GROW_MS * sc * growMult;
      res.stock = 0;
      break;
    }
  }
}

/**
 * 资源状态变化 → 通知所有"记录过"该资源的玩家
 * 在线即时推送；离线写入 pendingNotices，上线时送达
 */
function notifyResourceChange(res) {
  const info = describeFoodState(res);
  const notice = {
    type: 'resource',
    ts: Date.now(),
    text: `【荒原变迁】你记录过的「${res.name}」：${info.label}。`
  };
  for (const p of state.players.values()) {
    const m = p.marks.confirmed.find(mk => mk.id === res.id);
    if (m) {
      p.socket?.emit('world:notice', notice);
      // 同步快照，避免该玩家下次回归时收到重复变迁通知
      m.foodState = res.lifeCycle.state;
    }
  }
  // 离线玩家：写入存档（遍历存档目录代价大，简化为只处理曾在线的内存玩家；
  // 长期离线通知在玩家上线时由 enterWorld 对比资源快照生成）
}

// ============ 玩家进入世界 ============
function generatePlayerId() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function globalDedupeName(name) {
  // state.players 含全部角色（在线 + 离线托管 + 重启加载），一人一名在此查重即可
  const used = new Set([...state.players.values()].map(p => p.name));
  if (!used.has(name)) return name;
  let i = 2;
  while (used.has(name + '_' + i)) i++;
  return name + '_' + i;
}

/**
 * 玩家进入世界（建立角色 / 重连顶替 / 离线托管回归）
 * @returns {{ok:boolean, isNew:boolean, player:object, report:object, notices:Array, briefing:object}}
 */
//   【命名系统】线上玩家不输入名字（player:enter 只给 avatar/gender）；新角色 name=null，由族人称呼。
//   但 enterWorld 仍可选接 `name`——给种子/老档/验证器手搓角色用：显式给名即视为"已有称呼"，
//   跳过社会命名流程。线上真实玩家不传 name，行为与命名系统定案一致（name=null）。
function enterWorld(socket, { playerId, avatar, gender, token, name } = {}) {
  // 0) 【令牌为准】带 token 时，只有"本令牌绑定的活角色"才允许按 playerId 回归。
  //    ⚠️ 客户端换身份 / 清档后可能残留陈旧的 localStorage.mud_player_id（上一条命或别的身份留下的）。
  //    若不纠正：step 1 会命中那个旧角色并 return，`bindCharacter` 永远走不到 ⇒ 新身份指针一直为空，
  //    玩家点了「睁眼入世」却没反应/又冒出旧角色。这里把"无主 / 异主"的 playerId 一律作废，
  //    交给下方"一人一活"校验或新建流程（它们各自会正确处理捆绑）。
  if (token && playerId) {
    const rec = identities.peekIdentity(String(token).trim());
    const boundToMe = rec && rec.livingCharacterId === playerId;
    if (!boundToMe) playerId = null;
  }
  // 1) 世界中已有该角色：在线重连（顶替旧连接）或离线托管中（回归）
  if (playerId && state.players.has(playerId)) {
    const exist = state.players.get(playerId);
    // 老角色兜底：补 avatar/gender/naming（命名系统上线前的存档没有这些字段）
    if (!exist.avatar) exist.avatar = 'walker';
    if (!exist.gender) exist.gender = 'male';
    naming.initNaming(exist);
    // 老角色兼容：补 home 字段（新角色创建时已写入，老档没有）
    if (!exist.home) {
      const nb = CONFIG.config.newbie?.home;
      if (nb) exist.home = { ...nb };
      else {
        const s = nearestShelter(exist.x, exist.y).shelter;
        if (s) exist.home = { x: s.x + s.width / 2, y: s.y + s.height / 2 };
      }
    }
    // 老角色兼容：补 homes 数组（v4 新增），从 home 推导首个默认家
    if (!Array.isArray(exist.homes) || exist.homes.length === 0) {
      if (exist.home) {
        exist.homes = [{
          id: 'home_1',
          name: '家',
          x: exist.home.x, y: exist.home.y
        }];
      } else {
        exist.homes = [];
      }
    }
    if (exist.online) {
      // 重连/多标签页顶替：旧连接解除角色绑定，避免旧连接断开时误触离场
      if (exist.socket?.data) exist.socket.data.playerId = null;
      exist.socket = socket;
      return { ok: true, isNew: false, player: publicPlayer(exist), report: observe(exist.id).report, notices: [], reconnected: true };
    }
    // 离线回归：收回托管，位置保持在托管期间的真实落点
    const offlineMs = Date.now() - (exist.offlineSince || exist.lastSeen || Date.now());
    exist.caretaker = null;
    exist.task = null;
    exist.pendingConfirm = null;
    exist.socket = socket;
    // 对比已记录食物资源的状态变化，生成变迁提醒；回写 foodState 防止重复提醒
    const notices = [];
    let foodStateChanged = false;
    for (const m of exist.marks.confirmed) {
      const res = state.resources.find(r => r.id === m.id);
      if (res?.lifeCycle && m.foodState && m.foodState !== res.lifeCycle.state) {
        const info = describeFoodState(res);
        notices.push({ type: 'resource', ts: Date.now(), text: `【荒原变迁】你记录过的「${res.name}」：${info.label}。` });
        m.foodState = res.lifeCycle.state;
        foodStateChanged = true;
      }
    }
    // 肉食储备 → 解锁"高级托管"
    const MEAT_KINDS = ['meat', 'rabbit', 'badger', 'fish', 'dried_meat', 'half_dried'];
    const meatStocked = (exist.inventory || []).some(i => i.type === 'food' && MEAT_KINDS.includes(i.kind) && (i.portions || 0) > 0);
    const briefing = life.generateBriefing(exist.life, {
      offlineMs, name: exist.name || '族人', before: exist.offlineSnapshot || null, advanced: meatStocked
    });
    // 【这一趟 · 交代】回归简报上捎半句提示：走之前交代过的事，敲「报告」能翻回来。
    //    （与玩家层那条 `Hint` 同一个位置、同一个用意：把入口教给玩家，不靠他自己发现。）
    if (exist.lastSessionReport) briefing.reportHint = sessionReport.T.reviewHint;

    // ===== 登录门禁（v0.7.20 · 用户定案）=====
    //   谁读完了谁才可以游戏；没读完报告的人不能上线。
    //   顺序：上一趟的交代（lastSessionReport）→ 生存日志（离线简报）；读完最后一份
    //   的那一刻才是真正睁眼（online=true）——在那之前角色**不算上线**（指令被 world.command 拒绝）。
    //   已读判定：`reportSessionReadAt` 刻在存档里（"这一份交代我看过了"）；
    //   简报每次离线重新生成，读完即过（offlineSince 清空后重连不再触发）。
    const sessionUnread = exist.lastSessionReport && (!exist.reportSessionReadAt || exist.lastSessionReport.at > exist.reportSessionReadAt);
    const gateSession = sessionUnread ? {
      at: exist.lastSessionReport.at,
      title: exist.lastSessionReport.title,
      lines: exist.lastSessionReport.lines || []
    } : null;
    const gateBriefing = offlineMs > 0 ? briefing : null;
    const pendingRead = (gateSession || gateBriefing) ? {
      step: gateSession ? 'session' : 'briefing',
      total: (gateSession ? 1 : 0) + (gateBriefing ? 1 : 0),
      session: gateSession,
      briefing: gateBriefing
    } : null;
    if (pendingRead) {
      // 未读完：角色挂起（不算上线），等玩家逐份读完
      exist.pendingRead = pendingRead;
      exist.online = false;
      exist._gateNotices = notices;   // 荒原变迁等真正睁眼时再送达
      exist.offlineSince = null;
      exist.offlineSnapshot = null;
      if (foodStateChanged) savePlayer(exist);
      console.log(`[enter] ${exist.name} 从荒原回归（托管 ${life.formatDuration(offlineMs)}），带未读报告，进入登录门禁`);
      return { ok: true, isNew: false, player: publicPlayer(exist), pendingRead };
    }

    // 无未读报告：照常睁眼
    exist.online = true;
    // 【这一趟 · 交代】回归 = 新的一趟开始：会话起点与动静缓冲一起重开。
    //   上一趟的交代已经刻在 `lastSessionReport` 里（由 stewardLeave 落定），不受影响。
    exist.onlineSince = Date.now();
    exist._sessionEvents = [];
    exist.offlineSince = null;
    exist.offlineSnapshot = null;
    if (foodStateChanged) savePlayer(exist);
    console.log(`[enter] ${exist.name} 从荒原回归（托管 ${life.formatDuration(offlineMs)}），在线 ${onlineCount()}`);
    return {
      ok: true, isNew: false, player: publicPlayer(exist),
      report: observe(exist.id).report, notices, briefing
    };
  }

  // 2) 存档存在但内存缺失（兜底：正常情况下 init 已加载全员）
  let saved = playerId ? loadPlayer(playerId) : null;

  let player;
  let isNew = false;
  const notices = [];

  if (saved) {
    // 兜底回归：按存档重建并补算离线代谢（策略感知，与 loadAllPlayers 同一条路径）
    const offlineMs = Date.now() - (saved.lastSeen || Date.now());
    // ⚠️ 与 loadAllPlayers 同序：技能/教程缺省 + 补齐必须**早于** settleOfflineLife ——
    //   托管策略要读 `skills.steward`，顺序反了就会按错的策略补算离线代谢。
    saved.skills = saved.skills || {};
    saved.learnedCrafts = saved.learnedCrafts || {};
    saved.craftState = saved.craftState || {};
    saved.offlinePermit = saved.offlinePermit || {};
    skills.backfillTutorialGrants(saved);
    settleOfflineLife(saved, offlineMs);
    freezeWorkDuringOffline(saved, offlineMs); // 施工/打制进度冻结停机时长
    player = {
      ...saved,
      online: true,
      socket,
      marks: { seenSpecies: [], confirmed: [], suspected: [], path: [], playerNotes: [], ...(saved.marks || {}) },
      beastTrail: saved.beastTrail || { samples: [], confirmed: false, bends: [], trail: [], herdId: null },
      pendingConfirm: null,
      task: null,
      inventory: backfillItemUids(saved.inventory || []),   // M02：老档逐条幂等补 uid（已有保留）
      building: saved.building || null,
      craft: saved.craft || null,
      manualCraft: saved.manualCraft || null,
      craftState: saved.craftState || {},   // 学习状态机（老存档缺省空）
      skills: saved.skills || {},           // 观察类技能 + steward（老存档缺省空，已在上方补齐）
      learnedCrafts: saved.learnedCrafts || {},  // 被教过的工艺（老存档缺省空）
      offlinePermit: saved.offlinePermit || {},   // 离线许可（S4；老存档缺省空 = 全未解锁）
      visitedRegions: Array.isArray(saved.visitedRegions) ? saved.visitedRegions : [],  // 区域足迹（老存档缺省空）
      carveAt: saved.carveAt || 0,   // 割肉限速的起点（1:1 真实时间；离线期间照样在攒额度）
      tutorial: saved.tutorial || null,
      caretaker: null,
      offlineSince: null,
      offlineSnapshot: null,
      pendingNotices: [],
      // 【这一趟 · 交代】兜底回归同样是"新的一趟"（老存档没有这两个字段，缺省即可）
      onlineSince: Date.now(),
      _sessionEvents: []
    };
    state.players.set(player.id, player);
    // 老角色兼容：补 home 字段（持久化前的老档 / 未落盘 home 的存档没有该字段）。
    //   优先用配置的新手家锚点；配置缺失时回退到最近 shelter——与内存态回归路径（enterWorld 顶部）同口径。
    if (!player.home) {
      const nb = CONFIG.config.newbie?.home;
      if (nb) player.home = { ...nb };
      else {
        const s = nearestShelter(player.x, player.y).shelter;
        if (s) player.home = { x: s.x + s.width / 2, y: s.y + s.height / 2 };
      }
    }
    // 老角色兜底：命名系统上线前的存档没有 avatar/gender/naming 字段
    if (!player.avatar) player.avatar = 'walker';
    if (!player.gender) player.gender = 'male';
    naming.initNaming(player);
    // 【S4 §3.7 第 5 条】兜底回归：存档里带来的"未解锁活计"一律中止——与 leaveWorld 同一条口径。
    //   （正常路径下 leaveWorld 已清过；这里兜的是"停机期间被人为改过存档 / 老存档"这类边角。）
    permit.suspendUnpermitted(player, (text) => life.recordLifeEvent(player.life, 'event', text));
  } else {
    // 身份一人一活校验：带 token 新建时，若该身份仍指着一个活角色 → 拒绝新建
    if (token) {
      const rec = identities.claimIdentity(token);
      if (rec.living) {
        const lp = state.players.get(rec.living);
        if (lp && !lp.life.dead) {
          return { ok: false, error: '你在荒原上还有个活着的人……' };
        }
        identities.clearCharacter(token, null); // 指针已失效（角色已死却没清干净），复位
      }
      // 【死因约束 / v0.7.21】恶意死亡 → 约束窗口内不许诞生新角色（自然死无冷却，直接放行）。
      // ⚠️ `death.enforce === false`（当前定案）时 **一律放行**，并**就地解禁**残留限制：
      //   否则"营运期打开过、后来关掉"会把当时的受限身份锁在门外，直到原窗口自然到期
      //   （受限身份建不了号 ⇒ 死不了 ⇒ `clearCharacter` 那条归零路径永远走不到）。
      // 真值唯一来源永远是 `config.death.enforce`；接口与调用**刻意保留**，
      //   将来接运营策略（点卡）时这一段不必重写。
      const rs = identities.rebirthStatus(token);
      if (rs.restricted) {
        if (CONFIG.config.death.enforce) {
          return { ok: false, error: rebirthRestrictionText(rs.reason) };
        }
        identities.clearRestriction(token);
      }
    }
    // 新角色：在半成品洞（离群者的初始锚点）附近随机出生
    // 排除所有完整洞的矩形（出生不在完整洞里）
    isNew = true;
    // 【诞生锚点 = 家（西风荒洞）】新角色只在 home 周围随机诞生，
    //   保证"到家时正好学完外面指令"（诞生圈半径 = 步速 × 总引导时长）。
    //   ⛔ 不再用所有半成洞作锚点：否则玩家可能诞生在别的半成洞旁，距 home 上千像素，ETA 失真。
    const homeAnchor = CONFIG.config.newbie?.home
      ? { x: CONFIG.config.newbie.home.x, y: CONFIG.config.newbie.home.y }
      : null;
    const halfBuiltCenters = state.shelters
      .filter(s => s.halfBuilt)
      .map(s => ({ x: s.x + s.width / 2, y: s.y + s.height / 2, shelter: s }));
    const fullShelters = state.shelters.filter(s => !s.halfBuilt);
    const excludeRects = fullShelters.map(s => ({ x: s.x, y: s.y, width: s.width, height: s.height }));
    // ⛔ radius 必须用 config.newbie.spawnRadiusPx（由步速×总引导时长推导）
    const NEWBIE_SPAWN_RADIUS = CONFIG.config.newbie?.spawnRadiusPx || 243;
    const spawnOpts = homeAnchor
      ? { anchors: [homeAnchor], radius: NEWBIE_SPAWN_RADIUS, excludeRects }
      : (halfBuiltCenters.length > 0
          ? { anchors: halfBuiltCenters, radius: NEWBIE_SPAWN_RADIUS, excludeRects }
          : { excludeRects });
    const spawn = explore.randomSpawnPosition(WORLD_W, WORLD_H, null, spawnOpts);
    // 【命名系统】创建角色不输入名字：name=null，由别的族人观察后给称呼（avatar/gender 决定长相）
    const newAvatar = ['spear', 'gather', 'grind', 'fire', 'scout', 'walker'].includes(avatar) ? avatar : 'walker';
    const newGender = (gender === 'female') ? 'female' : 'male';

    // 预点亮 marks：就近完整洞 + 起点 200px 内的资源 + 300px 内的地标
    const initialConfirmed = [];
    const nearShelter = nearestShelter(spawn.x, spawn.y).shelter;
    if (nearShelter) {
      initialConfirmed.push({
        id: nearShelter.id, type: 'cave', x: nearShelter.x, y: nearShelter.y,
        name: nearShelter.name, foodState: null, recordedAt: Date.now()
      });
    }
    // 再把玩家出生点附近的完整洞也加进去（避免只有一个）
    for (const sh of fullShelters) {
      if (sh === nearShelter) continue;
      if (explore.distancePx(spawn.x, spawn.y, sh.x + sh.width / 2, sh.y + sh.height / 2) < 400) {
        initialConfirmed.push({
          id: sh.id, type: 'cave', x: sh.x, y: sh.y,
          name: sh.name, foodState: null, recordedAt: Date.now()
        });
      }
    }
    // 起点 200px 内的资源（泉水/浆果/燧石/枯木/鱼汛）→ 自动标记
    const NEAR_RADIUS = 200;
    for (const r of state.resources) {
      if (!['spring', 'berry', 'flint', 'wood', 'fish'].includes(r.subtype)) continue;
      const d = explore.distancePx(spawn.x, spawn.y, r.x, r.y);
      if (d < NEAR_RADIUS) {
        initialConfirmed.push({
          id: r.id, type: r.subtype, x: r.x, y: r.y,
          name: r.name, foodState: r.lifeCycle?.state || null, recordedAt: Date.now()
        });
      }
    }
    // 起点 300px 内的命名地标
    for (const lm of state.landmarks) {
      if (explore.distancePx(spawn.x, spawn.y, lm.x, lm.y) < 300) {
        initialConfirmed.push({
          id: lm.id, type: 'landmark', x: lm.x, y: lm.y,
          name: lm.name, foodState: null, recordedAt: Date.now()
        });
      }
    }

    player = {
      id: generatePlayerId(),
      name: null,          // 【命名系统】新角色没有名字，由族人观察后给称呼
      avatar: newAvatar,   // 头像标识（持矛/采果/磨石/守火/望风/负重）
      gender: newGender,   // 'male' | 'female'
      role: 'member',     // 分工后置：开局一律 member，引导收尾或「转职」再选
      facing: '北',   // 朝向：相对方位系统的基准（DIRECTIONS 键）；北=洞内朝外默认值
      x: spawn.x, y: spawn.y,
      // 【回家锚点】新角色的家 = 配置的半成品洞中心（newbie.home）。
      //   "回家"指令直接朝 home 坐标走；"到家时间" = 距离 / 步速。
      //   老角色（无 home 字段）兼容：在首次 observe 时从最近 shelter 推导。
      home: CONFIG.config.newbie?.home ? { ...CONFIG.config.newbie.home } : null,
      // 新手默认有一所家（配置的 home 锚点）；走别的洞会自动注册到 homes
      homes: CONFIG.config.newbie?.home ? [{
        id: 'home_1', name: '家',
        x: CONFIG.config.newbie.home.x, y: CONFIG.config.newbie.home.y
      }] : [],
      life: life.createLifeState({ startAgeMs: randomSpawnAgeMs() }),
      marks: {
        confirmed: initialConfirmed,
        suspected: [],
        path: [{ x: spawn.x, y: spawn.y }],
        seenSpecies: [],
        playerNotes: []
      },
      pendingConfirm: null,
      task: null,
      inventory: [],
      building: null,
      craft: null,
      craftState: {},   // 学习状态机（§4.1）：{ [工序]: { madeCount, lastMadeAt, lastTaughtAt, taughtBy } }
      privateSkills: {}, // F7 私有技能（docs/07）：{ [skillKey]: { skill, ownerId, name, desc, materials, stages, boost, madeCount, taughtTo } }——知识不跨角色
      privateResearch: { trials: 0, gathered: {} }, // F7 试错门槛：亲手采集/加工成功次数（真实投入，不弹数字）
      learnedCrafts: {}, // 工艺"被教"知识（skills.js）：{ [工序]: { learnedAt, taughtBy } }，与 madeCount 并存
      skills: {},       // 观察类技能（skills.js）：{ [技能key]: { learnedAt, taughtBy } }
      offlinePermit: {}, // 离线许可（S4 §3.7）：{ [可托管项]: true }，默认全未解锁
      visitedRegions: [], // 已踏足区域名列表（首次抵达入史；只增不减）
      roleChosen: false, // 是否已在引导后选定分工（选定后仍可 转职）
      tutorial: null, // 由 enterWorld 返回后再初始化（确保角色已存入 state）
      caretaker: null,
      offlineSince: null,
      offlineSnapshot: null,
      pendingNotices: [],
      online: true,
      // 【这一趟 · 交代】会话起点 + 动静缓冲（不落盘；见 noteSessionEvent 注释）
      onlineSince: Date.now(),
      _sessionEvents: [],
      lastSessionReport: null,
      createdAt: Date.now(),
      lastSeen: Date.now(),
      socket
    };
    player.life.inShelter = false;
    state.players.set(player.id, player);
    // 【新手自动归家】新角色一进引导就由系统托管朝家走，途中依次学完外面指令；
    //   到家时正好学完（诞生圈半径 = 步速 × 总引导时长，见 config.newbie）。
    if (CONFIG.config.newbie?.home) {
      // 自动归家启动失败时记日志而非静默吞掉——否则归家失效无任何痕迹
      // （曾因 startGoHome 作用域不可见而静默失败，玩家永远走不到家）。
      try { startGoHome(player); } catch (e) { console.warn('[enter] 自动归家启动失败（不影响出生）：', e && e.message, e && e.stack); }
    }
    naming.initNaming(player);   // 命名系统：初始化称呼状态（pending/history/consensus）
    // 显式给名（种子/老档/验证器）：视为"已有称呼"，直接落 player.name（不再走社会命名）。
    //   线上真实玩家不传 name ⇒ player.name 保持 null，由族人观察后给称呼（命名系统定案）。
    if (name) player.name = globalDedupeName(String(name).trim());
    if (token) {
      identities.bindCharacter(token, player.id);
      player.identityToken = token;
    }
    savePlayer(player);
    // —— Level D-1: 新族人降临入史（type:'world'）——
    // 只记"首次创建角色"这一遭；老角色回归不记账。
    // 显式给名者（种子/老档/测试）入史提名；线上无名新角色还没有称呼，故用泛称。
    try {
      chronicle.recordWorldEvent({
        type: 'world',
        text: player.name
          ? `「${player.name}」带着一捧火种，到荒原上来了。`
          : `远方来了新的族人，带着一捧火种。`,
        ts: Date.now(),
        meta: { event: 'new_player', playerId: player.id },
      });
    } catch (err) { console.warn(`[world] 新族人入史失败：${err.message}`); }
  }

  const obs = observe(player.id);
  // 肉食储备 → 解锁高级托管（仅对回归成员有意义）
  const MEAT_KINDS = ['meat', 'rabbit', 'badger', 'fish', 'dried_meat', 'half_dried'];
  const inv = player.inventory || saved?.inventory || [];
  const meatStocked = inv.some(i => i.type === 'food' && MEAT_KINDS.includes(i.kind) && (i.portions || 0) > 0);
  const briefing = life.generateBriefing(player.life, {
    offlineMs: isNew ? 0 : Date.now() - (saved?.lastSeen || Date.now()),
    isNewMember: isNew,
    name: player.name || '族人',   // 新角色还没名字，单人系统简报里用泛称（不显示称呼）
    advanced: meatStocked && !isNew
  });
  return {
    ok: true, isNew, player: publicPlayer(player),
    report: { ...obs.report, life: obs.life, marks: obs.marks },
    notices, briefing
  };
}

/**
 * 登录门禁 · 报告阅读推进（v0.7.20 · 用户定案）
 * 按顺序读：上一趟的交代 → 生存日志；读完最后一份的那一刻才真正睁眼（online=true）。
 * @returns {ok:false,error} | {ok:true,next:{step,index,total,session?,briefing?}}
 *          | {ok:true,done,report,notices,briefing}
 */
function advanceReportGate(playerId, which) {
  const p = state.players.get(playerId);
  if (!p || !p.pendingRead) return { ok: false, error: '眼下没有待读的报告。' };
  const pr = p.pendingRead;
  if (pr.step === 'session' && which === 'session') {
    p.reportSessionReadAt = Date.now();
    pr.step = pr.briefing ? 'briefing' : null;
  } else if (pr.step === 'briefing' && which === 'briefing') {
    pr.step = null;
  } else {
    return { ok: false, error: '得按先后把报告读完——上一趟的交代在前，生存日志在后。' };
  }
  if (pr.step) {
    return {
      ok: true,
      next: {
        step: pr.step,
        index: pr.step === 'briefing' ? 2 : 1,
        total: pr.total,
        session: pr.step === 'session' ? pr.session : null,
        briefing: pr.step === 'briefing' ? pr.briefing : null
      }
    };
  }
  // 全部读完 → 真正睁眼（用户定案：读完报告的那一刻才是登录时刻）
  const briefing = pr.briefing;
  const notices = p._gateNotices || [];
  p._gateNotices = null;
  p.pendingRead = null;
  p.online = true;
  p.onlineSince = Date.now();
  p._sessionEvents = [];
  savePlayer(p);
  console.log('[enter] ' + p.name + ' 读完报告，真正睁眼，在线 ' + onlineCount());
  return { ok: true, done: true, player: publicPlayer(p), report: observe(p.id).report, notices, briefing };
}

/**
 * 玩家下线（角色不下线）：留在世界由托管接管（归洞/补给/休息）
 */
function leaveWorld(playerId) {
  const player = state.players.get(playerId);
  if (!player || !player.online) {
    // 【登录门禁】报告没读完就断线：视同离场（角色回到托管 / 原地冻结），
    //   下次回归接着读未读的部分（已读标记 reportSessionReadAt 已在推进时落盘）。
    if (player && player.pendingRead) {
      player.pendingRead = null;
      player._gateNotices = null;
      player.socket = null;
      player.offlineSince = Date.now();
      player.offlineSnapshot = life.snapshot(player.life);
      permit.suspendUnpermitted(player, (text) => life.recordLifeEvent(player.life, 'event', text));
      startCaretakerIfAllowed(player);
      savePlayer(player);
      return player;
    }
    return null;
  }
  player.online = false;
  player.socket = null;
  player.pendingConfirm = null;
  player.lastSeen = Date.now();
  // 【学习系统 S1】人一走，教学会话就该散（会话只在"同坐标 + 同时在线"下成立，§4.2）
  learn.onLeave(player);
  player.offlineSince = Date.now();
  player.offlineSnapshot = life.snapshot(player.life);
  // 【学习系统 S4 §3.7 第 5 条】离线许可：**未解锁的玩家指派活计，人一走即中止**（未完成作废）。
  //   已解锁的不动 —— 留给下面的 caretaker 接着推进，那才是"线下托管"本身。
  //   ⚠️ 顺序要紧：必须在启动托管之前 —— 它的 `finish_task` 分支判的是 `player.task` 在不在，
  //      先中止再启动，它才会正确地转成"归洞 / 休息"，而不是接着跑一趟本该撂下的路。
  permit.suspendUnpermitted(player, (text) => life.recordLifeEvent(player.life, 'event', text));
  startCaretakerIfAllowed(player);   // 【基础托管】没托付给族里 ⇒ 不启动（见 hostingPolicyFor）
  savePlayer(player);
  return player;
}

/** 当前在线（真人接管中）角色数 */
function onlineCount() {
  let n = 0;
  for (const p of state.players.values()) if (p.online) n++;
  return n;
}

function publicPlayer(p) {
  return {
    id: p.id, name: p.name, role: p.role,
    // v0.7.17 P4：分工后置 —— 前端据此判断"是否已选活计"（未选时开局不谎报分工）
    roleChosen: !!p.roleChosen,
    // 命名系统：avatar/gender 决定长相；claimedName 是族人给的称呼（未认领时为 null）
    avatar: p.avatar || 'walker',
    gender: p.gender || 'male',
    claimedName: (p.naming && p.naming.claimedName) || null,
    x: Math.round(p.x), y: Math.round(p.y),
    facing: p.facing || '北',
    // 回家锚点：前端据此计算"到家时间"和"回家"按钮逻辑
    home: p.home || null,
    life: life.describeLife(p.life),
    marks: p.marks
  };
}

/** 选定 / 转换分工（v0.7.17 · P4）：引导收尾提示一次；之后「转职」随时可改，无代价。 */
function setRole(playerId, role) {
  const p = state.players.get(playerId);
  if (!p) return { ok: false, error: 'not_in_world' };
  const allowed = ['scout', 'crafter', 'spearer', 'leader', 'member'];
  if (!allowed.includes(role)) return { ok: false, error: '没有这种分工。' };
  p.role = role;
  p.roleChosen = true;
  savePlayer(p);
  return { ok: true, role };
}

// ============ 观察报告 ============
/** 是否在任意完整岩洞庇护区内（多洞版，含主洞） */
function inCave(x, y) {
  for (const sh of state.shelters) {
    if (sh.halfBuilt) continue; // 半成品洞不算
    if (x >= sh.x && x <= sh.x + sh.width &&
        y >= sh.y && y <= sh.y + sh.height) return true;
  }
  return false;
}

/** 查找玩家所在的岩洞（洞内返回该洞，洞外返回 null） */
function whichCave(x, y) {
  for (const sh of state.shelters) {
    if (sh.halfBuilt) continue;
    if (x >= sh.x && x <= sh.x + sh.width &&
        y >= sh.y && y <= sh.y + sh.height) return sh;
  }
  return null;
}

/** 玩家到最近完整岩洞的距离（px），及那个洞 */
function nearestShelter(px, py) {
  let best = null, bestDist = Infinity;
  for (const sh of state.shelters) {
    if (sh.halfBuilt) continue; // 半成品洞不算真正的庇护所
    const dx = Math.max(sh.x - px, 0, px - (sh.x + sh.width));
    const dy = Math.max(sh.y - py, 0, py - (sh.y + sh.height));
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < bestDist) { bestDist = d; best = sh; }
  }
  return { shelter: best, dist: bestDist };
}

// 玩家到洞穴矩形最近边的距离（px），用于判断"靠近洞穴"（兼容旧接口，默认主洞）
function shelterDist(px, py, sh) {
  const target = sh || state.shelter;
  if (!target) return Infinity;
  const dx = Math.max(target.x - px, 0, px - (target.x + target.width));
  const dy = Math.max(target.y - py, 0, py - (target.y + target.height));
  return Math.sqrt(dx * dx + dy * dy);
}

/** 把"听来的传说"转为亲历确认（点亮全名），返回提示文案或 null */
function confirmSuspected(player, id) {
  const idx = player.marks.suspected.findIndex(m => m.id === id);
  if (idx === -1) return null;
  const [m] = player.marks.suspected.splice(idx, 1);
  return `你认出来了——这就是${m.from ? `${m.from}说过的` : '传闻中的'}「${m.name}」。`;
}

/**
 * 观察当前位置可视范围（双层报告 + 食物周期 + 其他玩家踪迹）
 */
// ============ L1/L2 完备化：换季突变强度（SEASONAL_SHIFT 的数据源）============
/**
 * 换季突变强度 [0,1]：看"未来 N 天气温会变多少"。
 * 季中几乎为 0（气温平稳），换季前后冲到满档——这正是"该换做法了"的世界信号。
 * 【口径】走 life.ambientTempC（摄氏）；饱和值读 config.climate，不许写死。
 * @param {number} y 地图 y 坐标（南北不同）
 * @param {number} nowMs
 */
function seasonalShiftAt(y, nowMs) {
  const C = CONFIG.config.climate || {};
  const days = C.seasonalLookaheadDays || 30;
  const sat = C.seasonalSwingSaturationC || 18;
  const c0 = life.ambientTempC(nowMs, y);
  const c1 = life.ambientTempC(nowMs + days * 24 * 3600 * 1000, y);
  return Math.max(0, Math.min(1, Math.abs(c1 - c0) / sat));
}

function observe(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { report: { tactical: [], survival: [] } };

  const night = explore.isNight();
  const shelter = player.life.inShelter || inCave(player.x, player.y);

  // 【v4 多住所 mechanic】玩家在 shelter 范围内 → 自动注册为落脚点（幂等）
  //   触发条件：inCave() 判定在洞内 / 或最近 shelter 的距离 < 50px
  ensureHomesRegistered(player);

  // 复用 explore 的基础报告（天色/资源方位/地形/技巧）—— 方位一律按相对玩家身体翻译
  const rel = {
    relativize: (ex, ey) => bearing.relativeBearingText(player.facing, player.x, player.y, ex, ey, { now: Date.now() })
  };
  const report = explore.generateVisibleReport(player.x, player.y, state.resources, state.regions, { night, shelter }, rel);
  // 【对象认定依据】本次观察到的命名对象清单（人/兽群/资源/火堆/地标/地形）：
  //   每项带"心里的名字"（token）；有意义（可食/可猎/有人/文化）→ 特征名，
  //   没意义 → 通用名。前端可据此短指代渲染（"你心里记着：溪边的象群、那丛浆果……"）。
  const objects = [];

  const rangeM = explore.visibleRangeM({ night, shelter });
  const rangePx = rangeM / explore.PX_PER_METER * 2;

  // 命名地标：亲到可视范围内自动点亮（亲眼所见才算数）
  for (const lm of state.landmarks) {
    const d = explore.distancePx(player.x, player.y, lm.x + 8, lm.y + 8);
    if (d > rangePx) continue;
    const isNew = recordDiscovery(player, {
      id: lm.id, type: 'landmark', x: lm.x, y: lm.y, name: lm.name,
      desc: lm.desc, foodState: null
    });
    if (isNew) {
      const recognized = confirmSuspected(player, lm.id);
      report.tactical.push(`${bearing.relativeBearingText(player.facing, player.x, player.y, lm.x + 8, lm.y + 8, { now: Date.now() })}：你来到了「${lm.name}」。${lm.desc || ''}`);
      if (recognized) report.survival.push(recognized);
      objects.push({ kind: 'landmark', key: 'lm:' + lm.id, token: effectiveNameFor(player, 'lm:' + lm.id, lm.name), meaningful: true });
      // —— 探索里程碑入史（T1）：首次亲到命名地标 ——
      try {
        chronicle.recordWorldEvent({
          type: 'exploration_landmark',
          text: `族里的人亲眼走到了「${lm.name}」跟前——传说里的地方，原来真在这儿。`,
          ts: Date.now(),
          meta: { landmarkId: lm.id, landmarkName: lm.name, playerId: player.id }
        });
      } catch (err) { console.warn(`[world] 地标入史失败：${err.message}`); }
    }
  }

  // —— 自动发现兽群：视野内有兽群 → 记入 marks.confirmed（动态，时间戳会更新）——
  if (fauna && fauna.state && Array.isArray(fauna.state.herds)) {
    for (const h of fauna.state.herds) {
      if (h.status === 'gone') continue;   // 兽群已灭绝：不再进观察输出（token 生命周期）
      const d = explore.distancePx(player.x, player.y, h.x, h.y);
      if (d > rangePx * 1.5) continue;  // 兽群动静大，比地标远一点也能觉察（1.5x 视野）
      const speciesName = { mammoth: '象群', deer: '鹿群', rhino: '犀牛', horse: '野马' }[h.kind] || h.kind || '兽群';
      const isNew = recordDiscovery(player, {
        id: 'herd_' + h.id, type: 'herd', x: h.x, y: h.y,
        name: speciesName, species: h.kind, desc: ''
      });
      if (isNew) {
        // 首见：玩家感知到动静——用 home-relative 方位播报
        const hrd = player.home
          ? homeRelativeDirection(player.home.x, player.home.y, h.x, h.y)
          : null;
        const homeNote = hrd ? `（${hrd.text}，离家约 ${Math.round(hrd.px * explore.PX_PER_METER)}m）` : '';
        const playerRel = bearing.relativeBearingText(player.facing, player.x, player.y, h.x, h.y, { now: Date.now() });
        report.tactical.push(`${playerRel}：${speciesName}在活动${homeNote}。`);
      }
      // 【对象认定依据】可视兽群进清单：有意义（猎物）→ 特征名（方位+种类，如"北边的象群"）
      const hRel = bearing.relativeBearingText(player.facing, player.x, player.y, h.x, h.y, { now: Date.now() });
      const hFeature = hRel.replace(/方$/, '');
      const hTok = observeDedup.objectToken(player, 'herd', h.id, speciesName, hFeature + '的');
      objects.push({ kind: 'herd', key: 'herd:' + h.id, token: effectiveNameFor(player, 'herd:' + h.id, hTok.token), meaningful: true, rel: hRel });
    }
  }

  // —— 自动发现火堆：视野内有火堆 → 记入 marks.confirmed ——
  if (typeof smoke !== 'undefined' && smoke.fires) {
    const fires = smoke.fires();
    for (const f of fires) {
      const d = explore.distancePx(player.x, player.y, f.x, f.y);
      if (d > rangePx * 1.2) continue;  // 烟火可见性比地标稍强
      const isNew = recordDiscovery(player, {
        id: 'fire_' + f.id, type: 'fire', x: f.x, y: f.y,
        name: '火堆', desc: f.owner ? `归 ${f.owner}` : '', species: null
      });
      if (isNew) {
        const hrd = player.home
          ? homeRelativeDirection(player.home.x, player.home.y, f.x, f.y)
          : null;
        const homeNote = hrd ? `（${hrd.text}）` : '';
        const playerRel = bearing.relativeBearingText(player.facing, player.x, player.y, f.x, f.y, { now: Date.now() });
        report.tactical.push(`${playerRel}：有火堆${homeNote}。`);
      }
      // 【对象认定依据】火堆进清单：有意义（有人）→ 特征名
      const fRel = bearing.relativeBearingText(player.facing, player.x, player.y, f.x, f.y, { now: Date.now() });
      const fFeature = fRel.replace(/方$/, '');
      const fTok = observeDedup.objectToken(player, 'fire', f.id, '火堆', fFeature + '的');
      objects.push({ kind: 'fire', key: 'fire:' + f.id, token: effectiveNameFor(player, 'fire:' + f.id, fTok.token), meaningful: true, rel: fRel });
    }
  }

  // —— 区域探索入史：首次踏进新三带之一（与地标点亮相邻但独立，不碰 marks.confirmed）——
  // 幂等：visitedRegions 只增不减，已记过的区域不重复入账。
  try {
    const region = regionName(player.y);
    player.visitedRegions = Array.isArray(player.visitedRegions) ? player.visitedRegions : [];
    if (!player.visitedRegions.includes(region)) {
      player.visitedRegions.push(region);
      const REGION_ARRIVAL_TEXT = {
        '北境冻土高原': '族里的足迹第一次踏进北境冻土高原——风里有兽粪的腥气，岩石上有新刻的记号。',
        '中部荒原过渡带': '族里的足迹第一次踏进中部荒原过渡带——草尖稀疏地戳在碎石之间，风从北边刮过来，带着一丝凉意。',
        '南境河谷林地': '族里的足迹第一次踏进南境河谷林地——溪水声从低处传来，阔叶树遮出一片阴凉，空气里有湿泥和野果的味道。'
      };
      const text = REGION_ARRIVAL_TEXT[region] || `族里的足迹第一次踏进了${region}。`;
      chronicle.recordWorldEvent({
        type: 'exploration_region',
        text,
        ts: Date.now(),
        meta: { region, playerId: player.id }
      });
      savePlayer(player);
    }
  } catch (err) { console.warn(`[world] 区域入史失败：${err.message}`); }

  // 追加：食物生命周期状态（已记录过的资源荣枯回写，驱动经验地图褪色/复亮）
  for (const res of state.resources) {
    if (!FOOD_TYPES.has(res.subtype)) continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx) {
      const info = describeFoodState(res);
      if (info.label) {
        const dir = bearing.relativeBearingText(player.facing, player.x, player.y, res.x + 8, res.y + 8, { now: Date.now() });
        report.tactical.push(`${dir}：${res.name}——${info.label}。`);
        if (info.state === 'ripe') report.survival.push('这浆果熟得正好，再不摘兔子就先下嘴了。');
        if (info.state === 'eaten') report.survival.push('地上的兔子粪还潮着——有兔，说不定能抓着。');
        if (info.state === 'active' && res.subtype === 'fish') report.survival.push('这波鱼正好下手，悄悄蹲下来伸手试试。');
      }
      // 【对象认定依据】食物资源进清单：有意义（可食）→ 状态特征名（"熟了的那丛浆果"）
      const resDir = bearing.relativeBearingText(player.facing, player.x, player.y, res.x + 8, res.y + 8, { now: Date.now() });
      const resBase = res.name || (res.subtype === 'fish' ? '鱼窝' : '浆果丛');
      const stateWord = info.state === 'ripe' ? '熟了的' : info.state === 'eaten' ? '被啃光的' : info.state === 'active' ? '活泛的' : '';
      const resFeature = (resDir.replace(/方$/, '') + stateWord).trim();
      const resTok = observeDedup.objectToken(player, 'resource', res.id, resBase, resFeature + '的');
      objects.push({ kind: 'resource', key: 'resource:' + res.id, token: effectiveNameFor(player, 'resource:' + res.id, resTok.token), meaningful: true, rel: resDir });
      const mark = player.marks.confirmed.find(m => m.id === res.id);
      if (mark && mark.foodState !== res.lifeCycle.state) {
        mark.foodState = res.lifeCycle.state; // 褪色（此处已空）与复亮都靠这个字段
        savePlayer(player);
      }
    }
  }

  // 追加：其他玩家踪迹（共享世界）
  //   【命名系统】d<=10：看得见人 → tactical 只留一行短句（不提名），详细描述走 report.others 数组；
  //   d<=40：只看见脚印。被观察的人若无名字，描述基于 avatar/gender/role/状态/场景生成。
  //   【观察去重】tactical 行引用"认定依据"（心里给的特征名）；同句冷却窗口内重复 → 过滤，不刷屏。
  report.others = [];
  const _now = Date.now();
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    if (other.life && other.life.dead) continue;
    const d = explore.distancePx(player.x, player.y, other.x, other.y);
    if (d <= 10) {
      // 【认定依据 → 认领确认】首见生成"心里的名字"（token）时，自动向目标发起称呼提议
      //   ——名字需要目标确认，确认后双方都知道这名字指代谁；观察语句随之短指代化。
      //   proposeName 内部有距离/安全过滤/去重/上限；特征名超长被拒则静默（观察者个人指代保留）。
      const tk = observeDedup.tokenFor(player, 'tribe:' + other.id, observeDedup.tribesmanToken(other));
      if (tk.fresh && !(other.naming && other.naming.claimedName)) {
        try { naming.proposeName(player, other, tk.token); } catch (e) {}
      }
      // 【短指代】已认领 → 观察语句用认领名（大幅缩减）；未认领 → 完整特征描述
      const claimed = other.naming && other.naming.claimedName;
      let desc;
      if (claimed) {
        const L = other.life || {};
        const stateWord = L.wounded ? '像是受了伤' : (L.fatigue || 0) > 60 ? '一脸疲惫' : (L.hunger ?? 100) < 30 ? '饿着' : null;
        desc = stateWord ? `${claimed}，${stateWord}` : `「${claimed}」`;
      } else {
        desc = describeOtherPlayer(player, other);
      }
      const pendingForMe = !!(other.naming && other.naming.pending.some(p => p.fromId === player.id));
      report.others.push({
        playerId: other.id,
        avatar: other.avatar || 'walker',
        gender: other.gender || 'male',
        role: other.role,
        distance: Math.round(d),
        description: desc,
        token: tk.token,               // 认定依据：重复观察时的引用名（"扛矛的汉子"）
        claimedName: (other.naming && other.naming.claimedName) || null,
        pendingForMe,
      });
      objects.push({ kind: 'tribe', key: 'tribe:' + other.id, token: tk.token, meaningful: true });
      // tactical 短句：引用"认定依据"；去重统一由 observe() 收尾 dedupLines 处理
      //   （跨观察同文本冷却窗口内重复 → 过滤，不刷屏）
      const rel = bearing.relativeBearingText(player.facing, player.x, player.y, other.x, other.y, { now: _now });
      report.tactical.push(`${rel}：${tk.token}在那边。`);
    } else if (d <= 40) {
      const footBearing = Math.atan2(other.y - player.y, other.x - player.x) * 180 / Math.PI;
      report.tactical.push(`地上有新鲜的人类足迹，通向${bearing.sideWord(player.facing, footBearing)}。`);
    }
  }

  // 追加：共享世界兽群（目击 / 闻声 / 踪迹）
  const f = fauna.describeNearby(player.x, player.y);
  report.tactical.push(...f.tactical);
  report.survival.push(...f.survival);
  // 探索里程碑入史（T1）：首次目视新物种
  try { fauna.discoverFirstSights(player, player.x, player.y); }
  catch (err) { console.warn(`[world] 物种目击入史失败：${err.message}`); }

  // 追加：洞穴庇护区场景描述（靠近即见，进洞更详）
  if (state.shelter) {
    const sh = state.shelter;
    const dCave = shelterDist(player.x, player.y, sh);
    if (inCave(player.x, player.y)) {
      report.tactical.push(`你身在「${sh.name}」深处——${sh.desc} 洞内火塘噼啪，无风无失温，可安心休整缓口气。`);
    } else if (dCave <= rangePx) {
      report.tactical.push(`不远处是「${sh.name}」——${sh.desc}`);
    }
  }
  // 追加：岩洞壁画（纯视觉装饰，不承担知识同步）
  if (shelter) {
    report.tactical.push('洞壁上画着历代族人的记号——手掌、奔鹿、曲折的河流。');
  }

  // G1 plaster 增强处境：全服可见、无归属（方案 A）——谁 scout 都看得到这墙抹过浆
  for (const sh of state.shelters) {
    if (sh.enhanced && shelterDist(player.x, player.y, sh) <= rangePx) {
      report.tactical.push(`「${sh.name}」的洞壁抹着${plasterGradeLabel(sh.enhanced.grade)}的浆——比单用土泥结实得多。`);
    }
  }

  // 追加：洞熊占洞处境（Q2 · 原型待评审）——身处熊洞时的那份"同住"体感。
  //   lazy require + try：洞熊模块缺席/报错都不得挡住观察主流程（与 chronicle 同待遇）。
  try {
    const bearCave = require('./bearCave');
    report.tactical.push(...bearCave.observeExtraLines(player));
  } catch (err) { console.warn(`[world] 洞熊处境追加失败：${err.message}`); }

  // 追加：族中长者（v0.7.19 · 用户定案 b 案：**有位置、不可杀**）
  //   ⚠️ 他是**布景**，不是角色 ⇒ 在这里"补一句"就够了，⛔ 别把他塞进 state.players。
  //      塞进去会同时引发四件事、且一件都不报错：名册多一个人 / tickLife 把他饿死并走 finalizeDeath /
  //      trapTrigger 与冲突指令把他当目标（"不可杀"当场作废）/ 给他写一份角色存档。
  //      完整判据见 `server/elder.js` 头注释。
  //   ⚠️ 传的是 `shelter`（"人在不在洞里"这个**布尔**，与上面壁画同源），**不是** `rangePx`：
  //      拿荒原的可视距离去量洞内的火塘边，入夜就会把"同在一洞里的人"判成看不见。
  {
    const elderLine = elder.describeNear(player.x, player.y, state.shelter, shelter);
    if (elderLine) report.tactical.push(elderLine);
  }

  // 濒死预兆：member 直白警告 / scout 原始伤口观测（不暴露数值）
  if (player.life.wounded && !player.life.dead) {
    const prem = life.woundPremonition(player.life, isVeteranScout(player));
    if (prem) report.survival.push(prem);
  }

  // —— 观察去重（收尾）：同一文本在冷却窗口内重复 → 过滤，不刷屏（覆盖地形/兽群/火堆等）——
  const nowD = Date.now();
  report.tactical = observeDedup.dedupLines(player, report.tactical, nowD);
  report.survival = observeDedup.dedupLines(player, report.survival, nowD);
  // —— 对象认定依据清单：本次观察到的命名对象（"心里的名字"）——
  //   地形（树林/道路/开阔地）：无意义默认通用名"这片+短区域"；有意义与否由玩家后续赋予。
  try {
    const rn = regionName(player.y);
    const shortTag = rn.includes('北境') ? '北境' : rn.includes('南境') ? '南境' : '中部荒原';
    objects.push({ kind: 'terrain', key: 'terrain:' + shortTag, token: effectiveNameFor(player, 'terrain:' + shortTag, '这片' + shortTag), meaningful: false });
  } catch (e) {}
  // —— 行囊物品入观察清单（M02：物品命名 token 打通）——
  //   只收带 uid 的条目（老夹具/旧验证脚本未回填的条目天然跳过）；
  //   token 走 effectiveNameFor 全链：私人名 > 族群生效名 > 系统默认名（itemTokens.systemItemLabel）。
  try {
    for (const it of (player.inventory || [])) {
      if (!it || !it.uid) continue;
      objects.push({ kind: 'item', key: 'item:' + it.uid, token: effectiveNameFor(player, 'item:' + it.uid, itemTokens.systemItemLabel(it)), meaningful: true });
    }
  } catch (e) {}
  report.objects = objects;

  return { report, life: life.describeLife(player.life), marks: player.marks };
}

// ===== 心中地图：三个文本指令 =====
// 设计：confirmed（亲眼所见）+ suspected（道听途说）+ playerNotes（主动标注）三层 per-player
// 所有交互走 MUD 终端文本，不依赖视觉地图

/** 方位分组：把一个 mark 的世界坐标翻译成相对玩家 facing 的方位词 */
function markRelBearing(player, mx, my) {
  return bearing.relativeBearingText(player.facing, player.x, player.y, mx, my, { now: Date.now() })
    .replace(/（.*?）/, ''); // 去掉太阳/地标附注，简短
}
/** 距离措辞（复用 travelDistanceWord 但按 px 换算） */
function markDistanceWord(player, mx, my) {
  const m = explore.distancePx(player.x, player.y, mx, my) * explore.METERS_PER_PX;
  if (m == null) return '一段';
  if (m < 50) return '几步';
  if (m < 200) return '不远';
  if (m < 1200) return '挺长一段';
  return '很远';
}
const ALL_BEARINGS_SHORT = ['正前方', '右前方', '右手边', '右后方', '正后方', '左后方', '左手边', '左前方'];
function groupByBearing(player, marks) {
  const groups = ALL_BEARINGS_SHORT.reduce((o, k) => (o[k] = [], o), {});
  for (const m of marks) {
    const rel = markRelBearing(player, m.x + 8, m.y + 8);
    if (groups[rel]) groups[rel].push(m);
    else groups['其他'] = groups['其他'] || [], groups['其他'].push(m);
  }
  // 每组内按距离排序（近 → 远）
  for (const k of Object.keys(groups)) {
    groups[k].sort((a, b) =>
      explore.distancePx(player.x, player.y, a.x + 8, a.y + 8) -
      explore.distancePx(player.x, player.y, b.x + 8, b.y + 8)
    );
  }
  return groups;
}
function labelOf(m) {
  if (m.type === 'landmark') return `「${m.name}」`;
  if (m.type === 'cave' || m.type === 'shelter') return `「${m.name || '洞'}」`;
  if (m.note) return `「${m.name || '我记的一处'}」（${m.note}）`; // playerNotes
  const typeLabel = { spring: '泉眼', berry: '浆果林', flint: '石露头', wood: '枯木丛', pebble: '河滩', fish: '水洼' }[m.type] || '地方';
  const faded = m.foodState && Faded_STATES.has(m.foodState);
  return faded ? `一片枯了的${typeLabel}` : typeLabel;
}

/** 「地图」指令：按方位分组列出所有已知地点 */
function cmdMyMap(player) {
  if (!player.marks) return { ok: false, error: '你还没记下过任何地方。' };
  const confirmed = player.marks.confirmed || [];
  const suspected = player.marks.suspected || [];
  const playerNotes = player.marks.playerNotes || [];

  // 分拆：静态实体 vs 动态实体（兽群/火堆）
  const STATIC_TYPES = ['cave', 'cave_half', 'landmark', 'spring', 'berry', 'wood', 'flint', 'fish', 'bush', 'river', 'terrain'];
  const staticMarks = confirmed.filter(m => STATIC_TYPES.includes(m.type));
  const dynamicMarks = confirmed.filter(m => m.type === 'herd' || m.type === 'fire');

  if (!staticMarks.length && !dynamicMarks.length && !suspected.length && !playerNotes.length) {
    return { ok: false, error: '你还没记下过任何地方——走过、看过，慢慢就会在心里画出这片地。' };
  }

  const lines = [];

  // —— 第一块：静态实体（玩家相对方位）——
  if (staticMarks.length) {
    const groups = groupByBearing(player, staticMarks);
    for (const b of ALL_BEARINGS_SHORT) {
      if (!groups[b] || !groups[b].length) continue;
      const items = groups[b].map(m => `${labelOf(m)}（${markDistanceWord(player, m.x, m.y)}）`);
      lines.push(`${b}：${items.join('、')}`);
    }
  }

  // —— 第二块：动态实体（家相对方位——只在有 home 时才出现）——
  if (dynamicMarks.length && player.home && player.home.x !== undefined) {
    lines.push('');
    lines.push('【家在何方——以家为参照】');
    // 按 homeRelativeDirection 分组
    const homeGroups = {};
    for (const m of dynamicMarks) {
      const hrd = homeRelativeDirection(player.home.x, player.home.y, m.x, m.y);
      const key = hrd.text;
      if (!homeGroups[key]) homeGroups[key] = [];
      homeGroups[key].push({ mark: m, hrd });
    }
    // 按 distance 排序（近处的先说）
    const DIST_ORDER = ['不远处', '近处', '远处', '很远处'];
    const sortedKeys = Object.keys(homeGroups).sort((a, b) => {
      const da = DIST_ORDER.findIndex(d => a.includes(d));
      const db = DIST_ORDER.findIndex(d => b.includes(d));
      return da - db;
    });
    for (const key of sortedKeys) {
      const entries = homeGroups[key];
      const items = entries.map(({ mark, hrd }) => {
        const age = Date.now() - (mark.recordedAt || 0);
        let fresh = '';
        if (mark.type === 'herd' || mark.type === 'fire') {
          const mins = Math.round(age / 60000);
          fresh = mins < 5 ? '（刚见着）' : mins < 60 ? `（${mins}分钟前见着）` : `（${Math.round(mins/60)}小时前见着）`;
        }
        return `${mark.name || mark.type}${fresh}`;
      });
      lines.push(`${key}：${items.join('、')}`);
    }
  } else if (dynamicMarks.length) {
    // 没有 home → 退回玩家相对方位
    const groups = groupByBearing(player, dynamicMarks);
    for (const b of ALL_BEARINGS_SHORT) {
      if (!groups[b] || !groups[b].length) continue;
      const items = groups[b].map(m => `${m.name || m.type}`);
      lines.push(`${b}：${items.join('、')}`);
    }
  }

  // —— 第三块：道听途说（suspected）——
  if (suspected.length) {
    lines.push('');
    lines.push('【道听途说——还没亲眼见过】');
    for (const m of suspected) {
      lines.push(`「${m.fragment || m.name}」——${markDistanceWord(player, m.x, m.y)}，听${m.from ? m.from + '说' : '传言'}的。`);
    }
  }

  // —— 第四块：自己画的记号（playerNotes）——
  if (playerNotes.length) {
    lines.push('');
    lines.push('【自己记下的——我亲笔画的记号】');
    for (const m of playerNotes) {
      const short = markRelBearing(player, m.x + 8, m.y + 8);
      lines.push(`${short}：${labelOf(m)}（${markDistanceWord(player, m.x, m.y)}）`);
    }
  }

  // 足迹路径
  const path = player.marks.path || [];
  if (path.length > 2) {
    lines.push('');
    lines.push(`你一路走过 ${path.length} 个脚印，轨迹通向${markRelBearing(player, path[path.length - 1].x, path[path.length - 1].y)}。`);
  }

  // —— 第五块：引导足迹（tutorial 类型标记 + tutorial_next 提示）——
  const tutorialMarks = confirmed.filter(m => m.type === 'tutorial');
  const tutorialNext = confirmed.filter(m => m.type === 'tutorial_next');
  if (tutorialMarks.length || tutorialNext.length) {
    lines.push('');
    lines.push('【走过的路——引导足迹】');
    if (tutorialMarks.length) {
      for (const m of tutorialMarks) {
        const hrd = player.home
          ? homeRelativeDirection(player.home.x, player.home.y, m.x, m.y)
          : null;
        const rel = markRelBearing(player, m.x, m.y);
        const age = Date.now() - (m.recordedAt || 0);
        const mins = Math.max(1, Math.round(age / 60000));
        const timeLabel = mins < 5 ? '刚走过' : mins < 60 ? `${mins}分钟前` : `${Math.round(mins/60)}小时前`;
        const distHome = hrd ? `（离${hrd.text}，约${Math.round(hrd.px * explore.PX_PER_METER)}m）` : '';
        lines.push(`★ ${m.name}：你${timeLabel}走到的地方${distHome}——现在在${rel}。`);
      }
    }
    if (tutorialNext.length) {
      for (const m of tutorialNext) {
        lines.push(`◇ ${m.name}：${m.desc || ''}`);
      }
    }
  }

  return { ok: true, action: 'scout', title: '【心中地图】', lines };
}

/** 「标记 <名字> [备注]」指令：在当前位置手动加一条 playerNote */
function cmdAddMark(player, raw) {
  // 提取名字（空格分隔，第一段）+ 备注（其余）
  const body = raw.replace(/^(标记|记住)\s*/, '').trim();
  if (!body) return { ok: false, error: '要记什么？说「标记 <名字>」或「标记 <名字> <备注>」。' };
  const parts = body.split(/\s+/);
  const name = parts[0];
  const note = parts.slice(1).join(' ') || '';
  if (!name || name.length > 12) return { ok: false, error: '名字太长了——三个字四字就够。' };
  if (!player.marks.playerNotes) player.marks.playerNotes = [];
  // 防重复：同位置（5px 内）同名字不重复加
  const nearDup = player.marks.playerNotes.find(m =>
    m.name === name && explore.distancePx(player.x, player.y, m.x, m.y) < 5
  );
  if (nearDup) {
    // 更新备注（幂等：同名同位置 → 覆盖备注）
    nearDup.note = note || nearDup.note;
    nearDup.ts = Date.now();
  } else {
    player.marks.playerNotes.push({
      id: 'pn_' + player.marks.playerNotes.length + '_' + Date.now(),
      type: 'player_note',
      x: player.x, y: player.y,
      name, note, ts: Date.now()
    });
    if (player.marks.playerNotes.length > 60) player.marks.playerNotes.shift();
  }
  savePlayer(player);
  const rel = markRelBearing(player, player.x, player.y);
  return { ok: true, action: 'gaze',
    title: '【记在心里】',
    lines: [note
      ? `你在${rel}（就是脚下）记下了一处：「${name}」——${note}`
      : `你在${rel}（就是脚下）记下了一处：「${name}」。`
    ]
  };
}

/** 「回忆 <关键词>」指令：从 marks 里检索，返回最近匹配的方位+距离 */
function cmdRecall(player, raw) {
  const kw = raw.replace(/^(回忆|想想)\s*/, '').trim();
  if (!kw) return { ok: false, error: '想什么地方？敲「回忆 浆果」或「回忆 主洞」。' };
  if (!player.marks) return { ok: false, error: '你还没记下过任何地方。' };
  const pool = [
    ...(player.marks.confirmed || []),
    ...(player.marks.suspected || []),
    ...(player.marks.playerNotes || [])
  ];
  const matched = pool.filter(m => {
    const hay = `${m.name || ''} ${m.note || ''} ${m.fragment || ''} ${m.type || ''}`.toLowerCase();
    return hay.includes(kw.toLowerCase());
  });
  if (!matched.length) {
    return { ok: false, error: `你心里翻了翻，没找到「${kw}」相关的地方。` };
  }
  matched.sort((a, b) =>
    explore.distancePx(player.x, player.y, a.x + 8, a.y + 8) -
    explore.distancePx(player.x, player.y, b.x + 8, b.y + 8)
  );
  const lines = matched.slice(0, 6).map(m => {
    const rel = markRelBearing(player, m.x + 8, m.y + 8);
    const dist = markDistanceWord(player, m.x + 8, m.y + 8);
    const tag = m.type === 'player_note' ? '（我记的）'
              : m.type === 'landmark' ? ''
              : m.type === 'cave' || m.type === 'shelter' ? ''
              : m.foodState && Faded_STATES.has(m.foodState) ? '（空了）' : '';
    const sus = m.from ? `（道听途说·${m.from}）` : '';
    const note = m.note ? `——${m.note}` : '';
    return `${rel}：${labelOf(m)}（${dist}）${tag}${sus}${note}`;
  });
  return { ok: true, action: 'scout', title: `【想起「${kw}」】`, lines };
}

// ===== 让 searchMarkFromNatural 也能匹配 playerNotes（口语化导航也走主动标注）=====
// 在 searchMarkFromNatural 的 pool 构造里加入 playerNotes（不需要知道内部名字，直接修改即可）
// ⛔ 这里不能用 playerNotes 做 type 匹配（playerNotes 的 type='player_note' 不是资源类型），
// 但可以在 pool 构造里额外加一层：playerNotes 里 name 包含 keyword 的也进候选池。
// 为了不破坏已有逻辑，我们在 searchMarkFromNatural 返回 null 时再做一次 playerNotes 兜底。

function roleName(r) {
  return { scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' }[r] || '族人';
}

/**
 * 生成对一个看得见的族人的观察描述（命名系统：没名字时基于 avatar/gender/role/状态/场景成文）。
 * 已被认领称呼的人，额外用 nameSemantics.enrichObservation 补一句"名副其实"的细节。
 */
function describeOtherPlayer(self, other) {
  const avatar = naming.AVATAR_NAME[other.avatar] || '族人';
  const gender = naming.GENDER_NAME[other.gender] || '族人';
  const parts = [`一个${gender}的${avatar}`];
  // 分工
  if (other.role && other.role !== 'member') parts.push(`像是个${roleName(other.role)}`);
  // 当前活计
  if (other.task && other.task.purpose) parts.push(`正${other.task.purpose}`);
  // 生命状态
  const L = other.life || {};
  if (L.wounded) parts.push("像是受了伤，动作发沉");
  else if ((L.fatigue || 0) > 60) parts.push("一脸疲惫");
  else if ((L.hunger ?? 100) < 30) parts.push("肚子瘪着，像饿了一阵");
  let base = parts.join('，') + '。';
  // 已被认领称呼：用语义样本反哺更贴合的描述
  try { base = nameSemantics.enrichObservation(other, base); } catch (e) {}
  return base;
}

// 逝者名录：列出本身份已故角色"往哪边去了、再没回来"
// 【死了白死 · 报告 §11.4】⛔ 这里**不再有"死因"那一行**。
//   原来 scout 档会附「死因：starvation」——那等于把名录变成一份公开的死因表，
//   而用户第四轮明确否掉了（`_verify_death_sight.js` 钉住这条）。
//   两档现在给的是同一件事：**名字 + 分工 + 失去踪迹的方向**（部落常识，人人可知）。
// ===== L1/L2 完备化：冲突 / 投石 / 威吓 / 破坏陷阱 / 死者名录 =====
// 实现已搬到 server/worldConflict.js（world.js 切分 · 第 9 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 这 5 个函数在 world.js 内零内部调用者，命令路由仍走 w.conflictCmd / w.sabotageTrapCmd 这些，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
// ⚠️ 本段前两个 seasonalShiftAt / roleName 有真实调用者（前者被 worldTick 的换季信号用），留在上面；
//   其中 roleName 反向注入给本模块。
const { listDeceasedCmd, conflictCmd, throwStoneCmd, intimidateCmd, sabotageTrapCmd }
  = require('./worldConflict')({ state, savePlayer, observe, roleName, isVeteranScout });

// ============ 医疗 / 工具维修指令（mud-commands v0.2 §七 / §八）============
// 实现已搬到 server/worldMedical.js（world.js 切分 · 第 1 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 命令路由仍在 commands/medical.js / commands/repair.js——它们调 w.xxxCmd(pid)，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
// 注入时机安全：observe / isVeteranScout / savePlayer 是函数声明（已提升），state 在第 638 行定义。
const {
  examineWoundCmd, bandageWoundCmd, applyFatCmd,
  findTools, inspectToolCmd, repairSpearCmd, regrindEdgeCmd
} = require('./worldMedical')({ state, observe, isVeteranScout, savePlayer, emitItemDestroy });

// ============ 文字指令 ============
// ============ 族中长者 · 教学入口（v0.7.19）============
// 用户定案：**b 案**（有位置、不可杀）＋ **永久可以学新手引导任务** ＋ **NPC 不代工**。
// 实体与位置在 `elder.js`（纯函数，不 require 本文件）；这里只做"给知识"这件事。
//
// 教什么？**数据源只有一处**：引导声明的授予（`TUTORIAL_STEPS[].grants`），
//   外加"挂了 `eraGate` 且这个年月已解锁"的工序。
//   后一条就是"**未来时代解锁也走同一入口**"的落点：将来新东西只要在 `CRAFTS` 里挂上 eraGate，
//   时代一到，玩家照旧敲「请教 <名目>」即可 —— 不必新挖一条入口，也不必再写一份清单。
//   ⛔ **别在这里另写一份"可教清单"**：两处清单迟早漂开（"菜单写了、代码没接"的同一个病）。
//
// ⛔ 本函数**不产物、不推进任何工序、不动背包与材料** —— 他只给"被教过"这份知识，
//    做不做得出、做成什么样，是玩家自己动手的事（`learn.js` 的 madeCount 红线：唯一写入点
//    是 `markMade`，且只由 CRAFTS 完工调用）。`_verify_elder.js` 钉住了这两条。
const ELDER_GUIDE = '引导';

/** 长者教的名目表：`[{ type:'skill'|'craft', key, name }]`（**表驱动**，见上） */
function elderTeachables() {
  const out = [];
  const seen = new Set();
  const add = (type, key, name) => {
    if (!key || !name) return;
    const id = type + ':' + key;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ type, key, name });
  };
  for (const s of tutorial.TUTORIAL_STEPS) {
    const g = s.grants;
    if (!g) continue;
    if (g.type === 'skill' && skills.SKILLS[g.key]) add('skill', g.key, skills.SKILLS[g.key].label);
    else if (g.type === 'craft' && CRAFTS[g.key]) add('craft', g.key, CRAFTS[g.key].label);
  }
  // 「未来时代解锁也走同一入口」：挂了 eraGate 的工序，年月一到自动进清单
  for (const key of Object.keys(CRAFTS)) {
    const c = CRAFTS[key];
    if (!c || !c.eraGate) continue;   // ⚠️ CRAFTS 里有 nil 占位项（如 stone_whistle），必须挡住
    if (!CONFIG.eraUnlocked(c.eraGate)) continue;
    add('craft', key, c.label);
  }
  return out;
}

/** 这个人会了吗（技能看 skills；工艺看"被教过 / 亲手做成过"——skills.hasCraftKnowledge） */
function elderKnows(player, t) {
  return t.type === 'skill' ? skills.hasSkill(player, t.key) : skills.hasCraftKnowledge(player, t.key);
}

/** 名目去括号后缀：`皮囊（水袋）` → `皮囊` */
function bareName(s) { return String(s == null ? '' : s).replace(/[（(][^）)]*[）)]/g, '').trim(); }

/** 在世界工序表里按名字找一门手艺（放宽到"存在但不在长者手上"，好把拒绝的话说准） */
function findCraftByName(ask) {
  const a = bareName(ask);
  for (const key of Object.keys(CRAFTS)) {
    const c = CRAFTS[key];
    if (!c) continue;   // nil 占位项（未开工的工序）跳过，别在 `.label` 上崩
    if (key === ask || bareName(c.label) === a || c.label === ask) return { key, craft: c };
  }
  return null;
}

/**
 * 「请教 <名目>」/「请教 引导」。
 * @returns result（与其它指令同形状；受理时是 `action:'scout'`，进日志 ⇒ 也进"这一趟"的交代）
 */
function askElder(playerId, what) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  // 前置：人得在他跟前（他不是一块能随身带走的面板）
  const gate = elder.askGate(player.x, player.y, state.shelter);
  if (!gate.ok) return { ok: false, error: gate.error };

  const ask = String(what == null ? '' : what).trim();

  // —— 不带宾语：列出"他眼下还能教你什么" ——
  if (!ask) {
    const todo = elderTeachables().filter(t => !elderKnows(player, t));
    const lines = [`${elder.NAME}抬眼看你，把手里的石片往膝上一搁。`];
    if (todo.length) {
      lines.push(`他眼下还能教你的：${todo.map(t => t.name).join('、')}。`);
      lines.push('开口就是——敲「请教 <名目>」。学会一样，这儿就少一样。');
    } else {
      lines.push('他摇了摇头：该会的你都学去了。剩下的，荒原上摔打几回自然就懂。');
    }
    lines.push(`想从头再走一遍新手引导，就说「请教 ${ELDER_GUIDE}」——这一步什么时候都作数。`);
    return { ok: true, action: 'scout', title: '【请教 · 他还能教你的】', lines, ...observe(playerId) };
  }

  // —— 「请教 引导」：新手引导**永久可重走**（用户定案：族长在，这一步一直作数）——
  if (ask === ELDER_GUIDE) {
    const t = player.tutorial;
    if (!t || t.finished) {
      // 已完成 / 老档无引导 ⇒ **整段重走**。已授予的技能不会被重复授予（grantSkill 幂等），
      //   所以"重走"不会变成"重发一遍奖励"，也不会动 madeCount。
      player.tutorial = tutorial.initTutorial();
      savePlayer(player);
      return {
        ok: true, action: 'tutorial_restart', tutorial: player.tutorial,
        message: `${elder.NAME}把手里的石片搁下，往火塘边挪了挪：也好，从头再走一遍——这回你听着。`
      };
    }
    // 正在走 ⇒ **不重置**（进度不能丢），接着往下走就是
    return {
      ok: true, action: 'tutorial_restart', tutorial: t,
      message: `${elder.NAME}说：接着往下走便是——你上回停在哪，我还记着。`
    };
  }

  // —— 名目解析 ——
  const hit = elderTeachables().find(t =>
    t.key === ask || t.name === ask || bareName(t.name) === bareName(ask));
  if (!hit) {
    const c = findCraftByName(ask);
    if (c) {
      const era = elder.canTeach(CONFIG, c.craft);
      if (!era.ok) return { ok: false, error: era.error };
      return {
        ok: false,
        error: '这门手艺不在长者手上——他会看，不会教。得跟族里做得成的族人当面学：他做给你看（教），'
          + '你看过门道（观摩），再自己动手做一遍（试做）。'
      };
    }
    return { ok: false, error: '长者没听过这门手艺——你说的是什么？' };
  }
  if (elderKnows(player, hit)) {
    return {
      ok: true, action: 'scout', title: `【请教 · ${hit.name}】`,
      lines: [`${elder.NAME}看了看你：这个你已经会了——去用它，别在这儿杵着。`],
      ...observe(playerId)
    };
  }

  if (hit.type === 'skill') {
    skills.grantSkill(player, hit.key, elder.NAME);
    savePlayer(player);
    return {
      ok: true, action: 'scout', title: `【请教 · ${hit.name}】`,
      lines: [
        `${elder.NAME}没多说什么，就着地上的浮土，一笔一笔给你比划了一遍。`,
        `「${hit.name}」——看会了不算，得自己动几回手才算你的。去罢。`
      ],
      ...observe(playerId)
    };
  }

  const era = elder.canTeach(CONFIG, CRAFTS[hit.key]);
  if (!era.ok) return { ok: false, error: era.error };
  // ⛔ 只给"被教过"这份知识（learnedCrafts），**不写 madeCount**：
  //    做不做得成是玩家自己动手的事（learn.js 的唯一写入点红线）。`_verify_elder.js` 钉住这条。
  skills.setCraftTaught(player, hit.key, elder.NAME);
  savePlayer(player);
  return {
    ok: true, action: 'scout', title: `【请教 · ${hit.name}】`,
    lines: [
      `${elder.NAME}取过一张生皮摊在膝上，一边比划一边说：这么裁，这么缝，口子留活。`,
      '记住了？记在脑子里不算数——等你得了生皮，自己动手做一只出来。做成了才算你会。'
    ],
    ...observe(playerId)
  };
}

/**
 * 处理文字指令
 * 观察 / 向东走1小时 托管 目的找水 / 采集 / 饮水 / 记录 / 帮助
 */
// F10 地标坐标（docs/10/04）：查看六大命名地标——方位词 + 距离词 + 残片，不弹坐标数字（铁律 1）
function landmarkListCmd(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  if (!state.landmarks || !state.landmarks.length) {
    return { ok: false, error: '这片荒原上还没有传得开名的地标。' };
  }
  const lines = [];
  for (const lm of state.landmarks) {
    const ang = Math.atan2(lm.y - player.y, lm.x - player.x) * 180 / Math.PI;
    const dir = explore.angleToDirection(ang) + '方';
    const dist = travelDistanceWord(Math.round(explore.distancePx(player.x, player.y, lm.x, lm.y) * explore.PX_PER_METER));
    const frag = lm.fragment || '';
    lines.push('「' + lm.name + '」——' + dir + '，' + dist + (frag ? '。' + frag : ''));
  }
  return { ok: true, action: 'scout', title: '【地标】', lines, ...observe(playerId) };
}

// ============ F7 私有技能（docs/07：自然语言→私有配方 + 试错门槛 + 超纲否决 + 当面教学）============
// 现代知识只增强不出现代物：模板白名单匹配 + 材料可获取校验 + 试错门槛；知识不跨角色（铁律 4）。
const PRIVATE_SUPER_AGE = ['水泥', '金属', '铁', '钢', '玻璃', '火药', '塑料', '砖', '钢筋', '窑', '烧制', '钉子', '模具', '铜', '青铜'];
const PRIVATE_TEMPLATES = [
  {
    key: 'raw_concrete',
    name: '掺草筋的钙粉泥（原始混凝土）',
    desc: '草根拉结、钙粉凝结，比单用土泥结实得多，也防水耐烧。',
    materials: ['草筋', '黏土泥', '钙粉', '水'],
    stages: ['和泥', '抹墙', '验面'],
    boost: { durability: '更牢', fireproof: '更耐烧', waterproof: '更防水' },
    need: [/草|禾|秆|筋/, /贝|壳|钙|石灰/, /泥|土/]
  }
];

function researchCmd(playerId, desc) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  const text = String(desc || '').trim();
  if (!text) return { ok: false, error: '你把做法说给荒原听——细说用了什么料、怎么个做法。' };
  // 1) 超纲否决：现代产品/工艺词一律拦（水泥/金属/玻璃/窑/烧制…）
  for (const w of PRIVATE_SUPER_AGE) {
    if (text.includes(w)) {
      return { ok: false, error: `这个年月还没有人想到做「${w}」——荒原上凑不出这套东西，换一种石器里可行的做法吧。` };
    }
  }
  // 2) 模板白名单匹配：草筋 + 钙粉/贝 + 泥/土 → 原始混凝土
  let hit = null;
  for (const tpl of PRIVATE_TEMPLATES) {
    if (tpl.need.every(re => re.test(text))) { hit = tpl; break; }
  }
  if (!hit) return { ok: false, error: '你这做法荒原上还凑不出材料——先看看手边摸过、采过、磨过的东西再说。' };
  // 3) 已持有：提示已会（研究不叠加 madeCount；熟练靠亲手多做）
  player.privateSkills = player.privateSkills || {};
  if (player.privateSkills[hit.key]) {
    return { ok: false, error: `你已经会了「${player.privateSkills[hit.key].name}」——多亲手做几回，还能更熟。` };
  }
  // 4) 试错门槛：亲手摸过四种料（贝/草筋/黏土/钙粉）且累计试错够数
  const rr = player.privateResearch || { trials: 0, gathered: {} };
  const g = rr.gathered || {};
  const haveAll = (g.shell || 0) >= 1 && (g.fiber || 0) >= 1 && (g.clay || 0) >= 1 && (g.lime || 0) >= 1;
  if ((rr.trials || 0) < 5 || !haveAll) {
    return { ok: false, error: '还差些火候——多亲手和几团泥、磨几把粉、摸几回料，这做法才算数（没人能一句话白拿手艺）。' };
  }
  // 5) 生成私有技能
  player.privateSkills[hit.key] = {
    skill: hit.key,
    ownerId: playerId,
    name: hit.name,
    desc: hit.desc,
    materials: hit.materials,
    stages: hit.stages,
    boost: hit.boost,
    madeCount: 1,
    taughtTo: []
  };
  return {
    ok: true, action: 'scout', title: '【研究成了】',
    lines: [
      `你把「${hit.name}」的做法在心里过了一遍，又对着手边的料试了几回——成了。`,
      `做法：${hit.materials.join('、')}；${hit.stages.join(' → ')}。`,
      `好处：${hit.desc}（比单用土泥${hit.boost.durability}，${hit.boost.fireproof}，还${hit.boost.waterproof}）。`,
      '这是你自己的手艺——别人要用，只能当面教你；教出去的也只是做法，不是你的本事。'
    ]
  };
}

function teachSkillCmd(playerId, skillName) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  const want = String(skillName || '').trim();
  if (!want) return { ok: false, error: '教哪门手艺？——把你会的私有手艺名说给我。' };
  const ps = player.privateSkills || {};
  const key = Object.keys(ps).find(k => want.includes(ps[k].name) || ps[k].name.includes(want) || k === want);
  if (!key) return { ok: false, error: '你没有这门手艺——先自己研究出来，才谈得上教人。' };
  const skill = ps[key];
  // 当面教学：教者近旁 60px（≈300m）内的在线玩家都听到
  const learners = [...state.players.values()]
    .filter(t => t.id !== playerId && t.online)
    .filter(t => Math.hypot(t.x - player.x, t.y - player.y) <= 60);
  if (!learners.length) return { ok: false, error: '近旁没有族人可教——面对面讲，手艺才传得过去。' };
  const taught = [];
  for (const t of learners) {
    t.privateSkills = t.privateSkills || {};
    if (t.privateSkills[key]) { taught.push(t.name + '（早就会了）'); continue; }
    t.privateSkills[key] = {
      skill: key, ownerId: playerId, name: skill.name, desc: skill.desc,
      materials: skill.materials, stages: skill.stages, boost: skill.boost,
      madeCount: 1, taughtBy: playerId, taughtAt: Date.now(), taughtTo: []
    };
    taught.push(t.name);
  }
  if (!skill.taughtTo) skill.taughtTo = [];
  for (const t of learners) if (!skill.taughtTo.includes(t.id)) skill.taughtTo.push(t.id);
  return {
    ok: true, action: 'scout', title: '【教手艺】',
    lines: [
      `你把「${skill.name}」的做法一句句讲给${taught.join('、')}听，又上手示范了一遍。`,
      '他们各自照着试了一回——做法传过去了，可那点手感，还得他们自己亲手磨出来。'
    ]
  };
}

// ============ F5 编年史视频化（docs/11 F5）：导出 <编号> → 10 秒豆包视频提示词 ============
function chronicleVideoPromptCmd(playerId, noText) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  const entries = chronicle.listEntries();
  if (!entries.length) return { ok: false, error: '史册上还没有记下可导出的一笔——先完成一场成功狩猎，荒原会把它刻进磐石。' };
  let entry;
  const want = String(noText || '').trim();
  if (want) {
    const no = Number(want.replace(/[^\d]/g, ''));
    if (!no) return { ok: false, error: '要导出哪一笔？——说「导出视频 编号」，或空手导出最近一笔。' };
    entry = entries.find(e => e.expeditionNo === no);
    if (!entry) return { ok: false, error: '史册上没有这一笔——看看「查看史册」有哪些编号。' };
  } else {
    entry = entries[0]; // listEntries 时序倒序，[0] 即最近一笔
  }
  const prompt = chronicle.buildVideoPrompt(entry);
  const label = entry.expeditionNo ? `第 ${entry.expeditionNo} 笔远征` : '最近一笔远征';
  const head = String(entry.zh || entry.text || '').slice(0, 24);
  return {
    ok: true,
    action: 'message', // mech-ok: 「豆包视频提示词」是创作者导出 AI 视频用的工具文案，非游戏内「提示：」UI 前缀
    message: `【导出·豆包视频提示词】${label}（${head}…）：
${prompt}
——粘贴到豆包，选十秒视频即可生成。`
  };
}

// ============ G1 plaster 增强施工（docs/08/02 §一 / docs/12 G1）============
// 抹墙/砌面/筑火塘壁：持私有技能 raw_concrete + 有砂浆 → 对近旁世界坐标工事
// 走 applying→smoothing→curing→hardened；增强全服可见、无归属（方案 A）。
const PLASTER_APPLY_MS = 25 * 1000 * TIME_SCALE;
const PLASTER_SMOOTH_MS = 20 * 1000 * TIME_SCALE;
const PLASTER_CURE_MS = 60 * 1000 * TIME_SCALE;

function plasterGradeLabel(g) { return g === 'lime' ? '钙粉泥' : g === 'straw' ? '草筋泥' : '土泥'; }

function plasterTarget(playerId, text) {
  const player = state.players.get(playerId);
  if (!player) return null;
  const t = String(text || '').trim();
  const R = 30;
  if (/火塘|灶/.test(t)) {
    const sh = state.shelters.filter(x => x.env.hasHearth)
      .map(x => ({ x, d: shelterDist(player.x, player.y, x) }))
      .filter(o => o.d <= R).sort((a, b) => a.d - b.d)[0];
    if (sh) return { kind: 'shelter', entity: sh.x, label: sh.x.name + '的火塘壁' };
  }
  if (/坑|陷阱/.test(t)) {
    const tr = traps.nearby(player.x, player.y, R)
      .filter(x => x.type === 'big_pit' || x.type === 'deadfall')
      .sort((a, b) => explore.distancePx(player.x, player.y, a.x, a.y) - explore.distancePx(player.x, player.y, b.x, b.y))[0];
    if (tr) return { kind: 'trap', entity: tr, label: (tr.name || '陷坑') + '的坑壁' };
  }
  const sh = state.shelters
    .map(x => ({ x, d: shelterDist(player.x, player.y, x) }))
    .filter(o => o.d <= R).sort((a, b) => a.d - b.d)[0];
  if (sh) return { kind: 'shelter', entity: sh.x, label: sh.x.name + '的洞壁' };
  return null;
}

function plasterCmd(playerId, text) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  if (player.plaster && player.plaster.stage !== 'hardened') {
    return { ok: false, error: '上一处的浆还没晾干——先去看着它，等它干透再说。' };
  }
  const ps = player.privateSkills || {};
  if (!ps.raw_concrete) {
    return { ok: false, error: '你还没琢磨出能抹的浆——先「研究」或当面找人教「掺草筋的钙粉泥」。' };
  }
  if ((player.materials.mortar || 0) < 1) {
    return { ok: false, error: '手头没有和好的浆——先和一团泥。' };
  }
  const target = plasterTarget(playerId, text);
  if (!target) {
    return { ok: false, error: '近旁没有可以抹的工事——洞壁、火塘壁、坑壁，挑一处世界里的实墙。' };
  }
  // F6 mixMortar 把档位存成中文标签（土泥/草筋泥/钙粉泥），这里反查键值
  const GRADE_KEY = { '土泥': 'mud', '草筋泥': 'straw', '钙粉泥': 'lime' };
  const grade = GRADE_KEY[player.materials && player.materials.mortarGrade] || 'mud';
  player.materials.mortar -= 1;
  player.plaster = { kind: target.kind, entityId: target.entity.id, grade, stage: 'applying', stageStartedAt: Date.now(), label: target.label };
  return {
    ok: true, action: 'scout', title: '【抹墙】',
    lines: [
      `你把和好的${plasterGradeLabel(grade)}浆一捧捧抹上${target.label}——手压实，缝里也塞满。`,
      '刚抹完的浆还湿着，得压平、再晾干才结实；没干透遇上雪水会被冲开，挨着明火会烤裂。',
      '这墙是大家的墙——抹完谁看都认得这浆，可会不会做这浆，只有你自己知道。'
    ]
  };
}

function plasterCureFail(player, pl) {
  if (pl.kind === 'trap' && fauna.seasonOf(Date.now()) === 'winter') {
    return '坑壁的浆还没干透，落雪就被雪水冲开了——白抹一场，得再和一团浆重抹。';
  }
  if (player.fireTask) {
    return '浆没干透，挨着明火烤裂了——白抹一场，得再和一团浆重抹。';
  }
  return null;
}

function tickPlaster(players) {
  const events = [];
  for (const player of players) {
    const pl = player.plaster;
    if (!pl || pl.stage === 'hardened') continue;
    const now = Date.now();
    const DUR = pl.stage === 'applying' ? PLASTER_APPLY_MS : pl.stage === 'smoothing' ? PLASTER_SMOOTH_MS : PLASTER_CURE_MS;
    if (now - pl.stageStartedAt < DUR) continue;
    if (pl.stage === 'applying') {
      pl.stage = 'smoothing'; pl.stageStartedAt = now;
      events.push({ player, title: '【抹墙】', lines: ['浆抹匀了，你拿手把它压平压实。'] });
      continue;
    }
    if (pl.stage === 'smoothing') {
      pl.stage = 'curing'; pl.stageStartedAt = now;
      events.push({ player, title: '【抹墙】', lines: ['墙面压平了，剩下的交给风——晾干这一阵才算数。'] });
      continue;
    }
    const fail = plasterCureFail(player, pl);
    if (fail) {
      player.plaster = null;
      events.push({ player, title: '【抹墙】', lines: [fail] });
      continue;
    }
    const entity = pl.kind === 'shelter'
      ? state.shelters.find(x => x.id === pl.entityId)
      : traps.getTrap(pl.entityId);
    if (entity) entity.enhanced = { grade: pl.grade, hardenedAt: now };
    // 洞壁抹浆干透 → 洞内堆放点容量提档（G1 增强工事提储藏档；无堆过则等懒创建）
    if (pl.kind === 'shelter' && entity) {
      try { larder.upgradePileCapacity(pl.entityId, pl.grade); } catch (e) {}
    }
    player.plaster = null;
    events.push({ player, title: '【抹墙】', lines: [`${pl.label}上的浆晾干了——${plasterGradeLabel(pl.grade)}的墙，比单用土泥结实得多。`] });
  }
  return events;
}

// F1 状态机详情卡（docs/06）：按别名查注册表，返回 { action:'detail', card }；查不到给名字清单
function detailCardCmd(name) {
  const card = detailCards.detailCard(String(name || '').trim());
  if (!card) {
    return { ok: false, error: '没有这个详情。可看的：' + detailCards.cardNames() + '。敲「查看详情 火堆」试试。' };
  }
  return { ok: true, action: 'detail', card };
}

/**
 * 记名指令：玩家手动命名非人对象。
 *   「记名 <对象引用> <名字>」→ 私人命名（覆盖系统 token，只自己看到）
 *   「记名 <对象引用> <名字> 族群」→ 族群命名（投票共识，过半/单族生效）
 * 对象引用：与视野内 report.objects 的 token 前缀匹配（站在跟前才认得准）。
 */
function renameObjectCmd(playerId, raw) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  let text = raw.replace(/^记名\s+/, '').trim();
  let clanMode = false;
  const mClan = text.match(/^(.*?)\s+族群$/);
  if (mClan) { clanMode = true; text = mClan[1].trim(); }
  if (!text) return { ok: false, error: '得给它起个名字——「记名 象群 红牙」这样。' };

  // 解析对象：视野内 objects，按 token 前缀最长匹配
  const { report } = observe(playerId);
  const objects = (report && report.objects) || [];
  let hit = null;
  for (const o of objects) {
    if (o.kind === 'tribe') continue;          // 族人不走记名（认领流程）
    if (text.startsWith(o.token) && (!hit || o.token.length > hit.token.length)) hit = o;
  }
  if (!hit) return { ok: false, error: '眼前没有你能认准的草木兽禽——先观察（敲「观察」），看见了再记名。' };
  const name = text.slice(hit.token.length).trim().replace(/^的/, '').trim();
  if (!name) return { ok: false, error: '得给它起个名字——「记名 象群 红牙」这样。' };

  if (clanMode) {
    const r = proposeClanName(player, hit.key, name);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, action: 'message',
      message: r.effective
        ? `族里都这么叫了——往后看见它，大家说的是「${r.name}」。`
        : `「${r.name}」记下了（${r.voters}/${r.needed} 族人点头）。等更多人这么叫，它就成族里公认的名。` };
  }
  const r = observeDedup.renameObject(player, hit.key, name);
  if (!r.ok) return { ok: false, error: r.error };
  savePlayer(player);
  return { ok: true, action: 'message', message: `你心里给它记下了新名字「${r.name}」——往后只你一个人这么叫。` };
}

function command(playerId, text) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  const raw = text.trim();

  // ===== 【这一趟 · 交代】「报告」必须**早于**下面的在线门禁 =====
  // 为什么：这张卡片就是"歇下之后"才要看的东西 —— 挡在门禁后面等于永远看不到。
  //   它是**只读**的（翻自己上一趟的交代，不改任何世界状态），所以放在门禁前是安全的。
  if (sessionReport.isReportCmd(raw)) return sessionReportFor(playerId);

  // ===== 登录门禁（v0.7.20 · 用户定案）=====
  //   谁读完了谁才可以游戏 —— 报告没读完的这条连接**不算上线**（角色 online=false，
  //   本来会撞上面那道"托付族里"门禁，但那条文案不对，这里单独挡在前面）。
  //   「报告」指令在上面已放行（只读回看），其余指令一律不接。
  if (player.pendingRead) {
    // gateBlocked：让 index.js 能把"当前该读的那份"重新推给客户端。
    //   没有这个标记，门禁遮罩一旦被前端关掉（重连兜底 / 漏收事件），玩家就没有任何
    //   入口把报告读完，而所有指令又都被下面这句挡着 —— 流程死锁。
    return { ok: false, error: '你还没读完上一趟的交代和这份生存日志——先把它们读完，才睁得开眼。', gateBlocked: true };
  }

  // ===== 在线门禁（v0.7.19）=====
  // 主动歇下（「托付族里」）之后，这个角色的这条连接**还在**（socket.data.playerId 没清），
  //   于是不加这道门，玩家敲什么都会被照常执行 —— 等于"歇下"根本没生效。
  //   （在此之前 `command()` 从没查过 `player.online`：因为离场只发生在断线时，
  //     断线了自然没人再发指令，这个洞就一直是隐形的。）
  if (!player.online) {
    return { ok: false, error: '他已经歇下了，把这一摊托给了族里——要接着走，敲「回到荒原」。（想看这一趟的交代，敲「报告」）' };
  }

  // 技能门禁（v0.7.17）：观察类技能须先被教（引导授予）；教程进行中 / 无教程态 / 老档一律放行
  const skillGate = skills.requireSkill(player, raw);
  if (skillGate) return skillGate;

  // worldRef：给 commands/ 模块访问 world 内部函数/数据，避免循环依赖
  const worldRef = {
    state, observe, savePlayer, inCave, addFoodToBag,
    smoke, life, explore, transport, carcass, larder,
    traps, trapTrigger, construction, tracking, fauna, ecology,
    CONFIG, quant, FOOD_LABEL,
    startFire: startFireCmd, igniteFireCmd: startFireCmd,
    // —— F1 状态机详情卡（docs/06）——
    detailCardCmd,
    // —— F10 地标坐标（docs/10/04）——
    landmarkListCmd,
    // —— F7 私有技能（docs/07）——
    researchCmd, teachSkillCmd,
    // —— F5 编年史视频化（docs/11）——
    chronicleVideoPromptCmd,
    // —— G1 plaster 增强施工（docs/12）——
    plasterCmd, tickPlaster, plasterGradeLabel,
    // —— F6 增强材料（docs/08）：拾贝/割草/取土/磨粉/和泥 ——
    pickShell, cutFiber, pickClay, grindLime, mixMortar,
  detailCardCmd, landmarkListCmd,
  researchCmd, teachSkillCmd,
  chronicleVideoPromptCmd,
  };

  // commands/ 目录下的 dispatch 模块（先尝试，不匹配返回 null 则继续硬编码分支）
  let r = null;
  for (const dispatchFn of COMMAND_DISPATCHERS) {
    r = dispatchFn(raw, playerId, worldRef);
    if (r) return r;
  }

  if (raw === '观察' || raw === '查看周围' || raw === 'look') {
    return { ok: true, action: 'report', ...observe(playerId) };
  }
  // ===== 心中地图：文本版 marks 浏览器 =====
  if (raw === '地图' || raw === '我的地图' || raw === '经验地图') {
    return cmdMyMap(player);
  }
  if (/^标记\b/.test(raw) || /^记住\b/.test(raw)) {
    return cmdAddMark(player, raw);
  }
  if (/^回忆\b/.test(raw) || /^想想\b/.test(raw)) {
    return cmdRecall(player, raw);
  }
  if (raw === '帮助' || raw === 'help' || raw === '指令') {
    return { ok: true, action: 'help', help: HELP_TEXT, menu: HELP_MENU };
  }
  // v0.7.17：引导不可跳过（"教程不可跳过"定案）—— 旧「跳过引导/跳过新手/跳过教程」指令已移除。

  // commands/ 组已接管：采集/捕鱼/搜索/工艺/吃/过滤器 (craft.js)
  // commands/ 组已接管：狩猎全部 + 尸体处理 + 应对象群 + 分工 (hunt.js)
  // commands/ 组已接管：拖架全部 (transport.js)
  // commands/ 组已接管：火塘/熏沟/熏房 (smoke.js)

  if (raw === '饮水') return drink(playerId);
  if (raw === '记录') return recordNearby(playerId);
  if (raw === '停止' || raw === '取消') return cancelTask(playerId);

  // ===== 转职：重新选择分工（随时可改，无代价；引导收尾也会主动提示）=====
  if (raw === '转职' || raw === '转换分工' || raw === '换分工') {
    player._promptRole = true;
    savePlayer(player);
    return { ok: true, action: 'message', message: '你想换个在族群里的分工？想想清楚——荒原上每个人的活计都连着别人的命。把心意定下，我便替你记着。' };
  }

  // ===== 说话：必须**早于**末尾的方向解析 =====
  // ⚠️ 历史坑（v0.7.16 修）：`chat()` 写好了却从没接线，而《帮助》里一直写着「说 xxx —— 对所有在线族人说话」。
  //    更要命的是 command() 末尾的方向解析很宽——"北""东"这类字一出现就当移动，
  //    于是「说 北边的兽群南徙了」被当成"向北走"，玩家说完话人不见了。
  //    ⇒ 任何**带自由文本**的指令都必须在这里提前 return，别掉到方向解析里去。
  if (raw === '说') return chat(playerId, '');
  if (/^说\s+/.test(raw)) return chat(playerId, raw.replace(/^说\s+/, ''));

  // ===== 记名（玩家手动命名，自由文本指令，必须早于方向解析）=====
  //   「记名 象群 红牙」= 私人命名（只自己心里记）
  //   「记名 象群 红牙 族群」= 族群命名（投票共识，过半生效，全族共用）
  if (/^记名\s+/.test(raw)) return renameObjectCmd(playerId, raw);

  // ===== 侦查指令组：commands/scout.js 已接管
  // ===== 陷阱修复（复用工序指令名 修整坑壁/夯实土层/覆土伪装/试机关）：
  // 只有身边有自己的破损猎象陷坑时才接管；否则返回 null 放行（落石施工同名指令不受影响）
  {
    const _rep = trapRepair.repairDispatch(player, raw);
    if (_rep) {
      if (!_rep.ok) return { ok: false, error: _rep.error };
      return { ok: true, action: 'scout', title: _rep.title || '【修坑】', lines: _rep.lines, ...observe(playerId) };
    }
  }
  // ===== 陷阱施工（大型猎象陷坑 / 小型落石 / 滚石）：薄转发到 construction 模块 =====
  for (const [cmd, fn] of construction.COMMANDS) {
    if (raw === cmd) {
      const r = fn(player, raw, { resources: state.resources, shelter: state.shelter, shelters: state.shelters.filter(s => !s.halfBuilt), halfBuiltShelters: state.shelters.filter(s => s.halfBuilt) });
      if (r.__notMine) continue;
      if (!r.ok) return { ok: false, error: r.error };
      if (player.__pendingShelterComplete) {
        const sid = player.__pendingShelterComplete;
        player.__pendingShelterComplete = null;
        completeHalfBuiltShelter(sid);
      }
      return { ok: true, action: 'scout', title: r.title || '【施工】', lines: r.lines, ...observe(playerId) };
    }
  }

  // ===== 落石陷阱：commands/trap.js 已接管

  // ===== 储藏：commands/larder.js 已接管
  // ===== 拖架：commands/transport.js 已接管
  // ===== 武器材料 + 工艺：commands/craft.js 已接管
  // ===== 火塘/熏沟/熏房：commands/smoke.js 已接管
  // ===== 火塘运维遗留：addBranchDry / igniteOrFeed

  // ===== 火塘 / 运维指令（荒原一日剧本）=====
  // 注：'查看火塘'/'添柴'/'加柴' 已由 smoke dispatch 捕获
  // 这里只保留老系统里独有的入口：添加枯枝（igniteOrFeed 可无现成火堆直接点燃）+ 加固火堆
  if (raw === '添加枯枝' || raw === '添加干柴' || raw === '补柴') {
    return igniteOrFeed(playerId);
  }
  if (raw === '加固火堆' || raw === '彻夜稳燃' || raw === '彻夜燃火') return igniteOrFeed(playerId, 3);

  // ===== 角色状态 / 运维查询：commands/state.js 已接管
  // ===== 托管：commands/hosting.js 已接管

  // ===== 分步打制指令（craft_commands.md §二~三）—— 留在 command() 里 =====
  const _dm = dispatchManualCraft(playerId, raw);
  if (_dm) return _dm;

  // ===== 查询指令 + 行囊 + 逝者 + 冲突：commands/state.js 已接管
  // ===== 采集变体（先收着 vs 当场吃）：craft.js 已覆盖（带"收着"走 carry=true）=====
  const wantCarry = /收着|收起来|带着|带上|存一份|存着|留着|收进/.test(raw);
  if (/^(采集|采野果|摘果|摘野果)/.test(raw)) return harvest(playerId, { carry: wantCarry });
  if (/^(捕鱼|抓鱼|捞鱼|烤鱼)/.test(raw)) return fishAt(playerId, { carry: wantCarry });
  if (/^(搜索|搜灌木)/.test(raw)) return searchBush(playerId, { carry: wantCarry });

  // ===== 高阶勘探：commands/scout.js 已接管
  // ===== 聊天 + 移动（核心路由，不迁移）=====

  // 移动指令（相对方位优先：往前 / 往左 / 往太阳升起的方向 / 往某处标志；绝对罗盘词仅兜底解析）
  // —— 转向：只改朝向，不挪步（Phase B：action 统一为 gaze，客户端 ack 显示"你转了转视线"）——
  if (/^(转身|回身)$/.test(raw)) {
    player.facing = bearing.rotateFacing(player.facing, 'back');
    savePlayer(player);
    return { ok: true, action: 'gaze', ...observe(playerId), notice: '你转过身去，重新打量四周。' };
  }
  if (/^(左转|向左转|往左转)$/.test(raw)) {
    player.facing = bearing.rotateFacing(player.facing, 'left');
    savePlayer(player);
    return { ok: true, action: 'gaze', ...observe(playerId), notice: '你向左转过身，重新看向另一面。' };
  }
  if (/^(右转|向右转|往右转)$/.test(raw)) {
    player.facing = bearing.rotateFacing(player.facing, 'right');
    savePlayer(player);
    return { ok: true, action: 'gaze', ...observe(playerId), notice: '你向右转过身，重新看向另一面。' };
  }

  // —— 设家：在当前位置设置一个家（可以是第一次设，也可以改现有家）——
  //   「设家」/「设为家」/「标记这里为家」→ 在当前位置新建或覆盖 home
  //   「设家 <名字>」→ 自定义家的名字（默认"家"）
  //   如果当前位置 20px 内已有 playerNote 标记，也会同步加上 home 属性
  if (/(设家|设为家|标记.*为家|这里.*家|把.*设.*家)(\s+(.+))?/.test(raw)) {
    const suffix = RegExp.$3 ? String(RegExp.$3).trim() : '';
    const homeName = suffix || '家';
    // 检查 20px 内是否已有 home——有就更新，没有就新建
    const existingHomes = player.homes || [];
    const near = existingHomes.find(h =>
      Math.abs(h.x - player.x) < 20 && Math.abs(h.y - player.y) < 20
    );
    if (near) {
      near.name = homeName;
      near.x = player.x; near.y = player.y;
      player.home = { x: player.x, y: player.y };
      savePlayer(player);
      return { ok: true, action: 'scout',
        title: '【家已更新】',
        lines: [`你把「${homeName}」的位置重新定在了脚下。`]
      };
    }
    // 新建设家
    const newHomeId = (existingHomes.length + 1 === 1) ? 'home_1' : `home_${existingHomes.length + 1}`;
    const newHome = { id: newHomeId, name: homeName, x: player.x, y: player.y };
    existingHomes.push(newHome);
    player.homes = existingHomes;
    player.home = { x: player.x, y: player.y };
    // 同步在 playerNotes 里也放一个 home 图标标记（如果玩家还没画）
    if (!player.marks.playerNotes) player.marks.playerNotes = [];
    if (!player.marks.playerNotes.find(n => n.symbol === 'home' && Math.abs(n.x - player.x) < 20)) {
      player.marks.playerNotes.push({
        id: 'pn_home_' + Date.now(), type: 'player_note',
        x: player.x, y: player.y, name: homeName, note: '', symbol: 'home', ts: Date.now()
      });
    }
    savePlayer(player);
    const all = existingHomes.map((h, i) => `${i + 1}·${h.name}`).join('、');
    return { ok: true, action: 'scout',
      title: `【家已设好】`,
      lines: [
        `你在脚下设了一个家——「${homeName}」。`,
        `现在你的落脚点：${all}。`,
        `往后敲「回家」，就自动朝最近的一处走。`
      ]
    };
  }

  // —— 回家（替代原"往回走"）：纯「回家」→ 选最近的已认识的洞；「回家 <后缀>」→ 按编号或名字 ——
  if (/(回家|回去|回洞)(\s+(.+))?/.test(raw)) {
    const suffix = RegExp.$3 ? String(RegExp.$3).trim() : '';
    const target = resolveHomeTarget(player, suffix);
    if (!target) {
      if (suffix) {
        const known = (player.homes || []).map((h, i) => `${i + 1}·${h.name}`).join('、');
        return { ok: false, error: `没听过这处落脚点——你认得的：${known || '（还没认到任何洞）'}。` };
      }
      return { ok: false, error: '你似乎还没认到任何落脚点。先走到一个洞跟前，它就会记在你心里。' };
    }
    const dx = target.x - player.x, dy = target.y - player.y;
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) {
      return { ok: true, action: 'move', ...observe(playerId), notice: `你已经在${target.name}了。` };
    }
    startGoHome(player, target);
    const etaMin = Math.round((player.task.durationMs * TIME_SCALE) / 60000);
    const etaText = etaMin >= 1 ? `约 ${etaMin} 分钟` : '一两分钟';
    const dest = target.id === 'home_1' ? '家' : target.name;
    return { ok: true, action: 'move', notice: `你朝${dest}走去——${etaText}能到。`, ...observe(playerId) };
  }

  // 启动归家托管：见模块级 startGoHome()（「回家」指令与「新角色进入引导」共用，故提升到模块作用域）。

  // ===== 视线转移（Phase B：gaze 指令——只改朝向不走位，与 movement 解耦）=====
  // 匹配模式：**必须同时有方向词 + 看字** → 只转视线、不走。
  //   · 往左前看 / 往右前看 / 往前看 / 回头看
  //   · 往左看 / 往右看 / 往太阳升起的方向看
  // ⛔ 不含方向词的「查看火」「看火」「查看尸体」等交给 COMMAND_DISPATCHERS / 观察指令处理，这里不拦截
  const GAZE_DIR_WORDS = /往前|往后|往左|往右|左前|右前|左手边|右手边|回头|转身|太阳升起|太阳落下|正午|夜里|星斗|标记|记号|地标|泉|水|浆果|鱼|燧石|枯木|卵石|河|洞/;
  if (GAZE_DIR_WORDS.test(raw) && /看/.test(raw) && !/走/.test(raw)) {
    const gazeDir = resolveDirection(raw.replace(/看/g, ''), player);
    if (gazeDir && explore.DIRECTIONS[gazeDir]) {
      player.facing = gazeDir;
      savePlayer(player);
      return { ok: true, action: 'gaze', ...observe(playerId) };
    }
    // 方向词+看但没解析出方向 → 提示
    return { ok: false, error: '我没听懂你往哪边看。可以说「往左前看」「往前看」「往太阳升起的方向看」。' };
  }


  const direction = resolveDirection(raw, player);
  if (!direction) {
    // P0-4 兜底改进：近邻匹配（编辑距离 ≤2 或前缀匹配）提示玩家可能想敲的真名
    // —— 先问指令注册表 ——
    const hint = cmdRegistry.suggest(raw);
    let errMsg;
    if (hint == null) {
      errMsg = '我没听懂你要往哪走。可以说「往前走」「往左走」「往太阳升起的方向走」，或「往某处标志走」——别用东/南/西/北这类罗盘词。';
    } else if (typeof hint === 'string') {
      errMsg = `我没听懂你要往哪走——你是不是想敲「${hint}」？`;
    } else if (hint.multi && hint.multi.length > 0) {
      const list = hint.multi.map(h => '「' + h + '」').join('、');
      errMsg = `我没听懂你要往哪走——你是不是想敲 ${list}？`;
    } else {
      errMsg = '我没听懂你要往哪走。可以说「往前走」「往左走」「往太阳升起的方向走」，或「往某处标志走」——别用东/南/西/北这类罗盘词。';
    }
    return { ok: false, error: errMsg };
  }
  const durationMs = explore.parseDuration(raw);
  const purpose = explore.parsePurpose(raw);
  const is托管 = raw.includes('托管') || durationMs > 0;
  const cmd = { direction, durationMs, purpose, is托管 };

  if (cmd.is托管 && cmd.durationMs > 0) {
    // 托管移动
    if (player.task) player.task = null;
    if (player.fireTask) player.fireTask = null;   // 走远即放弃正在拢的柴堆
    // 拖着装货的拖架 → 同样时长走得更短（现实：拖曳 2–3km/h vs 空身 4km/h）
    const haul = haulerState(player);
    const end = explore.computeEndPoint(player.x, player.y, cmd.direction, cmd.durationMs, haul.speedMul);
    player.task = {
      direction: cmd.direction, purpose: cmd.purpose,
      bearingText: bearing.describeTravel(cmd.direction, player.facing, player.x, player.y, Date.now()),
      durationMs: cmd.durationMs / TIME_SCALE,
      startX: player.x, startY: player.y,
      endX: clamp(end.x, 0, WORLD_W), endY: clamp(end.y, 0, WORLD_H),
      distanceMeters: end.distanceMeters,
      dragging: !!haul.t, loaded: haul.loaded,
      startedAt: Date.now(), lastLogKey: -1,
      foundIds: [], status: 'moving'
    };
    // 动作即刷新：开始托管赶路也算一次"操作"，把生命状态对齐到"现在"
    life.refresh(player.life, { night: explore.isNight() });
    // 超陡限行：给一句叙事（铁律1：不弹数字）
    const terrainNotice = (end.terrain && end.terrain.restricted) ? '这坡太陡，攀不上去，只能贴着坡根慢慢挪。' : null;
    return { ok: true, action: 'task_started', task: taskView(player.task), ...(terrainNotice ? { notice: terrainNotice } : {}) };
  }

  // 即时移动（走 5 分钟）
  if (player.fireTask) player.fireTask = null;   // 走远即放弃正在拢的柴堆
  const haulNow = haulerState(player);
  const startX = player.x, startY = player.y;
  const end = explore.computeEndPoint(player.x, player.y, cmd.direction, 5 * 60 * 1000, haulNow.speedMul);
  player.x = clamp(end.x, 0, WORLD_W);
  player.y = clamp(end.y, 0, WORLD_H);
  // 拖着装货的拖架 → 跟上主人，并且更费体力
  if (haulNow.t) transport.syncPos(player);
  // 动作即刷新：移动前先把生命状态对齐到"现在"（原始人无计时设备，靠"做事"驱动刷新）
  life.refresh(player.life, { night: explore.isNight() });
  // 即时移动 = 走 5 分钟，按 caretaker 速率约 0.6 疲劳/分钟，约 +3.0（addFatigue 单位为疲劳量 0~100，不可传毫秒数）
  life.addFatigue(player.life, 3.0 * haulNow.fatigueMul);
  player.life.inShelter = false;
  appendPathMark(player);
  savePlayer(player);

  // —— 路径摘要：沿途经过/掠过的资源与地标（一次性播报，跨多次移动持久 dedup）——
  // player._travelSeen 挂在玩家对象上，跨多次移动保留；新会话开始时由 enterWorld 初始化为空
  if (!player._travelSeen) player._travelSeen = new Set();
  const pathEvents = explore.checkPathEvents(startX, startY, player.x, player.y, state.resources, [...player._travelSeen], explore.visibleRangeM({ night: explore.isNight(), shelter: false }));
  const pathTactical = [];
  for (const el of pathEvents) {
    if (player._travelSeen.has(el.id)) continue;
    player._travelSeen.add(el.id);
    const rel = bearing.relativeBearingText(cmd.direction, startX, startY, el.x + 8, el.y + 8, { now: Date.now() });
    const name = el.name || ('一片' + ({ berry: '浆果林', fish: '水洼', flint: '石露头', wood: '枯木丛', spring: '泉眼', pebble: '河滩' }[el.subtype] || '地方'));
    pathTactical.push(`路上掠过${rel}：${name}`);
  }

  // 超陡限行叙事（铁律1：不弹数字）；缓坡上/下坡只悄悄改里程，不打扰观察输出
  const terrainNoticeNow = (end.terrain && end.terrain.restricted) ? '这坡太陡，攀不上去，只能贴着坡根慢慢挪。' : null;
  // mark 命中定制叙事（口语化指令 → 朝那片浆果林走去）
  const markHitNow = searchMarkFromNatural(raw, player);
  const markNoticeNow = markHitNow
    ? `你朝${bearing.sideWord(player.facing, bearing.facingAngle(cmd.direction))}那片${markHitNow.keyword}走去。`
    : null;

  const result = { ok: true, action: 'move', ...observe(playerId), ...(terrainNoticeNow ? { notice: terrainNoticeNow } : {}) };
  if (markNoticeNow) result.notice = markNoticeNow + (result.notice ? ' ' + result.notice : '');
  if (pathTactical.length) {
    // 路径摘要塞进 report.tactical 的开头（让玩家先看到路上经过什么，再看到终点全景）
    if (result.report) result.report.tactical = [...pathTactical, ...result.report.tactical];
  }
  return result;
}

// 结构化命令菜单：前端可以渲染成分组折叠面板；也保留纯文本 fallback
const HELP_TEXT = [
  '【可用指令】',
  '观察 —— 查看周围的地形、水源、食物、足迹（夜间视野收窄，篝火旁变远）',
  '往前 走 1小时 托管 目的 找水 —— 按真实速度自动赶路（可以说：往前 / 往左 / 往太阳升起的方向 / 往某处标志）', // digit-ok: 指令语法示例（玩家照打的格式，非体感数值）
  '采集 —— 采食附近成熟浆果',
  '捕鱼 —— 在南境河湾/暖水潭捕鱼（鱼群受惊后会散去一段时间）',
  '搜索 —— 搜索附近灌木，碰碰雪兔或獾的运气（十有八九要落空）',
  '踏勘 —— 查看脚下地形土层；追踪者只给原始观测，自行判断能否设阱',
  '观察兽迹 —— 辨认蹄印的物种、新旧、方向',
  '勘察兽道 —— 连续多个昼夜察看象群饮水兽道，确认转弯处（陷阱要卡在转弯处）',
  '感知风向 —— 查看风向与气味传播，靠近猎物别顺风',
  '潜行 —— 压低身形移动，兽鼻子就没那么灵了（耗体力）',
  '瞭望 [方向] —— 登高远望，夜间效果差',
  '探查水源 [方向] —— 按方向探水；追踪者只给原始观测，需自行多方向综合判断',
  '跟踪象群 —— 长时间潜行尾随（数小时，耗饱腹与体力；先吃饱再出发）',
  '停止跟踪 —— 结束尾随',
  '捡鹅卵石 —— 到河边浅滩捡锤石（河床取之不尽，够全族使用）',
  '敲燧石 —— 到山体岩壁敲燧石，打石刃用（露头有限）',
  '削木柄 / 取木柄 / 捡枯枝 —— 到枯木丛折一根顺直枝干做矛柄',
  '搓皮绳 —— 消耗背包里一份兽肉，把皮筋搓成细皮绳（绑石矛用）',
  '制作石斧 —— 两块卵石 + 三块燧石，打制约半天（托管等待，崩了会废品重来）',
  '制作石矛 —— 两块燧石 + 一根直木柄 + 一条皮绳（背包先有石斧才开工），打制约四五个时辰（最后火堆慢烤，绑松/烤焦会重来）',
  '背包 / 行囊 —— 查看腰间别着什么、怀里揣着几份肉和野果',
  '采集收着 / 带上鱼 / 存一份 —— 采到的肉果先收进背包不当场吃（不带这几个字，照旧当场吃掉）',
  '吃肉 / 吃野果 / 进食 —— 从背包里取出一份吃了',
  '勘探 —— 追出附近哪片缓坡黏地能挖阱、旁边有燧石/枯木/水；追踪者给坐标，族人给结论',
  '饮水 —— 饮用附近泉眼的水',
  '记录 —— 把附近发现永久刻入你的经验地图',
  '说 xxx —— 对所有在线族人说话；你提到的地名，别人只当道听途说',
  '停止 —— 取消正在进行的托管行动',
  '【陷阱施工】',
  '踏勘挖坑地 —— 在平缓荒地选猎象陷坑的坑址（单人挖极慢，跨日）；歇手后重发此令＝回到那处工地',
  '开始挖坑 → 运土出坑 → 插尖桩（需石斧）→ 伪装坑面 → 验收 —— 大型猎象陷坑工序链',
  '看坡设阱 —— 在顺直缓坡选小型落石陷阱（deadfall）的位置',
  '搭石台 → 削肘节 → 绑绊线 → 压发条 → 试机关 —— 小型落石陷阱工序链',
  '察坡备滚石 —— 在陡坡上位选猎象滚石的位置（驱赶用，轰隆隆惊兽群）',
  '搬石上坡 → 搭支台（需石斧）→ 设触发绳 → 验收 —— 猎象滚石工序链',
  '投放滚石 —— 拉绳放石，轰隆隆巨响惊赶兽群（全族都听得见）',
  '呐喊 —— 大声吼叫惊赶兽群（单人弱，多人齐喊效果强，全族都听得见是哪边在喊）',
  '驱熊 —— 结伴把占着岩洞的洞熊赶出洞（单人吼不走一头护窝的熊；冬眠季的熊叫不醒，那洞反能借住）',
  '分工 滚石组 / 警戒组 / 刺击组 / 休息 —— 自报在围猎里干什么：滚石出坡更急 / 更早察觉象群 / 补矛手上更稳 / 退下攒力气',
  '分工 退出 —— 从围猎活计里退出来',
  '队伍 / 分工情况 —— 看看现场有谁、各自领了什么活',
  '查看陷坑 —— 靠近陷坑看坑里的巨兽（愤怒期靠近有被甩伤的风险）',
  '【象群情绪】看见象时：它是在看你、犹豫、赶你走，还是真要撞你——潜行/瞭望时能看出些门道',
  '退开 / 慢慢退 —— 象群冲你叫/朝你来时，侧身缓退（最稳当）',
  '站住 / 别动 / 迎着它 —— 站定大吼，赌它只是吓唬（佯攻多半会收场，真攻不吃这套）',
  '快跑 —— 转身就跑（记住：背对它等于认输，它多半会追上来）',
  '刺腹 / 扎肌腱 / 捅腋下 —— 用石矛刺杀被困巨兽（部位不同，风险与伤害各异）',
  '刺杀 / 收尾 —— 自动选最优部位给困兽最后一击',
  '检查陷阱 —— 回到落石机关边看有没有压着小兽（空/有货/误响/带血跑了）',
  '收陷阱 —— 有货取下猎物，误响或跑空就把木料收回另择坡重设',
  '托管 建陷阱 —— 选好址、起了头后，自动把剩余工序一道接一道做完',
  '停建陷阱 —— 放下手头没干完的施工（工地留在原处，重发一道工序的指令就能续；再发一次＝填平作废）',
  '【猎获之后 · 现代人的冬储】',
  '查看尸体 / 看尸骸 —— 看近旁那具倒毙的野兽（追踪者给切口/血/霜的原始观察）',
  '屠宰 / 割肉 [份数] —— 从近旁尸体上割肉收进皮囊（一头巨兽成百上千份，一次装不下，得多跑几趟）',
  '拾荒 / 找尸体 —— 四处找找有没有自然死、陷困或被别的猎食者放倒的野兽（机会主义吃食）',
  '熏肉 / 风干 —— 把皮囊里的鲜肉熏成肉干：脱水耐放、能随身带，是扛过开春解冻期的主粮（约六个时辰，可托管）',
  '存窖 / 存入粮仓 —— 把身上的吃食就地码在地上（洞里阴凉，搁得住些时日；冻窖更久）',
  '取窖 / 取粮 [种类] —— 从近旁储藏点取吃食（先取最早存下的，免得老粮烂在底下）',
  '查看粮仓 / 盘点 —— 看近旁储藏点存着什么、窖口是否结霜（冬天冻得梆硬，放一冬不碍事）',
  '吃肉干 / 嚼肉干 —— 取一份肉干充饥（越嚼越渴，记得带水）',
  '【火 · 大型狩猎的后半场】',
  '生火 / 点火 —— 在脚下点一堆火塘（耗一根枯木）：半径内尸首冻不住，割多久都行——但得有人守火',
  '添柴 [根数] / 加柴 —— 往最近的（火塘 / 熏房灶膛）里添枯木（不加数字就添一根）',
  '查看火 / 看火 —— 看火势、灰层、柴堆还够不够',
  '挖熏沟 —— 施工链：定沟址 → 掘沟 → 砌石膛 → 架横杆 → 验沟（须紧邻一处点着的火塘）',
  '建熏房 —— 施工链：定房址 → 立柱 → 编墙 → 抹泥封顶 → 架熏杆 → 验房（须在岩洞近旁背风处）',
  '装熏 [份数] —— 把皮囊里的鲜肉 / 半干肉码进近旁的熏制点（先码快坏的）',
  '取熏 / 收熏 —— 取近旁熏制点的成品（先进先出）',
  '查看熏制 / 看熏房 —— 待熏多少、出了多少、烟够不够、还差几个人手',
  '【搬运 · 拖架（印第安雪橇）】',
  '造拖架 / 做拖架 —— 两根削直长杆 + 皮绳捆成 A 字框，肩索牵引在地面拖行（需石斧；约两个半时辰，可托管）',
  '上架 [份数] —— 从近旁尸体上割肉直接码上皮兜，不必先压在自己背上',
  '装架 —— 把背上（皮囊里）的肉倒到架上，腾出背来接着割',
  '卸架 / 下货 —— 把架上的货卸进近旁仓（窖）；仓装不下的转背上；还装不下的留在架上',
  '松架 / 放下拖架 —— 解下肩索，把拖架撂在原地（谁都能再拖走）',
  '拉起 / 挂肩索 —— 把脚边撂着的拖架挂上肩，拖着走（拖行更慢、更费体力）',
  '查看拖架 / 看拖架 —— 看架上载了多少、杆子吃不吃得住',
  '【传授 · 面对面学艺】',
  '教 <工序> 给 <角色> —— 你亲手做一遍给他看（自己得先做成过；教谁就得站在谁跟前，现场还得有料）',
  '观摩 —— 学习者看清一遍门道（光看不作数）',
  '试做 <工序> —— 学习者自己动手做一遍；做成了才算真会（托管跑成的也算）',
  '练 <工序> —— 自己一个人练手（得先前做过一次；没人纠错，手底下更容易走样）',
  '停止教学 —— 收手；学习者敲则退出这一场',
  '【请教 · 族中长者（就在岩洞火塘边，得走到跟前）】',
  '请教 —— 开口问长者；他会把你还没学会的入门技能与手艺数给你听（也会告诉你哪样已学会）',
  '请教 <名目> —— 跟他学一样入门技能或手艺：他把门道演示一遍，动手做仍是你自己的事',
  '请教 引导 —— 新手引导从头再走一遍（族中长者一直在，这一步什么时候都作数）',
  '长者只教，不代工——他从不替你做哪怕一锤子；手艺只能当面学，隔着荒原本事传不过去。',
  '【歇下 · 交代】',
  '托付族里 —— 主动歇下：把这一摊（活计 / 火 / 仓里的粮）交代给族里，随后离线由族人照看；想回荒原随时回来',
  '报告 —— 翻看上一次歇下时留下的交代：这一趟做了什么、留了哪些活计、往后谁替你张罗',
  '当日日志 / 查看日志 —— 把今天的亲手记录与托管记录并成一份，按时辰排好',
  '帮助 —— 显示本指南',
  '果子有熟有落，兽群说走就走，天一黑洞狼就出来了——你不往心里记，荒原不会替你记。'
].join('\n');

// 结构化命令菜单（前端渲染成折叠分组）
const HELP_MENU = [
  {
    group: '🧭 探索 · 观察世界',
    commands: [
      { keys: ['观察', '查看周围', 'look'], desc: '查看周围的地形、水源、食物、足迹（夜间视野收窄，篝火旁变远）' },
      { keys: ['记录'], desc: '把附近发现永久刻入你的经验地图' },
      { keys: ['生命状态', '状态'], desc: '看看自己现在饿不饿、累不累、冷不冷' },
      { keys: ['踏勘', '勘察'], desc: '查看脚下地形土层（追踪者给原始观测，族人给结论）' },
      { keys: ['瞭望', '瞭望东'], desc: '登高远望指定方向，夜间效果差' },
      { keys: ['探查水源'], desc: '按方向探水，追踪者给原始观测' },
      { keys: ['勘探'], desc: '追出附近哪片缓坡黏地能挖阱、旁边有燧石/枯木/水' }
    ]
  },
  {
    group: '🐾 狩猎 · 侦查前置',
    commands: [
      { keys: ['观察兽迹', '看足迹'], desc: '辨认蹄印的物种、新旧、方向' },
      { keys: ['勘察兽道'], desc: '连续多昼夜察看象群饮水兽道，确认转弯处' },
      { keys: ['感知风向'], desc: '查看风向与气味传播，靠近猎物别顺风' },
      { keys: ['潜行'], desc: '压低身形移动，兽鼻子就没那么灵了（耗体力）' },
      { keys: ['跟踪象群'], desc: '长时间潜行尾随（数小时，耗饱腹与体力）' },
      { keys: ['停止跟踪'], desc: '结束尾随' }
    ]
  },
  {
    group: '🎯 狩猎 · 交锋',
    commands: [
      { keys: ['呐喊', '吼叫'], desc: '大声吼叫惊赶兽群（单人弱，多人齐喊强，全族都听得见）' },
      { keys: ['投放滚石'], desc: '拉绳放石，轰隆隆巨响惊赶兽群' },
      { keys: ['退开', '后退', '慢慢退'], desc: '象群冲你叫时侧身缓退（最稳当）' },
      { keys: ['站住', '别动', '迎着它'], desc: '站定大吼赌它只是吓唬（佯攻多半收场）' },
      { keys: ['快跑', '跑', '逃'], desc: '转身就跑（背对它等于认输，多半会追上来）' },
      { keys: ['刺腹', '扎肌腱', '捅腋下'], desc: '用石矛刺杀被困巨兽（部位不同风险各异）' },
      { keys: ['刺杀', '收尾'], desc: '自动选最优部位给困兽最后一击' },
      { keys: ['查看陷坑'], desc: '靠近陷坑看坑里的巨兽（愤怒期靠太近会被甩伤）' }
    ]
  },
  {
    group: '🔨 手工 · 采集',
    commands: [
      { keys: ['捡鹅卵石'], desc: '到河边浅滩捡锤石（取之不尽）' },
      { keys: ['敲燧石'], desc: '到岩壁敲燧石，打石刃用（露头有限）' },
      { keys: ['削木柄', '取木柄', '捡枯枝'], desc: '到枯木丛折一根顺直枝干做矛柄' },
      { keys: ['搓皮绳'], desc: '消耗背包里一份兽肉，搓成细皮绳（绑石矛用）' },
      { keys: ['制作石斧'], desc: '两块卵石 + 三块燧石，打制约半天（托管等待）' },
      { keys: ['制作石矛'], desc: '两块燧石 + 一根直木柄 + 一条皮绳（需先有石斧），制约四五个时辰' },
      { keys: ['造拖架'], desc: '两根削直长杆 + 皮绳捆成 A 字框（需石斧，约两个半时辰）' },
      { keys: ['剥皮', '剥离兽皮'], desc: '从附近尸体上剥下整张生兽皮（需石片/石斧/石矛）' },
      { keys: ['刮脂', '刮取兽脂'], desc: '从附近尸体上刮下皮肉间的黄色软脂（鞣制用）' },
      { keys: ['剥筋', '剥离兽筋'], desc: '从附近尸体后肢/脊椎附近剥下半透明长筋（缝制用）' },
      { keys: ['鞣制软皮', '鞣皮'], desc: '岩洞环境：生兽皮 + 兽脂 → 鞣制软皮（约两个半时辰，分步/托管均可）' },
      { keys: ['做斗篷', '缝制斗篷'], desc: '岩洞环境：鞣制软皮 + 兽筋 → 兽皮斗篷（约一个多时辰）' },
      { keys: ['做裹腿', '缝制裹腿'], desc: '岩洞环境：鞣制软皮 + 兽筋 → 兽皮裹腿（约大半个时辰）' }
    ]
  },
  {
    group: '⛺ 陷阱 · 大型工序',
    commands: [
      { keys: ['踏勘挖坑地'], desc: '在平缓荒地选猎象陷坑的坑址（单人挖极慢，跨日）' },
      { keys: ['开始挖坑'], desc: '大型陷坑工序链：运土出坑→插尖桩→伪装→验收' },
      { keys: ['看坡设阱'], desc: '选小型落石陷阱（deadfall）的位置' },
      { keys: ['搭石台'], desc: '小型落石陷阱工序链：削肘节→绑绊线→压发条→试机关' },
      { keys: ['察坡备滚石'], desc: '在陡坡上位选猎象滚石的位置' },
      { keys: ['搬石上坡'], desc: '猎象滚石工序链：搭支台→设触发绳→验收' },
      { keys: ['托管 建陷阱'], desc: '自动把剩余陷阱工序一道接一道做完' },
      { keys: ['停建陷阱'], desc: '放下手头没干完的施工' }
    ]
  },
  {
    group: '📖 详情 · 懂原理',
    commands: [
      { keys: ['查看详情 火堆'], desc: '火怎么点着、用什么柴、去哪找（不弹数字）' },
      { keys: ['查看详情 施工'], desc: '工事怎么盖：陷坑/滚石/冻窖/熏沟/熏房/岩洞修缮/落石陷阱' },
      { keys: ['查看详情 象群'], desc: '象群此刻什么状态：世界情绪/对你的姿态/在做什么/种群兴衰' },
      { keys: ['查看详情 陷阱'], desc: '陷阱布好后的状态：压住/砸空/破损/修复' },
      { keys: ['查看详情 死亡'], desc: '受伤濒死的关口与救治条件' },
      { keys: ['查看详情 托管'], desc: '歇下后族人怎么替你活（看族里规矩）' },
      { keys: ['查看详情 追踪'], desc: '长追象群一整天的路数' },
      { keys: ['查看详情 文明'], desc: '这年月走到哪一步' },
      { keys: ['查看详情 工艺'], desc: '手艺会不会、熟不熟，怎么教人' },
      { keys: ['查看详情 材料'], desc: '贝/草筋/黏土/钙粉——自家琢磨的土方料怎么来' },
      { keys: ['查看地标'], desc: '六大命名地标在哪个方向、离得多远（白骨河谷/双乳丘/西风岩画/东坡松林/古战场/长白余脉）' },
      { keys: ['研究 <做法>'], desc: '把自家琢磨的做法说给荒原听——试错够数、料都摸过才算数，成了就是你的私有手艺；可当面教人' },
      { keys: ['导出视频'], desc: '把最近一场成功远征做成约十秒的豆包视频提示词，一键复制拿去生成' }, // mech-ok: 同上，豆包视频提示词=创作者导出工具文案，非游戏内「提示：」UI 前缀
      { keys: ['抹墙'], desc: '持私有技能+砂浆，给近旁的洞壁/火塘壁/坑壁抹浆增强——全服可见、无归属' }
    ]
  },
  {
    group: '🔥 火 · 熏制 · 冬储',
    commands: [
      { keys: ['生火', '点火'], desc: '拢柴刮木生火（耗一根枯木；磨上一阵才点着，守着别走远）' },
      { keys: ['添柴'], desc: '往最近的火塘/熏房灶膛里添枯木（不加数字就添一根）' },
      { keys: ['挖熏沟'], desc: '熏沟工序链：定沟址→掘沟→砌石膛→架横杆→验沟（需紧邻火塘）' },
      { keys: ['建熏房'], desc: '熏房工序链：定房址→立柱→编墙→抹泥封顶→架熏杆→验房（需近岩洞背风）' },
      { keys: ['熏肉', '风干'], desc: '把鲜肉熏成肉干（约六个时辰，可托管）' },
      { keys: ['存窖', '存入粮仓'], desc: '把吃食就地码在洞里 / 存进冻窖' },
      { keys: ['取粮', '取窖'], desc: '从近旁储藏点取吃食（先取最早存下的）' },
      { keys: ['盘点', '查看粮仓'], desc: '看近旁储藏点存着什么、窖口是否结霜' }
    ]
  },
  {
    group: '🍖 生存 · 吃喝补给',
    commands: [
      { keys: ['采集'], desc: '采食附近成熟浆果' },
      { keys: ['捕鱼'], desc: '在河湾/暖水潭捕鱼（鱼群受惊后会散去）' },
      { keys: ['搜索', '搜索灌木'], desc: '碰碰雪兔或獾的运气（十有八九要落空）' },
      { keys: ['饮水'], desc: '饮用附近泉眼的水' },
      { keys: ['吃肉', '吃野果', '进食'], desc: '从背包里取出一份吃了' },
      { keys: ['背包', '行囊'], desc: '查看腰间别着什么、怀里揣着几份肉和野果' }
    ]
  },
  {
    group: '🚶 移动 · 赶路',
    commands: [
      { keys: ['往前 走 1小时'], desc: '按真实速度自动赶路：往哪走用相对方位（往前 / 往左 / 往太阳升起的方向 / 往某处标志）+ 时长（分钟/小时/天）' }, // digit-ok: 指令语法示例（玩家照打的格式）
      { keys: ['左转', '右转', '转身'], desc: '只扭头换个面朝方向，不挪步——先看清四周再决定往哪走' },
      { keys: ['托管 目的 找水'], desc: '托管加目的：路上顺便找水/找吃/找兽群' },
      { keys: ['停止', '取消'], desc: '取消正在进行的托管行动' }
    ]
  },
  {
    group: '👥 协作 · 围猎组织',
    commands: [
      { keys: ['说 xxx'], desc: '对所有在线族人说话；你提到的地名，别人只当道听途说' },
      { keys: ['分工 滚石组'], desc: '自报在围猎里干什么（滚石/警戒/刺击/休息）' },
      { keys: ['分工 退出'], desc: '从围猎活计里退出来' },
      { keys: ['队伍', '分工情况'], desc: '看看现场有谁、各自领了什么活' },
      { keys: ['下一步', '现在该干什么'], desc: '按眼下这个场面，给你一句能立刻做的下一步——场上说坑和象，收了猎则说肉往哪儿存（含自己领的活）' },
      { keys: ['造拖架'], desc: '两根削直长杆 + 皮绳捆成 A 字框（需石斧）' },
      { keys: ['上架 [份数]'], desc: '从近旁尸体上割肉直接码上皮兜（不加数目就装满能装的部分）' },
      { keys: ['卸下', '下货'], desc: '把架上的货卸进近旁仓（窖）' },
      { keys: ['拉起', '挂肩索'], desc: '把脚边撂着的拖架挂上肩拖着走（更慢、更费体力）' },
      { keys: ['查看拖架'], desc: '看架上载了多少、杆子吃不吃得住' }
    ]
  },
  {
    group: '📖 传授 · 面对面学艺',
    commands: [
      { keys: ['教 石斧 给 阿禾'], desc: '你亲手做一遍给他看（自己得先做成过；必须同处一地、现场有料）' },
      { keys: ['观摩'], desc: '学习者看清一遍门道（光看不作数）' },
      { keys: ['试做 石斧'], desc: '学习者自己动手做一遍，做成了才算真会（托管跑成的也算）' },
      { keys: ['练 石斧'], desc: '自己一个人练手（得先前做过一次；没人纠错，手底下更容易走样）' },
      { keys: ['停止教学'], desc: '收手；学习者敲则退出这一场' }
    ]
  },
  {
    // 族中长者（v0.7.19）：**布景**，不是角色（见 elder.js 头注）；他**只教不代工**。
    // 单列一组而不是并进上面那组：上面是"族人之间面对面学"，这里是"向长者学"——
    //   对象不同（长者不可杀、不落盘），失败的话也不一样（他会说"这门手艺不在我手上"）。
    group: '🧑🏫 请教 · 族中长者',
    commands: [
      { keys: ['请教'], desc: '走到族中长者跟前开口——他会把你还没学会的入门技能与手艺，一样一样数给你听' },
      { keys: ['请教 皮囊'], desc: '跟他学一样手艺（他把门道演示一遍，做还得你自己动手；他从不代做）' },
      { keys: ['请教 引导'], desc: '新手引导从头再走一遍——长者一直在洞里，这一步什么时候都作数' }
    ]
  },
  {
    group: '🌙 歇下 · 交代',
    commands: [
      { keys: ['托付族里'], desc: '把这一摊交代给族里，主动歇下——角色留在世上由族人照看；想回来随时「回到荒原」' },
      { keys: ['报告', '查看报告'], desc: '翻看上一次歇下时留下的那份交代（这一趟做了什么、留了哪些活计、往后谁替你张罗）' }
    ]
  },
  {
    group: '⚙️ 其他',
    commands: [
      { keys: ['帮助', 'help', '指令'], desc: '显示本指南' },
      { keys: ['转职', '转换分工', '换分工'], desc: '重新选择你在族群里的分工（随时可改，没有代价）' },
      { keys: ['当前打制', '查询制作进度'], desc: '查看正在托管的打制工序进度' },
      { keys: ['当前环境', '查询场景环境'], desc: '当前时辰、季节、洞内外状态' },
      { keys: ['兽皮状态', '查询兽皮'], desc: '查看生皮腐败倒计时、鞣皮状态、衣物保暖度' }
    ]
  }
];

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

function appendPathMark(player) {
  const last = player.marks.path[player.marks.path.length - 1];
  if (!last || explore.distancePx(last.x, last.y, player.x, player.y) > 8) {
    player.marks.path.push({ x: Math.round(player.x), y: Math.round(player.y), ts: Date.now() });
    if (player.marks.path.length > 200) player.marks.path.shift();
  }
}

/** 采集附近成熟食物（交互半径 75m ≈ 15px，已扣除图标中心偏移）
 *  opts.carry=true：采下先收进背包，不当场吃（毒果仍当场吃下，不带进包）。 */
/** 近旁最近的一处**成熟可采**食物（查询，**无副作用**）——指令「采集」与托管转采共用同一查找口径，
 *  ⛔ 别在别处另写一份"找熟果子"的循环（两处各写一套迟早漂开）。 */
function ripeFoodNear(player, rangePx = 15) {
  let target = null;
  for (const res of state.resources) {
    if (!FOOD_TYPES.has(res.subtype)) continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx && res.lifeCycle?.state === 'ripe' && res.stock > 0) {
      if (!target || d < explore.distancePx(player.x, player.y, target.x + 8, target.y + 8)) target = res;
    }
  }
  return target;
}

function harvest(playerId, opts = {}) {
  const player = state.players.get(playerId);
  const carry = !!opts.carry;
  const target = ripeFoodNear(player);
  if (!target) return { ok: false, error: '附近没有可采摘的成熟食物。' };
  // 携带前先看皮囊：塞满了就不收，也不白采（资源不扣）
  if (carry && bagFoodPortions(player) >= BAG_FOOD_CAP) {
    return { ok: false, error: '腰间皮囊已经塞得鼓鼓囊囊，再塞野果就要挤烂了——先吃掉一些再装。' };
  }
  // 先定"这颗有没有毒"——必须在扣存量**之前**，托管转采（noPoison）反悔时不白扣。
  const poisonous = target.subtype === 'berry'
    && (target.poisonous === true || Math.random() < life.BERRY_POISON_CHANCE);
  if (poisonous && opts.noPoison) {
    return { ok: false, error: '那一丛的果子看着不对劲，先不动它。' };
  }
  target.stock--;
  // —— P1：记录一次采集植物的行为（驯化进度 L1 用；不弹给玩家）——
  //   专采同一种植物 → C6 domestication_drift 的长期行为信号。
  if (ecology && typeof ecology.noteGather === 'function') {
    ecology.noteGather(target.subtype, opts.now || Date.now());
  }
  // —— L1：嚼剩 / 落下的籽（农耕起源的触发点）——
  // 只做"世界里有籽"这个事实，**不提示玩家**、不弹任何数字。
  // 过些天它自己决定发不发芽（ecology.tickSprouts）。能不能种出来是玩家社群的事（L4）。
  if (ecology && typeof ecology.dropSeed === 'function' && target.subtype === 'berry') {
    const S = CONFIG.config.seed || {};
    if (S.enabled && Math.random() < (S.dropChance || 0)) {
      ecology.dropSeed(
        player.x + (Math.random() - 0.5) * 10,
        player.y + (Math.random() - 0.5) * 10,
        opts.now || Date.now()
      );
    }
  }
  // 按食物表进食：applyFood 会先做一次动作即时刷新，再落效果。
  // 浆果当前默认可食，偶发有毒（未来可把 poisonous 直接挂到地图资源上）。
  let foodId = target.subtype === 'fish' ? 'fish' : 'berry';
  if (poisonous) foodId = 'berry_poison';
  let stored = false;
  let eaten;
  if (carry && !poisonous) {
    addFoodToBag(player, 'berry', '野果', 1);
    stored = true;
    eaten = { poisonous: false, food: { label: '野果' } };
  } else {
    eaten = life.applyFood(player.life, foodId, { night: explore.isNight() });
  }
  let exhausted = false;
  if (target.stock <= 0) {
    target.lifeCycle.state = 'depleted';
    target.lifeCycle.since = Date.now();
    target.lifeCycle.nextAt = Date.now() + BERRY_RECOVER_MS * TIME_SCALE;
    exhausted = true;
    // 【Token 生命周期】资源耗尽 → 观察 token（resource:{id}）标记失效
    emitEntityDestroy('resource:' + target.id, 'resource');
    saveResources();
  }
  savePlayer(player);
  const leftover = exhausted ? '丛中果实已被采尽。' : `丛中${quant.plantWord(target.stock)}。`;
  const lead = stored
    ? `你从「${target.name}」采了一份野果，没当场吃，用树叶包好收进了皮囊。`
    : `你从「${target.name}」采了一份${eaten.food.label}。${eaten.text}`;
  return {
    ok: true, action: 'harvest', poisonous: eaten.poisonous,
    message: lead + leftover,
    ...observe(playerId)
  };
}

/** 饮水 */
function drink(playerId) {
  const player = state.players.get(playerId);
  const rangePx = 15;
  for (const res of state.resources) {
    if (res.subtype !== 'spring') continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx) {
      // 动作即刷新；泉水按食物表补水（life.applyFood 内部先 refresh）
      life.applyFood(player.life, 'spring', { night: explore.isNight() });
      savePlayer(player);
      return { ok: true, action: 'drink', message: `你在「${res.name}」俯身饮下泉水，口舌润泽。`, ...observe(playerId) };
    }
  }
  return { ok: false, error: '附近没有泉眼。循水声、低洼密植处去寻。' };
}

/** 记录附近发现到经验地图（永久） */
function recordNearby(playerId) {
  const player = state.players.get(playerId);
  const rangePx = explore.VISIBLE_RANGE_M / explore.PX_PER_METER * 2;
  const newly = [];
  for (const res of state.resources) {
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d > rangePx) continue;
    const isNew = recordDiscovery(player, {
      id: res.id, type: res.subtype, x: res.x, y: res.y, name: res.name,
      foodState: res.lifeCycle?.state || null
    });
    if (isNew) {
      newly.push(res.name);
      // —— 探索里程碑入史（T1）：首次亲手确认新资源点 ——
      try {
        chronicle.recordWorldEvent({
          type: 'exploration_resource',
          text: `在「${res.name}」记下了一处可用的所在，往后再不用瞎摸了。`,
          ts: Date.now(),
          meta: { resourceId: res.id, resourceName: res.name, subtype: res.subtype, playerId: player.id }
        });
      } catch (err) { console.warn(`[world] 资源入史失败：${err.message}`); }
    }
  }
  savePlayer(player);
  return {
    ok: true, action: 'record',
    message: newly.length ? `你把这些发现刻入了经验地图：${newly.join('、')}。此后它们的荣枯变迁会给你报信。`
                          : '视野内没有新的发现可记录。',
    ...observe(playerId)
  };
}

/** 捕鱼：南境泉眼/河滩的限时采集动作（文字事件，无数值）
 *  opts.carry=true：捕到先收进皮囊，不当场吃。 */
function fishAt(playerId, opts = {}) {
  const player = state.players.get(playerId);
  const carry = !!opts.carry;
  const rangePx = 15;
  let target = null;
  for (const res of state.resources) {
    if (res.subtype !== 'fish') continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx && (!target || d < explore.distancePx(player.x, player.y, target.x + 8, target.y + 8))) target = res;
  }
  if (!target) return { ok: false, error: '附近没有可以下手的活水。鱼汛在南境的河湾与暖水潭。' };
  if (target.lifeCycle?.state !== 'active') {
    return { ok: false, error: '鱼群受惊还没回来，水面上只剩气泡。等一阵子再来。' };
  }
  if (carry && bagFoodPortions(player) >= BAG_FOOD_CAP) {
    return { ok: false, error: '皮囊塞得满满当当，这鱼塞不下了——先吃掉些再带。' };
  }
  let message;
  if (carry) {
    // 捕到收着：不进腹，存为烤鱼份；鱼群照样受惊散去
    addFoodToBag(player, 'fish', '烤鱼', 1);
    message = '你守在水边，趁鱼群翻起扑上去——摸到几尾活鱼。来不及生火，用大叶子包好收进了皮囊。水湾安静下来，鱼群散了。';
  } else {
    // 捕到：按食物表进食（鱼=蛋白质，饱腹惯性 1.7；applyFood 内部先做动作即时刷新）；鱼群受惊散去
    life.applyFood(player.life, 'fish', { night: explore.isNight() });
    message = '你守在水边，趁鱼群翻起的间隙扑上去——摸到几尾活鱼，腥气重，但顶饿。水湾安静下来，鱼群散了。';
  }
  target.lifeCycle.state = 'scared';
  target.lifeCycle.since = Date.now();
  target.lifeCycle.nextAt = Date.now() + FISH_SCARED_MS * TIME_SCALE;
  saveResources();
  savePlayer(player);
  return {
    ok: true, action: 'fish',
    message,
    ...observe(playerId)
  };
}

/** 搜索灌木：兔/獾概率事件（有概率失败；搜过一片灌木后要等它缓过来）
 *  opts.carry=true：逮到先收进皮囊，不当场剥皮吃掉。 */
function searchBush(playerId, opts = {}) {
  const player = state.players.get(playerId);
  const carry = !!opts.carry;
  const rangePx = 15;
  let target = null;
  for (const res of state.resources) {
    if (res.subtype !== 'bush') continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx && (!target || d < explore.distancePx(player.x, player.y, target.x + 8, target.y + 8))) target = res;
  }
  if (!target) return { ok: false, error: '附近没有灌木丛可搜索。' };
  if (target.searchCooldownUntil && Date.now() < target.searchCooldownUntil) {
    return { ok: false, error: '这片灌木刚刚被翻动过，惊魂未定——换个地方，或者晚些再来。' };
  }
  if (carry && bagFoodPortions(player) >= BAG_FOOD_CAP) {
    return { ok: false, error: '皮囊塞满了，这只活物塞不下——先吃掉些再搜。' };
  }
  target.searchCooldownUntil = Date.now() + BUSH_COOLDOWN_MS * TIME_SCALE;
  const roll = Math.random();
  let message;
  // 猎物 = 蛋白质/肉类：按食物表进食（高饱腹惯性）；carry 则存进皮囊
  if (roll < 0.45) {
    if (carry) {
      addFoodToBag(player, 'rabbit', '烤兔肉', 1);
      message = '你屏住呼吸猛地按进灌木深处——一只雪兔！你顾不上剥皮，赶紧用草绳捆了收进皮囊。';
    } else {
      life.applyFood(player.life, 'rabbit');
      message = '你屏住呼吸，猛地按进灌木深处——一只雪兔！挣扎的爪子划破了你的手背，但这顿饭稳了。';
    }
  } else if (roll < 0.6) {
    if (carry) {
      addFoodToBag(player, 'badger', '烤獾肉', 1);
      message = '你循着土腥味刨开灌木根——一头肥獾！它咬你一口，你把它按住捆了收进皮囊，没当场剥。';
    } else {
      life.applyFood(player.life, 'badger');
      message = '你循着土腥味刨开灌木根——一头肥獾！它咬了你一口，但你咬得更快。';
    }
  } else {
    life.refresh(player.life, { night: explore.isNight() }); // 扑空也是动作：刷新一次
    life.addFatigue(player.life, 0.3);
    message = '你在灌木里翻了半天，只惊起几只飞虫。风声，只有风声。';
  }
  savePlayer(player);
  return { ok: true, action: 'search', message, ...observe(playerId) };
}

/**
 * 聊天：「说 xxx」广播给所有在线族人。
 * 游戏机制不做知识同步：消息里提到的命名地标，对听者只是"道听途说"的灰色传说，
 * 必须本人亲自走到跟前才会点亮。这符合旧石器时代的认知：没亲眼见过 = 不知道。
 */
// ============ 侦查系统（狩猎前置技能） ============
// 信息两档：追踪者(role=scout)返回详细测绘面板；其余角色返回精简结论。
// 当前为确定性伪随机数据（基于坐标+当前小时），先把指令契约与两档面板跑通；
// 兽群/水源真实数据接入见进度表。所有知识仍只属本人，不可共享。
function isVeteranScout(player) { return player.role === 'scout'; }

// 玩家是否掌握象群相关知识（象群夜栖地/跟踪过象群/记录过象道）
function hasHerdKnowledge(player) {
  const list = (player && player.marks && player.marks.confirmed) || [];
  for (const m of list) {
    const n = m.name || '';
    if (n.indexOf('象') >= 0 || n.indexOf('猛犸') >= 0) return true;
  }
  if (player && player.tracking) return true; // 正在跟踪象群
  return false;
}

// 共享陷阱的踏勘可见性：坑位世界共享，用途私有。
// member：只报"地面异常"，不点破用途、不报 owner；
// scout 无象群知识：给更细的原始观测但不下结论；
// scout 有象群知识：可推断用途（仍不知 owner 是谁）。
function surveyTrapLines(player, t) {
  // G1 plaster 增强处境：坑壁抹过浆，谁 scout 都看得到（全服可见、无归属，方案 A）
  const lines = surveyTrapLinesBase(player, t);
  if (t && t.enhanced) {
    lines.push(`> 坑壁抹着${plasterGradeLabel(t.enhanced.grade)}的浆——比单用土泥结实得多。`);
  }
  return lines;
}

function surveyTrapLinesBase(player, t) {
  // P1-2（docs/07）：普通玩家不再一律"地面异常黑盒"——能看出是人工工事、看不出用途/归属。
  if (!isVeteranScout(player)) {
    if (t.type === 'boulder') {
      return ['坡顶有石体支台的痕迹，像被人备过什么机关——看得出是人工的，却猜不透是给什么兽设的、又是谁的。'];
    }
    return ['地面异常：这一带浮土是新翻的，脚下微微发空，像是底下被人掏过又草草盖了回去。'];
  }
  const head = '【地面异常观测】此处浮土新翻，脚下似有空腔，土层被动过。';
  if (hasHerdKnowledge(player)) {
    if (t.type === 'big_pit') {
      return [
        head,
        '坑体轮廓规整，边缘留着人工踩踏痕，覆土方向正对着象道来向——这像是为大型兽类设的陷坑。',
        '> 用途靠你自己判；看不出是谁布的。'
      ];
    }
    // P1-1：boulder 专属分支——高阶+象群知识者能识别滚石，不再误读成小兽落石。
    if (t.type === 'boulder') {
      return [
        head,
        '坡顶石体重压痕齐整，支台木屑与触发绳拖痕清晰——这是坡顶备的滚石，专等象群到坡下再放。',
        '> 无归属：这坡是大家的，谁都能拉这根绳。'
      ];
    }
    return [
      head,
      '坡边有石体重压痕与肘节支木残屑——这像是为小兽设的落石，与象道无干。',
      '> 看不出是谁布的。'
    ];
  }
  return [
    head,
    '坑体轮廓规整，覆土方向整齐，不像是自然塌陷。',
    '> 单凭眼前这处土，说不准是给谁设的。'
  ];
}
function detRand(seed) { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x); }
function regionName(y) { return y < 165 ? '北境冻土高原' : y < 330 ? '中部荒原过渡带' : '南境河谷林地'; }

// ============ 行囊（背包）系统 ============
// 叙事化小量：一把斧别在腰上，怀里揣几份肉/果。不写重量数字，只给叙事。
const BAG_FOOD_CAP = 8;                 // 皮囊：果/蛋这类小食最多揣 8 份（叙事容量）
const MEAT_FOOD = new Set(['meat', 'rabbit', 'badger', 'fish', 'half_dried']);
const FOOD_LABEL = { meat: '兽肉', rabbit: '烤兔肉', badger: '烤獾肉', fish: '烤鱼', berry: '野果', dried_meat: '肉干', half_dried: '半干肉' };

// ============ 背肉上限（v0.5.2 校准）：一个人一次**背**得动 50 kg ============
// 与"皮囊揣果子"分开：果子按份揣，肉按斤背。一头猛犸 2.7 t，光靠背，一个人一趟走不掉 2%——
// 于是"分割要时间、搬运要往返"就是大型狩猎真正的门槛（不是能不能杀，是能不能搬完）。
// v0.5.1 曾把背运写成 100 kg，那是**拖曳**的量级（极地人力拖曳常态 90–160 kg），误放在了肩上；
// 本版把 100 kg 归位给拖架（transport，150 kg），肩上只留现实的 50 kg。
const MEAT_KG_PER_PORTION = CONFIG.KG_PER_PORTION;          // 鲜肉：0.375 kg/份
const DRY_KG_PER_PORTION = CONFIG.KG_PER_PORTION / 3;       // 肉干脱水后约 1/3 重
const HALF_KG_PER_PORTION = CONFIG.KG_PER_PORTION * 0.64;   // 半干肉只脱表层水：0.24 kg/份
/** 某类食物"单份"有多重——背包称重与拖架装载共用同一口径，避免两处各写各的 */
function kgPerPortionOf(kind) {
  if (kind === 'dried_meat') return DRY_KG_PER_PORTION;
  if (kind === 'half_dried') return HALF_KG_PER_PORTION;
  return MEAT_KG_PER_PORTION;
}
/** 身上背着的肉（含半干肉、肉干）合计多少公斤 */
function bagMeatKg(player) {
  return (player.inventory || []).filter(i => i.type === 'food').reduce((s, i) => {
    if (i.kind === 'dried_meat' || i.kind === 'half_dried' || MEAT_FOOD.has(i.kind)) {
      return s + (i.portions || 0) * kgPerPortionOf(i.kind);
    }
    return s;
  }, 0);
}
/** 还能再背多少"份鲜肉"（受背运上限约束：默认 50 kg ≈ 133 份） */
function meatSpace(player) {
  return Math.max(0, Math.floor((CONFIG.config.carry.maxKg - bagMeatKg(player)) / MEAT_KG_PER_PORTION));
}

/**
 * 携带物所处的**环境气温**（皮囊与拖架都不保温，随环境冻融）。
 * 修的是一个真漏洞：v0.5.0 加了温度相关腐坏，却只用在尸体(carcass)与粮仓(larder)上，
 *   world.js 里 7 处 isFoodSpoiled 全没传 tempC —— 于是"地上零下 24℃ 的肉能放 60 天，
 *   揣进同一片雪地里的皮囊 24 小时就馊了"，冬季储运整条链被人为掐断。
 * 注意一个反直觉但真实的细节：**岩洞里比外头暖**（洞内恒温 ≈2℃）——
 *   所以严冬里肉搁在外面冻着反而存得住，搬进洞里倒容易坏。
 * @param {object} target 有 x/y 的角色或坐标（拖架同理）
 */
function ambientHere(target, now = Date.now()) {
  const x = target && typeof target.x === 'number' ? target.x : null;
  const y = target && typeof target.y === 'number' ? target.y : 220;
  if (x !== null && inCave(x, y)) return larder.CAVE_TEMP_C;
  return life.ambientTempC(now, y);
}
/** 便捷：给 isFoodSpoiled 用的 opts */
function spoilOpts(target, now = Date.now()) {
  return { tempC: ambientHere(target, now) };
}

// ============ 坏食管理（v0.7.21 · 神经元 food_rot_guard 的喂线与清理）============
/**
 * 喂给 food_rot_guard 神经元的原始事实：身边吃食的腐坏紧迫度。
 * 口径只落在此一处（dendrites.FOOD_ROT 的归一化在这里被调用方消费）：
 *   raw = { soonest: 0..1, spoiled: 份数 }
 *   - soonest = 最紧急那批还剩多少保质期（1=刚到手, 0=马上坏）；没有非坏批次时回落到 1（没事可担心）。
 *   - spoiled  = 已经发馊的份数（>0 时 dendrite 直接判 100，一票到底）。
 * 【范围】腰间皮囊（player.inventory 里的 food）+ 脚下堆放点/冻窖（storeAt(player).store）。
 *   不含别人的行囊、不含远处的仓——"身边"才是这玩家的责任。
 * @param {object} player
 * @param {number} [now]
 */
function foodRotRaw(player, now = Date.now()) {
  const opts = spoilOpts(player, now);
  let minSoonest = 1;   // 最小"剩余保质期比例"
  let spoiled = 0;
  const consider = (kind, storedAt, portions) => {
    if (!kind || typeof storedAt !== 'number') return;
    const dur = life.spoilDurationMs(kind, opts.tempC);   // 未知类别 → Infinity，跳过
    if (!isFinite(dur) || dur <= 0) return;
    if (life.isFoodSpoiled(kind, storedAt, now, opts)) { spoiled += (portions || 0); return; }
    const fracRemaining = Math.max(0, Math.min(1, (dur - (now - storedAt)) / dur));
    if (fracRemaining < minSoonest) minSoonest = fracRemaining;
  };
  // 行囊
  for (const it of (player.inventory || [])) {
    if (it && it.type === 'food') consider(it.kind, it.storedAt, it.portions);
  }
  // 脚下堆放点 / 冻窖
  const store = storeAt(player).store;
  if (store && Array.isArray(store.items)) {
    for (const it of store.items) consider(it.kind, it.storedAt, it.portions);
  }
  return { soonest: minSoonest, spoiled };
}

/**
 * 统计身边已发馊的吃食份数（不修改任何状态，纯盘账）。供约束外壳在"动手前"决定文案。
 */
function countSpoiledFood(player, now = Date.now()) {
  const opts = spoilOpts(player, now);
  let spoiled = 0;
  const bag = (player.inventory || []).filter(i => i && i.type === 'food');
  for (const it of bag) if (life.isFoodSpoiled(it.kind, it.storedAt, now, opts)) spoiled += (it.portions || 0);
  const store = storeAt(player).store;
  if (store && Array.isArray(store.items)) {
    for (const it of store.items) if (life.isFoodSpoiled(it.kind, it.storedAt, now, opts)) spoiled += (it.portions || 0);
  }
  return spoiled;
}

/**
 * 清掉身边已经发馊的吃食（行囊 + 脚下仓）。这是托管自动处理的具体动作——
 * "托管再久也不会误食馊肉"靠的就是这一下：坏的被丢掉，不等他咽下去。
 * ⚠️ 资源无归属（铁律 7）：脚下的仓里别人的馊肉同样清掉——馊肉对谁都是馊肉，清了没坏处。
 * @returns {number} 清掉的份数
 */
function clearSpoiledFood(player, now = Date.now()) {
  const opts = spoilOpts(player, now);
  let removed = 0;
  // 1) 行囊
  if (player.inventory && Array.isArray(player.inventory)) {
    const kept = [];
    for (const it of player.inventory) {
      if (it && it.type === 'food' && life.isFoodSpoiled(it.kind, it.storedAt, now, opts)) {
        removed += (it.portions || 0);
        emitItemDestroy(it);   // M02：行囊馊肉被清掉 → token 失效（store/larder 段无 uid 条目不在此列）
      } else kept.push(it);
    }
    player.inventory = kept;
  }
  // 2) 脚下堆放点 / 冻窖
  const store = storeAt(player).store;
  if (store && Array.isArray(store.items)) {
    const kept = [];
    for (const it of store.items) {
      if (life.isFoodSpoiled(it.kind, it.storedAt, now, opts)) removed += (it.portions || 0);
      else kept.push(it);
    }
    store.items = kept;
    larder.save();
  }
  if (removed > 0) savePlayer(player);
  return removed;
}

// ============ 托管自动掩埋（C2 corpse_hygiene 的强档动作 · Q1）============
/**
 * 托管角色处理脚边的弃尸。守卫与指令「掩埋尸体」**同一套**（走 defense.buryCarcassCore），
 * ⛔ 不在这里另写一份判定——两处各写一套迟早漂开。
 * 三道守卫：① 附近得有残骸 ② 已埋过不重复 ③ **还有肉的不埋**（埋了可惜，先分割）。
 * @param {object} player
 * @param {boolean} dryRun  true = 只看"能不能埋"，返回状态串且**无副作用**
 *                          （神经元要先据此挑文案，不能先动手再改口）
 * @returns {string|boolean} dryRun: 'ok' | 'none' | 'buried' | 'has_meat'；否则 = 是否真埋了
 */
function tryBuryNearbyCarcass(player, dryRun = false) {
  if (!player || (player.life && player.life.dead)) return dryRun ? 'none' : false;
  const list = carcass.nearbyAny(player.x, player.y, 10);
  const c = (list || [])[0];
  if (!c) return dryRun ? 'none' : false;
  if (c.buried) return dryRun ? 'buried' : false;
  if (c.remaining > 0) return dryRun ? 'has_meat' : false;   // 还有肉 ⇒ 不埋（同指令口径）
  if (dryRun) return 'ok';
  if (!defense.buryCarcassCore(player).ok) return false;
  savePlayer(player);
  return true;
}

// ============ 托管自动转采（C3 forage_broaden 的强档动作 · Q1）============
/**
 * 大型猎物稀缺时，托管角色改从近旁的成熟植物/野果上取一份（§1.6：采集属可托管的机械活）。
 * 查找口径与结算**都走 harvest 那条管道**（ripeFoodNear + harvest），⛔ 不另写一套。
 * 与指令「采集」的差别：① 不强吃可疑的果子（noPoison——托管不该替玩家赌运气）
 *                     ② 采到即收进皮囊（carry），不产生玩家报告（叙事由神经元那条 notice 负责）。
 * @param {boolean} dryRun true = 只看能不能采，返回状态串且**无副作用**
 * @returns {string|boolean} dryRun: 'ok' | 'none' | 'bag_full'；否则 = 是否真采到了
 */
function tryForageNearby(player, dryRun = false) {
  if (!player || (player.life && player.life.dead)) return dryRun ? 'none' : false;
  if (!ripeFoodNear(player)) return dryRun ? 'none' : false;
  if (bagFoodPortions(player) >= BAG_FOOD_CAP) return dryRun ? 'bag_full' : false;
  if (dryRun) return 'ok';
  const r = harvest(player.id, { carry: true, noPoison: true });
  return !!(r && r.ok);
}

// ============ 拖架联动（v0.5.2）============
/**
 * 当前"拖运状态"：拖着什么、装了多少、走多快。
 * 拖架让一个人一趟从"背 50 kg"变成"背 50 + 拖 150 = 200 kg"——但走得更慢、更费体力。
 * @returns {{t:object|null, loaded:boolean, speedMul:number, fatigueMul:number}}
 */
function haulerState(player) {
  const t = transport.attachedOf(player.id);
  if (!t) return { t: null, loaded: false, speedMul: 1, fatigueMul: 1 }; // physics-ok: 无拖架=原速；拖曳速度倍率(0.6)物理锚点(极地人力拖曳 2-3km/h)在 config
  const loaded = !!(t.load && t.load.length);
  return {
    t, loaded,
    speedMul: CONFIG.haulSpeedMul(true, loaded),
    fatigueMul: loaded ? CONFIG.config.transport.fatigueMul : 1
  };
}
/**
 * 割肉节奏（1:1 真实时间）：每人自己按时间攒"可割额度"。
 * 多人同时分割 → 各算各的额度，所以人越多越快——这正是"大型狩猎要人手"的机制来源。
 * @returns {number} 本次最多可割多少份
 */
function carveAllowance(player, now = Date.now()) {
  const since = player.carveAt || now;
  return CONFIG.carveBudget(now - since);
}

/** 把围猎参与人数算出来：在场并**在线**、且离兽群/坑位够近的人，才算"在赶象" */
function huntPartyCount(herd, pit) {
  const R = CONFIG.config.hunt.driveRadiusPx;
  let n = 0;
  for (const p of state.players.values()) {
    if (!p.online) continue;
    const dHerd = Math.hypot(p.x - herd.x, p.y - herd.y);
    const dPit = pit ? Math.hypot(p.x - pit.x, p.y - pit.y) : Infinity;
    if (Math.min(dHerd, dPit) <= R) n++;
  }
  return n;
}

function bagFoodPortions(player) {
  return (player.inventory || []).filter(i => i.type === 'food').reduce((s, i) => s + (i.portions || 0), 0);
}

/** 把一份食物收进背包：同类合并计数（但已馊的旧批次不并入新采食物，避免新食物继承旧 storedAt 被误判馊） */
/**
 * 把一份食物收进背包：同类合并计数（但已馊的旧批次不并入新采食物，避免新食物继承旧 storedAt 被误判馊）
 * @param {number} [storedAt] 收储时刻。**转移**既有食物时必须传原批次的时间戳——
 *   否则"从冻窖取出来"会把年龄重置成"刚到手的"，等于给储粮洗白、无限保鲜。
 */
function addFoodToBag(player, kind, label, n = 1, storedAt) {
  player.inventory = player.inventory || [];
  const stamp = (typeof storedAt === 'number' && storedAt > 0) ? storedAt : Date.now();
  // 连坐修复（v0.4.2 起）+ 合并次序修复（v0.4.8）：
  // 优先并入「仍新鲜」的同种类批次——避免已馊批次排在前面时，新采新鲜食物被 find 误判、
  // 另起一份造成背包碎片；已馊批次视为独立旧货，不继承其 storedAt。
  const fresh = player.inventory.find(i =>
    i.type === 'food' && i.kind === kind && !life.isFoodSpoiled(i.kind, i.storedAt, Date.now(), spoilOpts(player)));
  if (fresh) {
    fresh.portions += n;
    // 合并时取**更早**的时间戳：就低不就高，绝不因为合并而变新鲜
    if (stamp < (fresh.storedAt || stamp)) fresh.storedAt = stamp;
    // 新鲜批次本就带 uid（创建时已赋）；防御性补一次——老夹具批次缺失时不致匿名入观察
    itemTokens.ensureItemUid(fresh);
    return fresh;
  }
  const item = { type: 'food', kind, label: label || FOOD_LABEL[kind] || '食物', portions: n, storedAt: stamp };
  itemTokens.ensureItemUid(item);   // M02：新物品幂等赋 uid（key = 'item:'+uid），push 前
  player.inventory.push(item);
  return item;
}

// 石斧成色描述（scout 给原始工艺观测；member 给直白话，绝无攻击力数值）
function axeObs(w) {
  return ({
    fine:  `腰间石斧（精）：打片角度匀净，贝壳状断口连贯，刃线如弧，几无崩缺。刃口——${w.edge || '月弧光洁'}。`,
    fair:  `腰间石斧（尚）：两面打片较稳，断口平整，刃线连续，局部小崩缺。刃口——${w.edge || '平直有小缺'}。`,
    rough: `腰间石斧（粗）：打片深浅不一，断口参差，刃线几处崩缺，锤痕杂乱。刃口——${w.edge || '参差多崩口'}。`
  }[w.quality]) || '腰间别着一把打出来的石斧。';
}
function axePlain(w) {
  return ({
    fine:  '一把石斧，刃口光洁如月，两面弧度匀净，拿在手里沉而趁手。',
    fair:  '一把石斧，刃口还算平直，两面敲得齐整，是件能用的家伙。',
    rough: '一把石斧，刃口还参差不齐，握柄处也磨得粗粝——能使，但不算体面。'
  }[w.quality]) || '腰间别着一把打出来的石斧。';
}

// 石矛成色描述（scout 给原始工艺观测；member 给直白话，绝无攻击力数值）
function spearObs(w) {
  return ({
    fine:  `背上石矛（精）：矛尖修长，两面对齐，棱线笔挺，尖锋如锥。刃口——${w.edge || '尖锋如锥，两面对齐，棱线笔挺'}。`,
    fair:  `背上石矛（尚）：矛尖尚可，一面略偏，棱线有小崩，整体还算直。刃口——${w.edge || '尖锋尚可，一面略偏，棱线有小崩'}。`,
    rough: `背上石矛（粗）：矛尖钝厚，两面不齐，崩口较多，棱线歪斜。刃口——${w.edge || '尖锋钝厚，两面不齐，崩口较多'}。`
  }[w.quality]) || '背后斜插着一支打出来的石矛。';
}
function spearPlain(w) {
  return ({
    fine:  '一支石矛，矛尖如锥，棱线笔挺，木柄缠得紧实——扎出去又准又狠。',
    fair:  '一支石矛，矛尖还算锐利，棱线略有小崩，握在手里趁手。',
    rough: '一支石矛，矛尖钝厚不齐，木柄缠得也粗——能扎人，但不算趁手。'
  }[w.quality]) || '背后斜插着一支打出来的石矛。';
}

/** 查看行囊：遍历 inventory，武器按成色、食物按份数列示；空了如实说 */
function viewInventory(playerId) {
  const player = state.players.get(playerId);
  player.inventory = player.inventory || [];
  const isScout = isVeteranScout(player);
  const inv = player.inventory;
  if (!inv.length) {
    return { ok: true, action: 'scout', title: '【行囊】',
      lines: isScout
        ? ['【行囊清点】', '腰间皮囊空空，别在腰上的只剩磨旧的皮条——一件家伙、一口吃食都没有。']
        : ['你摸了摸腰间——皮囊空空，什么也没带。'],
      ...observe(playerId) };
  }
  const lines = [];
  if (isScout) lines.push('【行囊清点】');
  // 武器（石斧按 quality/edge 成色，不写攻击力）
  const axes = inv.filter(i => i.type === 'stone_axe');
  for (const w of axes) lines.push(isScout ? axeObs(w) : axePlain(w));
  // 石矛（单独列，背后斜插）
  const spears = inv.filter(i => i.type === 'stone_spear');
  for (const w of spears) lines.push(isScout ? spearObs(w) : spearPlain(w));
  // 食物（肉/野果按份数列示；收储久了会发馊 —— **但要认得出**，见 knowsFoodSafety）
  const foods = inv.filter(i => i.type === 'food');
  if (foods.length) {
    const nowFood = Date.now();
    // 【铁律 8 · 一类：真实但不被认知】腐坏照实算；**标不标"发馊"看角色会不会辨食**。
    //   没学过的人看这堆肉跟好肉没两样 —— 他要到咽下去才晓得（见 eatFromBag 的腐坏分支）。
    const knows = skills.knowsFoodSafety(player);
    if (isScout) {
      const foodDesc = foods.map(f => {
        const sp = life.isFoodSpoiled(f.kind, f.storedAt, nowFood, spoilOpts(player));
        return `${f.label}×${f.portions}${(sp && knows) ? '（发馊）' : ''}`;
      }).join('，');
      lines.push('食储：' + foodDesc + '。肉一份顶饿耐放，果一份止渴易烂，放久了都要坏。');
    } else {
      const meatP = foods.filter(f => MEAT_FOOD.has(f.kind)).reduce((s, f) => s + f.portions, 0);
      const dryP = foods.filter(f => f.kind === 'dried_meat').reduce((s, f) => s + f.portions, 0);
      const berryP = foods.filter(f => f.kind === 'berry').reduce((s, f) => s + f.portions, 0);
      // 兜底：将来新增的吃食种类也不至于"揣着却看不见"
      const otherP = foods.filter(f => !MEAT_FOOD.has(f.kind) && f.kind !== 'dried_meat' && f.kind !== 'berry')
        .reduce((s, f) => s + f.portions, 0);
      const parts = [];
      if (meatP) parts.push('烤好的肉');
      if (dryP) parts.push('肉干');
      if (berryP) parts.push('野果');
      if (otherP) parts.push('其余吃食');
      const bagFeel = quant.bagWord(meatP + dryP + berryP + otherP);
      const spoiled = knows
        ? foods.filter(f => life.isFoodSpoiled(f.kind, f.storedAt, nowFood, spoilOpts(player)))
        : [];
      const spoilNote = spoiled.length
        ? `（其中${spoiled.map(f => `${f.label}×${f.portions}`).join('、')}已经发馊变味，别吃）`
        : '';
      lines.push(`怀里揣着${parts.join('、')}，${bagFeel}${spoilNote}。`);
    }
  } else if (!axes.length && !spears.length) {
    lines.push(isScout ? '（没有可入口的储粮）' : '没什么吃的。');
  }
  // —— 皮张（hide）+ 衣物（gear）——
  const hides = inv.filter(i => i.type === 'hide');
  if (hides.length) {
    const nowInv = Date.now();
    for (const h of hides) {
      if (h.kind === 'raw_hide') {
        const remainH = h.spoilAt ? Math.max(0, Math.round((h.spoilAt - nowInv) / 3600000 * 10) / 10) : 0;
        const spoil = remainH <= 0 ? '已坏' : remainH <= 6 ? `快坏（剩${remainH}h）` : `剩${remainH}h`;
        lines.push(isScout
          ? `生皮（${h.label}）：${spoil}。${h.edge || ''}`
          : `一张生兽皮，${spoil}${h.edge ? '——' + h.edge : ''}。`);
      } else if (h.kind === 'tanned_hide') {
        lines.push(isScout
          ? `鞣软皮（${h.label}）：${h.edge || h.quality || ''}`
          : `一张鞣好的软皮，${h.quality === 'fine' ? '揉得软而润' : h.quality === 'fair' ? '大部分吃脂了' : '硬邦邦的'}。${h.edge || ''}`);
      }
    }
  }
  const gears = inv.filter(i => i.type === 'gear');
  if (gears.length) {
    for (const g of gears) {
      const warmth = g.quality === 'fine' ? '严实挡风' : g.quality === 'fair' ? '大体挡得住' : '漏风漏得厉害';
      lines.push(isScout
        ? `穿戴：${g.label}——${warmth}。${g.edge || ''}`
        : `身上穿着${g.label}，${warmth}。${g.edge || ''}`);
    }
  }
  return { ok: true, action: 'scout', title: isScout ? '【行囊清点】' : '【行囊】', lines, ...observe(playerId) };
}

/** 从背包取出一份食物吃掉：want = 'meat' | 'berry' | 'any'；腐坏食物会致病 */
function eatFromBag(playerId, want) {
  const player = state.players.get(playerId);
  player.inventory = player.inventory || [];
  const now = Date.now();
  // 选食：指定类别直接取该类；'any' 优先取"未腐坏"的，实在没有才退而求其次吃腐坏的
  const fresh = (i) => !life.isFoodSpoiled(i.kind, i.storedAt, now, spoilOpts(player));
  let item = null;
  if (want === 'berry') item = player.inventory.find(i => i.type === 'food' && i.kind === 'berry');
  else if (want === 'meat') item = player.inventory.find(i => i.type === 'food' && MEAT_FOOD.has(i.kind));
  else if (want && want !== 'any') item = player.inventory.find(i => i.type === 'food' && i.kind === want);
  else {
    item = player.inventory.find(i => i.type === 'food' && MEAT_FOOD.has(i.kind) && fresh(i))
        || player.inventory.find(i => i.type === 'food' && i.kind === 'berry' && fresh(i))
        || player.inventory.find(i => i.type === 'food' && fresh(i))
        || player.inventory.find(i => i.type === 'food' && MEAT_FOOD.has(i.kind))
        || player.inventory.find(i => i.type === 'food' && i.kind === 'berry')
        || player.inventory.find(i => i.type === 'food');
  }
  if (!item) {
    const hint = want === 'berry' ? '你腰间没有野果。'
      : want === 'meat' ? '你腰间没有肉。'
      : FOOD_LABEL[want] ? `你腰间没有${FOOD_LABEL[want]}。`
      : '你腰间空空，没什么可吃的。';
    return { ok: false, error: hint };
  }
  // —— 腐败食物：吃了要生病（扣健康 + 染病），且不补饥 ——
  // 【v0.7.21 · 铁律 8 第一类】"吃下去才知坏，会致病"（用户定案）。
  //   认得辨食的人**下口之前**就看出来了；没学过的人**要到这一口之后**才晓得——
  //   所以文案分两档：不是"系统不说"，是**这个人当时确实不知道**。
  if (life.isFoodSpoiled(item.kind, item.storedAt, now, spoilOpts(player))) {
    item.portions -= 1;
    if (item.portions <= 0) {
      emitItemDestroy(item);   // M02：条目吃空移除前 → token 失效
      player.inventory.splice(player.inventory.indexOf(item), 1);
    }
    player.life.illness = true;
    player.life.health = Math.max(0, player.life.health - 12);
    const knewIt = skills.knowsFoodSafety(player);
    life.recordLifeEvent(player.life, 'warning', `族人误食了发馊的${item.label}，腹中绞痛，身子发起热来。`);
    savePlayer(player);
    return { ok: true, action: 'message',
      message: knewIt
        ? `你摸出一份${item.label}——一股馊味直冲鼻子，分明是发馊变坏了。你还是咽了下去，转眼肚子绞起来，身上也发起热。（${life.describeHealth(player.life.health)}）`
        : `你摸出一份${item.label}，三两口咽了下去。没过多久，肚子翻搅起来，身上也发起热来——这才尝出那味道不对，是坏了。（${life.describeHealth(player.life.health)}）`,
      ...observe(playerId) };
  }
  const eaten = life.applyFood(player.life, item.kind, { night: explore.isNight() });
  item.portions -= 1;
  if (item.portions <= 0) {
    const idx = player.inventory.indexOf(item);
    emitItemDestroy(item);   // M02：条目吃空移除前 → token 失效
    player.inventory.splice(idx, 1);
  }
  savePlayer(player);
  return { ok: true, action: 'message',
    message: `你摸出一份${item.label}嚼了。${eaten.text}`, ...observe(playerId) };
}

// ============ 火堆 / 运维 / 托管剧本相关函数 ============

/** 添柴 / 加固火堆。n = 添柴堆数（默认 1，加固火堆传 3）。 */
function igniteOrFeed(playerId, n = 1) {
  const player = state.players.get(playerId);
  const fire = smoke.fires()[0];
  if (!fire) {
    // 没有现成火堆 → 走工序化生火（消耗 2 枯木，倒计时结束后才点燃；见 startFireCmd）
    return startFireCmd(playerId, { woodNeed: 2 });
  }
  // 有火堆 → 添柴
  const woodNeed = n;
  const wood = (player.materials && player.materials.wood) || 0;
  if (wood < woodNeed) {
    return { ok: false, action: 'error',
      error: `怀里那点枯枝抱不成一堆，火起不来（${quant.fuelWord(wood)}）——再去林子里多抱些。` };
  }
  player.materials.wood -= woodNeed;
  smoke.feed(fire, n);
  life.addFatigue(player.life, 1);
  savePlayer(player);
  const isScout = player.role === 'scout';
  const text = isScout
    ? `【加柴观测】\n添 ${n} 根枯枝，火势转旺。\n剩余薪俸：${fire.wood} 根；燃烧余量：${Math.round((fire.burnLeftSec || 0) / 60)} 分钟。`
    : n >= 3
      ? `你添了 ${n} 根枯枝，堆得紧实——这堆火稳到明天早晨都不会灭。`
      : `你添了 ${n} 根枯枝，火又旺起来。`;
  return { ok: true, action: 'scout', title: n >= 3 ? '【加固火堆·彻夜稳燃】' : '【添柴】',
    lines: [ text ], ...observe(playerId) };
}

/** 过滤储备清水：在河道/水源附近可取水 → push inventory kind='spring' */
// ===== 火堆 / 运维 / 托管剧本（找水 · 喝水 · 看状态 · 记资源 · 托管清单 · 今日日志 · 停手 · 起托管）=====
// 实现已搬到 server/worldOps.js（world.js 切分 · 第 6 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 这 8 个函数在 world.js 内零内部调用者，命令路由仍走 w.filterWater / w.startCraftFromHosting 这些，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
// ⚠️ 段首的 igniteOrFeed 有真实内部调用者（生火/添柴两处指令表引用它），留在上面没动。
// ⚠️ startCraftFromHosting 里压着**狩猎不可托管**那道闸——_verify_hunt_not_hostable 会钉（含正向对照）。
// 注入安全：hostAllocate / stopAllocate / startCraft 定义在注入点**之后**，是函数声明（已提升）；
//          readLogBody / savePlayer / observe / addFoodToBag 同理；CRAFTS 与 state 在注入点之前。
const {
  filterWater, drinkWater, viewLifeStatus, markResource,
  listHostingTasks, todayLog, stopCurrentWork, startCraftFromHosting
} = require('./worldOps')({ readLogBody, CRAFTS, state, savePlayer, observe, addFoodToBag,
                           startCraft, hostAllocate, stopAllocate, emitItemDestroy });

// ============ 高阶勘探：从观测里提取哪片缓坡黏地能挖阱、旁边有什么料（双档）============
// 实现已搬到 server/worldScout.js（world.js 切分 · 第 2 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 命令路由仍在 commands/scout.js——它调 w.scoutXxx(pid)，所以**对外导出面一个字段都没变**。
// ⚠️ 同区的 scoutLook / scoutWater / taskView 被 chat / cancelTask / tickTasks 夹住（有内部调用者），本刀未动。
// 注入安全：除 state(638) 外全是函数声明（已提升），含定义在 3593 行的 postureLines。
const {
  scoutEcology, scoutSurvey, scoutTrack,
  scoutTrail, scoutWind, scoutStealth
} = require('./worldScout')({ state, observe, savePlayer, isVeteranScout,
                               surveyTrapLines, detRand, regionName, postureLines });
// —— 象群姿态观测：把「它怎么看你」接进侦察指令 ——
// 只观测，不改姿态（姿态由 fauna.tick 按在场者与红线推进）。
// 返回 []：附近没有象群时不留噪声。
function postureLines(player, isScout) {
  let nearest = null, bestD = Infinity;
  for (const h of fauna.state.herds) {
    if (h.kind !== 'mammoth') continue;
    const d = explore.distancePx(player.x, player.y, h.x, h.y);
    if (d < bestD) { bestD = d; nearest = h; }
  }
  if (!nearest || bestD > 60) return [];
  const post = fauna.describePosture(nearest, isScout ? 'scout' : 'member');
  const head = isScout
    ? `【象群情绪观测】姿态：${post.name}（约 ${Math.round(bestD * explore.PX_PER_METER)}m 外）`
    : '你盯着象群那边看：';
  const lines = [head, ...post.lines];
  // 风向是个体知识：告诉玩家他的气味正在被怎么送
  // dot = 人相对象群的方向 · 风的去向：<0 = 人站在象的上风处（气味被送过去）
  const w = fauna.windVector();
  const dx = player.x - nearest.x, dy = player.y - nearest.y;
  const len = Math.hypot(dx, dy) || 1;
  const dot = (dx / len) * w.x + (dy / len) * w.y;
  if (isScout) {
    lines.push(dot < -0.3 ? '> 你在上风：气味正被送过去，它已经闻到你了。'
             : dot > 0.3 ? '> 你在下风：气味往反方向走，它闻不到你。'
             : '> 侧风：气味飘忽，时有时无。');
  } else {
    if (dot > 0.3) lines.push('你在下风，风把你的气味带走了——它闻不着你。');
    else if (dot < -0.3) lines.push('风把你的气味直直往它那边送——它八成已经知道你在。');
  }
  if (nearest.posture === 'charging' && nearest.chargeWhy && nearest.chargeWhy.length) {
    lines.push(`> 它冲你来的由头：${nearest.chargeWhy[0]}。`);
  }
  // QQ-4「被侵入」四场景：你闯进了它的哪一样东西里（姿态说的是它对你什么态度，这是另一件事）。
  //   只在真命中时给一行——没命中就一句都不说，免得每次看象群都灌一通正确的废话。
  try {
    const inv = fauna.invasionScene(nearest, player, Date.now());
    if (inv && inv.keys && inv.keys.length) {
      lines.push(...fauna.describeInvasion(inv.keys, isScout ? 'scout' : 'member').lines);
    }
  } catch (e) { /* 呈现层不许把一次异常喂给玩家：看不到就算了，别打断观察 */ }
  return lines;
}

function scoutLook(playerId, arg) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你已经疲惫不堪，登高望远头晕目眩，需要先休息。' };
  life.addFatigue(player.life, 2);
  const night = explore.isNight();
  const h = new Date().getHours();
  const n = detRand(player.x * 0.83 + player.y * 0.17 + h);
  const dir = arg || '东方';
  if (night) {
    return { ok: true, action: 'scout', title: '【瞭望】', lines: ['夜色浓重，你什么也看不清。入夜后不宜远距离瞭望。'], ...observe(playerId) };
  }
  const far = n > 0.5;
  const lines = isVeteranScout(player) ? [
    `观测方向：${dir}`,
    far ? `约 ${Math.round(1.2 + n)}km 外似有大型兽类（疑似猛犸）轮廓` : '目力所及，未见大型兽群活动',
    '光线充足，远处识别精度中等'
  ] : [far ? `你朝${dir}眺望，远处好像有巨兽的影子，距离太远看不太清。` : `你朝${dir}眺望，视野里只有空旷的荒原。`];
  // 登高望远：看得见象群此刻的姿态（且不受己方气味影响，因为你在高处远看）
  lines.push(...postureLines(player, isVeteranScout(player)));
  return { ok: true, action: 'scout', title: isVeteranScout(player) ? '【登高远望】' : '【瞭望】', lines, ...observe(playerId) };
}

function scoutWater(playerId, arg) {
  const player = state.players.get(playerId);
  // 体力校验：过度疲劳不允许继续探查
  if (player.life.fatigue > 85) {
    return { ok: false, error: '你已经疲惫不堪，无法继续探查，需要先休息。' };
  }
  life.addFatigue(player.life, 2);

  // 方向解析（可选）：朝指定方向做 300m 扇区扫描
  const pxPerM = explore.PX_PER_METER; // 5
  const RANGE_M = 300;
  let dv = null, dirName = '环顾四周';
  if (arg) {
    for (const name of explore.DIRECTION_NAMES) {
      if (arg.includes(name)) { dv = explore.DIRECTIONS[name]; dirName = name; break; }
    }
  }
  // 在真实 spring 资源里按方向扇区查找
  let hasWater = false, waterDistM = null;
  for (const res of state.resources) {
    if (res.subtype !== 'spring') continue;
    const sx = res.x + 8 - player.x, sy = res.y + 8 - player.y;
    const distM = Math.sqrt(sx * sx + sy * sy) * pxPerM;
    if (distM > RANGE_M) continue;
    if (dv) {
      const len = Math.sqrt(dv.dx * dv.dx + dv.dy * dv.dy);
      const proj = (sx * dv.dx + sy * dv.dy) / len;          // 沿方向投影(px)
      const perp = Math.abs((sx * -dv.dy + sy * dv.dx) / len); // 垂直偏移(px)
      if (proj < 0 || proj > RANGE_M / pxPerM || perp > 40 / pxPerM) continue; // 扇区 ±40m
    }
    hasWater = true; waterDistM = Math.round(distM);
    break;
  }

  // 原始观测字段：由真实是否有水驱动，但高阶面板不直接说破
  const seed = player.x * 0.17 + player.y * 0.43 + (dv ? 1 : 0);
  const moisture = hasWater ? 0.62 + detRand(seed) * 0.25 : 0.12 + detRand(seed) * 0.22;
  const slope = layers.slopeOf(player.x, player.y); // 军事级坡度：实地真值（docs/09，可复测），取代 detRand 伪随机
  const block = detRand(seed + 7) < 0.2;
  const veg = hasWater ? '苔藓与喜湿草本连片，偶见蕨类痕迹' : '耐旱矮灌为主，苔藓稀疏发白';
  const trace = hasWater ? '地表有持续细流冲刷的湿痕，泥土发暗' : '只见季节性雨沟，泥土发白干结';

  // 普通玩家：系统直接给结论
  if (!isVeteranScout(player)) {
    const lines = hasWater
      ? [`你朝${dirName}探了一圈，前方约 ${waterDistM}m 处有水，地上还留着野兽来喝水的痕迹。`]
      : [`你朝${dirName}探了一圈，这一带干燥，没发现水源的迹象。`];
    return { ok: true, action: 'scout', title: '【水源】', lines, ...observe(playerId) };
  }

  // 高阶/追踪者：只给原始观测报告，结论由玩家自己多次多方向综合判断
  const lines = [
    `方向：${dirName}｜最大观测距离 ${RANGE_M}m`,
    `地形坡度：${slope}°`,
    `土壤湿度：${moisture.toFixed(2)}`,
    `植被：${veg}`,
    `地表痕迹：${trace}`,
    `地形遮挡：${block ? '有土坡遮挡，观测不全' : '无遮挡'}`,
    '— 以上为原始观测数据，需结合多方向、多次探查自行判断水源可能性 —'
  ];
  return { ok: true, action: 'scout', title: `【水源探查观测报告｜${dirName}】`, lines, ...observe(playerId) };
}

function chat(playerId, text) {
  const player = state.players.get(playerId);
  if (!text) return { ok: false, error: '你张了张嘴，却没出声——要喊什么？比方说：东边三里有泉眼。' };
  // 【命名系统】玩家间交互显示称呼（认领后的称呼，未认领则"一个族人"）；单人系统消息不显示名
  const fromName = naming.getDisplayName(player);
  const payload = { from: player.name, fromName, text, ts: Date.now() };
  // 传说播撒：文本中出现正式地名 → 其他在线者获得 suspected 残片
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    if (!other.online) continue;
    for (const lm of state.landmarks) {
      if (!text.includes(lm.name)) continue;
      if (other.marks.confirmed.some(m => m.id === lm.id)) continue;   // 已亲历，无需传说
      if (other.marks.suspected.some(m => m.id === lm.id)) continue;   // 已听过
      other.marks.suspected.push({
        id: lm.id, type: 'landmark', x: lm.x, y: lm.y,
        name: lm.name, fragment: lm.fragment || lm.name,
        from: fromName, heardAt: Date.now()
      });
      // suspected 上限 50：超出淘汰最久未验证的一条
      while (other.marks.suspected.length > SUSPECTED_CAP) other.marks.suspected.shift();
      other.socket?.emit('world:notice', {
        type: 'rumor', ts: Date.now(),
        text: `【道听途说】${fromName} 提到了「${lm.fragment || lm.name}」。亲眼看过后它才会留在你的地图上。`
      });
      savePlayer(other);
    }
  }
  return { ok: true, action: 'chat', chat: payload };
}

function cancelTask(playerId) {
  const player = state.players.get(playerId);
  // 【主动歇下】离线（托付族里）后不再受理"停下脚步"：活计已按离线许可定格
  //   （未许可的当场中止、许可的留给 caretaker 接着推）。
  //   ⚠️ 这里不是重复门禁：`player:confirm` 那条**天然安全**（`leaveWorld` 把
  //   `pendingConfirm` 清了 ⇒ 走到 "没有待决断的发现"），而这一条不然 —— 许可内
  //   的赶路是**活着的**，不管的话离线也能被一条 `player:cancel` 叫停。
  if (player && !player.online) return { ok: false, error: '他已经歇下了——族里正替他推着这一摊。' };
  if (player.task || player.fireTask) {
    player.task = null;
    player.pendingConfirm = null;
    if (player.fireTask) { player.fireTask = null; }  // 停止也放弃正在拢的柴堆
    savePlayer(player);
    return { ok: true, action: 'cancelled', message: '已停下脚步。', ...observe(playerId) };
  }
  return { ok: false, error: '当前没有进行中的行动。' };
}

// ============ 归家托管（模块级）：「回家」指令与「新角色进入引导」共用 ============
// 朝指定 home 坐标自动走，走到为止。返回 true=已启动；false=无目标 / 已在家。
// ⚠️ 必须放在模块作用域：enterWorld（新角色进引导时自动归家）与 command() 里的「回家」指令都要调用。
function startGoHome(player, targetHome) {
  // 目标优先使用传入（玩家手动指定的家），否则回退到默认 player.home → homes 最近
  let home = targetHome || player.home;
  if (!home) {
    const nearest = nearestKnownHome(player);
    if (nearest) home = nearest;
  }
  if (!home) return false;
  const dx = home.x - player.x, dy = home.y - player.y;
  if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return false;
  const direction = bearing.goHomeDirection(player, home) || explore.angleToDirection(Math.atan2(dy, dx) * 180 / Math.PI);
  const distPx = Math.hypot(dx, dy);
  const pace = CONFIG.config.newbie?.walkPacePxPerSec || 0.2222;
  const durationMs = Math.max(1000, (distPx / pace) * 1000);
  if (player.task) player.task = null;
  if (player.fireTask) player.fireTask = null;
  player.facing = direction;
  player.task = {
    direction, purpose: '回家',
    bearingText: bearing.describeTravel(direction, player.facing, player.x, player.y, Date.now()),
    durationMs: durationMs / TIME_SCALE,
    startX: player.x, startY: player.y,
    endX: home.x, endY: home.y,
    distanceMeters: Math.round(distPx * explore.PX_PER_METER),
    dragging: false, loaded: false,
    eventConfirm: null,
    startedAt: Date.now(),
    lastLogKey: -1,
    foundIds: [],
    status: 'moving'
  };
  savePlayer(player);
  return true;
}

/**
 * 统一发现记录：自动把任何世界实体推入玩家 marks.confirmed。
 * 所有指令（observe/explore/movement/gather/survey）看到的地标/资源/兽群/火堆/洞，
 * 一律调这里，不许散落到各处自己 push——避免漏去重、漏时间戳、漏幂等。
 *
 * 幂等：按 id 去重；已存在则跳过。动态实体（兽群）用 timestamp 覆盖更新。
 *
 * @param {object} player  world 玩家对象
 * @param {object} entity  { id, type, x, y, name, desc?, foodState?, species? }
 */
function recordDiscovery(player, entity) {
  if (!player || !entity || !entity.id) return false;
  if (!player.marks.confirmed) player.marks.confirmed = [];
  const existing = player.marks.confirmed.find(m => m.id === entity.id);
  if (existing) {
    // 动态实体（兽群/火堆）允许更新时间戳——地图上显示"上次见着多久了"
    if (entity.type === 'herd' || entity.type === 'fire') {
      existing.recordedAt = Date.now();
      if (typeof entity.x === 'number') existing.x = entity.x;
      if (typeof entity.y === 'number') existing.y = entity.y;
    }
    return false;  // 不是新发现
  }
  player.marks.confirmed.push({
    id: entity.id,
    type: entity.type,
    x: entity.x,
    y: entity.y,
    name: entity.name || '',
    desc: entity.desc || '',
    foodState: entity.foodState || null,
    species: entity.species || null,
    recordedAt: Date.now()
  });
  savePlayer(player);
  return true;  // 新发现
}

/**
 * 以家为中心的相对方位文字——不说坐标，只说"左侧远处"/"右侧近处"。
 * 这是"玩家心中的地图"的说话方式：他只关心家在哪个方向、距离大概多远。
 *
 * 距离分档（像素 → 自然语言）：
 *   near:  <200px  ≈ 100m  「脚下/不远处/几步就到」
 *   mid:   200-600px ≈ 100-300m 「近处/不太远/走一阵就到」
 *   far:   600-1500px ≈ 300-750m 「远处/挺远/得走好一段」
 *   veryFar: >1500px ≈ 750m+ 「很远处/天边那片/没到过那么远」
 *
 * 方位分档（以 home → target 的方向为准，不是玩家 facing！）：
 *   用 8 方位，但合并成 4 侧（左/右/前/后）更贴合口语：
 *     正前方 + 左前方 + 右前方 → 「前方」（离家时的方向）
 *     右手边 + 右后方          → 「右侧」
 *     正后方 + 左后方          → 「身后/左侧」
 *     左手边 + 左前方          → 「左侧」
 *   但更自然的说法是 6 档：左侧/左前方/右侧/右前方/正前方/身后
 *
 * @returns {{side: string, distance: string, text: string, px: number}}
 *   text 直接用："左侧远处"/"右前方近处"/"正前方不远处"
 */
function homeRelativeDirection(homeX, homeY, targetX, targetY) {
  const dx = targetX - homeX, dy = targetY - homeY;
  const px = Math.hypot(dx, dy);
  if (px < 20) return { side: 'here', distance: 'here', text: '就在家附近', px };

  // 距离分档
  let distance;
  if (px < 200) distance = '不远处';
  else if (px < 600) distance = '近处';
  else if (px < 1500) distance = '远处';
  else distance = '很远处';

  // 方位分档（以 home 为原点的绝对方位——北在上）
  // atan2(dy, dx) 返回角度：0=右(E), 90=下(S), -90=上(N), 180/-180=左(W)
  const bearingDeg = Math.atan2(dy, dx) * 180 / Math.PI;
  // 玩家默认 facing=北（-90°），但 home-relative 不依赖 facing
  // 用 8 方位合并成 6 侧（参考 bearing.relativeBearingText 的分档逻辑但不扣 facing）
  const d = bearingDeg;
  let side;
  if (d < 22.5 && d >= -22.5) side = '右侧';
  else if (d < 67.5 && d >= 22.5) side = '右前方';
  else if (d < 112.5 && d >= 67.5) side = '正前方';
  else if (d < 157.5 && d >= 112.5) side = '左前方';
  else if (d >= 157.5 || d < -157.5) side = '左侧';
  else if (d < -112.5 && d >= -157.5) side = '左后方';
  else if (d < -67.5 && d >= -112.5) side = '身后';
  else side = '右后方';

  return { side, distance, text: `${side}${distance}`, px };
}

/**
 * 引导步骤语义化标签 + 下一步 hint 目标资源类型。
 * 完成某一步时：recordDiscovery 把当前位置推 confirmed + suspected 给下一步目标提示。
 * typeFilter: 下一步大概率需要的资源类型（用于自动找最近的实例注入 suspected）。
 */
const TUTORIAL_STEP_META = {
  observe:        { label: '初次观察',  typeFilter: null },
  know_home:      { label: '认家记号',  typeFilter: null },  // 已经有 playerNote home
  survey:         { label: '踏勘脚下',  typeFilter: null },
  track:          { label: '观察兽迹',  typeFilter: null },
  gather_wood:    { label: '捡柴处',    typeFilter: 'wood' },
  find_food:      { label: '采果处',    typeFilter: 'berry' },
  lookout:        { label: '瞭望点',    typeFilter: null },
  find_water:     { label: '找水处',    typeFilter: 'spring' },
  self_state:     { label: '自检处',    typeFilter: null },
  make_fire:      { label: '点火处',    typeFilter: 'wood' },   // 还需要柴
  filter_water:   { label: '滤水处',    typeFilter: 'spring' },
  hosting_intro:  { label: '托管处',    typeFilter: null },
  first_meat:     { label: '获肉处',    typeFilter: null },
  pit_survey:     { label: '坑址',      typeFilter: null },
};

/**
 * 引导步骤完成后调用：把完成地点推 confirmed（带 step 标签），
 * 并给下一步注入 suspected 标记——让玩家在私有地图上能看到"上一步在哪、下一步往哪"。
 *
 * @param {object} player  world 玩家对象
 * @param {string} doneStepId  刚完成的 step id（如 'observe', 'find_water'）
 * @param {string} [nextStepId]  下一个 step id（用于 suspected hint）
 */
function recordTutorialStepLocation(player, doneStepId, nextStepId) {
  if (!player || !doneStepId) return;

  // 1. 把玩家当前位置记录为 tutorial 类型
  const meta = TUTORIAL_STEP_META[doneStepId];
  if (meta && player.x != null) {
    recordDiscovery(player, {
      id: 'tutorial_' + doneStepId,
      type: 'tutorial',
      x: player.x, y: player.y,
      name: meta.label,
      desc: '',
      foodState: null,
      species: null
    });
  }

  // 2. 给下一步注入 suspected 标记（方向提示）
  if (nextStepId && player.marks) {
    const nextMeta = TUTORIAL_STEP_META[nextStepId];
    if (nextMeta && nextMeta.typeFilter && state.resources) {
      // 找最近的该 subtype 资源点（注意：资源 type 是高层分类，实际内容在 subtype）
      let best = null, bestD = Infinity;
      for (const r of state.resources) {
        if (r.subtype !== nextMeta.typeFilter && r.type !== nextMeta.typeFilter) continue;
        const d = explore.distancePx(player.x, player.y, r.x, r.y);
        if (d < bestD) { bestD = d; best = r; }
      }
      if (best && player.marks.suspected) {
        // 避免重复注入（同位置同 typeFilter 的 suspected 只留一条）
        const dup = player.marks.suspected.find(s =>
          s.type === 'tutorial_next' && s.fragment && s.fragment.includes(nextStepId));
        if (!dup) {
          const fragmentMap = {
            wood:    '听说附近有枯木——要捡柴得往那边走',
            berry:   '听说附近有浆果林——能吃的果实在那边',
            spring:  '听说附近有泉眼/水洼——要找水往那边去',
          };
          const hrd = player.home
            ? homeRelativeDirection(player.home.x, player.home.y, best.x, best.y)
            : null;
          const extra = hrd ? `（${hrd.text}）` : '';
          player.marks.suspected.push({
            id: 'tutorial_next_' + nextStepId + '_' + Date.now(),
            type: 'tutorial_next',
            x: best.x, y: best.y,
            name: nextMeta.label,
            fragment: (fragmentMap[nextMeta.typeFilter] || '听说那边有能用的东西') + extra,
            from: '长者',
            heardAt: Date.now(),
            stepId: nextStepId,
            filterType: nextMeta.typeFilter
          });
          // suspected 上限
          while (player.marks.suspected.length > 60) player.marks.suspected.shift();
          savePlayer(player);
        }
      }
    } else if (nextMeta && !nextMeta.typeFilter) {
      // 下一步不需要特定资源，但也是引导步骤——在玩家当前位置附近给个 generic hint
      // 不注入 suspected 坐标（没目标），只在 confirmed 里给一个 tutorial_next 标注
      recordDiscovery(player, {
        id: 'tutorial_next_' + nextStepId,
        type: 'tutorial_next',
        x: player.x, y: player.y,
        name: nextMeta.label + '（下一步）',
        desc: '引导进行中——准备好做下一件事',
        foodState: null, species: null
      });
    }
  }
}

/**
 * 新手引导 bootstrap：在玩家 marks.confirmed 里预填 home 周围的已知点。
 * 让私有地图一打开就有"骨架"——家在哪里、附近有什么洞/地标。
 * 只在 confirmed 还很空（≤2 条）时注入，避免覆盖玩家已有探索。
 * 幂等：按 id 去重。
 */
function bootstrapPlayerMap(player) {
  if (!player || !player.home) return;
  if (!player.marks) player.marks = { confirmed: [], suspected: [], path: [], playerNotes: [], seenSpecies: [] };
  if (!player.marks.confirmed) player.marks.confirmed = [];
  // 只在 confirmed 很少时注入——说明玩家还没怎么探索
  if (player.marks.confirmed.length > 2) return;

  const hx = player.home.x, hy = player.home.y;
  const RADIUS = 800; // 注入 800px 范围内的已知世界元素

  // 1. 周边 shelter（洞）
  for (const s of state.shelters) {
    if (Math.abs(s.x - hx) > RADIUS || Math.abs(s.y - hy) > RADIUS) continue;
    const cx = s.x + (s.width || 0) / 2, cy = s.y + (s.height || 0) / 2;
    recordDiscovery(player, {
      id: 'shelter_' + s.id, type: s.halfBuilt ? 'cave_half' : 'cave',
      x: cx - 8, y: cy - 8,
      name: s.name || (s.halfBuilt ? '半成品洞' : '洞'),
      foodState: null
    });
  }
  // 2. 周边 landmark
  if (state.landmarks) {
    for (const lm of state.landmarks) {
      if (Math.abs(lm.x - hx) > RADIUS || Math.abs(lm.y - hy) > RADIUS) continue;
      recordDiscovery(player, {
        id: lm.id, type: 'landmark', x: lm.x, y: lm.y,
        name: lm.name, desc: lm.desc || '',
        foodState: null
      });
    }
  }
  // 3. 周边 resource 概览（只推最近的 3 个，别塞太多）
  const resourceTypes = ['spring', 'berry', 'wood', 'flint', 'fish'];
  let added = 0;
  if (state.resources) {
    const sorted = state.resources
      .filter(r => resourceTypes.includes(r.type))
      .map(r => ({ r, d: Math.hypot(r.x - hx, r.y - hy) }))
      .sort((a, b) => a.d - b.d);
    for (const { r } of sorted) {
      if (added >= 3) break;
      if (Math.hypot(r.x - hx, r.y - hy) > RADIUS * 1.2) break;
      const isNew = recordDiscovery(player, {
        id: r.id, type: r.type, x: r.x, y: r.y,
        name: r.name || '', foodState: r.lifeCycle?.state || null
      });
      if (isNew) added++;
    }
  }
  // 4. 确保 home 位置有 playerNote home 图标（如果玩家还没画）
  if (!player.marks.playerNotes) player.marks.playerNotes = [];
  if (!player.marks.playerNotes.find(n => n.symbol === 'home')) {
    player.marks.playerNotes.push({
      id: 'pn_home_' + player.id, type: 'player_note',
      x: hx, y: hy, name: '家', note: '族人给我留的落脚点',
      symbol: 'home', ts: Date.now()
    });
  }
  savePlayer(player);
}

// ============ 多住所 helpers ============
/** 解析「回家」指令的目标：空 → 最近已认识的洞；后缀数字 → 按编号；后缀文字 → 按名字模糊匹配 */
function resolveHomeTarget(player, suffix) {
  const homes = player.homes || [];
  if (!homes.length) {
    // 兜底：从 player.home 或 nearestShelter 造一个临时目标
    if (player.home) return { id: 'home_1', name: '家', ...player.home };
    const s = nearestShelter(player.x, player.y).shelter;
    if (s) return { id: 'auto', name: s.name || '最近的洞', x: s.x + s.width / 2, y: s.y + s.height / 2 };
    return null;
  }
  if (!suffix) {
    // 空后缀 → 选最近的
    return nearestKnownHome(player, homes) || homes[0];
  }
  // 数字后缀 → 按编号（1-based）
  const num = parseInt(suffix, 10);
  if (!isNaN(num) && num >= 1 && num <= homes.length) {
    return homes[num - 1];
  }
  // 文字后缀 → 按名字模糊匹配
  const match = homes.find(h => h.name === suffix || h.name.includes(suffix) || suffix.includes(h.name));
  return match || null;
}

/** 从 player.homes 里选距离玩家最近的那个 */
function nearestKnownHome(player, homes) {
  const list = homes || player.homes || [];
  if (!list.length) return null;
  let best = null, bestD = Infinity;
  for (const h of list) {
    const d = Math.hypot(h.x - player.x, h.y - player.y);
    if (d < bestD) { bestD = d; best = h; }
  }
  return best;
}

/** 注册一处落脚点到 player.homes（幂等：同坐标不重复加） */
function registerHome(player, shelter) {
  if (!player || !shelter) return null;
  player.homes = player.homes || [];
  const cx = shelter.x + shelter.width / 2;
  const cy = shelter.y + shelter.height / 2;
  // 幂等：已有坐标差异 < 20px 的就不重复加
  const existing = player.homes.find(h => Math.abs(h.x - cx) < 20 && Math.abs(h.y - cy) < 20);
  if (existing) return existing;
  const newHome = {
    id: shelter.id ? `home_${player.homes.length + 1}_${shelter.id}` : `home_${player.homes.length + 1}`,
    name: shelter.name || `落脚点 ${player.homes.length + 1}`,
    x: cx, y: cy
  };
  player.homes.push(newHome);
  // 如果还没有默认家，设为默认
  if (!player.home) player.home = { x: cx, y: cy };
  savePlayer(player);
  return newHome;
}

/** 观察时自动注册：玩家当前若在任何 shelter 范围内，且该 shelter 未在 homes 列表 → 加入 */
function ensureHomesRegistered(player) {
  if (!player || !Array.isArray(state.shelters)) return;
  for (const sh of state.shelters) {
    // 完整洞 + 半成品洞都能认作落脚点（半成品算"认到了，以后修成完整的就是家"）
    const d = shelterDist(player.x, player.y, sh);
    if (d < 60) {
      registerHome(player, sh);
    }
  }
}

function taskView(t) {
  return {
    direction: t.direction, purpose: t.purpose,
    bearingText: t.bearingText,   // 相对方位词（玩家看见的"往哪走"）
    durationMs: t.durationMs, distanceMeters: t.distanceMeters,
    startedAt: t.startedAt, status: t.status
  };
}

/**
 * 托管任务推进（5 秒 tick）
 * 在线角色：途中发现暂停请示；离线角色：托管自动绕行，抵达后交还 caretaker
 */
function tickTasks() {
  const now = Date.now();
  const events = [];
  // S2 学习中断（§4.2 第 5 条）：前提不成立（人走开 / 施教者累垮 / 兽群突袭 / 火灭）的会话当场解散并捎话
  learn.tickSessions(events);
  // S5 狩猎侧**离合**托管（在线专属）：搬运石球 / 战利品分配 —— 人在跟前才推进，走开即停
  //   （离线由 permit.CLUTCH 收口：hasPermit 对离合项离线恒 false ⇒ 标记即清）
  for (const ev of haul.haulTick([...state.players.values()])) {
    events.push({ player: ev.player, type: 'scout', title: ev.title, lines: ev.lines });
  }
  for (const ev of tickAllocate([...state.players.values()])) {
    events.push({ player: ev.player, type: 'scout', title: ev.title, lines: ev.lines });
  }
  for (const player of state.players.values()) {
    // 【S4 §3.7】"线下托管需许可"：离线角色手上**未解锁**的活计一律**不推进**。
    //   它们本该在 `leaveWorld` 就被中止（正常路径在那儿），这里兜的是"没走 leaveWorld 就变离线"的边角路径。
    //   在线一律放行 —— **线上托管无门槛**（有人看着，允许试错）。豁免项（caretaker 兜底 / 火堆自动补燃）
    //   根本不经过本函数里的这几个字段，见 permit.js 的 EXEMPT。
    const offlineP = !player.online;
    // 打制石器托管推进（与移动任务独立）
    if (player.craft && (!offlineP || permit.hasPermit(player, permit.craftKeyOf(player.craft.type)))) {
      advanceCraft(player, now, events);
    }
    // 生火工序推进：到点点燃柴堆
    if (player.fireTask && (!offlineP || permit.hasPermit(player, permit.FIRE))) {
      completeFireTask(player, now, events);
    }
    // 生兽皮腐败：不管玩家在做什么、在线与否，都在走倒计时
    tickHideSpoilage(player, now, events);
    const task = player.task;
    if (!task || task.status !== 'moving') continue;
    const offline = !player.online;
    // 【S4 §3.7】未解锁的赶路：离线不推进（正常路径在下线时就已中止；这里兜边角路径）
    if (offline && !permit.hasPermit(player, permit.TRAVEL)) continue;
    const elapsed = now - task.startedAt;
    const progress = Math.min(1, elapsed / task.durationMs);

    // 沿「起点 → 终点」直线插值（progress 0→1）。
    // ⚠️ 不能用 `direction` 的基向量 × 总距离：归家任务的 end 是显式的「家」坐标，
    //   只有家恰好落在某条 N/S/E/W/斜向射线上时基向量才指得准；否则会沿错误方位走到别处
    //   （2026-09-30 归家偏移 bug：诞生在 (327,121) 却沿正南走到 (327,544)，离 home (200,525) 十万八千里）。
    //   普通托管赶路本就按方向算出 end，故直线插值与此前公式数学等价；归家则能精确落在家门口。
    player.x = clamp(task.startX + (task.endX - task.startX) * progress, 0, WORLD_W);
    player.y = clamp(task.startY + (task.endY - task.startY) * progress, 0, WORLD_H);
    // 每 5 秒 tick 累积少量疲劳（修复：此前误加 5000 导致一步耗尽）
    // 拖着装货的拖架 → 疲劳按倍率放大（拖比走累）
    const dragMul = task.dragging ? (task.loaded ? CONFIG.config.transport.fatigueMul : 1) : 1;
    life.addFatigue(player.life, 0.05 * dragMul);
    player.life.inShelter = false;
    if (task.dragging) transport.syncPos(player);   // 拖架跟着主人走

    // 路径发现（夜间视野收窄：20m；白天 50m）
    const found = explore.checkPathEvents(task.startX, task.startY, player.x, player.y, state.resources, task.foundIds, explore.visibleRangeM());
    if (found.length) {
      const res = found[0];
      task.foundIds.push(res.id);
      if (offline) {
        // 托管不停留：绕开继续赶路，写入育婴日志供回归简报回放
        life.recordLifeEvent(player.life, 'event', `途中发现「${res.name}」，没有停留，继续赶路。`);
      } else {
        task.status = 'paused';
        player.pendingConfirm = { resourceId: res.id };
        const info = FOOD_TYPES.has(res.subtype) ? describeFoodState(res) : null;
        events.push({
          player, type: 'event',
          discovery: {
            id: res.id, name: res.name, subtype: res.subtype,
            hint: info?.label || explore.describeDiscovery(res).hint,
            choices: ['继续', '记录', res.subtype === 'spring' ? '饮水' : (info?.canHarvest ? '采集' : null), '停止'].filter(Boolean)
          }
        });
      }
    }

    // 路径发现：兽群遭遇（与资源互斥，同一 tick 先报资源）
    if (!found.length) {
      const herds = fauna.checkPathEvents(task.startX, task.startY, player.x, player.y, task.foundIds);
      if (herds.length) {
        const hit = herds[0];
        task.foundIds.push(hit.id);
        if (offline) {
          life.recordLifeEvent(player.life, 'event', `途中望见「${hit.herd.name}」，保持距离绕开。`);
        } else {
          task.status = 'paused';
          player.pendingConfirm = { herdId: hit.id };
          events.push({
            player, type: 'event',
            discovery: {
              id: hit.id, name: hit.herd.name, subtype: 'herd',
              hint: fauna.sightHint(hit.herd),
              // 围猎为多玩家协作玩法，单人只能绕行/停下，或"试探逼近"推高象群警觉（不围猎）
              choices: ['继续', '停止', '试探逼近']
            }
          });
        }
      }
    }

    // 赶路日志（仅在线玩家推送）
    if (!offline) {
      const logKey = Math.floor(progress * 4);
      if (logKey > task.lastLogKey && progress < 1) {
        task.lastLogKey = logKey;
        events.push({ player, type: 'log', logs: explore.generateTravelLog(progress, task.direction, task.distanceMeters, elapsed) });
      }
    }

    if (progress >= 1) {
      player.task = null;
      appendPathMark(player);
      if (task.dragging) { transport.syncPos(player); transport.save(); }  // 抵达：拖架落在身边并落盘
      // 【S4 §3.7 第 4 条 b】"在线完整跑完过一次"⇒ 解锁该可托管项（**离线跑完不算**——这道门写在 permit.grant 内部）
      permit.grant(player, permit.TRAVEL);
      if (offline) {
        // 留下的托管任务执行完毕 → 归洞
        caretaker.onTaskDone(player);
        life.recordLifeEvent(player.life, 'event', '抵达目的地。');
        savePlayer(player);
      } else {
        savePlayer(player);
        events.push({ player, type: 'arrived', distanceMeters: task.distanceMeters, distanceWord: travelDistanceWord(task.distanceMeters), ...observe(player.id) });
      }
    }
  }
  return events;
}

// ============ 离线托管推进（5 秒 tick） ============
// 实现已搬到 server/worldHostingTick.js（world.js 切分 · 第 3 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 调用方是 index.js 的 5s / 60s tick 与 commands/hosting.js —— 它们走 world.xxx，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
// 注入安全：3 个常量在 230–249 行、其余是函数声明（已提升），含定义在 3906 行的 stewardAllowed。
const {
  caretakerDrink, caretakerEat, tickCaretaker, tickAutoRefuel,
  tickHideSpoilage, nightPatrol, confirmEvent, flushOnlinePlayers
} = require('./worldHostingTick')({ state, BERRY_RECOVER_MS, TIME_SCALE, WOLF_EVENT_RATE,
                                     drink, harvest, inCave, observe, recordNearby,
                                     savePlayer, saveResources, stewardAllowed, emitItemDestroy });
// ============ 随机起始年龄（新角色从其他部落出来探索） ============
// 分布：青年 12-17 岁 15% / 壮年 18-45 岁 70% / 老年 50-69 岁 15%
// 1:1 真实时间，不生小孩，新角色出生即为可独立行动的族人
function randomSpawnAgeMs() {
  const r = Math.random();
  if (r < 0.15) {
    return (12 + Math.random() * 5) * life.YEAR_MS;   // 青年 12-17
  } else if (r < 0.85) {
    return (18 + Math.random() * 27) * life.YEAR_MS;  // 壮年 18-45
  } else {
    return (50 + Math.random() * 19) * life.YEAR_MS;  // 老年 50-69
  }
}

// ============================================================================
// 【基础托管】"把家里的事托付给族里" —— 托管技能化（报告 §5.4 / §11.1）
// ----------------------------------------------------------------------------
// 【要解决的那处内部矛盾】用户的两句诉求放在一起是互相拆台的：
//   ① "托管做成一个技能，让族长教授给玩家"
//   ② "目的是在玩家突然断网后，托管可以负责角色不死在资源消耗殆尽前"
//   "意外"之所以叫意外，就是它发生在玩家还没学到的时候 ⇒ 若托管要学过才生效，
//   一个刚建号就断网的人会站桩等死 —— 而那**正是托管要防的那件事**。
// 【解法】把两件事分开：**基础托管（活着）走引导必授；进阶托管（干活）走 S4 许可**。
//   · 有 `steward` ⇒ 走 `config.hosting.policy`（sustain：仓里有粮就不死）
//   · 引导还没走完 ⇒ **服务器侧一律 protect 兜底**（正常玩家此时确实还没被教到）
//   · 老档 / 测试造的角色（没有 tutorial 字段）⇒ **兼容放行**，走 config（零回归）
//   · 引导走完了却没有 steward（异常态）⇒ `harsh`：原地不动，按真实时间消耗
// ⛔ 这条安全的**全部依据是"引导必授"**（`tutorial.js` 第 9 步的 grants）。
//    删掉那一步 ⇒ 保护会**静默落空、且没有任何验证器会因此报警** ——
//    所以 `_verify_steward.js` 专门钉住"引导完成 ⇒ 必有 steward"。
// ⛔ 判据是「**原始人做不到**」：一个人没学会"可以把活托付给族里"这份社会知识，
//    黑夜里就没人替他张罗。**不是**"防现代人挂机"（§1.6：防挂机是白费力气）。
// ============================================================================
function hostingPolicyFor(p) {
  const base = CONFIG.config.hosting.policy;
  if (skills.hasSkill(p, 'steward')) return base;        // 会了 ⇒ 按运营配的那一档
  if (!p || !p.tutorial) return base;                    // 老档 / 测试角色 ⇒ 兼容放行
  if (p.tutorial.finished !== true) return 'protect';    // 引导中 ⇒ 兜底
  return 'harsh';                                        // 没学会 ⇒ 没人替他张罗
}

/**
 * 基础托管（归洞 / 就近取粮 / 替他添柴）对他生效吗？
 * ⚠️ 与 `hostingPolicyFor` 共用**同一把尺子**——别各写一套，否则两处迟早漂开。
 */
function stewardAllowed(p) { return hostingPolicyFor(p) !== 'harsh'; }

/**
 * 启动托管 —— **只在"托付族里"这件事成立时**。
 * 不成立 ⇒ 留在原地、按真实时间消耗。**这是有意的，不是 bug**（报告 §5.4 末段），
 * 三个月后不要有 AI 把它当 bug"修"掉 ⇒ 判据见上面的 hostingPolicyFor。
 */
function startCaretakerIfAllowed(player) {
  if (!stewardAllowed(player)) { player.caretaker = null; return null; }
  return caretaker.start(player);
}

// ============ 生命 tick（每 60 秒由 index.js 调用） ============
// 对全体角色推进 24h 仿真生命体系。
// **托管策略由 config.hosting.policy 决定**（v0.5.1：默认 sustain——"下线逃避"不再免费）：
//   protect  旧行为：离线=免疫，维持饥/渴≥50、健康回满、绝不致死（测试服 / 新手期）
//   sustain  新默认：离线照常消耗；但族人会替其**就近取用公共粮仓/冻窖**的存粮
//                    → 仓里还有吃的就饿不死；**仓空了就开始真挨饿 → 濒死 → 真死**
//   harsh    离线与在线完全同权，无人代劳，粮仓也不自动取用
// @returns {Array<object>} 本 tick 内新死亡的角色（含 .life.deathCause）
// 采用"补算"语义：每个角色按 now - lastTick 推进。配合动作即时刷新（life.refresh 会把 lastTick 推到 now），
// 无论 1 小时周期还是动作触发，都不会重复计时。
function tickLife() {
  const night = explore.isNight();
  const now = Date.now();
  const newlyDead = [];
  for (const p of state.players.values()) {
    if (p.life.dead) continue;
    const offline = !p.online;
    // 【基础托管】逐人取策略，不再是全服一个常量：没把家里的事托给族里 ⇒ harsh（见 hostingPolicyFor）
    const policy = hostingPolicyFor(p);
    const inShelter = !!p.life.inShelter || inCave(p.x, p.y)
      || (offline && CONFIG.config.hosting.shelterWhileOffline);   // 下线≈回洞歇着
    // 先把状态推进到"现在"，再决定要不要代食——否则拿的是上一次 tick 的陈旧饥饿值，会误判
    life.tickLife(p.life, now - (p.life.lastTick || now), { night, inShelter, hosted: offline, policy });
    // 离线代食/代饮（sustain）：仓里还有吃的就替其取用、近水就替其取水；
    // 取不到就什么都不做，让饥渴照常吃掉他——这就是"粮尽则被动减员"。
    if (offline && !p.life.dead) { autoFeedOffline(p, now); autoDrinkOffline(p, now); }
    if (p.life.dead) newlyDead.push(p);
  }
  for (const p of newlyDead) finalizeDeath(p);
  return newlyDead;
}

/**
 * 离线角色的自动进食（sustain 策略专属）。
 * 只做一件事：饥饿低于阈值时，从最近的公共粮仓取一份吃的喂进去。
 * **取不到就返回 false——不兜底、不保命**：这正是"下线不再免费"的关键。
 * @returns {boolean} 是否吃到了东西
 */
function autoFeedOffline(p, now = Date.now()) {
  const h = CONFIG.config.hosting;
  if (h.policy !== 'sustain' || !h.autoEatFromLarder) return false;
  if ((p.life.hunger || 0) >= h.autoEatBelow) return false;
  const got = larder.takeForNearest(p.x, p.y, now);
  if (!got.ok) return false;
  life.applyFood(p.life, got.kind, { night: explore.isNight(), inShelter: true });
  p.life.lastFedByKinAt = now;      // 叙事用：族人替他张罗过吃食
  return true;
}

/** 离线位置附近有没有可饮的水（洞中必有渗水/存水；否则看半径内有无泉/河） */
function hasWaterNear(x, y) {
  if (CONFIG.config.hosting.shelterWhileOffline) return true;   // 视为回洞歇着
  if (inCave(x, y)) return true;
  const R = CONFIG.config.hosting.drinkRadiusPx;
  return state.resources.some(r =>
    r.type === 'terrain' && /泉|水|河/.test(r.name || '') && Math.hypot(r.x - x, r.y - y) <= R);
}

/**
 * 离线角色的自动饮水（sustain 策略专属）。
 * 没有它，"sustain + 粮仓满"也活不过一天——人会先渴死，粮仓再满也没用。
 * @returns {boolean} 是否喝到了水
 */
function autoDrinkOffline(p, now = Date.now()) {
  const h = CONFIG.config.hosting;
  if (h.policy !== 'sustain') return false;
  if ((p.life.thirst || 0) >= h.autoDrinkBelow) return false;
  if (!hasWaterNear(p.x, p.y)) return false;
  life.applyFood(p.life, 'spring', { night: explore.isNight(), inShelter: true });
  p.life.lastDrankByKinAt = now;
  return true;
}

/**
 * 离线补算（策略感知），供**重启/载入**时一次性补齐离线期间的代谢。
 * 为什么必须分段：如果把 3 天离线当作**一次** tick，饥饿会被一路扣到 0 才轮到"取食"，
 * 结果是"仓里明明有粮、人却饿死了"——与在线时每小时结算的行为不一致。
 * 分段推进（每 30 分钟一结 + 途中代食）才与在线同构。
 * @param {object} p 玩家（存档对象即可，只需 x/y/life）
 * @param {number} offlineMs
 */
function settleOfflineLife(p, offlineMs) {
  const h = CONFIG.config.hosting;
  const policy = hostingPolicyFor(p);
  const CHUNK = 30 * 60 * 1000;
  const inShelter = policy === 'protect'
    ? true
    : (!!p.life.inShelter || inCave(p.x, p.y) || h.shelterWhileOffline);
  let left = Math.max(0, offlineMs);
  while (left > 0) {
    const step = Math.min(CHUNK, left);
    life.tickLife(p.life, step, { night: explore.isNight(), inShelter, hosted: true, policy });
    left -= step;
    if (p.life.dead) break;
    // 途中代食/代饮：protect 免疫不需吃；harsh 无人代劳；sustain 由族人从仓里取、近水则取水
    if (policy === 'sustain') { autoFeedOffline(p, Date.now()); autoDrinkOffline(p, Date.now()); }
  }
}

/**
 * 死因判定：这次死是否"恶意"？
 * ---------------------------------------------------------------------------
 * 【为什么只判死因，不判资源】用户定案：无主资源不设任何约束（见 AGENTS.md 第 7 条）。
 *   替代"锁"的是社会机制（失去合作 → 撑不过夏天 → 第二个冬天必死）。所以本函数**只看死法**，
 *   绝不因为"谁拿了谁的东西"去惩罚任何人。
 *
 * 【2026-09-23（v0.7.21）用户定案：**本判定整体关闭**】
 *   "先不做死因管理的系统，也不统计……因为以后要考虑收点卡，频繁死，也浪费玩家的钱。
 *    所以用未来的营运策略来管理。"
 *   ⇒ `config.death.enforce === false` 时**直接返回非恶意，连判据都不跑**（也就不产生任何统计）。
 *     重生限制因此永不生效：没人被挡在门外。
 *   ⛔ **墓志铭（别删这两段）**——下面两条判据不是错的，只是**现在不用**：
 *     · 判定一 · 自绝（neglect）：人在庇护区、近旁就有存粮，却因饥/渴而死 —— 有粮不吃、躺着等死。
 *     · 判定二 · 惯犯（repeat）：同一身份在一个窗口内死了 N 次 —— 靠"死了重开"反复来去。
 *   ⚠️ 复活它们之前先读 `.workbuddy/memory/2026-09-23.md` 里记的两处冲突：
 *     ① **repeat 没有死因过滤** ⇒ 72h 内三次**自然死**也会被判恶意，与铁律 7"自然死不受罚"直接冲突；
 *     ② **harsh 托管档下"离线死在洞里 + 仓里有粮"是设计**（没人替你取粮），
 *        而 neglect 恰好把这同一个情形判成"守着粮堆自绝"。
 *     ⇒ 将来若要恢复，先修这两处，再打开开关。
 *
 * @param {object} p 已死角色（p.life.dead === true）
 * @param {string|null} token 身份 token
 * @param {number} [now]
 * @returns {{malicious:boolean, reason:string|null, disabled?:boolean}}
 */
function judgeDeath(p, token, now = Date.now()) {
  const D = CONFIG.config.death || {};

  // ★ 总开关（默认关闭）：不判、不统计、不限制。见上方定案。
  if (!D.enforce) return { malicious: false, reason: null, disabled: true };

  const cause = p.life.deathCause;

  // 被他人所伤致死 → 是受害者，绝不受罚
  if (cause === 'wound' && p.life.woundSource) return { malicious: false, reason: null };

  // 判定一 · 自绝：守着粮堆饿死 / 渴死
  if ((cause === 'starvation' || cause === 'dehydration') && (D.neglectPortions || 0) > 0) {
    const sheltered = !!p.life.inShelter || inCave(p.x, p.y);
    if (sheltered) {
      const stores = larder.nearby(p.x, p.y, D.neglectRadiusPx || 120);
      const stock = stores.reduce((s, st) => s + larder.usedCapacity(st), 0);
      if (stock >= D.neglectPortions) return { malicious: true, reason: 'neglect' };
    }
  }

  // 判定二 · 惯犯：窗口内累计死亡次数达阈值（"这次"还没写进名录，故 +1）
  if (token && (D.repeatDeathsInWindow || 0) > 1) {
    const past = identities.deathsWithin(token, D.repeatWindowMs || 0, now);
    if (past + 1 >= D.repeatDeathsInWindow) return { malicious: true, reason: 'repeat' };
  }

  return { malicious: false, reason: null };
}

/**
 * 恶意死亡的重生限制的叙事（不出现任何数字）。
 * ⚠️ **当前不可达**（`config.death.enforce === false` ⇒ `rebirthStatus.restricted` 恒 false）。
 *    保留它是因为 `identity:cleared` 的载荷形状与 `rebirthStatus` 接口都还在
 *    —— 将来接运营策略（点卡）时，这一句直接可用，不必重写文案。
 */
function rebirthRestrictionText(reason) {
  if (reason === 'neglect') {
    return '守着满仓的吃食把自己饿死，荒原不接纳这样的脚步——先让风冷一冷，再来。';
  }
  if (reason === 'repeat') {
    return '荒原不认得反复来去的人——上一个族人刚倒下不久，脚印还没被风吹平。且歇一歇。';
  }
  return '荒原还没把上一个族人的血迹吹干——这会儿不该有新的脚步落下来。';
}

/**
 * 角色真死后的收尾：写碑文 → 判死因 → 身份清空并通知该 socket → 从世界摘除。
 * marks/物品随角色文件留在盘上（标 dead），不再加载进 state.players，也不带到新角色。
 *
 * 【死了白死 · 报告 §11.3 / §11.4】
 *   碑文与名录只回答"**谁不在了、往哪个方向去了**"：
 *     · `lostAt`   —— 依尸身相对**主洞（家）**的方向，说成"日出那边 / 日落那边"这类自然参照
 *                     （⛔ 绝不出现"东/南/西/北"：那是 `bearing.js` 头注释明令禁止的玩家可见词）；
 *     · `deathSite` —— 内部像素坐标，**只落档、永不回传**（留给将来判定"是不是又死在同一个地方"）；
 *     · **死因与凶手都不进碑文**：玩家要弄清只能走到现场去看（L2 勘察）。
 */
function finalizeDeath(p) {
  if (!p || !p.life || !p.life.dead) return false;
  // 【Token 生命周期】玩家消亡 → 观察 token（tribe:{pid}）标记失效：
  //   其他族人后续观察不再引用已故者（observe 族人段本就跳过 dead，注册表供
  //   侦察/AI/历史引用层做统一判定）。
  emitEntityDestroy('tribe:' + p.id, 'human');
  const sock = p.socket || null;
  // 失去踪迹的方向：以主洞为原点。人是从家里出发的 ⇒ "往哪边去了"本来就该这么量。
  const home = state.shelter
    ? { x: state.shelter.x + (state.shelter.width || 0) / 2, y: state.shelter.y + (state.shelter.height || 0) / 2 }
    : { x: WORLD_W / 2, y: WORLD_H / 2 };
  const lostAt = bearing.naturalQuarter(Math.atan2(p.y - home.y, p.x - home.x) * 180 / Math.PI);
  const epitaph = death.woundEpitaph(p.name, p.life, { lostAt });
  const token = identities.findTokenByCharacter(p.id);
  const verdict = judgeDeath(p, token);
  // 【不统计（v0.7.21 定案）】关闭态下**一个判定字段都不写**：
  //   不是"写成 false/null"，而是**根本不写这两个键** —— 于是 `identities.json` 里
  //   连"某次死被看过一眼"的痕迹都没有。老档里已有的旧字段不受影响（读点一律 `|| 默认值`）。
  const deathRecord = {
    characterId: p.id, name: p.name, role: p.role,
    epitaph, lostAt, deathSite: { x: p.x, y: p.y },
    diedAt: Date.now(), cause: p.life.deathCause
  };
  if (!verdict.disabled) {
    deathRecord.malicious = verdict.malicious;
    deathRecord.judgedAs = verdict.reason;
    deathRecord.restoreAt = verdict.malicious ? Date.now() + CONFIG.rebirthCooldownMs(true) : 0;
  }
  let deceased = [];
  if (token) {
    identities.clearCharacter(token, deathRecord);
    // ⚠️ 下发给 socket 的一律走白名单（不带 cause / deathSite）；碑文本身也已不含死因与凶手
    deceased = identities.publicDeceased(token);
    const status = identities.rebirthStatus(token);
    if (sock) sock.emit('identity:cleared', {
      epitaph, deceased,
      restricted: status.restricted,
      notice: status.restricted ? rebirthRestrictionText(status.reason) : null
    });
    if (verdict.malicious) {
      console.log(`[world] 恶意死亡判定：${p.name}（${verdict.reason}）→ 该身份 ${(CONFIG.config.death.maliciousCooldownMs / 3600000).toFixed(0)}h 内不得重生`);
    }
  }
  p.online = false;
  p.socket = null;
  transport.detach(p);      // 人死了，拖架撂在原地（否则 attachedTo 会永远挂着个死人，谁也拖不走）
  savePlayer(p);            // 存档标 dead=true，loadAllPlayers 不再加载
  state.players.delete(p.id); // 从世界摘除
  return true;
}

// ============ 初始化 ============
function init() {
  loadMap();
  ensureDirs();
  restoreResources();
  restoreObjectNames(); // 族群命名共识（非人对象公认名）
  fauna.init();
  loadAllPlayers();
  ensureSeedPlayer();
  traps.load(); // 恢复世界共享的陷阱物理层（离线造坑者的坑仍在）
  identities.load(); // 恢复一人一活身份索引
  try { lut.init(); } catch (e) {} // H10：恢复离散度查表（补表缓存/统计 + 重建全部网格）
  carcass.restore(); // 恢复尸体层（离线期间按其位置气温补算变质）
  haul.restore();    // 恢复石球堆（S5：谁在哪儿码了几堆，跨重启认地）
  transport.restore(); // 恢复拖架层（谁拖着、架上还剩什么货，都要跨重启认人）
  smoke.restore();   // 恢复火与熏制层（火塘按真实时长补烧；离线无人守火自然烧尽）
  neuron.restore();  // 恢复神经中间件（神经元膜电位 + 守卫映射，重启无缝续上）
  larder.init();     // 恢复洞内堆放点 / 冻窖
  defense.load();    // 恢复营地防御层（洞口工事/夜袭记录）
  defense.setShelters(state.shelters);
  migrateLegacyLarders();  // 老档迁移：系统发的「岩洞公共仓」降格（**不新建任何仓**）
}

/**
 * 老档迁移（v0.7.21）：把系统发过的「岩洞公共仓」降格成各洞的「洞内堆放点」。
 * ---------------------------------------------------------------------------
 * 【为什么要有它】用户定案"游戏初期不设置公共粮仓"，旧版由 `initCaveLarder()` 在世界启动时
 *   自动登记、并由 `registerShelterStore()` 在洞开凿完成时自动登记。这两个入口都已删除；
 *   但**老档里那几条记录还在**，不管它就会留下"系统发的仓"这个幽灵。
 * 【做法】按坐标反查它落在哪个洞里，就地改格（`larder.rekindStore`）：
 *   `kind: 'cave'` → `'ground'`、容量降到堆放点的量级、改名成该洞的堆放点、id 换成 `pile_<洞id>`
 *   （换成同一套 id，避免"老仓 + 新堆"在同一洞里裂成两摊）。
 *   **里面的吃食一份不动**（见 `rekindStore` 注释）。
 * ⛔ 本函数**只改格、不创建** —— 迁移完 `larder.list()` 该是什么还是什么。
 *   `_verify_larder.js` 钉住"启动后一处仓都没有"。
 */
function migrateLegacyLarders() {
  let n = 0;
  for (const s of larder.list().slice()) {
    if (s.kind !== 'cave') continue;
    const inCaveShelter = whichCave(s.x, s.y) || state.shelter || null;
    larder.rekindStore(s.id, {
      id: inCaveShelter ? ('pile_' + inCaveShelter.id) : ('pile_legacy_' + s.id),
      kind: 'ground',
      name: (inCaveShelter ? inCaveShelter.name : '洞内') + '·堆放点',
      capacity: larder.CAPACITY.ground
    });
    n++;
  }
  if (n) console.log(`[world] 储藏点迁移：${n} 处「岩洞公共仓」降格为洞内堆放点（系统不再发仓）`);
}

/**
 * 找"脚下这个储藏点"——面向玩家的存取指令共用入口。
 * ---------------------------------------------------------------------------
 * 【为什么要它，而不是 `larder.nearby(20)`】洞内堆放点登记在**洞心**，而洞是 130×150px 的矩形：
 *   人站在洞口，离洞心 60–70px ⇒ 用 20px 半径**永远够不着自己洞里的那摊东西**。
 *   旧版能用 20px，是因为旧版压根没有洞心堆放点这套设计。
 * 【顺序】先"脚下 20px 内"（冻窖 / 任何贴身的点优先）；再"我在哪个洞里"⇒ 该洞的堆放点。
 *   ⛔ 别只留一条：冻窖是靠走过去才摸得到的实体，不能因为"人在洞里"就被洞心那摊盖住。
 * @returns {{store:object|null, cave:object|null}}
 */
function storeAt(player) {
  const near = larder.nearby(player.x, player.y, 20)[0] || null;
  const cave = whichCave(player.x, player.y);
  const pile = cave ? larder.get('pile_' + cave.id) : null;
  return { store: near || pile, cave, nearly: !!near };
}

/** 种子角色：.data 无存档时从 seed.js 创建，保证测试到正式版 ID 不变 */
function ensureSeedPlayer() {
  if (state.players.has(SEED_PLAYER.id)) return;
  const player = {
    id: SEED_PLAYER.id,
    name: SEED_PLAYER.name,
    role: SEED_PLAYER.role,
    x: SEED_PLAYER.x, y: SEED_PLAYER.y,
    life: life.createLifeState({ startAgeMs: (SEED_PLAYER.startAgeYears || 28) * life.YEAR_MS }),
    marks: JSON.parse(JSON.stringify(SEED_PLAYER.marks)),
    beastTrail: { samples: [], confirmed: false, bends: [], trail: [], herdId: null },
    online: false,
    socket: null,
    task: null,
    inventory: [],
    building: null,
    craft: null,
    learnedCrafts: {},
    skills: {},
    visitedRegions: [],
    roleChosen: false,
    tutorial: null,               // 新种子角色无教程进度（此处不引用任何存档变量）
    caretaker: null,
    pendingConfirm: null,
    pendingNotices: [],
    offlineSince: null,
    offlineSnapshot: null,
    createdAt: Date.now(),
    lastSeen: Date.now()
  };
  state.players.set(player.id, player);
  savePlayer(player);
  startCaretakerIfAllowed(player);   // 种子角色无 tutorial ⇒ 兼容放行（与老档同一条口径）
  console.log(`[world] 种子角色已创建：${player.id}（${player.name}）`);
}

/**
 * 加载全部角色存档（玩家下线 ≠ 角色下线）：
 *   - online=false 的角色留在世界中，由 caretaker 接管（重启后恢复托管）
 *   - 离线期间的代谢按存档时间一次性补算
 */
function loadAllPlayers() {
  ensureDirs();
  let loaded = 0;
  for (const f of fs.readdirSync(PLAYERS_DIR)) {
    if (!f.endsWith('.json')) continue;
    // 解析失败的存档：readJson 会留档 + 打日志后返回 null，此处按"跳过"处理（同旧行为，但不再无声）
    const saved = persist.readJson(path.join(PLAYERS_DIR, f), `[world] 角色存档 ${f}`);
    if (!saved?.id || state.players.has(saved.id)) continue;
    if (saved?.life && saved.life.dead) continue; // 已故角色不再加载进世界（身份可另立新族）
    const online = !!saved.online;
    // 离线时长（自上次存档算）：用于补算代谢 + 冻结施工/打制进度
    const offlineMs = Date.now() - (saved.lastSeen || Date.now());
    // ⚠️ 这几行**必须在 settleOfflineLife / caretaker.start 之前**：
    //   托管策略（hostingPolicyFor）要读 `skills`（steward）与 `tutorial`，
    //   而这两样在 v0.7.18 之前**没有落盘** —— 顺序反了就会按错误的策略补算离线代谢。
    saved.craftState = saved.craftState || {};   // 学习状态机：老存档缺省空（在线/离线都要补）
    saved.offlinePermit = saved.offlinePermit || {};   // 离线许可（S4）：老存档缺省空 = 全未解锁
    saved.visitedRegions = Array.isArray(saved.visitedRegions) ? saved.visitedRegions : []; // 区域足迹：老存档缺省空数组
    // 技能 / 被教过的工艺：老档缺省空，并按"引导不可跳过 ⇒ 完成即必授"补齐
    saved.skills = saved.skills || {};
    saved.learnedCrafts = saved.learnedCrafts || {};
    skills.backfillTutorialGrants(saved);
    if (!online) {
      // 离线补算代谢（策略感知：protect 免疫 / sustain 粮尽真死 / harsh 同在线）
      settleOfflineLife(saved, offlineMs);
      saved.online = false;
      saved.socket = null;
      saved.pendingConfirm = null;
      saved.task = saved.task || null;
      saved.building = saved.building || null;
      saved.craft = saved.craft || null;
      saved.inventory = saved.inventory || [];   // 老存档无背包字段，缺省空
      saved.materials = saved.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, shell: 0, lime: 0, fiber: 0, clay: 0, mortar: 0 };
      saved.materials.wood = saved.materials.wood || 0;
      saved.materials.rope = saved.materials.rope || 0;
      saved.privateSkills = saved.privateSkills || {};
      saved.privateResearch = saved.privateResearch || { trials: 0, gathered: {} };
      // 【S4 §3.7 第 5 条】重启后仍是离线的角色：未解锁的玩家指派活计一律中止。
      //   ⚠️ 与 leaveWorld 同序：必须先中止、再 caretaker.start（它按 player.task 在不在决定去留）。
      //   兜的是"老存档 / 停机前没走 leaveWorld"的边角；正常路径下 leaveWorld 早已清过。
      permit.suspendUnpermitted(saved, (text) => life.recordLifeEvent(saved.life, 'event', text));
      startCaretakerIfAllowed(saved);
    }
    freezeWorkDuringOffline(saved, offlineMs); // 不论上线/离线，停机期间进度冻结
    backfillItemUids(saved.inventory);   // M02：离线/在线老档入世界前逐条幂等补 uid
    state.players.set(saved.id, saved);
    loaded++;
  }
  if (loaded) console.log(`[world] 已加载 ${loaded} 名角色存档（含离线托管中角色）`);
}

/**
 * 搓皮绳：消耗背包一份兽肉，取其皮筋搓成一条细皮绳（绑石矛用）
 */
function twistRope(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你太累了，手指不听使唤，搓不动皮绳，先歇歇。' };
  player.inventory = player.inventory || [];
  const meatItem = player.inventory.find(i => i.type === 'food' && MEAT_FOOD.has(i.kind));
  if (!meatItem) return { ok: false, error: '腰间没有肉。得先猎一份小兽，取它的皮筋，才搓得出皮绳。' };
  meatItem.portions -= 1;
  if (meatItem.portions <= 0) {
    emitItemDestroy(meatItem);   // M02：肉条用尽移除前 → token 失效
    player.inventory.splice(player.inventory.indexOf(meatItem), 1);
  }
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, shell: 0, lime: 0, fiber: 0, clay: 0, mortar: 0 };
  player.materials.rope = (player.materials.rope || 0) + 1;
  life.addFatigue(player.life, 3);
  savePlayer(player);
  const isScout = player.role === 'scout';
  const text = isScout
    ? `【制绳观测】\n你撕下小兽皮筋，浸软后两股反向拧搓，越搓越紧成一条细皮绳。\n材质：兽皮筋，韧性够缠扎石片。\n（你带了 ${quant.cnNum(player.materials.rope)} 条皮绳）`
    : `你把猎获小兽的皮筋撕下来，浸软了两股反向拧，搓成一条细皮绳。（现在 ${quant.cnNum(player.materials.rope)} 条）`;
  return { ok: true, action: 'scout', title: '【搓皮绳】', lines: [text], ...observe(playerId) };
}

/**
 * 武器材料采集：pebble=河床卵石（不枯竭），flint=山体燧石（有限再生）
 */
function gatherMaterial(playerId, kind) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你太累了，弯腰捡不动东西，先歇着。' };
  // 找【离玩家最近】的同类资源点——不能 find() 取"数组里第一个"：
  // 否则地图上同名资源点再多，玩家永远只能对着第一个采（v0.6.0 修复）。
  // 距离按【资源点中心】算：map.json 的对象 x,y 是左上角，量半径要加上宽高一半
  // （否则 16×16 的点会平白多出 ~57m，把人堵在门外——v0.6.0 修复）。
  const center = r => ({ x: (r.x || 0) + ((r.width || 16) / 2), y: (r.y || 0) + ((r.height || 16) / 2) });
  const near = state.resources
    .filter(r => r.subtype === kind)
    .map(r => { const c = center(r); return { r, d: Math.hypot(player.x - c.x, player.y - c.y) }; })
    .sort((a, b) => a.d - b.d)[0];
  if (!near) return { ok: false, error: '这里没有可采的材料。' };
  const res = near.r;
  const d = near.d * explore.PX_PER_METER;
  if (d > 30) return { ok: false, error: `离「${res.name}」还有约 ${Math.round(d)}m，走过去再采。` };
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, shell: 0, lime: 0, fiber: 0, clay: 0, mortar: 0 };
  if (kind === 'flint' && res.stock <= 0) {
    return { ok: false, error: '这处燧石已被敲得七零八落，露在外面的差不多了，过些日子风化出新的再来。' };
  }
  player.materials[kind] = (player.materials[kind] || 0) + 1;
  if (kind === 'flint') res.stock = Math.max(0, res.stock - 1); // 卵石为冲积补淤，不扣
  life.addFatigue(player.life, 2);
  const isScout = player.role === 'scout';
  const text =
    kind === 'wood'
      ? (isScout
        ? `【直木取材观测】\n你从枯木丛折下一根顺直的枝干，剥去侧枝毛刺。\n木理：直顺，年轮细密，可削成趁手的矛柄。\n（你带了 ${quant.cnNum(player.materials.wood)} 根）`
        : `你从枯木丛里折下一根顺直的枝干，剥掉侧枝——正好做根矛柄。（现在 ${quant.cnNum(player.materials.wood)} 根）`)
    : kind === 'pebble'
      ? (isScout
        ? `【河滩采石观测】\n你从浅滩捞起一块磨圆的卵石。\n石质：致密，分量趁手，可作锤石/手斧坯。\n河床：卵石层层叠叠、冲积不断——整族上百人来取也够。\n（你带了 ${quant.cnNum(player.materials.pebble)} 块）`
        : `你在河边捡到一块趁手的圆卵石。河滩上这样的石头有的是，够全族打造工具。（现在 ${quant.cnNum(player.materials.pebble)} 块）`)
    : kind === 'bark'
      ? (isScout
        ? `【树皮采集观测】\n你从灌木上剥下一片柔韧的树皮，手撕搓成纤维。\n纤维：长而密，可做捆绑材料。\n（你带了 ${quant.cnNum(player.materials.bark)} 捆）`
        : `你从灌木上剥下一片树皮，撕成纤维——捆得动东西。（现在 ${quant.cnNum(player.materials.bark)} 捆）`)
      : (isScout
        ? `【燧石开采观测】\n你在岩壁上敲下一块燧石。\n石质：贝壳状断口，可打出锋利石刃。\n露头：本处有限，采一点少一点，靠风化缓慢补充。\n（你带了 ${quant.cnNum(player.materials.flint)} 块）`
        : `你从岩壁上敲下一块燧石，能打出锋利的石刃。（现在 ${quant.cnNum(player.materials.flint)} 块）`);
  const title = kind === 'pebble' ? '【采石】' : kind === 'wood' ? '【取木柄】' : kind === 'bark' ? '【剥树皮】' : '【取燧石】';
  return { ok: true, action: 'scout', title, lines: [text], ...observe(playerId) };
}

// ============ F6 增强材料（docs/08：拾贝/割草/取土/磨粉/和泥）============
// 现代知识增强子技能：只增强、不出现代物、不弹数字（docs/08 README 立场）。
// 采集判定走世界坐标资源点（fish/spring/pebble 近水、bush 草甸、clay_slope 缓坡黏地）；
// 这些子技能不在新手引导内，属玩家自己琢磨；产物档位：土泥 < 草筋泥 < 钙粉泥(原始混凝土)。
function _nearestBySubtype(playerId, subtypes) {
  const player = state.players.get(playerId);
  if (!player) return null;
  const center = r => ({ x: (r.x || 0) + ((r.width || 16) / 2), y: (r.y || 0) + ((r.height || 16) / 2) });
  const near = state.resources
    .filter(r => subtypes.includes(r.subtype))
    .map(r => { const c = center(r); return { r, d: Math.hypot(player.x - c.x, player.y - c.y) }; })
    .sort((a, b) => a.d - b.d)[0];
  return near || null;
}

// F7 试错计数（docs/07 §2.2：真实投入门槛）：成功采集/加工一次记一次，不弹数字
function noteResearch(playerId, kind) {
  const player = state.players.get(playerId);
  if (!player) return;
  player.privateResearch = player.privateResearch || { trials: 0, gathered: {} };
  player.privateResearch.gathered = player.privateResearch.gathered || {};
  player.privateResearch.gathered[kind] = (player.privateResearch.gathered[kind] || 0) + 1;
  player.privateResearch.trials = (player.privateResearch.trials || 0) + 1;
}

function pickShell(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  if (player.life.fatigue > 85) return { ok: false, error: '你累得腰都直不起来，摸不动河底的贝了。' };
  if (fauna.seasonOf(Date.now()) === 'winter') {
    return { ok: false, error: '水面冻得硬邦邦，河床上的贝摸不到——开春化冻再来。' };
  }
  const near = _nearestBySubtype(playerId, ['shell_bank', 'fish', 'spring', 'pebble']);
  if (!near) return { ok: false, error: '这里没有河滩，贝类栖在近水的河床卵石间。' };
  const d = near.d * explore.PX_PER_METER;
  if (d > 30) return { ok: false, error: `离水边还有约 ${Math.round(d)}m，走近些再摸。` };
  player.materials = player.materials || {};
  player.materials.shell = (player.materials.shell || 0) + 2;
  life.addFatigue(player.life, 3);
  noteResearch(playerId, 'shell');
  const title = '【摸贝】';
  const lines = [
    '你挽起裤腿踩进浅水，在卵石缝里摸出两只河蚌，壳厚肉实。',
    '（身上有 ' + quant.cnNum(player.materials.shell) + ' 只贝）'
  ];
  return { ok: true, action: 'scout', title, lines, ...observe(playerId) };
}

function cutFiber(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  if (player.life.fatigue > 85) return { ok: false, error: '你累得抬不起胳膊，割不动草秆了。' };
  if (fauna.seasonOf(Date.now()) === 'winter') {
    return { ok: false, error: '雪把草甸盖死了，连秆子都拔不出来——等雪化了再说。' };
  }
  const near = _nearestBySubtype(playerId, ['bush']);
  if (!near) return { ok: false, error: '这里没有草甸，禾秆生在近水的湿土上。' };
  const d = near.d * explore.PX_PER_METER;
  if (d > 30) return { ok: false, error: `离那片草甸还有约 ${Math.round(d)}m，走近些再割。` };
  player.materials = player.materials || {};
  player.materials.fiber = (player.materials.fiber || 0) + 2;
  life.addFatigue(player.life, 3);
  noteResearch(playerId, 'fiber');
  const title = '【割草筋】';
  const lines = [
    '你蹲下身，用石刃贴着地皮割下一把禾秆，又软又韧，能拧能编。',
    '（身上有 ' + quant.cnNum(player.materials.fiber) + ' 捆草筋）'
  ];
  return { ok: true, action: 'scout', title, lines, ...observe(playerId) };
}

function pickClay(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  if (player.life.fatigue > 85) return { ok: false, error: '你累得蹲都蹲不住，刨不动胶泥了。' };
  const near = _nearestBySubtype(playerId, ['clay_slope']);
  if (!near) return { ok: false, error: '这里的地太干太硬，挖不出能和的黏土。' };
  const d = near.d * explore.PX_PER_METER;
  if (d > 30) return { ok: false, error: `那片软乎乎的胶泥地离你还有约 ${Math.round(d)}m，走过去再刨。` };
  player.materials = player.materials || {};
  player.materials.clay = (player.materials.clay || 0) + 2;
  life.addFatigue(player.life, 3);
  noteResearch(playerId, 'clay');
  const title = '【取黏土】';
  const lines = [
    '河边一片踩上去软乎乎的胶泥地——你扒开表层，挖出两大团黏土，能捏能塑。',
    '（身上有 ' + quant.cnNum(player.materials.clay) + ' 团黏土）'
  ];
  return { ok: true, action: 'scout', title, lines, ...observe(playerId) };
}

function grindLime(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  player.materials = player.materials || {};
  if ((player.materials.shell || 0) < 2) {
    return { ok: false, error: '你手边没有贝壳——先去河滩摸几只贝来。' };
  }
  if (player.life.fatigue > 75) {
    // 粗磨判废（docs/08 §三 失败分支：磨太粗不凝结→废料）：磨废一只贝，不产出
    player.materials.shell -= 1;
    life.addFatigue(player.life, 3);
    return { ok: false, error: '你手抖得厉害，磨出的粉又粗又碎——这种粉掺进泥里不凝结，白糟蹋了一只贝。' };
  }
  player.materials.shell -= 2;
  player.materials.lime = (player.materials.lime || 0) + 1;
  life.addFatigue(player.life, 4);
  noteResearch(playerId, 'lime');
  const title = '【磨钙粉】';
  const lines = [
    '你把贝砸碎，就着凹石一圈圈研磨，筛出细粉——白里泛灰，掺进泥里能凝得硬邦邦。',
    '（身上有 ' + quant.cnNum(player.materials.lime) + ' 捧钙粉）'
  ];
  return { ok: true, action: 'scout', title, lines, ...observe(playerId) };
}

function mixMortar(playerId, grade) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个角色。' };
  player.materials = player.materials || {};
  if (player.life.fatigue > 85) return { ok: false, error: '你累得和不动泥了，先歇口气。' };
  if ((player.materials.clay || 0) < 1) return { ok: false, error: '没有黏土——去河边软胶泥地刨两团来。' };
  if (grade === 'straw' && (player.materials.fiber || 0) < 1) {
    return { ok: false, error: '没有草筋——掺不进秆子，和不出草筋泥。' };
  }
  if (grade === 'lime' && (player.materials.lime || 0) < 1) {
    return { ok: false, error: '没有钙粉——拌不进贝粉，和不出钙粉泥。' };
  }
  const near = _nearestBySubtype(playerId, ['spring', 'fish', 'clay_slope']);
  if (!near) return { ok: false, error: '和泥要水——离泉河太远，土干得捏不成团。' };
  const d = near.d * explore.PX_PER_METER;
  if (d > 30) return { ok: false, error: `离水还有约 ${Math.round(d)}m，就近取水再和。` };
  player.materials.clay -= 1;
  if (grade === 'straw') player.materials.fiber -= 1;
  if (grade === 'lime') player.materials.lime -= 1;
  player.materials.mortar = (player.materials.mortar || 0) + 1;
  const GRADE_NAME = { mud: '土泥', straw: '草筋泥', lime: '钙粉泥' };
  player.materials.mortarGrade = GRADE_NAME[grade];
  life.addFatigue(player.life, 2);
  noteResearch(playerId, 'mortar');
  const title = grade === 'lime' ? '【和钙粉泥】' : grade === 'straw' ? '【和草筋泥】' : '【和泥】';
  const lines = grade === 'lime'
    ? ['黏土兑水拌开，掺进磨细的贝粉——泥浆发灰，干透了会凝得像石头一样硬，还防水。', '（这团是钙粉泥·原始混凝土）']
    : grade === 'straw'
      ? ['黏土兑水拌开，把草筋一把把揉进泥里——秆子拉结着，干后不容易裂。', '（这团是草筋泥）']
      : ['黏土兑水拌开，揉成一团湿泥，能糊能抹。', '（这团是土泥）'];
  return { ok: true, action: 'scout', title, lines, ...observe(playerId) };
}

// 物料 → 量词短语（**唯一出处**）：原先 `startCraft` 与 `dispatchManualCraft` 各写了一份，
//   "登记一处 ≠ 改一处"——文案整治时就漏掉了一份。现统一到这里。
const MATERIAL_LABEL = { pebble: '块卵石', flint: '块燧石', wood: '根直木柄', rope: '条皮绳', bark: '块树皮纤维', fat: '份兽脂', sinew: '条兽筋', shell: '只贝', lime: '捧钙粉', fiber: '捆草筋', clay: '团黏土', mortar: '团砂浆' };

// ============ 打制石器（托管等待，1:1 真实工时）============
// 统一入口：开工扣料扣体力，工序节点按概率崩裂废品，崩了真实再耗料；
// 完工按崩的次数给 quality（0崩=fine / 1=fair / 2+=rough）。
// 所有配置从 CRAFTS 表读取，新增石器只需在 CRAFTS 里加一项。

function startCraft(playerId, craftType) {
  const cfg = CRAFTS[craftType];
  if (!cfg) return { ok: false, error: '没有这种打制活计。' };
  const player = state.players.get(playerId);
  // 须先被教（v0.7.17 · P5）：部分工艺不是凭本能能做的（如缝制水囊），得有人先教过 / 演示过
  if (cfg.requireTaught && !skills.hasCraftKnowledge(player, craftType)) {
    return { ok: false, error: `这${cfg.label}你还没见过谁人手把手做过一遍——先有人教，去火塘边找长者，他会教你。` };
  }
  // 文明门禁（#28）：挂了 eraGate 的工序，"这个年月还没想到"就拦截（认知边界：原始人脑子里还没有"存肉"这回事）
  if (cfg.eraGate && !CONFIG.eraUnlocked(cfg.eraGate)) {
    return { ok: false, error: '这个年代还没有人想到把肉存起来——等世道再变一变吧。' };
  }
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再开石。' };
  }
  if (player.craft) {
    return { ok: true, action: 'scout', title: '【打制中】', lines: [craftStatusLine(player)], ...observe(playerId) };
  }
  // 体力门槛（与采集一致惯例）
  if (player.life.fatigue > 85) {
    return { ok: false, error: '你胳膊酸得抬不起来，再打下去也是空挥。先找个背风处歇歇。' };
  }
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  const m = player.materials;
  // 通用用料：按 cfg 的 pebbleNeed/flintNeed/woodNeed/ropeNeed/barkNeed/fatNeed/sinewNeed 统一检查与扣减
  const NEED_KEYS = ['pebble', 'flint', 'wood', 'rope', 'bark', 'fat', 'sinew'];
  const NEED_LABEL = MATERIAL_LABEL;                  // 唯一出处见本文件 MATERIAL_LABEL
  const NEED_HINT = {
    pebble: '去河边浅滩捡，圆石头磨得趁手，取之不尽',
    flint: '去岩壁露头敲，贝壳状断口的那种才打得了刃',
    wood: '去枯木丛折一根顺直的枝干做柄',
    rope: '搓一根皮绳——把猎获小兽的皮筋搓细',
    bark: '去树皮上割，纤维韧得很',
    fat: '在尸体上「刮脂」——皮肉间的黄色软脂',
    sinew: '在尸体上「剥筋」——后肢和脊椎附近的半透明长筋'
  };
  // caveOnly：必须在岩洞才能开工（鞣制/缝制不能露天做）
  if (cfg.caveOnly && !inCave(player.x, player.y)) {
    return { ok: false, error: `在露天做${cfg.label}不行——风吹日晒，皮会硬、线会松。先找个岩洞。` };
  }
  // shadedVentilated：须岩洞背阴通风（不靠火），否则肉只会招蝇发馊（#28 晾肉）
  if (cfg.shadedVentilated && !inCave(player.x, player.y)) {
    return { ok: false, error: '背阴通风处才能挂肉阴干——这里敞着，肉只会招蝇发馊。找个岩洞背阴的角落。' };
  }
  // requiresAxe：需背包先有一把石斧才开工（如石矛削柄）
  if (cfg.requiresAxe) {
    const axe = (player.inventory || []).find(i => i.type === 'stone_axe');
    if (!axe) {
      return { ok: false, error: '你得先有一把称手的石斧，才削得动直木做柄。' };
    }
    // 用斧即磨损；磨损过重的斧头有概率当场崩坏（耐久过低 → 制作失败）
    axe.wear = Math.min(100, (axe.wear || 0) + 5);
    if ((axe.wear || 0) >= 75 && Math.random() < 0.3) {
      const idx = player.inventory.indexOf(axe);
      emitItemDestroy(axe);   // M02：石斧崩坏移除前 → token 失效
      player.inventory.splice(idx, 1);
      savePlayer(player);
      return { ok: false, error: '你抡起石斧刚劈了两下，"咔"的一声——斧头从木柄上飞了出去，摔成两半。这斧子早该修了。（石斧已毁）' };
    }
  }
  const needOf = (k) => cfg[k + 'Need'] || 0;
  // needEither：捆扎料这类"任选其一"——凑齐任一份即可开工，扣的是先满足的那一样
  const eitherOpt = cfg.needEither
    ? Object.keys(cfg.needEither).map(k => `${quant.cnNum(cfg.needEither[k])} ${NEED_LABEL[k]}`).join('或')
    : null;
  const needStr = NEED_KEYS.filter(k => needOf(k) > 0).map(k => `${quant.cnNum(needOf(k))} ${NEED_LABEL[k]}`).join('、')
    + (eitherOpt ? '、' + eitherOpt : '');
  const miss = [];
  for (const k of NEED_KEYS) {
    const need = needOf(k);
    if (need > 0 && (m[k] || 0) < need) miss.push(`还差 ${quant.cnNum(need - (m[k] || 0))} ${NEED_LABEL[k]}——${NEED_HINT[k]}。`);
  }
  const eitherKey = (eitherOpt && Object.keys(cfg.needEither).find(k => (m[k] || 0) >= cfg.needEither[k])) || null;
  if (cfg.needEither && !eitherKey) miss.push(`${eitherOpt}（任挑一种）`);
  // inventoryNeed：从 inventory 拿原料（如 raw_hide / tanned_hide），开工时扣
  if (cfg.inventoryNeed) {
    const inv = player.inventory || [];
    for (const req of cfg.inventoryNeed) {
      const have = inv.filter(i => i.type === req.type && (!req.kind || i.kind === req.kind)).length;
      if (have < req.count) {
        const want = `${quant.cnNum(req.count)} 张${req.kind === 'raw_hide' ? '生兽皮' : req.kind === 'tanned_hide' ? '鞣制软皮' : (req.kind || req.type)}`;
        miss.push(`还差 ${want}。`);
      }
    }
  }
  if (miss.length) return { ok: false, error: `打${cfg.label}要 ${needStr}${cfg.inventoryNeed ? '、' + cfg.inventoryNeed.map(r => `${quant.cnNum(r.count)} 张${r.kind === 'raw_hide' ? '生兽皮' : r.kind === 'tanned_hide' ? '鞣制软皮' : (r.kind || r.type)}`).join('、') : ''}。` + miss.join('') };
  // 从皮囊取料的加工（如熏肉干）：原料不是石器材料，而是身上的吃食——必须先备足新鲜货
  if (cfg.fromBag) {
    const src = cfg.fromBag;
    const freshOf = () => (player.inventory || []).filter(i =>
      i.type === 'food' && i.kind === src.kind && (i.portions || 0) > 0 &&
      !life.isFoodSpoiled(i.kind, i.storedAt, Date.now(), spoilOpts(player)));
    const have = freshOf().reduce((s, i) => s + i.portions, 0);
    if (have < src.portions) {
      const label = FOOD_LABEL[src.kind] || src.kind;
      const haveWord = have > 0 ? `你身上只凑得出${quant.bagWord(have)}` : '你身上一块都没有';
      // 不报"要 6 份、你只有 2 份"这类数字（铁律 1）：给量感，够不够自己掂量
      return { ok: false, error: `熏${cfg.label}得先备足新鲜${label}——${quant.bagWord(src.portions)}才够，${haveWord}。先「割肉」拿些回来。` };
    }
  }
  // 开工：先扣所用材料，再扣体力
  for (const k of NEED_KEYS) { const need = needOf(k); if (need > 0) m[k] -= need; }
  if (eitherKey) m[eitherKey] -= cfg.needEither[eitherKey];   // 任选其一：只扣先满足的那一样
  // 扣 inventoryNeed 原料（生皮/鞣皮等，consumeOn:'firstStep' → 托管开工即扣）
  if (cfg.inventoryNeed) {
    for (const req of cfg.inventoryNeed) {
      let want = req.count;
      const inv = player.inventory || [];
      for (let i = inv.length - 1; i >= 0 && want > 0; i--) {
        const it = inv[i];
        if (it.type !== req.type) continue;
        if (req.kind && it.kind !== req.kind) continue;
        emitItemDestroy(it);   // M02：打制扣原料移除前 → token 失效
        inv.splice(i, 1); want--;
      }
    }
    // 清理空 inventory 条目
    player.inventory = (player.inventory || []).filter(i => (i.portions || 1) > 0);
  }
  // 扣皮囊原料（此刻肉条已割下上架，即便后头熏糊了也回不来——已扣不退）
  if (cfg.fromBag) {
    let want = cfg.fromBag.portions;
    for (const it of (player.inventory || [])) {
      if (want <= 0) break;
      if (it.type !== 'food' || it.kind !== cfg.fromBag.kind) continue;
      if (life.isFoodSpoiled(it.kind, it.storedAt, Date.now(), spoilOpts(player))) continue;
      const take = Math.min(want, it.portions || 0);
      it.portions -= take; want -= take;
      if (it.portions <= 0) emitItemDestroy(it);   // M02：条目被熏料扣空移除前 → token 失效
    }
    player.inventory = (player.inventory || []).filter(i => (i.portions || 0) > 0);
  }
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, cfg.startFatigue);
  player.craft = {
    type: craftType,
    startedAt: Date.now(),
    durationMs: cfg.craftMs / TIME_SCALE,
    stage: 0,
    spendPebble: cfg.pebbleNeed,
    spendFlint: cfg.flintNeed,
    failures: 0
  };
  savePlayer(player);
  // S6 scoutGateState 门（config.learn.scoutGateState 默认 'learned'）：
  //  未会者 → 一律 startScout（不给 startMember 的工序指导——铁律 8 认知边界）；
  //  会了 + member → startMember（给指导）；会了 + scout → 还是 startScout（原始观测）
  const known = learn.passesScoutGate(player, craftType);
  const lines = (known && player.role !== 'scout') ? cfg.startMember : cfg.startScout;
  return { ok: true, action: 'scout', title: `【打制${cfg.label}】`, lines, ...observe(playerId) };
}

function craftStoneAxe(playerId)   { return startCraft(playerId, 'stone_axe'); }
function craftStoneSpear(playerId) { return startCraft(playerId, 'stone_spear'); }
function craftDriedMeat(playerId)  { return startCraft(playerId, 'dried_meat'); }
function craftAirDry(playerId)     { return startCraft(playerId, 'air_dry'); }

/** tick 推进打制：跨工序节点（可能崩裂废品），到点完工 */
function advanceCraft(player, now, events) {
  const c = player.craft;
  const cfg = CRAFTS[c.type];
  // 【学习系统 S1】教学乘子：试做时由 learn.tryDo 挂在 c.failMul 上（**只看学习者状态**，无人数项，§1.7）。
  //   非教学的托管打制没有这个字段 ⇒ ×1，与旧行为逐位一致。
  const failMul = c.failMul != null ? c.failMul : 1;
  // 熟练后工序内体力损耗小幅降低（§4.1）；未熟练 = ×1
  const skillFat = learn.isSkilled(player, c.type) ? (CONFIG.config.learn.skilledFatigueMul || 1) : 1;
  // 兼容：如果 craft 没有显式 stages 但有 manualSteps（如 tann_hide/cloak_hide/leggings_hide），
  // 托管模式自动按 manualSteps 等分生成伪 stages，每步 at = i/n
  if (!cfg.stages && cfg.manualSteps && cfg.manualSteps.length) {
    cfg.stages = cfg.manualSteps.map((s, i) => ({
      at: (i + 1) / cfg.manualSteps.length,
      name: s.cmd,
      lines: [s.done],
      // 失败叙事：沿用 CRAFTS.failChance，re-done 用 manualSteps 的 redo（若无则空）
      redo: s.redo || {}
    }));
  }
  if (!cfg.stages) {
    // 既无 stages 也无 manualSteps → 到点直接完工，不分阶段
    const progress = Math.min(1, (now - c.startedAt) / c.durationMs);
    life.addFatigue(player.life, 0.01 * skillFat);
    player.life.inShelter = inCave(player.x, player.y);
    if (progress >= 1) finishCraft(player, now, events, { ok: true });
    return;
  }
  const progress = Math.min(1, (now - c.startedAt) / c.durationMs);
  // 坐着挥锤，比走路省力：缓慢积劳
  life.addFatigue(player.life, 0.01 * skillFat);
  player.life.inShelter = inCave(player.x, player.y);

  while (c.stage < cfg.stages.length && progress >= cfg.stages[c.stage].at) {
    const st = cfg.stages[c.stage];
    if (Math.random() < cfg.failChance * failMul) {
      c.failures += 1;
      player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, shell: 0, lime: 0, fiber: 0, clay: 0, mortar: 0 };
      // 该工序返工用料：默认卵石+燧石（石斧旧行为），石矛按 st.redo 声明
      const redo = st.redo || { pebble: 1, flint: 1 };
      const redoOk = Object.entries(redo).every(([k, v]) => (player.materials[k] || 0) >= v);
      if (redoOk) {
        for (const [k, v] of Object.entries(redo)) player.materials[k] -= v;
        if (redo.pebble) c.spendPebble += redo.pebble;
        if (redo.flint) c.spendFlint += redo.flint;
        events.push({ player, type: 'craft', ...craftFailureLines(player, st) });
      } else {
        // 续不上料：前功尽弃
        return finishCraft(player, now, events, { ok: false, reason: 'out_of_material' });
      }
    } else {
      events.push({ player, type: 'craft', ...craftStageLines(player, st) });
    }
    c.stage += 1;
  }

  if (progress >= 1) finishCraft(player, now, events, { ok: true });
}

/** 完工：成功则把成品 push 进背包并落盘；失败则叙事废料 */
function finishCraft(player, now, events, result) {
  const c = player.craft;
  const cfg = CRAFTS[c.type];
  let quality = null;
  if (result.ok) {
    quality = c.failures === 0 ? 'fine' : (c.failures === 1 ? 'fair' : 'rough');
    if (cfg.toBag) {
      // 产出口粮（如肉干）：进皮囊的"食物"层，而不是随身装备层
      addFoodToBag(player, cfg.toBag.kind, cfg.toBag.label, cfg.toBag.portions);
    } else if (cfg.spawns === 'travois') {
      // 产出**世界实体**（拖架）：落在脚下，且立刻挂上肩索——不用再"捡起来"
      transport.craft(player, now, quality);
    } else {
      // 有 product 字段（鞣皮/衣物）→ 用指定 type/kind/label；否则默认 type=craftType（石器）
      const prod = cfg.product;
      const item = prod
        ? { type: prod.type, kind: prod.kind, label: prod.label, craftedAt: now, quality, edge: cfg.edge[quality], wear: 0 }
        : { type: c.type, craftedAt: now, quality, edge: cfg.edge[quality], wear: 0 };
      itemTokens.ensureItemUid(item);   // M02：打制成品 push 前幂等赋 uid
      player.inventory = player.inventory || [];
      player.inventory.push(item);
    }
  }
  // 【学习系统 S1】亲手做成 ⇒ 记一次（**本模块唯一的写入点**，§4.1）；托管跑完也算"他做成的"。
  //   失败（result.ok=false，如续不上料）不计——没做成就不算会。
  if (result.ok) learn.markMade(player, c.type, now, c.taughtBy || null);
  // 【S4 §3.7 第 4 条 b】在线完整跑完过一次 ⇒ 解锁 `craft:<type>`（离线完成不解锁，门在 permit.grant 里）
  if (result.ok) permit.grant(player, permit.craftKeyOf(c.type));
  const finishInfo = craftFinishLines(player, result, quality);
  player.craft = null;
  savePlayer(player);
  const { title, lines } = finishInfo;
  // 离线完工：写进育婴日志，回归简报回放（在线则另由 socket 推送）
  life.recordLifeEvent(player.life, 'event', `${title} ${lines.join(' / ')}`);
  events.push({ player, type: 'craft', title, lines, ...observe(player.id) });
}

// ---- 双档文案（member 直白叙事；scout 给工艺原始观测，无数值加成）----
//   S6 scoutGateState 门：未会者一律 stageScout（不给进度指导），会了才按 role 分
function craftStageLines(player, st) {
  const cfg = CRAFTS[player.craft.type];
  const known = learn.passesScoutGate(player, player.craft.type);
  const useMember = known && player.role !== 'scout';
  const map = useMember ? cfg.stageMember : cfg.stageScout;
  // 优先查显式 stageMember/stageScout map，其次用 manualStep.done 文案，最后才通用 fallback
  const text = (map && map[st.name])
    || (st.lines && st.lines[0])
    || (useMember ? `你正做：${st.name}。` : `【工序】${st.name}。`);
  return { title: `【打制${cfg.label}】`, lines: [text] };
}
function craftFailureLines(player, st) {
  const cfg = CRAFTS[player.craft.type];
  const isScout = player.role === 'scout';
  const f = cfg.fail && cfg.fail[st.name];
  if (f) return { title: f.title || '【出岔子了】', lines: [isScout ? f.scout : f.member] };
  const redoText = st.redo && Object.keys(st.redo).length
    ? `这一砸白费了，${Object.entries(st.redo).map(([k,v])=>`${quant.cnNum(v)}${MATERIAL_LABEL[k] || k}`).join('、')}都白搭了进去——得重新备料再来。`
    : '料也赔进去了，得再去寻。';
  const text = isScout
    ? `【废品记录】${st.name}：这一下走手了，打出来的东西废了。${redoText}`
    : `糟糕，${st.name}这步没做好——废掉了。${redoText}`;
  return { title: '【出岔子了】', lines: [text] };
}
function craftStatusLine(player) {
  const cfg = CRAFTS[player.craft.type];
  const names = cfg.stages.map(s => s.name).concat([cfg.finalStageLabel || '装柄']);
  const stageName = names[Math.min(player.craft.stage, names.length - 1)];
  // 崩次用 quant.timesWord 词化（铁律 1：不报「崩过 N 次」）；刃口随崩次改口，零次不说崩缺
  const edgeWord = (player.craft.failures || 0) > 0
    ? `${quant.timesWord(player.craft.failures)}，刃口上留着几处崩缺。`
    : '到眼下为止一锤没崩，刃口还算齐整。';
  return `你正坐在石壁下打这${cfg.label}，眼下在${stageName}——${edgeWord}`;
}
function craftFinishLines(player, result, quality) {
  const cfg = CRAFTS[player.craft?.type] || CRAFTS.stone_axe;
  const isScout = player.role === 'scout';
  if (!result.ok) {
    const text = isScout
      ? '【停工】续料已尽：卵石、燧石皆空，最后这一坯再无第二块石头接得上。残坯弃置，工时与料皆废。'
      : '最后一下还没敲下去，你摸摸腰间——卵石和燧石都空了。这坯搁在膝头，再没有第二块石头接得上。你把残坯踢到一边，白忙了半日。';
    return { title: '【打制未成】', lines: [text] };
  }
  if (cfg.finish && cfg.finish[isScout ? 'scout' : 'member']) {
    const set = cfg.finish[isScout ? 'scout' : 'member'];
    return { title: `【${cfg.label}成了】`, lines: [set[quality]] };
  }
  const byQ = isScout ? {
    fine:  `【成品观测】精打。打片角度控制均匀，贝壳状断口连贯，${cfg.edge.fine}。`,
    fair:  `【成品观测】修打。两面打片角度较稳，断口平整；局部小崩缺。${cfg.edge.fair}。`,
    rough: `【成品观测】粗打。打片深浅不一，断口参差，几处崩缺；锤痕杂乱。${cfg.edge.rough}。`
  } : {
    fine:  `${cfg.label}打成了。${cfg.edge.fine}——这是件拿得出手的家伙。你把它别在腰间。`,
    fair:  `${cfg.label}打成了。${cfg.edge.fair}。拿在手里趁手。你把它别在腰间。`,
    rough: `${cfg.label}打成了。${cfg.edge.rough}——是块能使、但不算体面的家伙。你把它别在腰间。`
  };
  return { title: `【${cfg.label}成了】`, lines: [byQ[quality]] };
}

// ============ 分步打制 / 查询指令（craft_commands.md）============

/**
 * 分步打制指令分发。
 * 遍历 CRAFTS 的 manualSteps，匹配玩家敲的指令 → 推进对应手工艺品一步。
 * 返回值：true = 已经处理（不管成功还是拒绝）；false = 不是分步指令，交给 command 下一个分支。
 */
function dispatchManualCraft(playerId, raw) {
  // 1. 找包含该指令的 CRAFT 及对应 step
  let hit = null;
  for (const [craftType, cfg] of Object.entries(CRAFTS)) {
    if (!cfg || !cfg.manualSteps) continue;
    const step = cfg.manualSteps.find(s => s.cmd === raw);
    if (step) { hit = { craftType, cfg, step }; break; }
  }
  if (!hit) return false;

  const { craftType, cfg, step } = hit;
  const player = state.players.get(playerId);

  // 2. 状态检查：不允许托管+分步同时进行
  if (player.task && player.task.status === 'moving') {
    return { ok: false, action: 'error', error: '你还在赶路，先停下来再动手。' };
  }
  if (player.craft) {
    return { ok: false, action: 'error', error: `你正在托管打制${CRAFTS[player.craft.type].label}，先让它跑完，或用「停止」取消再分步。` };
  }

  // 3. 初始化 / 校验 manualCraft 状态
  if (!player.manualCraft) {
    player.manualCraft = { craftType, doneSteps: [], failures: 0, failedStep: null };
  } else if (player.manualCraft.craftType !== craftType) {
    return { ok: false, action: 'error',
      error: `你手头正做到一半的是「${CRAFTS[player.manualCraft.craftType].label}」，不能突然改打${cfg.label}。想换活？用「停止」清掉再说。` };
  }

  const mc = player.manualCraft;
  const NEED_LABEL = MATERIAL_LABEL;                  // 唯一出处见本文件 MATERIAL_LABEL
  const redo = step.redo || {};
  const isRetry = (mc.failedStep === raw);  // 是否在重敲一个崩过的步骤

  // 4. prereq 校验（重敲崩过的步骤例外：prereq 已经过了）
  const lastDone = mc.doneSteps[mc.doneSteps.length - 1] || null;
  if (!isRetry) {
    if (step.prereq === null && mc.doneSteps.length > 0) {
      return { ok: false, action: 'error',
        error: `这是「${cfg.label}」的第一步，你手头已经做到「${lastDone}」了，不能跳回去。该敲下一步才对。` };
    }
    if (step.prereq !== null && mc.doneSteps.indexOf(step.prereq) < 0) {
      return { ok: false, action: 'error',
        error: `「${step.prereq}」还没做呢，先做完上一步再说。（敲「查询可用指令」看完整工序）` };
    }
    if (mc.doneSteps.indexOf(raw) >= 0) {
      return { ok: false, action: 'error', error: '这一步你已经做过了，不能再敲一次。' };
    }
  }

  // 5. fatigue / 饥饿门槛
  if (player.life.fatigue > 85) {
    return { ok: false, action: 'error', error: '你胳膊酸得抬不起来，先歇会儿。' };
  }

  // 6. requiresAxe 校验（如果 CRAFT 声明了 requiresAxe）
  if (cfg.requiresAxe && !(player.inventory || []).some(i => i.type === 'stone_axe')) {
    return { ok: false, action: 'error', error: `打${cfg.label}要先有石斧——你腰间没有。` };
  }

  // 7. 材料检查与扣减
  //    - 第一次执行某 step：第一步扣 CRAFT 主材料（pebbleNeed/flintNeed/fatNeed/sinewNeed 等），**不扣 redo**
  //    - 重敲崩过的 step（isRetry）：**只扣 redo**（返工额外耗料），不再扣主材料
  const m = player.materials || (player.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 });
  const miss = [];
  if (isRetry) {
    for (const [k, v] of Object.entries(redo)) {
      if ((m[k] || 0) < v) miss.push(`${quant.cnNum(v)} ${NEED_LABEL[k] || k}`);
    }
    if (miss.length) {
      return { ok: false, action: 'error',
        error: `崩了需要补料，还差 ${miss.join('、')}。先去采够了再来。` };
    }
    for (const [k, v] of Object.entries(redo)) m[k] -= v;
  } else {
    // 首次执行：第一步扣主材料 + inventory 原料 + caveOnly 校验
    if (mc.doneSteps.length === 0) {
      // caveOnly：第一步必须在岩洞
      if (cfg.caveOnly && !inCave(player.x, player.y)) {
        return { ok: false, action: 'error',
          error: `在露天做${cfg.label}不行——风吹日晒，皮会硬、线会松。先找个岩洞。` };
      }
      // materials 检查
      const NEED_KEYS = ['pebble', 'flint', 'wood', 'rope', 'bark', 'fat', 'sinew'];
      for (const k of NEED_KEYS) {
        const need = cfg[k + 'Need'] || 0;
        if (need > 0 && (m[k] || 0) < need) miss.push(`${quant.cnNum(need)} ${NEED_LABEL[k] || k}`);
      }
      // 任选其一：捆绑料这类，凑齐任一份即可开工
      if (cfg.needEither) {
        const ok = Object.keys(cfg.needEither).find(k => (m[k] || 0) >= cfg.needEither[k]);
        if (!ok) {
          const opt = Object.keys(cfg.needEither).map(k => `${quant.cnNum(cfg.needEither[k])} ${NEED_LABEL[k] || k}`).join('或');
          miss.push(`${opt}（任挑一种）`);
        }
      }
      // inventoryNeed 检查（生皮/鞣皮等）
      if (cfg.inventoryNeed) {
        const inv = player.inventory || [];
        for (const req of cfg.inventoryNeed) {
          const have = inv.filter(i => i.type === req.type && (!req.kind || i.kind === req.kind)).length;
          if (have < req.count) {
            const want = `${quant.cnNum(req.count)} 张${req.kind === 'raw_hide' ? '生兽皮' : req.kind === 'tanned_hide' ? '鞣制软皮' : (req.kind || req.type)}`;
            miss.push(want);
          }
        }
      }
    }
    if (miss.length) {
      return { ok: false, action: 'error',
        error: `还差 ${miss.join('、')}。先去采够了再来。` };
    }
    if (mc.doneSteps.length === 0) {
      // materials 扣减
      const NEED_KEYS = ['pebble', 'flint', 'wood', 'rope', 'bark', 'fat', 'sinew'];
      for (const k of NEED_KEYS) {
        const need = cfg[k + 'Need'] || 0;
        if (need > 0) m[k] -= need;
      }
      // 任选其一的捆绑料：只扣先满足的那一样
      if (cfg.needEither) {
        const pick = Object.keys(cfg.needEither).find(k => (m[k] || 0) >= cfg.needEither[k]);
        if (pick) m[pick] -= cfg.needEither[pick];
      }
      // inventoryNeed 扣减
      if (cfg.inventoryNeed) {
        for (const req of cfg.inventoryNeed) {
          let want = req.count;
          const inv = player.inventory || [];
          for (let i = inv.length - 1; i >= 0 && want > 0; i--) {
            const it = inv[i];
            if (it.type !== req.type) continue;
            if (req.kind && it.kind !== req.kind) continue;
            emitItemDestroy(it);   // M02：分步打制扣原料移除前 → token 失效
            inv.splice(i, 1); want--;
          }
        }
        player.inventory = (player.inventory || []).filter(i => (i.portions || 1) > 0);
      }
    }
  }

  // 8. 扣疲劳（每小步微积）
  life.addFatigue(player.life, 2 + Math.random() * 3);
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });

  // 9. 检查是否崩裂（failChance）——只对有 redo 声明的"实质性打制步骤"生效
  let fail = false;
  const hasRedo = Object.keys(redo).length > 0;
  // 【QQ-3 拍①保底】头一根石矛必定一次过（CONFIG.config.craft.firstSpearNoCrack）。
  //   旧行为：四个工序节点各 30% 崩裂 ⇒ 首次一次过只有 0.7^4 ≈ 24%，七成半会崩、还掉品质。
  //   新手"第一次做成一件事"不该交给骰子。这次必定过 ⇒ mc.failures=0 ⇒ 自然拿到精打（+15% 命中），
  //   **不给额外品质加成**——一次过的奖励就是"没崩"，多给会掀翻曲线。
  //   ⛔ 记账口径是"还没打出过矛"（firstSpearAt），不是"还没崩过"——老档无此字段 ⇒ 视为还没打过 ⇒ 给保底。
  const isFirstSpear = craftType === 'stone_spear' && !player.firstSpearAt;
  const noCrack = isFirstSpear && CONFIG.config.craft.firstSpearNoCrack;
  if (hasRedo && !noCrack && Math.random() < cfg.failChance) {
    fail = true;
    mc.failures += 1;
    mc.failedStep = raw;
  } else {
    // 成功：如果是重敲成功，清掉 failedStep；否则正常推进
    mc.failedStep = null;
    mc.doneSteps.push(raw);
  }
  savePlayer(player);

  // 10. 判断是否 finalStage
  const isFinalStep = (step.finalStep || step.finalStage) || (mc.doneSteps.length >= cfg.manualSteps.length);

  if (fail) {
    const redoInfo = Object.keys(redo).length
      ? `（又耗 ${Object.entries(redo).map(([k,v])=>`${quant.cnNum(v)} ${NEED_LABEL[k]||k}`).join('、')}）`
      : '';
    const text = player.role === 'scout'
      ? `【废品记录】${raw}：崩裂。重新来过${redoInfo}。`
      : `咔——失手了，崩了一块。重来${redoInfo}。`;
    return { ok: true, action: 'scout', title: '【出岔子了】', lines: [text, `——再敲一遍「${raw}」重来。`], ...observe(playerId) };
  }

  if (isFinalStep) {
    const quality = mc.failures === 0 ? 'fine' : (mc.failures === 1 ? 'fair' : 'rough');
    let finishInfo;
    if (cfg.finish && cfg.finish[player.role === 'scout' ? 'scout' : 'member']) {
      const set = cfg.finish[player.role === 'scout' ? 'scout' : 'member'];
      finishInfo = { title: `【${cfg.label}成了】`, lines: [set[quality]] };
    } else {
      const byQ = player.role === 'scout' ? {
        fine:  `【成品观测】精打。${cfg.edge.fine}。`,
        fair:  `【成品观测】修打。${cfg.edge.fair}。`,
        rough: `【成品观测】粗打。${cfg.edge.rough}。`
      } : {
        fine:  `${cfg.label}打成了。${cfg.edge.fine}——拿得出手。`,
        fair:  `${cfg.label}打成了。${cfg.edge.fair}。趁手。`,
        rough: `${cfg.label}打成了。${cfg.edge.rough}——能使。`
      };
      finishInfo = { title: `【${cfg.label}成了】`, lines: [byQ[quality]] };
    }
    if (cfg.spawns === 'travois') {
      transport.craft(player, Date.now(), quality);
    } else if (cfg.toBag) {
      addFoodToBag(player, cfg.toBag.kind, cfg.toBag.label, cfg.toBag.portions);
    } else {
      // 分步打制的最终产物——与 finishCraft 逻辑一致：有 product 字段用之，否则 type=craftType
      const prod = cfg.product;
      const item = prod
        ? { type: prod.type, kind: prod.kind, label: prod.label, craftedAt: Date.now(), quality, edge: cfg.edge[quality] }
        : { type: craftType, craftedAt: Date.now(), quality, edge: cfg.edge[quality] };
      itemTokens.ensureItemUid(item);   // M02：分步打制成品 push 前幂等赋 uid
      player.inventory = player.inventory || [];
      player.inventory.push(item);
    }
    // 【QQ-3 拍①】记下"头一根自己打的矛"，并在完工文案上补一句落点（双档）。
    //   落点指向下一拍：有兽落了坑，才轮到这根矛说话。
    if (isFirstSpear) {
      player.firstSpearAt = Date.now();
      const landing = player.role === 'scout'
        ? '【成品观测】首件。四道工序一次走通，没崩过——刃口虽稳，手法还带着生涩。往后有兽落了坑，就轮到它说话。'
        : '矛在手里掂了掂——你头一回把一件东西从头做到底，一次没崩。往后有兽落了坑，就轮到它说话了。';
      finishInfo.lines = (finishInfo.lines || []).concat(landing);
    }
    // 【学习系统 S1】分步打制走到最终步 ⇒ 同样记一次"亲手做成"（与 finishCraft 同一条口径）
    learn.markMade(player, craftType, Date.now());
    // 【S4 §3.7 第 4 条 b】分步做到底也算"在线完整跑完过一次" ⇒ 解锁 `craft:<type>`
    permit.grant(player, permit.craftKeyOf(craftType));
    player.manualCraft = null;
    savePlayer(player);
    return { ok: true, action: 'scout', ...finishInfo, ...observe(playerId) };
  }

  // 中间步骤：返回叙事 + 提示下一步
  const doneText = player.role === 'scout' ? `【工序】${raw}。${step.done}` : step.done;
  const nextIdx = cfg.manualSteps.findIndex(s => s.cmd === raw) + 1;
  const nextHint = nextIdx < cfg.manualSteps.length
    ? `下一步：「${cfg.manualSteps[nextIdx].cmd}」——${cfg.manualSteps[nextIdx].hint || ''}`
    : '最后一步了！';
  const failLine = mc.failures > 0 ? `（${quant.timesWord(mc.failures)}）` : '';
  return { ok: true, action: 'scout', title: `【打${cfg.label}】`,
    lines: [doneText, nextHint + failLine], ...observe(playerId) };
}

/** 查询当前正在制作的进度（可查托管 craft 或分步 manualCraft） */
// ===== 打制查询 / 场景查询 / 兽皮状态 / 可用指令清单 / 兽迹事件 / 投放滚石 / 石球堆装卸 =====
// 实现已搬到 server/worldCraftQuery.js（world.js 切分 · 第 7 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 这 9 个函数在 world.js 内零内部调用者，命令路由仍走 w.queryCraftProgress / w.viewBallsCmd 这些，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
// ⚠️ 下一节「战利品分配」的 _CN_TENTHS 与 parseTenths 留在下面（parseTenths 被 allocCmd 调）。
// ⚠️ checkHerdPitCollisions 本块要用、别处也要用 ⇒ 留在 world.js，注入给本模块（函数声明，已提升）。
const {
  queryCraftProgress, querySceneEnv, queryHideStatus, listCraftCommands, applyTrackingEvent,
  releaseBoulderCmd, dumpBallsCmd, takeBallsCmd, viewBallsCmd
} = require('./worldCraftQuery')({ DAILY_DIR, CRAFTS, state, MATERIAL_LABEL,
                                  savePlayer, inCave, observe, checkHerdPitCollisions });

// ============ 战利品分配（S5 · 离合项 `butcher:allocate`）============
// "你三我七"——原始人不在乎比例，**玩家必须在乎**（§3.5）。计划落在尸体上（随 carcass 持久化）。
// ⚠️ 离合项：托管「分肉」**在线专属**（permit.CLUTCH），人一走开就停。
// ⚠️ 表述避裸"份"（`_verify_quant_leak.js` 判据）：说"几成"，不说"几份"。
const _CN_TENTHS = { '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
function parseTenths(s) {
  if (s == null) return 0;
  const t = String(s).trim().replace(/成$/, '');
  if (/^\d+$/.test(t)) { const n = parseInt(t, 10); return (n >= 1 && n <= 10) ? n : 0; }
  return _CN_TENTHS[t] || 0;
}

/** 分肉 <成数> [给 <角色>] —— 立一条分配约定（不成文，落在尸首上；谁都能立，无锁） */
function allocCmd(playerId, raw) {
  const player = state.players.get(playerId);
  const body = raw.replace(/^分肉\s*/, '').trim();
  const m = /^(\S+?)(?:\s+给\s*(\S+))?$/.exec(body);
  if (!m) return { ok: false, error: '「分肉」没听明白——敲「分肉 三成 给 阿禾」，或「分肉 三成」给自己。' };
  const tenths = parseTenths(m[1]);
  if (!tenths) return { ok: false, error: '要分几成？一至十成——「分肉 三成 给 某人」「分肉 七成」。' };
  const who = (m[2] || '').trim() || player.name;
  const near = carcass.nearbyAny(player.x, player.y, 50);
  if (!near.length) return { ok: false, error: '脚边没有可分的猎物——先走到尸首边上。' };
  const c = near[0];
  if (c.remaining <= 0 && c.rotten) return { ok: false, error: '这具已经烂光了，没什么好分的。' };
  carcass.setShare(c, who, tenths);
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【分配】',
    lines: [`你们说定了：${who} 分 ${quant.cnNum(tenths)} 成。`, ...carcass.describeAlloc(c, player)],
    ...observe(playerId) };
}

/** 看分配 —— 看近旁尸首上议定的分配 */
function viewAllocCmd(playerId) {
  const player = state.players.get(playerId);
  const near = carcass.nearbyAny(player.x, player.y, 50);
  if (!near.length) return { ok: false, error: '脚边没有尸首——先走到猎物边上。' };
  return { ok: true, action: 'scout', title: '【分配】',
    lines: carcass.describeAlloc(near[0], player), ...observe(playerId) };
}

/** 起托管：「分肉」——把自己议定的那份割进球囊（在线专属） */
function hostAllocate(player) {
  if (player.task && player.task.status === 'moving') return { ok: false, error: '你还在赶路，先停下再说。' };
  const near = carcass.nearbyWithMeat(player.x, player.y, 50);
  if (!near.length) return { ok: false, error: '你脚边没有能割的肉——先走到尸首边上。' };
  const c = near[0];
  if (!carcass.getShare(c, player.name)) {
    return { ok: false, error: `还没说好你分几成——先「分肉 三成 给 ${player.name}」立个约，再来托管割肉。` };
  }
  player.allocTask = { carcassId: c.id, startedAt: Date.now() };
  return { ok: true,
    lines: ['你挽起袖子，照说好的那份割——手上不停，割够自己的成数为止。', '（走开或下线，这活就停。）'] };
}
function stopAllocate(player) {
  if (!player || !player.allocTask) return false;
  player.allocTask = null;
  return true;
}

/** 托管割肉 tick（在线专属 · 离合项）：割够自己议定的成数即止 */
function tickAllocate(players) {
  const out = [];
  const now = Date.now();
  for (const p of (players || [])) {
    if (!p || !p.allocTask) continue;
    if (!permit.hasPermit(p, permit.BUTCHER_ALLOCATE)) { p.allocTask = null; continue; }
    const c = carcass.get(p.allocTask.carcassId);
    if (!c || c.remaining <= 0) {
      p.allocTask = null;
      out.push({ player: p, title: '【分肉 · 停了】', lines: ['这具尸首再没可割的肉了——分肉的活计停了下来。'] });
      continue;
    }
    if (Math.hypot(c.x - p.x, c.y - p.y) > 50) {
      p.allocTask = null;
      out.push({ player: p, title: '【分肉 · 停了】', lines: ['你走远了，够不着那具尸首——分肉的活计停了下来。'] });
      continue;
    }
    const target = carcass.shareTarget(c, p.name);
    if (target <= 0) {
      p.allocTask = null;
      out.push({ player: p, title: '【分肉 · 停了】', lines: ['说好的分配里没有你的名——先「分肉」立个约。'] });
      continue;
    }
    if (carcass.takenBy(c, p.name) >= target) {
      p.allocTask = null;
      out.push({ player: p, title: '【分肉 · 够数了】', lines: ['该你的那份已经割足了，刀停下。'] });
      continue;
    }
    const chk = carcass.canCarve(c, now);
    if (!chk.ok) {
      p.allocTask = null;
      out.push({ player: p, title: '【分肉 · 停了】', lines: [chk.reason] });
      continue;
    }
    const space = meatSpace(p);
    if (space <= 0) { out.push({ player: p, title: '【分肉】', lines: ['你背上压得弯了腰，先「存窖」卸下再割。'] }); continue; }
    const allow = carveAllowance(p, now);
    if (allow <= 0) continue;                                  // 刀还钝着：这一轮不割，等额度攒回来
    const want = Math.min(space, allow, target - carcass.takenBy(c, p.name), Math.floor(c.remaining));
    if (want <= 0) continue;
    const r = carcass.carve(c.id, want);
    if (!r.ok) {
      p.allocTask = null;
      out.push({ player: p, title: '【分肉 · 停了】', lines: [r.error] });
      continue;
    }
    p.carveAt = now;
    life.refresh(p.life, { night: explore.isNight(), inShelter: inCave(p.x, p.y) });
    life.addFatigue(p.life, 1 + r.portions * 0.05);
    addFoodToBag(p, 'meat', c.kind === 'mammoth' ? '猛犸肉' : '兽肉', r.portions);
    carcass.addTaken(c, p.name, r.portions);
    savePlayer(p);
    out.push({ player: p, title: '【分肉】',
      lines: [carcass.takenBy(c, p.name) >= target
        ? '你那份割足了，刀一收——剩下的按说好的留给旁人。'
        : '你照着说好的成数又割下一刀，皮囊沉了些，手上不停。'] });
  }
  return out;
}

// ============ 围猎分工（协作可见性）============
// 族人自报分工：谁在坡上撬石、谁盯象群、谁下坑补矛、谁轮换下来歇着。
// 分工是当众宣布的社会信息（不是私有的探索知识），全族可查——
// 围猎主链路（驱赶/落坑/围困/刺杀）早已落地，缺的一直是「别人在干什么看不见」。
const HUNT_ROLES = {
  boulder: { label: '滚石组', task: '守在坡上，撬石、拉绳放石' },
  watch:   { label: '警戒组', task: '盯象群、盯风，给全族报信' },
  spear:   { label: '刺击组', task: '下坑收尾，补最后一矛' },
  rest:    { label: '歇着',   task: '轮换下来养力气' }
};
const HUNT_ROLE_ALIASES = {
  '滚石组': 'boulder', '滚石': 'boulder', '放石': 'boulder', '撬石': 'boulder',
  '警戒组': 'watch', '警戒': 'watch', '放哨': 'watch', '望风': 'watch',
  '刺击组': 'spear', '刺杀组': 'spear', '刺击': 'spear', '收尾': 'spear',
  '休息': 'rest', '歇着': 'rest', '歇口气': 'rest', '轮换': 'rest', '撤下': 'rest',
  '退出': 'none', '撤了': 'none', '不干了': 'none'
};
const HUNT_ROLE_ORDER = ['boulder', 'watch', 'spear', 'rest'];
const REST_TICK_MS = 5 * 60 * 1000;   // 歇着的人每 5 分钟攒回一点力气
const REST_RECOVER = 4;               // 每次攒回的疲劳值
const WATCH_ALERT_PX = 50;            // 警戒组能察觉象群的额外距离

/** 分工：自报在围猎里干什么（滚石组/警戒组/刺击组/休息），或退出 */
function huntRoleCmd(playerId, arg) {
  const player = state.players.get(playerId);
  const key = arg ? (HUNT_ROLE_ALIASES[arg] || null) : null;
  if (arg && !key) {
    return { ok: false, error: '没听明白你要干什么。可说：分工 滚石组 / 警戒组 / 刺击组 / 休息 / 退出。' };
  }
  if (key === 'none') {
    player.huntRole = null;
    player.restAt = 0;
    savePlayer(player);
    return {
      ok: true, action: 'scout', title: '【分工】',
      lines: ['你从围猎的活计里退了出来，站回人群里——谁也叫不动你了。'],
      huntRoleChanged: true,
      ...observe(playerId)
    };
  }
  if (!key) {
    const cur = player.huntRole ? HUNT_ROLES[player.huntRole] : null;
    return {
      ok: true, action: 'scout', title: '【分工】',
      lines: [cur ? `你现在归${cur.label}——${cur.task}。`
                  : '你还没领活计。可说：分工 滚石组 / 警戒组 / 刺击组 / 休息。'],
      ...observe(playerId)
    };
  }
  player.huntRole = key;
  player.restAt = key === 'rest' ? Date.now() : 0;
  savePlayer(player);
  const role = HUNT_ROLES[key];
  const lines = [`你冲族人扬了扬手，归进${role.label}——${role.task}。`];
  if (key === 'boulder') lines.push('石头要挑圆的、推得动的；一声令下就放。');
  if (key === 'watch') lines.push('你眯起眼往象群那边扫——谁先动，你先喊。');
  if (key === 'spear') lines.push('你把石矛在手里掂了掂，等它没了力气再下去。');
  if (key === 'rest') lines.push('你退到背风处坐下，把力气一点点攒回来。');
  return { ok: true, action: 'scout', title: '【分工】', lines, huntRoleChanged: true, ...observe(playerId) };
}

/** 队伍：谁在现场、各自领了什么活（围猎协作的唯一可见面） */
function teamCmd(playerId) {
  const player = state.players.get(playerId);
  // 自己永远算在场（新建角色的 online 标记由 index.js 连线时才置位，此处兜底）
  const online = [...state.players.values()].filter(p => p.online || p.id === playerId);
  const offlineCount = state.players.size - online.length;
  const lines = ['【围猎分工】'];
  if (!online.length) {
    lines.push('荒原上就你一个人，四下静得很。');
  } else {
    const bucket = { boulder: [], watch: [], spear: [], rest: [], none: [] };
    for (const p of online) {
      (p.huntRole && bucket[p.huntRole] ? bucket[p.huntRole] : bucket.none).push(p);
    }
    for (const key of HUNT_ROLE_ORDER) {
      if (!bucket[key].length) continue;
      lines.push(`${HUNT_ROLES[key].label}：${bucket[key].map(p => p.name).join('、')}`);
    }
    if (bucket.none.length) {
      lines.push(`没领活计：${bucket.none.map(p => p.name).join('、')}`);
    }
    lines.push(`（现场共 ${online.length} 人${offlineCount ? `，另有 ${offlineCount} 人不在场` : ''}）`);
  }
  // 自己没领活的顺手提醒一句
  if (!player.huntRole) lines.push('> 你还没领活计——可说：分工 滚石组 / 警戒组 / 刺击组 / 休息。');
  return { ok: true, action: 'scout', title: '【队伍】', lines, ...observe(playerId) };
}

// ============ 围猎「下一步」（QQ-7 · 协作可读性）============
// 分工是**自报**、队伍是**主动查**，可一个刚走到现场的人仍然不知道**此刻**该伸手做什么。
// 这里补最后一块：按现场已有的可观测量，给出一句可执行的下一步。
// 【三条纪律】
//   ① 铁律 5（无组队面板）⇒ 协作只能靠文本，不建任何面板/队伍对象；
//   ② 铁律 8 ⇒ **不新造任何状态字段** —— 全部从现场已有的量推导（traps.trapState / repair.stage、
//      herd.posture / mode、getTrappedNearby 的 stage、player.huntRole），纯呈现层；
//   ③ 铁律 3（双档）⇒ member 给"该干什么"，scout 给"你看见了什么"，一句话一个口径。
// 【为什么不顺便调用 approachRisk】它有扣血副作用（faunaTrapped.js:201）——只读 victim.stage 就够。
const NEXTSTEP_PIT_PX = 60;   // 找"手边的坑"：比驱赶半径宽一些，让还没走到坑边的人也能问到话
const NEXTSTEP_HERD_PX = 60;  // 找"附近的象群"
const NEXTSTEP_HARVEST_PX = 40; // 找"手边的活物"（尸体 / 冻窖 / 洞内堆放点）——QQ-9 起猎后加工链用

// ============ 猎后加工链的「下一步」（QQ-9 · 第一次收获的落点）============
// 验收口径原话：「一条链上新人知道下一步住哪走」。这条链是
//   尸体 → 屠宰 → 分肉 → 存窖 / 晾干 → （拖架搬运），四条环在代码里**全是通的**
//   （取证见 docs/42 §五之十），真正断的是"没人告诉他下一步往哪儿走"。
// 【纪律】与上面围猎那一支完全一致：只读推导、**零新状态字段**、member/scout 双档。
// 【接线位置】"下一步"是**一个**指令、一处推导：围猎现场还有可指的事（坑/象/困兽）时，
//   照旧答围猎；只有当围猎没得可指（或人已经拿到肉、站在尸体和窖边上）时，这一支才接管。
//   顺序在 nextStepCmd 里，排在 usablePit 之后、myPits 之前 —— 故意的：
//   "象掉进你挖的坑"和"坑边倒着一头象"同时在场时，前者该说了结，不該说屠宰。

/** 皮囊里还有几份鲜肉（只读；不含已被带走的批次） */
function bagMeatPortions(player) {
  return (player.inventory || [])
    .filter(i => i.type === 'food' && i.kind === 'meat' && i.portions > 0)
    .reduce((s, i) => s + i.portions, 0);
}

/**
 * 猎后加工链的下一步。**没有可指的事时返回 null**（由 nextStepCmd 退回围猎那一支）。
 * @returns {{ next: string, scout: string }|null}
 */
function harvestNextStep(player) {
  // ① 手上还有活没干完（正在加工的肉 / 拖架）—— 这是最该先答的一句
  if (player.craft && player.craft.type) {
    const cfg = CRAFTS[player.craft.type];
    return {
      next: `手上${cfg.label}还没收尾——说：查看，看它到哪一步了。`,
      scout: `你正做着${cfg.label}，手还没停。`
    };
  }

  // ⚠️ carcass 两个查询的签名都是 (x, y, rangePx)：**半径是第三个参数**。
  //    漏传 y 会把半径当成 y、半径退回默认 20 ⇒ 这一支永远进不来（QQ-7 已踩过一次）。
  const freshCarve = carcass.nearbyWithMeat(player.x, player.y, NEXTSTEP_HARVEST_PX) || [];
  const stores = larder.nearby(player.x, player.y, NEXTSTEP_HARVEST_PX) || [];
  const cache = stores.find(s => s.kind === 'cache') || null;   // 冻窖：靠气温，才是过冬的去处
  const pile = stores.find(s => s.kind === 'ground') || null;   // 洞内堆放点：恒温，存不住鲜肉
  const travois = transport.byOwner(player.id);                 // 造过拖架（拖 150kg vs 背 50kg）
  const meat = bagMeatPortions(player);

  // ② 近旁还有一头没收拾干净的
  if (freshCarve.length) {
    return {
      next: '边上还有一头没收拾干净——说：屠宰，把该取的取了。',
      scout: '附近有具尸体，皮和肉都还在，骨头也还是新的。'
    };
  }

  // ③ 皮囊里有鲜肉：这才是"下一步住哪走"的地方（存 / 晾 / 挖）
  if (meat > 0) {
    if (cache) {
      return {
        next: '鲜肉别摊在风口——搬进冻窖里存着，说：存窖。',
        scout: '冻窖就在手边，洞口垂着一线冰，风从里头往外顶。'
      };
    }
    if (pile) {
      // ⚠️ 这一句是 QQ-9-C 的落点：洞内堆放点恒温、存不住鲜肉。
      //    数值一个没动（改 CAVE_TEMP_C 会波及全局），只在呈现层把话说明白 ——
      //    玩家踩过这个坑之后，才知道"过冬得靠冻窖或晾干"，而不是以为存了就万事大吉。
      return {
        next: '这个洞里的堆放点恒温，存不住鲜肉——要么在背阴处挂起来说：晾肉；要么挖一个冻窖。',
        scout: '附近的堆放点只是个背风的角落，洞里不见光，空气闷着。'
      };
    }
    return {
      next: '这一带没有能藏东西的地方——找个背阴的岩角把肉挂起来，说：晾肉；或者在洞口挖一个冻窖。',
      scout: '这一带没有能藏东西的窟窿，风把地上的碎叶卷着走。'
    };
  }

  // ④ 手上没肉、边上也没尸体 ⇒ 这条链此刻没得可指，交回给围猎那一支
  return null;
}

function nextStepCmd(playerId) {
  const player = state.players.get(playerId);
  const lines = [];
  // QQ-8 起的双档选档：member 给"该干什么"，scout 给"你看见了什么"。
  //   ⚠️ 猎后那一支（harvestNextStep）一次就产两句，这里必须**按 role 取一句**——
  //   写成两句都推就等于没分档（QQ-8 立的那条：两者同源，但取用要按人）。
  const isScout = player.role === 'scout';

  // —— 现场事实（只读） ——
  const myPits = traps.nearby(player.x, player.y, NEXTSTEP_PIT_PX).filter(t => t.type === 'big_pit');
  const usablePit = myPits.find(t => t.trapState === 'armed') || null;
  const brokenPit = myPits.find(t => t.trapState === 'broken') || null;
  // ⚠️ 签名是 (x, y, rangePx) —— 半径是**第三个参数**。写成 (player.x, NEXTSTEP_PIT_PX)
  //    会把半径当成 y、半径退回默认 20，于是"坑里有货"这一支永远进不来（本行已踩过，2026-09-26）。
  const trapped = fauna.getTrappedNearby(player.x, player.y, NEXTSTEP_PIT_PX) || [];
  const herd = fauna.state.herds.find(h =>
    h.kind === 'mammoth' && h.status !== 'gone' &&
    explore.distancePx(player.x, player.y, h.x, h.y) <= NEXTSTEP_HERD_PX) || null;

  // —— 双档：先是"你看见了什么"，再是"你该干什么" ——
  // QQ-9：猎后加工链（harvestNextStep）只在**围猎现场没得可指**时才接管。
  //   位置很讲究：排在 usablePit 之后 ⇒ "象掉进你挖的坑"仍然说了结，"坑边倒着一头象"才说屠宰。
  const harvest = harvestNextStep(player) || null;

  const scoutLine = (() => {
    if (trapped.length) return '坑底有东西在挣，石头上留着一道湿痕——它还没停。';
    if (herd && herd.mode === 'rescuing') return '象群掉头往这边跑，鼻子冲着那几个坑。';
    if (brokenPit) return '坑口的伪装草被拱开，边上塌下去一块。';
    if (usablePit) return '坑还张着口，边上压着新土，没塌。';
    if (herd) return '象群就在附近晃，脑袋朝着你们来的方向。';
    if (harvest) return isScout ? harvest.scout : harvest.next;   // 交给猎后那一支
    return '风里只有草和土的味道，什么活物的动静都没有。';
  })();

  const nextLine = (() => {
    if (trapped.length) return '坑里的还没了结——绕到它旁边，说：查看陷坑。';
    if (herd && herd.mode === 'rescuing') return '象群在往这边涌，先把它们赶开——别硬挡，说：呐喊。';
    if (brokenPit) return '这个坑塌了，先收拾它：说 修整坑壁 / 夯实土层 / 覆土伪装。';
    if (usablePit) return '坑张着口，就差把它引过来——站到象和坑之间，说：呐喊。';
    if (myPits.length) return '手边的坑都不能用了，换个方向再找，或者自己动手挖一个。';
    if (herd) return '这附近有象，可没有下手的处所——说：查看陷坑，找找族人挖的坑。';
    if (harvest) return isScout ? harvest.scout : harvest.next;   // 同上：交给猎后那一支
    return '眼下没看出该动手的地方——说：队伍，看看别人在干什么。';
  })();

  lines.push(`【下一步】${nextLine}`);
  lines.push(`> 观测：${scoutLine}`);

  // 自己领了什么活 —— 分工是自报的，这里顺手对一遍，别让人自报完就忘了
  const role = player.huntRole ? HUNT_ROLES[player.huntRole] : null;
  if (role) lines.push(`你归${role.label}——${role.task}。`);
  else lines.push('你还没领活计——可说：分工 滚石组 / 警戒组 / 刺击组 / 休息。');

  return { ok: true, action: 'scout', title: '【下一步】', lines, ...observe(playerId) };
}

/** 歇着的人按真实时间把力气攒回来（由 index.js 的 5 秒循环调用，内部自行节流） */
function tickHuntRest() {
  const now = Date.now();
  for (const p of state.players.values()) {
    if (p.huntRole !== 'rest') continue;
    if (!p.online) continue;               // 离线托管者由 caretaker 兜底，不走围猎轮换
    if (p.restAt && now - p.restAt < REST_TICK_MS) continue;
    p.restAt = now;
    life.refresh(p.life, { night: explore.isNight(), inShelter: inCave(p.x, p.y) });
    const rec = Math.min(REST_RECOVER, Math.max(0, p.life.fatigue || 0));
    if (rec > 0) life.addFatigue(p.life, -rec);
    savePlayer(p);
  }
}

// ============ 呐喊驱赶（围猎协作）============
// 单人呐喊效果弱，多人同时呐喊可叠加强度；用于把兽群赶向陷坑方向
// 指令：呐喊 / 吼叫 / 喝止 / 吓兽群
const SHOUT_STRENGTH = 0.35;     // 单人呐喊基础强度
const SHOUT_FATIGUE_COST = 8;    // 呐喊耗体力
const SHOUT_COOLDOWN_MS = 8000;  // 单人呐喊冷却 8 秒（避免狂点）

function shoutCmd(playerId, direction) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再喊。' };
  }
  // 冷却检查
  const now = Date.now();
  if (player.lastShoutAt && now - player.lastShoutAt < SHOUT_COOLDOWN_MS) {
    const remain = Math.ceil((SHOUT_COOLDOWN_MS - (now - player.lastShoutAt)) / 1000);
    return { ok: false, error: `你刚喊过一声，嗓子还哑着——再等 ${remain} 秒。` };
  }
  // 体力门槛
  if (player.life.fatigue > 88) {
    return { ok: false, error: '你累得气都喘不匀，喊不出声——先歇会儿。' };
  }
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, SHOUT_FATIGUE_COST);
  player.lastShoutAt = now;

  // 计算在线同时呐喊的玩家（同一兽群方向附近，5 秒内），叠加强度
  let totalStrength = SHOUT_STRENGTH;
  let shouters = [player.name];
  for (const [pid, p] of state.players) {
    if (pid === playerId) continue;
    if (p.lastShoutAt && now - p.lastShoutAt < 5000) {
      // 同区域内的呐喊叠加（30px 内）
      const d = explore.distancePx(player.x, player.y, p.x, p.y);
      if (d <= 30) {
        totalStrength += SHOUT_STRENGTH * 0.7; // 多人叠加递减
        shouters.push(p.name);
      }
    }
  }
  totalStrength = Math.min(1.1, totalStrength); // 上限

  // 触发兽群惊逃
  let stampedeResult = null;
  try {
    stampedeResult = fauna.triggerStampede({
      x: player.x, y: player.y,
      strength: totalStrength,
      type: 'shout',
      sourceName: shouters.join('、')
    });
  } catch (e) {}

  // 生态少量加压（呐喊比滚石弱）
  try { ecology.onStampede('shout'); } catch (e) {}

  // 检查落坑（⛔ 副作用照旧：生成困兽 / 开围困战役 / 坑转破损。
  //   返回值不再向外传 —— 落坑不做全族播报，见 index.js command() 里的说明。）
  try { checkHerdPitCollisions(); } catch (e) {}

  savePlayer(player);

  // 文案
  const isScout = player.role === 'scout';
  let title, lines;
  if (shouters.length > 1) {
    title = '【齐声呐喊】';
    if (isScout) {
      lines = [
        // 【N6】不报「0.68 强度」（无量纲评分 = 替玩家判断）；人数是"世界里的量"，写汉字即可
        `【驱赶观测】${quant.cnNum(shouters.length)} 人齐声呐喊，声浪${quant.scaleWord(totalStrength, ['几不可闻', '单薄', '尚可', '颇为可观', '声震四野'])}。`,
        '声浪向四周扩散，惊起草间飞鸟。兽群动向待观察。'
      ];
    } else {
      lines = [
        `你和${shouters.filter(n => n !== player.name).join('、')}齐声呐喊——吼声在荒原上荡开，震得人耳朵嗡嗡响。`,
        '不知道兽群被吓着了没有，你攥紧了手里的家伙。'
      ];
    }
  } else {
    title = '【呐喊】';
    if (isScout) {
      lines = [
        '【驱赶观测】单人呐喊，声浪单薄。',
        '声浪向四周扩散，距离有限。若有几人齐喊，效果当更强。'
      ];
    } else {
      lines = [
        '你深吸一口气，朝着兽群可能在的方向大吼一声——声音在荒原上飘出去，惊起了几只草虫。',
        '单人喊声势薄，要是有几个人一齐喊，恐怕才能惊得动大家伙。'
      ];
    }
  }

  // 全族广播：喊声是藏不住的——别人听得见「哪边有人在赶兽群」，但听不出是谁、更没有强度数字
  const bearing = explore.angleToDirection(Math.atan2(player.y - 248, player.x - 400));
  const noticeText = shouters.length > 1
    ? `【荒原喊声】${bearing}边传来一阵大吼，几嗓子叠在一起，惊起草间的飞鸟——有人在那边赶兽群。`
    : `【荒原喊声】${bearing}边有人吼了一嗓子，孤零零的，在风里散得很快。`;

  return {
    ok: true,
    action: 'scout',
    title,
    lines,
    stampede: stampedeResult,
    worldNotice: { type: 'shout', text: noticeText, ts: Date.now() },
    ...observe(playerId)
  };
}

// ============ 兽群陷坑碰撞检测（全局）============
// 汇总所有玩家的陷坑 mark，检查所有兽群是否踩中
function checkHerdPitCollisions() {
  const events = [];
  // 共享物理层：猎象陷坑世界共享——离线造坑者的坑仍在层内，照样能被象群触发
  const allPits = traps.allTraps()
    .filter(t => t.type === 'big_pit')
    .map(t => ({ ...t }));
  if (!allPits.length) return events;

  // 检查每个兽群（每坑单独算"在场人数"——围着哪一处赶，就算哪一处的人）
  const herds = fauna.state.herds;
  for (const h of herds) {
    const collisions = [];
    for (const pit of allPits) {
      const partyN = huntPartyCount(h, pit);
      collisions.push(...fauna.checkPitCollisions(h, [pit], partyN));
    }
    for (const c of collisions) {
      // roll 落坑概率（已含围猎人数缩放：人少则象群不惧，机会被大幅压低）
      if (Math.random() > c.chance) continue;
      // 落坑！生成被困个体
      const pit = c.pit;
      const victim = fauna.trapFromHerd(h, pit, c.impact);
      const ev = {
        id: `pitfall_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        herdId: h.id,
        herdName: h.name,
        herdKind: h.kind,
        pitId: pit.id,
        pitOwnerId: pit.ownerId,
        pitOwnerName: pit.ownerName,
        x: pit.x, y: pit.y,
        impact: c.impact,
        partyFactor: c.partyFactor,
        victimId: victim.id,
        victimDescription: victim.description,
        flavor: huntModeFlavor('trap'),  // 陷阱是"困谁是谁"（D3 三模式叙事）
        timestamp: Date.now()
      };
      events.push(ev);
      // 【QQ-11】落坑那一刻补一条留痕（2026-09-26 取证查出此处原本是空的）。
      //   此前「一头象落进了坑里」**当场没有任何记录**：事后唯一的取证入口，是玩家恰好敲过
      //   「查看陷坑」、并靠前后两次文本比对把它看出来——没敲过就什么都查不到。
      //   可这是整条弧的枢纽：trapped.json / carcass.json / 史记那条胜利线都从这一刻长出来。
      //   ⛔ 只入史，不做任何判定：不碰 chance / trapFromHerd / 下面的坑破损逻辑，
      //      也不给任何一侧加数值（留痕不是玩法）。
      //   ⛔ 也不在这里给玩家播报（QQ-8 已定案：落坑不做全族播报）——入史 ≠ 推送。
      try {
        chronicle.recordWorldEvent({
          type: 'herd_pitfall',
          text: `${ev.victimDescription || '一头巨兽'}踩空——整个身子跌进了那口地坑。` +
                `坑口的土簌簌往下落，它在坑底晃了晃长鼻，暂时爬不上来。`,
          ts: ev.timestamp,
          meta: {
            pitfallId: ev.id, victimId: ev.victimId, pitId: ev.pitId,
            herdId: ev.herdId, herdName: ev.herdName,
            pitOwnerId: ev.pitOwnerId, pitOwnerName: ev.pitOwnerName,
            impact: ev.impact, victimDescription: ev.victimDescription
          }
        });
      } catch (e) { console.warn('[world] 落坑入史失败：' + e.message); }
      // A3：把这头落坑巨兽挂到战役运行时上（开一场围困战役；失败不影响原流程）
      try { huntBattle.onPitfall(ev); } catch (e) { console.warn('[huntBattle] onPitfall 钩子异常：', e.message); }
      // 触发即破损（可修复复用，docs/trap-reuse-and-mammoth-memory.md §二）：
      // 坑保留在共享层转 broken；owner 私有 mark 同步破损态（象群记险由 fauna.recordDanger 负责）
      traps.patchTrap(pit.id, {
        trapState: 'broken',
        uses: (pit.uses || 0) + 1,
        repair: null // 触发打断任何未完的修复：坑又塌回去了
      });
      const owner = state.players.get(pit.ownerId);
      if (owner && owner.marks && owner.marks.confirmed) {
        const mk = owner.marks.confirmed.find(m => m.id === pit.id);
        if (mk) { mk.trapState = 'broken'; savePlayer(owner); }
      }
    }
  }
  return events;
}

// ============ 应对象群（佯攻 / 真冲）============
// 依据 docs/02-玩法设计/象群对人的反应-情绪阶梯.md §六：
//   慢慢退开 → 大概率安全；站住大吼 → 可能逼退也可能激怒；转身就跑 → 屈服信号，招来穷追（最差）
// 指令：退开 / 后退 / 慢慢退；站住 / 别动 / 迎着它；快跑 / 跑 / 逃
const CHARGE_CHOICE = [
  { keys: ['退开', '后退', '慢慢退', '撤开'], choice: 'retreat', verb: '你压着步子往后退' },
  { keys: ['站住', '别动', '迎着它', '不动', '站定'], choice: 'hold', verb: '你钉在原地没动' },
  { keys: ['快跑', '跑', '逃', '扭头就跑', '撒腿'], choice: 'flee', verb: '你扭头就跑' }
];

function confrontHerdCmd(playerId, choice) {
  const player = state.players.get(playerId);
  // 找最近的、正在冲你或警告你的象群
  let target = null, bestD = Infinity;
  for (const h of fauna.state.herds) {
    if (h.kind !== 'mammoth') continue;
    const p = h.posture || 'unaware';
    if (p !== 'warning' && p !== 'charging') continue;
    const d = explore.distancePx(player.x, player.y, h.x, h.y);
    if (d < bestD) { bestD = d; target = h; }
  }
  if (!target) {
    return { ok: false, error: '眼下没有哪群象冲着你来——不必做什么。' };
  }
  const r = fauna.resolveCharge(target.id, choice);
  if (!r.ok) return { ok: false, error: r.error };

  const isScout = player.role === 'scout';
  const lines = [...r.lines];
  if (choice === 'flee' && isScout) {
    lines.push('> 观测：转身背对＝示弱信号。象会把这读成"可以追"，多数追击就是这样引出来的。');
  }
  if (choice === 'retreat' && isScout) {
    lines.push('> 观测：侧身缓退、不背对它，是最省事的解法。');
  }
  if (choice === 'hold' && isScout) {
    lines.push(r.posture === 'retreating'
      ? '> 观测：站立＋巨响宣告"我不怕"，佯攻的象多半会收场——但真攻不会。'
      : '> 观测：它没被喝退。真攻不吃这一套，只有跑开或找掩体。');
  }
  // 受伤结算：走既有健康体系，不新造数值
  if (r.damage > 0) {
    life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
    player.life.health = Math.max(0, player.life.health - r.damage);
    lines.push('你按着伤处，能觉出衣裳底下洇开了血。');
  }
  savePlayer(player);
  return { ok: true, action: 'scout', title: r.title, lines, ...observe(playerId) };
}

// ============ 查看陷坑（被困巨兽，靠近观察）============
// 玩家靠近陷坑查看，有被甩伤风险（取决于被困个体的阶段）
// 双档文案：scout 给原始观测记录，member 给直白感受
function checkPitCmd(playerId) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再看坑。' };
  }
  // 象群威胁：坑边有象群在救援，不能贸然靠近
  const threat = fauna.herdThreatAt(player.x, player.y, 25);
  if (threat.dangerous) {
    const modeText = threat.mode === 'rescuing' ? '正围着坑救援' : '离得太近';
    return {
      ok: false,
      error: `不行——象群${modeText}，你这时候凑过去就是送命。先把它们赶开再说。`
    };
  }
  // 找附近的被困个体（20px 内）
  const nearby = fauna.getTrappedNearby(player.x, player.y, 20);
  if (!nearby.length) {
    // 也看看有没有空坑（已触发但死了/逃了的）
    const allPits = [];
    for (const [pid, p] of state.players) {
      if (p.marks && p.marks.confirmed) {
        for (const m of p.marks.confirmed) {
          if (m.name === '猎象陷坑') allPits.push(m);
        }
      }
    }
    const closePit = allPits.find(m =>
      explore.distancePx(player.x, player.y, m.x, m.y) <= 20
    );
    if (closePit) {
      // QQ-8 双档：member 说清"这坑废了、下一步怎么办"，scout 只报"刚才还有东西在这儿挣过"。
      //   先验一条：spearKillCmd 的击杀半径也是 20（world.js 5865 处），
      //   "亲手了结一头 → 走开一步再回来看"是这条弧上必撞的路径 ——
      //   所以这句话**不能**说成"不知道是逃了还是已经被拖走了"：那等于玩家亲手做的事，他不认得。
      return {
        ok: true, action: 'scout',
        title: '【空坑】',
        lines: [player.role === 'scout'
          ? '坑底有一道新鲜的刮痕，边上散着几撮粗糙的毛和一块带泥的蹄甲。刚才还有东西在这儿挣过——它没死在这儿。'
          : '坑里空了，壁上留着几道长鼻刮过的深痕。这坑废了——要么填回去换个地方挖，要么先留着看还有没有别的挨着掉下来的。'],
        ...observe(playerId)
      };
    }
    return { ok: false, error: '附近没看到什么陷坑——先四处找找，或者问问挖坑的族人。' };
  }

  // 警戒组：站得高、看得远——更早察觉象群的动静（只是报信，不改变上面的拦截判定）
  let watchNote = '';
  if (player.huntRole === 'watch') {
    const far = fauna.herdThreatAt(player.x, player.y, WATCH_ALERT_PX);
    if (far.dangerous && far.herd) {
      const bearing = explore.angleToDirection(Math.atan2(far.herd.y - player.y, far.herd.x - player.x));
      watchNote = `你一直留着神——${bearing}面有象群的动静，离这儿还远，可风向一变就不好说了。`;
    }
  }

  const victim = nearby[0]; // 只看最近的
  const isScout = player.role === 'scout';

  // 先做风险判定（靠近过程）
  const risk = fauna.approachRisk(victim, player.life);
  savePlayer(player);

  let lines = [];
  // 风险结果（QQ-8 双档：member 给"能不能靠"，scout 给"你看见了什么"；同一判定，口径不打架）
  const riskLine = isScout ? (risk.reasonScout || risk.reason) : risk.reason;
  if (!risk.safe) {
    lines.push(riskLine);
    lines.push(`你受了伤，退了回来。`);
  } else if (riskLine) {
    lines.push(riskLine);
  }

  // 如果受伤了，不给完整观察（只看到一眼）
  if (!risk.safe) {
    return {
      ok: true, action: 'scout',
      title: '【陷坑】',
      lines,
      ...observe(playerId)
    };
  }

  // 完整观察（双档）
  const stageZh = fauna.stageName(victim.stage);
  const hoursTrapped = Math.floor((Date.now() - victim.trappedAt) / 3600000);

  if (isScout) {
    lines = [
      ...lines,
      ...(watchNote ? [watchNote] : []),
      '【陷坑观测记录】',
      `个体：${victim.description}`,
      `落坑方式：${victim.impact === 'direct' ? '正面踏空，直坠坑底' : '踩塌坑沿，侧身滑落'}`,
      `受困时长：约 ${hoursTrapped} 小时`, // digit-ok: scout 双档原始观测（铁律 3）
      `阶段：${stageZh}期`,
      `体力评估：${victim.strength > 70 ? '尚足' : (victim.strength > 30 ? '衰减中' : '极弱')}`,
      `状态：${victim.health > 70 ? '外伤轻微' : (victim.health > 30 ? '有明显外伤' : '伤势颇重')}`,
      `坑主：${victim.pitOwnerName}`
    ];
    // 救援状态
    const herd = fauna.state.herds.find(h => h.id === victim.herdId);
    const herdDist = herd ? Math.round(explore.distancePx(player.x, player.y, herd.x, herd.y)) : null;
    if (victim.rescueProgress > 0) {
      const fillState = victim.rescueProgress > 66 ? '坑口已填去大半' : (victim.rescueProgress > 33 ? '坑口填到过半' : '才刚开始推土');
      lines.push(`救援进度：${fillState}（象群推土填坑）`);
    }
    if (victim.deterUntil > Date.now()) {
      const remainMin = Math.ceil((victim.deterUntil - Date.now()) / 60000);
      lines.push(`逼退状态：象群被惊走，约 ${remainMin} 分钟后可能回来`); // digit-ok: scout 原始观测里的倒计时（铁律 3；_verify_digit_leak 出口体检暂不覆盖本指令）
    } else if (herd && herd.mode === 'rescuing') {
      lines.push('> 象群正在救援！需先驱赶（呐喊/滚石）逼退再动手。');
    }
    if (victim.stage === 'angry') {
      lines.push('> 愤怒期不可近身，象鼻横扫范围大，需等其力竭。');
    } else if (victim.stage === 'exhausted') {
      lines.push('> 疲惫期反应迟缓，可接近但仍有风险。刺杀需利器。');
    } else {
      lines.push('> 绝望期奄奄一息，可安全接近收尾。');
    }
  } else {
    const stageDesc = {
      angry: '正发着狂——长鼻子乱甩、四蹄乱蹬，坑壁的土簌簌往下掉。你离得远远的都能感觉到地面在颤。',
      exhausted: '已经没力气闹腾了——趴在坑底喘粗气，偶尔抬抬头，眼睛里满是疲惫。',
      dying: '躺在坑底一动不动，只有腹部还在微微起伏。看样子撑不了多久了。'
    };
    lines = [
      ...lines,
      ...(watchNote ? [watchNote] : []),
      `坑里困着${victim.description}。`,
      stageDesc[victim.stage] || '',
      `已经困了大约 ${hoursTrapped} 个时辰。` // digit-ok: member 档的困兽时长（铁律 3；同上，出口体检暂不覆盖本指令）
    ];
    // 象群救援提示（member 视角只给直白警告）
    const herdM = fauna.state.herds.find(h => h.id === victim.herdId);
    if (herdM && herdM.mode === 'rescuing' && victim.deterUntil <= Date.now()) {
      lines.push('象群就在坑边，正围着它打转——好像在想办法把它救出来。这时候别凑太近。');
    } else if (victim.rescueProgress > 20) {
      lines.push('坑壁上的土簌簌往下掉，坑口好像比之前浅了些——象群在填土。');
    }
  }

  return {
    ok: true,
    action: 'scout',
    title: '【陷坑】',
    lines,
    ...observe(playerId)
  };
}

// ============ 刺杀（困兽收尾，需石矛）============
// 玩家靠近陷坑，用石矛刺杀被困巨兽
// target: 'belly' (腹) / 'tendon' (肌腱) / 'armpit' (腋下) / 'auto' (自动选)
function spearKillCmd(playerId, target) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再动手。' };
  }
  // 象群威胁：有象群在附近就不能靠近刺杀
  const threat = fauna.herdThreatAt(player.x, player.y, 25);
  if (threat.dangerous) {
    const modeText = threat.mode === 'rescuing' ? '正围着坑救援' : '离得太近';
    return {
      ok: false,
      error: `象群${modeText}——这时候凑上去动刀子，不是你捅它，是它踩你。先把它们赶开。`
    };
  }
  // 找最近的被困个体
  const nearby = fauna.getTrappedNearby(player.x, player.y, 20);
  if (!nearby.length) {
    return { ok: false, error: '附近没看到什么困在坑里的家伙——先找个陷坑去。' };
  }
  const victim = nearby[0];

  // 有石矛吗？
  const spear = (player.inventory || []).find(i => i && i.type === 'stone_spear');
  if (!spear) {
    return { ok: false, error: '你手里没有石矛——空手去捅巨兽跟送死没两样。先打一把石矛再来。' };
  }
  // 刺击组加成：这一下天天练，手上更稳——成色等效抬一档（粗→良→精）
  const baseQ = spear.quality || 'fair';
  const spearQ = player.huntRole === 'spear'
    ? ({ rough: 'fair', fair: 'fine', fine: 'fine' }[baseQ] || 'fair')
    : baseQ;
  // 每次刺击都磨损矛头（石尖怼在兽骨上，捆扎的皮条也会松）
  spear.wear = Math.min(100, (spear.wear || 0) + 10);

  // 自动选择：疲惫期先扎肌腱降体力，绝望期直接捅腋下致命
  if (target === 'auto') {
    if (victim.stage === 'dying') target = 'armpit';
    else if (victim.stage === 'exhausted') target = 'tendon';
    else target = 'tendon'; // 愤怒期只有肌腱有极低概率
  }

  const tInfo = fauna.SPEAR_TARGETS[target];
  if (!tInfo) return { ok: false, error: '你不知道该往哪儿扎。' };

  // 先做靠近风险（愤怒期靠近就可能被抽）—— 双档口径与 checkPitCmd 保持一致（QQ-8）
  let preLines = [];
  const approachRisk = fauna.approachRisk(victim, player.life);
  const riskLine = player.role === 'scout'
    ? (approachRisk.reasonScout || approachRisk.reason)
    : approachRisk.reason;
  if (!approachRisk.safe) {
    // 靠近受伤了，但玩家坚持要刺 → 扣血 + 降低命中
    preLines.push(riskLine);
    preLines.push('你咬着牙，攥紧石矛，硬着头皮凑上去。');
  } else if (riskLine) {
    preLines.push(riskLine);
  }

  // 【QQ-3 拍②保底】"第一次得手"——在**第一次扎中**之前，每一矛都必中
  //   （CONFIG.config.hunt.firstSpearGuarantee）。
  //   ⚠️ 记账口径是"扎中"而不是"挥矛"：旧口径下第一次被反扑打飞就把保底烧掉了，
  //      玩家反而永远等不到那声"扎中了"。改成"扎中之前一直有效"，保底才有意义。
  //   ⛔ 同样只保命中、不保放倒（一次放倒成年象会掀翻平衡）。
  // isScout 提到这儿，与下面三处首击/首杀文案共用同一把口径（QQ-8 起，靠近风险那句也用这把尺）
  const isScout = player.role === 'scout';
  const guardOn = CONFIG.config.hunt.firstSpearGuarantee && !player.firstSpearHitAt;
  // 执行刺杀
  const result = fauna.attemptSpear(victim, target, spearQ, { guaranteedHit: guardOn });
  // 记下"头一回到这时候"——第一次扎中之后，后续手感照旧按概率走
  const firstHit = result.hit && guardOn;
  if (result.hit && !player.firstSpearHitAt) player.firstSpearHitAt = Date.now();
  // 第一次放倒（与"第一次扎中"是两件事：扎中了未必放得倒，放倒一定先扎中）
  const firstKill = result.killed && !player.firstKillAt;
  if (result.killed) player.firstKillAt = Date.now();

  // 反扑伤害（叠加到 approachRisk 伤害上）
  if (result.counterAttack) {
    life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
    player.life.health = Math.max(0, player.life.health - result.counterDamage);
  }

  // 组装文案
  const lines = [...preLines];

  if (!result.hit && result.counterAttack && !preLines.length) {
    // 纯被打，还没刺到
    lines.push(result.reason);
    lines.push(`你受了伤，赶紧退了回来。`);
    savePlayer(player);
    return {
      ok: true, action: 'scout',
      title: '【刺杀失败】',
      lines,
      ...observe(playerId)
    };
  }

  if (!result.hit) {
    lines.push(result.reason);
    lines.push('矛尖偏了，它还活着。你退了回来，喘着粗气。');
  } else if (result.hit && !result.killed) {
    lines.push(`矛尖狠狠扎了进去——扎在${tInfo.label}上，它痛得嘶吼一声，血顺着矛杆往下淌。`);
    if (result.debuff) {
      lines.push('它后腿一软，挣扎的力道明显弱了下去——肌腱断了。');
    }
    if (result.counterAttack) {
      lines.push(`它临死反扑，${victim.stage === 'angry' ? '象鼻横扫' : '头猛地一甩'}，你被撞得连退几步。`);
    }
    lines.push('它还在喘气，没死透。');
    // 【QQ-3 拍②】第一次得手：第一次把矛扎进活物（双档；只叙事，不代玩家做任何判断）
    if (firstHit) {
      lines.push(isScout
        ? '【刺中】首中。矛尖没偏，扎进后腿，血顺着矛杆往下淌——这根矛，头一回咬进活物。'
        : '第一矛，扎中了。你的手在抖，可这一下扎实——活物头一回在你矛尖上吃了亏。');
    }
  } else if (result.killed) {
    // 成功击杀！
    lines.push(`你把石矛狠狠扎进它的${tInfo.label}——`);
    lines.push('它浑身一僵，长鼻猛地向上一扬，发出一声沉闷的低吼，然后重重塌进坑里，尘土飞扬。');
    lines.push('不动了。');
    // 【QQ-3 拍②】第一次放倒——这一声的落点（双档）
    if (firstKill) {
      lines.push(isScout
        ? '【猎杀】首杀。它不再喘气，伤口也不再冒血——这根矛头一回单独拿下一头活的。'
        : '它倒下了。你手里这根矛，头一回放倒一头活的——往后，冬天是有指望的。');
    }

    // A3：这场围猎 VICTORY —— 战役结算 + 入史（失败不影响本指令返回）
    try { huntBattle.onSpearKill(victim.id, player.name); } catch (e) { console.warn('[huntBattle] onSpearKill 钩子异常：', e.message); }

    // 落尸：整头巨兽留在原地（按体重出肉，一次拿不走）——杀完之后才是重头戏
    const meatLabel = victim.kind === 'mammoth' ? '猛犸肉' : '兽肉';
    const c = carcass.spawnFromVictim(victim, { byName: player.name, source: 'trap' });
    // 当场能割走的，受"背得动多少"+"这段时间割得多快"双重限制
    const carveNow = Date.now();
    if (!player.carveAt) player.carveAt = carveNow - CONFIG.config.butcher.secPerPortion * 1000;
    const canCarry = Math.min(meatSpace(player), Math.max(1, carveAllowance(player, carveNow)));
    let actualMeat = 0;
    if (canCarry > 0) {
      const r = carcass.carve(c.id, canCarry);
      if (r.ok) {
        actualMeat = r.portions;
        player.carveAt = carveNow;
        addFoodToBag(player, 'meat', meatLabel, r.portions);
        lines.push(`你就地割下${quant.carveWord(r.portions)}${meatLabel}，塞进皮囊。`);
      }
    } else {
      lines.push('你皮囊已经塞满了，一块也割不走——先腾出手来。');
    }
    lines.push('巨兽就撂在坑里，皮下的肉厚得很，你一次背不走——得叫族人带上家伙来分割、搬运，');
    lines.push('天冷就趁早埋进冻土，天暖就得赶在发臭前处理完。');

    // 生态：狩猎成功 +1 压力
    try { ecology.onHuntSuccess(); } catch (e) {}

    // —— C4 判据（方案 A）：这一头是不是"群里还有幼崽的育龄母兽" ——
    //   是 ⇒ 在**角色**身上记一个时刻（跨重启保留，见 savePlayer 的 selectiveKillAt）。
    //   ⛔ 只记事实、不做任何惩罚/限制：神经元 selective_hunt_hint 会据此起一句"克制"的念头，
    //      纯叙事提示，玩家照样可以继续杀（可玩性优先，AGENTS.md §1.7）。
    //   ⛔ 判据落在 fauna.isMotherWithCalves（与落坑抽样的 ages 同源）——别在这里另写一把尺子。
    try { if (fauna.isMotherWithCalves(victim)) player.selectiveKillAt = Date.now(); } catch (e) {}

    // 全族公告
    const notice = {
      type: 'hunt_success',
      text: `【猎有所获】${player.name}在陷坑里放倒了一头${victim.description}——族里又能多撑几日了。`,
      ts: Date.now(),
      hunter: player.name,
      victimDesc: victim.description
    };
    savePlayer(player);
    return {
      ok: true,
      action: 'scout',
      title: '【猎杀成功】',
      lines,
      worldNotice: notice,
      meat: { kind: 'meat', label: meatLabel, portions: actualMeat },
      ...observe(playerId)
    };
  }

  savePlayer(player);
  return {
    ok: true,
    action: 'scout',
    title: '【刺杀】',
    lines,
    ...observe(playerId)
  };
}

// ============ 正面捕猎成年雄象（A3 · D3：玩家自选目标）============
// 与「陷阱随机（困谁是谁）」「托管原始人（族人照老法子代劳）」并列的第三条猎杀路径：
// 一队人正面拦下壮年公象。代价更高——要八条以上汉子（比猎母群多一倍），公象会反扑伤人；
// 好处是可以自己挑"象牙最壮的那头"（考古 D3：玩家有能力改变 70%♀ 的自然比例，但要付出代价）。

/**
 * 三种猎杀模式的叙事文案（D3）。杀的是同一头象，来路不同，读起来也该不同：
 *   - 'target'    玩家自选：正面盯上公象
 *   - 'primitive' 托管原始人：留守族人先挑好下手的
 *   - 'trap'      陷阱随机：困谁是谁，由不得人挑
 * @param {'target'|'primitive'|'trap'} mode
 * @returns {string} 一句叙事（不含任何数值）
 */
function huntModeFlavor(mode) {
  if (mode === 'target') return '你们挑上了象牙最壮的那头公象——它比同群高出半个身子，眼里没有惧色。';
  if (mode === 'primitive') return '留守的族人没逞勇，先挑好下手的幼象，趁母象护崽时一并拿下。';
  return '困住谁，从来由不得人挑。';
}

/**
 * 掷矛（H8：抛体弹道 · 真实物理）——远程猎兽/驱赶
 * 物理对应：初速（臂做功 E=½·m_eff·v²，品质+疲劳修正）→ 抛体解析积分（射程/仰角）
 *          → 命中判定（距离命中率）→ 动能×穿透率 → 伤害/减员；惊扰（命中 0.5 / 落空 0.35）
 * 铁律 1：文案不给裸数；射程/动能只在内部走 physics，外显走量感词。
 */
function throwSpearCmd(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: '没有这个人。' };
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再掷。' };
  }
  const spear = (player.inventory || []).find(i => i && i.type === 'stone_spear');
  if (!spear) return { ok: false, error: '你手里没有石矛——先打一把石矛再来。' };
  const fatigue = player.life ? (player.life.fatigue || 0) : 0;
  const v0 = physics.throwSpeed({ quality: spear.quality || 'fair', fatigue });
  if (v0 <= 0) return { ok: false, error: '你累得胳膊都抬不起来了——这矛掷不出去。' };

  // 目标：最近的非 gone 兽群
  let target = null, targetDistPx = 0;
  for (const h of fauna.state.herds) {
    if (h.status === 'gone') continue;
    const d = explore.distancePx(player.x, player.y, h.x, h.y);
    if (!target || d < targetDistPx) { target = h; targetDistPx = d; }
  }
  if (!target) return { ok: false, error: '近处没有兽群——矛掷向空处没什么用。' };

  const targetDistM = targetDistPx * explore.PX_PER_METER; // 1px = 5m（H10 修正：米 = px × 比例尺，勿用除法）
  const rangeM = physics.maxRange(v0);
  if (targetDistM < 5) return { ok: false, error: '兽群就在跟前，伸手就够得着——用「刺杀」更实在。' };
  if (targetDistM > rangeM) {
    const farWord = quant.scaleWord(Math.max(0, 1 - rangeM / targetDistM), ['差一截', '差一大截', '远得够不着']);
    return { ok: false, error: '那兽群' + farWord + '——你使尽力气也够不着。' };
  }

  // H9/H10：掷矛走离散度查表（无风基础弹道已预计算，命中免实时数值积分）；
  //    风修正用解析近似 Δrange ≈ 风速 × 飞行时间（弱风 1.2 m/s 影响小，不再逐步积分）
  const windVec = (fauna.windVector && fauna.windVector()) || { x: 0, y: 0 };
  const spearHit = lut.lookup('spear_throw', { v0, distM: targetDistM });
  const traj = spearHit && spearHit.reachable
    ? { range: spearHit.rangeM + windVec.x * 1.2 * spearHit.tFlight, tFlight: spearHit.tFlight, apex: spearHit.apex, fromLut: spearHit.from }
    : { range: (spearHit && spearHit.rangeM) || physics.maxRange(v0), tFlight: 0, apex: 0, fromLut: (spearHit && spearHit.from) || 'live' };
  // 命中判定：距离越近命中越高（真实散布）；兽群是目标（体型修正）
  const hitP = Math.max(0.12, Math.min(0.9, 0.9 * (1 - targetDistM / rangeM) + 0.12));
  const hit = Math.random() < hitP;

  // 惊扰：命中=打击+挣扎（强度由**投掷动能×穿透**物理映射——刺得越深越惊；
  //   厚皮（猛犸）刺不深→惊扰弱；落空=擦地入土→掠过弱扰，走最小惊扰 0.3）
  let stampedeResult = null;
  try {
    const penDamage = hit ? physics.throwDamage(v0, target.kind) : 0;
    stampedeResult = fauna.triggerStampede({
      x: target.x, y: target.y,
      strength: Math.max(0.3, Math.min(0.8, 0.3 + penDamage * 0.02)), type: 'boulder',
      sourceName: player.name
    });
  } catch (e) {}

  const kindLabel = target.name || '兽群';
  const damage = hit ? physics.throwDamage(v0, target.kind) : 0;
  const flight = '矛在空中飞了' + physics.flightTimeWord(traj.tFlight) + '。';
  let lines;
  if (!hit) {
    lines = [
      '你抡圆了胳膊，把石矛朝着' + kindLabel + '掷了出去——',
      flight,
      '矛尖擦着兽群的边儿插进土里，扬起一小撮草屑。它们被惊得跳了一下，没伤着。'
    ];
  } else if (damage >= physics.THROW_KILL_THRESHOLD) {
    // 动能穿透到位（皮薄中型兽：鹿/马/驴/羚/狼/猞猁）→ 放倒一头；致死线见 physics.THROW_KILL_THRESHOLD
    target.count = Math.max(0, (target.count || 1) - 1);
    lines = [
      '你抡圆了胳膊，把石矛朝着' + kindLabel + '掷了出去——矛尖划出一道弧，噗地扎中一头，',
      flight,
      '它悲鸣一声栽倒下去，剩下的四散奔逃。'
    ];
  } else {
    // 厚皮吸收（猛犸/披毛犀/野牛/熊）→ 只添伤 + 惊扰
    lines = [
      '你抡圆了胳膊，把石矛朝着' + kindLabel + '掷了出去——矛尖划出一道弧，噗地扎进一头' + (target.kind === 'mammoth' ? '猛犸' : '巨兽') + '的肩颈，',
      flight,
      '它猛地甩头，痛吼一声，血珠子溅在冻土上。',
      '可皮糙肉厚，这一矛只算给它添了道伤——要放倒它，还是得靠坑和围猎。'
    ];
  }

  // 磨损矛头（投掷磕碰，比刺击轻）
  spear.wear = Math.min(100, (spear.wear || 0) + 3);
  savePlayer(player);
  return {
    ok: true, action: 'scout', title: '【掷矛】', lines,
    spearDamage: damage,
    flightTimeS: +traj.tFlight.toFixed(2), // 供前端/教学（玩家文案已走词）
    stampede: stampedeResult,
    ...observe(playerId)
  };
}

/**
 * 正面捕猎成年雄象：一队人（≥hunt.bull.minParty）正面拦下壮年公象。
 * 成功则走 onHerdLoss({mode:'target', band:'adult', sex:'male'}) 抽走一头成年公象并落尸；
 * 无论成败，成年公象都可能反扑伤一人（D3：50%）。
 */
function huntBullCmd(playerId) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再围上去。' };
  }
  const bcfg = CONFIG.config.hunt.bull || {};
  if (bcfg.enabled === false) {
    return { ok: false, error: '眼下这世道，还不敢正面去碰那样的巨兽。' };
  }
  // 手里得有石矛——空手拦公象跟送死没两样
  const spear = (player.inventory || []).find(i => i && i.type === 'stone_spear');
  if (!spear) {
    return { ok: false, error: '你手里没有石矛——正面拦壮年公象，那是拿命去填。先打一把石矛再来。' };
  }
  // 找最近的猛犸群
  let target = null, bestD = Infinity;
  for (const h of fauna.state.herds) {
    if (h.kind !== 'mammoth' || h.status === 'gone') continue;
    const d = explore.distancePx(player.x, player.y, h.x, h.y);
    if (d < bestD) { bestD = d; target = h; }
  }
  const herdR = bcfg.herdRadiusPx != null ? bcfg.herdRadiusPx : 60;
  if (!target || bestD > herdR) {
    return { ok: false, error: '四下没有近到能围的象群——先把它们拢住，或再靠近些。' };
  }
  // 有没有壮年公象（target 模式的猎物）
  const bulls = (target.ages && target.ages.male && target.ages.male.adult) || 0;
  if (bulls <= 0) {
    return { ok: false, error: '这群里没见着够格的壮年公象——硬冲进去，伤的是自己人。' };
  }
  // 协作门槛：一个人正面对付不了公象
  const partyN = huntPartyCount(target, null);
  const minParty = bcfg.minParty != null ? bcfg.minParty : 8;
  if (partyN < minParty) {
    return { ok: false, error: '正面拦一头壮年公象，没八条汉子压不住——身边还凑不齐能搭手的人。先喊齐人再来。' };
  }
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  const lines = [huntModeFlavor('target')];
  const R = CONFIG.config.hunt.driveRadiusPx;
  const mates = [...state.players.values()].filter(p => p.online && Math.hypot(p.x - target.x, p.y - target.y) <= R);
  if (!mates.length) mates.push(player);

  // 反扑判定：公象甩头横扫，随机伤一人（D3：50% 反伤）
  const injureChance = bcfg.counterInjureChance != null ? bcfg.counterInjureChance : 0.5;
  if (Math.random() < injureChance) {
    const hurt = mates[Math.floor(Math.random() * mates.length)];
    life.refresh(hurt.life, { night: explore.isNight(), inShelter: inCave(hurt.x, hurt.y) });
    hurt.life.health = Math.max(0, hurt.life.health - (bcfg.counterHealthLoss != null ? bcfg.counterHealthLoss : 26));
    life.addFatigue(hurt.life, bcfg.counterFatigueLoss != null ? bcfg.counterFatigueLoss : 16);
    savePlayer(hurt);
    const who = hurt.id === playerId ? '你' : hurt.name;
    lines.push(`公象猛地一甩头，长鼻横扫过来——${who}被撞得连退几步，胸口一阵发闷。`);
  }

  // 成事判定
  const factor = CONFIG.bullPartyFactor(partyN, player.huntRole === 'spear');
  if (Math.random() > factor) {
    lines.push('人墙才一合拢，它就红了眼，低着头硬冲出一条口子——你们没能拦下它，地上只留下几道深脚印。');
    savePlayer(player);
    // A3：正面猎雄失手 → 战役 DEFEAT（失败也入史）
    try { huntBattle.onBullHuntOutcome({ player, herd: target, success: false, lines }); } catch (e) {}
    return { ok: true, action: 'scout', title: '【围拦未成】', lines, ...observe(playerId) };
  }

  // 成功：走 onHerdLoss 接口抽走一头壮年公象（不直接改 ages）
  const loss = fauna.onHerdLoss(target.id, 1, { mode: 'target', band: 'adult', sex: 'male' });
  if (!loss || loss.killed <= 0) {
    lines.push('你们逼了上去，它却趁乱钻进同群后面——到底没能当场按倒它。');
    savePlayer(player);
    try { huntBattle.onBullHuntOutcome({ player, herd: target, success: false, lines }); } catch (e) {}
    return { ok: true, action: 'scout', title: '【围拦未成】', lines, ...observe(playerId) };
  }
  lines.push('几条石矛同时递上去——它轰然侧倒，扬起一片尘土。一头壮年公象，就这么撂在了荒原上。');
  // A3：正面猎雄得手 → 战役 VICTORY（成功也入史）
  try { huntBattle.onBullHuntOutcome({ player, herd: target, success: true, lines }); } catch (e) {}
  // 落尸：整头留在原地（回头再分割搬运）
  carcass.spawn({
    kind: 'mammoth',
    x: target.x + (Math.random() * 8 - 4),
    y: target.y + (Math.random() * 8 - 4),
    desc: '一头倒毙的壮年公象',
    herdId: target.id,
    byName: player.name,
    source: 'hunt'
  });
  // 生态：狩猎成功加压
  try { ecology.onHuntSuccess(); } catch (e) {}
  // 全族公告
  const notice = {
    type: 'hunt_success',
    text: `【猎有所获】${player.name}带着族人正面拦下一头壮年公象——荒原上又少了一头庞然大物。`,
    ts: Date.now(),
    hunter: player.name
  };
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【猎雄得手】', lines, worldNotice: notice, ...observe(playerId) };
}

// ============ 尸处理与储藏（现代猎手：杀完之后才是重头戏）============

/** 查看脚下（近旁）的尸体：双档观测 */
function inspectCarcassCmd(playerId) {
  const player = state.players.get(playerId);
  const near = carcass.nearbyAny(player.x, player.y, 20);
  if (!near.length) {
    return { ok: false, error: '你眼前没有尸体——四处找找（可以「拾荒」碰碰运气），或先放倒一头。' };
  }
  const lines = [];
  for (const c of near) lines.push(...carcass.describe(c, player));
  return { ok: true, action: 'scout', title: '【尸骸】', lines, ...observe(playerId) };
}

/** 屠宰 / 割肉：从近旁尸体上割走一批肉（受皮囊容量限制，可加份数：割肉 3） */
function butcherCmd(playerId, arg) {
  const player = state.players.get(playerId);
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再动刀。' };
  }
  const near = carcass.nearbyWithMeat(player.x, player.y, 20);
  if (!near.length) {
    return { ok: false, error: '你脚边没有还能割的肉——先走到尸体旁。' };
  }
  const c = near[0];
  // 冻透了就再也切不动（石器砍不进冻肉）——先给一句明白话，别让人白使劲
  const chk = carcass.canCarve(c);
  if (!chk.ok) return { ok: false, error: chk.reason };

  const now = Date.now();
  const space = meatSpace(player);
  if (space <= 0) {
    return { ok: false, error: '你背上压得腰都弯了，再装一步也挪不动——先「存窖」卸下，或吃几口腾出空来。' };
  }
  // 分割要时间：按真实时间攒"可割额度"。多人同时分割各攒各的 → 人越多越快。
  if (!player.carveAt) player.carveAt = now - CONFIG.config.butcher.secPerPortion * 1000;  // 开局先给一刀的额度
  const allow = carveAllowance(player, now);
  if (allow <= 0) {
    return { ok: false, error: '刀钝了，气力也尽了——肉还连着骨。匀口气再来，才割得下一份。' };
  }
  let want = Math.min(space, allow);
  const m = /(\d+)/.exec(arg || '');
  if (m) want = Math.max(1, Math.min(want, parseInt(m[1], 10)));
  const r = carcass.carve(c.id, want);
  if (!r.ok) return { ok: false, error: r.error };
  player.carveAt = now;   // 额度用掉，重新起算
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, 1 + r.portions * 0.05);
  addFoodToBag(player, 'meat', c.kind === 'mammoth' ? '猛犸肉' : '兽肉', r.portions);
  savePlayer(player);
  const lines = carcass.carveFeedback(c, r.portions, player);
  // 把"还剩多少、背得动多少"讲清楚（只讲处境，不讲数字）
  const left = c.remaining;
  lines.push(left > 0
    ? '背上沉甸甸地压着，你直了直腰——这一头象身上的肉，一个人一趟趟地背，背到入冬也背不完。'
    : '这一具算是清空了，只剩骨架。');
  return { ok: true, action: 'scout', title: '【屠宰】', lines, ...observe(playerId) };
}

// ===== 兽皮副产品：剥皮 / 刮脂 / 剥筋（v0.7.0）=====
// 实现已搬到 server/worldHide.js（world.js 切分 · 第 4 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 本域 11 个函数整段搬走：命令路由仍走 w.flayHideCmd / w.storeToLarderCmd 这些，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
// ⚠️ ensurePileHere 有一个**域外真实调用者**：unloadTravoisCmd 卸拖橇那一行（切开前在 6421 行，
//    行号会漂，别信注释里的数字，认名字）。本刀返回的同名引用接住它 ⇒ 语义不变，
//    它仍是「洞内堆放点懒创建」的**唯一入口**（v0.7.21 定案：系统不主动发仓）。
// 注入安全：BAG_FOOD_CAP / FOOD_LABEL / bagFoodPortions / addFoodToBag / storeAt 都声明在注入点之前；
//          savePlayer / inCave / whichCave / observe 是函数声明（已提升）。
const {
  hasFlakeTool, _takeByproduct, flayHideCmd, scrapeFatCmd, stripSinewCmd,
  c_kindLabel, scavengeCmd, ensurePileHere,
  storeToLarderCmd, takeFromLarderCmd, inspectLarderCmd
} = require('./worldHide')({ state, savePlayer, inCave, whichCave, observe,
                             BAG_FOOD_CAP, FOOD_LABEL, bagFoodPortions, addFoodToBag, storeAt,
                             ensureItemUid });

// ============ 火塘 / 熏沟 / 熏房（v0.6.0）============
// 现代人的思路：火不只是取暖与做熟——**火就是"时间"**。
//   火塘在旁 → 尸首不冻透，割多久都行（把"12 小时到点即废"的硬墙，换成"柴烧多久就多久"的开销）；
//   熏沟/熏房 → 把"存不住"变成"存得住"，把人力瓶颈用"多人同场"摊平。
// 面向玩家的文案**不出现份数 / 人·小时 / 半径 / 剩余燃料**（铁律 1 + 审计结论 A3）。

/** 附近最近的熏制点（熏沟 / 熏房） */
function nearestSmokePoint(player, rangePx = 20) {
  return smoke.nearby(player.x, player.y, rangePx, ['trench', 'house']);
}

/** 生火（工序化）：指令触发后角色开始刮木取火，倒计时结束才真正点燃柴堆。
 *  不是即时改状态——避免现代人"生火很简单、状态随便切"的思维定势。
 *  计时与到点点燃由 tickTasks → completeFireTask 推进（在线/离线都走完）。
 *  @param {number} [woodNeed] 耗柴根数（默认读 config.smoke.fireIgniteWood） */
function startFireCmd(playerId, opts = {}) {
  const player = state.players.get(playerId);
  if (!CONFIG.smokeEnabled()) return { ok: false, error: '眼下这世道，火还点不起来。' };
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再生火。' };
  }
  if (player.fireTask) {
    return { ok: false, error: '你已经拢好柴在生火了，别急——火得慢慢引。' };
  }
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, shell: 0, lime: 0, fiber: 0, clay: 0, mortar: 0 };
  const near = smoke.nearby(player.x, player.y, 12, ['fire']);
  if (near && smoke.isLit(near)) {
    return { ok: false, error: '脚边这堆火还烧着——要它更久，就「添柴」。' };
  }
  const woodNeed = Math.max(1, opts.woodNeed || CONFIG.config.smoke.fireIgniteWood || 1);
  if ((player.materials.wood || 0) < woodNeed) {
    const haveWood = player.materials.wood || 0;
    return { ok: false, error: `怀里柴不够——这堆火引不着（${quant.fuelWord(haveWood)}），再去林子里拾些枯木回来。` };
  }
  player.materials.wood -= woodNeed;
  const dur = CONFIG.config.smoke.fireIgniteMs || 10 * 60 * 1000;
  player.fireTask = {
    startedAt: Date.now(),
    durationMs: dur,
    x: Math.round(player.x), y: Math.round(player.y),
    woodNeed
  };
  savePlayer(player);
  const lines = [
    '你蹲下来，把干枝拢成一堆，刮木取火。',
    '这活儿急不得——得一下一下地蹭出火星，再引着绒草，柴堆才能真正烧起来。',
    '约莫要磨上十来分钟，火才点得起来；这阵子你守在柴堆边，别走远。'
  ];
  return { ok: true, action: 'scout', title: '【生火】', lines, fireTask: player.fireTask, ...observe(playerId) };
}

/** 到点点燃（由 tickTasks 每 5 秒推进；在线/离线都走完） */
function completeFireTask(player, now, events) {
  const ft = player.fireTask;
  if (!ft) return;
  if (now - ft.startedAt < ft.durationMs) return;
  player.fireTask = null;
  // 人必须还守在柴堆边：走开了柴堆就散了，柴白费（火只落在柴堆原址，不追着人到新位置生）
  if (Math.abs(player.x - ft.x) > 12 || Math.abs(player.y - ft.y) > 12) {
    life.recordLifeEvent(player.life, 'event', '【生火】拢起的柴堆散了——人走开太久，火星终究没引着。');
    savePlayer(player);
    return;
  }
  smoke.ignite(player, now);
  // 【S4 §3.7 第 4 条 b】在线把生火工序完整跑完过一次 ⇒ 解锁 `fire`（离线完成不解锁，门在 permit.grant 里）
  permit.grant(player, permit.FIRE);
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, 1.5);
  savePlayer(player);
  const title = '【火引着了】';
  const lines = ['你守着的柴堆终于引着了——火苗先是一跳一跳，随后稳稳烧起来，热浪逼退了夜里的凉意。'];
  // 离线完工：写进育婴日志，回归简报回放（在线则另由 socket 推送）
  life.recordLifeEvent(player.life, 'event', `${title} ${lines.join(' / ')}`);
  if (events) events.push({ player, type: 'log', title, lines, logs: lines, ...observe(player.id) });
}

/** 添柴 [n]：往最近的（火塘 / 熏房灶膛）里添枯木 */
// ===== 火塘运维（添柴 / 查看 / 装熏 / 取熏）+ 拖架（打 / 看 / 装 / 卸 / 松 / 拉）=====
// 实现已搬到 server/worldFireTravois.js（world.js 切分 · 第 5 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 这 12 个函数在 world.js 内零内部调用者，命令路由仍走 w.feedFireCmd / w.unloadTravoisCmd 这些，
// 所以**对外导出面一个字段都没变**，_verify 不受影响。
//
// ⚠️ 本段**没**带走火塘三件套：nearestSmokePoint / startFireCmd / completeFireTask 都有真实内部调用者
//   （分别在熏制指令、生火与托管剧本、tickTasks 里），留在上面；其中 nearestSmokePoint 反向注入给本模块。
// ⚠️ ensurePileHere 也注入进来：unloadTravoisCmd 卸货时是它第二个真实调用者（第一个在 worldHide 的存窖里）。
//   它是「洞内堆放点懒创建」的唯一入口 —— _verify_larder 钉住「全分片只定义一次」。
// 注入安全：MEAT_FOOD / FOOD_LABEL / MEAT_KG_PER_PORTION 等常量与 storeAt / startCraft 都在注入点之前声明；
//          savePlayer / inCave / observe / kgPerPortionOf / bagMeatKg / carveAllowance / addFoodToBag /
//          nearestSmokePoint 是函数声明（已提升）。
const {
  feedFireCmd, inspectFireCmd, loadSmokeCmd, takeSmokeCmd, inspectSmokeCmd,
  craftTravois, inspectTravoisCmd,
  loadTravoisFromCarcassCmd, loadTravoisFromBagCmd, unloadTravoisCmd,
  detachTravoisCmd, attachTravoisCmd
} = require('./worldFireTravois')({ state, savePlayer, inCave, observe,
                                    MEAT_FOOD, FOOD_LABEL, MEAT_KG_PER_PORTION,
                                    kgPerPortionOf, bagMeatKg, carveAllowance, addFoodToBag,
                                    storeAt, startCraft, nearestSmokePoint, ensurePileHere });

// ===== 世界主循环 tickDecay =====
// 实现已搬到 server/worldTick.js（world.js 切分 · 第 8 刀，2026-09-24；纪律见 AGENTS.md §2.1）。
// 它是**单个函数 277 行**——world.js 的胖有一部分是长函数，不是函数多。
// 调用方是 index.js 的调度器（走 world.tickDecay），world.js 内部只有一个引用：导出表 ⇒ 搬走不牵动内部逻辑。
// ⚠️ 热路径：每 60 秒一次。里面那些 try/catch 是故意的（任一支线炸了不能拖垮整个 tick），别合并掉。
// ⚠️ `hostingPolicyFor` 是**托管策略的唯一权威判据**（铁律 6：含 steward 阶梯——
//   有 steward⇒config / 老档⇒config / 引导中⇒protect / 引导完成却没学会⇒harsh）。
//   神经元层必须**按人**问它，⛔ 不许拿 `config.hosting.policy` 这个全局标量代替
//   （那样"引导完成却没学会托付族里"的人会被当成有人代劳，保护网静默落空）。
const { tickDecay } = require('./worldTick')({ state, seasonalShiftAt, spoilOpts, foodRotRaw,
                                            countSpoiledFood, clearSpoiledFood, storeAt,
                                            hostingPolicyFor, tryBuryNearbyCarcass,
                                            tryForageNearby });

module.exports = {
  init,
  state,
  get WORLD_W() { return WORLD_W; },
  get WORLD_H() { return WORLD_H; },
  getShelter: () => state.shelter,
  getShelters: () => state.shelters.filter(s => !s.halfBuilt),
  getHalfBuiltShelters: () => state.shelters.filter(s => s.halfBuilt),
  completeHalfBuiltShelter, drainShelterNotices,
  nearestShelter, inCave, whichCave, shelterDist,
  // 多住所（v4）
  registerHome, resolveHomeTarget, nearestKnownHome, startGoHome, ensureHomesRegistered, bootstrapPlayerMap,
  // 私有地图自动发现 & 引导足迹
  recordDiscovery, recordTutorialStepLocation, homeRelativeDirection,
  enterWorld, leaveWorld, observe, setRole,
  command, confirmEvent, cancelTask,
  tickDecay,
  // L1/L2 完备化：换季突变强度（SEASONAL_SHIFT dendrite 的数据源，供 _verify 直接断言）
  seasonalShiftAt,
  tickTasks, tickCaretaker, tickLife, finalizeDeath, judgeDeath, rebirthRestrictionText, nightPatrol, advanceResources, flushOnlinePlayers,
  describeFoodState,   // E2：导出供 _verify 直接断言状态文案（数字纪律）
  herdGrazePressureAt, // E2：导出供 _verify 直接断言兽群采食压力判定
  BERRY_SEASON_GETTER: () => BERRY_SEASON,
  // Token 生命周期：实体销毁事件总线（onEntityDestroy 订阅 / emitEntityDestroy 触发）
  onEntityDestroy, emitEntityDestroy,
  // 玩家手动命名：族群命名共识（「记名 … 族群」）与输出用名（私人>族群>系统）
  proposeClanName, clanEffectiveName, effectiveNameFor,
  // 沙箱/验证用：内部生态模块实例（与 world 同源同数据目录；勿在生产路径依赖）
  get fauna() { return fauna; },
  // 离线许可（S4 §3.7）：线上无门槛 / 线下需许可。导出是为了 _verify 能直接驱动判定，也让
  //   construction / trap_repair 侧不必各自 require 一遍（它们各自 require permit 也成，无环）。
  permit,
  // 托管策略（config.hosting.policy）的两条离线路径：主循环逐 tick / 重启分段补算
  autoFeedOffline, autoDrinkOffline, settleOfflineLife,
  // 坏食管理（v0.7.21 · food_rot_guard）：导出供 _verify 直接断言喂线 / 清理动作
  foodRotRaw, countSpoiledFood, clearSpoiledFood,
  tryBuryNearbyCarcass,   // C2 托管自动掩埋（dryRun 可先问能不能埋）
  tryForageNearby,        // C3 托管自动转采（dryRun 可先问能不能采）
  // 托管技能化（v0.7.18 · 报告 §5.4）：导出是为了 _verify_steward 能**逐档穷举**保护阶梯，
  //   而不是绕一大圈去猜。判据同"引导 → steward"这条不变量，别在别处再写一份。
  hostingPolicyFor, stewardAllowed, startCaretakerIfAllowed,
  tickTracking: (players) => tracking.tickTracking(players),
  applyTrackingEvent,
  tickConstruction: (players) => construction.tickConstruction(players),
  tickSiteDecay: (players, ctx) => construction.tickSiteDecay(players, ctx),
  applyConstructionEvent: (ev) => construction.applyConstructionEvent(ev),
  tickTrapRepair: (players) => trapRepair.tickRepairs(players),
  trapRepair,
  tickDefenseNight: () => defense.tickNight(Date.now(), {
    shelters: state.shelters,
    players: [...state.players.values()],
    inCave,
    savePlayer: (p) => savePlayer(p)
  }),
  defense,
  tickDeadfall: (players) => trapTrigger.tickDeadfall(players, state.resources),
  tickTrapped: () => {
    // 【QQ-11 收尾·守坑牵制】把在线玩家坐标传给 fauna：坑边有人守着 → 象群救援×0.1，
    //   否则单人围困必败（愤怒期 6h 刺杀≈0 命中，救援 2h 成功）。玩家离场后照旧全力救援。
    const guards = [];
    for (const p of state.players.values()) {
      if (p.online && typeof p.x === 'number' && typeof p.y === 'number') guards.push({ x: p.x, y: p.y });
    }
    return fauna.tickTrapped(Date.now(), guards);
  },
  tickHuntRest,
  HUNT_ROLES,
  checkHerdPitCollisions,
  // 拖架（搬运工具）：世界实体层 + 拖运状态（供 _verify 驱动）+ commands 模块委托入口
  transport, haulerState, craftTravois,
  // 火塘 / 熏沟 / 熏房：世界实体层 + 熏制推进（供 _verify 驱动）+ commands 模块委托入口
  smoke, startFire: startFireCmd, feedFireCmd, loadSmokeCmd, takeSmokeCmd, kgPerPortionOf,
  // transport group handlers（供 commands/transport.js lazy require 委托）
  inspectTravoisCmd, loadTravoisFromCarcassCmd, loadTravoisFromBagCmd, unloadTravoisCmd, detachTravoisCmd, attachTravoisCmd,
  // hunt group handlers（供 commands/hunt.js lazy require 委托）
  releaseBoulderCmd, huntRoleCmd, teamCmd, nextStepCmd, shoutCmd, confrontHerdCmd, checkPitCmd, spearKillCmd, throwSpearCmd,
  huntBullCmd, huntModeFlavor,
  inspectCarcassCmd, butcherCmd, flayHideCmd, scrapeFatCmd, stripSinewCmd, scavengeCmd,
  // S5 狩猎侧（离合项）：搬运石球 / 战利品分配 + 托管 tick
  dumpBallsCmd, takeBallsCmd, viewBallsCmd, allocCmd, viewAllocCmd,
  tickBallHaul: (players) => haul.haulTick(players), tickAllocate, haul,
  CHARGE_CHOICE,
  // craft group handlers（供 commands/craft.js lazy require 委托）
  harvest, fishAt, searchBush, twistRope, startCraft, craftStoneAxe, craftStoneSpear, craftDriedMeat, craftAirDry,
  CRAFTS,   // 工序表（学习系统 learn.js 用来解析工序名 / 查"现场备料"）
  dispatchManualCraft, eatFromBag, startCraftFromHosting,
  gatherMaterial, filterWater,
  pickShell, cutFiber, pickClay, grindLime, mixMortar,
  detailCardCmd, landmarkListCmd,
  researchCmd, teachSkillCmd,
  chronicleVideoPromptCmd,
  // —— G1 plaster 增强施工（docs/12）——
  plasterCmd, tickPlaster, plasterGradeLabel,
  // scout group handlers（供 commands/scout.js lazy require 委托）
  scoutSurvey, scoutTrack, scoutTrail, scoutWind, scoutStealth, scoutLook, scoutWater, scoutEcology,
  recordNearby, drink, drinkWater,
  // ⚠️ 2026-09-26 QQ-4：导出 `postureLines` 是为了让验证器能对"玩家到底看得到什么"做端到端断言。
  //   QQ-4 的验收标准之一是"四类场景各有双档文本"，若只验 fauna.describeInvasion 是否返回文本，
  //   接线被人删掉也照样绿——这正是本项目最贵的缺陷类（写了没接线）。所以这里宁可多露一个
  //   纯呈现函数（无副作用、不改状态），也要把那道口子堵上。
  postureLines,
  // larder group handlers（供 commands/larder.js lazy require 委托）
  //   `storeAt` 一并导出：验证器要断言"人站在洞口也够得着洞里那摊"（旧版 20px 半径的坑）
  storeToLarderCmd, takeFromLarderCmd, inspectLarderCmd, storeAt,
  // hosting group handlers（供 commands/hosting.js lazy require 委托）
  listHostingTasks, todayLog, stopCurrentWork,
  // 【这一趟 · 交代】主动歇下 + 「报告」回看（v0.7.19）。
  //   导出是为了 `_verify_report.js` 能直接穷举"歇下 → 交代 → 回看 → 离线门禁"这条链，
  //   而不是去绕 socket 层。`describeRunningWork` 一并导出，好逐档验"留下/撂下"的分档。
  stewardLeave, sessionReportFor, advanceReportGate, describeRunningWork,
  // 族中长者（v0.7.19）：教学入口 + 名目表 + 实体（`elder` 一并导出，好让验证器直接断言
  //   "他不在 state.players 里""位置随主洞现算"这类布景性质）
  askElder, elderTeachables, elder,
  // state/inventory group handlers（供 commands/state.js lazy require 委托）
  viewLifeStatus, markResource, queryCraftProgress, querySceneEnv, queryHideStatus, listCraftCommands,
  viewInventory, listDeceasedCmd, conflictCmd,
  // conflict group handlers（供 commands/conflict.js lazy require 委托）
  throwStoneCmd, intimidateCmd, sabotageTrapCmd,
  // medical group handlers（供 commands/medical.js lazy require 委托）
  examineWoundCmd, bandageWoundCmd, applyFatCmd,
  // repair group handlers（供 commands/repair.js lazy require 委托）
  inspectToolCmd, repairSpearCmd, regrindEdgeCmd,
  // trap 模块（供 commands/trap.js 直接调用）
  traps, trapTrigger, construction, tracking,
  bagMeatKg, meatSpace,
  ambientHere, spoilOpts,
  appendLog, readLogFile,
  // 帮助菜单（下发给客户端的同一份，导出供 _verify_contract 做"声明的指令是否真接线"防线）
  get HELP_MENU() { return HELP_MENU; },
  get HELP_TEXT() { return HELP_TEXT; },
  describeFoodState, addFoodToBag,
  saveResources, savePlayer, saveCompletedShelters,
  SEED_PLAYER_ID: SEED_PLAYER.id,
  // AI 侦察图层（Phase 1，契约 docs/53-ai-phase0-契约1）：只读投影，三层隔离。
  //   scoutView(pid, { acceptSchema }) → 侦察 JSON | { ok:false, error:'schema_mismatch', current }
  scoutView: (pid, vopts) => {
    const player = state.players.get(pid);
    if (!player) return { ok: false, error: 'no_such_player' };
    return require('./scout-view').buildScout(
      { player, players: [...state.players.values()], regionName, now: Date.now() }, vopts || {});
  },
  // AI 托管宿主（Phase 3，契约 docs/53-ai-phase0-契约3）：
  //   ⛔ 默认 enabled=false，不调用任何外部 API；Phase 4 上线时 world.aiHost.enable({...}) 再开。
  get aiHost() {
    if (!_aiHost) _aiHost = require('./ai-host').createAiHost();
    return _aiHost;
  },
  // 历法模块（L1 数据层，docs/02-时代规则/历法-19年置闰与十字架刻度几何）：常数+双时钟只读查询。
  get calendar() { return require('./calendar'); }
};
