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
//   - player.building **是要落盘的**（world.js `savePlayer` 白名单里有 `building`，
//     且 `freezeWorkDuringOffline` 会按离线时长顺延它的 stageStartedAt）。
//     所以"歇手"（paused）也一样跨重启活着 —— QQ-6 的"中断可续"就落在这上面。
//     ⛔ 别照着本行早先的旧说法去"修正"它（旧注释曾写"不进存档白名单"，与实际相反）。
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
//     siteX, siteY,    // 工地坐标（阶段开始时按它清点搭手人数）
//     paused, pausedAt // 【QQ-6】歇手中（停建一次＝歇手，可续；再发一次＝填平）。
//                      //   歇手期间 tick 不走任何推进；续接就是把 paused 翻回 false，
//                      //   工序下标/失败数/里程碑全部照旧。
//     // —— P1 半成品状态机（见 tickSiteDecay）——
//     siteState,      // 'working' | 'stored' | 'deteriorating' | 'abandoned'
//                     //   working=施工中；stored=歇手且靠存储(洞/窖/堆料点)→封存保值；
//                     //   deteriorating=歇手且野地无存储→按真实时间风化；
//                     //   abandoned=残值跌破 ABANDON_VALUE→原始人遗弃（料子散，不续）。
//     siteValue,      // 残值 [0,1]：刚歇手=1，deteriorating 随时间掉，stored 不掉。
//     lastDecayAt,    // 上次风化结算的真实时钟（tickSiteDecay 用，离线也走）。
//     investedEffort, // 投入深读 [0,1]（=已完成工序占比）；越深风化越慢。
//   }
// ============================================================================

const life = require('./life');
const explore = require('./explore');
const deadfallTable = require('./construction_deadfall');
const traps = require('./traps'); // 全局共享陷阱层（无环：traps 只 require explore）
const siteRules = require('./siteRules'); // 选址映射层：真实地形高程驱动坡度（无环：惰性 require world）
const fauna = require('./fauna'); // 兽道信息（无环：fauna 不 require construction/world）
const smoke = require('./smoke'); // 火塘/熏制点（无环：smoke 只 require config/life/_dataRoot）
const CONFIG = require('./config'); // 熏制平衡量（容量/半径/人数门槛）
const permit = require('./permit'); // 离线许可（S4 §3.7：线上无门槛 / 线下需许可；无环：permit 只依赖 config + 延迟 learn）
const learn = require('./learn');   // 学习系统（S6：markMade 让 construction 完工进 craftState，为 scoutGate 门铺路；无环：learn 只依赖 config + explore）
const physics = require('./physics'); // H8 落石物理对应（纯函数无环：坡面能量积分 → 动能/动量/惊扰强度）
const quant = require('./quant');     // 量感措辞（坡度/滚程读数走汉字 + 量感词，不给裸数）
const lut = require('./lut');         // H10 离散度查表（滚石物理预计算网格；lut 无环）

const FATIGUE_START = 6;          // 每道工序开工一次性耗疲劳（疲劳量 0~100，非毫秒）
const FATIGUE_TICK = 0.05;        // 施工中每 5s tick 缓积疲劳
const CAVE_NEAR_PX = 20;          // 距庇护区矩形多远算"在洞旁"（0 = 洞内；见 nearCave）
const DEFAULT_NEAR_PX = 30;       // needs.nearPx 缺省
// —— P1 半成品状态机：风化 / 封存 / 遗弃（按真实时间，对离线玩家也生效）——
const STORAGE_PX = 30;            // 距储藏点/洞窖多远算"有地方收着料子"
const SITE_DECAY_DAYS = 14;      // 远离存储的半成品从满值风化到 0 的真实天数（投资越深越慢）
const ABANDON_VALUE = 0.2;       // 残值跌破此线 → 原始人遗弃（料子散了，不值当续）

// ---------------------------------------------------------------------------
// M2 建造工时物理化（docs/13 §四 M2）
// ---------------------------------------------------------------------------
// 【模型】工时 = 工作量基数 ÷ 单人效率 ÷ 在场人数（人数边际递减 n^0.7，地板 0.5h）。
//   单人效率 / 工具倍率 / 边际递减 / 地板 全在 physics.js（纯函数无环）；
//   多人档预计算在 lutTables.js 的 work_hours 表（人数×单人基准工时 → 工时）。
// 【工作量基数】下表每道工序一个 SI 量纲工作量：dig=土方 m³ / haul·lever=搬移 t·m / build=结构材料 kg。
//   标定口径：单人 + 本工序工具 + 零疲劳 ⇒ 新工时 == 旧硬编码 durationMs（单人基线不动）。
// 【多人计数】阶段**开始时**清点工地周围 WORKER_RADIUS_PX 内在线玩家数（含开工者本人），
//   存进 building.peopleCount；阶段推进中人数再变也**不重算**（避免中途人数波动导致工时跳变）。
// 【向后兼容】新开工阶段在 startStage 算出 actualDurationMs 存进 building；tick 只读它。
//   老存档里已在做、没有 actualDurationMs 的阶段 → 退回旧 st.durationMs，不受冲击。
// ---------------------------------------------------------------------------
const WORKER_RADIUS_PX = DEFAULT_NEAR_PX; // 工地半径 30px：同坑边搭手的人才算协力
const WORK_AMOUNT = {
  // physics-ok: 猎象坑土方 4.5 m³（上口两人围合、一人半深的 T 形剖面）
  'big_pit:dig': { kind: 'dig', amount: 4.5, tool: 'wood' },
  // physics-ok: 坑土外运 81 t·m（约 10.8t 土沿短坡运出约 7.5m）
  'big_pit:cart': { kind: 'haul_earth', amount: 81, tool: 'wood' },
  // physics-ok: 尖桩四根硬木 40kg（石斧削尖、插入 T 沟）
  'big_pit:stake': { kind: 'build', amount: 40, tool: 'stone' },
  // physics-ok: 枯枝浮土伪装层 15kg（徒手折枝铺覆）
  'big_pit:disguise': { kind: 'build', amount: 15, tool: 'bare' },
  // physics-ok: 整块巨石搬运 13.5 t·m（600kg 岩撬滚上坡约 22.5m）
  'boulder:move': { kind: 'lever_rock', amount: 13.5, tool: 'wood' },
  // physics-ok: 支台木构 40kg（三主柱+楔木，石斧斫料）
  'boulder:platform': { kind: 'build', amount: 40, tool: 'stone' },
  // physics-ok: 韧藤粗绳 10kg（徒手拧三股、顺坡布线）
  'boulder:trigger': { kind: 'build', amount: 10, tool: 'bare' },
  // physics-ok: 冻窖土方 3.75 m³（背阴厚土、一人多深）
  'cache_pit:dig': { kind: 'dig', amount: 3.75, tool: 'wood' },
  // physics-ok: 窖底衬层枯枝干草 40kg（石斧斫枝）
  'cache_pit:line': { kind: 'build', amount: 40, tool: 'stone' },
  // physics-ok: 回填覆土压实 15kg（徒手留口压石）
  'cache_pit:cover': { kind: 'build', amount: 15, tool: 'bare' },
  // physics-ok: 熏沟土方 2.25 m³（一人长、齐膝深）
  'smoke_trench:dig': { kind: 'dig', amount: 2.25, tool: 'wood' },
  // physics-ok: 沟底平石 20kg（徒手搬铺砌膛垒挡墙）
  'smoke_trench:hearth': { kind: 'build', amount: 20, tool: 'bare' },
  // physics-ok: 横杆直木 30kg（石斧削直）
  'smoke_trench:rack': { kind: 'build', amount: 30, tool: 'stone' },
  // physics-ok: 熏房四柱 160kg（石斧斫杆入土夯实）
  'smoke_house:post': { kind: 'build', amount: 160, tool: 'stone' },
  // physics-ok: 三面藤枝编墙 60kg（徒手缠绕压紧）
  'smoke_house:weave': { kind: 'build', amount: 60, tool: 'bare' },
  // physics-ok: 抹泥覆顶 50kg（徒手和泥封缝铺枝）
  'smoke_house:daub': { kind: 'build', amount: 50, tool: 'bare' },
  // physics-ok: 梁下分层熏杆 60kg（石斧斫料）
  'smoke_house:rails': { kind: 'build', amount: 60, tool: 'stone' },
  // physics-ok: 清坍落碎石 2.25 m³（木铲清运出洞）
  'shelter_finish:clear': { kind: 'dig', amount: 2.25, tool: 'wood' },
  // physics-ok: 扩洞膛 3.0 m³（向里向外掏宽压平）
  'shelter_finish:expand': { kind: 'dig', amount: 3.0, tool: 'wood' },
  // physics-ok: 支护木杆 100kg（石斧斫硬木斜撑顶壁）
  'shelter_finish:shore': { kind: 'build', amount: 100, tool: 'stone' },
  // physics-ok: 洞口碎石泥墙 40kg（徒手掺泥垒齐腰矮墙）
  'shelter_finish:wall': { kind: 'build', amount: 40, tool: 'bare' },
};

/**
 * 工时计算（集中入口）：工作量基数 → 单人基准工时（physics）→ 多人档查表（lut work_hours）
 * → 疲劳修正（physics）。返回毫秒，供 building.actualDurationMs 落库。
 * @param {{kind:string, amount:number, tool:string}} def  WORK_AMOUNT 条目
 * @param {number} peopleCount  阶段开始时在场人数（含开工者）
 * @param {number} [fatigue]    开工者疲劳（>50 缓降）
 */
function workHoursFor(def, peopleCount, fatigue) {
  const soloH = physics.soloWorkHoursH(def); // 单人本工具零疲劳基准工时 h
  const hit = lut.lookup('work_hours', { peopleCount, workHoursBase: soloH });
  const hours = (hit && hit.hours ? hit.hours : soloH / physics.crowdFactor(peopleCount))
    * physics.fatigueWorkFactor(fatigue);
  return { hoursH: hours, durationMs: hours * 3600 * 1000, soloHoursH: soloH, peopleCount };
}

/** 某阶段当前应计的时长毫秒：新开工的取实测值；老存档在做的退回旧 durationMs */
function durOf(b, st) {
  return (b && typeof b.actualDurationMs === 'number' && b.actualDurationMs > 0)
    ? b.actualDurationMs
    : st.durationMs;
}

