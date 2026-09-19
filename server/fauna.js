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
const { dataRoot } = require('./_dataRoot');

// ============ 常量 ============
const WORLD_DIR = path.join(dataRoot(), 'world');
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
          if (p.online === false) continue; // 离线托管角色不在场，其落点坐标不惊扰兽群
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

      // 救援行为：有被困同伴且未被驱离 → 向坑靠拢
      if (h.mode !== 'migrating' && h.mode !== 'fleeing') {
        const rescueTarget = trapped.find(t =>
          !t.dead && !t.escaped && t.herdId === h.id && t.deterUntil <= now
        );
        if (rescueTarget) {
          const dist = explore.distancePx(h.x, h.y, rescueTarget.x, rescueTarget.y);
          if (dist > 12) {
            // 还没到坑边 → 过去
            h.targetX = rescueTarget.x;
            h.targetY = rescueTarget.y;
            if (h.mode !== 'rescuing') {
              h.mode = 'rescuing';
              changed = true;
            }
          } else {
            // 已在坑边 → 停留救援（target 不变，不移动）
            if (h.mode !== 'rescuing') {
              h.mode = 'rescuing';
              changed = true;
            }
          }
        } else if (h.mode === 'rescuing') {
          // 同伴已死/已逃/已被驱离 → 恢复吃草
          h.mode = 'grazing';
          const t = grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
          h.nextMoveAt = now + grazingWait();
          changed = true;
        }
      }

      const arrived = stepToward(h,
        h.mode === 'migrating' ? cfg.migrateSpeedPxMin :
        h.mode === 'rescuing' ? cfg.grazeSpeedPxMin * 1.2 : cfg.grazeSpeedPxMin,
        dtMin);
      if (arrived) {
        if (h.mode === 'migrating') {
          // 南迁结束：沿南境继续择处吃草
          h.homeX = h.x; h.homeY = h.y;
          h.mode = ecology.getMood() === 'fleeing' ? 'migrating' : 'grazing';
          const t = h.mode === 'migrating' ? migrateTarget(h) : grazeTarget(h);
          h.targetX = t.x; h.targetY = t.y;
        } else if (h.mode === 'rescuing') {
          // 抵达坑边 → 停留不动，救援进度由 tickTrapped 推进
          // 不设新 target，就在原地守着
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
  loadTrapped();
}

function ensureDirs() {
  fs.mkdirSync(WORLD_DIR, { recursive: true });
}

// ============ 驱赶 / 惊逃（stampede）============
// 驱赶手段：呐喊、滚石、火把（v2）等；每种手段产生"惊扰源"，兽群按距离和强度判定是否改变方向
// 落坑碰撞：兽群移动时经过已武装的 pit（来自各玩家 marks），有概率触发落坑

const STAMPEDE_DECAY_MS = 2 * 60 * 1000;  // 惊扰效果 2 分钟后自然消退
const STAMPEDE_MIN_DIST_PX = 12;          // 最小惊逃距离（12px = 60m）
const STAMPEDE_MAX_DIST_PX = 80;          // 最大惊逃距离（80px = 400m）

// 当前活跃的惊扰源数组：{ id, x, y, strength: 0.3~1.2, type: 'shout'|'boulder', sourceName, createdAt }
const stampedeSources = [];

/**
 * 触发一次惊扰（驱赶）事件
 * @param {Object} src - 惊扰源
 * @param {number} src.x - 源点 x
 * @param {number} src.y - 源点 y
 * @param {number} src.strength - 强度（0.3 弱 ~ 1.2 强）
 * @param {string} src.type - 类型：'shout' | 'boulder' | 'torch'
 * @param {string} src.sourceName - 发起者名字（用于文案）
 * @returns {{ affected: number }} 受影响兽群数
 */
function triggerStampede(src) {
  const source = {
    id: `stamp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    x: src.x, y: src.y,
    strength: src.strength,
    type: src.type,
    sourceName: src.sourceName || '族人',
    createdAt: Date.now()
  };
  stampedeSources.push(source);

  // 立即对所有兽群产生方向影响
  let affected = 0;
  for (const h of state.herds) {
    const cfg = KINDS[h.kind];
    const d = explore.distancePx(h.x, h.y, src.x, src.y);
    // 有效范围：声音传播距离 * 强度系数
    const effectiveRange = cfg.sound * (1 + src.strength * 0.8);
    if (d > effectiveRange) continue;

    // 计算惊逃方向：远离源点
    const awayAngle = Math.atan2(h.y - src.y, h.x - src.x);
    // 惊逃距离：基础 + 强度加成，距离越近跑得越远
    const proximityFactor = Math.max(0.3, 1 - d / effectiveRange);
    const boltDist = STAMPEDE_MIN_DIST_PX +
      (STAMPEDE_MAX_DIST_PX - STAMPEDE_MIN_DIST_PX) * src.strength * proximityFactor;

    // 猛犸：根据情绪决定反应强度
    if (h.kind === 'mammoth') {
      const mood = ecology.getMood();
      // calm 情绪下，驱赶效果减半；alert 正常；resisting/fleeing 加成
      const moodFactor = mood === 'calm' ? 0.4 : (mood === 'alert' ? 0.8 : 1.2);
      const actualDist = boltDist * moodFactor;

      if (mood === 'fleeing') {
        // 已在迁徙：调整方向（不切换 mode）
        h.targetX = clamp(h.x + Math.cos(awayAngle) * actualDist * 1.5, MARGIN, CANVAS_W - MARGIN);
        h.targetY = clamp(h.y + Math.sin(awayAngle) * actualDist * 1.5, MARGIN, CANVAS_H - MARGIN);
      } else {
        // 进入惊逃模式（mammoth 也用 fleeing 表示短距离惊逃，migrating 才是长迁徙）
        h.mode = 'fleeing';
        h.targetX = clamp(h.x + Math.cos(awayAngle) * actualDist, MARGIN, CANVAS_W - MARGIN);
        h.targetY = clamp(h.y + Math.sin(awayAngle) * actualDist, MARGIN, CANVAS_H - MARGIN);
      }
      affected++;
    }

    // 鹿群：直接惊逃
    if (h.kind === 'deer') {
      h.mode = 'fleeing';
      h.targetX = clamp(h.x + Math.cos(awayAngle) * boltDist * 1.2, MARGIN, CANVAS_W - MARGIN);
      h.targetY = clamp(h.y + Math.sin(awayAngle) * boltDist * 1.2, MARGIN, CANVAS_H - MARGIN);
      affected++;
    }
  }

  if (affected > 0) save();

  // 逼退救援：对受影响兽群的被困个体设置 deterUntil
  // 逼退时长：基础 15 分钟 × 强度，最强滚石约 15 分钟
  let rescuedDeterred = 0;
  const deterMs = 15 * 60 * 1000 * Math.min(1.5, src.strength);
  const now = Date.now();
  for (const t of trapped) {
    if (t.dead || t.escaped) continue;
    // 只对受惊扰兽群的被困个体生效
    const herd = state.herds.find(h => h.id === t.herdId);
    if (!herd) continue;
    const d = explore.distancePx(herd.x, herd.y, src.x, src.y);
    const cfg = KINDS[herd.kind];
    const effectiveRange = cfg.sound * (1 + src.strength * 0.8);
    if (d <= effectiveRange) {
      t.deterUntil = Math.max(t.deterUntil, now + deterMs);
      rescuedDeterred++;
    }
  }
  if (rescuedDeterred > 0) saveTrapped();

  return { affected, rescuedDeterred };
}

/**
 * 清理过期的惊扰源（tick 中调用）
 */
function cleanStampede(now) {
  let i = stampedeSources.length;
  while (i--) {
    if (now - stampedeSources[i].createdAt > STAMPEDE_DECAY_MS) {
      stampedeSources.splice(i, 1);
    }
  }
}

// ============ 陷阱碰撞检测（落坑）============
/**
 * 检查兽群移动路径上是否有已武装的猎象陷坑
 * @param {Object} herd - 兽群对象
 * @param {Array} pits - 陷坑标记数组 [{x, y, name, id}]
 * @returns {Array} 触发的陷坑 [{ pit, herd, impact: 'direct'|'glancing' }]
 */
function checkPitCollisions(herd, pits) {
  const triggered = [];
  const herdRadius = herd.kind === 'mammoth' ? 8 : 5; // 兽群体型半径（像素）
  const pitRadius = 6; // 陷坑口径（像素 ≈ 30m）

  for (const pit of pits) {
    if (pit.name !== '猎象陷坑') continue;
    const d = explore.distancePx(herd.x, herd.y, pit.x, pit.y);
    if (d <= pitRadius + herdRadius * 0.3) {
      // 直接踏入：大概率落坑
      triggered.push({ pit, herd, impact: 'direct', chance: 0.85 });
    } else if (d <= pitRadius + herdRadius) {
      // 擦边而过：小概率踩塌
      triggered.push({ pit, herd, impact: 'glancing', chance: 0.3 });
    }
  }
  return triggered;
}

// ============ 被困个体（落坑后的巨兽）============
// 从兽群中分离出一头个体，困在陷坑里，随时间经历三阶段：愤怒 → 疲惫 → 绝望
// 玩家可靠近观察，但愤怒期靠近有被甩伤的风险

const TRAPPED_FILE = path.join(WORLD_DIR, 'trapped.json');

// 阶段时长（真实毫秒）
const TRAP_STAGE_DURATIONS = {
  angry:     6 * 3600 * 1000,    // 愤怒期：6 小时
  exhausted: 18 * 3600 * 1000,   // 疲惫期：18 小时
  dying:     24 * 3600 * 1000    // 绝望期：24 小时后死亡
};

const TRAP_STAGE_ORDER = ['angry', 'exhausted', 'dying'];

// 被困个体描述模板（随机选一个，增加多样性）
const TRAPPED_DESCRIPTIONS = {
  mammoth: [
    '一头成年公象，长牙粗壮，皮毛厚密',
    '一头半大的母象，肚子微微隆起，像是怀着孕',
    '一头老象，皮毛灰白，一只牙断了半截',
    '一头壮实的青年公象，额头上有一道旧疤'
  ]
};

// 状态：全局被困个体数组
const trapped = [];

/** 加载持久化的被困个体 */
function loadTrapped() {
  if (!fs.existsSync(TRAPPED_FILE)) return;
  try {
    const data = JSON.parse(fs.readFileSync(TRAPPED_FILE, 'utf-8'));
    if (Array.isArray(data.trapped)) {
      // 清理已死亡/逃脱超过 1 天的（保留历史感但不膨胀）
      const now = Date.now();
      for (const t of data.trapped) {
        if (t.dead && now - t.diedAt > 24 * 3600 * 1000) continue;
        if (t.escaped && now - t.escapedAt > 24 * 3600 * 1000) continue;
        trapped.push(t);
      }
    }
  } catch (e) {
    console.error('[fauna] 被困个体加载失败：', e.message);
  }
}

/** 保存被困个体 */
function saveTrapped() {
  try {
    ensureDir();
    fs.writeFileSync(TRAPPED_FILE, JSON.stringify({ savedAt: Date.now(), trapped }, null, 2));
  } catch (e) {
    console.error('[fauna] 被困个体保存失败：', e.message);
  }
}

/**
 * 落坑：从兽群中分离出一头个体，生成被困状态
 * @param {Object} herd - 兽群对象
 * @param {Object} pit - 陷坑信息 {x, y, id, ownerId, ownerName}
 * @param {string} impact - 'direct' | 'glancing'
 * @returns {Object} 被困个体对象
 */
function trapFromHerd(herd, pit, impact) {
  const cfg = KINDS[herd.kind];
  const descs = TRAPPED_DESCRIPTIONS[herd.kind] || ['一头巨兽'];
  const desc = descs[Math.floor(Math.random() * descs.length)];

  const victim = {
    id: `trapped_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    herdId: herd.id,
    herdName: herd.name,
    kind: herd.kind,
    description: desc,
    x: pit.x,
    y: pit.y,
    pitId: pit.id,
    pitOwnerId: pit.ownerId,
    pitOwnerName: pit.ownerName,
    impact,
    stage: 'angry',
    stageStartedAt: Date.now(),
    trappedAt: Date.now(),
    health: 100,           // 生命值（刺杀用）
    strength: 100,         // 体力（影响危险性）
    dead: false,
    escaped: false,
    rescueProgress: 0,     // 救援进度 0-100（象群推坑壁/填土的进度）
    deterUntil: 0,         // 被驱离截止时间戳（之前象群不回来救援）
    updatedAt: Date.now()
  };

  // 擦边落坑：初始受伤更重，体力更低
  if (impact === 'glancing') {
    victim.health = 75;
    victim.strength = 70;
  }

  trapped.push(victim);
  saveTrapped();
  return victim;
}

/**
 * 推进所有被困个体的阶段
 * @param {number} now
 */
function tickTrapped(now = Date.now()) {
  let changed = false;
  for (const t of trapped) {
    if (t.dead || t.escaped) continue;

    const dtMs = now - t.updatedAt;
    if (dtMs <= 0) continue;
    t.updatedAt = now;

    // 体力随时间缓慢下降（愤怒期消耗快，疲惫期慢）
    const strengthDrain = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.2 : 0.05);
    t.strength = Math.max(0, t.strength - strengthDrain * (dtMs / 60000)); // 每分钟掉

    // 阶段推进
    const stageDur = TRAP_STAGE_DURATIONS[t.stage];
    if (now - t.stageStartedAt >= stageDur) {
      const curIdx = TRAP_STAGE_ORDER.indexOf(t.stage);
      if (curIdx < TRAP_STAGE_ORDER.length - 1) {
        t.stage = TRAP_STAGE_ORDER[curIdx + 1];
        t.stageStartedAt = now;
        changed = true;
      } else {
        // 绝望期到了 → 死亡
        t.dead = true;
        t.diedAt = now;
        changed = true;
      }
    }

    // 愤怒期有极小概率挣脱（擦边落坑概率更高）
    if (t.stage === 'angry' && Math.random() < 0.002 * (t.impact === 'glancing' ? 2 : 1) * (dtMs / 60000)) {
      t.escaped = true;
      t.escapedAt = now;
      changed = true;
    }

    // 象群救援：同群象在附近时推进救援进度（推坑壁、填土台）
    if (!t.escaped && !t.dead && t.deterUntil <= now) {
      const herd = state.herds.find(h => h.id === t.herdId);
      if (herd) {
        const dist = explore.distancePx(herd.x, herd.y, t.x, t.y);
        if (dist <= 15) {
          // 象群在坑边 → 推进救援
          // 愤怒期被困个体挣扎有力，救援更快；绝望期没力气配合，救援慢
          const rescueRate = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.3 : 0.1); // 每分钟进度%
          const progressGain = rescueRate * (dtMs / 60000);
          t.rescueProgress = Math.min(100, t.rescueProgress + progressGain);
          if (t.rescueProgress >= 100) {
            // 救援成功！
            t.escaped = true;
            t.escapedAt = now;
            t.escapedBy = 'herd_rescue';
            changed = true;
          }
        }
      }
    }
  }
  if (changed) saveTrapped();
  return changed;
}

