// world.js - 全局共享世界（无房间）
// 所有玩家共享同一片荒原：资源（含食物生命周期）、兽群（位置/迁徙全局共享）、全局生态
// 玩家以文字指令行动；具象信息全部文本化，玩家主动"记录"才永久写入个人经验地图
// 玩家下线 ≠ 角色下线：角色留在世界中由 caretaker 托管（归洞/补给/休息，1:1 真实时间）
// 持久化：.data/world/resources.json（全局资源）+ .data/world/players/<id>.json（角色）

const fs = require('fs');
const path = require('path');
const life = require('./life');
const explore = require('./explore');
const fauna = require('./fauna');
const caretaker = require('./caretaker');

// ============ 常量 ============
const CANVAS_W = 800;
const CANVAS_H = 496;
const CAVE_AREA = { x: 330, y: 340, width: 130, height: 150 };
const WORLD_DIR = path.join(__dirname, '.data', 'world');
const PLAYERS_DIR = path.join(WORLD_DIR, 'players');
const RES_FILE = path.join(WORLD_DIR, 'resources.json');

// 食物生命周期（1:1 真实时间；可用 WORLD_TIME_SCALE 加速用于测试）
const TIME_SCALE = parseFloat(process.env.WORLD_TIME_SCALE || '1');
const BERRY_GROW_MS    = 7 * 24 * 3600 * 1000;   // 生长期 7 天（青果→成熟）
const BERRY_RIPE_WIN_MS = 48 * 3600 * 1000;      // 成熟窗口 48 小时（内被啃食/腐烂）
const BERRY_RECOVER_MS = 3 * 24 * 3600 * 1000;   // 耗竭后 3 天重新结果
const HARE_EATEN_RATE = 0.55;                    // 成熟后被野兔啃食概率（否则腐烂）

// 参与生命周期的食物类型（后续可扩展：块根、野果等）
const FOOD_TYPES = new Set(['berry']);

// 资源中文名
const RESOURCE_NAMES = {
  spring: '泉眼', berry: '浆果丛', flint: '燧石矿脉',
  wood: '枯木堆', bush: '灌木丛', rock: '岩石', pit: '凹地', cave: '岩洞'
};

// ============ 世界状态 ============
const state = {
  regions: [],
  resources: [],   // 全局共享资源点（含生命周期）
  players: new Map()  // 在线玩家 playerId -> player
};

// ============ 地图加载 ============
function loadMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'map.json'), 'utf8'));
    const regionLayer = raw.layers.find(l => l.name === 'regions');
    const elemLayer = raw.layers.find(l => l.name === 'elements');
    const propsOf = (o) => {
      const p = {};
      for (const it of (o.properties || [])) p[it.name] = it.value;
      return p;
    };
    state.regions = (regionLayer?.objects || []).map(o => {
      const p = propsOf(o);
      return { id: o.id, name: o.name, type: o.type, x: o.x, y: o.y, width: o.width, height: o.height, color: p.color, tag: p.tag };
    });
    state.resources = (elemLayer?.objects || []).map(o => {
      const p = propsOf(o);
      const res = {
        id: 'res_' + o.id,
        mapId: o.id,
        subtype: o.type,
        type: p.element_type || 'terrain',
        name: o.name,
        x: o.x, y: o.y,
        stock: Number(p.stock) || 0,
        maxStock: Number(p.max_stock) || 0
      };
      if (FOOD_TYPES.has(res.subtype)) {
        // 食物：初始随机进入生命周期（多数处于生长期，少数成熟）
        const ripeAt = Math.random() < 0.25
          ? Date.now() + Math.floor(Math.random() * BERRY_RIPE_WIN_MS * TIME_SCALE)
          : Date.now() + Math.floor((1 + Math.random() * 6) * 24 * 3600 * 1000 * TIME_SCALE);
        res.lifeCycle = { state: 'growing', since: Date.now(), nextAt: ripeAt };
      }
      if (res.type === 'trap') res.trapState = p.state || 'idle';
      return res;
    });
    console.log(`[world] 地图加载：${state.resources.length} 个资源点，${state.regions.length} 个区域`);
  } catch (e) {
    console.error('[world] 地图加载失败：', e.message);
  }
}