/**
 * 阶段开始时计时：清点工地在线人数 → 算 actualDurationMs 存进 building（后续 tick 只读不重算）。
 * 未物理化的工序（deadfall 等）没有 WORK_AMOUNT 条目 → 保持旧 durationMs 原样。
 * @param {boolean} announce  是否给玩家下发"族人搭手"叙事（塌体重做时不再重复报）
 */
function beginStageTiming(player, T, st, lines, announce) {
  const b = player.building;
  if (st.instant) { b.actualDurationMs = 0; return; }
  if (b.siteX == null) { b.siteX = player.x; b.siteY = player.y; } // 老存档回填工地坐标
  const workers = countWorkersAt(b.siteX, b.siteY, WORKER_RADIUS_PX);
  b.peopleCount = workers;
  const def = WORK_AMOUNT[T.type + ':' + st.id];
  if (!def) { b.actualDurationMs = st.durationMs; return; }
  const wh = workHoursFor(def, workers, player.life && player.life.fatigue);
  b.actualDurationMs = wh.durationMs;
  if (announce && workers > 1 && lines) {
    lines.push(`旁边还有${quant.cnNum(workers - 1)}个族人搭手，这道工序人多手齐，比你一个人做快了不少。`);
  }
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
  const slope = siteRules.slopeAt(player.x, player.y);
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

// ---------------------------------------------------------------------------
// 猎象滚石（boulder）：在陡坡上位准备巨石，驱赶时投放制造噪音与冲击
// ---------------------------------------------------------------------------
function boulderJudge(player, ctx) {
  if (nearCave(player, ctx)) {
    return {
      ok: false,
      member: '岩洞底下没有高坡可备滚石——到外面山梁子上去找。',
      scout: ['【滚石选址】脚下为岩洞基岩，地势低平，无上坡重力势能可用。', '> 不宜。移至有坡度的上位坡面再看。']
    };
  }
  const slope = siteRules.slopeAt(player.x, player.y);
  // 滚石需要足够坡度（>15°）才能滚得起来，太陡（>30°）石头容易提前翻
  if (slope < 15) {
    return {
      ok: false,
      member: '这坡太缓了，石头推下去也滚不快，惊不动象群。找道更陡的山梁。',
      scout: ['【滚石选址】坡面倾角过缓（目测不足十五度），重力加速度不够，滚石动能衰减快。', '> 不宜。另择坡度更大的上位坡面。']
    };
  }
  if (slope > 30) {
    return {
      ok: false,
      member: '这坡太陡，石头放不稳——风一吹都可能自己翻下去。找道稍缓些的梁子。',
      scout: ['【滚石选址】坡面过陡（目测逾三十度），静摩擦角不足，巨石难以稳定搁置。', '> 不宜。另择坡度适中的坡面。']
    };
  }
  // 附近要有岩石可搬
  const hasRock = (ctx && ctx.resources) ? ctx.resources.some(r => {
    if (r.subtype !== 'rock' && r.type !== 'rock') return false;
    const { cx, cy } = resCenter(r);
    return explore.distancePx(player.x, player.y, cx, cy) <= DEFAULT_NEAR_PX;
  }) : true;
  if (!hasRock) {
    return {
      ok: false,
      member: '这坡上没什么可搬的大石头——得找片有露头岩石的坡。',
      scout: ['【滚石选址】坡面及周边三十丈内无可搬动的整块岩石，缺料。', '> 不宜。另择有岩石露头的坡面。']
    };
  }
  const dir = player.y < 248 ? '南向' : (player.y < 330 ? '南向偏缓' : '东向');
  return {
    ok: true,
    member: `你站在坡顶往下看——这道坡够陡，石头一推就能滚下去，轰隆隆的能惊得象群往坡下跑。坡上有几块现成的大石头，搬过去支起来就行。`,
    scout: [
      '【滚石选址原始观测】',
      `坐标：约 X${Math.round(player.x)} Y${Math.round(player.y)}`,
      `所在：${siteRules.regionLabel(player.x, player.y)}（北高南低，坡向朝南）`,
      `坡面倾角：约 ${slope} 度，处于稳定与滚动的临界区间`,
      `滚落方向：${dir}，坡长充足，滚石可达坡下兽道`,
      `料源：周边有整块露头岩石，可撬可滚，体量足`,
      '> 此地可备猎象滚石。'
    ]
  };
}

const BOULDER = {
  type: 'boulder',
  label: '猎象滚石',
  surveyCmd: '察坡备滚石',
  survey: { judge: boulderJudge },
  stages: [
    // 0：定坡址（选址指令自动完成）
    {
      id: 'locate', name: '定坡址', instant: true, durationMs: 0, needs: {},
      startMember: '', doneMember: '坡顶的位置定了。接下来把大石头搬上去、支起来——等象群到了坡下，一推就下去。',
      startScout: [], doneScout: ['【定坡址】坡顶平台已选定，滚落方向与势能均已测算；标记在脚边。']
    },
    // 1：搬石上坡（重体力，耗时长）
    {
      id: 'move', name: '搬石上坡', instant: false, durationMs: 6 * 3600 * 1000,
      needs: { nearResource: 'rock', nearPx: DEFAULT_NEAR_PX, fatigueMax: 85 },
      startMember: '你在坡下找了块一人高的大圆石，撬棍垫着、一步步往坡上挪。太阳走得比石头快——你搬一程歇一程，汗水把脚下的土都打湿了。',
      startScout: [
        '【搬石开工】',
        '目标石：坡下整块露头岩，体量约一人高，质地致密无裂纹',
        '方法：撬棍起缝、垫滚木、逐步上挪；每挪一丈歇半刻',
        '> 预计大半天能搬上坡顶。'
      ],
      milestones: [
        {
          at: 0.3,
          member: '石头挪到半坡了，你腿肚子直打颤。坐下灌了几口水，又接着往上搬。',
          scout: ['【搬石·半坡】巨石已上移约半坡高度；撬痕与滚木印连续，石体无新裂纹。']
        },
        {
          at: 0.7,
          member: '快到坡顶了，最后这一截最费劲——你把肩膀顶住石头，一步一步往上顶，连喘气都不敢大喘。',
          scout: ['【搬石·近顶】距坡顶平台约三分之一；坡度在此段略增，需加垫滚木防回滑。']
        }
      ],
      doneMember: '大石头终于挪到了坡顶，稳稳地卧在那儿。你瘫坐在旁边，胳膊腿都不是自己的了。',
      doneScout: ['【搬石完成】巨石已就位坡顶平台；石体完好、重心稳定；重力势能充足。']
    },
    // 2：搭支台（用木头搭个架子把石头支起来，下面留空）
    {
      id: 'platform', name: '搭支台', instant: false, durationMs: 2 * 3600 * 1000,
      needs: { nearResource: 'wood', nearPx: DEFAULT_NEAR_PX, needsAxe: true, fatigueMax: 85 },
      startMember: '你用石斧砍了几根粗木，横七竖八搭在石头底下——把巨石垫起来，底下留出空。支台要稳，又不能太结实——到时候一抽最关键那根，整座架子就塌。',
      startScout: [
        '【搭支台】',
        '结构：三根主柱承托石体，柱下垫平石分散压强',
        '机关：关键柱不直接承重，侧面楔入木楔；抽楔则柱倾、石落',
        '> 木料到齐，开工搭台。'
      ],
      doneMember: '支台搭好了。石头稳稳地架在上面，底下空出一大块——只要把最关键那根木楔抽掉，整座架子就塌，石头便顺着坡滚下去。',
      doneScout: ['【支台完成】巨石架空稳定；关键楔木位置已记清；触发方式：侧向抽楔 → 柱倾 → 石滚。']
    },
    // 3：压机关（把触发绳连好，从坡下也能拉）
    {
      id: 'trigger', name: '设触发绳', instant: false, durationMs: 1 * 3600 * 1000,
      needs: { nearResource: 'bush', nearPx: DEFAULT_NEAR_PX, fatigueMax: 85 },
      startMember: '你找了几根韧藤，拧成一股粗绳，一头系在那根关键的木楔上，另一头顺着坡拉下去——躲在坡下的族人一拉绳子，石头就滚下来。绳子要长，又不能绊到草枝。',
      startScout: [
        '【设触发】',
        '传动：韧藤三股拧成粗绳，一端系楔木、一端顺坡垂下',
        '走向：沿坡面凹槽布线，避免与灌木纠缠；预留余量供拉扯',
        '> 绳长与路径布设中。'
      ],
      doneMember: '触发绳设好了。你站在坡下拉了拉——绳子绷得直，木楔子动了动，石头稳稳的。到时候，一声喊、一拉绳，轰隆隆的石头就替你们开路。',
      doneScout: ['【触发完成】绳路通畅、无纠缠；拉动力度适中，楔木响应灵敏；巨石静摩擦稳定，不误触发。']
    },
    // 4：验收（即时）
    {
      id: 'inspect', name: '验收', instant: true, durationMs: 0, needs: {},
      startMember: '你最后绕着石头走了一圈，推了推、拉了拉绳——',
      startScout: ['【验收】绕石一周复检：支台稳定性、楔木松紧、绳路通畅度、滚石路径清障情况。'],
      doneMember: '滚石备好了。它静静卧在坡顶的支台上，像一头睡着了的巨兽——等象群走到坡下，一拉绳子，它就轰隆隆地醒过来。',
      doneScout: [
        '【验收观测】',
        '巨石架空稳定、重心居中、支台三根主柱受力均匀；',
        '楔木松紧适度、触发绳路径无遮挡；',
        '滚落路径：坡面无障碍，预计可达坡下兽道',
        '> 此猎象滚石已记入你的经验地图（仅你可见）。'
      ]
    }
  ],
  finishMember: '滚石备好了。你把这道坡在心里记下——等族人把象群赶到坡下，你一拉绳，轰隆隆的巨石就替你们把路砸开。',
  finishScout: [
    '【滚石备妥记录】',
    '一人高整块圆石、坡顶架空、支台+楔木触发、韧藤绳路四件齐备；',
    '滚落方向：顺坡直下，路径通畅，预计冲至坡下兽道',
    '> 滚石位已刻入你的经验地图（仅你可见）。'
  ]
};

// ---------------------------------------------------------------------------
// 冻窖 cache_pit（v0.5.0 新增）——现代猎手把"一次猎获"变成"一冬的粮"的关键设施
// 原理：背阴冻土坑 + 铺衬隔潮 + 覆土盖严 → 严冬天然冷冻，肉可存到春前。
// 考古/生存依据：背阴冻土坑、积雪地窖是旧石器与后世高纬民族的通行肉储法。
// 注意：它不是陷阱——完工后登记为"储藏点"（larder），不进 traps 层。
// 工序名一律取新词（挖窖/铺衬夯实/覆土盖严/查窖），避免与既有"验收"等指令名冲突。
// ---------------------------------------------------------------------------
function cacheJudge(player) {
  const slope = siteRules.slopeAt(player.x, player.y);
  const shade = siteRules.shadeAt(player.x, player.y);   // 越大越背阴
  const ok = slope <= 22;
  const soil = slope <= 14 ? '砂壤夹碎石，排水好，冻得深' : '土层较厚，含水偏高';
  const slopeWord = `约${quant.cnNum(slope)}度`;
  return {
    ok,
    member: ok
      ? (shade > 0.5
        ? '这片地背阴，日头一天到晚照不到几眼，土层也厚——在这儿挖个窖存肉，冻得透、放得住。'
        : '这里土够厚，挖得下去；只是向阳了些，天暖时存不住，全看入冬后够不够冷。')
      : '这片坡太急，挖下去坑壁存不住土，也难冻透，换片平缓背阴的荒地。',
    scout: ok
      ? ['【窖址观测】',
         `坡面倾角：${slopeWord}，坑壁可近垂直下挖；`,
         `土层：${soil}；`,
         `背阴度：${shade > 0.5 ? '整日少见日照，冻土层浅，宜为冻窖' : '部分时段向阳，需待严冬方能冻透'}；`,
         '> 据土层与背阴度：可挖一处冻窖。']
      : ['【窖址观测】', `坡面倾角：${slopeWord}，坑壁存土不住，不宜下挖。`, '> 不宜。移出此地另择平缓背阴处。']
  };
}

const CACHE_PIT = {
  type: 'cache_pit',
  label: '冻窖',
  surveyCmd: '察地备窖',
  survey: { judge: cacheJudge },
  stages: [
    // 0：定窖址（选址指令自动完成）
    {
      id: 'locate', name: '定窖址', instant: true, durationMs: 0, needs: {},
      startMember: '', doneMember: '窖口的位置定了——就在这块背阴的厚土上。接下来往下挖。',
      startScout: [], doneScout: ['【定窖址】窖口轮廓已划出，取背阴最深处下挖；标记在脚边。']
    },
    // 1：挖窖（重体力，需挖到冻土层以下才能"冻得住"）
    {
      id: 'dig', name: '挖窖', instant: false, durationMs: 10 * 3600 * 1000,
      needs: { fatigueMax: 85 },
      startMember: '你照着划好的圈一锹接一锹往下挖。窖要挖得比人深，越往下土越硬、越凉——手贴上去，能感到那股子冻气。',
      startScout: [
        '【挖窖开工】',
        '法：取背阴厚土处垂直下挖，目标深过冻土层；',
        '要点：坑壁近垂直、坑底平整，避免积水存潮；',
        '> 单人下挖，工时跨日。'
      ],
      milestones: [
        {
          at: 0.4,
          member: '挖到齐腰深了，底下的土凉得扎手，你知道快够着了。',
          scout: ['【挖窖·半深】坑已齐腰，下层土温明显低于表层，接近冻土层。']
        },
        {
          at: 0.75,
          member: '坑已过一人深，四壁整齐，坑底结着一层细霜——这地方挖对了。',
          scout: ['【挖窖·近底】坑深近一人；坑底见薄霜，土层已入常冻带，宜为冻窖。']
        }
      ],
      doneMember: '窖挖好了，一人多深，四壁整齐，坑底那层霜始终没化——是个存东西的好窖。',
      doneScout: ['【挖窖完成】窖深过一人、壁近垂直、底见常霜；具备天然冷冻条件。']
    },
    // 2：铺衬夯实（枯枝 + 皮/草隔潮，防肉贴土吸水）
    {
      id: 'line', name: '铺衬夯实', instant: false, durationMs: 2 * 3600 * 1000,
      needs: { nearResource: 'wood', nearPx: DEFAULT_NEAR_PX, needsAxe: true, fatigueMax: 85 },
      startMember: '你用石斧砍了些枯枝，密密铺在窖底和四壁，又垫上两层干草——肉不能贴着土，贴土就吸潮、就烂。',
      startScout: [
        '【铺衬开工】',
        '法：窖底与四壁铺枯枝成层，再垫干草隔潮；',
        '要：衬层均匀无漏，避免肉直接接触土层吸湿；',
        '> 约两三个时辰。'
      ],
      doneMember: '窖底窖壁都衬好了，隔着一层干草，肉搁进去不沾土。',
      doneScout: ['【铺衬完成】窖底/窖壁衬层连续无漏；隔潮层（干草）铺妥。']
    },
    // 3：覆土盖严（留出取用口，压石防风防兽）
    {
      id: 'cover', name: '覆土盖严', instant: false, durationMs: 1.5 * 3600 * 1000,
      needs: {},
      startMember: '你把挖出来的土回填压实，只留一个一臂见方的取用口，口上压块石头——风灌不进去，野兽也刨不开。',
      startScout: [
        '【覆土开工】',
        '法：回填压实，仅留取用口；口上压石，防风防兽；',
        '> 约一个多时辰。'
      ],
      doneMember: '窖盖好了，只留一个取用口，石板压着。天再冷些，这窖就能冻得梆硬。',
      doneScout: ['【覆土完成】窖体回填压实、取用口单一并加盖压石；防风防兽条件达成。']
    },
    // 4：查窖（验收，instant）
    {
      id: 'inspect', name: '验窖', instant: true, durationMs: 0, needs: {},
      startMember: '你揭开石板，探身往里看——',
      startScout: ['【验窖】复检窖体深度、衬层、取用口密闭与坑底结霜情况。'],
      doneMember: '窖里凉气扑脸，四壁齐整，这处冻窖能用了。（窖位已记进你的经验里，仅你可见。）',
      doneScout: [
        '【冻窖验收】',
        '深过一人、壁近垂直、底见常霜；衬层完整、取用口密闭；',
        '> 此冻窖已记入你的经验之地（仅你可见）。'
      ]
    }
  ],
  finishMember: '冻窖成了。往后打来的肉，不急着吃完的，都能存在这儿——天越冷，它越存得住。',
  finishScout: [
    '【冻窖记录】',
    '背阴厚土下挖一人余深、衬枝垫草隔潮、覆土留口压石；',
    '冬季可借地温冻结，肉存至春前不坏；',
    '> 冻窖位已刻入你的经验之地（仅你可见）。'
  ]
};

// ---------------------------------------------------------------------------
// 熏沟（SMOKE_TRENCH）· 现场粗制
// ---------------------------------------------------------------------------
// 为什么要有它：v0.5.2 审计查出"冻透墙"——落尸后 12 小时割不完，剩下的整块作废。
// 熏沟解决两件事：① 借旁边火塘的余烬持续发烟（火塘由 smoke.js 维护）；
// ② 把鲜肉粗制成**半干肉**——只脱表层水：份数不变、单份只余 64% 重（0.375 → 0.24 kg），
//    热量**不损失**，保质 24 小时 → 5 天。于是"先熏一批再运回营地"成为可能
//    （搬运量立减 36%，还赢得 5 天缓冲）。转化率 1:1 见 config.smoke.conversion.trench。
// 考古依据：沟壑式熏坑（trench smoking）是高纬民族通行的批量保存法。
// ---------------------------------------------------------------------------
function trenchJudge(player, ctx) {
  const low = siteRules.lowlandAt(player.x, player.y);      // 越大越低洼背风
  const dry = siteRules.drynessAt(player.x, player.y);      // 越大越干燥
  const hasFire = !!smoke.litFireNear(player.x, player.y, CONFIG.config.smoke.trenchNeedsFirePx);
  const ok = low > 0.35;
  const soil = dry > 0.55 ? '碎石夹砂，坑壁干爽' : '土偏黏湿，得先垫一层碎石';
  const lowWord = quant.scaleWord(low, ['几无洼陷，敞地受风', '微见低洼', '低洼可挡风', '深陷背风', '洼底藏烟']);
  return {
    ok,
    member: !ok
      ? '这地方当风，沟挖下去烟存不住，一冒就散——换一处背风的低地。'
      : (hasFire
        ? '这条低洼地背风，沟挖在这儿烟散不出去；旁边火塘烧着，正好借它的余烬引烟。'
        : '低洼地是挑对了，可旁边还没有火——先「生火」，火塘点着了才好往里引烟。'),
    scout: !ok
      ? ['【沟址观测】', `低洼背风度：${lowWord}，地势敞，烟易被风带走；`, '> 不宜。另择背风低地（如河谷两侧的沟壑）。']
      : ['【沟址观测】',
         `低洼背风度：${lowWord}，两侧有土坎挡风；`,
         `土层：${soil}；`,
         `邻近火塘：${hasFire ? '有（可借余烬引烟）' : '无 —— 需先就地生火'}；`,
         `> ${hasFire ? '可掘一处熏沟。' : '地势可行，但须先点火塘。'}`]
  };
}

const SMOKE_TRENCH = {
  type: 'smoke_trench',
  label: '熏沟',
  surveyCmd: '挖熏沟',
  survey: { judge: trenchJudge },
  surveyTitle: '【择沟址】',
  stages: [
    // 0：定沟址（选址指令自动完成）
    {
      id: 'locate', name: '定沟址', instant: true, durationMs: 0, needs: {},
      startMember: '', doneMember: '沟口的位置定了——就在这道背风低地上，顺着风向开。',
      startScout: [], doneScout: ['【定沟址】沟线已划出，取低洼背风处顺风开沟。']
    },
    // 1：掘沟（须紧邻点着的火塘——熏沟是"借火"的）
    {
      id: 'dig', name: '掘沟', instant: false, durationMs: 6 * 3600 * 1000,
      needs: { fatigueMax: 85, nearFire: true },
      startMember: '你顺着划好的线往下挖，挖出一条一人长、齐膝深的浅沟。沟底拍实，沟壁修出斜坡——这样盖上枝叶，烟才会顺着沟走。',
      startScout: [
        '【掘沟开工】',
        '法：顺风开沟，长一人余、深及膝，沟壁修坡；',
        '要：沟底拍实防返潮，两端留引烟口；',
        '> 单人下掘，跨半日。'
      ],
      milestones: [
        { at: 0.5, member: '沟挖到齐膝深了，沟底拍得结实，脚踩上去发闷。', scout: ['【掘沟·半深】沟深及膝，底面密实，渗水少。'] }
      ],
      doneMember: '沟成了，齐膝深，一头通向火塘的方向——待会儿把炭火引过来，烟就能灌满整条沟。',
      doneScout: ['【掘沟完成】沟长一人余、深及膝、底实；引烟口朝向火塘一侧，具备通路。']
    },
    // 2：砌石膛（把沟底铺成能存炭火、又不糊肉的石膛）
    {
      id: 'hearth', name: '砌石膛', instant: false, durationMs: 2 * 3600 * 1000,
      needs: { nearResource: 'rock', nearPx: DEFAULT_NEAR_PX, fatigueMax: 85 },
      startMember: '你搬来平石，一块块铺在沟底，又沿着沟壁垒起半尺高的挡墙——炭火坐在石头上，热气均匀，肉不会直接贴着灰烧糊。',
      startScout: [
        '【砌石膛开工】',
        '法：沟底铺平石成膛，两侧垒石为壁，高约半尺；',
        '要：石块间留细缝导烟，膛面平整不塌；',
        '> 约两个时辰。'
      ],
      doneMember: '石膛砌好了，火炭坐在上面稳稳的，热气顺着沟壁往两头走。',
      doneScout: ['【石膛完成】膛面平石密铺、两侧挡墙成形、导烟缝隙均匀。']
    },
    // 3：架横杆（把肉条挂在沟上，离火不近不远）
    {
      id: 'rack', name: '架横杆', instant: false, durationMs: 1.5 * 3600 * 1000,
      // v0.6.0 修正：横杆用的是"砍好扛来的直木"，不该要求沟边正好长着树。
      // （白骨河谷最近的枯木在 122px 外——原约束让熏沟在任何地方都建不成。）
      // 真正的门槛是石斧 + 就近有平石（砌石膛那步），这也正是白骨河谷成为首选沟址的原因。
      needs: { needsAxe: true, fatigueMax: 85 },
      startMember: '你用石斧削了几根直枝，横架在沟口上，离石膛足有一臂高——挂在那儿的肉条，只吃烟不吃火。',
      startScout: [
        '【架横杆开工】',
        '法：削直木横架沟口，离膛面约一臂；',
        '要：横杆承重、间距均匀，便于码条翻面；',
        '> 约一个多时辰。'
      ],
      doneMember: '横杆架好了，一排排空着——就等肉挂上去。',
      doneScout: ['【横杆完成】横杆承重稳固、离膛面一臂；码条条件具备。']
    },
    // 4：验沟（instant）
    {
      id: 'inspect', name: '验沟', instant: true, durationMs: 0, needs: {},
      startMember: '你把手伸到横杆下，又探了探石膛——',
      startScout: ['【验沟】复检膛面平整、导烟缝隙、横杆高度与引烟通路。'],
      doneMember: '烟顺着沟爬，从另一头缓缓溢出去——这条沟能用了。（沟位已记进你的经验里，仅你可见。）',
      doneScout: [
        '【熏沟验收】',
        '膛平、壁整、杆稳、导烟通路通畅；',
        '> 此熏沟已记入你的经验之地（仅你可见）。'
      ]
    }
  ],
  finishMember: '熏沟成了。往后在坑边割下的肉，不必都往回背——先在这沟里粗熏一批，轻了、也耐放了，再往营地运。',
  finishScout: [
    '【熏沟记录】',
    '背风低地顺风开沟、沟底砌石为膛、沟口架横杆；借邻近火塘余烬持续发烟；',
    '粗制得半干肉：只脱表层水——同量肉轻三成多、热量不减，可多搁数日；',
    '> 沟位已刻入你的经验之地（仅你可见）。'
  ]
};

// ---------------------------------------------------------------------------
// 熏房（SMOKE_HOUSE）· 营地量产（**必须多人合作**）
// ---------------------------------------------------------------------------
// 为什么要有它：A1——手熏 10800 人·秒/份，一冬要 60–90 人·日连轴，单人绝无可能。
// 熏房把效率提到 360 人·秒/份（×30），但**在场少于 houseMinTenders(3) 人它根本不转**
// （"烟压不住"）。于是"大量和玩家合作"不是口号，是机制上的必需——
// 而且它不进组队面板（铁律 5），只数"物理上到场的人"。
// 考古依据：半地下熏房/熏窖是高纬民族的冬季量产手段，需多人轮作（码肉、看火、翻面）。
// ---------------------------------------------------------------------------
function houseJudge(player, ctx) {
  const shelter = nearCave(player, ctx);
  const wind = siteRules.windExposureAt(player.x, player.y, !!shelter);
  const ok = shelter;
  return {
    ok,
    member: ok
      ? '岩洞近旁这块地背风，墙一立起来烟就存得住了——熏房就该建在这儿。'
      : '这儿四面透风，烟一升起来就被吹散，存不住；熏房得建在岩洞近旁的背风处。',
    scout: ok
      ? ['【房址观测】',
         '位于岩洞背风侧，可得洞壁挡风；',
         `地面受风：${quant.scaleWord(wind, ['四向敞风', '洞壁半遮', '背风稳妥', '风势收敛', '窝风藏烟'])}，宜起墙；`,
         '> 可建一处熏房。']
      : ['【房址观测】', '远离岩洞、四向受风，烟柱无法在梁下压成层。', '> 不宜。移至岩洞近旁背风处。']
  };
}

const SMOKE_HOUSE = {
  type: 'smoke_house',
  label: '熏房',
  surveyCmd: '建熏房',
  survey: { judge: houseJudge },
  surveyTitle: '【择房址】',
  stages: [
    // 0：定房址
    {
      id: 'locate', name: '定房址', instant: true, durationMs: 0, needs: {},
      startMember: '', doneMember: '四角的位置钉下了，方方正正一间——够挂下好几排肉。',
      startScout: [], doneScout: ['【定房址】四角已标定，取背风侧立基。']
    },
    // 1：立柱（须在庇护区内）
    {
      id: 'post', name: '立柱', instant: false, durationMs: 8 * 3600 * 1000,
      // v0.6.0 修正：熏房建在营地（岩洞旁），而洞周 200px 内一根柴都没有——
      // "立柱要近处有木"是伪约束，木料是砍好扛回营地的。保留石斧门槛与"须在庇护区内"。
      needs: { needsAxe: true, fatigueMax: 85, nearCave: true },
      startMember: '你砍来四根粗些的木杆，一根根砸进土里，用石头垫稳——这是四面墙的骨架，塌了整间房就白搭。',
      startScout: [
        '【立柱开工】',
        '法：四角立木入土夯实，梁杆连成整体；',
        '要：柱脚垫石防潮、柱身垂直，承得住顶盖；',
        '> 单人立柱，跨整日。'
      ],
      milestones: [
        { at: 0.5, member: '两根立住了，你扶着第三根掂了掂——够沉，扛得住雪压。', scout: ['【立柱·半】两柱就位，柱脚垫石防潮；柱身垂直度良好。'] }
      ],
      doneMember: '四根柱子都立稳了，晃晃不摇——可以往上编墙了。',
      doneScout: ['【立柱完成】四柱垂直入土、柱脚垫石、整体稳定。']
    },
    // 2：编墙（藤蔓/灌丛编成挡风墙）
    {
      id: 'weave', name: '编墙', instant: false, durationMs: 6 * 3600 * 1000,
      // v0.6.0 修正：藤条灌枝同样是四野采来、扛回营地用的；此处只留体力门槛。
      needs: { fatigueMax: 85 },
      startMember: '你把藤条灌枝一圈圈缠在柱子间，编出一面密实的墙——烟要从这儿走，就不能留大缝。',
      startScout: [
        '【编墙开工】',
        '法：藤枝横向缠绕立柱成墙，自下而上逐层压紧；',
        '要：墙面密实少隙，仅留一门一烟口；',
        '> 单人编织，跨半日。'
      ],
      doneMember: '三面墙编好了，只留一门一烟口——外头风是进不来了。',
      doneScout: ['【编墙完成】三面墙体密实、仅留门与烟口；挡风条件达成。']
    },
    // 3：抹泥封顶（抹泥 + 覆顶，存住烟）
    {
      id: 'daub', name: '抹泥封顶', instant: false, durationMs: 5 * 3600 * 1000,
      needs: { fatigueMax: 85 },
      startMember: '你和了泥，把墙缝一道道抹死，又架上横梁铺枝覆土做成顶——烟只能从烟口走，一点不浪费。',
      startScout: [
        '【抹泥封顶开工】',
        '法：泥封墙面缝隙；横梁铺枝、覆土成顶；',
        '要：顶厚可承雪、烟口单一可控；',
        '> 单人操作，跨半日。'
      ],
      doneMember: '顶封好了，泥墙也抹平了——点起烟来，能听见它在梁下压成一层。',
      doneScout: ['【封顶完成】墙面泥封无漏、顶盖覆土成形、烟口单一。']
    },
    // 4：架熏杆（房内分层挂肉）
    {
      id: 'rails', name: '架熏杆', instant: false, durationMs: 3 * 3600 * 1000,
      // v0.6.0 修正：同"立柱"——熏杆是扛回营地的木料削的，不在洞边现砍。
      needs: { needsAxe: true, fatigueMax: 85 },
      startMember: '你在梁下横架起一排排熏杆，高低错开——底下挂大块，上头挂条子，一批能挂下好几个人一起干。',
      startScout: [
        '【架熏杆开工】',
        '法：梁下分层横架熏杆，高低错开；',
        '要：杆距均匀、承重足够，便于多人同时码条；',
        '> 约三个时辰。'
      ],
      doneMember: '熏杆架满了梁下，一排排空着——能一次挂下好大一批。',
      doneScout: ['【熏杆完成】分层熏杆稳固、间距均匀；批量码条条件具备。']
    },
    // 5：验房（instant）
    {
      id: 'check', name: '验房', instant: true, durationMs: 0, needs: {},
      startMember: '你推门进去，抬头看梁——',
      startScout: ['【验房】复检墙体密实、顶盖承重、烟口开合与熏杆承重。'],
      doneMember: '烟在梁下压成一层，慢慢往杆子上走——这间房能用了。往后人多些，一次能出好大一批。（房址已记进你的经验里，仅你可见。）',
      doneScout: [
        '【熏房验收】',
        '墙体密实、顶盖承重、烟口可控、熏杆分层；',
        '> 此熏房已记入你的经验之地（仅你可见）。'
      ]
    }
  ],
  finishMember: '熏房立起来了。这不是一个人干得动的活——往后得凑够人手，一起码、一起看火，才出得来一批。',
  finishScout: [
    '【熏房记录】',
    '背风处立柱、藤枝编墙、泥封覆顶、梁下分层架杆；',
    '成批熏制需多人同时在场（少于三人烟压不住）；',
    '> 房址已刻入你的经验之地（仅你可见）。'
  ]
};

// ---------------------------------------------------------------------------
// 半成品洞施工（SHELTER_FINISH）· 把"半成品洞"开凿成真正的庇护所
// ---------------------------------------------------------------------------
// 为什么要有它：世界有 2 处半成品洞（西风荒洞 / 东南谷洞），主洞之外还有可拓的居所。
// 它们在 map.json 里 half_built=true：不参与庇护区计算（不能归洞 / 不遭夜袭 / 不挡风），
// 新玩家出生锚在它们旁边。玩家施工完成后，world 把该洞 halfBuilt 翻 false 并并入
// state.shelters —— 从此它是一处真正的岩洞（归洞 / 存粮 / 御敌全生效）。
// 考古依据：旧石器晚期确有"清理坍落、扩膛、支顶、封口，把天然浅洞改造成居址"的行为。
// ---------------------------------------------------------------------------
function shelterFinishJudge(player, ctx) {
  const half = (ctx && ctx.halfBuiltShelters) || [];
  if (!half.length) {
    return {
      ok: false,
      member: '这附近没有待开凿的半成品洞——它们散落在荒原各处，走近了才会显出来。',
      scout: ['【洞址观测】周遭无半成品洞记录。', '> 走近一处半成品洞再来「勘洞」。']
    };
  }
  // 取离玩家最近、且在可施工范围内的半成品洞
  let best = null, bestDist = Infinity;
  for (const sh of half) {
    if (typeof sh.width !== 'number' || sh.width <= 0) continue;
    const dx = Math.max(sh.x - player.x, 0, player.x - (sh.x + sh.width));
    const dy = Math.max(sh.y - player.y, 0, player.y - (sh.y + sh.height));
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < bestDist) { bestDist = d; best = sh; }
  }
  if (!best || bestDist > CAVE_NEAR_PX) {
    return {
      ok: false,
      member: '离最近的半成品洞还远着——走到洞跟前，手能扒到碎石的位置再动手。',
      scout: [
        '【洞址观测】',
        best ? `最近半成品洞「${best.name}」距你约 ${Math.round(bestDist)} 步，超出可施工范围。` : '无半成品洞在可施工范围内。',
        '> 走近后再「勘洞」。'
      ]
    };
  }
  return {
    ok: true,
    shelterId: best.id,
    member: `你蹲在「${best.name}」的洞口，扒开堵门的碎石——这洞原本只掏了个浅浅的壳子，坍落的碎屑把膛子填了大半。清干净、撑住顶、挡好风，它就能成一处真能安身的岩洞。`,
    scout: [
      '【洞址原始观测】',
      `目标：${best.name}（半成品洞）`,
      `洞口：约 X${Math.round(best.x)} Y${Math.round(best.y)}，宽 ${Math.round(best.width)} 步、深 ${Math.round(best.height)} 步`,
      '现状：仅浅壳，碎石坍落填塞洞膛，顶壁未支护',
      '> 可在此开凿为一处庇护所。'
    ]
  };
}

