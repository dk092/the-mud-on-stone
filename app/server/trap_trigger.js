// trap_trigger.js - 落石陷阱（deadfall）触发与捕获状态机（1:1 真实时间）
// ============================================================================
// 【定位】承接 construction.js 的"施工完成"：落石陷阱 mark 落成时 trapState='armed'，
// 本模块负责被动触发层——世界主循环每 5s 推一拍 tickDeadfall，按附近小猎物活跃度
// 给一个极小的逐拍触发概率；触发后 roll 三种结局，并把结果写回 mark.trapState。
//
// 【mark 上的 trapState 状态机（不另建持久化，随 player.marks.confirmed 一起存档）】
//   armed    已布设、待触发（施工完成初始态）
//   prey     有货：落石压着雪兔/肥獾，等玩家来收
//   misfired 误触发：机关空响塌了，猎物跑了，需重设
//   wounded  猎物挂彩挣脱：在陷阱旁另推一条"血迹拖痕"私有 mark，可循血迹追
//
// 【铁律】
//   - 玩家-facing 文案绝不出现概率/分钟/攻击力/耐久等数字；时段只用太阳/影子/天色。
//   - 双档：player.role==='scout' 给原始观测（坐标/角度/痕迹），member 给直接结论。
//   - 知识私有：触发事件与血迹 mark 只发给/只写进建造者本人，不跨玩家同步。
//   - 不 require world（避免循环依赖）；只 require life/explore/fauna 只读。
//   - 大型猎象陷坑的被动落坑由 world.checkHerdPitCollisions 负责，本模块只读
//     fauna.getTrappedNearby 顺带提一句"不远处坑里还困着一头巨兽"，绝不写 trapped。
// ============================================================================

const life = require('./life');
const explore = require('./explore');
const fauna = require('./fauna');
const traps = require('./traps'); // 共享层：deadfall 状态迁移/收陷阱时同步

// ---------------------------------------------------------------------------
// 内部常量（玩家文案绝不出现）
// ---------------------------------------------------------------------------
const PREY_NEAR_PX      = 60;    // 统计附近 bush/wood 资源点半径（算小猎物活跃度）
const CHECK_NEAR_PX     = 20;    // "检查/收陷阱"指令要求离陷阱多近
const TRIGGER_PER_ACTIVE = 0.00018; // 每个 nearby 小猎物点，每 5s 一拍的触发概率
const MAX_TRIGGER_P      = 0.003;  // 触发概率封顶（猎物再多也不至于狂响）
const PREY_CHANCE        = 0.60;   // 触发后：捕获成功率（对小猎物偏高）
const MISFIRE_CHANCE     = 0.20;   // 触发后：误触发空响占比（余下表受伤挣脱）
const MEAT_HARE          = 18;     // 雪兔肉量（内部，feed 到 hunger 0~100）
const MEAT_BADGER        = 26;     // 肥獾肉量
// GAP-1：玩家误踩自己布设的机关（非致死，和夜袭同尺度）
const PLAYER_TRIP_PX     = 12;     // 走多近算"踩到绊线"
const PLAYER_TRIP_P      = 0.0008;  // 每 5s 一拍，走着路过时自己触发的概率（极罕见，一两个月踩一次）
const PLAYER_BRUISE_HP   = 8;      // 砸一下扣的健康值（非致死，健康下限 0）

const isScout = (p) => !!(p && p.role === 'scout');
function linesFor(player, member, scout) {
  return isScout(player) ? scout.slice() : [member];
}

// 资源中心点（width/height 缺省 16）；与 construction/world 取点口径一致
function resCenter(r) {
  return { cx: r.x + (r.width || 16) / 2, cy: r.y + (r.height || 16) / 2 };
}

// nearby bush/wood 资源点数量 → 小猎物活跃度（雪兔/肥獾在灌丛枯木间钻）
function countPreyActivity(mx, my, resources) {
  let n = 0;
  for (const r of (resources || [])) {
    if (r.subtype !== 'bush' && r.subtype !== 'wood') continue;
    const { cx, cy } = resCenter(r);
    if (explore.distancePx(mx, my, cx, cy) <= PREY_NEAR_PX) n += 1;
  }
  return n;
}

// 找玩家身边最近的、他自己布下的落石陷阱 mark（rangePx 内才认）
function findNearbyOwnTrap(player, rangePx) {
  let best = null, bestD = Infinity;
  const list = (player && player.marks && player.marks.confirmed) || [];
  for (const m of list) {
    if (m.name !== '落石陷阱') continue;
    const d = explore.distancePx(player.x, player.y, m.x, m.y);
    if (d < bestD) { bestD = d; best = m; }
  }
  if (!best || bestD > rangePx) return null;
  return best;
}

