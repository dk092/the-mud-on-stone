// life.js - 玩家角色真实生存状态托管模块（v1）
//
// 设计原则（与《玩家角色真实生命周期·1:1真实时间生存系统》对齐，但 v1 克制）：
//   - 1:1 真实时间流逝（服务器托管，玩家不操作也持续消耗）
//   - 状态不显示数值，只给分段描述文案（像带婴儿，让玩家自己判断）
//   - 只产生轻度 debuff，不致死、不造成重大伤害
//   - 玩家离开房间后状态不保留（v1 不做跨会话生命周期，v2 引入）
//
// 状态字段（0-100）：
//   hunger    饱腹度（越高越饱），随时间下降，狩猎成功/采集浆果补充
//   thirst    润泽度（越高越不渴），随时间下降，靠近泉水交互补充
//   fatigue   疲劳度（越高越累），移动/惊扰累积，随时间缓慢恢复
//   temperature 体温感受（0-100，基于区域 y 坐标），影响疲劳累积速度
//
// debuff：饥饿/口渴/疲劳过高时，惊扰兽群有概率"失手"（不推进兽群状态，可重试）

// ============ 常量 ============
// 每分钟流逝量（1:1 真实时间）
const HUNGER_PER_MIN = 0.5;    // 约 200 分钟（3.3 小时）从饱腹到饥饿难忍
const THIRST_PER_MIN = 0.8;    // 约 125 分钟（2 小时）从润泽到渴不可耐
const FATIGUE_RECOVER_PER_MIN = 0.4;  // 休息时每分钟恢复疲劳
const FATIGUE_MOVE_COST = 0.3;        // 每次移动累积疲劳
const FATIGUE_STARTLE_COST = 2.0;     // 每次惊扰累积疲劳
const FATIGUE_INTERACT_COST = 0.2;    // 每次交互累积疲劳

// 狩猎成功补充量
const FEED_ON_HUNT_SUCCESS = 40;      // 成功狩猎大幅补充饱腹
const FEED_ON_BERRY = 15;             // 采集浆果小幅补充
const DRINK_ON_SPRING = 50;           // 泉水交互补充润泽

// 区域温度（基于 y 坐标：北境 y<160 冷，中部 160-320 凉，南境 y>320 暖）
function temperatureByY(y) {
  if (y < 160) return 25;   // 北境：寒风刺骨
  if (y > 320) return 80;   // 南境：温暖
  return 55;                // 中部：凉爽
}

// ============ 状态初始化 ============
function createLifeState() {
  return {
    hunger: 100,
    thirst: 100,
    fatigue: 0,
    temperature: 55,
    lastTick: Date.now(),
    inShelter: false,  // 是否在岩洞庇护区内（洞内：疲劳恢复 x3、体温恒定、消耗减半）
    // 育婴式生存日志：记录进食/饮水/疲劳/告警等事件（上限滚动）
    // v1 由规则模板写入；v2 可由真实 AI 托管写入
    lifeLog: []
  };
}

// lifeLog 上限
const LIFE_LOG_CAP = 50;

/**
 * 记录一条生存事件到 lifeLog（育婴日志）
 * @param {object} life
 * @param {string} type  feed/drink/rest/warning/event
 * @param {string} desc  人类可读描述
 */
function recordLifeEvent(life, type, desc) {
  if (!life) return;
  if (!Array.isArray(life.lifeLog)) life.lifeLog = [];
  life.lifeLog.push({ ts: Date.now(), type, desc });
  if (life.lifeLog.length > LIFE_LOG_CAP) life.lifeLog.shift();
}

/**
 * 保存当前状态快照（用于对比离线前后变化，生成简报）
 */
function snapshot(life) {
  if (!life) return null;
  return {
    hunger: life.hunger,
    thirst: life.thirst,
    fatigue: life.fatigue,
    temperature: life.temperature
  };
}

// ============ 时间流逝 tick ============
/**
 * 按真实时间流逝更新生存状态
 * @param {object} life 生存状态对象
 * @param {number} [deltaMs] 距上次 tick 的毫秒数；不传则用 life.lastTick 计算
 * @returns {{hungerDropped:boolean, thirstDropped:boolean, fatigueRecovered:boolean}}
 */
