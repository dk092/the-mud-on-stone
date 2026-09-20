// server/commands/smoke.js
// 火塘 / 熏沟 / 熏房 指令组
// worldRef: { state, observe, savePlayer, inCave, addFoodToBag, smoke, life, explore, CONFIG, FOOD_LABEL, quant }
'use strict';

const SMOKE_MATCHES = [
  { keys: ['生火', '点火', '架火', '烧火'], needArg: false },
  { keys: ['添柴', '加柴', '加火', '续火'], needArg: true },
  { keys: ['查看火', '看火', '看火塘', '查看火塘'], needArg: false },
  { keys: ['装熏', '码熏', '上熏'], needArg: true },
  { keys: ['取熏', '收熏', '取肉干'], needArg: true },
  { keys: ['查看熏制', '看熏房', '看熏沟', '查看熏房', '查看熏沟'], needArg: false },
];

module.exports = function dispatch(raw, playerId, world) {
  const { state, observe, savePlayer, inCave, smoke, life, explore, CONFIG, FOOD_LABEL } = world;
  const player = state.players.get(playerId);

  // 生火
  if (raw === '生火' || raw === '点火' || raw === '架火' || raw === '烧火') {
    if (!CONFIG.smokeEnabled()) return { ok: false, error: '眼下这世道，火还点不起来。' };
    if (player.task && player.task.status === 'moving') {
      return { ok: false, error: '你还在赶路，先停下再生火。' };
    }
    player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0 };
    const near = smoke.nearby(player.x, player.y, 12, ['fire']);
    if (near && smoke.isLit(near)) {
      return { ok: false, error: '脚边这堆火还烧着——要它更久，就「添柴」。' };
    }
    if ((player.materials.wood || 0) < 1) {
      return { ok: false, error: '身上一根柴都没有——先去枯木丛「捡枯枝」折几根回来。' };
    }
    player.materials.wood -= 1;
    const f = smoke.ignite(player);
    life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
    life.addFatigue(player.life, 1.5);
    savePlayer(player);
    const lines = ['你拢起一堆干枝，用火绒引着——火苗先是一跳一跳，随后稳稳烧起来。'];
    lines.push(...smoke.describe(f, player));
    return { ok: true, action: 'scout', title: '【生火】', lines, ...observe(playerId) };
  }

  // 添柴 [n]
  if (raw === '添柴' || raw === '加柴' || raw === '加火' || raw === '续火' ||
      /^添柴\s*\d*$/.test(raw) || /^加柴\s*\d*$/.test(raw)) {
    player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0 };
    const p = smoke.nearby(player.x, player.y, 20, ['fire', 'house']);
    if (!p) return { ok: false, error: '近旁没有火塘（也没有熏房灶膛）——先「生火」，或走到火边添。' };
    const m = /(\d+)/.exec(raw);
    let want = m ? Math.max(1, parseInt(m[1], 10)) : 1;
    const have = player.materials.wood || 0;
    if (have <= 0) return { ok: false, error: '身上一根柴都没有——先去枯木丛「捡枯枝」。' };
    want = Math.min(want, have);
    const added = smoke.feed(p, want);
    if (added <= 0) {
      return { ok: false, error: '这堆柴已经堆得不能再高了——烧掉些再添。' };
    }
    player.materials.wood -= added;
    life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
    life.addFatigue(player.life, 1.0);
    savePlayer(player);
    const lines = [`你往${p.type === 'house' ? '灶膛' : '火塘'}里添了几根枯木，火头一旺，热浪又逼上来。`];
    if ((player.materials.wood || 0) === 0) lines.push('身上最后一根柴也用完了——要接着烧，得再去折。');
    lines.push(...smoke.describe(p, player));
    return { ok: true, action: 'scout', title: '【添柴】', lines, ...observe(playerId) };
  }

  // 查看火
  if (raw === '查看火' || raw === '看火' || raw === '看火塘' || raw === '查看火塘') {
    const f = smoke.nearby(player.x, player.y, CONFIG.config.smoke.fireWarmRadiusPx, ['fire'])
      || smoke.nearby(player.x, player.y, CONFIG.config.smoke.fireWarmRadiusPx, ['house']);
    if (!f) return { ok: false, error: '近旁看不见火——先「生火」，或走近些。' };
    return { ok: true, action: 'scout', title: '【火塘】', lines: smoke.describe(f, player), ...observe(playerId) };
  }

  // 装熏 [n]
  if (raw === '装熏' || raw === '码熏' || raw === '上熏' ||
      /^装熏\s*\d*$/.test(raw) || /^码熏\s*\d*$/.test(raw)) {
    if (player.task && player.task.status === 'moving') {
      return { ok: false, error: '你还在赶路，先停下再码货。' };
    }
    const p = smoke.nearby(player.x, player.y, 20, ['trench', 'house']);
    if (!p) return { ok: false, error: '近旁没有熏制的地方——先「挖熏沟」或「建熏房」。' };
    const items = (player.inventory || [])
      .filter(i => i.type === 'food' && smoke.canSmoke(i.kind) && (i.portions || 0) > 0)
      .sort((a, b) => (a.storedAt || 0) - (b.storedAt || 0));
    if (!items.length) {
      return { ok: false, error: '你身上没有可熏的肉——先去「割肉」，或取些半干肉来。' };
    }
    if (smoke.freeCapacity(p) <= 0) {
      return { ok: false, error: '这里塞满了——先出一批成品，腾出位置再来。' };
    }
    const m = /(\d+)/.exec(raw);
    let budget = m ? Math.max(1, parseInt(m[1], 10)) : Infinity;

    let total = 0;
    const kinds = new Set();
    for (const it of items) {
      if (budget <= 0) break;
      const want = Math.max(1, Math.min(it.portions, budget));
      const r = smoke.deposit(p, it.kind, it.label, want, it.storedAt, player);
      if (!r.ok || r.took <= 0) break;
      it.portions -= r.took;
      total += r.took;
      kinds.add(FOOD_LABEL[it.kind] || it.kind);
      budget -= r.took;
    }
    if (total <= 0) return { ok: false, error: '没能码进去——先清清位置。' };
    player.inventory = (player.inventory || []).filter(i => !(i.type === 'food' && (i.portions || 0) <= 0));
    life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
    life.addFatigue(player.life, 2.0);
    savePlayer(player);

    const what = p.type === 'house' ? '熏房' : '熏沟';
    const lines = [`你把${[...kinds].join('、')}一条条挂上${what}的横杆，摊开、不叠着——烟才走得均匀。`];
    if (p.type === 'house' && (p.wood || 0) <= 0) {
      lines.push('灶膛里还没柴——得有人「添柴」，烟才起得来。');
    } else if (p.type === 'house') {
      lines.push(`成批出肉干得凑人手：在场的人不够，烟在梁下压不成层。`);
    } else {
      lines.push('沟里得一直有火塘的热气引着，烟才顺着沟走。');
    }
    lines.push(...smoke.describe(p, player));
    return { ok: true, action: 'scout', title: '【装熏】', lines, ...observe(playerId) };
  }

  // 取熏 [n]
  if (raw === '取熏' || raw === '收熏' || raw === '取肉干' ||
      /^取熏\s*\d*$/.test(raw) || /^收熏\s*\d*$/.test(raw)) {
    const p = smoke.nearby(player.x, player.y, 20, ['trench', 'house']);
    if (!p) return { ok: false, error: '近旁没有熏制的地方——先「挖熏沟」或「建熏房」。' };
    if (smoke.outputTotal(p) <= 0) {
      if (p.lastStall === 'tenders') return { ok: false, error: '还没熏出来——人不够，烟压不住。多叫几个人来守着。' };
      if (p.lastStall === 'wood') return { ok: false, error: '还没熏出来——灶膛缺柴，火头续不上。' };
      if (p.lastStall === 'fire') return { ok: false, error: '还没熏出来——旁边那堆火灭了，沟里凉着。' };
      return { ok: false, error: '还没熏出东西来——得等烟火慢慢把水汽逼出去。' };
    }
    const m = /(\d+)/.exec(raw);
    const want = m ? Math.max(1, parseInt(m[1], 10)) : Infinity;
    const r = smoke.take(p, want);
    if (!r) return { ok: false, error: '梁上已经没剩下什么了。' };
    world.addFoodToBag(player, r.kind, r.label, r.portions, r.storedAt);
    life.refresh(player.life, { night: explore.isNight(), inShelter: inCave(player.x, player.y) });
    life.addFatigue(player.life, 1.0);
    savePlayer(player);
    const lines = smoke.batchFeedback(p, player);
    lines.unshift(`你从横杆上取下一批${FOOD_LABEL[r.kind] || r.label}，收进皮囊。`);
    return { ok: true, action: 'scout', title: '【取熏】', lines, ...observe(playerId) };
  }

  // 查看熏制
  if (raw === '查看熏制' || raw === '看熏房' || raw === '看熏沟' ||
      raw === '查看熏房' || raw === '查看熏沟') {
    const p = smoke.nearby(player.x, player.y, 20, ['trench', 'house']);
    if (!p) return { ok: false, error: '近旁没有熏制的地方——先「挖熏沟」或「建熏房」。' };
    return { ok: true, action: 'scout', title: '【熏制】', lines: smoke.describe(p, player), ...observe(playerId) };
  }

  return null; // 不匹配
};