/**
 * 获取某坐标附近的被困个体
 * @param {number} x
 * @param {number} y
 * @param {number} rangePx - 范围（像素）
 */
function getTrappedNearby(x, y, rangePx = 20) {
  return trapped.filter(t => !t.dead && !t.escaped &&
    explore.distancePx(x, y, t.x, t.y) <= rangePx
  );
}

/**
 * 检查某点附近的象群威胁（救援中的象群特别危险）
 * @param {number} x
 * @param {number} y
 * @param {number} rangePx - 危险范围（像素）
 * @returns {{ dangerous: boolean, herd: Object|null, dist: number, mode: string }}
 */
function herdThreatAt(x, y, rangePx = 25) {
  let nearest = null;
  let minDist = Infinity;
  for (const h of state.herds) {
    if (h.kind !== 'mammoth') continue;
    const d = explore.distancePx(x, y, h.x, h.y);
    if (d < minDist) { minDist = d; nearest = h; }
  }
  if (!nearest || minDist > rangePx) return { dangerous: false, herd: null, dist: minDist, mode: 'none' };
  // rescuing 模式的象群特别危险（攻击性强）
  const dangerous = nearest.mode === 'rescuing' || minDist < 15;
  return { dangerous, herd: nearest, dist: Math.round(minDist), mode: nearest.mode };
}