function tickLife(life, deltaMs) {
  if (!life) return {};
  const now = Date.now();
  const dt = typeof deltaMs === 'number' ? deltaMs : (now - (life.lastTick || now));
  if (dt <= 0) return {};
  const minutes = dt / 60000;

  // 洞内加成：饥饿/口渴消耗减半（洞内有储存食物/水），疲劳恢复 x3，体温恒定
  const shelterMul = life.inShelter ? 0.5 : 1;
  const fatigueRecoverMul = life.inShelter ? 3 : 1;

  // 饥饿、口渴随时间下降（不低于 0）
  const oldHunger = life.hunger;
  const oldThirst = life.thirst;
  life.hunger = Math.max(0, life.hunger - HUNGER_PER_MIN * minutes * shelterMul);
  life.thirst = Math.max(0, life.thirst - THIRST_PER_MIN * minutes * shelterMul);

  // 疲劳随时间缓慢恢复（洞内恢复速度 x3）
  const oldFatigue = life.fatigue;
  life.fatigue = Math.max(0, life.fatigue - FATIGUE_RECOVER_PER_MIN * minutes * fatigueRecoverMul);

  // 洞内体温恒定（无失温）
  if (life.inShelter) {
    life.temperature = 55;
  }

  // 跨入极差状态时记录育婴告警（只在跨越阈值时记一次）
  if (oldHunger >= 20 && life.hunger < 20) {
    recordLifeEvent(life, 'warning', '族人饥饿难忍，肚子咕咕直叫。');
  }
  if (oldThirst >= 20 && life.thirst < 20) {
    recordLifeEvent(life, 'warning', '族人口渴难耐，嘴唇干裂。');
  }
  if (oldFatigue <= 80 && life.fatigue > 80) {
    recordLifeEvent(life, 'warning', '族人精疲力竭，几乎站不稳了。');
  }

  life.lastTick = now;
  return {
    hungerDropped: life.hunger < oldHunger,
    thirstDropped: life.thirst < oldThirst,
    fatigueRecovered: life.fatigue < oldFatigue
  };
}

// ============ 行为消耗 ============
function addFatigue(life, amount) {
  if (!life) return;
  const before = life.fatigue;
  life.fatigue = Math.min(100, life.fatigue + amount);
  // 跨入"疲惫不堪"区间时记一条育婴日志
  if (before <= 60 && life.fatigue > 60) {
    recordLifeEvent(life, 'warning', '族人开始显得疲惫不堪，手脚有些发软。');
  }
}

function feed(life, amount) {
  if (!life) return;
  const before = life.hunger;
  life.hunger = Math.min(100, life.hunger + amount);
  recordLifeEvent(life, 'feed', `族人进食了一些食物，饥饿感稍解（${describeHunger(before)} → ${describeHunger(life.hunger)}）。`);
}

function drink(life, amount) {
  if (!life) return;
  const before = life.thirst;
  life.thirst = Math.min(100, life.thirst + amount);
  recordLifeEvent(life, 'drink', `族人饮下一些水，口舌渐润（${describeThirst(before)} → ${describeThirst(life.thirst)}）。`);
}

function updateTemperature(life, y) {
  if (!life) return;
  life.temperature = temperatureByY(y);
}

// ============ 分段描述（不暴露数值） ============
// 像带婴儿一样，只给感受描述，让玩家自己判断
function describeHunger(v) {
  if (v >= 70) return '饱腹';
  if (v >= 40) return '微饿';
  if (v >= 20) return '饥饿';
  return '饥饿难忍';
}
function describeThirst(v) {
  if (v >= 70) return '口舌润泽';
  if (v >= 40) return '微渴';
  if (v >= 20) return '口干舌燥';
  return '渴不可耐';
}
function describeFatigue(v) {
  if (v <= 30) return '精神饱满';
  if (v <= 60) return '有些疲惫';
  if (v <= 80) return '疲惫不堪';
  return '精疲力竭';
}
function describeTemperature(v) {
  if (v <= 30) return '寒风刺骨';
  if (v <= 50) return '凉意袭人';
  if (v <= 70) return '凉爽宜人';
  return '温暖和煦';
}

