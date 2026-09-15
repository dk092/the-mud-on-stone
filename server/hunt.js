// hunt.js - 围猎对局状态机 + 结构化事件日志 + 四阶段复盘构建
//
// 对局阶段（room.hunt.phase）：
//   idle       —— 未开始
//   scouting   —— 侦查阶段：探查猛犸象群足迹（tracksFound >= 2 自动推进）
//   preparing  —— 筹备阶段：布设陷阱（armed >= 1）+ 灌木伪装（camouflage >= 1）
//   confronting—— 博弈阶段：惊扰兽群（startle 3 次，herd: calm→alert→panic→split）
//   finale     —— 收官阶段：校验成功条件，结算
//   ended      —— 已结算（result: success | failed），房间锁定
//
// 设计要点：
//   - 兽群 herd 与足迹 tracks 为对局开始时动态生成（不入全局 map.json）
//   - 所有关键行为写入 room.eventLog（结构化剧情节点），供复盘/史记/漫画使用
//   - 惊扰成功率受玩家生存状态轻度影响（debuff，失手可重试，不致败）
//   - 本模块不做 Socket/HTTP，只操作 game.js 提供的 RoomState

const life = require('./life');  // 生存状态：惊扰 debuff + 成功狩猎充饥

// ============ 常量 ============
const ROLES = ['scout', 'crafter', 'spearer', 'leader', 'member'];
const ROLE_NAMES = {
  scout: '追踪者',
  crafter: '工匠',
  spearer: '矛手',
  leader: '首领',
  member: '族人'
};

const TRACKS_REQUIRED = 2;    // 侦查阶段所需足迹数
const TRAPS_REQUIRED = 1;     // 筹备阶段所需已布设陷阱数
const CAMOUFLAGE_REQUIRED = 1;// 筹备阶段所需伪装次数
const HERD_SIZE = 5;          // 象群规模（头）
const EVENT_LOG_CAP = 200;    // 单局结构化事件上限

// 兽群状态机：惊扰次数映射（扩展至 7 态，支持象群情绪升级后更多惊扰次数）
// 平静期 3 次分割用前 4 态；警觉 4 次、反抗 5 次、逃逸 6 次依次往后取
const HERD_STATES = ['calm', 'alert', 'nervous', 'panic', 'agitated', 'frantic', 'split'];

// 生态模块：象群情绪决定惊扰分割阈值（全局动态）
let _ecology = null;
function getStartleThreshold() {
  if (_ecology) return _ecology.getStartleThreshold();
  // 兜底：未注入生态模块时默认 3 次
  return 3;
}

// 生成足迹元素 id（对局临时元素）
function genTrackId() {
  return 'track_' + Math.random().toString(36).slice(2, 8);
}

// ============ 事件日志 ============
// 记录一条结构化剧情节点
// type 示例：phase/scout/trap/camouflage/startle/herd/settle/info
function recordEvent(room, { type, actor, actorKind, role, detail }) {
  if (!room.eventLog) room.eventLog = [];
  room.eventLog.push({
    ts: Date.now(),
    phase: room.hunt ? room.hunt.phase : 'idle',
    type,
    actor: actor || null,
    actorKind: actorKind || 'human',
    role: role || null,
    detail: detail || {}
  });
  if (room.eventLog.length > EVENT_LOG_CAP) room.eventLog.shift();
}

// ============ 对局初始化 ============
/**
 * 开始一场围猎远征
 * @param {object} room RoomState
 * @returns {{ok:boolean, error?:string, hunt?:object}}
 */
