// server/commands/scavenge.js
// H6 · 捡食：饿极了凑到自然倒毙的野兽旁，撕下一块生肉就地啃（docs/03 §四）
//
// 【与"屠宰/割肉"的区别】
//   - 屠宰（butcherCmd）= 有组织分割：肉入皮囊、可存可烤、无病、费时（受 carveAllowance 限制）；
//   - 捡食（本指令）= 机会主义就食：只认 source:'natural' 的死尸，撕下一块立刻生啃，
//     当场顶饿，但生肉放久了/老瘦的肉可能闹肚子——这是 5 人小队的真实主玩法。
//
// 【口径 · 待用户拍板确认，可调整】
//   - 自然死亡尸体总肉量已在 carcass.spawn 里 ×NATURAL_YIELD_MUL(=0.6)（瘦/被食腐兽啄过）；
//   - 捡食一次撕一块（≈一顿），补饱腹按"瘦死的肉"打折；
//   - 生啃小概率闹肚子（NATURAL_RAW_ILLNESS_CHANCE）——只写体感（肚子翻江倒海），
//     不弹病名、不弹数字（铁律 1 + 认知边界）。
'use strict';

// world 必须在函数内懒加载（与 hunt.js 同模式）：commands/index.js 由 world.js require，
// 模块加载期 require('../world') 拿到的是未填完的半成品 exports（state 还没挂上）。
const carcass = require('../carcass');
const life = require('../life');
const explore = require('../explore');

// 【待用户确认】生啃自然死尸闹肚子的概率（0~1）
const NATURAL_RAW_ILLNESS_CHANCE = 0.3;
// 一次捡食撕几块（一份 ≈ 0.375kg，一顿正餐）。一次别多——这是"啃一口垫垫"，不是分割。
const SCAVENGE_PORTIONS_PER_BITE = 1;

function scavengeEatCmd(playerId) {
  const world = require('../world');   // 懒加载（见文件头注释）
  const player = world.state.players.get(playerId);
  if (!player) return { ok: false, error: '…' };
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再凑过去。' };
  }
  if (player.life.dead) return { ok: false, error: '你已经动不了了。' };

  // 只认"自然倒毙"的尸体：被放倒的猎物请用「屠宰」。
  const near = carcass.nearbyWithMeat(player.x, player.y, 20)
    .filter(c => c.source === 'natural');
  if (!near.length) {
    return { ok: false,
      error: '这跟前没有自然倒毙的野兽——先「拾荒」闻闻气味，或自己放倒一头再「屠宰」。' };
  }
  const c = near[0];
  const chk = carcass.canCarve(c);
  if (!chk.ok) return { ok: false, error: chk.reason };

  // 撕一块下来（受剩余肉量截断）
  const want = Math.min(SCAVENGE_PORTIONS_PER_BITE, Math.floor(c.remaining));
  const r = carcass.carve(c.id, want);
  if (!r.ok) return { ok: false, error: r.error };

  // 立刻生啃：补饱腹。瘦死的肉顶饿打折（NATURAL_YIELD_MUL），文案不说数。
  life.refresh(player.life, { night: explore.isNight() });
  const meat = life.FOODS.meat;
  const hungerGot = meat.hunger * carcass.NATURAL_YIELD_MUL;
  life.feed(player.life, hungerGot);
  life.addFatigue(player.life, 1);

  // 闹肚子判定：生肉放久了/不干净 → 小概率着凉闹肚子（不弹病名）
  let upset = false;
  if (!player.life.illness && Math.random() < NATURAL_RAW_ILLNESS_CHANCE) {
    player.life.illness = true;
    upset = true;
    life.recordLifeEvent(player.life, 'warning',
      '你啃了几口生冷的兽肉，肚子忽然翻江倒海起来。');
  }

  world.savePlayer(player);

  const isScout = player.role === 'scout';
  const lines = [];
  lines.push(isScout
    ? `【捡食】你凑近${c.desc}，撕下一块还没冻硬的生肉，三两口咽了下去。`
    : `你凑到${c.desc}旁，撕下一块生肉啃了。`);
  if (upset) {
    lines.push('那肉放了些日子——肚子忽然一阵翻搅，隐隐作痛。');
  } else {
    lines.push('生冷下肚，腹中好歹有了点着落。');
  }
  if (c.remaining > 0) lines.push('尸首上还有些肉，要正经分割的话，得动刀慢慢剥。');
  return { ok: true, action: 'scout', title: '【捡食】', lines, ...world.observe(playerId) };
}

module.exports = function dispatch(raw, playerId, _worldRef) {
  if (raw === '捡食' || raw === '啃食' || raw === '生吃一口') {
    return scavengeEatCmd(playerId);
  }
  return null;
};
