'use strict';
// worldTick.js —— 世界主循环 tickDecay（自然死亡落尸 + 尸体/粮仓按真实时间与气温衰败 + 神经中间件）
//   （自 world.js 第 5538-5815 行整段搬出；world.js 切分 · **第 8 刀**，2026-09-24）
//
// 【为什么切得动】tickDecay 在 world.js 内**只有一个引用**：导出表
//   （真正的调用方是 index.js 的调度器，走 world.tickDecay）⇒ 搬走不牵动 world.js 内部任何逻辑。
//   它是**单个函数 277 行**——world.js 的胖有一部分是这种长函数，不是函数多。
//
// 【它是热路径】每 60 秒由 tickDispatcher 调一次：
//   · 自然死亡落尸（fauna.drainNaturalDeaths → carcass.spawn）
//   · 尸体 / 粮仓按真实时间 + 气温衰败（carcass.decay / larder.decay）
//   · 火塘与熏制推进（smoke.tick，只数物理在场人数——铁律 5：不读队伍关系）
//   · 神经中间件 neuron.tick（含 L1/L2 换季信号、坏食信号、营地防御信号的喂线）
//   里面到处 try/catch 是**故意的**：任一支线炸了不能拖垮整个 tick。别为了好看把它们合并掉。
//
// 【依赖注入】本模块**不 require world**（会成环）。
//   life / explore / fauna / defense / ecology / carcass / larder / smoke / neuron / CONFIG /
//   tutorial / skills 都是叶子模块（均不 require world），直接 require；
//   其余 7 件由 world.js 注入，全部声明在注入点之前：
//   state(638) / seasonalShiftAt(1481 fn) / spoilOpts(2747 fn) / foodRotRaw(2763 fn)
//   countSpoiledFood(2790 fn) / clearSpoiledFood(2808 fn) / storeAt(3798 fn)。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const CONFIG = require('./config');
const life = require('./life');
const explore = require('./explore');
const fauna = require('./fauna');
const defense = require('./defense');
const ecology = require('./ecology');
const carcass = require('./carcass');
const larder = require('./larder');
const smoke = require('./smoke');
const neuron = require('./neuron');
const naming = require('./naming');     // 命名系统：name_observer 信号喂线
const tutorial = require('./tutorial');
const skills = require('./skills');
const seasonNarrative = require('./seasonNarrative');   // 换季/生态事件叙事文案（铁律 1 零裸数）
const huntBattle = require('./huntBattle');           // A3：猛犸狩猎 ↔ A1 战役运行时 适配层（内部调 battleRuntime.tick）
const knowledge = require('./knowledge');             // C1/C2：统一知识层（惰性 settle 传播到期；本模块不裸起定时器）

// chronicle 依赖 ai.js，ai 不可用时静默降级（与 fauna.js 同一套惰性 require 写法）
let chronicle = null;
try { chronicle = require('./chronicle'); } catch (e) { /* 可选依赖 */ }

// behavior-consensus（L3 统计共识引擎，B2 并行实现）：L2 试点把群体粟作关注度作为
// seed_curious 的 FIRST_SEED_TRY raw.consensusBotany 调制项。模块尚未落地时静默降级为 0。
let consensus = null;
try { consensus = require('./behavior-consensus'); } catch (e) { /* 可选依赖（B2 并行中） */ }

// ============ 季节更替入史（Level D-1 · type:'season'）============
// 真实季节口径：fauna.seasonOf(nowMs) 按公历月返回 spring/summer/autumn/winter。
// 只在"从一个季节变到另一个"的那一瞬间记一次——首 tick 只锚定基线不记账；
// 同一季节内反复 tick 不重复刷屏（编年史是"大事"，不是日志流）。
// 文案铁律 1：零阿拉伯数字，用汉字/量感词。
const SEASON_TEXTS = {
  'winter->spring': '冰河解冻，风里带了湿意，原上的草一点点绿回来。',
  'spring->summer': '日头毒起来，草长得疯，兽群往北边的水洼去了。',
  'summer->autumn': '风里转凉，草尖发黄，野果落了一地——该往洞里储冬食了。',
  'autumn->winter': '头一场雪压下来，部落转入洞中，火塘夜夜不熄。',
};
let lastSeason = null;   // 闭包内记忆：上一个记账时的季节；null=尚未锚定

/**
 * @param {object} deps  { state, seasonalShiftAt, spoilOpts, foodRotRaw,
 *                         countSpoiledFood, clearSpoiledFood, storeAt, hostingPolicyFor }
 */
