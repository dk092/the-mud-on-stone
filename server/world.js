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
const tracking = require('./tracking');
const construction = require('./construction');
const { SEED_PLAYER } = require('./seed');

// ============ 常量 ============
const CANVAS_W = 800;
const CANVAS_H = 496;
const CAVE_AREA = { x: 330, y: 340, width: 130, height: 150 };
const WORLD_DIR = path.join(__dirname, '.data', 'world');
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
}
function readLogFile(playerId, channel) {
  try {
    const file = path.join(LOGS_ROOT, `${playerId}_${todayStamp()}_${channel}.txt`);
    if (!fs.existsSync(file)) return '（今日暂无记录）';
    const body = fs.readFileSync(file, 'utf8');
    return `The Mud on Stone · ${channel === 'online' ? '亲手记录' : '托管记录'} · ${todayStamp()}\n${'='.repeat(40)}\n${body}`;
  } catch (e) { return '（读取日志失败）'; }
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

// 灌木搜索冷却：同一片灌木被搜过后 1 小时内安静
const BUSH_COOLDOWN_MS = 1 * 3600 * 1000;

// suspected（道听途说）上限：超出淘汰最久未验证的一条
const SUSPECTED_CAP = 50;

// 洞狼夜间警戒：夜间洞外在线角色每分钟触发概率（文字事件，无战斗数值）
const WOLF_EVENT_RATE = 0.08;

// 打制石斧（1:1 真实时间；测试可用 WORLD_TIME_SCALE 加速）
// 用料：2 块卵石（一块做锤石、一块做斧坯）+ 3 块燧石（打刃口，敲一点少一点）
const AXE_PEBBLE_NEED = 2;
const AXE_FLINT_NEED  = 3;
const AXE_CRAFT_MS    = 3 * 3600 * 1000;   // 打制约 3 个真实小时（剥毛坯→修形→打刃→装柄）
const AXE_FAIL_CHANCE = 0.32;              // 每个工序节点崩裂/废品概率
const AXE_START_FATIGUE = 10;              // 开工一次性耗疲劳（疲劳量 0~100）
// 工序节点（按进度 0~1 触发）：剥毛坯 → 修形 → 打刃；最后到 1.0 装柄完工
const AXE_STAGES = [
  { at: 0.25, name: '剥毛坯' },
  { at: 0.50, name: '修形' },
  { at: 0.80, name: '打刃' }
];
// 成品刃口描述（随打制水平；纯文字，无数值）
const AXE_EDGE = {
  fine:  '月弧光洁，几无崩缺',
  fair:  '平直，带几处小崩缺',
  rough: '参差，崩口较多'
};

// 资源中文名
const RESOURCE_NAMES = {
  spring: '泉眼', berry: '浆果丛', flint: '燧石矿脉',
  wood: '枯木堆', bush: '灌木丛', rock: '岩石', pit: '凹地', cave: '岩洞', fish: '鱼汛',
  pebble: '卵石滩', clay_slope: '缓坡黏土地'
};

// ============ 世界状态 ============
const state = {
  regions: [],
  landmarks: [],  // 命名地标（探索点亮层：正式名亲到才点亮，听来只显示残片）
  resources: [],   // 全局共享资源点（含生命周期）
  shelter: null,  // 洞穴庇护区（家族之家）：从 map.json 的 shelter 元素解析，位置/归洞的单一数据源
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
    // 洞穴庇护区（家族之家）：从 shelter 元素解析，作为位置/归洞的单一数据源，覆盖硬编码常量
    const caveObj = elemLayer.objects.find(o =>
      (o.properties || []).some(p => p.name === 'element_type' && p.value === 'shelter') || o.type === 'cave');
    if (caveObj) {
      const cp = propsOf(caveObj);
      // env：仅描述洞穴"客观环境参数"，不含任何角色生命逻辑。
      // 服务端规则模块（life.js）读取这些参数去运算角色生存状态（睡眠/健康恢复、体温恒定等）。
      state.shelter = {
        id: 'res_' + caveObj.id, name: caveObj.name,
        x: caveObj.x, y: caveObj.y, width: caveObj.width, height: caveObj.height,
        desc: cp.desc, fragment: cp.fragment,
        env: {
          shelter: cp.shelter === true || cp.shelter === 'true',
          noWind: cp.no_wind === true || cp.no_wind === 'true',
          constantTemp: cp.constant_temp === true || cp.constant_temp === 'true',
          hasHearth: cp.has_hearth === true || cp.has_hearth === 'true'
        }
      };
      Object.assign(CAVE_AREA, { x: caveObj.x, y: caveObj.y, width: caveObj.width, height: caveObj.height });
      caretaker.setCave({ x: caveObj.x, y: caveObj.y, width: caveObj.width, height: caveObj.height });
      console.log(`[world] 洞穴庇护区：「${caveObj.name}」(${caveObj.x},${caveObj.y} ${caveObj.width}x${caveObj.height})`);
    }
    console.log(`[world] 地图加载：${state.resources.length} 个资源点，${state.landmarks.length} 个命名地标，${state.regions.length} 个区域`);
    ensureMaterials();
    ensureEcology();
  } catch (e) {
    console.error('[world] 地图加载失败：', e.message);
  }
}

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
function riverY(x) { return 330 + 45 * Math.sin(x / 110); }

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

  // (4) 连续河流：水面（spring，可饮水）沿河等距布置，间距 30px，从西岸 x≈30 到东岸 x≈770
  let riverSegs = 0;
  for (let x = 30; x <= 770; x += 30) {
    riverSegs++;
    const y = Math.round(riverY(x));
    const tag = riverSegs % 6 === 0 ? '河深潭' : (riverSegs % 3 === 0 ? '河湾回水' : '河浅滩');
    pushOnce({ id: `res_eco_river_${riverSegs}`, mapId: `eco_river_${riverSegs}`, subtype: 'spring',
      type: 'terrain', name: tag, fragment: '南境那条弯弯曲曲的河', x, y, stock: 0, maxStock: 0, infinite: true });
  }
  // 沿河卵石滩（冲积，取之不尽）——弯内侧补几处，出门顺手捡锤石
  const pebbleXs = [120, 270, 420, 570, 720];
  pebbleXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_pebble_${i}`, mapId: `eco_pebble_${i}`, subtype: 'pebble', type: 'material',
      name: '河卵石滩', x, y: Math.round(riverY(x)) + 12, stock: 99999, maxStock: 99999, infinite: true });
  });
  // 沿河鱼汛（深潭回水处）：补中段，与 map.json 两端鱼汛连成一线
  const fishXs = [210, 360, 520, 660];
  fishXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_fish_${i}`, mapId: `eco_fish_${i}`, subtype: 'fish', type: 'resource',
      name: '河湾鱼汛', x, y: Math.round(riverY(x)), stock: 0, maxStock: 0, lifeCycle: mkFoodCycle('fish') });
  });
  // (2) 缓坡黏土地：近水、坡缓、土软——适合挖陷坑
  const clayXs = [60, 180, 300, 420, 540, 660, 750];
  clayXs.forEach((x, i) => {
    pushOnce({ id: `res_eco_clay_${i}`, mapId: `eco_clay_${i}`, subtype: 'clay_slope', type: 'terrain',
      name: '缓坡黏土地', fragment: '河边一片踩上去软乎乎的胶泥地', x, y: Math.round(riverY(x)) + 18, stock: 0, maxStock: 0 });
  });
  // (1) 猛犸象群活动带：象群 home≈(468,68)、漫游半径140，在圈内补一处饮水泥洼与啃食草甸
  pushOnce({ id: 'res_eco_mammoth_water', mapId: 'eco_mam_water', subtype: 'spring', type: 'terrain',
    name: '冻土水洼', fragment: '北境象群常去饮水的泥沼洼', x: 455, y: 112, stock: 0, maxStock: 0, infinite: true });
  pushOnce({ id: 'res_eco_mammoth_scrub', mapId: 'eco_mam_scrub', subtype: 'bush', type: 'terrain',
    name: '象道干草甸', fragment: '象群来回啃食的高草甸子', x: 520, y: 90, stock: 0, maxStock: 0 });
  // (3) 小灌木/野果散点：别全堆一处，中部与南境都补上
  const bushAdd = [{ x: 300, y: 250 }, { x: 520, y: 180 }, { x: 180, y: 320 }];
  bushAdd.forEach((b, i) => pushOnce({ id: `res_eco_bush_${i}`, mapId: `eco_bush_${i}`, subtype: 'bush',
    type: 'terrain', name: '疏枝矮灌', fragment: '野兔常钻的矮灌', x: b.x, y: b.y, stock: 0, maxStock: 0 }));
  const berryAdd = [{ x: 240, y: 360 }, { x: 560, y: 250 }, { x: 150, y: 200 }];
  berryAdd.forEach((b, i) => pushOnce({ id: `res_eco_berry_${i}`, mapId: `eco_berry_${i}`, subtype: 'berry',
    type: 'resource', name: '坡地野果', fragment: '坡上零星的野果丛', x: b.x, y: b.y, stock: 5, maxStock: 5, lifeCycle: mkFoodCycle('berry') }));

  console.log(`[world] 生态程序化补点：河 ${riverSegs} 段水面、卵石 ${pebbleXs.length}、鱼汛 ${fishXs.length}、缓坡黏地 ${clayXs.length}、象群水洼+草甸、散灌 ${bushAdd.length}、野果 ${berryAdd.length}`);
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
    life: player.life, marks: player.marks, materials: player.materials || { pebble: 0, flint: 0 },
    inventory: player.inventory || [],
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
    // 兜底回归：按存档重建并一次性补算离线代谢（托管保命，不致死）
    const offlineMs = Date.now() - (saved.lastSeen || Date.now());
    life.tickLife(saved.life, offlineMs, { hosted: true });
    player = {
      ...saved,
      online: true,
      socket,
      marks: saved.marks || { confirmed: [], suspected: [], path: [] },
      pendingConfirm: null,
      task: null,
      inventory: saved.inventory || [],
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
      life: life.createLifeState({ startAgeMs: randomSpawnAgeMs() }),
      marks: {
        confirmed: caveRes ? [{ id: caveRes.id, type: 'cave', x: caveRes.x, y: caveRes.y, name: caveRes.name, foodState: null, recordedAt: Date.now() }] : [],
        suspected: [],
        path: []
      },
      pendingConfirm: null,
      task: null,
      inventory: [],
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

// 玩家到洞穴矩形最近边的距离（px），用于判断"靠近洞穴"
function shelterDist(px, py, sh) {
  const dx = Math.max(sh.x - px, 0, px - (sh.x + sh.width));
  const dy = Math.max(sh.y - py, 0, py - (sh.y + sh.height));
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

  // 追加：洞穴庇护区场景描述（靠近即见，进洞更详）
  if (state.shelter) {
    const sh = state.shelter;
    const dCave = shelterDist(player.x, player.y, sh);
    if (inCave(player.x, player.y)) {
      report.tactical.push(`你身在「${sh.name}」深处——${sh.desc} 洞内火塘噼啪，无风无失温，可安心休整恢复体力。`);
    } else if (dCave <= rangePx) {
      report.tactical.push(`不远处是「${sh.name}」——${sh.desc}`);
    }
  }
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

  // ===== 侦查指令组（狩猎前置）：踏勘 / 兽迹 / 风向 / 潜行 / 瞭望 / 水源 =====
  if (raw === '踏勘' || raw === '勘察') return scoutSurvey(playerId);
  if (raw === '观察兽迹' || raw === '看足迹') return scoutTrack(playerId);
  if (raw === '感知风向' || raw === '风向') return scoutWind(playerId);
  if (raw === '潜行' || raw.startsWith('潜行 ')) return scoutStealth(playerId, raw.slice(2).trim());
  if (raw === '瞭望' || raw.startsWith('瞭望 ')) return scoutLook(playerId, raw.slice(2).trim());
  if (raw === '探查水源' || raw.startsWith('探查水源 ') || raw === '找水') {
    const arg = raw === '找水' ? '' : raw.replace(/^探查水源/, '').trim();
    return scoutWater(playerId, arg);
  }
  if (raw === '跟踪象群' || raw === '跟踪兽群') {
    const r = tracking.startTrack(player);
    if (r.ok) return { ok: true, action: 'scout', title: '【跟踪】', lines: [r.message], ...observe(playerId) };
    if (r.text) return { ok: true, action: 'scout', title: r.scoutErr ? '【生理预警】' : '【跟踪】', lines: [r.text], ...observe(playerId) };
    return { ok: false, error: r.error };
  }
  if (raw === '停止跟踪') return { ok: true, action: 'message', message: tracking.stopTrack(player), ...observe(playerId) };

  // ===== 陷阱施工（大型猎象陷坑 / 小型落石）：薄转发到 construction 模块 =====
  for (const [cmd, fn] of construction.COMMANDS) {
    if (raw === cmd) {
      const r = fn(player, raw, { resources: state.resources });
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, action: 'scout', title: r.title || '【施工】', lines: r.lines, ...observe(playerId) };
    }
  }

  // ===== 武器材料采集 =====
  if (raw === '捡鹅卵石' || raw === '捡石头') return gatherMaterial(playerId, 'pebble');
  if (raw === '敲燧石' || raw === '找燧石') return gatherMaterial(playerId, 'flint');

  // ===== 打制石器（托管等待，工时 1:1 真实）=====
  if (raw === '制作石斧' || raw === '打石斧' || raw === '打制石斧') return craftStoneAxe(playerId);

  // ===== 行囊：查看 / 进食 =====
  if (raw === '背包' || raw === '查看携带' || raw === '行囊' || raw === '看背包') return viewInventory(playerId);
  if (raw === '吃肉' || raw === '吃烤肉' || raw === '吃兽肉' || raw === '吃肉干') return eatFromBag(playerId, 'meat');
  if (raw === '吃野果' || raw === '吃浆果' || raw === '吃果子') return eatFromBag(playerId, 'berry');
  if (raw === '进食' || raw === '吃东西' || raw === '吃一口') return eatFromBag(playerId, 'any');

  // 采集/捕鱼/搜灌木的"先收进背包"变体：带 收着/带着/存一份 等字眼就存，否则照当场吃
  const wantCarry = /收着|收起来|带着|带上|存一份|存着|留着|收进/.test(raw);
  if (/^(采集|采野果|摘果|摘野果)/.test(raw)) return harvest(playerId, { carry: wantCarry });
  if (/^(捕鱼|抓鱼|捞鱼|烤鱼)/.test(raw)) return fishAt(playerId, { carry: wantCarry });
  if (/^(搜索|搜灌木)/.test(raw)) return searchBush(playerId, { carry: wantCarry });

  // ===== 高阶勘探：哪片缓坡黏地能挖阱、旁边有什么料（双档）=====
  if (raw === '勘探' || raw === '勘探地势' || raw === '查地势' || raw === '找挖陷阱' || raw === '找挖阱') return scoutEcology(playerId);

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
    // 动作即刷新：开始托管赶路也算一次"操作"，把生命状态对齐到"现在"
    life.refresh(player.life, { night: explore.isNight() });
    return { ok: true, action: 'task_started', task: taskView(player.task) };
  }

  // 即时移动：向东（走 5 分钟）
  const end = explore.computeEndPoint(player.x, player.y, cmd.direction, 5 * 60 * 1000);
  player.x = clamp(end.x, 0, CANVAS_W);
  player.y = clamp(end.y, 0, CANVAS_H);
  // 动作即刷新：移动前先把生命状态对齐到"现在"（原始人无计时设备，靠"做事"驱动刷新）
  life.refresh(player.life, { night: explore.isNight() });
  // 即时移动 = 走 5 分钟，按 caretaker 速率约 0.6 疲劳/分钟，约 +3.0（addFatigue 单位为疲劳量 0~100，不可传毫秒数）
  life.addFatigue(player.life, 3.0);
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
  '踏勘 —— 查看脚下地形土层；追踪者只给原始观测，自行判断能否设阱',
  '观察兽迹 —— 辨认蹄印的物种、新旧、方向',
  '感知风向 —— 查看风向与气味传播，靠近猎物别顺风',
  '潜行 —— 压低身形移动，降低被发现概率（耗体力）',
  '瞭望 [方向] —— 登高远望，夜间效果差',
  '探查水源 [方向] —— 按方向探水；追踪者只给原始观测，需自行多方向综合判断',
  '跟踪象群 —— 长时间潜行尾随（数小时，耗饱腹与体力；先吃饱再出发）',
  '停止跟踪 —— 结束尾随',
  '捡鹅卵石 —— 到河边浅滩捡锤石（河床取之不尽，够全族使用）',
  '敲燧石 —— 到山体岩壁敲燧石，打石刃用（露头有限）',
  '制作石斧 —— 2 块卵石 + 3 块燧石，打制约半天（托管等待，崩了会废品重来）',
  '背包 / 行囊 —— 查看腰间别着什么、怀里揣着几份肉和野果',
  '采集收着 / 带上鱼 / 存一份 —— 采到的肉果先收进背包不当场吃（不带这几个字，照旧当场吃掉）',
  '吃肉 / 吃野果 / 进食 —— 从背包里取出一份吃了',
  '勘探 —— 追出附近哪片缓坡黏地能挖阱、旁边有燧石/枯木/水；追踪者给坐标，族人给结论',
  '饮水 —— 饮用附近泉眼的水',
  '记录 —— 把附近发现永久刻入你的经验地图',
  '说 xxx —— 对所有在线族人说话；你提到的地名，别人只当道听途说',
  '停止 —— 取消正在进行的托管行动',
  '【陷阱施工】',
  '踏勘挖坑地 —— 在平缓荒地选猎象陷坑的坑址（单人挖极慢，跨日）',
  '开始挖坑 → 运土出坑 → 插尖桩（需石斧）→ 伪装坑面 → 验收 —— 大型猎象陷坑工序链',
  '看坡设阱 —— 在顺直缓坡选小型落石陷阱（deadfall）的位置',
  '搭石台 → 削肘节 → 绑绊线 → 压发条 → 试机关 —— 小型落石陷阱工序链',
  '托管 建陷阱 —— 选好址、起了头后，自动把剩余工序一道接一道做完',
  '停建陷阱 —— 放下手头没干完的施工',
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

