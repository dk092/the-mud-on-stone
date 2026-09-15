// fauna.js - 共享世界兽群（猎物）
// 兽群与浆果、泉眼一样，是全局唯一世界地图上的实体：有位置、会游荡迁徙、会被玩家惊扰
// 所有玩家看到的是同一群兽、同一片蹄印——围猎（下一轮文字化重做）将是多名玩家角色
// 对同一兽群实体的协作行动；本模块已预留该数据接口（herd 全局唯一 + 情绪/状态字段）
//
// v1 边界：
// - 只做"目击 / 声音 / 踪迹"三层文字呈现与游荡、惊逃、迁徙移动
// - 不做猎杀、数量增减、出生老死（v2）
// - 猛犸象群情绪取自全局 ecology（狩猎压力驱动），与未来围猎难度联动
//
// 持久化：server/.data/world/fauna.json（全局共享）

const fs = require('fs');
const path = require('path');
const ecology = require('./ecology');
const explore = require('./explore');

// ============ 常量 ============
const WORLD_DIR = path.join(__dirname, '.data', 'world');
const FAUNA_FILE = path.join(WORLD_DIR, 'fauna.json');
const MAP_FILE = path.join(__dirname, 'map.json');

const CANVAS_W = 800;
const CANVAS_H = 496;
const MARGIN = 12;                 // 兽群活动边距
const GRAZE_INTERVAL_MS = [1, 4];  // 吃草游荡：换一处目标点的间隔（小时，随机）
const TICK_GUARD = 30;             // 离线补算最大跃迁次数

// 各物种参数（距离均为像素，1px = 5m）
// sight 目击距离 / sound 闻声距离 / sign 见踪迹距离
// speed* 为每分钟移动像素数（1:1 真实时间）
const KINDS = {
  mammoth: {
    label: '猛犸象群',
    roamRadius: 130,
    grazeSpeedPxMin: 1.8,    // 吃草缓行 ≈ 0.15 m/s
    migrateSpeedPxMin: 18,  // 迁徙 ≈ 1.5 m/s
    sight: 20, sound: 48, sign: 95,
    boltTrigger: null
  },
  deer: {
    label: '鹿群',
    roamRadius: 80,
    grazeSpeedPxMin: 3.6,    // 吃草游走 ≈ 0.3 m/s
    boltSpeedPxMin: 36,      // 惊逃 ≈ 3 m/s
    sight: 16, sound: 40, sign: 75,
    boltTrigger: 28,         // 玩家进入 140m 内即惊逃
    boltDistance: [70, 110]
  }
};

// 猛犸象情绪（来自 ecology）→ 目击文字
const MAMMOTH_MOOD_SIGHT = {
  calm:      '象群悠然掀着冻土吃草，幼象被护在队伍中央，看似平静。',
  alert:     '一头母象扬起长鼻朝你这边嗅闻，耳朵展开——象群已经察觉异样。',
  resisting: '几头大公象转身面向你，长牙低垂，前蹄刨地示威，绝不可再靠近。',
  fleeing:   '象群正仓皇向南迁徙，队伍拉得很长，地面微颤。'
};
const MAMMOTH_MOOD_HINT = {
  calm: '象群平静，幼象在中',
  alert: '象群已警觉',
  resisting: '公象示威，极危险',
  fleeing: '象群正在南迁'
};

// ============ 状态 ============
const state = {
  herds: []  // 全局共享兽群
};

// ============ 地图加载 ============
function loadFromMap() {
  try {
    const raw = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
    const layer = raw.layers.find(l => l.name === 'fauna');
    const propsOf = (o) => {
      const p = {};
      for (const it of (o.properties || [])) p[it.name] = it.value;
      return p;
    };
    state.herds = (layer?.objects || []).map(o => {
      const p = propsOf(o);
      const kind = KINDS[o.type] ? o.type : 'deer';
      const cx = o.x + (o.width || 16) / 2;
      const cy = o.y + (o.height || 16) / 2;
      return {
        id: 'herd_' + o.id,
        mapId: o.id,
        kind,
        name: o.name || KINDS[kind].label,
        sizeText: p.size || (kind === 'mammoth' ? '十余头' : '一小群'),
        x: cx, y: cy,
        homeX: cx, homeY: cy,
        roamRadius: Number(p.roam_radius) || KINDS[kind].roamRadius,
        mode: 'grazing',          // grazing 吃草游荡 / fleeing 惊逃 / migrating 迁徙
        targetX: cx, targetY: cy,
        nextMoveAt: Date.now() + Math.floor(Math.random() * 3600 * 1000),
        updatedAt: Date.now()
      };
    });
    console.log(`[fauna] 地图加载：${state.herds.length} 个兽群`);
  } catch (e) {
    console.error('[fauna] 地图加载失败：', e.message);
  }
}

