'use strict';
// worldMedical.js —— 医疗 + 工具维修指令的实现
//   （自 world.js 第 1809–1992 行整段搬出；world.js 7524 行切分的**第 1 刀**，2026-09-24）
//
// 【为什么先切它】本簇是最适合第一刀的：7 个函数在 world.js 内**只出现 2 处**（定义 + 导出），
//   没有任何内部调用者——命令路由早已在 commands/medical.js / commands/repair.js
//   （它们通过 w.examineWoundCmd(pid) 调回来），所以搬走不牵动任何别的逻辑。
//
// 【依赖注入】本模块**不 require world**（会成环）。世界态相关的 4 件由 world.js 注入：
//   state / observe / isVeteranScout / savePlayer。
//   explore / life 是叶子模块，直接 require 无环。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const explore = require('./explore');
const life = require('./life');

/**
 * @param {object} deps  { state, observe, isVeteranScout, savePlayer, emitItemDestroy }
 */
module.exports = function createWorldMedical(deps) {
  const { state, observe, isVeteranScout, savePlayer, emitItemDestroy } = deps;

// ============ 医疗指令（mud-commands v0.2 §七）============

/** 检视伤口：查看自身/附近角色伤势 */
function examineWoundCmd(playerId) {
  const player = state.players.get(playerId);
  // 优先看自己的，其次看附近最近的 wounded 角色
  let target = player;
  if (!player.life.wounded) {
    let best = Infinity;
    for (const other of state.players.values()) {
      if (other.id === player.id) continue;
      if (!other.life.wounded || other.life.dead) continue;
      const d = explore.distancePx(player.x, player.y, other.x, other.y);
      if (d <= 80 && d < best) { best = d; target = other; }
    }
  }
  const isScout = isVeteranScout(player);
  const text = life.describeWound(target.life, isScout);
  const lines = [];
  if (target.id === player.id) {
    lines.push(text);
  } else {
    lines.push(`你蹲下来查看${target.name}的伤口——` + text);
  }
  // 高阶玩家额外给包扎建议（【认知边界】只讲观感与经验，不点"感染/抗菌"这类现代范畴）
  if (isScout && target.life.septic) {
    lines.push('那股烫已经走到全身，敷什么也只是拖一拖。');
  } else if (isScout && target.life.infected) {
    lines.push('伤口摸着烫手、渗着浑水，光敷兽脂压不住——得找桦树焦油（那东西最压得住）。');
  } else if (isScout && !target.life.woundDressings) {
    lines.push('伤口还没处理，用树皮纤维先包上（降低恶化速度），再考虑敷兽脂。');
  }
  return { ok: true, action: 'scout', title: '【检视伤口】', lines, ...observe(playerId) };
}

/** 包扎：用树皮纤维（materials.bark or inventory 里的树皮纤维） */
function bandageWoundCmd(playerId) {
  const player = state.players.get(playerId);
  if (!player.life.wounded) {
    return { ok: false, error: '你没伤口要包扎。先「检视伤口」看看情况。' };
  }
  // 找树皮纤维：materials 或 inventory
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0 };
  let hasBark = (player.materials.bark || 0) > 0;
  if (!hasBark && player.inventory) {
    for (const it of player.inventory) {
      if (it.type === 'material' && it.kind === 'bark' && it.portions > 0) {
        hasBark = true;
        // 从 inventory 扣
        it.portions -= 1;
        if (it.portions <= 0) {
          const idx = player.inventory.indexOf(it);
          if (idx >= 0) {
            (emitItemDestroy || function () {})(it);   // M02：条目用尽移除前 → token 失效
            player.inventory.splice(idx, 1);
          }
        }
        break;
      }
    }
  }
  if (!hasBark && (player.materials.bark || 0) <= 0) {
    return { ok: false, error: '你没有树皮纤维——先「剥离树皮纤维」。' };
  }
  if (player.materials.bark > 0) player.materials.bark -= 1;
  const r = life.healWound(player.life, 'bandage');
  life.addFatigue(player.life, 1.5);
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【包扎】',
    lines: [`你撕下一条树皮纤维，缠在伤口上勒紧——${r.text}`], ...observe(playerId) };
}

