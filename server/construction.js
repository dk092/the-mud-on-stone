// construction.js - 陷阱施工统一状态机（1:1 真实时间）
// ============================================================================
// 【定位】本文件是"施工框架"：
//   - 注册两类陷阱工序表：big_pit（大型猎象陷坑，内联在本文件）+ deadfall（小型落石，
//     来自 construction_deadfall.js，纯数据/文案）。
//   - 提供长期任务状态机、主循环 tick、双档文案（member 给结论 / scout 给原始观测）。
//   - 风格照 server/tracking.js：用 (Date.now()-startedAt) 原始流逝，不走 world 的 TIME_SCALE。
//
// 【铁律】
//   - 无数值化：给玩家的文案绝不出现攻击/耐久/概率/工时分钟数；时段只用太阳/影子/天色。
//   - 知识私有：完工 mark 只 push 进该玩家 player.marks.confirmed，不跨玩家同步。
//   - player.building 视为瞬态（同 player.tracking），不进存档白名单，不改 save/load。
//   - 不 require world（避免循环依赖）；life/explore/construction_deadfall 都不 require world，可安全 require。
//
// 【player.building 结构】
//   {
//     type: 'big_pit' | 'deadfall',
//     stageIndex,       // 当前所处工序（TYPES[type].stages 下标）
//     stageStartedAt,  // 当前工序起点（1:1 真实毫秒）；0 表示尚未开工
//     startedAtStage,  // 已下发过"开工叙事"的工序下标（与 stageIndex 不同 → 待开工/自动续作）
//     auto,            // true=玩家说"托管 建陷阱"后，一工序完自动开下一工序
//     planned,         // { surveyed:true } 选址完成标记
//     fails,           // 累计失败（塌/误触）次数，仅叙事，不数值化
//     mileIdx          // 长工序内部里程碑已播放到第几条
//   }
// ============================================================================

const life = require('./life');
const explore = require('./explore');
const deadfallTable = require('./construction_deadfall');

const FATIGUE_START = 6;          // 每道工序开工一次性耗疲劳（疲劳量 0~100，非毫秒）
const FATIGUE_TICK = 0.05;        // 施工中每 5s tick 缓积疲劳
const CAVE_NEAR_PX = 15;          // 离岩洞资源点多近算"在洞里"
const DEFAULT_NEAR_PX = 30;       // needs.nearPx 缺省

// 确定性伪随机（照 world.js detRand：同坐标同结果，玩家复现观测）
function detRand(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}
const isScout = (p) => p && p.role === 'scout';

