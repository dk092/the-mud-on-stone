// explore.js - MUD 文字探索系统
// 核心：随机落地、可视范围报告（双层）、文字指令托管移动、事件暂停、经验地图
// v1：规则模板生成；v2 预留 AI 托管接口（自然语言 → 标准指令）

const PX_PER_METER = 5;              // 比例尺：1px = 5m
const WALK_SPEED_MPS = 4000 / 3600;  // 平地行走速度 4km/h ≈ 1.11 m/s
const VISIBLE_RANGE_M = 50;          // 白天可视范围 50m = 10px
const NIGHT_RANGE_M = 20;            // 夜间可视范围 20m（洞狼出没时段）
const FIRE_RANGE_M = 40;             // 篝火/洞内火塘旁夜间可视 40m
const EVENT_CHECK_INTERVAL_MS = 5000; // 托管期间每 5 秒检查一次路径事件
const CONFIRM_TIMEOUT_MS = 30000;    // 事件确认超时 30 秒

const physics = require('./physics');

// 沿路径坡度采样基线（米）：朝行进方向前方 200m 取海拔差求真实坡度角。
// physics-ok: 采样基线长度——测量口径（非物理结果量纲）；200m 足够平滑 16px tile 微地形噪声，
//   又短到能代表起步段坡况（与任务书"不要过度复杂"一致）。
const GRADE_LOOKAHEAD_M = 200;

/**
 * 沿行进方向的真实坡度角（°）与上/下坡判定。
 * 用起点与前方一点的海拔差（layers.elev）反算 along-path grade，而非 slopeOf 的粗糙度幅值：
 *   这样沿等高线行走（东西向在北高南低的地势里）算平地，上坡/下坡由 dh 符号自然给出。
 * layers 为运行期惰性 require（layers 顶层 require explore，不能在本模块顶层反向 require）。
 * @returns {{mul:number, restricted:boolean, reason:string, slopeDeg:number, isUphill:boolean}}
 */
function terrainWalkInfo(startX, startY, direction) {
  const dir = DIRECTIONS[direction];
  const flat = { mul: 1, restricted: false, reason: 'flat', slopeDeg: 0, isUphill: false };
  if (!dir) return flat;
  let layers = null;
  try { layers = require('./layers'); } catch { return flat; }
  const len = Math.hypot(dir.dx, dir.dy);
  const nx = dir.dx / len, ny = dir.dy / len;
  const lookPx = GRADE_LOOKAHEAD_M / PX_PER_METER;
  const e0 = layers.elev(startX, startY);
  const e1 = layers.elev(startX + nx * lookPx, startY + ny * lookPx);
  const gradeDeg = Math.atan2(e1 - e0, GRADE_LOOKAHEAD_M) * 180 / Math.PI;
  const isUphill = gradeDeg > 0;
  const t = physics.terrainWalkMul({ slopeDeg: Math.abs(gradeDeg), isUphill });
  return { ...t, slopeDeg: Math.abs(gradeDeg), isUphill };
}

// ============ 昼夜（真实钟点） ============
// 旧石器时代无钟表：按服务器真实钟点划分，18:00-06:00 为夜
function isNight(now = Date.now()) {
  const h = new Date(now).getHours();
  return h >= 18 || h < 6;
}

/** 当前可视范围（米）：夜间 20m，篝火旁（岩洞）40m，白天 50m */
function visibleRangeM({ night = isNight(), shelter = false } = {}) {
  if (!night) return VISIBLE_RANGE_M;
  return shelter ? FIRE_RANGE_M : NIGHT_RANGE_M;
}

// 八方向向量（Canvas 坐标系：x 右为正，y 下为正）
const DIRECTIONS = {
  '东':   { dx: 1,  dy: 0,  angle: 90 },
  '南':   { dx: 0,  dy: 1,  angle: 180 },
  '西':   { dx: -1, dy: 0,  angle: 270 },
  '北':   { dx: 0,  dy: -1, angle: 0 },
  '东南': { dx: 1,  dy: 1,  angle: 135 },
  '东北': { dx: 1,  dy: -1, angle: 45 },
  '西南': { dx: -1, dy: 1,  angle: 225 },
  '西北': { dx: -1, dy: -1, angle: 315 }
};

const DIRECTION_NAMES = Object.keys(DIRECTIONS);