/** 采集附近成熟食物（交互半径 75m ≈ 15px，已扣除图标中心偏移）
 *  opts.carry=true：采下先收进背包，不当场吃（毒果仍当场吃下，不带进包）。 */
function harvest(playerId, opts = {}) {
  const player = state.players.get(playerId);
  const carry = !!opts.carry;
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
  // 携带前先看皮囊：塞满了就不收，也不白采（资源不扣）
  if (carry && bagFoodPortions(player) >= BAG_FOOD_CAP) {
    return { ok: false, error: '腰间皮囊已经塞得鼓鼓囊囊，再塞野果就要挤烂了——先吃掉一些再装。' };
  }
  target.stock--;
  // 按食物表进食：applyFood 会先做一次动作即时刷新，再落效果。
  // 浆果当前默认可食，偶发有毒（未来可把 poisonous 直接挂到地图资源上）。
  let foodId = target.subtype === 'fish' ? 'fish' : 'berry';
  const poisonous = target.subtype === 'berry' && (target.poisonous === true || Math.random() < life.BERRY_POISON_CHANCE);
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
    saveResources();
  }
  savePlayer(player);
  const leftover = exhausted ? '丛中果实已被采尽。' : `丛中还剩约 ${target.stock} 份。`;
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
function detRand(seed) { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x); }
function regionName(y) { return y < 165 ? '北境冻土高原' : y < 330 ? '中部荒原过渡带' : '南境河谷林地'; }