// ============ 持久化 ============
function ensureDir() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

function save() {
  try {
    ensureDir();
    fs.writeFileSync(FAUNA_FILE, JSON.stringify({ savedAt: Date.now(), herds: state.herds }, null, 2));
  } catch (e) {
    console.error('[fauna] 保存失败：', e.message);
  }
}

function restore() {
  if (!fs.existsSync(FAUNA_FILE)) {
    save();
    return;
  }
  try {
    const data = JSON.parse(fs.readFileSync(FAUNA_FILE, 'utf8'));
    const saved = new Map((data.herds || []).map(h => [h.id, h]));
    for (const h of state.herds) {
      const s = saved.get(h.id);
      if (s) Object.assign(h, {
        x: s.x ?? h.x, y: s.y ?? h.y,
        mode: s.mode || 'grazing',
        targetX: s.targetX ?? h.targetX, targetY: s.targetY ?? h.targetY,
        nextMoveAt: s.nextMoveAt || Date.now(),
        updatedAt: s.updatedAt || Date.now()
      });
    }
    // 离线补算：长时间停机后兽群已换过若干处草场
    catchUp(Date.now());
    console.log('[fauna] 兽群位置已恢复并补算离线游荡');
  } catch (e) {
    console.error('[fauna] 恢复失败：', e.message);
  }
}

// ============ 移动 ============
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

/** 季节偏移（真实月份）：冬季（11-3月）游荡中心向北（y-），夏季（5-9月）向南（y+） */
function seasonalOffsetY(now = Date.now()) {
  const m = new Date(now).getMonth() + 1; // 1-12
  if (m >= 11 || m <= 3) return -40;      // 冬：北去
  if (m >= 5 && m <= 9) return 40;        // 夏：南移
  return 0;                               // 4/10 过渡
}

function grazeTarget(h) {
  const ang = Math.random() * Math.PI * 2;
  const r = Math.sqrt(Math.random()) * KINDS[h.kind].roamRadius;
  const seasonY = h.kind === 'mammoth' ? seasonalOffsetY() : 0;
  return {
    x: clamp(h.homeX + Math.cos(ang) * r, MARGIN, CANVAS_W - MARGIN),
    y: clamp(h.homeY + seasonY + Math.sin(ang) * r, MARGIN, CANVAS_H - MARGIN)
  };
}

function migrateTarget(h) {
  // 猛犸逃亡性迁徙：奔赴南境随机点
  return {
    x: MARGIN + Math.random() * (CANVAS_W - MARGIN * 2),
    y: 340 + Math.random() * (CANVAS_H - 350)
  };
}

function stepToward(h, speedPxMin, dtMin) {
  const dx = h.targetX - h.x;
  const dy = h.targetY - h.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const step = speedPxMin * dtMin;
  if (dist <= step || dist === 0) {
    h.x = h.targetX;
    h.y = h.targetY;
    return true; // 抵达目标
  }
  h.x += dx / dist * step;
  h.y += dy / dist * step;
  return false;
}

/**
 * 推进所有兽群（每 60 秒一次，1:1 真实时间）
 * @param {number} now
 * @param {Array<{x:number,y:number}>} onlinePlayers - 在线玩家坐标（用于惊逃判定）
 */