// 目的类型
const PURPOSES = ['找水', '找食物', '找燧石', '找兽迹', '探索', '找柴火'];

/**
 * 解析方向关键词（长方向名优先匹配，避免"东南"被误判为"东"）
 */
function parseDirection(text) {
  // 先匹配两字方向，再匹配单字方向
  const twoChar = ['东南', '东北', '西南', '西北'];
  for (const name of twoChar) {
    if (text.includes(name)) return name;
  }
  const oneChar = ['东', '南', '西', '北'];
  for (const name of oneChar) {
    if (text.includes(name)) return name;
  }
  return null;
}

/**
 * 解析时长（支持"1小时"、"30分钟"、"2小时15分"）
 * 返回毫秒
 */
function parseDuration(text) {
  let ms = 0;
  const hourMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:小时|时|h)/i);
  const minMatch = text.match(/(\d+)\s*(?:分钟|分|m)/i);
  if (hourMatch) ms += parseFloat(hourMatch[1]) * 3600 * 1000;
  if (minMatch) ms += parseInt(minMatch[1], 10) * 60 * 1000;
  return ms || 0;
}

/**
 * 解析目的
 */
function parsePurpose(text) {
  for (const p of PURPOSES) {
    if (text.includes(p)) return p;
  }
  return '探索';
}

/**
 * 解析文字指令
 * 支持格式："向东走1小时，托管，目的找水" / "向北30分钟" / "向东探索"
 */
function parseCommand(text) {
  const raw = text.trim();
  const direction = parseDirection(raw);
  if (!direction) return { error: '你四下张望，辨不出该朝哪儿迈腿——说个方向吧：东、南、西、北，或东南、东北、西南、西北。' };

  const durationMs = parseDuration(raw);
  const purpose = parsePurpose(raw);
  const is托管 = raw.includes('托管') || durationMs > 0;

  return { direction, durationMs, purpose, is托管 };
}

/**
 * 计算移动终点坐标
 * @param {number} startX
 * @param {number} startY
 * @param {string} direction 方向名（DIRECTIONS 的键）
 * @param {number} durationMs 走了多久
 * @param {number} [speedMul] 速度倍率（默认 1）。拖着重物时 <1：同样时长走得更短。
 *   现实依据：拖曳行军 16–24km/日 ≈ 2–3km/h，约为空身 4km/h 的 0.6 倍。
 * @returns {{x:number, y:number, distanceMeters:number, terrain:object}}
 *   内部自动取沿路径坡度（terrainWalkInfo），与 speedMul 乘法叠加：
 *   effectiveMul = speedMul × terrain.mul。terrain.restricted=true 表示超陡限行。
 */
function computeEndPoint(startX, startY, direction, durationMs, speedMul) {
  const dir = DIRECTIONS[direction];
  const mul = (typeof speedMul === 'number' && speedMul > 0) ? speedMul : 1;
  const terrain = terrainWalkInfo(startX, startY, direction);
  const effectiveMul = mul * terrain.mul;
  const seconds = durationMs / 1000;
  const distanceMeters = WALK_SPEED_MPS * effectiveMul * seconds;
  const distancePx = distanceMeters / PX_PER_METER;
  // 斜方向归一化
  const len = Math.sqrt(dir.dx * dir.dx + dir.dy * dir.dy);
  const nx = dir.dx / len;
  const ny = dir.dy / len;
  return {
    x: startX + nx * distancePx,
    y: startY + ny * distancePx,
    distanceMeters: Math.round(distanceMeters),
    terrain
  };
}

/**
 * 计算两点距离（像素）
 */
function distancePx(x1, y1, x2, y2) {
  return Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
}

/**
 * 获取坐标所在区域
 */
function getRegionAt(x, y, regions) {
  for (const r of regions) {
    if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
      return r;
    }
  }
  return null;
}

/**
 * 生成可视范围报告（双层：战术 + 生存提示）
 * @param {number} x - 玩家坐标 x
 * @param {number} y - 玩家坐标 y
 * @param {Array} elements - 房间元素列表
 * @param {Array} regions - 地图区域
 * @param {object} [opts] - { night: boolean, shelter: boolean }
 * @returns {tactical: string[], survival: string[]}
 */