const SHELTER_FINISH = {
  type: 'shelter_finish',
  label: '半成品洞施工',
  surveyCmd: '勘洞',
  survey: { judge: shelterFinishJudge },
  surveyTitle: '【勘洞】',
  stages: [
    // 0：定洞址（选址指令自动完成）
    {
      id: 'locate', name: '定洞址', instant: true, durationMs: 0, needs: {},
      startMember: '', doneMember: '洞址定了——就是脚边这处浅壳。接下来一件件把它变成能住的洞。',
      startScout: [], doneScout: ['【定洞址】半成品洞浅壳已认下，开凿顺序：清碎石 → 扩洞膛 → 支顶加固 → 封挡风墙 → 验收。']
    },
    // 1：清碎石（把坍落的碎石碎屑清出洞膛）
    {
      id: 'clear', name: '清碎石', instant: false, durationMs: 6 * 3600 * 1000,
      needs: { fatigueMax: 85, nearHalfBuilt: true },
      startMember: '你蹲在洞口，把坍落的碎石碎屑一把把扒出洞膛——这些松散的土石当初把浅壳填了大半，不掏空，连站人都转不开身。',
      startScout: [
        '【清碎石开工】',
        '法：徒手与木铲清出坍落的碎石碎屑，运出洞外；',
        '要：清到洞底见硬岩，留出可立可卧的膛子；',
        '> 单人清运，跨半日。'
      ],
      milestones: [
        { at: 0.5, member: '掏到一半，洞膛渐渐显出个能容身的形状，你抹了把汗，继续往外扒。', scout: ['【清碎石·半】洞膛已清出过半，底见硬岩；碎石堆在洞外一侧。'] }
      ],
      doneMember: '碎石清干净了，洞膛空了出来——原先塞满碎屑的浅壳，如今总算像个能待的地方。',
      doneScout: ['【清碎石完成】洞膛清出，底见硬岩，碎石堆于洞外；可进入扩膛。']
    },
    // 2：扩洞膛（向里向外扩出可居空间）
    {
      id: 'expand', name: '扩洞膛', instant: false, durationMs: 8 * 3600 * 1000,
      needs: { fatigueMax: 85, nearHalfBuilt: true },
      startMember: '你顺着清出的膛子往里、往外扩——把口子开大些，把底子压平些，好让往后一家老小都能蜷得下、躺得开。',
      startScout: [
        '【扩洞膛开工】',
        '法：向里掏深、向外展宽，底压平；',
        '要：不伤主岩承力，壁面缓收分防落石；',
        '> 单人扩挖，跨一日。'
      ],
      milestones: [
        { at: 0.5, member: '洞膛扩出了一圈，你站进去试着转了个身——宽绰了些，背能靠上岩壁了。', scout: ['【扩洞膛·半】洞膛已扩出一圈，壁面缓收分，可容人转身靠壁。'] }
      ],
      doneMember: '洞膛扩好了，口子敞亮、底子平实——往后一家人挤在里头，也能各自蜷出一方地。',
      doneScout: ['【扩洞膛完成】洞膛扩宽压平，壁缓收分；可居空间成形。']
    },
    // 3：支顶加固（用木杆撑住可能塌落的顶壁）
    {
      id: 'shore', name: '支顶加固', instant: false, durationMs: 5 * 3600 * 1000,
      needs: { needsAxe: true, fatigueMax: 85, nearHalfBuilt: true },
      startMember: '你用石斧削了几根硬木杆，斜斜撑在洞顶可能塌落的那几处——顶壁松了，不撑住，夜里一阵震动就能砸下来。',
      startScout: [
        '【支顶开工】',
        '法：石斧削硬木杆，斜撑顶壁松动处；',
        '要：杆脚垫石、顶实不晃，承得住落石；',
        '> 约半日。'
      ],
      doneMember: '顶壁撑住了，几根木杆稳稳顶着——这下洞顶不再吊着碎岩，人睡在下头也踏实。',
      doneScout: ['【支顶完成】木杆斜撑顶壁松动处，垫石顶实；落石风险解除。']
    },
    // 4：封挡风墙（用碎石与土坯在洞口垒一道挡风的矮墙）
    {
      id: 'wall', name: '封挡风墙', instant: false, durationMs: 4 * 3600 * 1000,
      needs: { fatigueMax: 85, nearHalfBuilt: true },
      startMember: '你把清出来的碎石再搬回来，掺着泥，在洞口垒起一道齐腰的矮墙——留个能钻进钻出的口子，风却灌不进来了。',
      startScout: [
        '【封墙开工】',
        '法：碎石掺泥垒洞口矮墙，留出入口；',
        '要：墙基压实、顶不悬空，挡风不挡人；',
        '> 约一个多时辰。'
      ],
      doneMember: '挡风墙垒好了，矮矮一道围住洞口，只留个能钻的口——外头风再急，洞里也安稳。',
      doneScout: ['【封墙完成】洞口矮墙垒就、留口，挡风成形；洞内避风条件达成。']
    },
    // 5：验收（instant）—— 完工事件交 world 把该洞 halfBuilt 翻 false
    {
      id: 'accept', name: '验收', instant: true, durationMs: 0, needs: {},
      startMember: '你最后在洞里转了一圈，踩了踩底、推了推墙——',
      startScout: ['【验收】复检洞膛、支顶、挡风墙与出入口的牢靠程度。'],
      doneMember: '洞成了。这处原先的浅壳，如今清膛、扩壁、撑顶、挡风，成了一处真能安身的岩洞——往后族人能在此归洞、存粮、抵御夜里的野兽了。（已并入庇护所体系，全族可见。）',
      doneScout: [
        '【验收观测】',
        '洞膛清扩、木杆支顶、矮墙挡风、出入口牢靠；',
        '> 此半成品洞已开凿为真正的庇护所，并入庇护所体系（全族共享）。'
      ]
    }
  ],
  finishMember: '岩洞开了。你把脚边这处浅壳点化成了一处居址——从今往后，荒原上又多了一处能归的洞。',
  finishScout: [
    '【开凿记录】',
    '清碎石、扩洞膛、支顶加固、封挡风墙四件齐备；',
    '半成品洞已并入庇护所体系：可归洞、可存粮、可御夜袭。',
    '> 此居址已刻入全族共享的荒原（非个人经验地图）。'
  ]
};