// ============ 行囊（背包）系统 ============
// 叙事化小量：一把斧别在腰上，怀里揣几份肉/果。不写重量数字，只给叙事。
const BAG_FOOD_CAP = 8;                 // 皮囊最多揣 8 份食物（叙事容量）
const MEAT_FOOD = new Set(['meat', 'rabbit', 'badger', 'fish']);
const FOOD_LABEL = { meat: '兽肉', rabbit: '烤兔肉', badger: '烤獾肉', fish: '烤鱼', berry: '野果' };

function bagFoodPortions(player) {
  return (player.inventory || []).filter(i => i.type === 'food').reduce((s, i) => s + (i.portions || 0), 0);
}

/** 把一份食物收进背包：同类合并计数 */
function addFoodToBag(player, kind, label, n = 1) {
  player.inventory = player.inventory || [];
  const existing = player.inventory.find(i => i.type === 'food' && i.kind === kind);
  if (existing) { existing.portions += n; return existing; }
  const item = { type: 'food', kind, label: label || FOOD_LABEL[kind] || '食物', portions: n, storedAt: Date.now() };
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
  // 食物（肉/野果按份数列示）
  const foods = inv.filter(i => i.type === 'food');
  if (foods.length) {
    if (isScout) {
      lines.push('食储：' + foods.map(f => `${f.label}×${f.portions}`).join('，') + '。肉一份顶饿耐放，果一份止渴易烂。');
    } else {
      const meatP = foods.filter(f => MEAT_FOOD.has(f.kind)).reduce((s, f) => s + f.portions, 0);
      const berryP = foods.filter(f => f.kind === 'berry').reduce((s, f) => s + f.portions, 0);
      const parts = [];
      if (meatP) parts.push(`烤好的肉 ${meatP} 份`);
      if (berryP) parts.push(`野果 ${berryP} 份`);
      lines.push(`怀里揣着${parts.join('、')}。`);
    }
  } else if (!axes.length) {
    lines.push(isScout ? '（没有可入口的储粮）' : '没什么吃的。');
  }
  return { ok: true, action: 'scout', title: isScout ? '【行囊清点】' : '【行囊】', lines, ...observe(playerId) };
}