// ---------------------------------------------------------------------------
// 工序表：大型猎象陷坑 big_pit（内联）
// 考古依据：坑深约一人多高、坑壁近垂直、T 形剖面（上口大、下方窄深沟卡死猎物）。
// 工序链：踏勘挖坑地 → 开始挖坑(表土/深壁/T形沟) → 运土出坑 → 插尖桩 → 伪装坑面 → 验收
// ---------------------------------------------------------------------------
const BIG_PIT = {
  type: 'big_pit',
  label: '大型猎象陷坑',
  surveyCmd: '踏勘挖坑地',
  survey: {
    // 选址判定（返回 { ok, member, scout }；ok=false 时不建 building）
    judge(player, ctx) {
      // 岩洞底下挖不了
      if (nearCave(player, ctx)) {
        return {
          ok: false,
          member: '这是岩洞底下，脚下尽是石板，刨不开也立不住坑壁。走到外面平缓的荒地上再看。',
          scout: ['【坑址观测】脚下为岩洞基岩，无覆土可挖；坑壁垂直度无从谈起。', '> 不宜。移出洞外另择平缓覆土处。']
        };
      }
      const slope = pitSlope(player);
      if (slope > 26) {
        return {
          ok: false,
          member: '这地方坡太急，挖下去坑壁也存不住土，早晚得塌。找片平缓些的荒地。',
          scout: ['【坑址观测】坡面倾角过陡（目测近三成人斜），坑壁无水平层可依托，易顺坡滑塌。', '> 不宜。另择缓坡平地。']
        };
      }
      const soil = player.y < 165 ? '表层冻土下是黏重硬土'
        : player.y < 330 ? '黄土夹碎石，层次分明'
        : '河谷沃土，表土松软';
      return {
        ok: true,
        member: '你在这片平缓荒地上蹲下，用脚蹭开表土——土够厚、坡够缓，正容得下一头象也踏不出去的大坑。',
        scout: [
          '【坑址原始观测】',
          `坐标：约 X${Math.round(player.x)} Y${Math.round(player.y)}`,
          `土层：${soil}，可挖到一人多深；`,
          `坑壁可行性：坡面近水平，坑壁可近垂直下挖，不收分；`,
          '剖面构想：上口放宽、底下再掏一道窄深沟，象踏进来便卡在沟里拔不出脚。',
          '> 据土层与坡度：可挖猎象陷坑。'
        ]
      };
    }
  },
  stages: [
    // 0：定坑址（选址指令自动完成，玩家不单独喊指令）
    {
      id: 'locate', name: '定坑址', instant: true, durationMs: 0, needs: {},
      startMember: '', doneMember: '坑址定了。接下来才是真费劲的时候——一锹一锹把土掏出去。',
      startScout: [], doneScout: ['【定坑址】上口范围已用脚划出，下挖中心线取定；坑壁按近垂直预留。']
    },
    // 1：挖坑（1:1 约半日跨日；内部三个里程碑：表土/深壁/T形沟；到点可能坑壁塌）
    {
      id: 'dig', name: '开始挖坑', instant: false, durationMs: 12 * 3600 * 1000,
      needs: { fatigueMax: 85 },
      startMember: '你攥紧木锹，照着划好的上口一锹接一锹往下挖。这坑要挖到一人多深，单人挖，太阳起落几回也未必见到底——你人在这儿刨，它就一寸寸往下走。',
      startScout: [
        '【挖坑开工】',
        '木锹沿上口边缘垂直下切，先剥表土；坑壁按近垂直修，不收分、不斜退。',
        '底下构想：上口放宽，到约一人深时再向侧下方掏一道窄 T 形深沟。',
        '> 单人下挖，工时跨日；随深度你会依次见表土、立壁、掏沟三道变化。'
      ],
      milestones: [
        {
          at: 0.15,
          member: '表土剥尽，坑沿渐渐显出一口浅坑的模样。太阳挪了一段，你汗透了后背。',
          scout: ['【挖坑·表土】表层浮土已剥净，坑壁开始见第二层硬土；上口轮廓成形。']
        },
        {
          at: 0.5,
          member: '坑往下越挖越深，你得踩着自己掏出台阶才能上下。侧壁有几处土簌簌地掉——你小心地把那几面修得直些。',
          scout: [
            '【挖坑·深壁】坑已齐胸，坑壁近垂直，仅容一人转身；',
            '侧壁观测：东北一面沙土略松，有剥落先兆——你收轻了力道，先把它拍实。'
          ]
        },
        {
          at: 0.82,
          member: '到了一人多深，你不再扩口，转而在坑底一侧横着掏——一条窄窄的深沟，专卡象脚。',
          scout: ['【挖坑·掏T沟】坑底侧方掏出窄深沟，上口大、沟底窄，剖面呈 T 形；象入坑落沟，蹄子拔不直。']
        }
      ],
      doneMember: '坑到底了——一人多深，壁直如削，底下那条 T 形窄沟黑洞洞的。你爬上来，腿肚子直打颤。',
      doneScout: [
        '【挖坑完成】坑深齐人，坑壁垂直度可，T 形沟收口在下；',
        '坑沿尚敞，土堆在旁未运走。'
      ],
      fail: {
        chance: 0.22,
        member: '哗啦——靠东北那面坑壁松了，下半截土整个滑进坑里，把刚掏好的 T 沟埋了小半。你骂了一声，爬下去重新清、重新撑壁，太阳又斜了一截。',
        scout: ['【坑壁塌】东北壁沙土失去水平支撑，沿松层滑塌，掩埋 T 沟约三分之一。需清淤、重拍侧壁后再继续。']
      }
    },
    // 2：运土出坑（沿坡道把土运出，坑口堆围土）
    {
      id: 'cart', name: '运土出坑', instant: false, durationMs: 3 * 3600 * 1000,
      needs: { fatigueMax: 85 },
      startMember: '你在坑口斜搭一道土坡，一筐一筐把坑里的土背上來，沿坑口外圈堆成一圈矮围——一来挡土回溜，二来给赶来的象添道坎。',
      startScout: ['【运土】坑口外侧垒出一圈矮围土，断面外高内低；坡道取东南缓向，便于空手下坑、负重上爬。'],
      doneMember: '坑口那圈围土堆齐了，像一圈矮矮的堰。坑壁干净，底下 T 沟露着。',
      doneScout: ['【运土完成】围土高及膝、环坑一周；坑内无浮土回溜，T 沟清出。']
    },
    // 3：插尖桩（需石斧削木，插 T 形沟底）
    {
      id: 'stake', name: '插尖桩', instant: false, durationMs: 2 * 3600 * 1000,
      needs: { nearResource: 'wood', nearPx: DEFAULT_NEAR_PX, needsAxe: true, fatigueMax: 85 },
      startMember: '你用石斧把几根硬木一头削尖，顺梯子下到坑底，把尖桩一根根插进 T 形沟的土里——尖头朝上。',
      startScout: ['【插尖桩】硬木桩经石斧削尖，顺沟底斜插、尖头朝上；桩根入土压实，受体重便下扎。'],
      doneMember: '尖桩立在 T 沟底，齐齐地指着天。象落进沟，自重便把它钉在桩上。',
      doneScout: ['【插尖桩完成】尖桩沿 T 沟等距排布，尖头露头一掌；桩根稳固，侧向不晃。']
    },
    // 4：伪装坑面（枯枝浮土；失败：伪装太薄被识破）
    {
      id: 'disguise', name: '伪装坑面', instant: false, durationMs: 1.5 * 3600 * 1000,
      needs: { nearResource: 'bush', nearPx: DEFAULT_NEAR_PX, fatigueMax: 85 },
      startMember: '你折来枯枝，横七竖八搭在坑口那圈围土上，再薄薄撒一层浮土、铺几片枯叶——远看和荒地别无二致。',
      startScout: ['【伪装】枯枝纵横搭口，浮土薄覆、枯叶贴色；承重只取枯枝本身，不敢压厚。'],
      doneMember: '坑面盖住了，走近才看得出脚下微微发虚。你退后几步，满意地点点头。',
      doneScout: ['【伪装完成】枯枝承托、浮土掩色，远观与周边荒地同质；新翻土痕已被枯叶压住。'],
      fail: {
        chance: 0.3,
        member: '你退后一看就心里一沉——从坡上那头望下来，坑面颜色比四周新了一大块，明摆着是新挖的。你只好再抱些枯枝厚铺一层、多撒几把土，把那片新色揉回去。',
        scout: ['【伪装太薄】从上位坡面平视，坑口浮土色差与周边差一线，易被有经验的巨兽察觉。需加厚枯枝、多覆一层枯叶再验。']
      }
    },
    // 5：验收（即时；成坑，写私有地图）
    {
      id: 'inspect', name: '验收', instant: true, durationMs: 0, needs: {},
      startMember: '你最后绕坑走一圈，蹲下身按了按伪装——',
      startScout: ['【验收】绕坑一周复检：围土、尖桩、伪装承重与色差。'],
      doneMember: '坑成了。它静静卧在这片平缓荒地上，谁也瞧不出脚下是一人多深的 T 形陷坑——就等象群踩上来那一步。',
      doneScout: [
        '【验收观测】',
        '坑深齐人、壁近垂直、T 沟卡死蹄部、尖桩朝上；',
        '围土成圈、伪装色差已掩；',
        '> 此猎象陷坑已记入你的经验地图（仅你可见）。'
      ]
    }
  ],
  finishMember: '猎象陷坑成了。你把它在心里画下记号——等族人把象群往这片缓地上一赶，剩下的交给那道沟。',
  finishScout: [
    '【成坑记录】',
    '一人多深、近垂直壁、T 形剖面、尖桩、围土、伪装六件齐备；',
    '驱赶方向：宜自上位坡下压入，象群踏面即落。',
    '> 坑位已刻入你的经验地图（仅你可见）。'
  ]
};