/** 敷兽脂：用 inventory 里的兽脂（skin 类里的 fat） */
function applyFatCmd(playerId) {
  const player = state.players.get(playerId);
  if (!player.life.wounded) {
    return { ok: false, error: '你没伤口要敷。先「检视伤口」看看情况。' };
  }
  // 找兽脂：inventory 里的 fat
  let fatItem = null;
  if (player.inventory) {
    for (const it of player.inventory) {
      if (it.kind === 'fat' && it.portions > 0) { fatItem = it; break; }
    }
  }
  if (!fatItem) {
    return { ok: false, error: '你没有兽脂——先从兽皮上「刮取兽脂」。' };
  }
  fatItem.portions -= 1;
  if (fatItem.portions <= 0) {
    const idx = player.inventory.indexOf(fatItem);
    if (idx >= 0) {
      (emitItemDestroy || function () {})(fatItem);   // M02：条目用尽移除前 → token 失效
      player.inventory.splice(idx, 1);
    }
  }
  const r = life.healWound(player.life, 'fat');
  life.addFatigue(player.life, 1.0);
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【敷兽脂】',
    lines: [`你挖出一点兽脂，抹在伤口上——${r.text}`], ...observe(playerId) };
}

// ============ 工具维修指令（mud-commands v0.2 §八）============

// wear 分档叙事（绝不出现数字）
const WEAR_TIERS = [
  { max: 25, desc: '完好', detail: { stone_axe: '斧头捆得紧实，柄身光滑顺手。', stone_spear: '矛头扎得深稳，皮条绷得紧紧的。', stone_flake: '薄刃齐整，握在手里正称手。' } },
  { max: 50, desc: '略有磨损', detail: { stone_axe: '斧刃缺了几个小口，还能用。', stone_spear: '矛尖磨圆了些，捆扎的皮条有点松。', stone_flake: '刃口钝了些，割皮费劲。' } },
  { max: 75, desc: '明显磨损', detail: { stone_axe: '斧刃崩了大口，一抡就晃——得修了。', stone_spear: '矛头松动，皮条磨得起毛——再刺几下怕是要飞出去。', stone_flake: '刃口全是崩缺，快不成形了。' } },
  { max: 101, desc: '濒临崩裂', detail: { stone_axe: '斧头在柄上晃荡，随时要飞——再用怕是要出事。', stone_spear: '矛头歪斜，捆扎一碰就散——这矛不能再用。', stone_flake: '石片裂了纹，一使劲就要碎。' } },
];

/** 找背包里的石器类工具（含 wear 字段） */
function findTools(player) {
  const TOOL_TYPES = ['stone_axe', 'stone_spear', 'stone_flake'];
  return (player.inventory || []).filter(i => i && TOOL_TYPES.includes(i.type));
}

/** 检视工具：背包里所有石器的磨损状态；高阶玩家识别崩裂风险 */
function inspectToolCmd(playerId) {
  const player = state.players.get(playerId);
  const tools = findTools(player);
  if (!tools.length) {
    return { ok: true, action: 'scout', title: '【检视工具】',
      lines: ['你翻遍了行囊——没有一件像样的石器。斧、矛、石片，一样都没有。'], ...observe(playerId) };
  }
  const isScout = isVeteranScout(player);
  const NAME = { stone_axe: '石斧', stone_spear: '石矛', stone_flake: '石片' };
  const lines = [];
  for (const t of tools) {
    const tier = WEAR_TIERS.find(w => (t.wear || 0) < w.max) || WEAR_TIERS[WEAR_TIERS.length - 1];
    lines.push(`【${NAME[t.type]}·${tier.desc}】${tier.detail[t.type] || ''}`);
    // 高阶玩家额外提示崩裂风险 + 维修指引
    if (isScout && (t.wear || 0) >= 50) {
      lines.push(NAME[t.type] === '石矛'
        ? '老猎人的眼力看得出来：这矛头的捆扎撑不了几下——找条兽筋重新捆过（「修补石矛」）。'
        : '老猎人的眼力看得出来：这刃口再磨下去要崩——找块砾石重新磨过（「重磨刃口」）。');
    }
  }
  return { ok: true, action: 'scout', title: '【检视工具】', lines, ...observe(playerId) };
}