/** 从背包取出一份食物吃掉：want = 'meat' | 'berry' | 'any' */
function eatFromBag(playerId, want) {
  const player = state.players.get(playerId);
  player.inventory = player.inventory || [];
  let item = null;
  if (want === 'berry') item = player.inventory.find(i => i.type === 'food' && i.kind === 'berry');
  else if (want === 'meat') item = player.inventory.find(i => i.type === 'food' && MEAT_FOOD.has(i.kind));
  else item = player.inventory.find(i => i.type === 'food' && MEAT_FOOD.has(i.kind))
           || player.inventory.find(i => i.type === 'food' && i.kind === 'berry')
           || player.inventory.find(i => i.type === 'food');
  if (!item) {
    const hint = want === 'berry' ? '你腰间没有野果。' : want === 'meat' ? '你腰间没有肉。' : '你腰间空空，没什么可吃的。';
    return { ok: false, error: hint };
  }
  const eaten = life.applyFood(player.life, item.kind, { night: explore.isNight() });
  item.portions -= 1;
  if (item.portions <= 0) {
    const idx = player.inventory.indexOf(item);
    player.inventory.splice(idx, 1);
  }
  savePlayer(player);
  return { ok: true, action: 'message',
    message: `你摸出一份${item.label}嚼了。${eaten.text}`, ...observe(playerId) };
}

