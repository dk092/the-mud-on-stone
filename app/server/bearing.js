'use strict';
// bearing.js — 相对方位系统（P2 · 2026-09-23）
// ----------------------------------------------------------------------
// 设计约束（AGENTS.md §1.6 / 铁律 1）：
//   · 内部世界坐标 (x,y) 与 explore.DIRECTIONS 八方向向量**保持不变**，
//     只在「出口」翻译——绝不把"东/南/西/北"这种罗盘词抛给玩家。
//   · 玩家看到的方位只有三类参照：
//       ① 身位：正前方 / 右前方 / 右手边 / 右后方 / 正后方 / 左后方 / 左手边 / 左前方
//       ② 自然：太阳升起的方向 / 日头落下的方向 / 正午头顶偏南的日头 / 夜空星斗
//       ③ 地标：朝着「XX」的方向（玩家亲眼记下的 marks）
//   · 输入同样只认这三类（"往太阳升起的方向走" / "往前走" / "往XX标志走"），
//     绝对罗盘词仅作兜底解析，不再出现在任何玩家可见文案里。
// ----------------------------------------------------------------------

const explore = require('./explore');

// 朝向旋转顺序（顺时针：北→东北→东→…），用于 左转/右转/转身
const FACING_ORDER = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

/** 角度归一化到 [0,360) */
function normalizeAngle(a) {
  a = a % 360;
  if (a < 0) a += 360;
  return a;
}

/** 朝向（DIRECTIONS 键）→ 世界角度（与 DIRECTIONS.angle 同约定：东=90，顺时针递增） */
function facingAngle(dir) {
  const d = explore.DIRECTIONS[dir];
  return d ? d.angle : 0;
}

/**
 * 由真实钟点推算太阳所在的世界方向（北半球：日出东、正午南、日落西、夜北）。
 * 返回 { ref, dirName, label }；label 是给玩家看的"自然参照"词。
 */
function sunDirection(now = Date.now()) {
  const dt = new Date(now);
  const h = dt.getHours() + dt.getMinutes() / 60;
  if (h < 5 || h >= 20) return { ref: 'night', dirName: '北', label: '夜空星斗所在' };
  if (h >= 5 && h < 8) return { ref: 'sunrise', dirName: '东', label: '太阳升起的方向' };
  if (h >= 8 && h < 11) return { ref: 'morning', dirName: '东南', label: '日头爬升的方向' };
  if (h >= 11 && h < 14) return { ref: 'noon', dirName: '南', label: '正午头顶偏南的日头' };
  if (h >= 14 && h < 17) return { ref: 'afternoon', dirName: '西南', label: '日头西斜的方向' };
  return { ref: 'sunset', dirName: '西', label: '太阳落下的方向' };
}

/** 旋转朝向：turn = 'left' | 'right' | 'back'（回身=转半圈） */
function rotateFacing(facing, turn) {
  let i = FACING_ORDER.indexOf(facing);
  if (i < 0) i = 0;
  const delta = turn === 'left' ? -1 : turn === 'right' ? 1 : turn === 'back' ? 4 : 0;
  return FACING_ORDER[(i + delta + 8) % 8];
}

/**
 * 把「玩家→目标」的世界方向翻译成相对玩家身体的方位词。
 * @param {string} facing  玩家朝向（DIRECTIONS 键）
 * @param {number} fx,fy   玩家坐标
 * @param {number} tx,ty   目标坐标
 * @param {object} [opts]  { now, landmarkName, landmarkDir }
 * @returns {string} 如「正前方（那是太阳升起的方向）」
 */
function relativeBearingText(facing, fx, fy, tx, ty, opts = {}) {
  const dx = tx - fx, dy = ty - fy;
  if (dx === 0 && dy === 0) return '就在脚下';
  const bearing = Math.atan2(dy, dx) * 180 / Math.PI; // 与 DIRECTIONS.angle 同约定
  const d = normalizeAngle(bearing - facingAngle(facing)); // >0 = 顺时针 = 玩家右侧
  const word =
    d < 22.5  ? '正前方' :
    d < 67.5  ? '右前方' :
    d < 112.5 ? '右手边' :
    d < 157.5 ? '右后方' :
    d < 202.5 ? '正后方' :
    d < 247.5 ? '左后方' :
    d < 292.5 ? '左手边' :
    d < 337.5 ? '左前方' : '正前方';
  // 参照附注：若与世界太阳方向大致对齐，或正对某已知地标
  let note = '';
  const sun = sunDirection(opts.now || Date.now());
  if (Math.abs(normalizeAngle(bearing - facingAngle(sun.dirName))) < 25) {
    note = `（那是${sun.label}）`;
  } else if (opts.landmarkName && opts.landmarkDir != null &&
             Math.abs(normalizeAngle(bearing - facingAngle(opts.landmarkDir))) < 25) {
    note = `（朝着${opts.landmarkName}的方向）`;
  }
  return word + note;
}