// 注册全部工序表
const TYPES = {
  big_pit: BIG_PIT,
  [DEADFALL.type]: DEADFALL,
  [BOULDER.type]: BOULDER,
  [CACHE_PIT.type]: CACHE_PIT,
  [SMOKE_TRENCH.type]: SMOKE_TRENCH,
  [SMOKE_HOUSE.type]: SMOKE_HOUSE,
  [SHELTER_FINISH.type]: SHELTER_FINISH
};
// 完工 mark 名称（陷阱与设施分开命名）
const MARK_NAME = {
  big_pit: '猎象陷坑', boulder: '猎象滚石', deadfall: '落石陷阱', cache_pit: '冻窖',
  smoke_trench: '熏沟', smoke_house: '熏房', shelter_finish: '庇护所'
};
// 完工后登记为"熏制点"的设施类型
const SMOKE_TYPES = new Set(['smoke_trench', 'smoke_house']);

// 资源中心点（width/height 缺省 16）；与 world/observe 取点口径一致
function resCenter(r) {
  return { cx: r.x + (r.width || 16) / 2, cy: r.y + (r.height || 16) / 2 };
}
// ---------------------------------------------------------------------------
// 工具：就近资源 / 岩洞
// ---------------------------------------------------------------------------
/**
 * 是否在庇护区（岩洞）之内或其近旁。
 *
 * v0.6.0 修正：原先按"离 cave 资源点 15px"判定，但 cave 资源条目**不带 width/height**
 * （130×150 只挂在 state.shelter 上）——真正的洞心 (395,415) 距资源点 (330,340) 有 106px，
 * 于是"在洞里"实际上只剩洞的西北角一小块：
 *   · 负面闸门（"岩洞底下挖不了坑/陷阱"）形同虚设，洞里大半个区域照样能挖；
 *   · 正面闸门（熏房须建在庇护区）则在洞心也判为"远离岩洞"，熏房根本建不起来。
 * 改为按庇护区矩形判定（与 world.inCave 同源）；ctx 未带 shelter 时退回旧口径。
 */