// ============ 高阶勘探：从观测里提取"哪片缓坡黏地能挖阱、旁边有什么料"（双档） ============
function scoutEcology(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你累得直不起腰，蹲下来捏土都眼花，先歇着。' };
  life.addFatigue(player.life, 3);
  const pxPerM = explore.PX_PER_METER;
  const RANGE_M = 500;
  const near = (x, y) => explore.distancePx(player.x, player.y, x, y);
  const dirOf = (x, y) => explore.angleToDirection(Math.atan2(y - player.y, x - player.x) * 180 / Math.PI);

  // 附近缓坡黏地（按距离排序，取最近 3 处）
  const clays = state.resources
    .filter(r => r.subtype === 'clay_slope')
    .map(r => ({ r, d: near(r.x, r.y) }))
    .filter(o => o.d * pxPerM <= RANGE_M)
    .sort((a, b) => a.d - b.d).slice(0, 3);
  const nearestOf = (subs, rangeM, pxM) => {
    let best = null, bd = Infinity;
    for (const r of state.resources) {
      if (!subs.includes(r.subtype)) continue;
      const d = near(r.x, r.y);
      if (d * pxM > rangeM) continue;
      if (d < bd) { bd = d; best = r; }
    }
    return best ? { r: best, d: bd } : null;
  };
  const nearFlint = nearestOf(['flint'], RANGE_M, pxPerM);
  const nearWood = nearestOf(['wood'], RANGE_M, pxPerM);
  const nearWater = nearestOf(['spring'], RANGE_M, pxPerM);
  let herd = null;
  for (const h of fauna.state.herds) {
    const d = near(h.x, h.y);
    if (!herd || d < herd.d) herd = { h, d };
  }
  const fmt = (r, d) => ({ m: Math.round(d * pxPerM), dir: dirOf(r.x, r.y), x: Math.round(r.x), y: Math.round(r.y) });

  // 普通族人：直白结论
  if (!isVeteranScout(player)) {
    const lines = [];
    if (clays.length) {
      const c = fmt(clays[0].r, clays[0].d);
      lines.push(`你四下刨了刨，辨出一处适合挖坑的缓坡黏地——在${c.dir}，约 ${c.m} 步外，土软、离水近。`);
    } else {
      lines.push('你四下刨了刨：近处的地不是太硬就是离水远，没见着顺手的黏土缓坡。');
    }
    const tips = [];
    for (const [label, o] of [['燧石', nearFlint], ['水', nearWater], ['枯木', nearWood]]) {
      if (o) { const q = fmt(o.r, o.d); tips.push(`${label}在${q.dir}约${q.m}步`); }
    }
    if (tips.length) lines.push('就近：' + tips.join('，') + '。');
    if (herd) { const q = fmt(herd.h, herd.d); lines.push(`${herd.h.name}在${q.dir}约${q.m}步外活动，挖阱的事可以再掂量。`); }
    return { ok: true, action: 'scout', title: '【勘探】', lines, ...observe(playerId) };
  }

  // 追踪者：原始测绘——坐标/距离/方向，自己判断
  const lines = ['【地势料点测绘】', `观测点 X${Math.round(player.x)} Y${Math.round(player.y)}｜半径 ${RANGE_M}m`];
  lines.push(clays.length
    ? `— 缓坡黏地（可挖陷坑）${clays.length} 处 —`
    : '半径内未见缓坡黏土地。');
  for (const c of clays) {
    const q = fmt(c.r, c.d);
    lines.push(`  · X${q.x} Y${q.y}｜${q.dir}｜约 ${q.m}m｜土色发暗、胶脚，离河一步之遥`);
  }
  lines.push('— 就近料点 —');
  for (const [label, o] of [['燧石', nearFlint], ['枯木', nearWood], ['水源', nearWater]]) {
    if (!o) { lines.push(`  · ${label}：${RANGE_M}m 内未见`); continue; }
    const q = fmt(o.r, o.d);
    lines.push(`  · ${label}：X${q.x} Y${q.y}｜${q.dir}｜约 ${q.m}m`);
  }
  if (herd) { const q = fmt(herd.h, herd.d); lines.push(`  · 兽群「${herd.h.name}」：X${q.x} Y${q.y}｜${q.dir}｜约 ${q.m}m`); }
  lines.push('— 原始测绘，是否在此挖阱、往哪取材自行综合判断 —');
  return { ok: true, action: 'scout', title: '【地势料点测绘】', lines, ...observe(playerId) };
}

function scoutSurvey(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) {
    return { ok: false, error: '你已经疲惫不堪，无法继续踏勘，需要先休息。' };
  }
  life.addFatigue(player.life, 2);

  // 真实地形数据：区域 + 海拔(y) + 土层(按区域) + 附近水源距离
  const h = new Date().getHours();
  const region = regionName(player.y);
  const pxPerM = explore.PX_PER_METER;
  // 土层由真实区域决定
  const soil = player.y < 165 ? '冻硬黏重，开挖偏难'
    : player.y < 330 ? '黄土夹碎石，开挖难度中等'
    : '河谷松软沃土，易开挖';
  const softScore = player.y >= 330 ? 2 : player.y >= 165 ? 1 : 0; // 0硬 1中 2软
  // 附近有没有 spring（判断是否低洼近水，真实资源）
  let nearSpringM = 9999;
  for (const res of state.resources) {
    if (res.subtype !== 'spring') continue;
    const d = explore.distancePx(player.x, player.y, res.x + 8, res.y + 8) * pxPerM;
    if (d < nearSpringM) nearSpringM = Math.round(d);
  }
  const nearWater = nearSpringM < 250;
  const slope = Math.round(6 + detRand(player.x * 0.23 + player.y * 0.61 + h) * 16);
  const valley = nearWater && slope < 16; // 近水且坡缓 = 低洼谷地

  // 普通玩家：系统直接给结论
  if (!isVeteranScout(player)) {
    const ok = softScore >= 1 && valley;
    const lines = [ok
      ? `你四下查看：这里低洼背风、土层松软，像是个适合挖陷阱的地方。`
      : `你四下查看：这里${softScore >= 1 ? '地势偏陡或离水远' : '地太硬'}，挖陷阱不太合适。`];
    return { ok: true, action: 'scout', title: '【踏勘】', lines, ...observe(playerId) };
  }

  // 高阶：原始地形观测，不直接说"适合挖陷阱"
  const lines = [
    `坐标：X${Math.round(player.x)} Y${Math.round(player.y)}`,
    `所在：${region}（海拔按地势约 ${Math.round(420 - player.y * 0.5)}m）`,
    `坡度：${slope}°`,
    `土层：${soil}`,
    `最近水源：${nearWater ? `约 ${nearSpringM}m` : '300m 内未见水源'}`,
    `地势：${valley ? '低洼谷地，易汇水' : '坡上或高台，不易存水'}`,
    `背风：北侧地势较高，冬季北风可挡`,
    '— 原始地形数据，是否设阱需结合土层、坡度、水源、兽道自行判断 —'
  ];
  return { ok: true, action: 'scout', title: '【地形踏勘观测报告】', lines, ...observe(playerId) };
}

