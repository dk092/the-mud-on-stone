// trap_repair.js - 大型猎象陷坑"破损→修复→复用"状态机（1:1 真实时间）
// ============================================================================
// 【定位】承接 world.checkHerdPitCollisions 的"触发即破损"：大坑不再一用即弃，
//   转为 broken（伪装失效、坑壁塌损），坑主可按 docs/trap-reuse-and-mammoth-memory.md §二
//   的流程修好再用。全部复用现有指令名（不新增指令）：
//     检查陷阱（commands/trap.js 转发到 checkBigPit）
//     修整坑壁 → 夯实土层 → 覆土伪装 → 试机关（本模块 repairDispatch）
//
// 【状态】进度落共享陷阱记录（物理事实，随 traps.json 持久化，重启不丢）：
//   trap.trapState: 'broken'（破损中）→ 修复完成后回 'armed'
//   trap.repair: { stage, stageStartedAt }
//     stage 0=修整坑壁 1=夯实土层 2=覆土伪装 3=三道已毕、待试机关
//     stageStartedAt=null 表示该道已可开工但尚未动工
//   trap.disturbance：每开工一道 +1（反复扰动 → 高阶动物更易识破，供猛犸象记忆）
//
// 【铁律】
//   - 无数值化：文案不出现分钟/概率/耐久；时段只用太阳影子天色。
//   - 双档：scout 给原始观测（塌方先兆/桩况/扰动痕迹），member 给直接结论。
//   - 知识私有：修复事件只发给坑主本人；非 owner 只见"一口敞开的破坑"。
//   - 修复同施工一样按真实时间推进（开工后人走开也继续干，与 construction 口径一致）。
//   - 不 require world（避免循环依赖）；只 require traps/explore/life。
// ============================================================================

const traps = require('./traps');
const explore = require('./explore');
const life = require('./life');
const permit = require('./permit');   // 离线许可（S4 §3.7：线上无门槛 / 线下需许可；无环）
const learn = require('./learn');     // 学习系统（S6：markMade 进 craftState；无环：learn 只依赖 config+explore）
const chronicle = require('./chronicle');  // T2：托管完工入史（按 trap id 节流；chronicle 不反向依赖本模块，无环）

// T2：陷阱复坑完工入史——只在 broken→armed 真正完工时调一次（手动「试机关」/ 托管自动复坑）。
//   按 trap id 节流（chronicle.recordTrusteeEvent 内部按一个游戏日窗口去重），反复砸破又修好不会刷屏。
//   文案铁律一：部落级叙事、零裸数。
function noteRepairDone(trapId) {
  try {
    chronicle.recordTrusteeEvent({
      type: 'trustee_repair',
      text: '阱绳重新绷紧——石堆旁的手印又添了一枚。',
      targetId: trapId,
      meta: { trapId },
    });
  } catch (err) { console.warn(`[trap_repair] 复坑入史失败：${err.message}`); }
}

const NEAR_PX = 20;              // 必须走回坑边才能动工（同 trapTrigger CHECK_NEAR_PX）
const FATIGUE_MAX = 85;          // 累得站不稳就干不了重活

const isScout = (p) => !!(p && p.role === 'scout');
function linesFor(player, member, scout) {
  if (isScout(player)) return scout.slice();          // 铁律 3：scout 永远原始观测
  // member：先 craftState 判会不会（scoutGate），不会也给原始观测
  if (learn.passesScoutGate(player, 'repair:trap')) return [member];
  return scout.slice();
}