function tick(now = Date.now(), onlinePlayers = []) {
  let changed = false;
  for (const h of state.herds) {
    const cfg = KINDS[h.kind];
    const dtMin = Math.min(5, Math.max(0, (now - (h.updatedAt || now)) / 60000));
    h.updatedAt = now;

    if (h.kind === 'deer') {
      // 玩家靠近 → 惊逃
      if (h.mode !== 'fleeing' && cfg.boltTrigger) {
        let near = null;
        let bestD = cfg.boltTrigger;
        for (const p of onlinePlayers) {
          const d = explore.distancePx(h.x, h.y, p.x, p.y);
          if (d < bestD) { bestD = d; near = p; }
        }
        if (near) {
          const away = Math.atan2(h.y - near.y, h.x - near.x);
          const bolt = cfg.boltDistance[0] + Math.random() * (cfg.boltDistance[1] - cfg.boltDistance[0]);
          h.mode = 'fleeing';
          h.targetX = clamp(h.x + Math.cos(away) * bolt, MARGIN, CANVAS_W - MARGIN);
          h.targetY = clamp(h.y + Math.sin(away) * bolt, MARGIN, CANVAS_H - MARGIN);
          changed = true;
        }
      }
      const arrived = stepToward(h, h.mode === 'fleeing' ? cfg.boltSpeedPxMin : cfg.grazeSpeedPxMin, dtMin);
      if (arrived && h.mode === 'fleeing') {
        // 逃远后安顿：以落点为新的活动中心
        h.mode = 'grazing';
        h.homeX = h.x; h.homeY = h.y;
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      } else if (arrived || now >= h.nextMoveAt) {
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      }
    }

    if (h.kind === 'mammoth') {
      const mood = ecology.getMood();
      if (mood === 'fleeing' && h.mode !== 'migrating') {
        h.mode = 'migrating';
        const t = migrateTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        changed = true;
      } else if (mood !== 'fleeing' && h.mode === 'migrating') {
        h.mode = 'grazing';
        const t = grazeTarget(h);
        h.targetX = t.x; h.targetY = t.y;
        h.nextMoveAt = now + grazingWait();
        changed = true;
      }
      const arrived = stepToward(h, h.mode === 'migrating' ? cfg.migrateSpeedPxMin : cfg.grazeSpeedPxMin, dtMin);
      if (arrived) {
        if (h.mode === 'migrating') {
          // 南迁结束：沿南境继续择处吃草
          h.homeX = h.x; h.homeY = h.y;
          h.mode = ecology.getMood() === 'fleeing' ? 'migrating' : 'grazing';
          const t = h.mode === 'migrating' ? migrateTarget(h) : grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
        } else {
          const t = grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
          h.nextMoveAt = now + grazingWait();
        }
        changed = true;
      }
    }
  }
  if (changed) save();
}

function grazingWait() {
  const [a, b] = GRAZE_INTERVAL_MS;
  return (a + Math.random() * (b - a)) * 3600 * 1000;
}

/** 离线补算：跳过赶路过程，只按"换草场"次数重定位 */
function catchUp(now) {
  let changed = false;
  for (const h of state.herds) {
    let guard = 0;
    while (h.nextMoveAt && now >= h.nextMoveAt && guard++ < TICK_GUARD) {
      const t = h.kind === 'mammoth' && ecology.getMood() === 'fleeing' ? migrateTarget(h) : grazeTarget(h);
      h.x = t.x; h.y = t.y;
      h.targetX = t.x; h.targetY = t.y;
      h.homeX = h.kind === 'deer' ? h.x : h.homeX;
      h.homeY = h.kind === 'deer' ? h.y : h.homeY;
      h.nextMoveAt += grazingWait();
      changed = true;
    }
    if (h.mode === 'fleeing') h.mode = 'grazing'; // 离线已久，惊逃早已结束
    h.updatedAt = now;
  }
  if (changed) save();
}

// ============ 文字呈现 ============
function dirAndMeters(x, y, hx, hy) {
  const d = explore.distancePx(x, y, hx, hy);
  const angle = Math.atan2(hy - y, hx - x) * 180 / Math.PI;
  return { d, meters: Math.round(d * explore.PX_PER_METER), dir: explore.angleToDirection(angle) };
}

/**
 * 观察报告中的兽群内容（目击 / 闻声 / 踪迹 三层）
 * @returns {{tactical:string[], survival:string[]}}
 */