/** 修补石矛：用兽筋重新捆扎矛头（消耗 1 兽筋） */
function repairSpearCmd(playerId) {
  const player = state.players.get(playerId);
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  const spear = (player.inventory || []).find(i => i && i.type === 'stone_spear');
  if (!spear) return { ok: false, error: '你背包里没有石矛要修。' };
  if ((spear.wear || 0) < 20) {
    return { ok: false, error: '这矛还结实着呢——捆扎紧实，不用修。（磨损轻微时修补是浪费兽筋）' };
  }
  if ((player.materials.sinew || 0) < 1) {
    return { ok: false, error: '你手里没有兽筋——先从猎物尸体上「剥离兽筋」。' };
  }
  player.materials.sinew -= 1;
  const before = spear.wear || 0;
  spear.wear = Math.max(5, before - 55);   // 重新捆扎，大幅恢复
  life.addFatigue(player.life, 2);
  savePlayer(player);
  return { ok: true, action: 'scout', title: '【修补石矛】',
    lines: [`你把兽筋浸软，拆开矛头上起毛的旧皮条——石尖重新对正木杆，兽筋一圈圈缠紧，末梢掖进缝里勒死。`,
            `掂在手里再试试——矛头纹丝不动，又跟新捆的一样使了。`], ...observe(playerId) };
}

/** 重磨刃口：用砾石修复石斧/石片刃口（消耗 1 砾石当磨石） */
function regrindEdgeCmd(playerId) {
  const player = state.players.get(playerId);
  player.materials = player.materials || { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 };
  // 找磨损最重的带刃工具（石斧/石片）
  const edged = (player.inventory || []).filter(i => i && (i.type === 'stone_axe' || i.type === 'stone_flake'));
  if (!edged.length) return { ok: false, error: '你背包里没有要磨的带刃石器（石斧/石片）。' };
  const tool = edged.sort((a, b) => (b.wear || 0) - (a.wear || 0))[0];
  if ((tool.wear || 0) < 20) {
    return { ok: false, error: tool.type === 'stone_axe' ? '这斧刃还齐整，不用磨。' : '这石片刃口还行，不用磨。' };
  }
  if ((player.materials.pebble || 0) < 1) {
    return { ok: false, error: '你手里没有砾石当磨石——先去河滩「捡鹅卵石」。' };
  }
  player.materials.pebble -= 1;
  const before = tool.wear || 0;
  tool.wear = Math.max(5, before - 50);   // 重磨刃口，明显恢复
  life.addFatigue(player.life, 2);
  savePlayer(player);
  const label = tool.type === 'stone_axe' ? '石斧' : '石片';
  return { ok: true, action: 'scout', title: '【重磨刃口】',
    lines: [`你蹲在洞口，拣了块粗砺的砂岩砾石当磨石——${label}斜按在石面上，蘸着水一下一下推磨。`,
            `崩缺的刃口一点点磨齐，石粉混着水浆淌下来。磨完对着光看——刃线又直又亮，趁手多了。（磨石用废，已丢弃）`],
    ...observe(playerId) };
}

  return {
    examineWoundCmd, bandageWoundCmd, applyFatCmd,
    findTools, inspectToolCmd, repairSpearCmd, regrindEdgeCmd
  };
};