function scoutTrack(playerId) {
  const player = state.players.get(playerId);
  const h = new Date().getHours();
  // 找最近的兽群（真实位置）：100m 内蹄印/兽道可辨
  const pxPerM = explore.PX_PER_METER || 0.2;
  let nearest = null, nearestD = Infinity;
  for (const herd of fauna.state.herds) {
    const d = explore.distancePx(player.x, player.y, herd.x, herd.y);
    if (d < nearestD) { nearestD = d; nearest = herd; }
  }
  const nearestM = nearestD / pxPerM;
  const signRangeM = 100;
  if (!nearest || nearestM > signRangeM) {
    return { ok: true, action: 'scout', title: '【兽迹】', lines: ['这一带没有新鲜兽迹，冻土上只有风刮过的痕迹。'], ...observe(playerId) };
  }
  const dx = nearest.x - player.x, dy = nearest.y - player.y;
  const dirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '向东' : '向西') : (dy > 0 ? '向南' : '向北');
  const isMammoth = nearest.kind === 'mammoth';
  const hoursAgo = Math.round(2 + detRand(nearest.x * 0.13 + nearest.y * 0.31 + h) * 14);
  const lines = isVeteranScout(player) ? [
    `蹄印宽度：${isMammoth ? '约 36cm' : '约 8cm'}`,
    isMammoth ? '蹄印宽大深陷，步幅宽，伴数头大小不一的蹄印' : '蹄印窄小，成群浅痕',
    `痕迹时间：约 ${hoursAgo} 小时前`,
    `方向：${dirName}，直线约 ${Math.round(nearestM)}m；地面保存良好`
  ] : [isMammoth
    ? `冻土上是宽大的蹄印——猛犸象群，大约 ${hoursAgo} 小时前经过，正${dirName}，约 ${Math.round(nearestM)}m 外。`
    : `地上有鹿的蹄印，大约 ${hoursAgo} 小时前经过，正${dirName}。`];
  return { ok: true, action: 'scout', title: isVeteranScout(player) ? '【兽迹观测报告】' : '【兽迹】', lines, ...observe(playerId) };
}

function scoutWind(playerId) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你已经疲惫不堪，辨不清风向，需要先休息。' };
  life.addFatigue(player.life, 1);
  const dirs = ['北风', '西北风', '西风', '南风'];
  const h = new Date().getHours();
  const n = detRand(player.x * 0.53 + player.y * 0.47 + h);
  const wind = dirs[Math.floor(n * dirs.length)];
  const smellTo = wind === '北风' ? '向南' : wind === '西北风' ? '向东南' : wind === '西风' ? '向东' : '向北';
  const lines = isVeteranScout(player) ? [
    `风向：${wind}，弱风`,
    `你的气息${smellTo}飘散，最大传播约 300 米`,
    `若目标在${smellTo}方向，350m 内会嗅到你；逆风靠近则安全`
  ] : [`现在刮${wind}。如果你朝${smellTo}方向靠近猎物，气味容易被察觉。`];
  return { ok: true, action: 'scout', title: isVeteranScout(player) ? '【风向环境面板】' : '【风向】', lines, ...observe(playerId) };
}

function scoutStealth(playerId, arg) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你已经疲惫不堪，连弯腰放轻脚步都做不到，需要先休息。' };
  life.addFatigue(player.life, 3);
  player.stealthed = true;
  const lines = isVeteranScout(player) ? [
    '状态：已压低身形，缓慢移动',
    `地形遮蔽：${detRand(player.x) > 0.5 ? '有灌丛，遮蔽中等' : '开阔地，遮蔽弱'}`,
    '自身暴露半径约 28 米；奔跑会骤升至 110 米',
    '体力持续消耗，不宜久行'
  ] : ['你压低身体，放轻脚步，小心地移动。'];
  return { ok: true, action: 'scout', title: '【潜行】', lines, ...observe(playerId) };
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
  return { ok: true, action: 'scout', title: isVeteranScout(player) ? '【远距离瞭望面板】' : '【瞭望】', lines, ...observe(playerId) };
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
  const slope = Math.round(6 + detRand(seed + 99) * 18);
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
    // 打制石器托管推进（与移动任务独立，离线也由 tick 走完）
    if (player.craft) advanceCraft(player, now, events);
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
  // 托管补给走食物表；hosted 状态下不是保命兜底，仅按需补水（泉水一次 +50，足够）
  life.applyFood(player.life, 'spring');
}