// deadfall 表只给了 survey 的 ok/bad 文案，框架需要一个 judge() 做地形判定 → 这里补上
function deadfallJudge(player, ctx) {
  if (nearCave(player, ctx)) {
    return { ok: false, member: deadfallTable.survey.badMember, scout: deadfallTable.survey.badScout.slice() };
  }
  const slope = Math.round(4 + detRand(player.x * 0.31 + player.y * 0.47) * 24);
  // 落石要一段顺直缓坡：太平（<8°）砸不动，太陡（>26°）易侧翻
  if (slope < 8 || slope > 26) {
    return { ok: false, member: deadfallTable.survey.badMember, scout: deadfallTable.survey.badScout.slice() };
  }
  return { ok: true, member: deadfallTable.survey.okMember, scout: deadfallTable.survey.okScout.slice() };
}
const DEADFALL = Object.assign({}, deadfallTable, {
  surveyCmd: '看坡设阱',
  survey: { judge: deadfallJudge }
});

// 注册全部工序表
const TYPES = {
  big_pit: BIG_PIT,
  [DEADFALL.type]: DEADFALL
};

// 资源中心点（width/height 缺省 16）；与 world/observe 取点口径一致
function resCenter(r) {
  return { cx: r.x + (r.width || 16) / 2, cy: r.y + (r.height || 16) / 2 };
}
// ---------------------------------------------------------------------------
// 工具：就近资源 / 岩洞
// ---------------------------------------------------------------------------
function nearCave(player, ctx) {
  const res = (ctx && ctx.resources) || [];
  for (const r of res) {
    if (r.subtype !== 'cave') continue;
    const { cx, cy } = resCenter(r);
    if (explore.distancePx(player.x, player.y, cx, cy) <= CAVE_NEAR_PX) return true;
  }
  return false;
}
// big_pit 用：由坐标确定性估一个坡度（0~30°）
function pitSlope(player) {
  return Math.round(6 + detRand(player.x * 0.23 + player.y * 0.61) * 22);
}
const RES_NAME = { rock: '平石', wood: '枯木', bush: '藤蔓/灌丛', flint: '燧石' };