function startHunt(room) {
  if (!room) return { ok: false, error: 'room_not_found' };
  if (room.hunt && (room.hunt.phase === 'ended')) {
    return { ok: false, error: 'hunt_already_ended' };
  }
  if (room.hunt && room.hunt.phase !== 'idle') {
    return { ok: false, error: 'hunt_already_started' };
  }
  const now = Date.now();

  // 兽群初始位置：北境区域随机（y 60-140），略偏东
  const herd = {
    x: 560 + Math.floor(Math.random() * 120),
    y: 60 + Math.floor(Math.random() * 70),
    state: 'calm',
    size: HERD_SIZE,
    startleCount: 0
  };

  // 动态生成 3 个足迹探查点（terrain/track），散布在荒原中北部
  const tracks = [];
  for (let i = 0; i < 3; i++) {
    const t = {
      id: genTrackId(),
      type: 'terrain',
      subtype: 'track',
      name: '猛犸足迹',
      desc: '冻土上巨大的圆足印，边缘尚新，象群经过不久。',
      x: 0, y: 0,
      trackFound: false
    };
    // 足迹沿兽群南迁方向分布（越靠近兽群越新）
    if (i === 0) { t.x = 180; t.y = 300; }
    else if (i === 1) { t.x = 320; t.y = 230; }
    else { t.x = 470; t.y = 150; }
    room.elements.set(t.id, t);
    tracks.push(t.id);
  }

  room.hunt = {
    phase: 'scouting',
    startedAt: now,
    endedAt: null,
    result: null,
    herd,
    trackIds: tracks,
    tracksFound: 0,
    camouflage: 0,
    startleCount: 0,
    expeditionNo: null  // 结算成功后由 chronicle 模块回填
  };
  room.eventLog = [];
  recordEvent(room, {
    type: 'phase',
    detail: { phase: 'scouting', herdSize: herd.size, herdX: herd.x, herdY: herd.y },
    actor: null
  });
  return { ok: true, hunt: room.hunt };
}

// ============ 行为记录（由 index.js 在 interact 后调用钩子） ============
/**
 * interact 后钩子：根据元素 subtype 与当前阶段记录进度
 * @returns {{advanced?:boolean, matched?:boolean, progress?:object}}
 */
function noteInteraction(room, { actorName, actorKind, role, subtype, elementId }) {
  if (!room.hunt || room.hunt.phase === 'idle' || room.hunt.phase === 'ended') {
    return { matched: false };
  }
  const hunt = room.hunt;

  // 侦查阶段：探查足迹
  if (subtype === 'track' && hunt.phase === 'scouting') {
    const el = room.elements.get(elementId);
    if (el && !el.trackFound) {
      el.trackFound = true;
      el.name = '猛犸足迹（已探查）';
      hunt.tracksFound += 1;
      recordEvent(room, {
        type: 'scout',
        actor: actorName, actorKind, role,
        detail: { elementId, tracksFound: hunt.tracksFound, x: el.x, y: el.y }
      });
      const advanced = maybeAdvance(room);
      return { matched: true, advanced, progress: progressSnapshot(hunt) };
    }
  }

  // 筹备阶段：陷阱布设（armed）——在 trap 状态变化时由 noteTrapArmed 单独记录
  // 筹备阶段：灌木丛伪装
  if (subtype === 'bush' && hunt.phase === 'preparing') {
    hunt.camouflage += 1;
    recordEvent(room, {
      type: 'camouflage',
      actor: actorName, actorKind, role,
      detail: { elementId, camouflage: hunt.camouflage }
    });
    const advanced = maybeAdvance(room);
    return { matched: true, advanced, progress: progressSnapshot(hunt) };
  }

  return { matched: false };
}

// 陷阱布设钩子（player:interact / bot interact 后，若元素是 trap 且新 state=armed 时调用）
function noteTrapArmed(room, { actorName, actorKind, role, elementId, x, y }) {
  if (!room.hunt) return { matched: false };
  const hunt = room.hunt;
  if (hunt.phase !== 'preparing') return { matched: false };
  recordEvent(room, {
    type: 'trap',
    actor: actorName, actorKind, role,
    detail: { elementId, action: 'armed', x, y }
  });
  const advanced = maybeAdvance(room);
  return { matched: true, advanced, progress: progressSnapshot(hunt) };
}

// ============ 阶段自动推进 ============
function countArmedTraps(room) {
  let n = 0;
  for (const el of room.elements.values()) {
    if (el.type === 'trap' && el.state === 'armed') n++;
  }
  return n;
}

function maybeAdvance(room) {
  const hunt = room.hunt;
  // scouting → preparing
  if (hunt.phase === 'scouting' && hunt.tracksFound >= TRACKS_REQUIRED) {
    hunt.phase = 'preparing';
    recordEvent(room, {
      type: 'phase', actor: null,
      detail: { phase: 'preparing', reason: 'tracks_confirmed' }
    });
    return true;
  }
  // preparing → confronting
  if (hunt.phase === 'preparing'
      && countArmedTraps(room) >= TRAPS_REQUIRED
      && hunt.camouflage >= CAMOUFLAGE_REQUIRED) {
    hunt.phase = 'confronting';
    recordEvent(room, {
      type: 'phase', actor: null,
      detail: { phase: 'confronting', reason: 'ambush_ready' }
    });
    return true;
  }
  return false;
}

