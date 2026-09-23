'use strict';
// worldConflict.js —— L1/L2 完备化：冲突 / 投石 / 威吓 / 破坏陷阱 / 死者名录
//   （自 world.js 第 1605-1807 行整段搬出；world.js 切分 · **第 9 刀**，2026-09-24）
//
// 【为什么切得动】这 5 个函数在 world.js 内**零内部调用者**——各只出现 2 次（定义 + 导出表）；
//   命令路由走 w.conflictCmd / w.sabotageTrapCmd 这些，**对外导出面一个字段都没变**。
//   段内前两个（seasonalShiftAt / roleName）有真实调用者，留在 world.js；
//   其中 roleName 反向注入给本模块（函数声明，已提升）。
//
// 【依赖注入】本模块**不 require world**（会成环）。
//   life / explore / traps / identities / death 都是叶子模块（均不 require world），直接 require；
//   其余 5 件由 world.js 注入，注入点在第 1605 行：
//   state(638 const) / savePlayer(914 fn) / observe(1490 fn) / roleName(1596 fn) / isVeteranScout(2652 fn，声明已提升)。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const life = require('./life');
const explore = require('./explore');
const traps = require('./traps');
const identities = require('./identities');
const death = require('./death');

/**
 * @param {object} deps  { state, savePlayer, observe, roleName, isVeteranScout }
 */
module.exports = function createWorldConflict(deps) {
  const { state, savePlayer, observe, roleName, isVeteranScout } = deps;

function listDeceasedCmd(playerId) {
  const player = state.players.get(playerId);
  const token = player.identityToken;
  if (!token) {
    return { ok: true, action: 'message', message: '你还没有把哪个名字攥在手里——这一世族的名录是空的。' };
  }
  const deadList = identities.listDeceased(token);
  if (!deadList.length) {
    return { ok: true, action: 'message', message: '这一世族还没有人倒下去。石头上只刻着你一个人的记号。' };
  }
  const lines = deadList.map((d, i) => (i + 1) + '. ' + d.name + '（' + roleName(d.role) + '）——' + d.epitaph);
  return { ok: true, action: 'scout', title: '【逝者名录】', lines, ...observe(playerId) };
}

// 近身冲突（PvP 伤口最小占位）：两人相距极近时发起，叙事化地判一方重伤
function conflictCmd(playerId) {
  const player = state.players.get(playerId);
  const CLOSE_PX = 25; // 一步之遥
  let target = null, best = Infinity;
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    if (other.life.dead || other.life.wounded) continue; // 不欺负已倒下的
    const d = explore.distancePx(player.x, player.y, other.x, other.y);
    if (d <= CLOSE_PX && d < best) { best = d; target = other; }
  }
  if (!target) {
    return { ok: true, action: 'message', message: '你攥紧了拳头四下看——身边连个人影都没有。动手得有人才行。' };
  }
  // 叙事化判输赢：不写任何攻击/护甲/概率数字，只靠夜色与语气
  const lit = explore.isNight();
  const narrative = lit
    ? '夜色里你认不出对面是谁，只当是来抢火堆的。你低吼一声扑上去，手里那块石头照着他要紧处就去了。'
    : '你心里那股火压不住了，低吼一声朝他撞过去，照着他要紧的地方就下了手。';
  // 【死了白死】`sourceSeen` = 挨打的人**当场看清了没有**：白天 + 一步之遥（≤25px）⇒ 看得清；
  //   夜色里 ⇒ 看不清（与上面那句"夜色里你认不出对面是谁"是同一个物理事实，只是从两边各说一次）。
  const res = death.inflictWound(target.life, {
    cause: 'wound', severity: 'grave', sourceName: player.name, sourceSeen: !lit
  });
  if (target.socket) {
    target.socket.emit('world:notice', { type: 'wound', text: life.woundPremonition(target.life, isVeteranScout(target)) || res.text });
  }
  savePlayer(target);
  const worldNotice = {
    type: 'combat',
    text: '【近身冲突】' + player.name + '朝' + target.name + '动了手！' + res.text + ' ' + target.name + '倒了下去，血顺着草叶往下淌。'
  };
  return { ok: true, action: 'scout', title: '【动手】', lines: [narrative, res.text], worldNotice, ...observe(playerId) };
}