/**
 * 返回生存状态的描述对象（不含数值，供前端展示）
 * @param {object} life
 * @returns {{hunger:string, thirst:string, fatigue:string, temperature:string, overall:string}}
 */
function describeLife(life) {
  if (!life) {
    return { hunger: '未知', thirst: '未知', fatigue: '未知', temperature: '未知', overall: '状态不明' };
  }
  const hunger = describeHunger(life.hunger);
  const thirst = describeThirst(life.thirst);
  const fatigue = describeFatigue(life.fatigue);
  const temperature = describeTemperature(life.temperature);

  // 整体状态一句话（像照顾婴儿的感受）
  let overall = '状态尚可';
  const bad = [];
  if (life.hunger < 30) bad.push('肚子咕咕叫');
  if (life.thirst < 30) bad.push('嘴唇干裂');
  if (life.fatigue > 70) bad.push('手脚发软');
  if (life.temperature <= 30) bad.push('冻得打颤');
  if (bad.length) overall = bad.join('，');

  return {
    hunger, thirst, fatigue, temperature, overall,
    inShelter: !!life.inShelter,
    shelterText: life.inShelter ? '岩洞庇护区内' : '荒原露天'
  };
}

// ============ 轻度 debuff（仅影响惊扰效率，不致死、不致败） ============
/**
 * 计算狩猎惊扰的成功系数（0.7~1.0）
 * 状态越差，系数越低，惊扰越可能"失手"（不推进兽群状态，可重试）
 * @param {object} life
 * @returns {number} 0.7 ~ 1.0
 */
function getHuntDebuff(life) {
  if (!life) return 1.0;
  let factor = 1.0;
  // 饥饿：<30 时降 8%
  if (life.hunger < 30) factor *= 0.92;
  // 口渴：<30 时降 6%
  if (life.thirst < 30) factor *= 0.94;
  // 疲劳：>70 时降 10%，>85 时再降 5%
  if (life.fatigue > 70) factor *= 0.90;
  if (life.fatigue > 85) factor *= 0.95;
  // 低温：<30 时疲劳累积加快（这里只给惊扰 debuff）
  if (life.temperature <= 30) factor *= 0.97;
  return Math.max(0.7, Math.min(1.0, factor));
}

/**
 * 惊扰是否失手（debuff 越低越可能失手）
 * 失手：本次惊扰不推进兽群状态，但玩家可重试
 * @param {object} life
 * @returns {boolean} true=失手
 */
function isStartleFumble(life) {
  const factor = getHuntDebuff(life);
  // factor=1.0 时失手率 0；factor=0.7 时失手率约 30%
  return Math.random() > factor;
}

// ============ 离线简报生成（状态机接口：v1 模板，v2 接真实 AI） ============
//
// 状态机：
//   pending → generating → ready
//                       → failed
// v1：generateBriefing 同步返回 status='ready'，source='template'
// v2：可改为先返回 status='generating'，异步调 LLM 后再更新为 'ready'，source='llm'
//
// 简报内容模拟育婴日志：记录离线期间进食/饮水/疲劳/告警事件，让玩家像看婴儿喂养记录一样了解角色经历

// 把毫秒数格式化为中文时长（如 "2小时15分钟"、"30分钟"、"刚刚"）
function formatDuration(ms) {
  if (ms < 60000) return '片刻';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem ? `${hours} 小时 ${rem} 分钟` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}