// ---------------------------------------------------------------------------
// 工序表：durationMs 是 1:1 真实毫秒（玩家文案绝不出现）
// ---------------------------------------------------------------------------
const STAGES = [
  {
    id: 'resurface', cmd: '修整坑壁', durationMs: 2 * 3600 * 1000,
    startMember: '你下了坑，把塌下来的半壁松土一锹锹清出去，再把坑壁重新削直、拍实——塌过一回的坑壁，得先让它立得住。',
    startScout: [
      '【修整坑壁·开工】',
      '清淤：塌方土自 T 沟向外逐段清出',
      '削壁：沿原垂直线修壁，松层全部剥除',
      '拍实：由下而上分段拍压，先立半壁再看全程'
    ],
    doneMember: '坑壁重新立直了，塌方清得干干净净，脚踩上去不再簌簌掉土。',
    doneScout: [
      '【修整坑壁·收工】',
      '塌方淤土清尽，坑壁恢复近垂直',
      '松层剥除，壁面拍压密实，无剥落先兆'
    ]
  },
  {
    id: 'ram', cmd: '夯实土层', durationMs: 1.5 * 3600 * 1000,
    startMember: '你用木槌一段一段砸实坑壁与坑底的土层——T 形沟两壁尤其用心，那道沟要再卡得住象脚才行。',
    startScout: [
      '【夯实土层·开工】',
      '夯具：木槌分段夯压，坑壁与沟底并行',
      '重点：T 形沟两壁与沟底，受自重冲击最大',
      '判定：夯音由闷转脆为一段，逐段推进'
    ],
    doneMember: '土层砸得瓷实了。你踹了一脚坑壁，纹丝不动——这下再有大东西砸进来，坑壁接得住。',
    doneScout: [
      '【夯实土层·收工】',
      '坑壁/沟底夯压完成，密实度均匀',
      '塌方风险：暂消；侧壁无裂纹延展'
    ]
  },
  {
    id: 'disguise', cmd: '覆土伪装', durationMs: 1 * 3600 * 1000,
    startMember: '你重新折来枯枝搭在坑口，撒土、铺叶，把那片新翻的土色一点点揉回荒地本来的样子。',
    startScout: [
      '【覆土伪装·开工】',
      '承托：枯枝纵横搭口，承重不压厚',
      '掩色：浮土薄覆、枯叶贴色，压住新翻土痕',
      '注意：扰动痕迹比初挖时重，兽类未必再信这一片地面'
    ],
    doneMember: '坑面又盖住了。只是这片地被翻过不止一回，土色总比四邻新上些许——愿不愿信，是兽的事了。',
    doneScout: [
      '【覆土伪装·收工】',
      '枯枝承托、浮土掩色完成',
      '遗留观测：反复扰动痕迹仍在，色差比初成坑时明显；',
      '> 高阶兽类对此地的戒心未必能完全骗回。'
    ]
  },
  {
    id: 'test', cmd: '试机关', instant: true,
    startMember: '你挑根断枝往坑面一搭——枝条应声陷落，直直卡进底下那道沟里。坑成了，又衔在荒地肚子里了。',
    startScout: [
      '【试机关】',
      '承重测试：枯枝落点居中，直坠入 T 沟',
      '桩况：沟底尖桩未松，指向如初',
      '坑壁：无回音异响，夯实层未开裂',
      '> 陷坑恢复待发，重新记入你的经验地图。'
    ]
  }
];

const REPAIR_CMDS = new Set(STAGES.map(s => s.cmd));

// ---------------------------------------------------------------------------
// 查找：玩家身边自己的破损大坑（共享层为准，mark 同步随动）
// ---------------------------------------------------------------------------
function findNearbyBrokenPit(player, rangePx) {
  // P2-3（docs/07 R2 方案A）：修坑不再锁 owner——任何人在场都可修任何破损大坑。
  // 唯一约束：正被别人修到一半的坑（t.repair 有主）不可抢着起头（"谁修算谁的贡献"）。
  const list = traps.nearby(player.x, player.y, rangePx)
    .filter(t => t.type === 'big_pit' && t.trapState === 'broken'
      && !(t.repair && t.repair.stageStartedAt && t.repair.byId && t.repair.byId !== player.id));
  if (!list.length) return null;
  list.sort((a, b) => explore.distancePx(player.x, player.y, a.x, a.y) - explore.distancePx(player.x, player.y, b.x, b.y));
  return list[0];
}

// 完工后把 owner 私有 mark 的 trapState 同步回 armed（知识私有：只动本人的）
function syncOwnerMark(player, trapId, state) {
  const marks = (player.marks && player.marks.confirmed) || [];
  const m = marks.find(x => x.id === trapId);
  if (m) m.trapState = state;
}

