// explore.js - MUD 文字探索系统
// 核心：随机落地、可视范围报告（双层）、文字指令托管移动、事件暂停、经验地图
// v1：规则模板生成；v2 预留 AI 托管接口（自然语言 → 标准指令）

const PX_PER_METER = 5;              // 比例尺：1px = 5m
const WALK_SPEED_MPS = 4000 / 3600;  // 平地行走速度 4km/h ≈ 1.11 m/s
const VISIBLE_RANGE_M = 50;          // 可视范围 50m = 10px
const EVENT_CHECK_INTERVAL_MS = 5000; // 托管期间每 5 秒检查一次路径事件
const CONFIRM_TIMEOUT_MS = 30000;    // 事件确认超时 30 秒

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
  if (!direction) return { error: '未识别方向，请使用：东/南/西/北/东南/东北/西南/西北' };

  const durationMs = parseDuration(raw);
  const purpose = parsePurpose(raw);
  const is托管 = raw.includes('托管') || durationMs > 0;

  return { direction, durationMs, purpose, is托管 };
}

/**
 * 计算移动终点坐标
 */
function computeEndPoint(startX, startY, direction, durationMs) {
  const dir = DIRECTIONS[direction];
  const seconds = durationMs / 1000;
  const distanceMeters = WALK_SPEED_MPS * seconds;
  const distancePx = distanceMeters / PX_PER_METER;
  // 斜方向归一化
  const len = Math.sqrt(dir.dx * dir.dx + dir.dy * dir.dy);
  const nx = dir.dx / len;
  const ny = dir.dy / len;
  return {
    x: startX + nx * distancePx,
    y: startY + ny * distancePx,
    distanceMeters: Math.round(distanceMeters)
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
 * @returns {tactical: string[], survival: string[]}
 */
function generateVisibleReport(x, y, elements, regions) {
  const tactical = [];
  const survival = [];
  const rangePx = VISIBLE_RANGE_M / PX_PER_METER;
  // elements 可能是 Map（game.js 内部）或数组（序列化后），统一转数组
  const arr = Array.isArray(elements) ? elements : [...elements.values()];

  // 地形研判
  const region = getRegionAt(x, y, regions);
  if (region) {
    const tag = region.properties?.tag || region.name;
    tactical.push(`所在区域：${tag}`);
    if (region.type === 'region_north') {
      survival.push('北境冻土高原，气温低，注意保暖。');
    } else if (region.type === 'region_mid') {
      survival.push('中部荒原过渡带，地势相对平缓。');
    } else if (region.type === 'region_south') {
      survival.push('南境白山黑水，水资源相对丰富。');
    }
  }

  // 地势判断
  if (y < 160) {
    tactical.push('地势：北高南低，你位于高地');
    survival.push('从高处往低洼处走，更容易找到水源。');
  } else if (y > 320) {
    tactical.push('地势：低洼地带');
    survival.push('低洼处容易积水，注意脚下是否有渗水。');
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
    const angle = Math.atan2(ey - y, ex - x) * 180 / Math.PI;
    const dirName = angleToDirection(angle);

    const elType = el.subtype || el.type;
    switch (elType) {
      case 'spring':
        if (dist <= rangePx * 1.5) {
          tactical.push(`方位 ${dirName}，约 ${distMeters}m：发现泉眼，水声清晰。`);
          survival.push('找到水源了！可以直接饮水补充润泽度。');
        } else {
          tactical.push(`方位 ${dirName}：隐约听到水流声。`);
          survival.push('听到水声说明附近有水源，朝那个方向走。');
        }
        break;
      case 'berry':
        if (dist <= rangePx * 1.5) {
          tactical.push(`方位 ${dirName}，约 ${distMeters}m：浆果丛，果实可见。`);
          survival.push('浆果可以充饥，但吃多了会腹泻。');
        } else {
          tactical.push(`方位 ${dirName}：植被颜色偏深，可能有浆果。`);
          survival.push('植被茂密、颜色深的地方往往有浆果或水源。');
        }
        break;
      case 'flint':
        if (dist <= rangePx * 1.5) {
          tactical.push(`方位 ${dirName}，约 ${distMeters}m：灰白色碎石矿脉。`);
          survival.push('敲击能划出火星的是燧石，可用来取火和打制石器。');
        } else {
          tactical.push(`方位 ${dirName}：地面碎石较多。`);
          survival.push('碎石多的地方可能有燧石，捡几块敲敲看。');
        }
        break;
      case 'wood':
        if (dist <= rangePx * 1.5) {
          tactical.push(`方位 ${dirName}，约 ${distMeters}m：枯木堆。`);
          survival.push('干柴是过冬和取火的重要物资。');
        }
        break;
      case 'bush':
        tactical.push(`方位 ${dirName}：灌木丛。`);
        survival.push('灌木丛可能藏有小动物，也能挡风。');
        break;
      case 'rock':
        tactical.push(`方位 ${dirName}：岩石。`);
        survival.push('大岩石背风处可以暂时躲避寒流。');
        break;
      case 'pit':
        if (el.state === 'armed') {
          tactical.push(`方位 ${dirName}：已布设的陷阱。`);
        } else {
          tactical.push(`方位 ${dirName}：天然凹地。`);
          survival.push('凹地可以改造为陷阱。');
        }
        break;
    }
  }

  // 如果可视范围内什么都没有
  if (nearby.length === 0) {
    tactical.push('视野内无明显地标，地势开阔。');
    survival.push('开阔地带视野好，但也容易暴露自己。');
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
 * 生成随机落地位置（排除岩洞区域）
 */
function randomSpawnPosition(mapW, mapH, caveArea) {
  let x, y;
  let attempts = 0;
  do {
    x = Math.floor(20 + Math.random() * (mapW - 40));
    y = Math.floor(20 + Math.random() * (mapH - 40));
    attempts++;
  } while (
    caveArea &&
    x >= caveArea.x && x <= caveArea.x + caveArea.width &&
    y >= caveArea.y && y <= caveArea.y + caveArea.height &&
    attempts < 50
  );
  return { x, y };
}

/**
 * 检查路径上是否有可发现的元素（用于托管事件触发）
 * 返回发现的元素列表
 */
function checkPathEvents(startX, startY, endX, endY, elements, alreadyFoundIds) {
  const found = [];
  const rangePx = VISIBLE_RANGE_M / PX_PER_METER;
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
    spring: { name: '泉眼', hint: '可以饮水补充润泽度。' },
    berry: { name: '浆果丛', hint: '可以采集浆果充饥。' },
    flint: { name: '燧石矿脉', hint: '可以采集燧石打制石器。' },
    wood: { name: '枯木堆', hint: '可以拾取柴火。' },
    bush: { name: '灌木丛', hint: '可以搜索小动物或挡风。' },
    rock: { name: '岩石', hint: '背风处可暂避。' },
    pit: { name: '凹地/陷阱', hint: el.state === 'armed' ? '已布设的陷阱。' : '可改造为陷阱。' }
  };
  const info = typeMap[elType] || { name: el.name || '未知', hint: '' };
  return { name: info.name, hint: info.hint, type: elType, id: el.id };
}

/**
 * 生成托管移动日志（赶路途中）
 */
function generateTravelLog(progress, direction, distanceMeters, elapsedMs) {
  const minutes = Math.round(elapsedMs / 60000);
  const logs = [];
  logs.push(`已向${direction}行进约 ${Math.round(distanceMeters * progress)}m，用时 ${minutes} 分钟。`);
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