/** 托管采食回调：到达浆果丛后吃到七成饱或采空为止（规则与玩家采集一致） */
function caretakerEat(playerId, resId) {
  const player = state.players.get(playerId);
  const res = state.resources.find(r => r.id === resId);
  if (!player || !res || res.subtype !== 'berry') return;
  let guard = 0;
  while (player.life.hunger < 70 && res.stock > 0 && guard++ < 10) {
    res.stock--;
    // 托管只吃无毒浆果（保命，不冒险误食毒果）
    life.applyFood(player.life, 'berry');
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

// ============ 生命 tick（每 60 秒由 index.js 调用） ============
// 对全体角色推进 24h 仿真生命体系。
// 离线角色视为托管中（hosted=true）→ 保命最低托管：维持饥/渴≥50、睡眠/健康回满，绝不致死。
// 只有在线且被玩家 neglect 的角色，才会因饥渴/暴露/病痛而真死。
// @returns {Array<object>} 本 tick 内新死亡的角色（含 .life.deathCause）
// 采用"补算"语义：每个角色按 now - lastTick 推进。配合动作即时刷新（life.refresh 会把 lastTick 推到 now），
// 无论 1 小时周期还是动作触发，都不会重复计时。
function tickLife() {
  const night = explore.isNight();
  const now = Date.now();
  const newlyDead = [];
  for (const p of state.players.values()) {
    if (p.life.dead) continue;
    const hosted = !p.online;                 // 离线 = 托管中 = 保命兜底
    const inShelter = !!p.life.inShelter || inCave(p.x, p.y);
    life.tickLife(p.life, now - (p.life.lastTick || now), { night, inShelter, hosted });
    if (p.life.dead) newlyDead.push(p);
  }
  return newlyDead;
}

// ============ 初始化 ============
function init() {
  loadMap();
  ensureDirs();
  restoreResources();
  fauna.init();
  loadAllPlayers();
  ensureSeedPlayer();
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
    online: false,
    socket: null,
    task: null,
    inventory: [],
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
  caretaker.start(player);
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
    let saved;
    try { saved = JSON.parse(fs.readFileSync(path.join(PLAYERS_DIR, f), 'utf8')); }
    catch { continue; }
    if (!saved?.id || state.players.has(saved.id)) continue;
    const online = !!saved.online;
    if (!online) {
      // 离线补算代谢（托管保命：hosted=true 不致死）
      const offlineMs = Date.now() - (saved.offlineSince || saved.lastSeen || Date.now());
      life.tickLife(saved.life, offlineMs, { hosted: true });
      saved.online = false;
      saved.socket = null;
      saved.pendingConfirm = null;
      saved.task = saved.task || null;
      saved.inventory = saved.inventory || [];   // 老存档无背包字段，缺省空
      caretaker.start(saved);
    }
    state.players.set(saved.id, saved);
    loaded++;
  }
  if (loaded) console.log(`[world] 已加载 ${loaded} 名角色存档（含离线托管中角色）`);
}

/**
 * 武器材料采集：pebble=河床卵石（不枯竭），flint=山体燧石（有限再生）
 */
function gatherMaterial(playerId, kind) {
  const player = state.players.get(playerId);
  if (player.life.fatigue > 85) return { ok: false, error: '你太累了，弯腰捡不动东西，先歇着。' };
  const res = state.resources.find(r => r.subtype === kind);
  if (!res) return { ok: false, error: '这里没有可采的材料。' };
  const d = Math.hypot(player.x - res.x, player.y - res.y) * explore.PX_PER_METER;
  if (d > 30) return { ok: false, error: `离「${res.name}」还有约 ${Math.round(d)}m，走过去再采。` };
  player.materials = player.materials || { pebble: 0, flint: 0 };
  if (kind === 'flint' && res.stock <= 0) {
    return { ok: false, error: '这处燧石已被敲得七零八落，露在外面的差不多了，过些日子风化出新的再来。' };
  }
  player.materials[kind] += 1;
  if (kind === 'flint') res.stock = Math.max(0, res.stock - 1); // 卵石为冲积补淤，不扣
  life.addFatigue(player.life, 2);
  const isScout = player.role === 'scout';
  const text = kind === 'pebble'
    ? (isScout
      ? `【河滩采石观测】\n你从浅滩捞起一块磨圆的卵石。\n石质：致密，分量趁手，可作锤石/手斧坯。\n河床：卵石层层叠叠、冲积不断——整族上百人来取也够。\n（你带了 ${player.materials.pebble} 块）`
      : `你在河边捡到一块趁手的圆卵石。河滩上这样的石头有的是，够全族打造工具。（现在 ${player.materials.pebble} 块）`)
    : (isScout
      ? `【燧石开采观测】\n你在岩壁上敲下一块燧石。\n石质：贝壳状断口，可打出锋利石刃。\n露头：本处有限，采一点少一点，靠风化缓慢补充。\n（你带了 ${player.materials.flint} 块）`
      : `你从岩壁上敲下一块燧石，能打出锋利的石刃。（现在 ${player.materials.flint} 块）`);
  return { ok: true, action: 'scout', title: kind === 'pebble' ? '【采石】' : '【取燧石】', lines: [text], ...observe(playerId) };
}

// ============ 打制石斧（托管等待，1:1 真实工时）============
// 用料：2 卵石（锤石+斧坯）+ N 燧石打刃；开工扣料扣体力，工序节点按概率崩裂废品，
// 崩了真实再耗一卵石一燧石；完工按崩的次数给 quality（0崩=fine / 1=fair / 2+=rough）。
function craftStoneAxe(playerId) {
  const player = state.players.get(playerId);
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
  player.materials = player.materials || { pebble: 0, flint: 0 };
  const m = player.materials;
  if (m.pebble < AXE_PEBBLE_NEED || m.flint < AXE_FLINT_NEED) {
    const miss = [];
    if (m.pebble < AXE_PEBBLE_NEED) miss.push(`还差 ${AXE_PEBBLE_NEED - m.pebble} 块卵石——去南边河边浅滩捡，圆石头磨得趁手，取之不尽。`);
    if (m.flint < AXE_FLINT_NEED) miss.push(`还差 ${AXE_FLINT_NEED - m.flint} 块燧石——去西边岩壁露头敲，贝壳状断口的那种才打得了刃。`);
    return { ok: false, error: `打石斧要 2 块卵石（一块做锤石、一块做斧坯）加 ${AXE_FLINT_NEED} 块燧石打刃口。` + miss.join('') };
  }
  // 开工：先扣所用材料，再扣体力
  m.pebble -= AXE_PEBBLE_NEED;
  m.flint -= AXE_FLINT_NEED;
  life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
  life.addFatigue(player.life, AXE_START_FATIGUE);
  player.craft = {
    type: 'stone_axe',
    startedAt: Date.now(),
    durationMs: AXE_CRAFT_MS / TIME_SCALE,
    stage: 0,            // 已跨过的工序节点数
    spendPebble: AXE_PEBBLE_NEED,
    spendFlint: AXE_FLINT_NEED,
    failures: 0
  };
  savePlayer(player);
  const lines = player.role === 'scout' ? craftStartScout() : craftStartMember();
  return { ok: true, action: 'scout', title: '【打制石斧】', lines, ...observe(playerId) };
}

/** tick 推进打制：跨工序节点（可能崩裂废品），到点完工 */
function advanceCraft(player, now, events) {
  const c = player.craft;
  const progress = Math.min(1, (now - c.startedAt) / c.durationMs);
  // 坐着挥锤，比走路省力：缓慢积劳
  life.addFatigue(player.life, 0.01);
  player.life.inShelter = inCave(player.x, player.y);

  while (c.stage < AXE_STAGES.length && progress >= AXE_STAGES[c.stage].at) {
    const st = AXE_STAGES[c.stage];
    if (Math.random() < AXE_FAIL_CHANCE) {
      c.failures += 1;
      player.materials = player.materials || { pebble: 0, flint: 0 };
      if (player.materials.pebble >= 1 && player.materials.flint >= 1) {
        player.materials.pebble -= 1;
        player.materials.flint -= 1;
        c.spendPebble += 1;
        c.spendFlint += 1;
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

/** 完工：成功则把石斧 push 进背包并落盘；失败则叙事废料 */
function finishCraft(player, now, events, result) {
  const c = player.craft;
  let axe = null;
  let quality = null;
  if (result.ok) {
    quality = c.failures === 0 ? 'fine' : (c.failures === 1 ? 'fair' : 'rough');
    axe = { type: 'stone_axe', craftedAt: now, quality, edge: AXE_EDGE[quality] };
    player.inventory = player.inventory || [];
    player.inventory.push(axe);
  }
  player.craft = null;
  savePlayer(player);
  const { title, lines } = craftFinishLines(player, result, quality);
  // 离线完工：写进育婴日志，回归简报回放（在线则另由 socket 推送）
  life.recordLifeEvent(player.life, 'event', `${title} ${lines.join(' / ')}`);
  events.push({ player, type: 'craft', title, lines, ...observe(player.id) });
}

// ---- 双档文案（member 直白叙事；scout 给工艺原始观测，无数值加成）----
function craftStartMember() {
  return [
    '你在背风的石壁下坐定，把一块圆卵石垫在膝头当砧，另一块握在手里做锤。',
    '面前摊开三块燧石——打刃口用。你深吸一口气，第一锤落下去。',
    '这一打要剥坯、修形、开刃，得大半天工夫。你人在，它在你手里一点点成形；你走开，活也搁在这儿，回来接着拿。'
  ];
}
function craftStartScout() {
  return [
    '【打制工艺记录】',
    '你选定一块致密卵石作坯，另一块分量趁手的圆石作锤；膝头垫软皮当砧。',
    '打片策略：沿脊线两侧交替下打，控制角度在三四十度，求连续贝壳状断口。',
    '待料：燧石三块，专取断口平直者打刃。——开工，工时约大半天。'
  ];
}
function craftStageLines(player, st) {
  const isScout = player.role === 'scout';
  const map = isScout ? {
    '剥毛坯': '【工序】剥毛坯。重锤沿脊线交替下打，剥下的石片厚薄初匀，坯体轮廓初现，尚未修型。',
    '修形':   '【工序】修形。翻面轻敲，控制打片深浅；坯体两面对称度尚可，脊线略偏。',
    '打刃':   '【工序】打刃。沿刃口轻敲细琢，石片沿贝壳状断口连续剥落，刃线初成。'
  } : {
    '剥毛坯': '几下重锤下去，卵石的圆肚子剥出了一个粗坯的轮廓。',
    '修形':   '你换成轻敲，把坯子两面修出对称的弧度，越看越像个样子。',
    '打刃':   '最后对着刃口轻敲细琢，石片层层剥落，露出一道锋利的边。'
  };
  return { title: '【打制石斧】', lines: [map[st.name] || `你在打制${st.name}。`] };
}
function craftFailureLines(player, st) {
  const isScout = player.role === 'scout';
  const text = isScout
    ? `【废品记录】${st.name}：锤石落点贴近脊线、角度偏陡，一石片整片沿断口崩脱，刃向走偏——此坯刃口收不直，弃用。另取一坯重来（又耗一卵石、一燧石）。`
    : `咔——一锤重了，石片顺着纹裂崩出去，这块${st.name}的坯整个裂作两半，不能用了。你叹口气，从剩下的石头里另取一块，从头再来。`;
  return { title: '【崩了】', lines: [text] };
}
function craftStatusLine(player) {
  const names = ['剥毛坯', '修形', '打刃', '装柄'];
  const stageName = names[Math.min(player.craft.stage, names.length - 1)];
  return `你正坐在石壁下打这把石斧，眼下在${stageName}。崩过 ${player.craft.failures} 次。`;
}
function craftFinishLines(player, result, quality) {
  const isScout = player.role === 'scout';
  if (!result.ok) {
    const text = isScout
      ? '【停工】续料已尽：卵石、燧石皆空，最后这一坯再无第二块石头接得上。残坯弃置，工时与料皆废。'
      : '最后一下还没敲下去，你摸摸腰间——卵石和燧石都空了。这把斧坯搁在膝头，再没有第二块石头接得上。你把残坯踢到一边，白忙了半日。';
    return { title: '【打制未成】', lines: [text] };
  }
  const byQ = isScout ? {
    fine:  '【成品观测】精打。打片角度控制均匀，贝壳状断口连贯，刃线如弧，几无崩缺。刃口：月弧光洁。',
    fair:  '【成品观测】修打。两面打片角度较稳，断口平整，刃线连续；局部小崩缺。刃口：平直有小缺。',
    rough: '【成品观测】粗打。打片深浅不一，断口参差，刃线几处崩缺；锤痕杂乱。刃口：参差多崩口。'
  } : {
    fine:  '石斧打成了。刃口如月弧，两面弧度匀净，锤痕都收得干净——这是件拿得出手的家伙。你把它别在腰间。',
    fair:  '石斧打成了。两面敲得齐整，刃口平直，拿在手里沉而不飘。你把它别在腰间。',
    rough: '石斧打成了。刃口还参差不齐，握柄处也磨得粗粝——是块能使、但不算体面的家伙。你把它别在腰间。'
  };
  return { title: '【石斧成了】', lines: [byQ[quality]] };
}

/**
 * 处理跟踪事件：完成时把夜栖地写进该角色私有地图，并把当日有用信息落独立文件。
 * （发邮箱/微信需 SMTP 与玩家联系方式，当前未接入；文件已落盘，后续可挂定时发送。）
 */
function applyTrackingEvent(ev) {
  const p = ev.player;
  if (ev.mark && !p.marks.confirmed.some(m => m.id === ev.mark.id)) {
    p.marks.confirmed.push(ev.mark);
    savePlayer(p);
  }
  try {
    fs.mkdirSync(DAILY_DIR, { recursive: true });
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const file = path.join(DAILY_DIR, `${day}.md`);
    const stamp = d.toTimeString().slice(0, 8);
    fs.appendFileSync(file, `\n## [${stamp}] ${p.name}（${p.role}）· 象群跟踪\n${ev.text}\n`, 'utf8');
  } catch (e) { /* 落盘失败不影响游戏 */ }
}

module.exports = {
  init,
  state,
  CANVAS_W, CANVAS_H,
  getShelter: () => state.shelter,
  enterWorld, leaveWorld, observe,
  command, confirmEvent, cancelTask,
  tickTasks, tickCaretaker, tickLife, nightPatrol, advanceResources, flushOnlinePlayers,
  tickTracking: (players) => tracking.tickTracking(players),
  applyTrackingEvent,
  tickConstruction: (players) => construction.tickConstruction(players),
  applyConstructionEvent: (ev) => construction.applyConstructionEvent(ev),
  appendLog, readLogFile,
  describeFoodState,
  saveResources, savePlayer,
  SEED_PLAYER_ID: SEED_PLAYER.id
};