// ---------------------------------------------------------------------------
// 指令分发（world.command 在 construction 循环之前调用；不适用时返回 null 放行）
// 返回 null | { ok:false, error } | { ok:true, title, lines }
// ---------------------------------------------------------------------------
function repairDispatch(player, raw) {
  if (!REPAIR_CMDS.has(raw)) return null;
  const t = findNearbyBrokenPit(player, NEAR_PX);
  if (!t) return null; // 身边没有自己的破损大坑 → 交给后续路由（落石施工的"试机关"等同名指令）

  // 开工守卫（与 construction 同口径）
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再修坑。' };
  }
  if (player.craft) {
    return { ok: false, error: '你手里正打着石器，等那件成了再来修坑。' };
  }
  if (player.building) {
    return { ok: false, error: '你手上已有一处没干完的活——先把它做完或停了。' };
  }
  if (player.life && player.life.fatigue > FATIGUE_MAX) {
    return { ok: false, error: '你累得腿都抬不动，先歇够了再来修坑。' };
  }

  const rp = t.repair || null;
  const idx = STAGES.findIndex(s => s.cmd === raw);

  // —— 试机关：收尾——
  if (raw === '试机关') {
    if (!rp || rp.stage < 3) {
      return { ok: false, error: '坑壁还塌着、土还松着，试什么机关？先把「修整坑壁」的活干起来。' };
    }
    traps.patchTrap(t.id, {
      trapState: 'armed',
      repair: null,
      disturbance: (t.disturbance || 0) + 1
    });
    syncOwnerMark(player, t.id, 'armed');
    noteRepairDone(t.id);   // T2：复坑完工入史（按 trap id 节流）
    // 【S4 §3.7 第 4 条 b】在线把"破损→修复→复用"整个来回跑通一次 ⇒ 解锁 `repair:trap`
    //   （离线完成不解锁——那道门写在 permit.grant 里）
    permit.grant(player, permit.REPAIR_TRAP);
    // 【S6】同样：亲手完成一次完整复坑 ⇒ craftState 记一次（scoutGate 未来铺路；目前 trap_repair 还没改 linesFor）
    learn.markMade(player, 'repair:trap', Date.now());
    const st = STAGES[3];
    return { ok: true, title: '【试机关】', lines: linesFor(player, st.startMember, st.startScout) };
  }

  // —— 三道修复工序 ——
  if (!rp) {
    // 尚未开工：只有第一道能起头
    if (idx !== 0) {
      return { ok: false, error: '坑壁还塌着呢——先「修整坑壁」，别的活排在它后头。' };
    }
    return startStage(player, t, 0);
  }
  if (rp.stageStartedAt) {
    // 上一道还在干：给进度叙事，不重开
    const st = STAGES[rp.stage];
    return { ok: true, title: `【${st.cmd}·进行中】`, lines: [halfwayLine(rp.stage, st)] };
  }
  if (rp.stage === idx) {
    return startStage(player, t, idx);
  }
  if (idx < rp.stage) {
    return { ok: false, error: `${STAGES[idx].cmd}的活已经干过了——眼下该做的是「${STAGES[rp.stage].cmd}」。` };
  }
  // idx > rp.stage：跳序
  return { ok: false, error: `还没到那一步——眼下该做的是「${STAGES[rp.stage].cmd}」。` };
}

function halfwayLine(stageIdx, st) {
  const mid = [
    '坑里的活干到一半——坑壁刚清出小半面，还得接着修。',
    '木槌声在坑底闷闷地响，土层砸实了几段，还差着火候。',
    '枯枝搭了小半张坑口，土色还没揉匀。'
  ];
  return mid[stageIdx] || st.startMember;
}

// 开工：写进度 + 扰动 +1，返回开工叙事
function startStage(player, t, idx) {
  traps.patchTrap(t.id, {
    repair: { stage: idx, stageStartedAt: Date.now(), byId: player.id },
    disturbance: (t.disturbance || 0) + 1
  });
  const st = STAGES[idx];
  return { ok: true, title: `【${st.cmd}】`, lines: linesFor(player, st.startMember, st.startScout) };
}