// needs 校验；ctx 可能缺 resources（tick 自动续作时），此时跳过近资源检查
function checkNeeds(player, st, ctx) {
  const n = st.needs || {};
  if (n.fatigueMax != null && player.life.fatigue > n.fatigueMax) {
    return '你累得胳膊抬不起来，这步先搁一搁，找个背风处歇够了再来。';
  }
  if (n.needsAxe) {
    const hasAxe = (player.inventory || []).some(i => i && i.type === 'stone_axe');
    if (!hasAxe) return '这步要用石斧削木——你腰间没有石斧，先去「制作石斧」打一把再来。';
  }
  if (n.nearResource && ctx && ctx.resources) {
    // nearPx 单位=像素，不再乘 PX_PER_METER（30px ≈ 150m）
    const near = ctx.resources.some(r => {
      if (r.subtype !== n.nearResource) return false;
      const { cx, cy } = resCenter(r);
      return explore.distancePx(player.x, player.y, cx, cy) <= (n.nearPx || DEFAULT_NEAR_PX);
    });
    if (!near) return `手边就近没有${RES_NAME[n.nearResource] || n.nearResource}，先把这步要用的料凑到手边再开。`;
  }
  return null;
}

function linesFor(player, member, scout) {
  return isScout(player) ? scout.slice() : [member];
}

// ---------------------------------------------------------------------------
// 工序推进核心（被指令与 tick 复用）
// ---------------------------------------------------------------------------

// 开始当前工序（已通过 needs 校验）；把开工叙事推进 lines；instant 则连完工一起
function startStage(player, T, ctx, lines) {
  const b = player.building;
  const st = T.stages[b.stageIndex];
  const needErr = checkNeeds(player, st, ctx);
  if (needErr) {
    b.auto = false; // 缺料/太累：停下托管，等玩家补齐
    lines.push(needErr + '你停下手来。');
    return;
  }
  b.stageStartedAt = Date.now();
  b.startedAtStage = b.stageIndex;
  b.mileIdx = 0;
  life.refresh(player.life, { night: explore.isNight(), inShelter: nearCave(player, ctx) });
  life.addFatigue(player.life, FATIGUE_START);
  lines.push(...linesFor(player, st.startMember, st.startScout));
  if (st.instant) {
    // instant 阶段（如"试机关"）下发即完成，同样按 fail.chance 在 done / fail 间二选一
    const failed = !!(st.fail && Math.random() < st.fail.chance);
    if (failed) {
      b.fails = (b.fails || 0) + 1;
      lines.push(...linesFor(player, st.fail.member, st.fail.scout));
    } else {
      lines.push(...linesFor(player, st.doneMember, st.doneScout));
    }
    // 手动+失败：停在本步，等玩家重发该指令重试；其余（成功，或托管中）→ 推进
    if (!failed || b.auto) advance(player, T, ctx, lines);
  }
}

