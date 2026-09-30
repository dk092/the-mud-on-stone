// server/bearCave.js
// ═══════════════════════════════════════════════════════════════════════════
// Q2 洞熊玩法化（生态神经元库 §7.2 Q2）—— 占洞 / 组队驱赶 / 冬眠借住
// ⚠️ 原型 · 待作者确认：按 §7.2 验收要点落的最小闭环，方向已定、细节等评审。
//
// 设计定案（全部可从验收要点推出，未私加难度）：
//   ① 「驱熊」＝ 多人协作事件：像「呐喊」一样**无组队面板**（铁律 5），在场 +
//      时间窗（config.bearCave.driveWindowMs）内各自吼过一声即自动计入同一波；
//      凑不够 config.bearCave.driveMinPeople 就是失败分支——熊朝人逼近（叙事威胁，
//      不扣血不加伤：伤情系统按营运关闭态，§1.7 也不许顺手加难度）。
//   ② 冬眠窗（config.ecosystem.windows.hibernation.months）里熊叫不醒：驱熊被拒
//      （原始人知道冬眠的熊喊不动——铁律 8 判据：能感知、会想到），但洞可以借住
//      （inCave 庇护本就不挡熊洞，这里补上"身处同洞"的叙事承认）。
//   ③ 成功 = 熊进驱离窗（drivenUntil，fauna.tick 把它压到离窝够远处），窗满自己
//      溜达回来——不写死"永不回来"，洞熊是可玩事件不是一次性开关。
//   ④ 零裸数：所有数值只住 config.bearCave；玩家侧文案零数字零概率（铁律 1）。
//   ⑤ 布景不是角色（§1.8）：熊始终是 fauna 兽群，绝不进 state.players；
//      本模块**不 require('./world') 于顶层**（lazy，避免环），也**不落盘任何玩家
//      侧新状态**，只有 lastDriveBearAt 挂在玩家身上（savePlayer 白名单已加）。
//   ⑥ 驱熊属狩猎族 ⇒ 永不托管：worldOps.startCraftFromHosting 的狩猎闸正则已纳管
//      （驱熊/赶熊/赶洞熊），_verify_bear_cave 钉死。
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const CONFIG = require('./config');
// life / explore 是纯工具层（只依赖 config/physics），直连无环；world 没导出它们
const life = require('./life');
const explore = require('./explore');

// lazy require：world 顶层 require 了 commands/*，commands/* 又会 require 本模块；
// fauna 顶层 require 了本模块 ⇒ 本模块对 fauna 只能**调用时**懒取（部分导出会成环）
let _world = null;
function W() { return _world || (_world = require('./world')); }
let _fauna = null;
function F() { return _fauna || (_fauna = require('./fauna')); }

function bearCfg() { return CONFIG.config.bearCave; }

// —— 占洞判定（实时算，不落盘）——
// 熊心到洞矩形边缘 ≤ claimRadiusPx 即算占着；drivenUntil 驱离窗内的熊不算；
// 冬眠不算"被占死"（那是借住态）。多熊取最近。
function caveBearStatus(cave, now) {
  const cfg = bearCfg();
  const w = W();
  let best = null;
  for (const h of (F().state.herds || [])) {
    if (h.kind !== 'cave_bear') continue;
    if (h.status === 'gone') continue;
    if (h.drivenUntil && now < h.drivenUntil) continue;   // 被赶走的这段不算占洞
    const d = w.shelterDist(h.x, h.y, cave);
    if (d > cfg.claimRadiusPx) continue;
    if (!best || d < best.d) best = { herd: h, d };
  }
  if (!best) return null;
  return { herd: best.herd, d: best.d, hibernating: !!best.herd.hibernating };
}

/** 玩家身旁（driveStandPx 内）被熊占着的洞；没有返回 null（now 可注入，验证器用） */
function occupiedCaveNear(x, y, now) {
  const cfg = bearCfg();
  const w = W();
  const t = now || Date.now();
  for (const sh of w.getShelters()) {
    const st = caveBearStatus(sh, t);
    if (!st) continue;
    if (w.shelterDist(x, y, sh) <= cfg.driveStandPx) return { cave: sh, status: st };
  }
  return null;
}

/** 驱离期把熊压到离窝多远（fauna.tick 洞熊段用）。
 *  ⚠️ 不能用"窝心指向熊身"的固定方向：窝贴地图边缘时（北境猎营洞熊）目标点会被
 *  世界边界钳回去，驱了个寂寞。这里在 8 个罗盘方向里挑"钳制后仍离窝最远"的那个。 */
function drivenAwayTarget(h) {
  const cfg = bearCfg();
  const w = W();
  const cx = h.homeX, cy = h.homeY;      // 熊窝 = 出生点（map 里本就贴着洞生）
  const out = Math.max(cfg.driveOutPx, Math.hypot(h.x - cx, h.y - cy));   // 已经够远就别往回拽
  const clampN = (v, hi) => Math.max(0, Math.min(hi, Math.round(v)));
  let best = null, bestD = -1;
  for (let k = 0; k < 8; k++) {
    const ang = k * Math.PI / 4;
    const tx = clampN(cx + Math.cos(ang) * out, w.WORLD_W);
    const ty = clampN(cy + Math.sin(ang) * out, w.WORLD_H);
    const d = Math.hypot(tx - cx, ty - cy);
    if (d > bestD) { bestD = d; best = { x: tx, y: ty }; }
  }
  return best;
}