// ---------------------------------------------------------------------------
// 托管成链（S5 · **离合项**）：`托管 维护陷阱` —— 人在坑边时，把修复工序一道接一道做完，
//   三道全毕自动「试机关」复坑；近旁若还有自己的破损大坑，接着起头。
//
//   ⚠️ **离合：仅在线推进**（`permit.CLUTCH`，用户 2026-09-23 定）。
//      "狩猎是需要玩家亲自去执行的"——修坑紧贴狩猎（就位/善后），所以踩离合：
//      玩家在场（在线且在坑边）才走得动；人一走开 / 下线，托管标记即清、进度停住。
//      ⇒ 本项**永不**获得离线许可，与 `offlinePermit` 总开关无关。
// ---------------------------------------------------------------------------
/** 起托管：校验 + 落 `player.repairTask`（唯一写入点） */
function hostRepair(player) {
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再说。' };
  }
  if (player.craft || player.manualCraft) {
    return { ok: false, error: '你手里正打着石器——先把它停了，再托管修坑。' };
  }
  if (player.building) {
    return { ok: false, error: '你手上已有一处没干完的施工——先把它做完或停了。' };
  }
  if (!findNearbyBrokenPit(player, NEAR_PX)) {
    return { ok: false, error: '你脚边没有自己的破坑——先走到坑边，再托管修坑。' };
  }
  player.repairTask = { startedAt: Date.now() };
  return {
    ok: true, action: 'scout', title: '【托管 · 维护陷阱】',
    lines: [
      isScout(player)
        ? '> 你把修坑的活计自己盯着：人在坑边，一道完了就接着下一道，三道毕自动试机关。'
        : '你挽起袖子守在坑边——一道活干完，手不停，接着下一道；人在跟前，这活才走得动。',
      '（走开或下线，这活就停下。）'
    ]
  };
}
/** 停托管：清标记（进度保留，不返还已耗体力） */
function stopRepairHosting(player) {
  if (!player.repairTask) return false;
  player.repairTask = null;
  return true;
}