/** 投掷石块：远距离干扰/轻伤，消耗 1 块卵石 */
function throwStoneCmd(playerId, targetName) {
  const player = state.players.get(playerId);
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0 };
  if ((player.materials.pebble || 0) < 1) {
    return { ok: false, error: '你手里连块石头都没有——先去河滩「捡鹅卵石」。' };
  }
  // 找目标：指定名字 or 最近的活人
  const RANGE_PX = 60; // 投掷距离 ≈ 12 米
  let target = null, best = Infinity;
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    if (other.life.dead || other.life.wounded) continue;
    if (targetName && !other.name.includes(targetName)) continue;
    const d = explore.distancePx(player.x, player.y, other.x, other.y);
    if (d <= RANGE_PX && d < best) { best = d; target = other; }
  }
  if (!target) {
    return { ok: true, action: 'message', title: '【投掷】',
      lines: targetName ? [`你朝${targetName}的方向扔了块石头——没打中，也没人接茬。`]
                        : ['你四下看了看，附近没什么活物值得一砸。'], ...observe(playerId) };
  }
  player.materials.pebble -= 1;
  // 轻伤：severity=light → woundProgress 起步 0.15（≈45 分钟无人管才恶化到 1.0）
  // 【死了白死】远程投掷 **不给名字**：`sourceSeen: false`（十几米外、石块擦着风来，认不出是谁）。
  const res = death.inflictWound(target.life, {
    cause: 'wound', severity: 'light', sourceName: player.name, sourceSeen: false
  });
  life.addFatigue(player.life, 2);
  savePlayer(player);
  if (target.socket) {
    // ⛔ 受创者面板里**不写投掷者的名字**（原来写的是 `${player.name}朝你扔了块石头！`）。
    //    那是"系统替玩家认出了凶手"——与 `sourceSeen: false` 自相矛盾，也违死了白死。
    target.socket.emit('world:notice', { type: 'combat',
      text: `有东西擦着风声砸过来——${res.text}` });
  }
  savePlayer(target);
  const worldNotice = {
    type: 'combat',
    text: `【投石】${player.name}朝${target.name}扔了块石头——${res.text}`
  };
  return { ok: true, action: 'scout', title: '【投掷】',
    lines: [`你攥起一块卵石，朝着${target.name}的方向抡圆胳膊扔了过去。`, res.text],
    worldNotice, ...observe(playerId) };
}

/** 威慑：吼叫示威，不伤人但打断对方当前动作 */
function intimidateCmd(playerId, targetName) {
  const player = state.players.get(playerId);
  const RANGE_PX = 50;
  let target = null, best = Infinity;
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    if (targetName && !other.name.includes(targetName)) continue;
    const d = explore.distancePx(player.x, player.y, other.x, other.y);
    if (d <= RANGE_PX && d < best) { best = d; target = other; }
  }
  if (!target) {
    return { ok: true, action: 'message', title: '【威慑】',
      lines: targetName ? [`你朝${targetName}的方向吼了一嗓子——四下安静，没人应。`]
                        : ['你扯着嗓子吼了一声——远处有鸟扑棱起来，但没人搭腔。'], ...observe(playerId) };
  }
  // 打断对方：清 task + 清 manualCraft（正在分步打制的石片）
  const interrupted = [];
  if (target.task && target.task.status !== 'idle') {
    target.task = null;
    interrupted.push('正在赶路/劳作的活计');
  }
  if (target.manualCraft) {
    target.manualCraft = null;
    interrupted.push('手里那半块石片');
  }
  life.addFatigue(player.life, 2);
  savePlayer(player);
  savePlayer(target);
  if (target.socket) {
    target.socket.emit('world:notice', { type: 'combat',
      text: `${player.name}朝你吼了一嗓子！${interrupted.length ? '你手里的活计一下停住了。' : ''}` });
  }
  const worldNotice = {
    type: 'combat',
    text: `【威慑】${player.name}朝${target.name}吼了一嗓子！${interrupted.length ? `${target.name}的${interrupted.join('和')}一下停住了。` : `${target.name}愣了一下。`}`
  };
  return { ok: true, action: 'scout', title: '【威慑】',
    lines: [`你弓起身子，朝着${target.name}的方向发出一声原始的吼叫——`,
            interrupted.length ? `${target.name}手上的${interrupted.join('和')}一下停住了。`
                               : `${target.name}被你这一吼镇住，愣了片刻。`],
    worldNotice, ...observe(playerId) };
}