function generateVisibleReport(x, y, elements, regions, opts = {}, rel = null) {
  const tactical = [];
  const survival = [];
  const rangePx = visibleRangeM(opts) / PX_PER_METER;
  // elements 可能是 Map（game.js 内部）或数组（序列化后），统一转数组
  const arr = Array.isArray(elements) ? elements : [...elements.values()];

  // 相对方位：若调用方传入 rel.relativize(ex,ey)，用相对玩家身体的词；否则退化到绝对罗盘词
  const word = (ex, ey) => {
    if (rel && typeof rel.relativize === 'function') return rel.relativize(ex, ey);
    const a = Math.atan2(ey - y, ex - x) * 180 / Math.PI;
    return angleToDirection(a) + '方';
  };

  // 天色（昼夜：真实钟点）
  if (opts.night) {
    tactical.push(opts.shelter
      ? '夜色浓稠，但火塘余烬映亮洞壁，十来步内能看清东西。'
      : '夜色浓稠，除了星光什么都看不真切。');
    survival.push(opts.shelter
      ? '洞里还安全些；真要出去，得结伴，火种别灭。'
      : '入夜后走远路极容易迷路，洞狼也会在黑暗中窥伺。');
  } else {
    tactical.push('天光大亮，远处的轮廓都能看清。');
  }

  // 地形研判（分区字段：elevation / water / landmark_density）
  const region = getRegionAt(x, y, regions);
  if (region) {
    const tag = region.properties?.tag || region.tag || region.name;
    tactical.push(`所在区域：${tag}`);
    if (region.type === 'region_north') {
      survival.push('北边的地冻得硬，风像刀子。多拢点草往腰里塞。');
    } else if (region.type === 'region_mid') {
      survival.push('这里地势平，跑起来顺。');
    } else if (region.type === 'region_south') {
      survival.push('南边山青水多，渴不着。');
    }
    // 分区属性驱动的生存提示（map.json regions.properties）
    const props = region.properties || {};
    const water = props.water?.value || props.water;
    if (water === 'sparse') survival.push('这一片水少，见着水洼别急着泼。');
    if (water === 'rich') survival.push('草肥水多的地方鱼多，不过来喝水的不止鱼。');
  }

  // 地势判断
  if (y < 160) {
    tactical.push('地势：北高南低，你位于高地');
    survival.push('往下走准能找着水，这是爹教的。');
  } else if (y > 320) {
    tactical.push('地势：低洼地带');
    survival.push('这地方容易积水，脚底下说不定有渗的。');
  } else {
    tactical.push('地势：中部缓坡');
  }

  // 扫描可视范围内的元素
  const nearby = arr.filter(el => {
    const ex = el.x + (el.width || 16) / 2;
    const ey = el.y + (el.height || 16) / 2;
    return distancePx(x, y, ex, ey) <= rangePx * 2; // 稍放宽，便于发现线索
  });

  for (const el of nearby) {
    const ex = el.x + (el.width || 16) / 2;
    const ey = el.y + (el.height || 16) / 2;
    const dist = distancePx(x, y, ex, ey);
    const distMeters = Math.round(dist * PX_PER_METER);

    const elType = el.subtype || el.type;
    switch (elType) {
      case 'spring':
        if (dist <= rangePx * 1.5) {
          tactical.push(`${word(ex, ey)}，水声清晰——泉眼就在不远。`);
          survival.push('找着水了——伏下去先解渴再说。');
        } else {
          tactical.push(`${word(ex, ey)}隐约有水流声。`);
          survival.push('有水响，跟着声儿走。');
        }
        break;
      case 'berry':
        if (dist <= rangePx * 1.5) {
          tactical.push(`${word(ex, ey)}灌木丛里，果实隐约可见。`);
          survival.push('这玩意儿能垫肚子，不过上次吃多了拉了两天。');
        } else {
          tactical.push(`${word(ex, ey)}植被颜色偏深。`);
          survival.push('草密色深的地方，不是有果就是有水。');
        }
        break;
      case 'flint':
        if (dist <= rangePx * 1.5) {
          tactical.push(`${word(ex, ey)}有灰白色碎石，像是矿脉。`);
          survival.push('能敲出火星的石头是燧石——取火、打家伙全靠它。');
        } else {
          tactical.push(`${word(ex, ey)}地面碎石较多。`);
          survival.push('碎石多的地方兴许藏燧石，捡两块敲敲。');
        }
        break;
      case 'wood':
        if (dist <= rangePx * 1.5) {
          tactical.push(`${word(ex, ey)}有枯木堆。`);
          survival.push('枯木头是过冬的家底，别嫌沉。');
        }
        break;
      case 'bush': {
        const night = opts.night;
        if (night && Math.random() < 0.4) {
          tactical.push(`${word(ex, ey)}灌木丛里有窸窸窣窣的响动。`);
          survival.push('夜里灌木里的动静——多半是小动物，也可能是别的。走近前先扔块石头试试。');
        } else {
          tactical.push(`${word(ex, ey)}有一片灌木丛。`);
          survival.push('灌木底下说不定躲着兔子或獾——蹲下来扒扒看。');
        }
        break;
      }
      case 'fish':
        tactical.push(`${word(ex, ey)}水边有鱼群翻动的银光。`);
        survival.push('回水湾的鱼多，手伸进水里别动——不过惊着了鱼要等老半天才能回来。');
        break;
      case 'rock':
        tactical.push(`${word(ex, ey)}有大块岩石。`);
        survival.push('大石头背面挡风，先蹲会儿。');
        break;
      case 'pit':
        if (el.state === 'armed') {
          tactical.push(`${word(ex, ey)}是已布设的陷阱。`);
        } else {
          tactical.push(`${word(ex, ey)}有一个天然凹地。`);
          survival.push('这坑挺规整，往里边插几根削尖的木橛子就能当陷阱。');
        }
        break;
    }
  }

  // 如果可视范围内什么都没有
  if (nearby.length === 0) {
    tactical.push('视野内无明显地标，地势开阔。');
    survival.push('看得远，但也容易被看见——别直愣愣站着。');
  }

  return { tactical, survival };
}