// 一工序完成：推进下标；到末尾则成坑；auto 则自动开下一工序
function advance(player, T, ctx, lines) {
  const b = player.building;
  b.stageIndex += 1;
  if (b.stageIndex >= T.stages.length) {
    finishBuilding(player, T, lines);
    return;
  }
  if (b.auto) startStage(player, T, ctx, lines);
}

// 成坑：收尾叙事 + 写私有地图 mark（指令路径与 tick 路径都靠这里直接落 mark）
function finishBuilding(player, T, lines) {
  lines.push(...linesFor(player, T.finishMember, T.finishScout));
  const mark = {
    id: `trap_${player.id}_${Date.now()}`,
    type: 'landmark',
    x: Math.round(player.x),
    y: Math.round(player.y),
    name: T.type === 'big_pit' ? '猎象陷坑' : '落石陷阱'
  };
  if (player.marks && player.marks.confirmed && !player.marks.confirmed.some(m => m.id === mark.id)) {
    player.marks.confirmed.push(mark);
  }
  player.building = null;
  player.__pendingMark = mark; // tick 事件再带一份给前端；applyConstructionEvent 按 id 去重
}

// ---------------------------------------------------------------------------
// 指令处理器
// ---------------------------------------------------------------------------

// 选址指令（big_pit / deadfall 各自的 surveyCmd）
function makeSurveyHandler(type) {
  const T = TYPES[type];
  return (player, raw, ctx) => {
    // 开工守卫：赶路中 / 打石斧中 / 已有在建工程
    if (player.task && player.task.status === 'moving') {
      return { ok: false, error: '你还在赶路，先停下再选坑址。' };
    }
    if (player.craft) {
      return { ok: false, error: '你手里正打着石斧，等那把斧成了再动土。' };
    }
    if (player.building) {
      return { ok: false, error: '你手上已有一处没干完的活——先「停建陷阱」或把它做完。' };
    }
    if (player.life.fatigue > 85) {
      return { ok: false, error: '你累得站都站不稳，先歇够了再出来看地。' };
    }

    const v = T.survey.judge(player, ctx);
    const lines = isScout(player) ? v.scout.slice() : [v.member];
    if (!v.ok) {
      return { ok: true, title: '【选址】', lines }; // 只是不宜，不是报错
    }
    // 选址成功：建 building，跨过第 0 道（定址/择坡），指向第 1 道
    player.building = {
      type, stageIndex: 1, stageStartedAt: 0, startedAtStage: 0,
      auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0
    };
    const st0 = T.stages[0];
    lines.push(...linesFor(player, st0.doneMember, st0.doneScout));
    return { ok: true, title: type === 'big_pit' ? '【挖坑选址】' : '【择坡】', lines };
  };
}

// 某道工序的触发指令（st.name 即指令名）
function makeStageHandler(type, idx) {
  const T = TYPES[type];
  const st = T.stages[idx];
  return (player, raw, ctx) => {
    const b = player.building;
    if (!b || b.type !== type) {
      return { ok: false, error: `你还没在这儿开工——先「${T.surveyCmd}」选址。` };
    }
    if (b.stageIndex !== idx) {
      const cur = T.stages[b.stageIndex];
      return { ok: false, error: `眼下的工序是「${cur ? cur.name : '收尾'}」，还没轮到「${st.name}」。` };
    }
    const lines = [];
    startStage(player, T, ctx, lines);
    return { ok: true, title: `【${st.name}】`, lines };
  };
}

