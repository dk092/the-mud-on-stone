'use strict';
// faunaTrapped.js —— 被困个体（落坑后的巨兽）：分离 / 阶段推进 / 近旁查询 / 威胁与靠近风险 / 阶段名
//   （自 fauna.js 第 1720-1913 行整段搬出；fauna.js 切分 · **第 1 刀**，2026-09-24）
//
// 【为什么切得动】这 6 个函数在 fauna.js 内**零内部调用者**——各只出现 2 次（定义 + 导出表）；
//   调用方走 fauna.trapFromHerd / fauna.getTrappedNearby 这些，**对外导出面一个字段都没变**。
//   ⚠️ 本段**不带走** loadTrapped / saveTrapped：它俩被初始化、刺杀收尾等多处调用（真内部调用者），留在 fauna.js，
//      其中 saveTrapped 反向注入给本模块（写盘入口仍然只有一处）。
//
// 【依赖注入】本模块**不 require fauna**（会成环）。explore 是叶子模块，直接 require；
//   其余 11 件由 fauna.js 注入，全部声明在注入点之前：
//   KINDS(78) / state(133) / recordDanger(479 fn) / onHerdLoss(984 fn) /
//   TRAP_STAGE_DURATIONS(1657) / TRAP_STAGE_ORDER(1663) / TRAPPED_DESCRIPTIONS(1666) /
//   trapped(1682，const 数组，只 push 不重新赋值 ⇒ 注入引用安全) / saveTrapped(1704 fn) /
//   sampleIndividual（落坑身份抽样 · C4 方案 A）/ exactLossOpts（精确减员口径，与 faunaSpear 共用一份）。
//
// 【纪律】AGENTS.md §2.1：一次只切一个域，切完跑全套 _verify 确认 0 FAIL。

const explore = require('./explore');

/**
 * @param {object} deps  { KINDS, state, recordDanger, onHerdLoss,
 *                         TRAP_STAGE_DURATIONS, TRAP_STAGE_ORDER, TRAPPED_DESCRIPTIONS,
 *                         trapped, saveTrapped }
 */