// ---------------------------------------------------------------------------
// 触发后三种结局的文案（双档）
// ---------------------------------------------------------------------------
const OUTCOME_TEXT = {
  prey: {
    hare: {
      member: '你刚挨近坡下，头顶那道落石机关"轰隆"一声翻了——赶上去一看，石头底下压着只雪兔，还在蹬腿挣，耳朵冻得通红。',
      scout: [
        '【落石触发观测】',
        '机关：肘节脱扣，巨石沿预设滑槽落下',
        '落点：压在绊线触发点正下方，石体未侧翻',
        '猎物：小型啮齿类（雪兔），后肢仍在蹬土',
        '痕迹：蹲伏处残留体温印痕，血极少',
        '> 已捕获，可前往收取。'
      ]
    },
    badger: {
      member: '落石"轰隆"一声砸实了——你绕到石头另一头，底下压着只肥獾，胖乎乎地还在哼唧蹬腿，皮毛热乎着。',
      scout: [
        '【落石触发观测】',
        '机关：肘节脱扣，巨石落位',
        '猎物：中型穴居兽（肥獾），皮毛厚，仍有气息',
        '痕迹：前爪刨土深，滚落方向与滑槽一致',
        '> 已捕获，可前往收取。'
      ]
    }
  },
  misfired: {
    member: '坡上传来一声空响——你跑过去一看，石头是砸下来了，却扑了个空。绊线缠在了枯藤上，那小东西早没影了。机关还塌着，得重新架。',
    scout: [
      '【落石误触发观测】',
      '机关：肘节虽脱扣，触发点偏移',
      '落点：巨石砸在空地上，无压痕',
      '痕迹：绊线与枯藤缠绕，旁有小型兽类窜走爪印',
      '> 空响，需重新设绊线与肘节。'
    ]
  },
  wounded: {
    member: '落石砸下去的声儿不对——没压实。你凑过去，石头边上一溜血迹，拖行的印子往坡下去了。那小东西挂了彩，跑了。顺着血追，兴许还能撵上。',
    scout: [
      '【落石未中观测】',
      '机关：肘节脱扣，巨石落点偏前',
      '痕迹：石缘擦过体侧，血滴自落点向坡下呈拖行状',
      '猎物：受伤后跛行，爪印深浅不均',
      '> 血痕方向已刻入你的经验地图；循"观察兽迹"可追。'
    ]
  }
};