function nearCave(player, ctx) {
  // 多洞版：优先用 ctx.shelters 数组（完整洞们）
  const shelters = ctx && ctx.shelters;
  if (shelters && shelters.length > 0) {
    for (const sh of shelters) {
      if (typeof sh.width !== 'number' || sh.width <= 0) continue;
      const dx = Math.max(sh.x - player.x, 0, player.x - (sh.x + sh.width));
      const dy = Math.max(sh.y - player.y, 0, player.y - (sh.y + sh.height));
      if (Math.sqrt(dx * dx + dy * dy) <= CAVE_NEAR_PX) return true;
    }
    return false;
  }
  // 兼容旧接口：单洞矩形判定
  const sh = ctx && ctx.shelter;
  if (sh && typeof sh.width === 'number' && sh.width > 0 && typeof sh.height === 'number' && sh.height > 0) {
    const dx = Math.max(sh.x - player.x, 0, player.x - (sh.x + sh.width));
    const dy = Math.max(sh.y - player.y, 0, player.y - (sh.y + sh.height));
    return Math.sqrt(dx * dx + dy * dy) <= CAVE_NEAR_PX;
  }
  // 最兜底：resources 里找 cave subtype
  const res = (ctx && ctx.resources) || [];
  for (const r of res) {
    if (r.subtype !== 'cave') continue;
    const { cx, cy } = resCenter(r);
    if (explore.distancePx(player.x, player.y, cx, cy) <= CAVE_NEAR_PX) return true;
  }
  return false;
}

