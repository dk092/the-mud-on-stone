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
 */
function tickTrapped(now = Date.now()) {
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
          const rescueRate = t.stage === 'angry' ? 0.8 : (t.stage === 'exhausted' ? 0.3 : 0.1); // 每分钟进度%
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
 * @param {Object} victim - 被困个体
 * @param {Object} playerLife - 玩家生命对象（会扣健康）
 * @returns {{ safe: boolean, damage: number, reason: string }}
 */
function approachRisk(victim, playerLife) {
  if (victim.dead || victim.escaped) return { safe: true, damage: 0, reason: '' };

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
        reason: `你刚探出头，象鼻子猛地甩过来——正抽在肩膀上，一阵剧痛。你连滚带爬退了回来。`
      };
    }
    return { safe: true, damage: 0, reason: '你小心翼翼探出头，那头象正用长鼻子卷着坑壁的土乱甩，没注意到你。你赶紧缩了回来。' };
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
        reason: '你凑近了些，那头象突然抬起头，长鼻一扫——你躲开了大半，但肩还是被蹭了一下，火辣辣的。'
      };
    }
    return { safe: true, damage: 0, reason: '你探出头去，那头象正趴在坑底喘粗气，只抬了抬眼皮，没力气动弹。' };
  }

  // 绝望期：安全
  return { safe: true, damage: 0, reason: '你走到坑边往下看——它躺在坑底，一动不动，只有腹部还在微微起伏。' };
}

/** 被困个体阶段名（中文） */
function stageName(stage) {
  return { angry: '愤怒', exhausted: '疲惫', dying: '绝望' }[stage] || stage;
}
  return {
    trapFromHerd, tickTrapped, getTrappedNearby, herdThreatAt, approachRisk, stageName
  };
};