// 把时间戳格式化为 "HH:MM"
function formatTime(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * 生成离线简报（育婴日志风格）
 *
 * 统一接口，v1 走模板，v2 替换内部实现为 LLM 调用
 *
 * @param {object} life       当前生存状态
 * @param {object} opts
 * @param {number} opts.offlineMs     离线时长（毫秒）；新成员为 0
 * @param {boolean} opts.isNewMember  是否为新加入成员
 * @param {string} opts.name          角色名
 * @param {object} [opts.before]      离线前的状态快照（snapshot），用于对比变化
 * @returns {{status:string, source:string, title:string, offlineDuration:string, timeline:Array, summary:string, suggestion:string}}
 */
function generateBriefing(life, { offlineMs = 0, isNewMember = false, name = '族人', before = null } = {}) {
  const now = Date.now();

  // ===== v1：模板生成 =====
  // v2 替换为：调用 ai.generateLifeBriefing(life, context)，返回 status='generating' 后异步回填

  if (isNewMember || !before) {
    // 新成员简报
    return {
      status: 'ready',
      source: 'template',
      title: `「${name}」的生存日志 · 新成员入族`,
      offlineDuration: '—',
      timeline: [
        { time: formatTime(now), type: 'event', text: `${name} 加入了族群，开始在冻土荒原上求生。` },
        { time: formatTime(now), type: 'event', text: `初始状态：${describeLife(life).overall}。` }
      ],
      summary: `${name} 是族群的新成员，当前${describeLife(life).overall}。荒原苦寒，需留意进食、饮水与休息。`,
      suggestion: '靠近浆果丛按 E 可采集充饥，靠近泉眼按 E 可饮水；困倦时减少移动，让族人自行恢复体力。'
    };
  }

  // 回归成员：离线期间消耗 + 事件回放
  const desc = describeLife(life);
  const duration = formatDuration(offlineMs);

  // 状态变化描述
  const changes = [];
  if (before) {
    if (life.hunger < before.hunger - 5) {
      changes.push(`饱腹度从「${describeHunger(before.hunger)}」降到「${describeHunger(life.hunger)}」`);
    }
    if (life.thirst < before.thirst - 5) {
      changes.push(`润泽度从「${describeThirst(before.thirst)}」降到「${describeThirst(life.thirst)}」`);
    }
    if (life.fatigue < before.fatigue - 5) {
      changes.push(`疲劳从「${describeFatigue(before.fatigue)}」恢复到「${describeFatigue(life.fatigue)}」`);
    } else if (life.fatigue > before.fatigue + 5) {
      changes.push(`疲劳从「${describeFatigue(before.fatigue)}」加重到「${describeFatigue(life.fatigue)}」`);
    }
  }

  // 期间事件回放（取离线期间的 lifeLog）
  const offlineStart = now - offlineMs;
  const offlineEvents = (life.lifeLog || []).filter(e => e.ts >= offlineStart);
  const timeline = [
    { time: formatTime(offlineStart), type: 'event', text: `${name} 离开了族群视野，独自在荒原中……` }
  ];
  for (const e of offlineEvents.slice(-10)) {
    timeline.push({ time: formatTime(e.ts), type: e.type, text: e.desc });
  }
  timeline.push({ time: formatTime(now), type: 'event', text: `${name} 回到了族群中。` });

  // 建议（基于当前最差的状态）
  let suggestion = '族人状态尚可，可继续活动。';
  if (life.hunger < 30) suggestion = '族人饥饿难忍，建议尽快采集浆果或组织围猎进食。';
  else if (life.thirst < 30) suggestion = '族人口渴难耐，建议前往泉眼饮水。';
  else if (life.fatigue > 70) suggestion = '族人疲惫不堪，建议减少移动，原地休息恢复体力。';
  else if (life.temperature <= 30) suggestion = '北境寒风刺骨，建议前往中部或南境暂避严寒。';

  const summary = changes.length
    ? `离线 ${duration}，${changes.join('；')}。`
    : `离线 ${duration}，族人状态无明显变化。`;

  return {
    status: 'ready',
    source: 'template',
    title: `「${name}」的生存日志 · 回归简报`,
    offlineDuration: duration,
    timeline,
    summary,
    suggestion
  };
}

// ============ 导出 ============
module.exports = {
  createLifeState,
  tickLife,
  addFatigue,
  feed,
  drink,
  updateTemperature,
  describeLife,
  getHuntDebuff,
  isStartleFumble,
  recordLifeEvent,
  snapshot,
  generateBriefing,
  formatDuration,
  // 常量供测试
  HUNGER_PER_MIN,
  THIRST_PER_MIN,
  FATIGUE_RECOVER_PER_MIN,
  FATIGUE_MOVE_COST,
  FATIGUE_STARTLE_COST,
  FEED_ON_HUNT_SUCCESS,
  FEED_ON_BERRY,
  DRINK_ON_SPRING
};