/** 破坏陷阱：拆除 / 刨开伪装 / 推倒石台 */
function sabotageTrapCmd(playerId, type) {
  const player = state.players.get(playerId);
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0 };
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下来再动手。' };
  }
  const nearby = traps.nearby(player.x, player.y, 20);
  if (!nearby.length) {
    return { ok: false, error: '你脚边没什么能拆的。' };
  }
  // 按类型预过滤（overturn 只找 deadfall，其他不限制）
  const candidates = type === 'overturn' ? nearby.filter(t => t.type === 'deadfall') : nearby;
  if (!candidates.length) {
    return { ok: false, error: type === 'overturn' ? '附近没有落石机关——没石台可推。' : '你脚边没什么能拆的。' };
  }
  // 找最近的（不随机）
  let target = candidates[0], bestD = Infinity;
  for (const t of candidates) {
    const d = explore.distancePx(player.x, player.y, t.x, t.y);
    if (d < bestD) { bestD = d; target = t; }
  }
  // 自己的陷阱优先
  const mine = candidates.find(t => t.ownerId === player.id);
  if (mine) target = mine;

  const lines = [];
  if (type === 'destroy' || type === 'overturn') {
    // overturn 只能对 deadfall——上面 candidates 已经过滤过了
    const name = type === 'overturn' ? '配重石台' : '整座陷阱';
    traps.removeTrap(target.id);
    life.addFatigue(player.life, 8);
    lines.push(type === 'overturn'
      ? '你扑上去用肩膀顶住滚石的配重，一口气把石台掀了下去——石体砸进土里，机关再也合不上了。'
      : '你手脚并用地扒开覆土，折断绊线，砸烂标记——这座陷阱算废了。');
    lines.push(`【${target.ownerName || '没人'}的${target.name}】彻底没了。`);
  } else { // reveal
    if (target.trapState === 'misfired') {
      return { ok: false, error: '这陷阱早就是废的——覆土已经被揭开过了。' };
    }
    traps.updateTrapState(target.id, 'misfired');
    life.addFatigue(player.life, 5);
    lines.push('你蹲下来，用手指一点点扒开覆土——里面的结构露了出来：绊线、触发石、还有堆在旁边的滚石。');
    lines.push(`现在谁走到这儿都能看出来——这是${target.ownerName || '谁'}的${target.name}。`);
  }
  savePlayer(player);

  // 噪音：附近有其他角色，有概率被察觉（不做数值，只叙事）
  const witnesses = [];
  for (const other of state.players.values()) {
    if (other.id === player.id) continue;
    if (other.life.dead || other.life.wounded) continue;
    const d = explore.distancePx(player.x, player.y, other.x, other.y);
    if (d <= 80) witnesses.push(other);
  }
  if (witnesses.length) {
    const notice = `【动静】${player.name}在附近搞破坏——${type === 'destroy' ? '拆了座陷阱' : type === 'overturn' ? '推倒了石台' : '扒开了个陷阱的覆土'}！`;
    for (const w of witnesses) {
      if (w.socket) w.socket.emit('world:notice', { type: 'combat', text: notice });
    }
    lines.push(`动静不小——附近有人大概听见了。`);
  }
  return { ok: true, action: 'scout', title: '【破坏】', lines, ...observe(playerId) };
}
  return { listDeceasedCmd, conflictCmd, throwStoneCmd, intimidateCmd, sabotageTrapCmd };
};