function describeNearby(x, y) {
  const tactical = [];
  const survival = [];
  for (const h of state.herds) {
    const cfg = KINDS[h.kind];
    const { d, meters, dir } = dirAndMeters(x, y, h.x, h.y);

    if (h.kind === 'mammoth') {
      const mood = ecology.getMood();
      if (d <= cfg.sight) {
        tactical.push(`方位${dir}，约 ${meters}m：${h.name}（${h.sizeText}）。${MAMMOTH_MOOD_SIGHT[mood]}`);
        if (mood === 'calm') survival.push('围猎巨兽需多名族人协作配合，单人近群无异于送死。');
        if (mood === 'alert') survival.push('象群警觉时惊扰更难奏效，贸然动手代价惨重。');
        if (mood === 'resisting') survival.push('公牙正在示威——退开，活下来才有下一次围猎。');
        if (mood === 'fleeing') survival.push('象群正在迁徙，尾随也许能找到它们的新草场。');
      } else if (d <= cfg.sound) {
        tactical.push(`方位${dir}：顺风传来低沉的象鸣与胃部隆隆声，间或有树枝折断的脆响。`);
        survival.push('巨兽在附近活动，逆风接近才不易被嗅出。');
      } else if (d <= cfg.sign) {
        tactical.push(`方位${dir}：一道宽阔的兽道，碗大的蹄印与象粪通向${dir}方。`);
        survival.push('新鲜象粪尚有余温说明群走得不远；沿兽道追踪需要耐心。');
      }
    }

    if (h.kind === 'deer') {
      if (d <= cfg.sight) {
        const scene = h.mode === 'fleeing'
          ? '鹿群正惊跃奔逃，白色的臀斑在枯草丛间一闪一闪。'
          : '一小群鹿正低头啃食苔藓，雄鹿偶抬头竖耳，警惕地望向四周。';
        tactical.push(`方位${dir}，约 ${meters}m：${h.name}。${scene}`);
        if (h.mode !== 'fleeing') survival.push('鹿极警觉，靠近要压低身形、借灌木掩护。');
      } else if (d <= cfg.sound) {
        tactical.push(`方位${dir}：几声短促的鹿鸣，接着是枯枝被踩断的轻响。`);
      } else if (d <= cfg.sign) {
        tactical.push(`方位${dir}：地上有羊齿状的小鹿蹄印，混着黑色鹿粪。`);
      }
    }
  }
  return { tactical, survival };
}

/** 托管赶路途中与兽群遭遇（点到行进路线距离） */
function checkPathEvents(startX, startY, endX, endY, alreadyFoundIds) {
  const found = [];
  for (const h of state.herds) {
    if (alreadyFoundIds.includes(h.id)) continue;
    const cfg = KINDS[h.kind];
    const dist = explore.pointToSegmentDistance(h.x, h.y, startX, startY, endX, endY);
    if (dist <= cfg.sight + 6) found.push({ id: h.id, herd: h });
  }
  return found;
}

/** 遭遇面板上的简短提示 */
function sightHint(h) {
  if (h.kind === 'mammoth') return `${h.sizeText}，${MAMMOTH_MOOD_HINT[ecology.getMood()]}`;
  return h.mode === 'fleeing' ? '鹿群正在惊逃' : '鹿群正在吃草';
}

// ============ 预留：多玩家围猎接口（下一轮实现）============
// 围猎数据模型：一次围猎 = 多个玩家角色 + 同一个 herd 实体
// startHunt(herdId, participantIds) → 建立围猎会话、惊扰状态机（平静→警觉→慌乱→分割）
// settleHunt(...) → 成败结算、ecology.onHuntSuccess/onHuntFail、herd 迁徙/情绪联动
// 本轮不实现猎杀交互，仅保证兽群是全局唯一、可被定位与追踪的实体

// ============ 初始化 ============
function init() {
  loadFromMap();
  ensureDirs();
  restore();
}

function ensureDirs() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

module.exports = {
  init,
  state,
  tick,
  save,
  describeNearby,
  checkPathEvents,
  sightHint,
  KINDS
};