// 投入深读：已完成工序占比 [0,1]。stage0=instant 选址，不计入；完工≈1。
// 越深 → 残值越"值当留住" → 风化越慢（见 tickSiteDecay 的 decayPerDay）。
function siteInvestedEffort(b, T) {
  const total = (T && T.stages && T.stages.length) || 1;
  const done = Math.max(0, (b.stageIndex || 0) - 1); // 已完成的工序数
  return Math.max(0, Math.min(1, total > 1 ? done / (total - 1) : 0));
}

// 某坐标是否"有存储处"：洞里/洞旁（nearCave）或 30px 内有 larder 储藏点（洞窖/堆料点）。
// 这是 P1「半成品能否保值」的唯一判据——靠存储＝stored，野地＝deteriorating。
function nearStorage(x, y, ctx) {
  if (nearCave({ x, y }, ctx)) return true;
  try {
    const L = require('./larder');
    if (L.nearby(x, y, STORAGE_PX).length > 0) return true;
  } catch (e) { /* larder 不可用则只认洞 */ }
  return false;
}
// big_pit 用：读真实地形高程坡度（siteRules.slopeAt，同坐标复测一致）
function pitSlope(player) {
  return siteRules.slopeAt(player.x, player.y);
}
const RES_NAME = { rock: '平石', wood: '枯木', bush: '藤蔓/灌丛', flint: '燧石' };

// needs 校验；ctx 可能缺 resources（tick 自动续作时），此时跳过近资源检查
function checkNeeds(player, st, ctx) {
  const n = st.needs || {};
  // "有无资源上下文"：指令路径传真实 state.resources（非空）；
  // 托管自动续作（tick 内 startStage(p,T,{resources:[]})）传空数组 → 视为无上下文。
  // v0.6.0 修正：原先只判 `ctx.resources` 真值，空数组也是真值 → 近资源校验照跑且必然失败，
  // 于是"托管建陷阱"会在第一个带 nearResource 的工序上被静默停掉（b.auto=false），
  // 与下方注释声明的"跳过"行为相反。改为显式判长度。
  const hasResCtx = !!(ctx && Array.isArray(ctx.resources) && ctx.resources.length);
  if (n.fatigueMax != null && player.life.fatigue > n.fatigueMax) {
    return '你累得胳膊抬不起来，这步先搁一搁，找个背风处歇够了再来。';
  }
  if (n.needsAxe) {
    const hasAxe = (player.inventory || []).some(i => i && i.type === 'stone_axe');
    if (!hasAxe) return '这步要用石斧削木——你腰间没有石斧，先去「制作石斧」打一把再来。';
  }
  if (n.nearResource && hasResCtx) {
    // nearPx 单位=像素，不再乘 PX_PER_METER（30px ≈ 150m）
    const near = ctx.resources.some(r => {
      if (r.subtype !== n.nearResource) return false;
      const { cx, cy } = resCenter(r);
      return explore.distancePx(player.x, player.y, cx, cy) <= (n.nearPx || DEFAULT_NEAR_PX);
    });
    if (!near) return `手边就近没有${RES_NAME[n.nearResource] || n.nearResource}，先把这步要用的料凑到手边再开。`;
  }
  // 须紧邻一处**点着的**火塘（熏沟借火；火塘由 smoke.js 维护，不受 ctx.resources 缺省影响）
  if (n.nearFire) {
    const r = n.nearFirePx || CONFIG.config.smoke.trenchNeedsFirePx;
    if (!smoke.litFireNear(player.x, player.y, r)) {
      return '这步得挨着一堆点着的火——先在旁边「生火」，火不旺就「添柴」。';
    }
  }
  // 须在庇护区内（熏房靠洞壁挡风；无资源上下文时跳过，保证托管续作不被卡住。
  // 房址在「建熏房」选址时已由 houseJudge 校验过一次，托管期间玩家位置不移动。）
  if (n.nearCave && hasResCtx && !nearCave(player, ctx)) {
    return '这地方四面透风，烟存不住——熏房得建在岩洞近旁的背风处。';
  }
  // 须贴着自己认领的半成品洞（走远了洞不认你；无资源上下文时跳过，保证托管续作不被卡住）
  if (n.nearHalfBuilt && hasResCtx) {
    const sid = player.building && player.building.shelterId;
    if (sid) {
      const sh = (ctx.halfBuiltShelters || []).find(s => s.id === sid);
      if (sh) {
        const dx = Math.max(sh.x - player.x, 0, player.x - (sh.x + sh.width));
        const dy = Math.max(sh.y - player.y, 0, player.y - (sh.y + sh.height));
        if (Math.sqrt(dx * dx + dy * dy) > CAVE_NEAR_PX) {
          return '你离要开凿的那处半成品洞太远了——回到洞跟前再接着干。';
        }
      }
    }
  }
  return null;
}

function linesFor(player, member, scout) {
  if (isScout(player)) return scout.slice();            // 铁律 3：scout 永远原始观测
  // member：先 craftState 判会不会（scoutGate），不会也给原始观测
  const key = player.building && player.building.type;
  if (key && learn.passesScoutGate(player, key)) return [member];
  return scout.slice();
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
  beginStageTiming(player, T, st, lines, true); // M2：按在场人数定工时（仅开工时算一次）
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
  // 【S4 §3.7 第 4 条 b】在线把**整个工程**完整做完过一次 ⇒ 解锁 `construction:<type>`。
  //   放在最前：本函数下面几条支路（冻窖 / 熏制点 / 半成品洞）都各自 `return`，放后面会漏。
  //   离线完成不解锁 —— 那道门写在 permit.grant 里（§3.7 第 5 条：未解锁项离线本该中止，不存在"离线做完"）。
  permit.grant(player, permit.constructionKeyOf(T.type));
  // 【S6】同样：亲手做成一次 ⇒ 进 craftState（markMade 单调递增）。
  //   为 scoutGateState 门铺路——未来 construction 的 linesFor 也会从 role 分流改成
  //   "先 craftState 判会不会，再 role 分"（目前还没接，先把 craftState 攒好）。
  //   不区分在线/离线：离线本来就被 permit 中止（§3.7 第 5 条），不存在"离线做完"。
  learn.markMade(player, T.type, Date.now());
  const mark = {
    id: `${T.type === 'cache_pit' ? 'cache' : T.type === 'smoke_trench' ? 'trench' : T.type === 'smoke_house' ? 'house' : 'trap'}_${player.id}_${Date.now()}`,
    type: 'landmark',
    x: Math.round(player.x),
    y: Math.round(player.y),
    name: MARK_NAME[T.type] || T.label || '设施'
  };
  // 落石陷阱（deadfall）完工即进入 armed（已布设待触发），后续由 trap_trigger.js 维护
  // trapState 状态机；大型猎象陷坑/滚石不走本状态机，mark 字段保持原样。
  if (T.type === 'deadfall') mark.trapState = 'armed';
  if (player.marks && player.marks.confirmed && !player.marks.confirmed.some(m => m.id === mark.id)) {
    player.marks.confirmed.push(mark);
  }
  // 冻窖不是陷阱：登记为"储藏点"（共享物理设施），不进 traps 层。
  if (T.type === 'cache_pit') {
    try {
      const larder = require('./larder');
      larder.registerCache(mark.id, mark.x, mark.y, '冻窖');
    } catch (e) { console.error('[construction] 登记冻窖失败：', e.message); }
    player.building = null;
    player.__pendingMark = mark;
    return;
  }
  // 熏沟 / 熏房同样不是陷阱：登记为"熏制点"（共享物理设施），不进 traps 层。
  // 它们靠"谁到场、谁干活"运转（smoke.tick 按物理在场人数推进），不需要任何队伍关系。
  if (SMOKE_TYPES.has(T.type)) {
    try {
      if (T.type === 'smoke_trench') smoke.registerTrench({ id: mark.id, x: mark.x, y: mark.y, ownerId: player.id, ownerName: player.name });
      else smoke.registerHouse({ id: mark.id, x: mark.x, y: mark.y, ownerId: player.id, ownerName: player.name });
    } catch (e) { console.error('[construction] 登记熏制点失败：', e.message); }
    player.building = null;
    player.__pendingMark = mark;
    return;
  }
  // 半成品洞施工完成：不造陷阱 / 不落私有 mark——通知 world 把该洞 halfBuilt 翻 false，
  // 并入真实庇护所体系（归洞 / 存粮 / 御敌）。具体翻转在 world.completeHalfBuiltShelter 完成。
  if (T.type === 'shelter_finish') {
    player.__pendingShelterComplete = (player.building && player.building.shelterId) || null;
    player.building = null;
    return;
  }
  // 共享物理层：坑位世界共享（用途私有）；owner 归属保留，普通玩家侦查不得暴露
  const tp = traps.addTrap({
    id: mark.id, type: T.type, name: mark.name,
    x: mark.x, y: mark.y,
    ownerId: player.id, ownerName: player.name,
    trapState: mark.trapState || 'armed',
    createdAt: Date.now()
  });
  // 决策1（docs/07 P1-4）：兽道落坑加成已取消——坑只按物理属性判定，不再写 onTrailBend/onTrail。
  player.building = null;
  player.__pendingMark = mark; // tick 事件再带一份给前端；applyConstructionEvent 按 id 去重
}

