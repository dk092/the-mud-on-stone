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
const FOOD_TYPES = new Set(['berry', 'fish']);

// 鱼汛周期：受惊散去后 2 小时回游（文字事件，无数值）
const FISH_SCARED_MS = 2 * 3600 * 1000;

// 灌木搜索冷却：同一片灌木被搜过后 1 小时内安静
const BUSH_COOLDOWN_MS = 1 * 3600 * 1000;

// suspected（道听途说）上限：超出淘汰最久未验证的一条
const SUSPECTED_CAP = 50;

// 洞狼夜间警戒：夜间洞外在线角色每分钟触发概率（文字事件，无战斗数值）
const WOLF_EVENT_RATE = 0.08;

// 资源中文名
const RESOURCE_NAMES = {
  spring: '泉眼', berry: '浆果丛', flint: '燧石矿脉',
  wood: '枯木堆', bush: '灌木丛', rock: '岩石', pit: '凹地', cave: '岩洞', fish: '鱼汛'
};

// ============ 世界状态 ============
const state = {
  regions: [],
  landmarks: [],  // 命名地标（探索点亮层：正式名亲到才点亮，听来只显示残片）
  resources: [],   // 全局共享资源点（含生命周期）
  players: new Map()  // 在线玩家 playerId -> player
};