/**
 * 角度转方向名
 */
function angleToDirection(angle) {
  // angle: -180 ~ 180，0 = 东（Canvas x 正方向）
  // 转为 0~360
  let a = angle;
  if (a < 0) a += 360;
  const dirs = [
    { name: '东',   range: [337.5, 22.5] },
    { name: '东南', range: [22.5, 67.5] },
    { name: '南',   range: [67.5, 112.5] },
    { name: '西南', range: [112.5, 157.5] },
    { name: '西',   range: [157.5, 202.5] },
    { name: '西北', range: [202.5, 247.5] },
    { name: '北',   range: [247.5, 292.5] },
    { name: '东北', range: [292.5, 337.5] }
  ];
  for (const d of dirs) {
    if (a >= d.range[0] && a < d.range[1]) return d.name;
    if (d.range[0] > d.range[1] && (a >= d.range[0] || a < d.range[1])) return d.name;
  }
  return '未知';
}

/**
 * 生成随机落地位置
 * @param {number} mapW
 * @param {number} mapH
 * @param {Object|null} caveArea - 旧兼容（单洞矩形），传 null 表示无禁入
 * @param {Object} [opts]
 * @param {Array} [opts.anchors] - 锚点数组 [{x,y}]，若提供则在锚点中随机选一个作为中心
 * @param {number} [opts.radius] - 在锚点附近 radius px 范围内随机（默认 200）
 * @param {Array} [opts.excludeRects] - 禁入矩形列表 [{x,y,width,height}]
 */
function randomSpawnPosition(mapW, mapH, caveArea, opts) {
  opts = opts || {};
  let x, y;
  const excludeRects = opts.excludeRects || (caveArea ? [caveArea] : []);

  if (opts.anchors && opts.anchors.length > 0) {
    // 锚点模式：在锚点附近 radius px 内随机
    // 安全钳制（防 Math.random=1 之类的确定性注入导致越界）
    const idx = Math.min(opts.anchors.length - 1, Math.floor(Math.random() * opts.anchors.length));
    const anchor = opts.anchors[idx] || opts.anchors[0];
    if (!anchor) {
      // 极端兜底：anchor 异常 → 退回全局随机
      let attempts = 0;
      do {
        x = Math.floor(20 + Math.random() * (mapW - 40));
        y = Math.floor(20 + Math.random() * (mapH - 40));
        attempts++;
      } while (inAnyRect(x, y, excludeRects) && attempts < 50);
      return { x, y };
    }
    const radius = opts.radius || 200;
    let attempts = 0;
    do {
      const angle = Math.random() * Math.PI * 2;
      const r = Math.random() * radius;
      x = Math.floor(anchor.x + Math.cos(angle) * r);
      y = Math.floor(anchor.y + Math.sin(angle) * r);
      x = Math.max(20, Math.min(mapW - 20, x));
      y = Math.max(20, Math.min(mapH - 20, y));
      attempts++;
    } while (inAnyRect(x, y, excludeRects) && attempts < 50);
  } else {
    let attempts = 0;
    do {
      x = Math.floor(20 + Math.random() * (mapW - 40));
      y = Math.floor(20 + Math.random() * (mapH - 40));
      attempts++;
    } while (inAnyRect(x, y, excludeRects) && attempts < 50);
  }
  return { x, y };
}