// ---------------------------------------------------------------------------
// 指令处理器
// ---------------------------------------------------------------------------

// 【QQ-6】续接那处歇手的工地 —— 「中断可续」的入口。
//   ★ 工地从来没丢过：`siteX/siteY / stageIndex / fails / mileIdx / actualDurationMs`
//     整包就存在 `player.building` 里，从前只是被「停建」连人一起抹了。所以续接不需要新状态：
//     把 `paused` 翻回 false 即可，一道工序都不少。
//   ⛔ 别另开 `player.site` 之类的新字段 —— 存档格式会漂，而且老档（没有 paused 键）一步也续不上。
//   ⛔ 别在这里 `player.building = null` 再重建：那样等于从头再来，跨日的挖掘进度白丢。
function resumeSite(player, T) {
  const b = player.building;
  // P1：遗弃的工地不能续——料子早散了，只能填平重来。
  if (b.siteState === 'abandoned') {
    return { ok: false, error: '这处早塌废了——料子散了一地，你绕着看了眼，摇摇头把它填平吧（「停建陷阱」）。' };
  }
  const wasStored = b.siteState === 'stored';
  const wasDeter = b.siteState === 'deteriorating';
  b.paused = false;
  b.siteState = 'working';   // 续接后回到施工中（tickConstruction 接管推进）
  const stage = T.stages[b.stageIndex];
  const nextName = stage ? stage.name : '接着干';
  // ⚠️ `linesFor` 的 member/scout 两个实参**必须是数组**（它内部写的是 `scout.slice()`）——
  //    递字符串会静默退化成字符串，`lines.push` 当场抛（这个坑刚踩过一次）。
  //   ⛔ 双档照旧：scout 只给"还敞着、土堆在旁边"这种原始观测，不替玩家下"没被谁动过"的结论。
  //   P1：按歇手时的状态给不同叙事——靠存储的料子没走样，野地风化过的得先重新夯。
  const pre = wasDeter
    ? ['你顺着来路折回那处工地：坑口还敞着，只是坑壁被日头晒得有些酥，几处土棱塌下来过了——得先把它重新夯一遍，再往下干。']
    : wasStored
      ? ['你回到洞口那处工地：坑口还敞着，料子一直收在背风处，齐整着没怎么走样。']
      : ['你顺着来路折回那处工地：坑口还敞着，土堆搁在旁边，工具没被谁动过——歇的那阵子它就晾在那儿。'];
  const lines = linesFor(player, pre, pre);
  lines.push(`接着干：敲「${nextName}」。`);
  return { ok: true, title: '【续接】', lines };
}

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
    const held = player.building;
    if (held) {
      // ★ QQ-6：歇手的活不是"没干完的活"——它是**留着等你的活**，这条指令就是回去的门。
      //   ⛔ 但门只对**同一样设施**开：`看坡设阱`不许把歇着的大坑当成落石陷阱来续，
      //      那会拿错工序表、报出下一道工序的名字都不是那一道的（这条断言在 _verify_qq_pit_chain §8）。
      if (held.type !== type) {
        return {
          ok: false,
          error: held.paused
            ? `你手上那处${(TYPES[held.type] && TYPES[held.type].label) || '工程'}还歇在原地——先把它填平，或回去接着干。`
            : '你手上已有一处没干完的活——先「停建陷阱」或把它做完。'
        };
      }
      if (!held.paused) {
        return { ok: false, error: '你手上已有一处没干完的活——先「停建陷阱」或把它做完。' };
      }
      return resumeSite(player, T);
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
      auto: false, planned: { surveyed: true }, fails: 0, mileIdx: 0,
      shelterId: v.shelterId || null,   // 半成品洞施工：记下认领的洞，完工时翻 halfBuilt
      siteX: player.x, siteY: player.y, // M2：工地坐标（阶段开始时按它清点搭手人数）
    };
    const st0 = T.stages[0];
    lines.push(...linesFor(player, st0.doneMember, st0.doneScout));
    const surveyTitle = T.surveyTitle
      || (type === 'big_pit' ? '【挖坑选址】' : (type === 'cache_pit' ? '【察地备窖】' : '【择坡】'));
    return { ok: true, title: surveyTitle, lines };
  };
}