/**
 * 靠近被困个体的风险判定（愤怒期可能被甩伤）
 * @param {Object} victim - 被困个体
 * @param {Object} playerLife - 玩家生命对象（会扣健康）
 * @returns {{ safe: boolean, damage: number, reason: string }}
 */
function approachRisk(victim, playerLife) {
  if (victim.dead || victim.escaped) return { safe: true, damage: 0, reason: '' };

  // 愤怒期：高风险
  if (victim.stage === 'angry') {
    // 体力越高越危险
    const danger = victim.strength / 100;
    if (Math.random() < 0.4 * danger) {
      const dmg = Math.round(10 + danger * 20);
      if (playerLife && playerLife.health != null) {
        playerLife.health = Math.max(0, playerLife.health - dmg);
      }
      return {
        safe: false,
        damage: dmg,
        reason: `你刚探出头，象鼻子猛地甩过来——正抽在肩膀上，一阵剧痛。你连滚带爬退了回来。`
      };
    }
    return { safe: true, damage: 0, reason: '你小心翼翼探出头，那头象正用长鼻子卷着坑壁的土乱甩，没注意到你。你赶紧缩了回来。' };
  }

  // 疲惫期：低风险
  if (victim.stage === 'exhausted') {
    if (Math.random() < 0.08) {
      const dmg = 5;
      if (playerLife && playerLife.health != null) {
        playerLife.health = Math.max(0, playerLife.health - dmg);
      }
      return {
        safe: false,
        damage: dmg,
        reason: '你凑近了些，那头象突然抬起头，长鼻一扫——你躲开了大半，但肩还是被蹭了一下，火辣辣的。'
      };
    }
    return { safe: true, damage: 0, reason: '你探出头去，那头象正趴在坑底喘粗气，只抬了抬眼皮，没力气动弹。' };
  }

  // 绝望期：安全
  return { safe: true, damage: 0, reason: '你走到坑边往下看——它躺在坑底，一动不动，只有腹部还在微微起伏。' };
}