// ---------------------------------------------------------------------------
// 主循环 tick：每 5s 由 world 转发（players 全量）
//   · **离合门**：离线一律不推进（狩猎侧三件在线专属，见 permit.CLUTCH）——
//     离线时把"已开工未干完"的那一道退回"可开工但未动工"（未完成作废）。
//   · 在线：到点的工序照常收工；**有 `repairTask`** 时自动接下一道 / 自动试机关 / 接着下一口坑。
// 返回 [{ player, title, lines }] —— index 只把事件发给坑主本人 socket
// ---------------------------------------------------------------------------
function tickRepairs(players) {
  const out = [];
  const now = Date.now();
  for (const p of (players || [])) {
    if (!p) continue;

    // —— 离合门（S5）：离线 ⇒ 零推进 ——
    if (!permit.hasPermit(p, permit.REPAIR_TRAP)) {
      let dropped = false;
      for (const t of traps.allTraps()) {
        if (t.type !== 'big_pit' || t.trapState !== 'broken' || !(t.repair && t.repair.byId === p.id)) continue;
        const rp0 = t.repair;
        if (!rp0 || !rp0.stageStartedAt) continue;
        traps.patchTrap(t.id, { repair: { stage: rp0.stage, stageStartedAt: null } });  // 中止：退回"可开工但未动工"
        dropped = true;
      }
      if (p.repairTask) p.repairTask = null;   // 兜底（leaveWorld 已清；防手改存档）
      if (dropped) life.recordLifeEvent(p.life, 'event', '你撂下的修坑活计，人在跟前才走得动 —— 人一走开，手底下的活就停在了半道。');
      continue;
    }

    const mine = traps.allTraps().filter(t => t.type === 'big_pit' && t.trapState === 'broken' && t.repair && t.repair.byId === p.id);

    // —— 1) 已开工的那一道：到点收工 ——
    for (const t of mine) {
      const rp = t.repair;
      if (!rp || !rp.stageStartedAt) continue;
      const st = STAGES[rp.stage];
      if (!st || rp.stage >= 3) continue;
      if (now - rp.stageStartedAt < st.durationMs) continue;

      const nextStage = rp.stage + 1;
      const lines = linesFor(p, st.doneMember, st.doneScout);
      if (nextStage >= 3) {
        traps.patchTrap(t.id, { repair: { stage: 3, stageStartedAt: null } });
        lines.push('再「试机关」，这坑就能重新用。');
      } else {
        traps.patchTrap(t.id, { repair: { stage: nextStage, stageStartedAt: null } });
        lines.push(`接下来是「${STAGES[nextStage].cmd}」。`);
      }
      out.push({ player: p, title: `【${st.cmd}·成了】`, lines });
    }

    if (!p.repairTask) continue;   // 没托管 ⇒ 到此为止（下一步玩家自己下令）

    // —— 2) 托管成链：自动往下接（在线专属，须人在跟前） ——
    const near = findNearbyBrokenPit(p, NEAR_PX);
    if (!near) continue;           // 人不在坑边 / 没有别的破坑 ⇒ 停在这儿等
    if (p.life && p.life.fatigue > FATIGUE_MAX) {
      p.repairTask = null;
      life.recordLifeEvent(p.life, 'event', '你累得腿都抬不动了，修坑的活计自己停了下来 —— 歇够了再接着干。');
      continue;
    }
    const rp = near.repair || null;
    if (rp && rp.stageStartedAt) continue;      // 正在干，等它到点
    if (rp && rp.stage >= 3) {
      // 三道全毕 ⇒ 自动试机关（复坑），随后下一轮找下一口
      traps.patchTrap(near.id, { trapState: 'armed', repair: null, disturbance: (near.disturbance || 0) + 1 });
      syncOwnerMark(p, near.id, 'armed');
      noteRepairDone(near.id);   // T2：托管三道毕自动复坑完工入史
      const st = STAGES[3];
      out.push({ player: p, title: '【试机关·托管】', lines: linesFor(p, st.startMember, st.startScout) });
      continue;
    }
    const idx = rp ? rp.stage : 0;
    traps.patchTrap(near.id, { repair: { stage: idx, stageStartedAt: now, byId: p.id }, disturbance: (near.disturbance || 0) + 1 });
    const st = STAGES[idx];
    out.push({ player: p, title: `【${st.cmd}·托管】`, lines: linesFor(p, st.startMember, st.startScout) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// "检查陷阱"（commands/trap.js 转发）：身边是自己的大坑时给双档诊断
// 返回 null（附近没有自己的大坑，交回调用方）| { title, lines }
// ---------------------------------------------------------------------------
function checkBigPit(player, t) {
  if (!t) return null;
  if (t.trapState === 'broken') {
    const rp = t.repair;
    let progressLine;
    if (!rp) {
      progressLine = isScout(player)
        ? '> 尚未动工；可按「修整坑壁 → 夯实土层 → 覆土伪装 → 试机关」复坑。'
        : '得把坑重新修一遍：先「修整坑壁」。';
    } else if (rp.stageStartedAt) {
      progressLine = isScout(player)
        ? `> 当前进度：${STAGES[rp.stage].cmd}进行中，活没停。`
        : `你正在干着「${STAGES[rp.stage].cmd}」的活，还没干完。`;
    } else if (rp.stage >= 3) {
      progressLine = isScout(player)
        ? '> 修复工序全毕；「试机关」即可复坑。'
        : '三道活都干完了，就差「试机关」。';
    } else {
      progressLine = isScout(player)
        ? `> 修复中断于「${STAGES[rp.stage].cmd}」之前；从这道接着干。`
        : `修到一半撂下了——下一步是「${STAGES[rp.stage].cmd}」。`;
    }
    return {
      title: '【坑破了】',
      lines: isScout(player)
        ? [
            '【坑体检查】',
            '伪装：整体失效，坑口敞露，围土塌散',
            '坑壁：落坑侧壁滑塌，T 沟有淤土',
            '桩况：沟底尖桩半数歪斜，尚可复扶',
            '塌方先兆：未夯实壁段仍有剥落迹象，人畜勿近',
            '扰动：反复翻动的土痕明显，兽类远观即疑',
            progressLine
          ]
        : [
            '你走到坑边——坑就赤裸裸敞在荒地上，坑壁塌了半边，围土散了一地，一眼就能瞧出是个坑。',
            '底下那道沟还卡得死，桩也还剩几根能扶的。修一修还能再用。',
            progressLine
          ]
    };
  }
  // armed：完好
  return {
    title: '【坑完好】',
    lines: isScout(player)
      ? [
          '【坑体检查】',
          '伪装：枯枝承托、浮土掩色，与周边荒地同质',
          '坑口：承重面无塌陷，围土完整',
          '> 待发状态；坑位仍记在你的经验地图。'
        ]
      : ['你蹲下按了按坑面的伪装——枯枝还韧着，浮土颜色和四邻荒地一个样。坑好好地藏着，就等它该等的东西。']
  };
}

module.exports = { repairDispatch, tickRepairs, checkBigPit, REPAIR_CMDS,
  hostRepair, stopRepairHosting, findNearbyBrokenPit, STAGES };