// 某道工序的触发指令（st.name 即指令名）
function makeStageHandler(type, idx) {
  const T = TYPES[type];
  const st = T.stages[idx];
  return (player, raw, ctx) => {
    const b = player.building;
    if (!b || b.type !== type) {
      if (b && b.type !== type) {
        // 手上在建的是别的设施（如工序名"验收"被多类共用）→ 标记 __notMine，
        // 让 world 主循环继续找匹配的处理器，避免"抢答"报错。
        return { ok: false, __notMine: true, error: '眼下的活不是这一样——先把手上的做完，或「停建陷阱」。' };
      }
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
  if (!b) return { ok: false, error: '你还没定下要建什么——先选好址、起了头再说。' };
  b.auto = true;
  const what = (TYPES[b.type] && TYPES[b.type].label) || '工程';
  return {
    ok: true, title: '【托管】',
    lines: [`你定了定神，把手上这道工序接着往下做——接下来照着工序一道接一道，直到${what}成了才停。`]
  };
}

// 停建
// 【QQ-6 语义订正】从前这里直接 `player.building = null` —— 位置、进度、累计失败一次抹平，
//   而坑址本来就存在这个对象里。文案却说"先晾着，也不接着干了"：说了留，实际丢了，
//   而且**玩家没有任何一条路能回去**（重发选址＝在原址重开一道，进度归零）。
//   现在：**第一次 = 歇手**（工地留在原处，`paused` 一翻，回头敲工序名就能续）；
//         **再发一次 = 填平**（真作废，另择址重起）。两条出口都在，不再有死胡同。
function stopHandler(player, raw, ctx) {
  const b = player.building;
  if (!b) return { ok: false, error: '你这会儿没在建东西。' };
  const T = TYPES[b.type];
  const what = (T && T.label) || '工程';
  if (b.paused) { // 第二次：填平作废
    player.building = null;
    return {
      ok: true, title: '【填平】', lines: [
        `你弯下腰，把这处${what}重新填了、踩实，抹去脚印——它算废了，土还是那片土。`
      ]
    };
  }
  b.paused = true;      // ★ 不再删状态
  b.pausedAt = Date.now();
  b.auto = false;       // 歇手即退出托管：回来得自己发一道工序的指令
  // —— P1 半成品状态机：按"是否靠存储"分两类歇手 ——
  const effort = siteInvestedEffort(b, T);
  b.investedEffort = effort;
  b.siteValue = 1;                 // 刚歇手：料子齐整
  b.lastDecayAt = Date.now();
  const stored = nearStorage(b.siteX, b.siteY, ctx);
  b.siteState = stored ? 'stored' : 'deteriorating';
  const stage = T && T.stages[b.stageIndex];
  const lines = [
    `你停下手里的活，把工具往土边一放。这处${what}还留在原地——没挪，也没塌。`,
    `回到那片坡地，敲「${stage ? stage.name : '接着干'}」就能接着干。`
  ];
  if (stored) {
    // 靠存储：封存保值，回来原样能接
    lines.push('（这处靠着洞口收着，料子不散，回来原样能接。）');
  } else {
    // 野地无存储：开始风化，搁久了可能弃
    lines.push('（这处孤零零撇在野地，日头雨水一泡，料子会慢慢松——能挪到洞边或堆料点旁最好；搁久了，原始人可能就把它弃了。）');
  }
  lines.push('（再敲一次「停建陷阱」＝把这处填平作废，另择址重起。）');
  return { ok: true, title: '【停建】', lines };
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
    // 【QQ-6】歇手中的工地：一拍都不走 —— 不耗疲劳、不计时、不推进下标。
    //   从前「停建」把 building 抹了所以这条不可能遇到；现在它留着，漏了这行就会
    //   "人歇着、坑自己挖完了"，等于替玩家把跨日工时跑掉了。
    if (b.paused) continue;
    // 【S4 §3.7】"线下托管需许可"：离线角色手上未解锁的工程不推进。
    //   正常路径在 leaveWorld 就中止了（`player.building = null`）；这里兜的是"没走 leaveWorld 就变离线"的边角路径。
    if (!p.online && !permit.hasPermit(p, permit.constructionKeyOf(b.type))) continue;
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
    const durMs = durOf(b, st); // M2：新工序读开工时定的 actualDurationMs；老存档退回旧时长
    // 长工序内部里程碑（表土/深壁/T沟…）
    if (st.milestones) {
      const prog = elapsed / durMs;
      while (b.mileIdx < st.milestones.length && prog >= st.milestones[b.mileIdx].at) {
        const m = st.milestones[b.mileIdx];
        out.push({ player: p, title: `【${st.name}】`, lines: linesFor(p, m.member, m.scout), cls: b.type });
        b.mileIdx += 1;
      }
    }
    if (elapsed < durMs) continue;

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
      // 塌/误触：原地重做一道，重开计时（重新清点搭手人数；不再重复播报搭手叙事）
      b.stageStartedAt = now;
      b.startedAtStage = b.stageIndex;
      b.mileIdx = 0;
      beginStageTiming(p, T, st, lines, false);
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

// 半成品状态机：独立风化 / 封存 / 遗弃 pass（对**所有**玩家生效，含离线）
//   ★ 必须独立于 tickConstruction：tickConstruction 在开头把 `b.paused` 整段跳过
//     （construction.js tickConstruction 的 `if (b.paused) continue;`），而半成品恰好活在
//     paused 态。若把风化塞进 tickConstruction，离线 / 歇手的工地永远跑不到——
//     语义上也对：你离开三天回来，半截坑本来就该塌。
//   逻辑：stored→残值不动；deteriorating→按真实时间掉残值（投资越深掉越慢）；
//         value ≤ ABANDON_VALUE→abandoned（料子散了，原始人弃之；续接被拦，只能填平重来）。
//   注意：本函数**不依赖 p.online**——离线玩家也按真实时钟结算，这正是"跨日工时"语义。
//   ctx 提供 shelters/resources（nearStorage 判洞用），结构同 world 指令派发的 ctx。
function tickSiteDecay(players, ctx, now = Date.now()) {
  const out = [];
  const n = typeof now === 'number' ? now : Date.now();
  const cx = ctx || {};
  for (const p of players) {
    const b = p.building;
    if (!b || !b.paused) continue;     // 只在歇手的半成品上跑
    const T = TYPES[b.type];
    if (!T) continue;
    // 老存档兼容：没记过 siteState 就按位置补判一次（近存储＝stored，否则 deteriorating）
    if (!b.siteState) {
      b.siteState = nearStorage(b.siteX, b.siteY, cx) ? 'stored' : 'deteriorating';
      b.lastDecayAt = b.pausedAt || n;
      b.siteValue = 1;
      b.investedEffort = siteInvestedEffort(b, T);
    }
    if (b.siteState === 'stored' || b.siteState === 'abandoned') {
      b.lastDecayAt = n;               // 封存 / 已弃：状态不再变
      continue;
    }
    // deteriorating：按真实流逝时间掉残值
    const last = (typeof b.lastDecayAt === 'number') ? b.lastDecayAt : n;
    const dtDays = (n - last) / 86400000;
    if (dtDays <= 0) { b.lastDecayAt = n; continue; }
    const effort = (typeof b.investedEffort === 'number') ? b.investedEffort : siteInvestedEffort(b, T);
    const decayPerDay = 1 / (SITE_DECAY_DAYS * (1 + 3 * effort)); // 越深越慢（×4 起步）
    b.siteValue = Math.max(0, (typeof b.siteValue === 'number' ? b.siteValue : 1) - decayPerDay * dtDays);
    b.lastDecayAt = n;
    if (b.siteValue <= ABANDON_VALUE) {
      b.siteState = 'abandoned';
      if (p.online) out.push({
        player: p, title: '【遗弃】', lines: [
          `你撂下的那处${T.label || '工程'}在野地里风吹日晒太久，料子散了、土棱塌了——原始人看它不值当续，早把它弃了。要重来就「停建陷阱」填平另起。`
        ]
      });
    }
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

// ---------------------------------------------------------------------------
// 投放滚石：找到坡边最近的已备妥滚石（共享世界实体、无归属），触发释放。
// P2-1（docs/07 R2 方案A）：不再查建造者私有 mark——任何在场玩家都能拉绳。
// P2-4（决策2）：三级安全警告——一拉即放、不设锁；只叙事 + 提示在场者 + 示警落石路径上的人。
// 返回 { ok, error, released:{id,x,y,name,direction}, warnedPath }
// ---------------------------------------------------------------------------
// 惰性取 world 玩家列表（避免 construction↔world 加载环；运行时 world 已缓存，同 siteRules 模式）
let _worldRef = null;
function worldRef() { return _worldRef || (_worldRef = require('./world')); }
function nearbyPeople(x, y, range) {
  const w = worldRef();
  const players = (w.state && w.state.players) || new Map();
  const out = [];
  for (const p of players.values()) {
    if (!p || p.x == null || p.y == null) continue;
    if (explore.distancePx(x, y, p.x, p.y) <= range) out.push(p);
  }
  return out;
}
/**
 * M2：清点工地半径内**在线**搭手人数（含开工者本人）。
 * 只数物理在场的身体（与 smoke 熏房同一口径：不读队伍关系）；离线者不算。
 */
function countWorkersAt(x, y, range) {
  return nearbyPeople(x, y, range).filter(p => p.online !== false).length;
}
function releaseBoulder(player, ctx) {
  // 共享 traps 层为准：附近 30px 内的滚石（无归属，人人可拉）
  const boulders = traps.nearby(player.x, player.y, 30).filter(t => t.type === 'boulder');
  if (!boulders.length) return { ok: false, error: '这坡上没见着备好的滚石——先找道合适的坡「察坡备滚石」做一个，再回来拉绳。' };
  boulders.sort((a, b) => explore.distancePx(player.x, player.y, a.x, a.y) - explore.distancePx(player.x, player.y, b.x, b.y));
  const nearest = boulders[0];

  // —— P2-4 三级安全警告（不设锁，一拉即放；只叙事 + 提示在场者）——
  const bystanders = nearbyPeople(player.x, player.y, 60).filter(q => q.id !== player.id);
  // 落石路径上的人：大致在滚石下方/东侧（滚落方向 南向 / 南偏东 / 东向）
  const onPath = bystanders.filter(q => q.y > nearest.y + 4 || q.x > nearest.x + 4);
  const warnLines = [];
  if (bystanders.length) warnLines.push('坡边有人影晃动——不知是善意还是恶意，你且先看清了再拉。');
  else warnLines.push('四下一时无人，这一拉，是坡对坡的清净事。');
  if (onPath.length) warnLines.push('有人正站在滚落方向的下方——你扬声大喊「躲开——！」。');

  // —— H8 物理对应：真实坡度（layers 真值）→ 坡面能量积分 → 末速/动能/动量 ——
  //    惊扰强度由物理量决定（动能越大越响越震），不再硬编码
  // —— H10 离散度查表优先：slopeDeg 离散到最近 0.5° 直接查表给预估值；表外（异常坡）实时算并补表 ——
  const slopeDeg = siteRules.slopeAt(nearest.x, nearest.y);
  const boulderHit = lut.lookup('boulder_roll', { slopeDeg });
  const roll = boulderHit && boulderHit.motion
    ? { motion: true, vFinal: boulderHit.vFinal, ke: boulderHit.ke, momentum: boulderHit.momentum, tRoll: boulderHit.tRoll, pathLenM: boulderHit.pathLenM }
    : { motion: false, ke: 0, pathLenM: physics.BOULDER_RUN_LEN_M };
  const scareStrength = (boulderHit && boulderHit.motion) ? boulderHit.scareStrength : 0.4;

  // 释放：滚石离位，共享物理层注销（不再属于任何人的私有 mark）
  traps.removeTrap(nearest.id);
  const direction = nearest.y < 248 ? '南向' : (nearest.y < 330 ? '南偏东' : '东向');
  const released = {
    id: nearest.id,
    x: nearest.x,
    y: nearest.y,
    name: nearest.name,
    direction
  };
  const physicsReport = roll.motion
    ? [
        '坡面倾角约 ' + quant.cnNum(Math.round(slopeDeg)) + ' 度，滚程约 ' + quant.cnNum(Math.round(roll.pathLenM / 3.333)) + ' 丈',
        '落底之势' + quant.scaleWord(roll.ke / 3e5, ['刚够爬出坑沿', '能撼动灌木', '撞得树身发颤', '势如奔雷', '山崩地裂'])
      ]
    : ['坡面太缓，石头滚不了几步就停住——这坡白备了。'];
  // —— H9 撞击伤害：路径上有人 → 动能分摊伤害（动量冲量 → 伤害档；叙事不给数）——
  let hitLines = [];
  if (roll.motion && onPath.length) {
    const dmg = (boulderHit && boulderHit.hitDamage) ? boulderHit.hitDamage : physics.personHitDamage(roll.ke);
    const wRef = worldRef();
    for (const q of onPath) {
      if (q.life) {
        q.life.health = Math.max(0, (q.life.health || 100) - dmg);
        try { if (wRef && wRef.savePlayer) wRef.savePlayer(q); } catch (e) {}
      }
    }
    hitLines.push(
      '滚石轰隆隆碾下坡——' + onPath.map(q => q.name).join('、') + '躲闪不及，被撞得' +
      (dmg >= 20 ? '飞了出去，趴在地上半晌起不来。' : '趔趄倒地，皮肉擦出道道血痕。')
    );
  }
  return {
    ok: true,
    released,
    warnedPath: !!onPath.length,
    physics: { ...roll, slopeDeg, scareStrength }, // 供 worldCraftQuery 惊扰强度换算
    member: [
      '你攥住触发绳，深吸一口气——猛地一拉！木楔子「咔」地一声脱了槽，支台塌了，那块大石头轰隆隆地顺着坡滚下去，越滚越快，地面都跟着发颤。',
      ...warnLines,
      ...hitLines
    ].join('\n'),
    scout: [
      '【滚石释放】',
      '触发：抽楔成功，支台倾塌，巨石失稳',
      `滚落方向：${direction}，初速近乎为零，加速度沿坡向`,
      ...physicsReport,
      ...hitLines.map(h => '> ' + h),
      `> 滚石已离位，冲向坡下。${onPath.length ? '（坡下有人，你已大喊示警；一拉即放不设锁——若真砸着人，是场祸。）' : ''}`
    ]
  };
}

module.exports = { COMMANDS, tickConstruction, tickSiteDecay, applyConstructionEvent, TYPES, releaseBoulder, hostBuilding: hostHandler,
  WORK_AMOUNT, workHoursFor, durOf, nearStorage, siteInvestedEffort };