// ═══════════════ 指令：驱熊（/赶熊/驱赶洞熊/赶洞熊）═══════════════
function driveBearCmd(playerId) {
  const w = W();
  const player = w.state.players.get(playerId);
  if (!player) return { ok: false, error: 'not_in_world' };
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再喊。' };
  }
  const cfg = bearCfg();
  const now = Date.now();

  const hit = occupiedCaveNear(player.x, player.y);
  if (!hit) {
    return { ok: false, error: '这一带没有熊守着的洞——要赶熊，得摸到它占着的那洞边上。' };
  }

  // 冬眠窗：叫不醒，也不必赶（铁律 8：原始人知道冬眠的熊喊不动；这季节洞本来就是借住态）
  if (hit.status.hibernating) {
    return { ok: false, error: '它在洞里睡死了——几嗓子喊不醒一头冬眠的熊。这季节别打把它赶走的主意，轻手轻脚的，这洞倒能借住。' };
  }

  // 冷却（防狂点）+ 体力门槛（与呐喊同口径）
  if (player.lastDriveBearAt && now - player.lastDriveBearAt < cfg.driveCooldownMs) {
    const remain = Math.ceil((cfg.driveCooldownMs - (now - player.lastDriveBearAt)) / 1000);
    return { ok: false, error: `你刚吼过一轮，嗓子还哑着——缓过 ${remain} 口气再喊。` };
  }
  if ((player.life.fatigue || 0) > cfg.fatigueMax) {
    return { ok: false, error: '你累得气都喘不匀，吼不出声——先歇会儿。' };
  }
  life.refresh(player.life, { night: explore.isNight(), inShelter: W().inCave(player.x, player.y) });
  life.addFatigue(player.life, cfg.fatigueCost);
  player.lastDriveBearAt = now;
  W().savePlayer(player);   // lastDriveBearAt / 疲劳 落盘（协作窗按它数人头）

  // 协作计数（无组队面板 · 与呐喊同思路）：协作窗内、同洞边吼过一声的其他在线族人
  const cave = hit.cave;
  const mates = [];
  for (const [pid, p] of w.state.players) {
    if (pid === playerId || !p.online) continue;
    if (!p.lastDriveBearAt || now - p.lastDriveBearAt >= cfg.driveWindowMs) continue;
    if (w.shelterDist(p.x, p.y, cave) > cfg.driveStandPx) continue;
    mates.push(p);
  }
  const heads = 1 + mates.length;
  const herd = hit.status.herd;
  const isScout = player.role === 'scout';

  const result = (title, lines, notice) => ({
    ok: true, action: 'scout', title, lines,
    ...(notice ? { worldNotice: { type: 'drive_bear', text: notice, ts: now } } : {}),
    ...w.observe(playerId)
  });

  if (heads >= cfg.driveMinPeople) {
    // —— 成功：熊让洞（进驱离窗，fauna.tick 负责把它压远；窗满自己回来）——
    herd.drivenUntil = now + cfg.drivenAwayMs;
    const away = drivenAwayTarget(herd);
    herd.targetX = away.x; herd.targetY = away.y;
    herd.nextMoveAt = 0;
    try { F().save(); } catch (e) { /* 落盘失败不挡叙事，tick 周期会补 */ }

    const others = mates.map(p => p.name).join('、');
    const notice = `【荒原动静】${explore.angleToDirection(Math.atan2(player.y - 248, player.x - 400))}边闹出好大一阵声响——有人在那边赶熊，洞熊离了窝。`;
    if (isScout) {
      return result('【驱熊观测】', [
        `【占洞观测】洞边的闹腾起了效——洞熊退出「${cave.name}」，循兽道往荒原深处去了。此洞眼下无主。`,
        mates.length ? `同来的有：${others}。` : ''
      ].filter(Boolean), notice);
    }
    return result('【驱熊】', [
      `你和${others}轮着嗓子朝「${cave.name}」里吼，石块砸在洞壁上当当作响。那头熊低吼了几声，终于受不住这份闹腾，从洞里退了出来，循着兽道往荒原深处去了。`,
      '洞空出来了——趁它没溜达回来，想用就抓紧。'
    ], notice);
  }

  // —— 失败：声势不够，熊朝人逼近（叙事威胁；不扣血不加伤）——
  const dx = player.x - herd.x, dy = player.y - herd.y;
  const dl = Math.hypot(dx, dy) || 1;
  herd.targetX = Math.round(herd.x + dx / dl * cfg.approachPx);
  herd.targetY = Math.round(herd.y + dy / dl * cfg.approachPx);
  herd.nextMoveAt = 0;

  if (isScout) {
    return result('【驱熊观测】', [
      '【占洞观测】单人驱赶，声势不足——洞熊未离洞，反有逼近迹象。',
      '观测判断：此兽护窝，宜结伴再来，人数不够便只是白吵。'
    ]);
  }
  return result('【驱熊】', [
    '就你一个人，吼声撞在洞壁上弹了回来。那头熊抬起头，朝你这边逼了几步，前掌把冻土刨得直响。',
    '一头护窝的熊，一个人吼不走——叫上族人一齐来，人多声势才压得住它。'
  ]);
}

// ═══════════════ 观察：身处熊洞时的"同住"体感（world.observe 接线）═══════════════
function observeExtraLines(player, now) {
  const w = W();
  const cave = w.whichCave(player.x, player.y);
  if (!cave) return [];
  const st = caveBearStatus(cave, now || Date.now());
  if (!st) return [];
  if (st.hibernating) {
    return ['洞的深处蜷着一团暖和的东西——起伏缓慢，鼾声像远处的鼓。它睡得沉，你也借得住这份暖：轻来轻去，别在洞里闹出大动静。'];
  }
  return ['这洞如今是那头熊的窝——它就在深处，睁着眼睛。真要用这洞，得先结伴把它请出去，不然这份暖和不是给你的。'];
}

module.exports = { driveBearCmd, observeExtraLines, caveBearStatus, occupiedCaveNear, drivenAwayTarget };