module.exports = function createWorldTick(deps) {
  const { state, seasonalShiftAt, spoilOpts, foodRotRaw,
          countSpoiledFood, clearSpoiledFood, storeAt, hostingPolicyFor,
          tryBuryNearbyCarcass, tryForageNearby } = deps;

/** 主循环：自然死亡落尸 + 尸体与粮仓按真实时间 + 气温衰败；返回可广播的事件 */
function tickDecay(now = Date.now()) {
  const events = [];
  const nowMs = typeof now === 'number' ? now : Date.now();
  // —— 季节更替入史：只在换季瞬间记一次（首 tick 锚定基线不记账）——
  try {
    const s = fauna.seasonOf(nowMs);
    if (lastSeason === null) {
      lastSeason = s;   // 进程启动后第一轮：锚定当下季节，不向史册要"上一季"
    } else if (s !== lastSeason) {
      const prev = lastSeason;
      const transition = prev + '->' + s;
      const text = SEASON_TEXTS[transition];
      lastSeason = s;
      if (text && chronicle && typeof chronicle.recordWorldEvent === 'function') {
        chronicle.recordWorldEvent({ type: 'season', text, ts: nowMs });
      }
      // —— 换季 notice：从叙事模板库按 SEASONAL_SHIFT 强度档挑一条，全局广播 ——
      // 【节流】本分支只在季节真正跳变的那一轮跑一次（lastSeason 已推进），
      //   同季节内反复 tick 不重发；进程重启首 tick 锚定基线也不补发。
      try {
        const shiftRatio = typeof seasonalShiftAt === 'function' ? seasonalShiftAt(240, nowMs) : 0;
        const noticeText = seasonNarrative.pickSeasonText(transition, shiftRatio);
        if (noticeText) {
          events.push({
            kind: 'season_notice',
            level: 'info',
            notice: noticeText,
            global: true,
            transition,
            ts: nowMs,
          });
        }
      } catch (e2) { console.warn('[worldTick] 换季叙事推送失败：', e2.message); }
    }
  } catch (e) { console.warn('[worldTick] 换季入史失败：', e.message); }
  // 自然死亡（老象寿终）→ 落成尸体，供"拾荒"
  try {
    for (const d of fauna.drainNaturalDeaths()) {
      carcass.spawn({ kind: d.kind, x: d.x, y: d.y, desc: d.desc, herdId: d.herdId, source: 'natural' });
    }
  } catch (e) {}
  try { for (const e of carcass.decay(now)) events.push(e); } catch (e) {}
  try { for (const e of larder.decay(now)) events.push(e); } catch (e) {}
  // 火与熏制：火塘按真实时间烧柴；熏沟/熏房按【物理在场人数】推进。
  // 只数"人在圈里"——不读队伍关系、不需要组队面板（铁律 5）。
  try {
    const countNear = (x, y, r) => {
      const r2 = r * r, out = [];
      for (const p of state.players.values()) {
        if (!p.online || (p.life && p.life.dead)) continue;
        if ((p.x - x) ** 2 + (p.y - y) ** 2 <= r2) out.push({ id: p.id, name: p.name });
      }
      return out;
    };
    // —— L1：推进籽与芽（掉落的籽到期发芽 / 无人照料的芽枯死）——
    if (ecology && typeof ecology.tickSprouts === 'function') ecology.tickSprouts(nowMs);
    // —— P1：推进驯化/广谱化进度（eraGate:2 才累积；stage1 恒 0）——
    if (ecology && typeof ecology.tickDomestication === 'function') ecology.tickDomestication(nowMs);
    for (const e of smoke.tick(nowMs, { countNear })) {
      const nt = smoke.noticeFor(e);
      if (nt) events.push({ ...e, notice: nt });
    }
    // —— 神经中间件：推进神经元 + 触发约束外壳（P0 接入：篝火守卫）
    try {
      // 构造依赖（约束外壳需要）
      const deps = {
        smoke,
        // 约束外壳需要：玩家集合（state）+ 坏食清理的两个函数（food_rot_guard 的托管自动处理动作）
        // + C2 托管自动掩埋 / C3 托管自动转采（dryRun 先问能不能做，再决定文案）
        world: { state, storeAt, spoilOpts, countSpoiledFood, clearSpoiledFood,
                 tryBuryNearbyCarcass, tryForageNearby },
        defense,         // 【v0.7 P2 新增】给 camp_defense handler 用
        fauna,            // 【P2】给 ensureHerdNeurons 喂兽群清单（B1/B2/B3 冬眠神经元按物种注册）
        // ★ 托管策略的**唯一权威判据**：按人算（含 steward 阶梯），由 world.js 注入。
        //   ⛔ 别拿 CONFIG.config.hosting.policy 直接喂——那是全局标量，会绕过阶梯
        //   （"引导完成却没学会托付族里"的人本该 harsh，却被当成有人代劳）。
        hostingPolicyFor,
        // 兼容旧 ctx（手搓 ctx 的验证器仍在用）：仅当 hostingPolicyFor 缺失时兜底。
        // ⛔ 新代码一律走 hostingPolicyFor(player)，不要读这个标量。
        hostingPolicy: CONFIG.config.hosting.policy,
      };

      // G1 仲裁层世界场景信号（v0.7）——给 arbiter.prioritize 用
      deps.worldSignals = {
        night: explore.isNight(),
        herdNear: (fauna.state && fauna.state.herds || []).some(h => h && h.x != null),
        hasFire: smoke.fires().length > 0,
        seasonWinter: life.seasonOf(nowMs) === 'winter',
        larderEmpty: !larder || Object.values(larder.state?.stores || {}).every(s => !s || s.count <= 0),
      };

      // —— P1 Level A/B: 猛犸灭绝感知信号（给 hunter_pressure 全局 dendrite 用）——
      // 计算全局猛犸种群密度、不可恢复状态
      let mammothPopDensity = 1, anyIrrecoverable = false, climateImpact = 0;
      if (fauna.state && fauna.state.herds) {
        let totalMammoth = 0, totalCapacity = 0;
        for (const h of fauna.state.herds) {
          if (h.status === 'gone') continue;
          totalMammoth += h.count || 0;
          // Level B-1 已改 effectiveCapacity 动态化，fallback 到固定 12
          totalCapacity += (typeof fauna.effectiveCapacity === 'function'
            ? fauna.effectiveCapacity('mammoth', nowMs)
            : (h.capacity || 12));
          if (h.irrecoverable) anyIrrecoverable = true;
        }
        mammothPopDensity = totalCapacity > 0 ? totalMammoth / totalCapacity : 1;
        mammothPopDensity = Math.max(0, Math.min(1, mammothPopDensity));
      }
      // 栖息地收缩：grasslandRatio 来自 ecology（Level B-1），fallback 1.0（无收缩）
      if (ecology && typeof ecology.grasslandRatio === 'function') {
        climateImpact = 1 - ecology.grasslandRatio(nowMs);
      }
      // —— P1：大型食草总密度比（A3 ecosystem_cascade 的 LARGE_PREY_SCARCITY 原始值）——
      //   raw = 大型食草物种总数量 / 总 K；normalize 内部做 (1-ratio)*100。
      //   大型食草 = mammoth / rhino / wild_horse / wild_ass / aurochs。
      const LARGE_PREY_SPECIES = new Set(['mammoth', 'rhino', 'wild_horse', 'wild_ass', 'aurochs']);
      const SMALL_PREY_SPECIES = new Set(['deer', 'antelope']);
      let largePreyRatio = 1, smallPreyAvail = 0.5;
      if (fauna.state && fauna.state.herds) {
        let lCount = 0, lCap = 0, sCount = 0, sCap = 0;
        for (const h of fauna.state.herds) {
          if (!h || h.status === 'gone') continue;
          const kind = h.species || h.kind;
          if (LARGE_PREY_SPECIES.has(kind)) {
            lCount += h.count || 0;
            lCap += h.capacity || (typeof fauna.effectiveCapacity === 'function'
              ? fauna.effectiveCapacity(kind, nowMs) : 12);
          } else if (SMALL_PREY_SPECIES.has(kind)) {
            sCount += h.count || 0;
            sCap += h.capacity || 8;
          }
        }
        largePreyRatio = lCap > 0 ? Math.max(0, Math.min(1, lCount / lCap)) : 1;
        // 小型兽密度 + 浆果资源 → SMALL_PREY_AVAIL 基准值
        const smallDensity = sCap > 0 ? sCount / sCap : 0.5;
        let berryCount = 0;
        for (const r of state.resources) {
          if (r && r.subtype === 'berry' && (r.stock || 0) > 0) berryCount++;
        }
        const berryMod = Math.min(1, berryCount / 8);  // 8 丛以上浆果 = 满值
        smallPreyAvail = Math.max(0, Math.min(1, smallDensity * 0.6 + berryMod * 0.4));
      }
      deps.globalSignals = {
        mammothPopDensity,           // [0,1] 越低越危险
        anyIrrecoverable,            // bool
        climateImpact,               // [0,1] 越高收缩越多
        // Level C: humanImpact 喂给 hunter_pressure neuron 的 HUMAN_IMPACT dendrite。
        // 【必须走 recentHuntingPressure】pressure.human 是只增不减的**累计量**——
        //   拿它当"当前狩猎强度"会让这个 dendrite 一旦升高就永不回落，
        //   与 D1（灭绝速度由当前强度决定）/ D2（停猎可恢复）冲突。
        //   recentHuntingPressure 按 extinction.lv.halfLifeDays 衰减；饱和值同样读 config。
        humanImpact: fauna.state && typeof fauna.recentHuntingPressure === 'function'
          ? Math.min(1, fauna.recentHuntingPressure(nowMs) / (CONFIG.config.extinction.lv.saturation || 120))
          : 0,
        // L1/L2 完备化（2026-09-22）：**当前**狩猎强度（衰减量，停猎会回落）
        populationPressure: fauna.state && typeof fauna.recentHuntingPressure === 'function'
          ? Math.min(1, fauna.recentHuntingPressure(nowMs) / (CONFIG.config.extinction.lv.saturation || 120))
          : 0,
        // 换季突变强度：全图用中部纬度代表（玩家级信号另外按本人坐标算一遍）
        seasonalShift: seasonalShiftAt(240, nowMs),
        // P1：大型食草总密度比（A3 LARGE_PREY_SCARCITY 原始值，[0,1]）
        largePreyRatio,
        // P1：小型动物+植物可用度（A3 SMALL_PREY_AVAIL 原始值，[0,1]）
        smallPreyAvail,
        // P1：驯化进度（[0,1]，eraGate:2 之前恒 0；C6 domestication_drift 用）
        domesticationProgress: (ecology && typeof ecology.getDomesticationProgress === 'function')
          ? ecology.getDomesticationProgress() : 0,
      };

      // —— 中段弧（盯上猛犸/围猎/落坑）C2 派生信号：从 fauna/ecology/carcass 实时算（2026-09-26 QQ 弧中段补全）——
      // 纪律：① 全部经 dendrite.normalize 翻成 [0,100]，feeder 只报原始事实、不写口径；
      //       ② 任一派生炸一律降级 0，绝不阻塞 tick；③ 派生只解决「有没有信号」，权重/门控维持 schemes 现状。
      const PREDATOR_KINDS = ['wolf', 'hyena', 'lynx', 'cave_bear'];   // 文档 44 §4.5：狼/鬣狗/猞猁/洞熊
      const c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
      const allHerds = () => (fauna.state && fauna.state.herds) || [];
      const isPreyHerd = (h) => {
        const c = fauna.GENERATION_CARDS && fauna.GENERATION_CARDS[h.kind];
        return !!c && c.danger !== '🔴';                 // 红牌（狼/鬣狗/洞熊）视为掠食者，不算猎物
      };
      // 兽群健康度 [0,1]：未断层 + 育龄母兽占比 + 近期有崽（透明复合，口径收敛在 dendrite，feeder 只给事实）
      const herdFitnessOf = (h, now) => {
        if (!h || h.count <= 0) return 0;
        const breeders = (typeof fauna.breedersOf === 'function') ? fauna.breedersOf(h) : 0;
        const breederRatio = breeders / Math.max(1, h.count);
        const notBroken = (typeof fauna.structureBroken === 'function' && fauna.structureBroken(h)) ? 0 : 1;
        const hasCalves = (typeof fauna.herdHasCalves === 'function') ? (fauna.herdHasCalves(h, now) ? 1 : 0) : 0;
        return c01(0.5 * notBroken + 0.3 * c01(breederRatio * 2) + 0.2 * hasCalves);
      };
      // 当前出生率 [0,1]：距上次产崽越近越高，若当前有崽抬到强档（透明代理）
      const herdBirthRateOf = (h, now) => {
        if (!h || h.count <= 0 || !h.lastBirthAt) return 0;
        const daysSince = (now - h.lastBirthAt) / 86400000;
        if (!(daysSince >= 0)) return 0;
        const recency = c01(1 - daysSince / 365);
        const hasCalves = (typeof fauna.herdHasCalves === 'function') ? (fauna.herdHasCalves(h, now) ? 1 : 0) : 0;
        return c01(Math.max(recency * 0.85, hasCalves * 0.6));
      };
      // 猎物密度比 [0,1]：食草可猎种 count/capacity 之和；缺省满密度（不制造虚假紧张）
      const preyDensityRatio = () => {
        let cnt = 0, cap = 0;
        for (const h of allHerds()) {
          if (!h || h.status === 'gone' || !isPreyHerd(h)) continue;
          cnt += h.count || 0;
          cap += (h.capacity || (typeof fauna.effectiveCapacity === 'function' ? fauna.effectiveCapacity(h.kind) : 1) || 1);
        }
        if (cap <= 0) return 1;
        return c01(cnt / cap);
      };
      // 指定坐标 rangePx 内的「暴露」尸体（已烂透/剔光的不算）
      const exposedCarcassesNear = (x, y, rangePx) => {
        const all = (carcass.list && carcass.list()) || [];
        return all.filter((cc) => {
          if (!cc || (cc.remaining <= 0 && cc.rotten)) return false;
          if (typeof x === 'number') {
            const dx = cc.x - x, dy = cc.y - y;
            if (dx * dx + dy * dy > rangePx * rangePx) return false;
          }
          return true;
        });
      };
      // 暴露尸体聚合 → {count, freshness}（freshness = 平均 剩余/总量）
      const aggrExposed = (list) => {
        if (!list.length) return { count: 0, freshness: 0 };
        let fr = 0;
        for (const cc of list) fr += c01((cc.remaining || 0) / (cc.totalPortions || 1));
        return { count: list.length, freshness: fr / list.length };
      };
      // 本群 500px 内掠食者威胁度 [0,1]：距离×数量
      const predatorThreatNear = (h) => {
        if (!h || typeof h.x !== 'number') return 0;
        let threat = 0;
        for (const ph of allHerds()) {
          if (!ph || typeof ph.x !== 'number' || ph.status === 'gone') continue;
          if (!PREDATOR_KINDS.includes(ph.kind)) continue;
          const d = Math.hypot(ph.x - h.x, ph.y - h.y);
          const R = 500;
          if (d < R) threat += (1 - d / R) * Math.min(3, ph.count || 1) * 0.34;
        }
        return c01(threat);
      };
      const nearestHerd = (x, y) => {
        let best = null, bd = Infinity;
        for (const h of allHerds()) {
          if (!h || typeof h.x !== 'number' || h.status === 'gone') continue;
          const d = Math.hypot(h.x - x, h.y - y);
          if (d < bd) { bd = d; best = h; }
        }
        return best;
      };
      const globalHerdFitness = (now) => {
        const hs = allHerds().filter(h => h && h.status !== 'gone');
        if (!hs.length) return 0;
        return c01(hs.reduce((s, h) => s + herdFitnessOf(h, now), 0) / hs.length);
      };
      const globalBirthRate = (now) => {
        const hs = allHerds().filter(h => h && h.status !== 'gone');
        if (!hs.length) return 0;
        return c01(hs.reduce((s, h) => s + herdBirthRateOf(h, now), 0) / hs.length);
      };

      // getGlobalSignals：喂给全局神经元（hunter_pressure + 生态库 A/B/C1/D1 族）的 dendrite 原始值
      deps.getGlobalSignals = () => {
        const sig = {
          [neuron.DENDRITES.MAMMOTH_DENSITY]: deps.globalSignals.mammothPopDensity,
          [neuron.DENDRITES.HUMAN_IMPACT]:    deps.globalSignals.humanImpact,
          [neuron.DENDRITES.CLIMATE_IMPACT]:  deps.globalSignals.climateImpact,
          [neuron.DENDRITES.IRRECOVERABLE]:   deps.globalSignals.anyIrrecoverable,
          [neuron.DENDRITES.POPULATION_PRESSURE]: deps.globalSignals.populationPressure,
          [neuron.DENDRITES.SEASONAL_SHIFT]:     deps.globalSignals.seasonalShift,
          // P1 A3 ecosystem_cascade 输入
          [neuron.DENDRITES.LARGE_PREY_SCARCITY]: deps.globalSignals.largePreyRatio,
          [neuron.DENDRITES.SMALL_PREY_AVAIL]:    deps.globalSignals.smallPreyAvail,
          // P2 B3 hibernation_seek（洞熊专属，注册层已按 species=cave_bear 过滤）：
          //   HIBERNATION_WINDOW = 当前月（11-2 月 → 门开）；TEMP_ENV = 中部纬度摄氏气温（越冷越想蛰，负权）；
          //   FATIGUE = 熊入秋觅食的疲劳基准（常数，无玩家体感）。其余神经元不读这三个键，喂了也被忽略。
          [neuron.DENDRITES.HIBERNATION_WINDOW]: new Date(nowMs).getMonth() + 1,
          [neuron.DENDRITES.TEMP_ENV]:           life.ambientTempC(nowMs, 744),
          [neuron.DENDRITES.FATIGUE]:            30,
        };
        // D1 ecology_consensus 的 GROUP_ECOLOGY_CONSENSUS：L3 群体生态知识查阅共识（0-100）。
        //   来源 = behavior-consensus.getConsensusSignals().consensusEcology（S3 埋点聚合：
        //   窗内做过 knowledge_seek_ecology 的去重玩家占比）。dendrite normalize 会再夹一次。
        //   【热路径容错】共识模块缺失/调用炸一律降级 0，绝不阻塞 tick（与 consensusBotany 同纪律）。
        if (consensus && typeof consensus.getConsensusSignals === 'function') {
          try {
            const season = (consensus._internals && typeof consensus._internals._seasonOf === 'function')
              ? consensus._internals._seasonOf(nowMs)
              : null;
            sig[neuron.DENDRITES.GROUP_ECOLOGY_CONSENSUS] =
              (consensus.getConsensusSignals(null, { season }) || {}).consensusEcology || 0;
          } catch (e) { /* 降级 0：群体尚未形成生态共识 */ }
        }
        // —— 中段弧（盯上猛犸/围猎/落坑）生态 kind 的错位信号补喂（2026-09-26 QQ 弧中段补全）——
        // 下列 key 已被对应 schemes 的 weights/gates 引用，但原先只存活在 getPlayerSignals /
        //   getHerdSignals 的少数分支，全局生态 kind 走本 feeder 时一律拿不到 ⇒ 中段 kind 整段静息。
        //   这里把"月份/窗口/温度走向"这类**零新状态**的信号补进全局 feeder：
        //   · SEASON_PHASE：月份连续化（春25/夏50/秋75/冬100），dendrite 内部归一化；
        //   · MIGRATION_WINDOW / BREED_WINDOW：config.ecosystem.windows 月份命中→100（dendrite 内部 inWindow）；
        //   · TEMP_TREND：未来 N 天气温走向（带符号 ℃，正=升温），与 getPlayerSignals 同源，normalize 翻成 变冷=100。
        //   ⚠️ 不在此派生需 fauna 实时状态的量（PREY_DENSITY/HERD_FITNESS/BIRTH_RATE_CURRENT/
        //     SCAVENGER_ATTRACT/CORPSE_EXPOSED/PREDATOR_NEAR）——那批见 docs/44 中段神经元接线分类总览。
        const month = new Date(nowMs).getMonth() + 1;
        const winOf = (name) =>
          ((CONFIG.config.ecosystem && CONFIG.config.ecosystem.windows && CONFIG.config.ecosystem.windows[name] &&
            CONFIG.config.ecosystem.windows[name].months) || []).includes(month) ? 100 : 0;
        sig[neuron.DENDRITES.SEASON_PHASE] = month;
        sig[neuron.DENDRITES.MIGRATION_WINDOW] = winOf('migration');
        sig[neuron.DENDRITES.BREED_WINDOW] = winOf('breed');
        // NIGHT：全局生态 kind（scavenger_attracted「腐食驻留」夜行调制项）也走本 feeder，
        //   原先只在 getCampSignals / getPlayerSignals 里喂，global 分支拿不到 ⇒ 白天夜里一个样。
        sig[neuron.DENDRITES.NIGHT] = isNightNow ? 100 : 0;
        try {
          const cli = CONFIG.config.climate || {};
          const lookDays = cli.seasonalLookaheadDays || 30;
          const tNow = life.ambientTempC(nowMs, 744);
          const tLater = life.ambientTempC(nowMs + lookDays * 24 * 3600 * 1000, 744);
          sig[neuron.DENDRITES.TEMP_TREND] = tLater - tNow;
        } catch (e) { sig[neuron.DENDRITES.TEMP_TREND] = 0; }
        // —— 中段弧 C2 派生（2026-09-26）：全局生态 kind 缺喂的 5 个键 ——
        // raw 直接喂（标量 [0,1] / 对象 {count,freshness}），统一由 dendrite.normalize 翻成 [0,100]。
        sig[neuron.DENDRITES.PREY_DENSITY] = preyDensityRatio();
        sig[neuron.DENDRITES.HERD_FITNESS] = globalHerdFitness(nowMs);
        sig[neuron.DENDRITES.BIRTH_RATE_CURRENT] = globalBirthRate(nowMs);
        const __allCarc = (carcass.list && carcass.list()) || [];
        sig[neuron.DENDRITES.SCAVENGER_ATTRACT] = aggrExposed(__allCarc);   // 全图暴露尸体聚合（掠食/腐食侧）
        sig[neuron.DENDRITES.CORPSE_EXPOSED] = aggrExposed(__allCarc);      // 全图弃尸暴露度（global 口径）
        return sig;
      };
      // C3 · getHerdSignals：per-herd 信号 = 全局生态信号 + 本群知识（KNOWLEDGE_TRAP）。
      //   现有 B 族群神经元（繁殖/惊逃/冬眠）照拿全局信号（不回归）；新增 herd_trap_avoid
      //   读本群 knowledge.have(TRAP_LOCATION)——空数组 ⇒ normalize=0 ⇒ gate 关 ⇒ 永不 firing。
      //   【热路径容错】知识层缺失/查炸一律降级空数组（=不知道有坑），绝不阻塞 tick。
      deps.getHerdSignals = (herdId) => {
        const sig = deps.getGlobalSignals();
        // NIGHT：兽群级 kind（prey_flight_stress「掠食逼近惊逃」的调制项）原先只活在
        //   getCampSignals / getPlayerSignals，herd 分支拿不到 ⇒ 夜里也不慌。
        //   isNightNow 在本 tick 闭包内已就绪（getPlayerSignals 上方 const），调用时必然已初始化。
        sig[neuron.DENDRITES.NIGHT] = isNightNow ? 100 : 0;
        try {
          const known = knowledge.have({ kind: 'herd', id: String(herdId) },
            { kind: knowledge.KIND.TRAP_LOCATION });
          sig[neuron.DENDRITES.KNOWLEDGE_TRAP] = known || [];
        } catch (e) { sig[neuron.DENDRITES.KNOWLEDGE_TRAP] = []; }
        // —— 中段弧 C2 派生（2026-09-26）：本群附近掠食者威胁（prey_flight_stress 主驱动）——
        try {
          const h = allHerds().find(x => String(x.id) === String(herdId));
          sig[neuron.DENDRITES.PREDATOR_NEAR] = predatorThreatNear(h);
        } catch (e) { sig[neuron.DENDRITES.PREDATOR_NEAR] = 0; }
        return sig;
      };
      // getFireSignals：给每个火塘守卫神经元喂信号
      const getFireSignals = (fire) => {
        let hostedNear = null, minD = Infinity;
        const r2 = 60 * 60;
        for (const p of state.players.values()) {
          if (p.online) continue;
          if (p.life && p.life.dead) continue;
          const d2 = (p.x - fire.x) ** 2 + (p.y - fire.y) ** 2;
          if (d2 <= r2 && d2 < minD) { minD = d2; hostedNear = p; }
        }
        const perLog = CONFIG.config.smoke.fireSecPerWood || 3600;
        // 冷痛强度：火塘所在地的**摄氏**环境温度。
        // ⚠️ 此前 world.js 从未给火塘喂 tempGap ⇒ defaultFireSignals 的 opts.tempGap 落到 0，
        //   于是 fire_guard 里权重最大的正项（TEMP_GAP 0.5）在生产里一直空转 ——
        //   "天冷更该添柴"这条规则从来没生效过。
        const Dd = require('./neuron/dendrites');
        const fireTempC = life.ambientTempC(nowMs, fire.y);
        const result = neuron.defaultFireSignals(fire, {
          perLog,
          tempGap: Dd.normalize(Dd.DENDRITES.TEMP_GAP, fireTempC),
        });
        if (hostedNear) {
          result[require('./neuron/dendrites').DENDRITES.HOSTED] = 100;
          result[require('./neuron/dendrites').DENDRITES.FATIGUE] = Math.round(hostedNear.life.fatigue ?? 0);
        } else {
          result[require('./neuron/dendrites').DENDRITES.HOSTED] = 0;
        }
        return result;
      };
      // getPlayerSignals：给每个玩家照料神经元喂信号（查最近泉眼/野果/兽群）
      const isNightNow = explore.isNight();
      const getPlayerSignals = (playerId) => {
        const p = state.players.get(playerId);
        if (!p) return {};
        // 【血泪】此处**不要**声明名为 `life` 的局部变量 —— 它会遮蔽模块级的
        //   `const life = require('./life')`。`ambientTempC` 是 life **模块**的导出函数，
        //   不是 life 状态对象（p.life）的方法；写成 p.life.ambientTempC(...) 会抛 TypeError，
        //   并被 world.tickDecay 的 try/catch 吞掉 ⇒ **整个 neuron tick 每轮静默失败**
        //   （所有 neuron 全灭），而全部 verify 断言照样绿。2026-09-22 踩过，见 [2b] 回归。
        // 最近 spring / berry / herd 距离（用 state.resources + fauna.state.herds）
        let springDist = 1000, berryNear = false, herdNear = false;
        for (const r of state.resources) {
          if (!r || typeof r.x !== 'number') continue;
          const dx = r.x - p.x, dy = r.y - p.y, d2 = dx*dx + dy*dy;
          if (r.subtype === 'spring' || r.subtype === 'river') {
            const d = Math.sqrt(d2); if (d < springDist) springDist = d;
          }
          if (r.subtype === 'berry' && d2 <= 300*300) berryNear = true;
        }
        if (fauna.state && fauna.state.herds) {
          for (const h of fauna.state.herds) {
            if (!h || typeof h.x !== 'number') continue;
            const d2 = (h.x - p.x)**2 + (h.y - p.y)**2;
            if (d2 <= 500*500) { herdNear = true; break; }
          }
        }
        // 衣物保暖度：查 inventory 里 gear（cloak / leggings），取 quality 映射（fine=100/fair=70/rough=30）
        let clothesWarmth = 0;
        if (p.inventory && Array.isArray(p.inventory.items)) {
          for (const item of p.inventory.items) {
            if (!item || item.type !== 'gear') continue;
            const qm = item.quality === 'fine' ? 100 : item.quality === 'fair' ? 70 : 30;
            if (qm > clothesWarmth) clothesWarmth = qm;
          }
        }
        // 近火：用 smoke.nearby 查
        const warmR = CONFIG.config.smoke.fireWarmRadiusPx || 80;
        const fireNear = !!smoke.nearby(p.x, p.y, warmR, ['fire', 'house']);
        // 环境温度：**必须传摄氏度**（normalize(TEMP_ENV) 期望 [−30,40]）。
        // ⚠️ 曾误传 life.temperature —— 那是 life 体感尺度（0℃ ≈ 48、托管时被 life 设为 55），
        //   代进 (t+30)/70×100 后，"零下二十度"只算中等、"托管"直接算最热
        //   ⇒ "冷"永远进不来，player_warmth 的 TEMP_ENV 抑制项长期失真。
        // 注意 `life` 这里必须解析到**模块**（本函数不得有同名局部变量，见上方血泪注释）。
        const tempEnv = life.ambientTempC(nowMs, p.y);
        const sig = neuron.defaultPlayerSignals(p, {
          springDist, berryNear, herdNear, isNight: isNightNow, world: { state },
          clothesWarmth, fireNear, tempEnv,
        });
        // —— L1/L2 完备化（2026-09-22）：换季突变 + 近旁的芽（seed_curious 的输入）——
        const D = require('./neuron/dendrites').DENDRITES;
        sig[D.SEASONAL_SHIFT] = Math.round(seasonalShiftAt(p.y, nowMs) * 100);
        // D2 knowledge_seek_ecology 的 TEMP_TREND：未来 N 天气温走向（带符号 ℃，正=升温）。
        //   与 seasonalShiftAt 同源（life.ambientTempC），但**保留符号**——SEASONAL_SHIFT 取绝对值表
        //   "变多少"，TEMP_TREND 要"往哪边走"；normalize(TEMP_TREND) 再把它翻成 变冷=100/变暖=0。
        //   lookahead 天数读 config.climate（与 seasonalShiftAt 同口径）；算炸降级 0（季中平稳）。
        try {
          const cli = CONFIG.config.climate || {};
          const lookDays = cli.seasonalLookaheadDays || 30;
          const tNow = life.ambientTempC(nowMs, p.y);
          const tLater = life.ambientTempC(nowMs + lookDays * 24 * 3600 * 1000, p.y);
          sig[D.TEMP_TREND] = tLater - tNow;
        } catch (e) { sig[D.TEMP_TREND] = 0; }
        // 冷痛强度（fire_guard / player_warmth 的正驱动）：同一个摄氏环境温度再喂一份
        sig[D.TEMP_GAP] = require('./neuron/dendrites').normalize(D.TEMP_GAP, tempEnv);
        const nearSprouts = (ecology && typeof ecology.sproutsNear === 'function')
          ? ecology.sproutsNear(p.x, p.y,
              (CONFIG.config.seed && CONFIG.config.seed.noticeRadiusPx) || 120, nowMs)
          : [];
        let nearestDist = Infinity;
        for (const s of nearSprouts) {
          const d = Math.hypot(s.x - p.x, s.y - p.y);
          if (d < nearestDist) nearestDist = d;
        }
        // L2 试点（2026-09-25）：L3 群体共识信号 consensusBotany(0..100) 作为
        //   FIRST_SEED_TRY raw 的调制项——多数族人近来在看粟作/botany 知识 ⇒ 更想试试。
        //   【热路径容错铁律】共识模块缺失(B2 并行中)或调用炸了一律降级为 0，绝不阻塞 tick。
        //   季节口径优先复用 B2 的 _internals._seasonOf(nowMs)；拿不到就传 null（全季节共识）。
        let consensusBotany = 0;
        if (consensus && typeof consensus.getConsensusSignals === 'function') {
          try {
            const season = (consensus._internals && typeof consensus._internals._seasonOf === 'function')
              ? consensus._internals._seasonOf(nowMs)
              : null;
            consensusBotany = (consensus.getConsensusSignals(playerId, { season }) || {}).consensusBotany || 0;
          } catch (e) { consensusBotany = 0; }
        }
        // normalize 期望 { nearestDist, count, consensusBotany? }；没有芽就给 0（seed_curious 永不凭空 firing）
        sig[D.FIRST_SEED_TRY] = nearSprouts.length
          ? {
              nearestDist: Math.round(nearestDist),
              count: nearSprouts.length,
              berryNear: !!berryNear,
              seasonalShift: Math.round(seasonalShiftAt(p.y, nowMs) * 100),
              consensusBotany
            }
          : 0;
        // —— v0.7.21 坏食管理（food_rot_guard 的输入）——
        // FOOD_ROT：身边吃食的腐坏紧迫度（对象 → normalize 算 soonest/spoiled）。
        // FOOD_SAFETY：认不认得出吃食坏了（辨食技能）——作**前提条件**门控，不驱动。
        //   【铁律 8 第一类】看不出坏没坏的人，脑子里没有"这肉要坏了"这回事 ⇒ 不该起这个念头。
        sig[D.FOOD_ROT] = require('./neuron/dendrites').normalize(D.FOOD_ROT, foodRotRaw(p, nowMs));
        sig[D.FOOD_SAFETY] = skills.knowsFoodSafety(p) ? 100 : 0;
        // —— P1 C6 domestication_drift：驯化进度（全局生态值，[0,1]）——
        //   eraGate:2 之前 ecology.getDomesticationProgress() 恒返回 0 ⇒ stage1 dormant。
        sig[D.DOMESTICATION_PROGRESS] = (ecology && typeof ecology.getDomesticationProgress === 'function')
          ? ecology.getDomesticationProgress() : 0;
        // —— C4 selective_hunt_hint：近期是否猎杀过带崽母兽（bool → normalize 0/100）——
        //   ⛔ **不在这里重算**"那头是不是母兽"：判据在刺杀那一刻就定了（world.spearKillCmd
        //      写入 p.selectiveKillAt）。事后再算会因为群已散/幼崽已长大而把**已发生**的事抹掉，
        //      也会让"同一件事、早晚查一次结论不同"——这里只判"还在窗口内吗"。
        //   窗口天数读 config（运营可调）；算炸/老档无字段 ⇒ 0 ⇒ gate(≥1) 关 ⇒ 静息。
        try {
          const winDays = (CONFIG.config.ecosystem && CONFIG.config.ecosystem.selectiveHuntWindowDays) || 7;
          sig[D.SELECTIVE_HUNT_RISK] =
            (p.selectiveKillAt && (nowMs - p.selectiveKillAt) < winDays * 86400000) ? 1 : 0;
        } catch (e) { sig[D.SELECTIVE_HUNT_RISK] = 0; }
        // SEASON_PHASE：raw=当前月份(1-12)，normalize 连续化（春25/夏50/秋75/冬100）
        sig[D.SEASON_PHASE] = new Date(nowMs).getMonth() + 1;
        // —— 命名观察（name_observer）：附近有没有已被命名的族人 + 场景语义匹配 ——
        try {
          const ns = naming.observerNameSignals(p, state.players.values());
          sig[D.NAME_RECOGNIZED] = ns.NAME_RECOGNIZED;
          sig[D.NAME_SEMANTIC_MATCH] = ns.NAME_SEMANTIC_MATCH;
        } catch (e) {}
        // —— N2 meat_process（**玩家级**）的 MEAT_ATTRACT ——
        //   ⚠️ 这个键原先**只**在 getCampSignals 里喂，而 meat_process 是用
        //      makeMeatProcessNeuron(neuronId, playerId) 建的（带 playerId）⇒ 走的是本分支 ⇒
        //      它的门控 `meat_attract ≥ 1` 恒关 ⇒ 这条规则从写下起**一次也没生效过**
        //      （2026-09-26 QQ-5 弧上排查查出：喂线错位，不是缺权重）。
        //   与 camp 级**同源同函数**（defense.meatAttraction），免得两套口径各算各的；
        //   取样点不同只在道理上：camp 问"要修的那个洞"、这里问"要动手的这个人身边"。
        try {
          const att = defense.meatAttraction(p.x, p.y);
          sig[D.MEAT_ATTRACT] = (att && (att.stocked || att.carcass)) ? 100 : 0;
        } catch (e) { sig[D.MEAT_ATTRACT] = 0; }
        // —— C3 部落戒备（tribe_vigilant）：本玩家手里是否攥着威胁/敌情预警知识 ——
        //   空数组（没听说过威胁）⇒ normalize=0 ⇒ gate 关 ⇒ 永不 firing。
        //   【热路径容错】知识层查炸降级空数组。production 暂无 threat_warning 发射点 ⇒ 恒静息。
        try {
          const threats = knowledge.have({ kind: 'player', id: String(p.id) },
            { kind: knowledge.KIND.THREAT_WARNING });
          sig[D.KNOWLEDGE_THREAT] = require('./neuron/dendrites').normalize(D.KNOWLEDGE_THREAT, threats || []);
        } catch (e) { sig[D.KNOWLEDGE_THREAT] = 0; }
        // —— C3 转广谱念头（forage_broaden）：大型兽不够 ⇒ 试试小的/植物 ——
        //   ⚠️ 这两个键本来**只**在 getGlobalSignals 里产（deps.globalSignals.largePreyRatio /
        //     smallPreyAvail），而 forage_broaden 是 player 级 kind ⇒ 走本分支 ⇒ 门控
        //     LARGE_PREY_SCARCITY≥50 恒关 ⇒ 这条"大兽没了该换思路"的念头从写下起一次没生效过。
        //   直接复用全局已算好的比值（零新派生），只把同一份事实送到对的 feeder。
        try {
          sig[D.LARGE_PREY_SCARCITY] = deps.globalSignals.largePreyRatio;
          sig[D.SMALL_PREY_AVAIL] = deps.globalSignals.smallPreyAvail;
        } catch (e) { /* 降级 0 */ }
        // —— 中段弧 C2 派生（2026-09-26）：player 级缺喂的 2 个键 ——
        // herd_fitness（selective_hunt_hint）：玩家最近一群的健康度；corpse_exposed（corpse_hygiene）：身边 120px 弃尸。
        // 全局 feeder 已喂过这两个键，但 player feeder 不继承全局集，须本分支显式喂（审计按各 feeder 独立判定）。
        try {
          const nearH = nearestHerd(p.x, p.y);
          sig[D.HERD_FITNESS] = nearH ? herdFitnessOf(nearH, nowMs) : 0;
        } catch (e) { /* 降级 0 */ }
        try {
          const localCarc = exposedCarcassesNear(p.x, p.y, 120);
          sig[D.CORPSE_EXPOSED] = aggrExposed(localCarc);
        } catch (e) { /* 降级 0 */ }
        return sig;
      };
      // getCampSignals：给每个完整洞神经元喂信号（OBSTACLE_GAP / FIRE_OUT / MEAT_ATTRACT / NIGHT /
      //   RECENT_RAID / HOSTED_COUNT 给 camp_defense；C3 补全再加 HOSTED / IN_SHELTER / WOUNDED /
      //   ILLNESS / HEALTH 给 shelter_repair / medical_treat）
      const getCampSignals = (shelterId) => {
        const sh = defense.getShelters().find(s => s.id === shelterId);
        if (!sh) return {};
        const fort = defense.fortFor(shelterId);
        const totalObstacle = (fort.branches || []).length + (fort.stones || []).length;
        const cx = sh.x + (sh.width || 16) / 2;
        const cy = sh.y + (sh.height || 16) / 2;
        const D = require('./neuron/dendrites').DENDRITES;
        const norm = require('./neuron/dendrites').normalize;
        // 洞口火
        const fire = smoke.litFireNear(cx, cy, 40);
        // 肉吸引
        const att = defense.meatAttraction(cx, cy);
        // 洞内族人扫描：托管数量 + 伤员/病人/最差健康（给 shelter_repair / medical_treat 喂线）。
        // ⚠️ 任一派生炸了降级为「洞里没人」，绝不阻塞 tick（与 feeder 整体 try/catch 同纪律）。
        let hostedCount = 0, wounded = false, ill = false, worstHealth = null;
        for (const p of state.players.values()) {
          if (p.life && p.life.dead) continue;
          if (p.life && !p.life.inShelter) continue;
          if (Math.hypot(p.x - cx, p.y - cy) >= 120) continue;
          if (!p.online) hostedCount++;   // 仅离线（托管）族人计入"人手"
          if (p.life) {
            if (p.life.wounded) wounded = true;
            if (p.life.illness) ill = true;
            const h = (typeof p.life.health === 'number') ? p.life.health : 100;
            if (worstHealth === null || h < worstHealth) worstHealth = h;
          }
        }
        // RECENT_RAID：距上次 raid < RAID_COOLDOWN（20h）
        const recentRaid = (nowMs - (fort.lastRaidAt || 0)) < 20 * 3600 * 1000;
        return {
          [D.OBSTACLE_GAP]: 100 - Math.min(totalObstacle * 20, 100),
          [D.FIRE_OUT]: fire ? 0 : 100,
          [D.MEAT_ATTRACT]: (att.stocked || att.carcass) ? 100 : 0,
          [D.NIGHT]: isNightNow ? 100 : 0,
          [D.RECENT_RAID]: recentRaid ? 100 : 0,
          [D.HOSTED_COUNT]: Math.min(hostedCount * 25, 100),
          // —— C3 · 无出口补全（2026-09-26）：给 shelter_repair / medical_treat 补喂线 ——
          //   shelter_repair 的 HOSTED（"托管中自动修"调制项）此前恒 0；
          //   medical_treat 的 WOUNDED/ILLNESS/HEALTH/IN_SHELTER 此前**整组从未被喂** ⇒ 永不 firing。
          //   全部过 dendrite.normalize，洞内无人时降级 0（绝不阻塞 tick）。
          [D.HOSTED]: hostedCount > 0 ? 100 : 0,        // shelter_repair 调制项
          [D.IN_SHELTER]: 100,                          // camp 神经元本就绑洞，恒在洞内
          [D.WOUNDED]: wounded ? 100 : 0,               // 洞里有濒死窗口族人
          [D.ILLNESS]: ill ? 100 : 0,                   // 洞里有染病族人
          [D.HEALTH]: norm(D.HEALTH, worstHealth == null ? 100 : worstHealth),  // 最差健康者的需求度（100−health）
        };
      };
      const notices = neuron.tick(nowMs, deps, getFireSignals, getPlayerSignals, getCampSignals);
      for (const nt of notices) {
        // Level D-2: 保留 global 标记——hunter_pressure 全局 neuron firing → 广播给全体在线玩家
        const ev = {
          kind: 'neuron_notice',
          level: nt.level,
          shelterId: nt.shelterId,
          fireId: nt.fireId,
          notice: nt.text,
          axon: nt.axon,
          neuronKind: nt.neuronKind,
          global: !!nt.global,
          playerId: nt.playerId || null,  // 透传玩家级神经元的 playerId
        };
        // v2 教程集成：玩家级 neuron firing → 查该玩家 tutorial 状态
        if (nt.playerId && !nt.global) {
          const p = state.players.get(nt.playerId);
          if (p && p.tutorial && !p.tutorial.finished) {
            const tutResult = tutorial.onNeuronFiring(p.tutorial, nt.neuronKind);
            if (tutResult.hintText || tutResult.completedStep) {
              ev.tutorial = {
                hintText: tutResult.hintText || null,
                stepId: tutResult.stepId || null,
                completedStep: tutResult.completedStep || false,
                rewardText: tutResult.rewardText || null,
                tutorialState: {  // 让前端同步 tutorial 完整状态
                  currentStep: p.tutorial.currentStep,
                  completedSteps: [...p.tutorial.completedSteps],
                  finished: p.tutorial.finished,
                }
              };
            }
          }
        }
        events.push(ev);
      }
    } catch (e) { console.error('[world] neuron tick 失败：', e.message); }
  } catch (e) { console.error('[world] smoke tick 失败：', e.message); }
  // —— A1/A3：战役运行时推进 + 猛犸狩猎战报收集（tick 战报制；无活动战役时零开销）——
  //   ⛔ 不裸起 setInterval：本调用挂在现有的 60s:world+flush tickDispatcher 上。
  //   huntBattle.tick 内部调 battleRuntime.tick，并把新战报转成 {kind:'battle_report'} 事件
  //   交给 index.js 广播；未来 raid（入侵）另起适配层，复用同一个事件类型。
  try { for (const ev of huntBattle.tick(nowMs)) events.push(ev); } catch (e) { console.warn('[huntBattle] tick 失败：', e.message); }
  // C2 · 统一知识层传播到期惰性结算（象群内警告/代际教学若设了 latencyMs，到点转 carriers）。
  //   ⛔ 不裸起定时器：挂在现有 60s tickDispatcher 上；无 pending 时近乎零开销。
  try { knowledge.settle(nowMs); } catch (e) { console.warn('[knowledge] settle 失败：', e.message); }
  return events;
}
  return { tickDecay };
};