module.exports = function createFaunaTrapped(deps) {
  const { KINDS, state, recordDanger, onHerdLoss,
          TRAP_STAGE_DURATIONS, TRAP_STAGE_ORDER, TRAPPED_DESCRIPTIONS,
          trapped, saveTrapped, sampleIndividual, exactLossOpts } = deps;

function trapFromHerd(herd, pit, impact) {
  const cfg = KINDS[herd.kind];
  const descs = TRAPPED_DESCRIPTIONS[herd.kind] || ['一头巨兽'];
  const desc = descs[Math.floor(Math.random() * descs.length)];
  // 危险记忆：落坑即全群亲眼目睹 → 记录危险点
  // （猛犸：两天绕行，同地反复损失→永久弃水换道；鹿群：七日即忘。见 §三）
  try { recordDanger(herd, pit.x, pit.y); } catch (e) { /* 记忆失败不影响落坑主流程 */ }

  // —— 身份抽样（C4 · 方案 A，2026-09-25）——
  // 落坑的是群里**某一个具体个体**：按 ages[sex][band] 存量加权抽（"陷阱困谁是谁"）。
  // ⚠️ 老档/非象群/空群抽不到 ⇒ null ⇒ 字段写 null，下游（isMotherWithCalves / 精确减员）
  //    一律退回"没有身份"的老行为，**绝不猜、绝不默认成母兽**（猜了就是谎报）。
  const who = (typeof sampleIndividual === 'function') ? sampleIndividual(herd) : null;

  const victim = {
    id: `trapped_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    herdId: herd.id,
    herdName: herd.name,
    kind: herd.kind,
    sex: who ? who.sex : null,      // 'female' | 'male' | null（null = 老档，未知）
    band: who ? who.band : null,    // 'calf' | 'juvenile' | 'adolescent' | 'adult' | 'elder' | null
    description: desc,
    x: pit.x,
    y: pit.y,
    pitId: pit.id,
    pitOwnerId: pit.ownerId,
    pitOwnerName: pit.ownerName,
    impact,
    stage: 'angry',
    stageStartedAt: Date.now(),
    trappedAt: Date.now(),
    health: 100,           // 生命值（刺杀用）
    strength: 100,         // 体力（影响危险性）
    dead: false,
    escaped: false,
    rescueProgress: 0,     // 救援进度 0-100（象群推坑壁/填土的进度）
    deterUntil: 0,         // 被驱离截止时间戳（之前象群不回来救援）
    updatedAt: Date.now()
  };

  // 擦边落坑：初始受伤更重，体力更低
  if (impact === 'glancing') {
    victim.health = 75;
    victim.strength = 70;
  }

  trapped.push(victim);
  saveTrapped();
  return victim;
}

/**
 * 推进所有被困个体的阶段
 * @param {number} now
 * @param {Array<{x:number,y:number}>} [guards] 在线玩家坐标列表（world.js 每 tick 传入）。
 *   用于「守坑牵制」（QQ-11 收尾）：坑边 30px 内有玩家守着时，象群不敢全力填土救援，
 *   救援速率 ×0.1——否则单人围困必败（愤怒期 6h 无法刺杀，救援 2h 就成功）。
 *   ⛔ 默认 undefined = 无人守坑，照旧全力救援（玩家离场/托管 = 象群恢复救援）。
 */
function tickTrapped(now = Date.now(), guards = []) {
  let changed = false;
  for (const t of trapped) {
    if (t.dead || t.escaped) continue;

    const dtMs = now - t.updatedAt;
    if (dtMs <= 0) continue;
    t.updatedAt = now;

    // 体力随时间缓慢下降（愤怒期消耗快，疲惫期慢）
    const strengthDrain = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.2 : 0.05);
    t.strength = Math.max(0, t.strength - strengthDrain * (dtMs / 60000)); // 每分钟掉

    // 阶段推进
    const stageDur = TRAP_STAGE_DURATIONS[t.stage];
    if (now - t.stageStartedAt >= stageDur) {
      const curIdx = TRAP_STAGE_ORDER.indexOf(t.stage);
      if (curIdx < TRAP_STAGE_ORDER.length - 1) {
        t.stage = TRAP_STAGE_ORDER[curIdx + 1];
        t.stageStartedAt = now;
        changed = true;
      } else {
        // 绝望期到了 → 死亡
        t.dead = true;
        t.diedAt = now;
        changed = true;
        // 困死坑中 → 种群减员。有身份（sex/band）就**精确减那一头**——
        //   否则会出现"落坑的是母象、死在账上的却是成年公象"的错位（同一类"不许谎报"问题）。
        //   老档无身份 ⇒ 退回 trap 口径（既有行为一字不变）。
        try { onHerdLoss(t.herdId, 1, exactLossOpts(t)); } catch (e) {}
      }
    }

    // 愤怒期有极小概率挣脱（擦边落坑概率更高）
    if (t.stage === 'angry' && Math.random() < 0.002 * (t.impact === 'glancing' ? 2 : 1) * (dtMs / 60000)) {
      t.escaped = true;
      t.escapedAt = now;
      changed = true;
    }

    // 象群救援：同群象在附近时推进救援进度（推坑壁、填土台）
    if (!t.escaped && !t.dead && t.deterUntil <= now) {
      const herd = state.herds.find(h => h.id === t.herdId);
      if (herd) {
        const dist = explore.distancePx(herd.x, herd.y, t.x, t.y);
        if (dist <= 15) {
          // 象群在坑边 → 推进救援
          // 愤怒期被困个体挣扎有力，救援更快；绝望期没力气配合，救援慢
          const baseRate = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.3 : 0.1); // 每分钟进度%
          // 守坑牵制（QQ-11 收尾）：坑边 30px 内有玩家守着 → 象群不敢全力填土，速率 ×0.1。
          //   否则单人围困死结：愤怒期 6h 内刺杀命中≈0，而救援 2h 就成功 ⇒ 单人必败。
          const guarded = guards.some(g =>
            g && typeof g.x === 'number' && typeof g.y === 'number' &&
            explore.distancePx(g.x, g.y, t.x, t.y) <= 30);
          const rescueRate = guarded ? baseRate * 0.1 : baseRate;
          const progressGain = rescueRate * (dtMs / 60000);
          t.rescueProgress = Math.min(100, t.rescueProgress + progressGain);
          if (t.rescueProgress >= 100) {
            // 救援成功！
            t.escaped = true;
            t.escapedAt = now;
            t.escapedBy = 'herd_rescue';
            changed = true;
          }
        }
      }
    }
  }
  if (changed) saveTrapped();
  return changed;
}

/**
 * 获取某坐标附近的被困个体
 * @param {number} x
 * @param {number} y
 * @param {number} rangePx - 范围（像素）
 */
function getTrappedNearby(x, y, rangePx = 20) {
  return trapped.filter(t => !t.dead && !t.escaped &&
    explore.distancePx(x, y, t.x, t.y) <= rangePx
  );
}

/**
 * 检查某点附近的象群威胁（救援中的象群特别危险）
 * @param {number} x
 * @param {number} y
 * @param {number} rangePx - 危险范围（像素）
 * @returns {{ dangerous: boolean, herd: Object|null, dist: number, mode: string }}
 */
function herdThreatAt(x, y, rangePx = 25) {
  let nearest = null;
  let minDist = Infinity;
  for (const h of state.herds) {
    if (h.kind !== 'mammoth') continue;
    const d = explore.distancePx(x, y, h.x, h.y);
    if (d < minDist) { minDist = d; nearest = h; }
  }
  if (!nearest || minDist > rangePx) return { dangerous: false, herd: null, dist: minDist, mode: 'none' };
  // rescuing 模式的象群特别危险（攻击性强）
  const dangerous = nearest.mode === 'rescuing' || minDist < 15;
  return { dangerous, herd: nearest, dist: Math.round(minDist), mode: nearest.mode };
}

/**
 * 靠近被困个体的风险判定（愤怒期可能被甩伤）
 *
 * 【双档（QQ-8 · 铁律 3）】`reason` 给 member —— 直白的"能不能靠"；
 *   `reasonScout` 给 scout —— 原始现象，让认路的人自己判断。
 *   两者**同源同一次判定**（同一个 Math.random 分支），绝不允许出现
 *   "member 说安全、scout 却看到它在甩鼻子"这种口径打架。
 *
 * @param {Object} victim - 被困个体
 * @param {Object} playerLife - 玩家生命对象（会扣健康）
 * @returns {{ safe: boolean, damage: number, reason: string, reasonScout: string }}
 */
function approachRisk(victim, playerLife) {
  if (victim.dead || victim.escaped) return { safe: true, damage: 0, reason: '', reasonScout: '' };

  // 愤怒期：高风险
  if (victim.stage === 'angry') {
    // 体力越高越危险
    const danger = victim.strength / 100;
    if (Math.random() < 0.4 * danger) {
      const dmg = Math.round(10 + danger * 20);
      if (playerLife && playerLife.health != null) {
        playerLife.health = Math.max(0, playerLife.health - dmg);
      }
      return {
        safe: false,
        damage: dmg,
        reason: `它还在狂性子上——这时候凑过去，八成要挨一鼻子。你退了回来。`,
        reasonScout: `长鼻子在坑口来回甩，鼻尖卷着一团土，肩膀一起一落。你刚探出头，那团土就扫了过来。`
      };
    }
    return {
      safe: true, damage: 0,
      reason: '眼下它还没注意到你——趁这个空当别出声。',
      reasonScout: `它正低头卷着坑壁的土，耳朵扑棱着，没往你这边扫。`
    };
  }

  // 疲惫期：低风险
  if (victim.stage === 'exhausted') {
    if (Math.random() < 0.08) {
      const dmg = 5;
      if (playerLife && playerLife.health != null) {
        playerLife.health = Math.max(0, playerLife.health - dmg);
      }
      return {
        safe: false,
        damage: dmg,
        reason: `它抬了下头——靠太近了，退回来一步。这个阶段还有余力，别贪。`,
        reasonScout: `它忽然抬起头，长鼻在你和坑壁之间扫了一道，你侧身让开，衣角还是被刮了一下。`
      };
    }
    return {
      safe: true, damage: 0,
      reason: '它只是喘着——可以再靠近些，动手也得趁现在。',
      reasonScout: `它趴在坑底，眼皮只抬了抬，鼻子里全是粗气。`
    };
  }

  // 绝望期：安全
  return {
    safe: true, damage: 0,
    reason: '它快不行了——这是收尾的时辰。',
    reasonScout: `它躺在坑底一动不动，只有腹部还在很浅地起伏。`
  };
}

/** 被困个体阶段名（中文） */
function stageName(stage) {
  return { angry: '愤怒', exhausted: '疲惫', dying: '绝望' }[stage] || stage;
}
  return {
    trapFromHerd, tickTrapped, getTrappedNearby, herdThreatAt, approachRisk, stageName
  };
};
