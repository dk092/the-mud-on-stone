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
    lastTick: Date.now()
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

  // 饥饿、口渴随时间下降（不低于 0）
  const oldHunger = life.hunger;
  const oldThirst = life.thirst;
  life.hunger = Math.max(0, life.hunger - HUNGER_PER_MIN * minutes);
  life.thirst = Math.max(0, life.thirst - THIRST_PER_MIN * minutes);

  // 疲劳随时间缓慢恢复（休息）
  const oldFatigue = life.fatigue;
  life.fatigue = Math.max(0, life.fatigue - FATIGUE_RECOVER_PER_MIN * minutes);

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
  life.fatigue = Math.min(100, life.fatigue + amount);
}

function feed(life, amount) {
  if (!life) return;
  life.hunger = Math.min(100, life.hunger + amount);
}

function drink(life, amount) {
  if (!life) return;
  life.thirst = Math.min(100, life.thirst + amount);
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

  return { hunger, thirst, fatigue, temperature, overall };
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