function inAnyRect(x, y, rects) {
  for (const r of rects || []) {
    if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) return true;
  }
  return false;
}

/**
 * 检查路径上是否有可发现的元素（用于托管事件触发）
 * @param {number} [rangeM] - 发现半径（米），默认白天可视范围；夜间托管传 20
 * 返回发现的元素列表
 */
function checkPathEvents(startX, startY, endX, endY, elements, alreadyFoundIds, rangeM) {
  const found = [];
  const rangePx = (rangeM ?? VISIBLE_RANGE_M) / PX_PER_METER;
  const arr = Array.isArray(elements) ? elements : [...elements.values()];
  for (const el of arr) {
    if (alreadyFoundIds.includes(el.id)) continue;
    const ex = el.x + (el.width || 16) / 2;
    const ey = el.y + (el.height || 16) / 2;
    // 点到线段的距离
    const dist = pointToSegmentDistance(ex, ey, startX, startY, endX, endY);
    if (dist <= rangePx * 1.5) {
      found.push(el);
    }
  }
  return found;
}

/**
 * 点到线段距离
 */
function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.sqrt((px - x1) ** 2 + (py - y1) ** 2);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.sqrt((px - cx) ** 2 + (py - cy) ** 2);
}

/**
 * 根据元素类型生成发现事件描述
 */
function describeDiscovery(el) {
  const elType = el.subtype || el.type;
  const typeMap = {
    spring: { name: '泉眼', hint: '有泉水。先蹲下来喝几口。' },
    berry: { name: '浆果丛', hint: '灌木丛里有果实，摘几个垫垫肚子。' },
    flint: { name: '燧石矿脉', hint: '碎石里有燧石，敲两块下来。' },
    wood: { name: '枯木堆', hint: '干木头，扛几根回去烧火。' },
    bush: { name: '灌木丛', hint: '灌木底下可能藏着东西，蹲下来扒扒。' },
    fish: { name: '鱼汛', hint: '水边有鱼群。静静蹲下来伸手试试。' },
    rock: { name: '岩石', hint: '大石头背面挡风。' },
    pit: { name: '凹地/陷阱', hint: el.state === 'armed' ? '这是咱们的陷阱，绕着走。' : '这坑挺规整，能插木橛子。' }
  };
  const info = typeMap[elType] || { name: el.name || '未知', hint: '' };
  return { name: info.name, hint: info.hint, type: elType, id: el.id };
}

/**
 * 生成托管移动日志（赶路途中）
 */
function generateTravelLog(progress, direction, distanceMeters, elapsedMs) {
  const logs = [];
  const howFar = progress < 0.15 ? '不远' : progress > 0.85 ? '很长一段路' : '一段路';
  logs.push(`已经走了${howFar}了。`);
  // 随机生成一些环境感受
  if (progress > 0.3 && progress < 0.4) {
    logs.push('风从侧面吹来，带着泥土和枯草的气味。');
  } else if (progress > 0.6 && progress < 0.7) {
    logs.push('脚下的地势略有起伏，步伐需要放缓。');
  }
  return logs;
}

module.exports = {
  PX_PER_METER,
  WALK_SPEED_MPS,
  VISIBLE_RANGE_M,
  NIGHT_RANGE_M,
  FIRE_RANGE_M,
  isNight,
  visibleRangeM,
  DIRECTIONS,
  DIRECTION_NAMES,
  PURPOSES,
  parseDirection,
  parseDuration,
  parsePurpose,
  parseCommand,
  computeEndPoint,
  distancePx,
  getRegionAt,
  generateVisibleReport,
  angleToDirection,
  randomSpawnPosition,
  checkPathEvents,
  describeDiscovery,
  generateTravelLog,
  pointToSegmentDistance
};