// ---------------------------------------------------------------------------
// 主循环 tick：每 5s 由 world 转发进来
// players: 玩家数组；resources: world.state.resources（由 world 闭包传入）
// 返回 [{ player, title, lines }] —— index 只把这些事件发给建造者本人 socket
// ---------------------------------------------------------------------------
function tickDeadfall(players, resources) {
  const out = [];
  for (const p of (players || [])) {
    if (!p || !p.marks || !p.marks.confirmed) continue;
    // 快照遍历：本拍可能往 confirmed 里 push 血迹 mark
    for (const m of [...p.marks.confirmed]) {
      if (m.name !== '落石陷阱') continue;
      if (m.trapState && m.trapState !== 'armed') continue; // 只处理待触发的
      m.trapState = m.trapState || 'armed';

      // 附近小猎物活跃度 → 逐拍触发概率
      const activity = countPreyActivity(m.x, m.y, resources);
      const triggerP = activity > 0 ? Math.min(MAX_TRIGGER_P, activity * TRIGGER_PER_ACTIVE) : 0;
      const preyHit = Math.random() < triggerP;

      if (!preyHit) {
        // GAP-1：这一拍猎物没踩中，才看玩家有没有自己路过踩到绊线。
        //   玩家正在移动 + 走得极近 → 极罕见（0.08%/5s）自己触发，砸伤自己（非致死）。
        //   站着不动检查陷阱时不会触发（眼睛盯着路呢）；赶路、天黑、拖东西时才容易出事。
        const dOwner = explore.distancePx(p.x, p.y, m.x, m.y);
        const isMoving = p.task && p.task.status === 'moving';
        if (isMoving && dOwner <= PLAYER_TRIP_PX && Math.random() < PLAYER_TRIP_P) {
          m.trapState = 'misfired';
          traps.updateTrapState(m.id, 'misfired');
          p.life.health = Math.max(0, p.life.health - PLAYER_BRUISE_HP);
          life.addFatigue(p.life, 15);
          life.refresh(p.life, { night: explore.isNight() });
          out.push({
            player: p,
            title: '【自己绊了自己】',
            lines: isScout(p)
              ? [
                  '【误触发观测】',
                  '绊线被自己脚面带脱，肘节脱扣',
                  '巨石沿滑槽落下，擦着自己肩背砸实',
                  '机关已塌，无捕获',
                  '> 摔得不轻，歇会儿再走。'
                ]
              : ['你一脚踢在绊线上——"轰隆"一声，石头擦着后背砸下来，半边身子麻了半天。自己布的机关自己踩，这嘴你张不开。']
          });
        }
        continue; // 这拍猎物没踩中，结束
      }

      // 触发！roll 结局
      const r = Math.random();
      let outcome;
      if (r < PREY_CHANCE) outcome = 'prey';
      else if (r < PREY_CHANCE + MISFIRE_CHANCE) outcome = 'misfired';
      else outcome = 'wounded';

      let title, lines;
      if (outcome === 'prey') {
        // 决定压着的是雪兔还是肥獾
        const kind = Math.random() < 0.5 ? 'hare' : 'badger';
        m.trapState = 'prey';
        m.preyKind = kind;
        traps.updateTrapState(m.id, 'prey');
        const t = OUTCOME_TEXT.prey[kind];
        title = '【落石响了】';
        lines = linesFor(p, t.member, t.scout);
      } else if (outcome === 'misfired') {
        m.trapState = 'misfired';
        traps.updateTrapState(m.id, 'misfired');
        title = '【落石空响】';
        lines = linesFor(p, OUTCOME_TEXT.misfired.member, OUTCOME_TEXT.misfired.scout);
      } else {
        m.trapState = 'wounded';
        traps.updateTrapState(m.id, 'wounded');
        // 受伤逃脱：在陷阱附近另推一条"血迹拖痕"私有 mark（知识私有，只给建造者）
        const blood = {
          id: `blood_${p.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          type: 'landmark',
          x: Math.round(m.x + (Math.random() < 0.5 ? 6 : -6)),
          y: Math.round(m.y + 12),
          name: '血迹拖痕',
          desc: '落石压偏后，受伤小兽拖行留下的血迹方向'
        };
        if (!p.marks.confirmed.some(b => b.id === blood.id)) p.marks.confirmed.push(blood);
        title = '【落石擦了边】';
        lines = linesFor(p, OUTCOME_TEXT.wounded.member, OUTCOME_TEXT.wounded.scout);
      }
      out.push({ player: p, title, lines });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// "检查陷阱"指令：玩家靠近自己的落石机关，看是有货/空/损坏
// ctx: { resources, ...observe(playerId) }；返回 {ok, action:'scout', title, lines, ...ctx} 或 {ok:false,error}
// ---------------------------------------------------------------------------
function checkTrap(player, ctx) {
  ctx = ctx || {};
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再去看机关。' };
  }
  const m = findNearbyOwnTrap(player, CHECK_NEAR_PX);
  if (!m) {
    return { ok: false, error: '附近没见着你布下的落石机关——先回到架好机关的那道坡边再看。' };
  }
  const state = m.trapState || 'armed';
  let title, lines;

  if (state === 'prey') {
    const kind = m.preyKind === 'badger' ? '肥獾' : '雪兔';
    title = '【机关有货】';
    lines = isScout(player)
      ? [
          '【机关检查】',
          '巨石已落位，压在触发点正下方',
          `猎物：${kind}，体侧受石体重压，仍有微弱挣扎`,
          '痕迹：前爪刨土，兽毛挂在石棱上',
          '落石角度：沿滑槽直下，无侧翻',
          '> 有捕获，可「收陷阱」取下。'
        ]
      : [`你凑到机关跟前——石头底下压着只${kind}，还在蹬腿哼唧，皮毛热乎着。有货，该收了。`];
  } else if (state === 'misfired') {
    title = '【机关空着】';
    lines = isScout(player)
      ? [
          '【机关检查】',
          '巨石已落位但无压痕',
          '绊线错位，与枯藤缠绕',
          '下方空，无血迹无兽毛',
          '> 误触发，需重设；「收陷阱」可把木料收回。'
        ]
      : ['机关塌在那儿——石头砸下来了，却扑了个空，底下空着。绊线歪歪扭扭缠在枯藤上，得重新设过。'];
  } else if (state === 'wounded') {
    title = '【带血跑了】';
    lines = isScout(player)
      ? [
          '【机关检查】',
          '巨石落点偏前',
          '痕迹：血滴与拖行印向坡下延伸',
          '无尸体，无残留挣扎',
          '> 猎物受伤逃脱，循血迹可追。'
        ]
      : ['石头砸偏了——边上一摊血，拖行的印子往坡下去了，猎物带伤跑了。你在地图上记下了血痕的方向。'];
  } else {
    // armed（含旧 mark 无 trapState 的兼容）
    title = '【机关待发】';
    lines = isScout(player)
      ? [
          '【机关检查】',
          '肘节承重正常，未脱扣',
          '绊线沿滑槽布线，无缠绕',
          '落石未触发，下方无挣扎痕迹',
          '> 仍在待发状态，等小兽路过。'
        ]
      : ['你蹲到机关边细看——石头还稳稳架在肘节上，绊线绷得笔直，底下空落落的，什么也没压着。'];
  }

  // 顺带：附近若有被困巨兽（大型陷坑），提一句
  try {
    const big = fauna.getTrappedNearby(player.x, player.y, CHECK_NEAR_PX);
    if (big && big.length) {
      lines.push('不远处那口大陷坑里，还困着一头巨兽。');
    }
  } catch (e) { /* 只读，失败不影响 */ }

  return { ok: true, action: 'scout', title, lines, ...ctx };
}

// ---------------------------------------------------------------------------
// "收陷阱"指令：取猎物 / 回收材料
// prey→取肉（life.feed）并删 mark；misfired/wounded→回收材料删 mark（血迹 mark 保留）；armed→劝留
// ---------------------------------------------------------------------------
function collectTrap(player, ctx) {
  ctx = ctx || {};
  if (player.task && player.task.status === 'moving') {
    return { ok: false, error: '你还在赶路，先停下再收机关。' };
  }
  const m = findNearbyOwnTrap(player, CHECK_NEAR_PX);
  if (!m) {
    return { ok: false, error: '附近没收的落石机关——先回到架好机关的那道坡边再收。' };
  }
  const state = m.trapState || 'armed';
  const remove = () => {
    if (player.marks && player.marks.confirmed) {
      player.marks.confirmed = player.marks.confirmed.filter(x => x.id !== m.id);
    }
    traps.removeTrap(m.id); // 收陷阱/回收机关：共享层一并注销
  };

  let title, lines;
  if (state === 'armed') {
    title = '【先留着】';
    lines = isScout(player)
      ? ['【回收判定】机关肘节未脱扣、落石未发，取走即前功尽弃。', '> 暂不回收，维持待发。']
      : ['机关还架得好好的，没响就收它作甚？先留着，等它自己响。'];
  } else if (state === 'prey') {
    const kind = m.preyKind === 'badger' ? '肥獾' : '雪兔';
    const meat = m.preyKind === 'badger' ? MEAT_BADGER : MEAT_HARE;
    life.feed(player.life, meat);
    life.refresh(player.life, { night: explore.isNight() });
    remove();
    title = '【收了猎物】';
    lines = isScout(player)
      ? [
          `【回收】撬开落石，取${kind}一具，体尚温`,
          `肉量估算：${kind}可填腹数日`,
          '机关木料已散，原地回收另寻坡重设',
          '> 饱餐一顿。'
        ]
      : [
          kind === '肥獾'
            ? '你撬开石头，扛起那只肥獾——肉厚皮油，够美美地搓一顿。烤得滋滋冒油，你吃饱了。'
            : '你把石头撬开，拎起还温乎的雪兔——剥皮收拾了，就着坡根烤着吃，香得你连手指都嗦干净。'
        ];
  } else {
    // misfired / wounded：回收材料（血迹拖痕 mark 保留，可循血追）
    remove();
    title = '【回收机关】';
    lines = isScout(player)
      ? [
          '【回收】撬回落石、理顺绊线，肘节木料尚完好',
          '散落藤条与木楔一并收拢',
          '若有血迹拖痕，仍留在地图上可循',
          '> 料已收回，另择坡重设。'
        ]
      : ['你把塌下的石头撬回原位、理顺绊线——木料还结实，收回去另寻个坡重设吧。地上那道血印子你没动，回头顺着它追。'];
  }

  return { ok: true, action: 'scout', title, lines, ...ctx };
}

module.exports = { tickDeadfall, checkTrap, collectTrap };