// ============ 持久化 ============
function ensureDirs() {
  fs.mkdirSync(PLAYERS_DIR, { recursive: true });
}

function saveResources() {
  ensureDirs();
  fs.writeFileSync(RES_FILE, JSON.stringify({ savedAt: Date.now(), resources: state.resources }, null, 2));
}

function restoreResources() {
  if (!fs.existsSync(RES_FILE)) {
    saveResources();
    return;
  }
  try {
    const data = JSON.parse(fs.readFileSync(RES_FILE, 'utf8'));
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
    x: player.x, y: player.y,
    life: player.life, marks: player.marks,
    task: player.task || null,
    online: !!player.online,
    offlineSince: player.offlineSince || null,
    offlineSnapshot: player.offlineSnapshot || null,
    caretaker: player.caretaker || null,
    pendingNotices: player.pendingNotices || [],
    createdAt: player.createdAt, lastSeen: Date.now()
  };
  fs.writeFileSync(playerFile(player.id), JSON.stringify(data, null, 2));
}

function loadPlayer(id) {
  const f = playerFile(id);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

// ============ 食物生命周期 ============
// growing（青果）→ ripe（成熟可采）→ eaten（野兔啃食）/ rotten（腐烂）/ depleted（采尽）→ growing
function describeFoodState(res) {
  const s = res.lifeCycle?.state;
  switch (s) {
    case 'growing':  return { state: 'growing', label: '青果缀枝，尚不可食', canHarvest: false };
    case 'ripe':     return { state: 'ripe', label: `果实饱满，约 ${res.stock} 份可采`, canHarvest: true };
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

function transitionResource(res, now) {
  const sc = TIME_SCALE;
  const lc = res.lifeCycle;
  switch (lc.state) {
    case 'growing':
      lc.state = 'ripe';
      lc.since = now;
      lc.nextAt = now + BERRY_RIPE_WIN_MS * sc;
      res.stock = res.maxStock || 5;
      break;
    case 'ripe':
      // 成熟窗口结束：被野兔啃食或自然腐烂
      if (Math.random() < HARE_EATEN_RATE) {
        lc.state = 'eaten';
      } else {
        lc.state = 'rotten';
      }
      lc.since = now;
      lc.nextAt = now + BERRY_RECOVER_MS * sc;
      res.stock = 0;
      break;
    case 'eaten':
    case 'rotten':
    case 'depleted':
      lc.state = 'growing';
      lc.since = now;
      lc.nextAt = now + BERRY_GROW_MS * sc;
      res.stock = 0;
      break;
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
function enterWorld(socket, { playerId, name, role } = {}) {
  // 1) 世界中已有该角色：在线重连（顶替旧连接）或离线托管中（回归）
  if (playerId && state.players.has(playerId)) {
    const exist = state.players.get(playerId);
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
    exist.online = true;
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
    const briefing = life.generateBriefing(exist.life, {
      offlineMs, name: exist.name, before: exist.offlineSnapshot || null
    });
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
    // 兜底回归：按存档重建并一次性补算离线代谢
    const offlineMs = Date.now() - (saved.lastSeen || Date.now());
    life.tickLife(saved.life, offlineMs);
    player = {
      ...saved,
      online: true,
      socket,
      marks: saved.marks || { confirmed: [], suspected: [], path: [] },
      pendingConfirm: null,
      task: null,
      caretaker: null,
      offlineSince: null,
      offlineSnapshot: null,
      pendingNotices: []
    };
    state.players.set(player.id, player);
  } else {
    // 新角色：独立从其他部落出来探索，随机落在野外
    isNew = true;
    const spawn = explore.randomSpawnPosition(CANVAS_W, CANVAS_H, CAVE_AREA);
    const finalName = globalDedupeName((name || '无名族人').trim().slice(0, 20));
    player = {
      id: generatePlayerId(),
      name: finalName,
      role: ['scout', 'crafter', 'spearer', 'leader', 'member'].includes(role) ? role : 'member',
      x: spawn.x, y: spawn.y,
      life: life.createLifeState(),
      marks: { confirmed: [], suspected: [], path: [] },
      pendingConfirm: null,
      task: null,
      caretaker: null,
      offlineSince: null,
      offlineSnapshot: null,
      pendingNotices: [],
      online: true,
      createdAt: Date.now(),
      lastSeen: Date.now(),
      socket
    };
    player.life.inShelter = false;
    state.players.set(player.id, player);
    savePlayer(player);
  }

  const obs = observe(player.id);
  const briefing = life.generateBriefing(player.life, {
    offlineMs: isNew ? 0 : Date.now() - (saved?.lastSeen || Date.now()),
    isNewMember: isNew,
    name: player.name
  });
  return {
    ok: true, isNew, player: publicPlayer(player),
    report: { ...obs.report, life: obs.life, marks: obs.marks },
    notices, briefing
  };
}

/**
 * 玩家下线（角色不下线）：留在世界由托管接管（归洞/补给/休息）
 */
function leaveWorld(playerId) {
  const player = state.players.get(playerId);
  if (!player || !player.online) return null;
  player.online = false;
  player.socket = null;
  player.pendingConfirm = null;
  player.lastSeen = Date.now();
  player.offlineSince = Date.now();
  player.offlineSnapshot = life.snapshot(player.life);
  caretaker.start(player);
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
    x: Math.round(p.x), y: Math.round(p.y),
    life: life.describeLife(p.life),
    marks: p.marks
  };
}

// ============ 观察报告 ============
/**
 * 观察当前位置可视范围（双层报告 + 食物周期 + 其他玩家踪迹）
 */
function observe(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { report: { tactical: [], survival: [] } };

  // 复用 explore 的基础报告（资源方位/地形/技巧）
  const report = explore.generateVisibleReport(player.x, player.y, state.resources, state.regions);

  // 追加：食物生命周期状态
  const rangePx = explore.VISIBLE_RANGE_M / explore.PX_PER_METER * 2;
  for (const res of state.resources) {
    if (!FOOD_TYPES.has(res.subtype)) continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx) {
      const info = describeFoodState(res);
      if (info.label) {
        const dir = explore.angleToDirection(Math.atan2(res.y + 8 - player.y, res.x + 8 - player.x) * 180 / Math.PI);
        report.tactical.push(`方位 ${dir}：${res.name}——${info.label}。`);
        if (info.state === 'ripe') report.survival.push('成熟浆果可立即采食；再拖可能被野兔啃光或烂掉。');
        if (info.state === 'eaten') report.survival.push('野兔粪便新鲜，说明附近有野兔活动——也是猎物线索。');
      }
    }
  }

  // 追加：其他玩家踪迹（共享世界）
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    const d = explore.distancePx(player.x, player.y, other.x, other.y);
    const dMeters = Math.round(d * explore.PX_PER_METER);
    if (d <= 10) {
      report.tactical.push(`附近有一个人类：${other.name}（${roleName(other.role)}），距约 ${dMeters}m。`);
    } else if (d <= 40) {
      report.tactical.push(`地上有新鲜的人类足迹，通向${other.x > player.x ? '东' : '西'}侧。`);
    }
  }

  // 追加：共享世界兽群（目击 / 闻声 / 踪迹）
  const f = fauna.describeNearby(player.x, player.y);
  report.tactical.push(...f.tactical);
  report.survival.push(...f.survival);

  return { report, life: life.describeLife(player.life), marks: player.marks };
}

function roleName(r) {
  return { scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' }[r] || '族人';
}

// ============ 文字指令 ============
/**
 * 处理文字指令
 * 观察 / 向东走1小时 托管 目的找水 / 采集 / 饮水 / 记录 / 帮助
 */
function command(playerId, text) {
  const player = state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  const raw = text.trim();

  if (raw === '观察' || raw === '查看周围' || raw === 'look') {
    return { ok: true, action: 'report', ...observe(playerId) };
  }
  if (raw === '帮助' || raw === 'help' || raw === '指令') {
    return { ok: true, action: 'help', help: HELP_TEXT };
  }
  if (raw === '采集') return harvest(playerId);
  if (raw === '饮水') return drink(playerId);
  if (raw === '记录') return recordNearby(playerId);
  if (raw === '停止' || raw === '取消') return cancelTask(playerId);

  // 移动指令
  const cmd = explore.parseCommand(raw);
  if (cmd.error) return { ok: false, error: cmd.error };

  if (cmd.is托管 && cmd.durationMs > 0) {
    // 托管移动
    if (player.task) player.task = null;
    const end = explore.computeEndPoint(player.x, player.y, cmd.direction, cmd.durationMs);
    player.task = {
      direction: cmd.direction, purpose: cmd.purpose,
      durationMs: cmd.durationMs / TIME_SCALE,
      startX: player.x, startY: player.y,
      endX: clamp(end.x, 0, CANVAS_W), endY: clamp(end.y, 0, CANVAS_H),
      distanceMeters: end.distanceMeters,
      startedAt: Date.now(), lastLogKey: -1,
      foundIds: [], status: 'moving'
    };
    return { ok: true, action: 'task_started', task: taskView(player.task) };
  }

  // 即时移动：向东（走 5 分钟）
  const end = explore.computeEndPoint(player.x, player.y, cmd.direction, 5 * 60 * 1000);
  player.x = clamp(end.x, 0, CANVAS_W);
  player.y = clamp(end.y, 0, CANVAS_H);
  life.addFatigue(player.life, 5 * 60 * 1000);
  player.life.inShelter = false;
  appendPathMark(player);
  savePlayer(player);
  return { ok: true, action: 'move', ...observe(playerId) };
}

const HELP_TEXT = [
  '【可用指令】',
  '观察 —— 查看周围约百步内的地形、水源、食物、足迹',
  '向东 走 1小时 托管 目的 找水 —— 按真实速度自动赶路（方向：东/南/西/北/东南等）',
  '采集 —— 采食附近成熟浆果',
  '饮水 —— 饮用附近泉眼的水',
  '记录 —— 把附近发现永久刻入你的经验地图',
  '停止 —— 取消正在进行的托管行动',
  '帮助 —— 显示本指南',
  '提示：食物有荣枯周期，兽群会迁徙；你不记录，世界不会替你记住。'
].join('\n');

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

function appendPathMark(player) {
  const last = player.marks.path[player.marks.path.length - 1];
  if (!last || explore.distancePx(last.x, last.y, player.x, player.y) > 8) {
    player.marks.path.push({ x: Math.round(player.x), y: Math.round(player.y), ts: Date.now() });
    if (player.marks.path.length > 200) player.marks.path.shift();
  }
}

/** 采集附近成熟食物（交互半径 75m ≈ 15px，已扣除图标中心偏移） */
function harvest(playerId) {
  const player = state.players.get(playerId);
  const rangePx = 15;
  let target = null;
  for (const res of state.resources) {
    if (!FOOD_TYPES.has(res.subtype)) continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8);
    if (d <= rangePx && res.lifeCycle?.state === 'ripe' && res.stock > 0) {
      if (!target || d < explore.distancePx(player.x, player.y, target.x + 8, target.y + 8)) target = res;
    }
  }
  if (!target) return { ok: false, error: '附近没有可采摘的成熟食物。' };
  target.stock--;
  player.life.hunger = Math.min(100, player.life.hunger + 15);
  let exhausted = false;
  if (target.stock <= 0) {
    target.lifeCycle.state = 'depleted';
    target.lifeCycle.since = Date.now();
    target.lifeCycle.nextAt = Date.now() + BERRY_RECOVER_MS * TIME_SCALE;
    exhausted = true;
    saveResources();
  }
  savePlayer(player);
  return {
    ok: true, action: 'harvest',
    message: `你从「${target.name}」采了一份浆果吃下，腹中稍安。${exhausted ? '丛中果实已被采尽。' : `丛中还剩约 ${target.stock} 份。`}`,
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
      player.life.thirst = 100;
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
    if (player.marks.confirmed.some(m => m.id === res.id)) continue;
    player.marks.confirmed.push({
      id: res.id, type: res.subtype, x: res.x, y: res.y, name: res.name,
      foodState: res.lifeCycle?.state || null,
      recordedAt: Date.now()
    });
    newly.push(res.name);
  }
  savePlayer(player);
  return {
    ok: true, action: 'record',
    message: newly.length ? `你把这些发现刻入了经验地图：${newly.join('、')}。此后它们的荣枯变迁会给你报信。`
                          : '视野内没有新的发现可记录。',
    ...observe(playerId)
  };
}

function cancelTask(playerId) {
  const player = state.players.get(playerId);
  if (player.task) {
    player.task = null;
    player.pendingConfirm = null;
    savePlayer(player);
    return { ok: true, action: 'cancelled', message: '已停下脚步。', ...observe(playerId) };
  }
  return { ok: false, error: '当前没有进行中的行动。' };
}

function taskView(t) {
  return {
    direction: t.direction, purpose: t.purpose,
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
  for (const player of state.players.values()) {
    const task = player.task;
    if (!task || task.status !== 'moving') continue;
    const offline = !player.online;
    const elapsed = now - task.startedAt;
    const progress = Math.min(1, elapsed / task.durationMs);

    const dir = explore.DIRECTIONS[task.direction];
    const len = Math.sqrt(dir.dx ** 2 + dir.dy ** 2);
    const total = Math.sqrt((task.endX - task.startX) ** 2 + (task.endY - task.startY) ** 2);
    player.x = clamp(task.startX + (dir.dx / len) * total * progress, 0, CANVAS_W);
    player.y = clamp(task.startY + (dir.dy / len) * total * progress, 0, CANVAS_H);
    // 每 5 秒 tick 累积少量疲劳（修复：此前误加 5000 导致一步耗尽）
    life.addFatigue(player.life, 0.05);
    player.life.inShelter = false;

    // 路径发现
    const found = explore.checkPathEvents(task.startX, task.startY, player.x, player.y, state.resources, task.foundIds);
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
              // 围猎为多玩家协作玩法，本轮单人遭遇只能绕行或停下（下一轮文字化围猎接回）
              choices: ['继续', '停止']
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
      if (offline) {
        // 留下的托管任务执行完毕 → 归洞
        caretaker.onTaskDone(player);
        life.recordLifeEvent(player.life, 'event', '抵达目的地。');
        savePlayer(player);
      } else {
        savePlayer(player);
        events.push({ player, type: 'arrived', distanceMeters: task.distanceMeters, ...observe(player.id) });
      }
    }
  }
  return events;
}

// ============ 离线托管推进（5 秒 tick） ============
/** 托管饮水回调：到达泉眼后补满润泽（写入育婴日志） */
function caretakerDrink(playerId, resId) {
  const player = state.players.get(playerId);
  const res = state.resources.find(r => r.id === resId);
  if (!player || !res || res.subtype !== 'spring') return;
  life.drink(player.life, Math.max(0, 100 - player.life.thirst));
}

/** 托管采食回调：到达浆果丛后吃到七成饱或采空为止（规则与玩家采集一致） */
function caretakerEat(playerId, resId) {
  const player = state.players.get(playerId);
  const res = state.resources.find(r => r.id === resId);
  if (!player || !res || res.subtype !== 'berry') return;
  let guard = 0;
  while (player.life.hunger < 70 && res.stock > 0 && guard++ < 10) {
    res.stock--;
    life.feed(player.life, 15);
    if (res.stock <= 0) {
      res.lifeCycle.state = 'depleted';
      res.lifeCycle.since = Date.now();
      res.lifeCycle.nextAt = Date.now() + BERRY_RECOVER_MS * TIME_SCALE;
      saveResources();
    }
  }
}

/** 每 5 秒推进所有离线托管角色 */
function tickCaretaker(dtMs = 5000) {
  const ctx = {
    get resources() { return state.resources; },
    drinkAt: caretakerDrink,
    eatAt: caretakerEat
  };
  for (const p of state.players.values()) {
    if (p.online) continue;
    caretaker.step(p, dtMs, ctx);
  }
}

/**
 * 途中发现的决断（继续 / 记录 / 采集 / 饮水 / 停止）
 */
function confirmEvent(playerId, choice) {
  const player = state.players.get(playerId);
  if (!player?.pendingConfirm) return { ok: false, error: '没有待决断的发现。' };

  // 兽群遭遇：仅可继续/停止（围猎下一轮接回）
  if (player.pendingConfirm.herdId) {
    const h = fauna.state.herds.find(x => x.id === player.pendingConfirm.herdId);
    let message;
    if (choice === '停止') {
      player.task = null;
      message = '你伏低身体停在原地，不再逼近兽群。';
    } else {
      message = `你记下${h ? h.name : '兽群'}的方位与风向，放轻脚步继续前行。`;
    }
    player.pendingConfirm = null;
    if (player.task && choice !== '停止') player.task.status = 'moving';
    savePlayer(player);
    return { ok: true, message, ...observe(playerId) };
  }

  const res = state.resources.find(r => r.id === player.pendingConfirm.resourceId);
  let message = '';
  switch (choice) {
    case '采集': {
      const r = harvest(playerId);
      if (r.ok) message = r.message;
      break;
    }
    case '饮水': {
      const r = drink(playerId);
      if (r.ok) message = r.message;
      break;
    }
    case '记录': {
      const r = recordNearby(playerId);
      if (r.ok) message = r.message;
      break;
    }
    case '停止':
      player.task = null;
      message = '你停下脚步，原地观察。';
      break;
    case '继续':
    default:
      message = '你记下方位，继续前行。';
      break;
  }
  player.pendingConfirm = null;
  if (player.task && choice !== '停止') player.task.status = 'moving';
  savePlayer(player);
  return { ok: true, message, ...observe(playerId) };
}

// 每分钟保存所有在线玩家
function flushOnlinePlayers() {
  for (const p of state.players.values()) savePlayer(p);
}

// ============ 初始化 ============
function init() {
  loadMap();
  ensureDirs();
  restoreResources();
  fauna.init();
  loadAllPlayers();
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
    let saved;
    try { saved = JSON.parse(fs.readFileSync(path.join(PLAYERS_DIR, f), 'utf8')); }
    catch { continue; }
    if (!saved?.id || state.players.has(saved.id)) continue;
    const online = !!saved.online;
    if (!online) {
      // 离线补算代谢（洞内/露天由存档 inShelter 决定）
      const offlineMs = Date.now() - (saved.offlineSince || saved.lastSeen || Date.now());
      life.tickLife(saved.life, offlineMs);
      saved.online = false;
      saved.socket = null;
      saved.pendingConfirm = null;
      saved.task = saved.task || null;
      caretaker.start(saved);
    }
    state.players.set(saved.id, saved);
    loaded++;
  }
  if (loaded) console.log(`[world] 已加载 ${loaded} 名角色存档（含离线托管中角色）`);
}

module.exports = {
  init,
  state,
  CANVAS_W, CANVAS_H,
  enterWorld, leaveWorld, observe,
  command, confirmEvent, cancelTask,
  tickTasks, tickCaretaker, advanceResources, flushOnlinePlayers,
  describeFoodState,
  saveResources, savePlayer
};