// ============ 惊扰兽群 ============
/**
 * 惊扰兽群（博弈阶段）
 * 要求：actor 位于兽群 INTERACT_RANGE 内；每次惊扰推进 herd 状态
 * calm→alert→panic→split；split 后进入 finale 并自动结算
 */
const STARTLE_RANGE = 90;  // 惊扰有效距离（兽群比普通元素大，放宽）
function startleHerd(room, { actorId, actorName, actorKind, role }) {
  if (!room.hunt) return { ok: false, error: 'hunt_not_started' };
  const hunt = room.hunt;
  if (hunt.phase !== 'confronting') {
    return { ok: false, error: 'wrong_phase', phase: hunt.phase };
  }
  // 定位 actor 位置（真人或 bot）
  let actor = room.players.get(actorId) || room.bots.get(actorId);
  if (!actor) return { ok: false, error: 'actor_not_found' };
  const dx = actor.x - hunt.herd.x;
  const dy = actor.y - hunt.herd.y;
  const dist = Math.floor(Math.sqrt(dx * dx + dy * dy));
  if (dist > STARTLE_RANGE) {
    return { ok: false, error: 'too_far_from_herd', distance: dist, range: STARTLE_RANGE };
  }

  // 生存状态轻度 debuff：饥饿/口渴/疲劳/低温可能导致惊扰失手
  // 失手不推进兽群状态、不消耗惊扰次数，玩家可重试（只影响效率，不致败）
  if (actor.life) life.addFatigue(actor.life, life.FATIGUE_STARTLE_COST);
  if (actor.life && life.isStartleFumble(actor.life)) {
    recordEvent(room, {
      type: 'startle',
      actor: actorName, actorKind, role,
      detail: { count: hunt.startleCount, herdState: hunt.herd.state, distance: dist, fumbled: true }
    });
    return {
      ok: true,
      fumbled: true,
      herdState: hunt.herd.state,
      herd: { ...hunt.herd },
      startleCount: hunt.startleCount,
      phase: hunt.phase,
      settled: null
    };
  }

  hunt.startleCount += 1;
  // 状态映射：惊扰次数 → 兽群状态；阈值由全局象群情绪动态决定
  // 平静期 3 次分割，警觉 4 次，反抗 5 次，逃逸 6 次
  const threshold = getStartleThreshold();
  const idx = Math.min(hunt.startleCount, threshold);
  hunt.herd.state = HERD_STATES[idx];
  recordEvent(room, {
    type: 'startle',
    actor: actorName, actorKind, role,
    detail: {
      count: hunt.startleCount,
      herdState: hunt.herd.state,
      distance: dist
    }
  });

  // 兽群被惊扰时向陷阱带（南方）小幅移动（18px，保证玩家步行可跟随、不脱离惊扰范围）
  hunt.herd.y = Math.min(360, hunt.herd.y + 18);
  hunt.herd.x += Math.floor((Math.random() - 0.5) * 24);

  let settled = null;
  if (hunt.herd.state === 'split') {
    recordEvent(room, {
      type: 'herd', actor: null,
      detail: { state: 'split', size: hunt.herd.size }
    });
    hunt.phase = 'finale';
    // 自动结算：成功条件已在阶段推进中保证（陷阱就位 + 伪装 + 侦查）
    settled = settleHunt(room, { result: 'success', forcedBy: 'auto' });
  }
  return {
    ok: true,
    fumbled: false,
    herdState: hunt.herd.state,
    herd: { ...hunt.herd },
    startleCount: hunt.startleCount,
    phase: hunt.phase,
    settled
  };
}

// ============ 结算 ============
/**
 * 结算对局
 * @param {object} room
 * @param {{result:'success'|'failed', reason?:string, forcedBy?:string}} param1
 */