// 托管：自动推进剩余工序
function hostHandler(player) {
  const b = player.building;
  if (!b) return { ok: false, error: '你还没定下要建什么陷阱——先选好址、起了头再说。' };
  b.auto = true;
  return {
    ok: true, title: '【托管】',
    lines: ['你定了定神，把手上这道工序接着往下做——接下来照着工序一道接一道，直到陷阱成了才停。']
  };
}

// 停建
function stopHandler(player) {
  if (!player.building) return { ok: false, error: '你这会儿没在建陷阱。' };
  player.building = null;
  return { ok: true, title: '【停建】', lines: ['你停下手里的活，拍了拍手上的土。这处坑（或机关）先晾着，不挪它，也不接着干了。'] };
}

// ---------------------------------------------------------------------------
// 对外指令表
// ---------------------------------------------------------------------------
const COMMANDS = [];
COMMANDS.push(['托管建陷阱', hostHandler]);
COMMANDS.push(['托管 建陷阱', hostHandler]);
COMMANDS.push(['停建陷阱', stopHandler]);
for (const type of Object.keys(TYPES)) {
  const T = TYPES[type];
  COMMANDS.push([T.surveyCmd, makeSurveyHandler(type)]);
  T.stages.forEach((st, idx) => {
    COMMANDS.push([st.name, makeStageHandler(type, idx)]);
  });
}

// ---------------------------------------------------------------------------
// 主循环 tick：按 1:1 真实时间推进
// ---------------------------------------------------------------------------
function tickConstruction(players) {
  const out = [];
  const now = Date.now();
  for (const p of players) {
    const b = p.building;
    if (!b) continue;
    const T = TYPES[b.type];
    if (!T) continue;
    life.addFatigue(p.life, FATIGUE_TICK);
    const st = T.stages[b.stageIndex];
    if (!st) continue;

    // 自动续作：当前工序尚未下发开工叙事 → 先开工（无 resources，跳过近资源校验）
    if (b.auto && b.startedAtStage !== b.stageIndex && !st.instant) {
      const lines = [];
      startStage(p, T, { resources: [] }, lines);
      if (lines.length) out.push({ player: p, title: `【${st.name}】`, lines, cls: b.type });
      continue; // 下一拍再计时
    }
    if (st.instant || b.startedAtStage !== b.stageIndex) continue;

    const elapsed = now - b.stageStartedAt;
    // 长工序内部里程碑（表土/深壁/T沟…）
    if (st.milestones) {
      const prog = elapsed / st.durationMs;
      while (b.mileIdx < st.milestones.length && prog >= st.milestones[b.mileIdx].at) {
        const m = st.milestones[b.mileIdx];
        out.push({ player: p, title: `【${st.name}】`, lines: linesFor(p, m.member, m.scout), cls: b.type });
        b.mileIdx += 1;
      }
    }
    if (elapsed < st.durationMs) continue;

    // 到点：roll 失败分支
    const lines = [];
    let failed = false;
    if (st.fail && Math.random() < st.fail.chance) {
      failed = true;
      b.fails = (b.fails || 0) + 1;
      lines.push(...linesFor(p, st.fail.member, st.fail.scout));
    } else {
      lines.push(...linesFor(p, st.doneMember, st.doneScout));
    }

    if (failed) {
      // 塌/误触：原地重做一道，重开计时
      b.stageStartedAt = now;
      b.startedAtStage = b.stageIndex;
      b.mileIdx = 0;
    } else {
      b.stageIndex += 1;
      if (b.stageIndex >= T.stages.length) {
        finishBuilding(p, T, lines);
      } else if (b.auto) {
        startStage(p, T, { resources: [] }, lines);
      }
    }
    const mark = p.__pendingMark || null;
    if (p.__pendingMark) p.__pendingMark = null;
    out.push({ player: p, title: failed ? '【出了岔子】' : `【${st.name}】`, lines, mark, cls: b ? b.type : 'done' });
  }
  return out;
}

// 完工 mark 写私有地图（镜像 world.js applyTrackingEvent 的 push 语义）
function applyConstructionEvent(ev) {
  const p = ev && ev.player;
  if (!p || !p.marks || !p.marks.confirmed) return;
  if (ev.mark && !p.marks.confirmed.some(m => m.id === ev.mark.id)) {
    p.marks.confirmed.push(ev.mark);
  }
}

module.exports = { COMMANDS, tickConstruction, applyConstructionEvent, TYPES };