/** 被困个体阶段名（中文） */
function stageName(stage) {
  return { angry: '愤怒', exhausted: '疲惫', dying: '绝望' }[stage] || stage;
}

// ============ 刺杀（近身弱点收尾）============
// 三部位：腹 / 肌腱 / 腋下
// 不同部位命中率、伤害量、适用阶段不同；武器品质（石矛）影响命中与伤害

const SPEAR_TARGETS = {
  belly: {
    label: '腹',
    desc: '腹部——最软的地方，扎进去深，出得多',
    // 命中率：绝望期高，疲惫期尚可，愤怒期想都别想
    hitByStage: { angry: 0, exhausted: 0.25, dying: 0.7 },
    // 基础伤害
    baseDamage: 55,
    // 刺中后目标的反应强度（影响反扑概率）
    reaction: 0.6,
    // 肉产出倍率
    meatMultiplier: 1.0
  },
  tendon: {
    label: '肌腱',
    desc: '后腿肌腱——扎断了它就站不起来，再没力气挣扎',
    hitByStage: { angry: 0.05, exhausted: 0.5, dying: 0.85 },
    baseDamage: 25,
    // 肌腱断了 → 体力大减，反扑力骤降
    reaction: 0.3,
    debuffStrength: 40,
    meatMultiplier: 0.8
  },
  armpit: {
    label: '腋下',
    desc: '前腿腋下——皮薄、下面就是心脏旁边的大血管，扎对了一下就放倒',
    hitByStage: { angry: 0, exhausted: 0.15, dying: 0.45 },
    baseDamage: 90, // 致命
    reaction: 1.0, // 临死反扑最猛
    meatMultiplier: 1.2
  }
};