function settleHunt(room, { result, reason, forcedBy } = {}) {
  if (!room.hunt) return { ok: false, error: 'hunt_not_started' };
  const hunt = room.hunt;
  if (hunt.phase === 'ended') return { ok: false, error: 'hunt_already_ended' };

  // 成功终局校验（防止手动伪造成功）
  if (result === 'success') {
    const armed = countArmedTraps(room);
    const spearers = countActorsByRole(room, 'spearer');
    const checks = {
      tracksFound: hunt.tracksFound >= TRACKS_REQUIRED,
      trapsArmed: armed >= TRAPS_REQUIRED,
      camouflage: hunt.camouflage >= CAMOUFLAGE_REQUIRED,
      herdSplit: hunt.herd.state === 'split'
    };
    const allPass = Object.values(checks).every(Boolean);
    if (!allPass && forcedBy !== 'auto') {
      return { ok: false, error: 'success_conditions_not_met', checks };
    }
    // auto 路径：split 时陷阱/伪装/侦查必然已满足
    // 触发距兽群最近的 armed 陷阱（地形陷阱收网）
    triggerNearestTrap(room);
    // 狩猎成功：全队分食猛犸鲜肉，大幅补充饱腹度（真实生存逻辑）
    for (const p of room.players.values()) {
      if (p.life) life.feed(p.life, life.FEED_ON_HUNT_SUCCESS);
    }
  }

  hunt.phase = 'ended';
  hunt.result = result === 'success' ? 'success' : 'failed';
  hunt.endedAt = Date.now();
  hunt.failReason = (result !== 'success') ? (reason || 'manual_abort') : null;

  recordEvent(room, {
    type: 'settle', actor: null,
    detail: {
      result: hunt.result,
      reason: hunt.failReason,
      durationMs: hunt.endedAt - hunt.startedAt
    }
  });
  return {
    ok: true,
    result: hunt.result,
    durationMs: hunt.endedAt - hunt.startedAt,
    replay: buildReplay(room)
  };
}

// 触发距兽群最近的 armed 陷阱（收官收网）
function triggerNearestTrap(room) {
  const hunt = room.hunt;
  let nearest = null;
  let nd = Infinity;
  for (const el of room.elements.values()) {
    if (el.type !== 'trap' || el.state !== 'armed') continue;
    const d = Math.abs(el.x - hunt.herd.x) + Math.abs(el.y - hunt.herd.y);
    if (d < nd) { nd = d; nearest = el; }
  }
  if (nearest) {
    nearest.state = 'triggered';
    recordEvent(room, {
      type: 'trap', actor: null,
      detail: { elementId: nearest.id, action: 'triggered', x: nearest.x, y: nearest.y }
    });
  }
}

function countActorsByRole(room, role) {
  let n = 0;
  for (const p of room.players.values()) if (p.role === role) n++;
  for (const b of room.bots.values()) if (b.role === role) n++;
  return n;
}

// ============ 进度快照（供前端 HUD） ============
function progressSnapshot(hunt) {
  return {
    phase: hunt.phase,
    tracksFound: hunt.tracksFound,
    tracksRequired: TRACKS_REQUIRED,
    trapsArmed: 0, // 由调用方补（需要 room）
    camouflage: hunt.camouflage,
    startleCount: hunt.startleCount,
    herdState: hunt.herd.state,
    result: hunt.result
  };
}

// 对外的 hunt 快照（含陷阱计数），供 serializeRoom 使用
function huntSnapshot(room) {
  if (!room.hunt) return null;
  const h = room.hunt;
  return {
    phase: h.phase,
    startedAt: h.startedAt,
    endedAt: h.endedAt,
    result: h.result,
    failReason: h.failReason || null,
    expeditionNo: h.expeditionNo,
    herd: { ...h.herd },
    tracksFound: h.tracksFound,
    tracksRequired: TRACKS_REQUIRED,
    trapsRequired: TRAPS_REQUIRED,
    camouflageRequired: CAMOUFLAGE_REQUIRED,
    trapsArmed: room ? countArmedTraps(room) : 0,
    camouflage: h.camouflage,
    startleCount: h.startleCount,
    startleToSplit: getStartleThreshold(),
    startleRange: STARTLE_RANGE,
    // 全局象群情绪（影响惊扰阈值）
    herdMood: _ecology ? _ecology.getMood() : 'calm',
    herdMoodName: _ecology ? _ecology.MOOD_NAMES[_ecology.getMood()] : '平静'
  };
}