// ============ 地图加载 ============
function loadMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'map.json'), 'utf8'));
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
        elevation: p.elevation, water: p.water, landmarkDensity: p.landmark_density };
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
          // 鱼汛：初始都在游动，无自然消退（只有被惊扰才散）
          res.lifeCycle = { state: 'active', since: Date.now(), nextAt: null };
        } else {
          // 浆果：初始随机进入生命周期（多数处于生长期，少数成熟）
          const ripeAt = Math.random() < 0.25
            ? Date.now() + Math.floor(Math.random() * BERRY_RIPE_WIN_MS * TIME_SCALE)
            : Date.now() + Math.floor((1 + Math.random() * 6) * 24 * 3600 * 1000 * TIME_SCALE);
          res.lifeCycle = { state: 'growing', since: Date.now(), nextAt: ripeAt };
        }
      }
      if (res.type === 'trap') res.trapState = p.state || 'idle';
      return res;
    });
    console.log(`[world] 地图加载：${state.resources.length} 个资源点，${state.landmarks.length} 个命名地标，${state.regions.length} 个区域`);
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
  if (res.subtype === 'fish') {
    if (s === 'active') return { state: 'active', label: '浅滩银光翻动，鱼群正在游弋', canHarvest: true };
    return { state: 'scared', label: '鱼群受惊散了，水面上只剩气泡', canHarvest: false };
  }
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
  // 鱼汛：scared → 2 小时后回游（active 后不再自动跃迁，nextAt=null）
  if (res.subtype === 'fish') {
    lc.state = 'active';
    lc.since = now;
    lc.nextAt = null;
    return;
  }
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
    const caveRes = state.resources.find(r => r.subtype === 'cave');
    player = {
      id: generatePlayerId(),
      name: finalName,
      role: ['scout', 'crafter', 'spearer', 'leader', 'member'].includes(role) ? role : 'member',
      x: spawn.x, y: spawn.y,
      life: life.createLifeState(),
      marks: {
        confirmed: caveRes ? [{ id: caveRes.id, type: 'cave', x: caveRes.x, y: caveRes.y, name: caveRes.name, foodState: null, recordedAt: Date.now() }] : [],
        suspected: [],
        path: []
      },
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
/** 是否在岩洞庇护区内 */
function inCave(x, y) {
  return x >= CAVE_AREA.x && x <= CAVE_AREA.x + CAVE_AREA.width &&
         y >= CAVE_AREA.y && y <= CAVE_AREA.y + CAVE_AREA.height;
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
function observe(playerId) {
  const player = state.players.get(playerId);
  if (!player) return { report: { tactical: [], survival: [] } };

  const night = explore.isNight();
  const shelter = player.life.inShelter || inCave(player.x, player.y);

  // 复用 explore 的基础报告（天色/资源方位/地形/技巧）
  const report = explore.generateVisibleReport(player.x, player.y, state.resources, state.regions, { night, shelter });

  const rangeM = explore.visibleRangeM({ night, shelter });
  const rangePx = rangeM / explore.PX_PER_METER * 2;

  // 命名地标：亲到可视范围内自动点亮（亲眼所见才算数）
  for (const lm of state.landmarks) {
    const d = explore.distancePx(player.x, player.y, lm.x + 8, lm.y + 8);
    if (d > rangePx) continue;
    if (!player.marks.confirmed.some(m => m.id === lm.id)) {
      player.marks.confirmed.push({
        id: lm.id, type: 'landmark', x: lm.x, y: lm.y, name: lm.name,
        desc: lm.desc, foodState: null, recordedAt: Date.now()
      });
      const recognized = confirmSuspected(player, lm.id);
      report.tactical.push(`方位 ${explore.angleToDirection(Math.atan2(lm.y + 8 - player.y, lm.x + 8 - player.x) * 180 / Math.PI)}：你来到了「${lm.name}」。${lm.desc || ''}`);
      if (recognized) report.survival.push(recognized);
      savePlayer(player);
    }
  }

  // 追加：食物生命周期状态（已记录过的资源荣枯回写，驱动经验地图褪色/复亮）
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
        if (info.state === 'active' && res.subtype === 'fish') report.survival.push('正是下手的时机——退潮前用"捕鱼"试试。');
      }
      const mark = player.marks.confirmed.find(m => m.id === res.id);
      if (mark && mark.foodState !== res.lifeCycle.state) {
        mark.foodState = res.lifeCycle.state; // 褪色（此处已空）与复亮都靠这个字段
        savePlayer(player);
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

  // 追加：岩洞壁画（纯视觉装饰，不承担知识同步）
  if (shelter) {
    report.tactical.push('洞壁上画着历代族人的记号——手掌、奔鹿、曲折的河流。');
  }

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
  if (raw === '捕鱼') return fishAt(playerId);
  if (raw === '搜索' || raw === '搜索灌木') return searchBush(playerId);
  if (raw === '停止' || raw === '取消') return cancelTask(playerId);

  // 聊天：「说 xxx」——族群口耳相传的唯一渠道（游戏机制不自动同步知识）
  if (raw.startsWith('说') && raw.length > 1) {
    return chat(playerId, raw.slice(1).trim());
  }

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
  '观察 —— 查看周围的地形、水源、食物、足迹（夜间视野收窄，篝火旁变远）',
  '向东 走 1小时 托管 目的 找水 —— 按真实速度自动赶路（方向：东/南/西/北/东南等）',
  '采集 —— 采食附近成熟浆果',
  '捕鱼 —— 在南境河湾/暖水潭捕鱼（鱼群受惊后会散去一段时间）',
  '搜索 —— 搜索附近灌木，碰碰雪兔或獾的运气（有概率扑空）',
  '饮水 —— 饮用附近泉眼的水',
  '记录 —— 把附近发现永久刻入你的经验地图',
  '说 xxx —— 对所有在线族人说话；你提到的地名，别人只当道听途说',
  '停止 —— 取消正在进行的托管行动',
  '帮助 —— 显示本指南',
  '提示：食物有荣枯周期，兽群会迁徙，入夜后有洞狼；你不记录，世界不会替你记住。'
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

/** 捕鱼：南境泉眼/河滩的限时采集动作（文字事件，无数值） */
function fishAt(playerId) {
  const player = state.players.get(playerId);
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
  // 捕到：补充饱腹；鱼群受惊散去（一段时间后回游）
  player.life.hunger = Math.min(100, player.life.hunger + 20);
  life.recordLifeEvent(player.life, 'feed', '在浅滩摸到几尾鱼，腥，但顶饿。');
  target.lifeCycle.state = 'scared';
  target.lifeCycle.since = Date.now();
  target.lifeCycle.nextAt = Date.now() + FISH_SCARED_MS * TIME_SCALE;
  saveResources();
  savePlayer(player);
  return {
    ok: true, action: 'fish',
    message: '你守在水边，趁鱼群翻起的间隙扑上去——摸到几尾活鱼，腥气重，但顶饿。水湾安静下来，鱼群散了。',
    ...observe(playerId)
  };
}

/** 搜索灌木：兔/獾概率事件（有概率失败；搜过一片灌木后要等它缓过来） */
function searchBush(playerId) {
  const player = state.players.get(playerId);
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
  target.searchCooldownUntil = Date.now() + BUSH_COOLDOWN_MS * TIME_SCALE;
  const roll = Math.random();
  let message;
  if (roll < 0.45) {
    player.life.hunger = Math.min(100, player.life.hunger + 30);
    life.recordLifeEvent(player.life, 'feed', '从灌木里逮住一只雪兔。');
    message = '你屏住呼吸，猛地按进灌木深处——一只雪兔！挣扎的爪子划破了你的手背，但这顿饭稳了。';
  } else if (roll < 0.6) {
    player.life.hunger = Math.min(100, player.life.hunger + 40);
    life.recordLifeEvent(player.life, 'feed', '刨出一头肥獾。');
    message = '你循着土腥味刨开灌木根——一头肥獾！它咬了你一口，但你咬得更快。';
  } else {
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
function chat(playerId, text) {
  const player = state.players.get(playerId);
  if (!text) return { ok: false, error: '想说什么？（用法：说 东边三里有泉眼）' };
  const payload = { from: player.name, text, ts: Date.now() };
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
        from: player.name, heardAt: Date.now()
      });
      // suspected 上限 50：超出淘汰最久未验证的一条
      while (other.marks.suspected.length > SUSPECTED_CAP) other.marks.suspected.shift();
      other.socket?.emit('world:notice', {
        type: 'rumor', ts: Date.now(),
        text: `【道听途说】${player.name} 提到了「${lm.fragment || lm.name}」。亲眼看过后它才会留在你的地图上。`
      });
      savePlayer(other);
    }
  }
  return { ok: true, action: 'chat', chat: payload };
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
 * 洞狼夜间巡逻（每分钟由 index.js 调用）：
 * 夜间在洞外的在线角色有概率触发警戒事件（文字事件，需玩家决断，无战斗数值）
 * @returns {Array<{playerId:string, event:object}>}
 */
function nightPatrol(now = Date.now()) {
  if (!explore.isNight(now)) return [];
  const events = [];
  for (const p of state.players.values()) {
    if (!p.online || p.pendingConfirm) continue;
    if (p.life.inShelter || inCave(p.x, p.y)) continue;  // 火塘旁安全
    if (Math.random() >= WOLF_EVENT_RATE) continue;
    p.pendingConfirm = { type: 'wolf' };
    events.push({
      playerId: p.id,
      event: {
        name: '黑暗中的低吠',
        subtype: 'wolf',
        hint: '低沉的吠声从黑暗中传来，几点绿光在视野边缘游移——洞狼群盯上了你。你的火把还剩半截。',
        choices: ['挥动火把驱离', '悄声退向岩洞']
      }
    });
  }
  return events;
}

/**
 * 途中发现的决断（继续 / 记录 / 采集 / 饮水 / 停止 / 洞狼应对）
 */
function confirmEvent(playerId, choice) {
  const player = state.players.get(playerId);
  if (!player?.pendingConfirm) return { ok: false, error: '没有待决断的发现。' };

  // 洞狼夜间警戒：文字事件，无战斗数值（轻度 debuff，不致死）
  if (player.pendingConfirm.type === 'wolf') {
    player.pendingConfirm = null;
    let message;
    if (choice === '挥动火把驱离') {
      if (Math.random() < 0.8) {
        life.addFatigue(player.life, 2);
        message = '你把火把抡得呼呼作响，亮圈猛地扩大——黑暗中的绿眼睛迟疑了一下，低吠着退回了夜色深处。';
      } else {
        life.addFatigue(player.life, 5);
        life.recordLifeEvent(player.life, 'warning', '夜遇洞狼，贴身擦过，险些受伤。');
        message = '火光撕开的缺口太小，一头洞狼贴着你擦了过去，爪尖勾破了皮袄。它没有回头——但你的心还在狂跳。';
      }
    } else {
      life.addFatigue(player.life, 1);
      message = '你压低身子，悄声退出狼群的视线。身后传来爪子刨雪的声音——它们守住了那片林子。';
    }
    savePlayer(player);
    return { ok: true, message, ...observe(playerId) };
  }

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
  tickTasks, tickCaretaker, nightPatrol, advanceResources, flushOnlinePlayers,
  describeFoodState,
  saveResources, savePlayer
};