/**
 * 尝试刺杀被困个体
 * @param {Object} victim - 被困个体
 * @param {string} target - 'belly' | 'tendon' | 'armpit'
 * @param {string} spearQuality - 'fine' | 'fair' | 'rough' 石矛品质
 * @returns {{ hit: boolean, damage: number, killed: boolean, counterAttack: boolean, counterDamage: number, reason: string, debuff: boolean }}
 */
function attemptSpear(victim, target, spearQuality) {
  const t = SPEAR_TARGETS[target];
  if (!t) return { hit: false, damage: 0, killed: false, counterAttack: false, counterDamage: 0, reason: '你不知道该往哪儿扎。', debuff: false };

  // 愤怒期基本不能近身（腋下/腹直接0；肌腱极低，且反扑概率高）
  if (victim.stage === 'angry' && (target === 'belly' || target === 'armpit')) {
    return { hit: false, damage: 0, killed: false, counterAttack: true, counterDamage: 25, reason: '你还没凑近，象鼻子就横扫过来——你举矛去挡，整个人被抽得倒飞出去。', debuff: false };
  }

  // 基础命中
  let hitChance = t.hitByStage[victim.stage] ?? 0;
  // 石矛品质加成
  const qualityMod = { fine: 1.15, fair: 1.0, rough: 0.8 }[spearQuality] || 1.0;
  hitChance = Math.min(0.95, hitChance * qualityMod);

  // 体力越低越容易命中（挣扎越弱）
  const strengthFactor = 1 - victim.strength / 200; // 0.5~1.0
  hitChance = Math.min(0.95, hitChance * (1 + strengthFactor * 0.3));

  const hit = Math.random() < hitChance;

  if (!hit) {
    // 未命中 → 可能反扑
    const counterChance = victim.stage === 'angry' ? 0.6 : (victim.stage === 'exhausted' ? 0.2 : 0.02);
    if (Math.random() < counterChance * t.reaction) {
      const dmg = Math.round(8 + victim.strength / 10);
      return { hit: false, damage: 0, killed: false, counterAttack: true, counterDamage: dmg, reason: '矛尖擦着皮滑了过去——它猛地一甩头，你被撞得胸口发闷。', debuff: false };
    }
    return { hit: false, damage: 0, killed: false, counterAttack: false, counterDamage: 0, reason: '矛尖扎偏了，蹭着厚皮滑了开去。它闷哼一声，动了动身子。', debuff: false };
  }

  // 命中！计算伤害
  let damage = t.baseDamage;
  // 品质加成
  damage *= qualityMod;
  // 随机浮动
  damage *= 0.85 + Math.random() * 0.3;
  damage = Math.round(damage);
  victim.health = Math.max(0, victim.health - damage);

  // 肌腱：额外减体力
  let debuff = false;
  if (target === 'tendon' && t.debuffStrength) {
    victim.strength = Math.max(0, victim.strength - t.debuffStrength);
    debuff = true;
  }

  const killed = victim.health <= 0;
  if (killed) {
    victim.dead = true;
    victim.diedAt = Date.now();
    victim.killedBy = 'spear_' + target;
  }

  // 命中后反扑（未死才反扑；越愤怒反扑越猛）
  let counterAttack = false;
  let counterDamage = 0;
  if (!killed) {
    const counterChance = victim.stage === 'angry' ? 0.8 : (victim.stage === 'exhausted' ? 0.3 : 0.05);
    if (Math.random() < counterChance * t.reaction) {
      counterDamage = Math.round(5 + victim.strength / 8);
      counterAttack = true;
    }
  }

  saveTrapped();
  return {
    hit: true,
    damage,
    killed,
    counterAttack,
    counterDamage,
    debuff,
    reason: ''
  };
}

/**
 * 估算一头巨兽能出多少份肉（简化：按个体体量固定，部位加成）
 */
function estimateMeat(victim, target) {
  const t = SPEAR_TARGETS[target] || { meatMultiplier: 1 };
  // 猛犸：基础 12 份肉（多人共享）
  const base = victim.kind === 'mammoth' ? 12 : 4;
  return Math.round(base * t.meatMultiplier);
}

module.exports = {
  init,
  state,
  tick,
  save,
  describeNearby,
  checkPathEvents,
  sightHint,
  triggerStampede,
  checkPitCollisions,
  cleanStampede,
  trapFromHerd,
  tickTrapped,
  getTrappedNearby,
  herdThreatAt,
  approachRisk,
  stageName,
  trapped,
  saveTrapped,
  attemptSpear,
  estimateMeat,
  SPEAR_TARGETS,
  KINDS
};