// ============ 四阶段复盘构建 ============
// 从 room.eventLog + hunt 状态梳理结构化剧情素材
function buildReplay(room) {
  if (!room.hunt) return null;
  const h = room.hunt;
  const members = [
    ...[...room.players.values()].map(p => ({
      name: p.name, kind: 'human', role: p.role || 'member', roleName: ROLE_NAMES[p.role] || '族人'
    })),
    ...[...room.bots.values()].map(b => ({
      name: b.name, kind: 'bot', role: b.role || 'npc', roleName: ROLE_NAMES[b.role] || b.role
    }))
  ];

  // 按阶段分组事件
  const stageEvents = { scouting: [], preparing: [], confronting: [], finale: [] };
  for (const ev of (room.eventLog || [])) {
    if (stageEvents[ev.phase]) stageEvents[ev.phase].push(ev);
  }

  // 提取每阶段的人类可读摘要（中英标题由 ai 模块生成，这里给结构化素材）
  const stages = {
    scout: {
      key: 'scouting',
      events: stageEvents.scouting,
      tracksFound: h.tracksFound,
      actors: uniqueActors(stageEvents.scouting)
    },
    prepare: {
      key: 'preparing',
      events: stageEvents.preparing,
      trapsArmed: countArmedTraps(room),
      camouflage: h.camouflage,
      actors: uniqueActors(stageEvents.preparing)
    },
    confront: {
      key: 'confronting',
      events: stageEvents.confronting,
      startleCount: h.startleCount,
      herdPath: extractHerdPath(room.eventLog),
      actors: uniqueActors(stageEvents.confronting)
    },
    finale: {
      key: 'finale',
      events: stageEvents.finale.concat(
        (room.eventLog || []).filter(e => e.type === 'settle' || e.type === 'trap' && e.detail.action === 'triggered')
      ),
      result: h.result,
      actors: members
    }
  };

  // 核心亮点（供史记与漫画突出）
  const highlights = [];
  if (h.tracksFound >= TRACKS_REQUIRED) highlights.push('循三迁足迹锁定兽群动向');
  if (countArmedTraps(room) >= 1 || stageEvents.preparing.some(e => e.type === 'trap')) {
    highlights.push('冻土之上完成陷阱布设与伪装');
  }
  if (h.herd.state === 'split') highlights.push('三度惊扰，象群慌乱被分割');
  const spearerNames = members.filter(m => m.role === 'spearer').map(m => m.name);
  if (spearerNames.length) highlights.push(`矛手 ${spearerNames.join('、')} 临阵收网`);

  return {
    huntId: 'hunt_' + (h.startedAt).toString(36),
    roomId: room.roomId,
    startedAt: h.startedAt,
    endedAt: h.endedAt,
    durationSec: h.endedAt ? Math.round((h.endedAt - h.startedAt) / 1000) : null,
    result: h.result,
    failReason: h.failReason,
    memberCount: members.length,
    members,
    herd: { size: h.herd.size, finalState: h.herd.state, x: h.herd.x, y: h.herd.y },
    stages,
    highlights,
    // 原始事件日志（供需要时回溯）
    eventLog: (room.eventLog || []).slice()
  };
}

function uniqueActors(events) {
  const set = new Set();
  for (const e of events) {
    if (e.actor) set.add(e.actor);
  }
  return [...set];
}

function extractHerdPath(eventLog) {
  // 预留：未来兽群逐帧位置；当前用惊扰事件顺序近似
  const path = [];
  for (const e of eventLog || []) {
    if (e.type === 'startle') path.push({ ts: e.ts, state: e.detail.herdState });
  }
  return path;
}

module.exports = {
  ROLES,
  ROLE_NAMES,
  TRACKS_REQUIRED,
  TRAPS_REQUIRED,
  CAMOUFLAGE_REQUIRED,
  STARTLE_RANGE,
  /**
   * 注入全局生态模块（由 index.js 在启动时调用）
   * 使 hunt.js 能读取象群情绪决定惊扰阈值
   */
  setEcology(eco) { _ecology = eco; },
  getStartleThreshold,
  startHunt,
  noteInteraction,
  noteTrapArmed,
  startleHerd,
  settleHunt,
  recordEvent,
  huntSnapshot,
  buildReplay,
  countArmedTraps
};