/**
 * 把「世界方向角」说成原始人听得懂的话 —— **绝不出现罗盘词**（本文件头注释的硬约束）。
 * 用太阳与星斗做参照，把一圈分成四份。用途：回答"他往哪个方向去了"这类**没有朝向参照**的问题
 * （「逝者名录」就是这么说话的 —— 见 `death.woundEpitaph` 的 `lostAt`）。
 * ⛔ 别改成"东/南/西/北"：那是 P2 明令不许出现在玩家文案里的词。
 * @param {number} angle 世界角度（东=90，与 explore.DIRECTIONS.angle 同约定）
 * @returns {string}
 */
function naturalQuarter(angle) {
  const a = normalizeAngle(angle);
  if (a >= 45 && a < 135) return '太阳升起的那一边';
  if (a >= 135 && a < 225) return '正午日头当顶的那一边';
  if (a >= 225 && a < 315) return '日头落下的那一边';
  return '夜里星斗最密的那一边';
}

/** 仅返回左右/前后方位词（不含附注），用于"足迹通向哪边"这类短句 */
function sideWord(facing, bearingAngle) {
  const d = normalizeAngle(bearingAngle - facingAngle(facing));
  if (d < 45 || d >= 315) return '正前方';
  if (d < 135) return '右手边';
  if (d < 225) return '正后方';
  return '左手边';
}

/**
 * 赶路时用：把内部方向名说成玩家能懂的话。
 * 若方向与当前太阳方向一致，用自然参照；否则用身位词。
 */
function describeTravel(direction, facing, fx, fy, now = Date.now()) {
  const d = explore.DIRECTIONS[direction];
  if (!d) return '向前';
  const sun = sunDirection(now);
  if (direction === sun.dirName) return '朝着' + sun.label;
  const word = relativeBearingText(facing, fx, fy, fx + d.dx, fy + d.dy, { now })
    .replace(/（.*?）/, ''); // 去掉附注，赶路短语要干净
  return '朝' + word;
}

/**
 * 解析相对方向输入 → 内部方向名（DIRECTIONS 键）；解析不到返回 null。
 * 顺序：身位相对词 → 自然（太阳/星斗）参照。地标在 world.js 里就近解析（需玩家坐标）。
 */
function parseRelativeDirection(text, ctx = {}) {
  const facing = ctx.facing || '北';
  if (/向前|往前|直走|正前|径直/.test(text) && !/回/.test(text)) return facing;
  // ⛔ 注意："往回" / "回家" 不再走这里——统一由 world.js 的回家指令处理（朝 home 坐标走，不是转身）。
  // 这里只保留真正想"反方向走"的词。
  if (/回头|反方向/.test(text)) return rotateFacing(facing, 'back');
  if (/往左|向左|左转走|左手/.test(text)) return rotateFacing(facing, 'left');
  if (/往右|向右|右转走|右手/.test(text)) return rotateFacing(facing, 'right');
  if (/太阳升|日头升|太阳出|日头出|朝阳|日出|东边太阳/.test(text)) return '东';
  if (/太阳落|日头落|夕阳|西边太阳|日落/.test(text)) return '西';
  if (/正午太阳|晌午太阳|头顶太阳|日头当空/.test(text)) return '南';
  if (/夜里|夜空|星斗|北极/.test(text)) return '北';
  if (/太阳|日头/.test(text)) return sunDirection(ctx.now || Date.now()).dirName; // 泛指"太阳那面"
  return null;
}

/**
 * 计算从玩家当前位置到目标 home 坐标的世界方向名（DIRECTIONS 键）。
 * @param {object} player  { x, y, home: { x, y } | null }
 * @param {object} [target] 可选覆盖目标 { x, y } —— 不传则用 player.home
 * @returns {string|null} DIRECTIONS 键（如 '西'），或 null（无目标 / 已到达）
 */
function goHomeDirection(player, target) {
  if (!player) return null;
  const home = target || player.home;
  if (!home) return null;
  const dx = home.x - player.x;
  const dy = home.y - player.y;
  if (dx === 0 && dy === 0) return null;
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  return explore.angleToDirection(angle);
}

module.exports = {
  FACING_ORDER,
  normalizeAngle,
  facingAngle,
  sunDirection,
  rotateFacing,
  relativeBearingText,
  naturalQuarter,
  sideWord,
  describeTravel,
  parseRelativeDirection,
  goHomeDirection
};
