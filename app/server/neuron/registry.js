'use strict';
// ======================================================================
// registry.js · 神经元注册目录（D3 · docs/15 §3.1「模块一 · 神经元目录」）
// ----------------------------------------------------------------------
// 【这个文件是干嘛的】把"哪些 kind 存在、它们属于哪一族、绑什么主体"变成一份
//   **可被核对的数据**，而不是散落在 schemes.js / core.js / index.js 里靠人记得的约定。
//
// 【四族认知分类（docs/15 §2.1，唯一口径）】
//   A = 行为决策（现有全部 fire_guard / 玩家照料 / 营地 / 生态世界念头 / 战斗念头——
//         它们 firing 后都产出 action 或 notice，作用于玩家/世界行为）；
//   B = 社交认知（他人称呼 → 认领/否认 → 命名生效 + 群体共识）——【P1，尚未落地】；
//   C = 知识关联（场景 × 身份 × 特征 关联沉淀）——【P2，尚未落地】；
//   D = 观察样本（玩家间观察描述 → 结构化训练样本，记忆随时间淡化）——【P1，尚未落地】。
//   ⚠️ 注意：生态库源码注释里的 A1–A5 / B1–B3 / C1–C6 / D1–D2 是**生态子域分组**，
//      与这里 docs/15 的四族认知分类是**两条不同的轴**，别混为一谈。
//
// 【纪律】
//   · 新增 kind 必须同时进 schemes.js 和本文件 KIND_REGISTRY——少一处 audit() 就红。
//   · 本文件是**只读目录/快照**：不写盘、不改膜电位；生命周期手动操作只改既有 hibernated。
//   · 不写死模块数量：byFamily/byKind 全部从 graph.neurons 实时聚合（docs/27 §3.5）。
// ======================================================================

const { SCHEMES } = require('./schemes');
// QQ-10：弧视角（纯数据模块，单向依赖 —— arc.js 不 require 本文件 ⇒ 无循环依赖）
const arc = require('./arc');

// —— 四族元数据（docs/15 §2.1）——
const FAMILIES = {
  A: { name: '行为决策', desc: 'firing 后产出 action / notice，作用于玩家或世界行为（现有全部 kind）' },
  B: { name: '社交认知', desc: '他人称呼 → 认领/否认 → 命名生效 + 群体共识（一期预留，尚未落地）' },
  C: { name: '知识关联', desc: '场景 × 身份 × 特征 的关联沉淀（二期预留，尚未落地）' },
  D: { name: '观察样本', desc: '玩家间观察描述 → 结构化训练样本，记忆随时间淡化（一期预留，尚未落地）' },
};

// —— 预留但未实现的 kind（docs/15 §2.2–2.4；仅作文档，不参与 SCHEMES 核对）——
// 一旦它们真正在 schemes.js 注册，就从这里删掉、搬进 KIND_REGISTRY。
const PLANNED_KINDS = [
  { kind: 'name_recognition', family: 'B', blurb: '某称呼被反复听到 → 被认领的念头增强' },
  { kind: 'name_consensus', family: 'B', blurb: '群体多人用同一称呼 → 命名固化' },
  { kind: 'assoc_scene_actor', family: 'C', blurb: '某场景里反复遇到某对象 → 关联增强' },
  { kind: 'assoc_feature', family: 'C', blurb: '某特征被多次关联到某人 → 特征记忆增强' },
  { kind: 'obs_sample', family: 'D', blurb: '一条观察样本的活性：新近/高频电位高，随时间衰减' },
];

// ======================================================================
// KIND_REGISTRY · 已实现 kind 的唯一注册目录
//   family : 必须 ∈ FAMILIES（A/B/C/D）
//   domain : A 族内子分组（仅用于监控面板分组展示，不参与动力学）
//   blurb  : 一句话这个念头是干什么的（面板/文档同口径）
// ======================================================================
const KIND_REGISTRY = {
  // —— 火塘 ——
  fire_guard:        { family: 'A', domain: '火塘',     blurb: '火要灭了/极冷 → 提醒或托管自动添柴' },
  // —— 玩家照料（生存需求）——
  water_seeker:      { family: 'A', domain: '玩家照料', blurb: '口渴且附近有泉 → 去找水' },
  food_gather:       { family: 'A', domain: '玩家照料', blurb: '饿了 → 去采果/惊鹿' },
  player_sleep:      { family: 'A', domain: '玩家照料', blurb: '夜里困了在洞里 → 去睡' },
  player_warmth:     { family: 'A', domain: '玩家照料', blurb: '冷得痛 → 找火/进洞/加衣' },
  player_health:     { family: 'A', domain: '玩家照料', blurb: '伤/病/饿/渴 → 该养伤了' },
  trap_setter:       { family: 'A', domain: '玩家照料', blurb: '托管时附近有兽群 → 自动设陷阱' },
  meat_process:      { family: 'A', domain: '玩家照料', blurb: '洞口有肉 → 托管自动熏/晒/冻存' },
  seed_curious:      { family: 'A', domain: '玩家照料', blurb: '脚边冒出没见过的芽 → 想试试能不能种（新石器解锁）' },
  food_rot_guard:    { family: 'A', domain: '玩家照料', blurb: '身边吃食快坏 → 在线提醒/托管自动清坏食' },
  name_observer:     { family: 'A', domain: '玩家照料', blurb: '附近有已被命名的族人、场景吻合 → 想起他' },
  corpse_hygiene:    { family: 'A', domain: '玩家照料', blurb: '身边有没埋的尸体 → 提醒/托管自动掩埋' },
  forage_broaden:    { family: 'A', domain: '玩家照料', blurb: '大型兽不够 → 试试小兽/植物' },
  selective_hunt_hint:{ family: 'A', domain: '玩家照料', blurb: '近期猎过带崽母兽 → 克制念头（纯叙事）' },
  tend_sprout:       { family: 'A', domain: '玩家照料', blurb: '那株芽得有人照看（新石器解锁）' },
  domestication_drift:{ family: 'A', domain: '玩家照料', blurb: '老去专采那几丛的惯性（新石器解锁）' },
  knowledge_seek_ecology:{ family: 'A', domain: '玩家照料', blurb: '换季/异常 → 想去把生态弄明白' },
  // —— 营地（洞）——
  camp_defense:      { family: 'A', domain: '营地',     blurb: '夜里洞口空+火熄+有肉 → 托管自动加固' },
  shelter_repair:    { family: 'A', domain: '营地',     blurb: '洞口工事缺口大 → 托管自动修' },
  medical_treat:     { family: 'A', domain: '营地',     blurb: '洞内有伤员/病人 → 托管自动采药敷药' },
  // —— 生态全局（"世界的念头"，只发叙事）——
  hunter_pressure:   { family: 'A', domain: '生态全局', blurb: '猛犸越来越少 → 全服叙事（灭绝感知）' },
  predator_follow_prey:{ family: 'A', domain: '生态全局', blurb: '猎物枯竭 → 狼/鬣狗动身南迁（只叙事不减群）' },
  scavenger_attracted:{ family: 'A', domain: '生态全局', blurb: '夜里有弃尸暴露 → 掠食者聚来' },
  ecosystem_cascade:{ family: 'A', domain: '生态全局', blurb: '大型兽枯竭+气候变 → 草甸悄悄在变' },
  herd_migrate_pressure:{ family: 'A', domain: '生态全局', blurb: '在迁徙窗+变冷/被猎狠 → 整群动身' },
  winter_scarcity:   { family: 'A', domain: '生态全局', blurb: '深冬猎物稀缺 → 全生态饿肚子张力' },
  overhunt_warn:     { family: 'A', domain: '生态全局', blurb: '过度狩猎+不可恢复 → 全服哀告叙事' },
  ecology_consensus: { family: 'A', domain: '生态全局', blurb: '群体生态共识形成 → 校正先验（共识与校正联动）' },
  // —— 兽群（每群一个实例）——
  seasonal_breeder:  { family: 'A', domain: '兽群',     blurb: '到繁殖季 → 兽群产仔' },
  prey_flight_stress:{ family: 'A', domain: '兽群',     blurb: '掠食者贴近 → 兽群抬头警觉/惊逃' },
  hibernation_seek:  { family: 'A', domain: '兽群',     blurb: '冬眠季到 → 洞熊找洞蛰伏' },
  // —— 战斗（绑文明单元 unitId，整族 eraGate:2 · 整族当前 dormant）——
  // 【★ 为什么要显式写 dormant（2026-09-26 补）】过去"不注册"这件事只存在于 schemes.js 的注释里，
  //   注释不是契约 —— 既没人拦得住手滑去接，也没人证明它确实没接。
  //   现在把"整族无生产调用点"写成机器可读字段，并由 `_verify_neuron_registered.js` 盯住双向：
  //     ① 这 6 条必须仍是 dormant；
  //     ② 一旦真有人给它们接线，验证器会红 —— 提醒你回来改这里、而不是让神经元悄悄活过来。
  // 【为什么不现在就接线】对抗层（交战窗口时限 / 恶名是否衰减 / 致死判定）整体仍停在纸面，
  //   死因管理也整体关闭（config.death.enforce=false）。在没有对手、没有战果结算的情况下接线，
  //   只会造出一组"喂什么信号都不会响"的死神经元 —— 那比显式 dormant 更糟：它占着注册位，
  //   还让人误以为这套玩法能玩。接线的前置条件见 docs/42。
  // 【接线前置】① 对抗层机制落地（交战窗口/恶名/战果结算）；② eraGate:2 在 stage1 真的可解锁；
  //            ③ 给这 6 条各自补上生产侧调用点；④ 回头把这里的 dormant 字段删掉。
  battle_scout:      { family: 'A', domain: '战斗', blurb: '邻接有未探明群体 → 派人探（新石器解锁）', dormant: true, dormantReason: '对抗层（交战窗口/恶名/战果结算）未落地' },
  battle_alert:      { family: 'A', domain: '战斗', blurb: '敌群接近 → 留人放哨/高度戒备（新石器解锁）', dormant: true, dormantReason: '对抗层（交战窗口/恶名/战果结算）未落地' },
  battle_attack:     { family: 'A', domain: '战斗', blurb: '敌弱我强+有可图 → 动手（新石器解锁）', dormant: true, dormantReason: '对抗层（交战窗口/恶名/战果结算）未落地' },
  battle_pursue:     { family: 'A', domain: '战斗', blurb: '敌已溃 → 追（新石器解锁）', dormant: true, dormantReason: '对抗层（交战窗口/恶名/战果结算）未落地' },
  battle_retreat:    { family: 'A', domain: '战斗', blurb: '战局明显不利 → 脱战（新石器解锁）', dormant: true, dormantReason: '对抗层（交战窗口/恶名/战果结算）未落地' },
  battle_rally:      { family: 'A', domain: '战斗', blurb: '听到集结号 → 散人聚拢（新石器解锁）', dormant: true, dormantReason: '对抗层（交战窗口/恶名/战果结算）未落地' },
  // —— C3 · 知识反哺行为（知识项作为神经元输入；无知识永不 firing）——
  herd_trap_avoid:   { family: 'A', domain: '知识反哺', blurb: '本群知道那处陷阱 → 远远绕开（叙事，换道走 fauna 既有管道）' },
  tribe_vigilant:    { family: 'A', domain: '知识反哺', blurb: '手里攥着威胁预警 → 夜里多留个心眼（叙事）' },
};

// ======================================================================
// 查询
// ======================================================================
function listKinds() { return Object.keys(KIND_REGISTRY); }
function metaOf(kind) { return KIND_REGISTRY[kind] || null; }
function familyOf(kind) {
  const m = KIND_REGISTRY[kind];
  return m ? m.family : 'A';   // 兜底：未登记一律算 A（由 audit() 兜住漂移）
}

/** 静态目录：kind → { family, domain, blurb, scope, eraGate }（从 SCHEMES 现读，配置永远以代码为准）。 */
function catalog() {
  return Object.keys(KIND_REGISTRY).sort().map(kind => {
    const m = KIND_REGISTRY[kind];
    const scheme = SCHEMES[kind] || {};
    return {
      kind,
      family: m.family,
      familyName: FAMILIES[m.family].name,
      domain: m.domain,
      blurb: m.blurb,
      scope: scheme.scope || 'player',
      eraGate: scheme.eraGate || 1,
      hasGates: !!(scheme.gates && Object.keys(scheme.gates).length),
    };
  });
}

/**
 * 注册目录自动核对（验收①：kind 清单文档/代码同步）。
 * 规则：SCHEMES 的每个 kind 必须在 KIND_REGISTRY 登记；反之目录里每个 kind 必须已实现；
 *       family 必须合法。多一个/少一个/族别写错 ⇒ 红。
 * @returns {{ok:boolean, errors:string[]}}
 */
function audit() {
  const errors = [];
  const schemeKinds = new Set(Object.keys(SCHEMES));
  const regKinds = new Set(Object.keys(KIND_REGISTRY));
  for (const k of schemeKinds) {
    if (!regKinds.has(k)) errors.push(`SCHEMES 中的 kind「${k}」未在 KIND_REGISTRY 注册`);
  }
  for (const k of regKinds) {
    if (!schemeKinds.has(k)) errors.push(`KIND_REGISTRY 登记了「${k}」但 SCHEMES 未实现`);
    if (!FAMILIES[KIND_REGISTRY[k].family]) errors.push(`kind「${k}」的 family「${KIND_REGISTRY[k].family}」非法（须 A/B/C/D）`);
  }
  return { ok: errors.length === 0, errors, count: regKinds.size };
}

// ======================================================================
// 运行时实例快照（监控面板用；只读，不改任何状态）
// ======================================================================
function instanceRow(n) {
  const m = KIND_REGISTRY[n.kind] || {};
  let dormant = false;
  try { dormant = !!(typeof n.isDormant === 'function' && n.isDormant()); } catch (e) {}
  return {
    id: n.id,
    kind: n.kind,
    family: m.family || 'A',
    domain: m.domain || '其他',
    blurb: m.blurb || '',
    unitId: n.unitId || null,
    playerId: n.playerId || null,
    shelterId: n.shelterId || null,
    fireId: n.fireId || null,
    membrane: Math.round((n.membrane || 0) * 10) / 10,
    threshold: n.threshold,
    eraGate: n.eraGate || 1,
    hibernated: !!n.hibernated,
    dormant,          // 文明门禁语义休眠（铁律 8：dormant 永不 firing、永不推 notice）
    totalFired: n.totalFired || 0,
    // —— 只读呈现（QQ-10 · 作者定案「受限调节 = 只读呈现」）——
    //   运营面板要看懂"这念头为什么在响"，得看见它的驱动力（weights）与前提条件（gates）。
    //   ⛔ 这里是**原样拷贝、零计算**：本文件是只读目录，不参与动力学，
    //      任何新判据都必须留在 core.js（否则面板与 checkFire 会分叉成两套口径）。
    weights: Object.assign({}, n.weights || {}),
    gates: Object.assign({}, n.gates || {}),
  };
}

/**
 * 全量快照（admin「神经元」面板数据源）。
 * @param {Map} graphNeurons  NeuronGraph.neurons（Map<id, Neuron>）
 * @param {object} [opts] { civilization? }  注入 civilization 模块以聚合单元级状态
 */
function snapshot(graphNeurons, opts = {}) {
  const rows = [];
  if (graphNeurons && typeof graphNeurons.values === 'function') {
    for (const n of graphNeurons.values()) rows.push(instanceRow(n));
  }
  const byFamily = { A: 0, B: 0, C: 0, D: 0 };
  const byDomain = {};
  const byKind = {};
  let hibernated = 0, dormant = 0;
  for (const r of rows) {
    byFamily[r.family] = (byFamily[r.family] || 0) + 1;
    byDomain[r.domain] = (byDomain[r.domain] || 0) + 1;
    byKind[r.kind] = (byKind[r.kind] || 0) + 1;
    if (r.hibernated) hibernated++;
    if (r.dormant) dormant++;
  }
  // 单元级激活/休眠（配合 B1：同服可并存不同纪元的文明单元）
  const units = unitReport(rows, opts.civilization);
  return {
    ok: true,
    ts: Date.now(),
    total: rows.length,
    byFamily, byDomain, byKind,
    hibernated, dormant,
    families: FAMILIES,
    catalog: catalog(),
    planned: PLANNED_KINDS,
    units,
    instances: rows,
    audit: audit(),
    // —— QQ-10 · 这条弧的视角（admin 面板直接渲染 `d.arc`）——
    //   ⚠️ 数据就在这里；**前端不渲染就等于没做**（本轮踩过的坑：`instanceRow` 早就备好了
    //      blurb，实例表却没取，见 client/admin.js:249-260）——所以 `_verify_neuron_arc.js`
    //      有一条断言专门盯"面板源码里真的引用了 d.arc / n.blurb"。
    arc: arc.arcSnapshot(rows),
    // 弧清单 ↔ KIND_REGISTRY 交叉核对。ok=false ⇒ 弧里混进了注册表里没有的幽灵 kind。
    arcCheck: arc.crossCheck(Object.keys(KIND_REGISTRY)),
  };
}

/**
 * 按文明单元汇总其绑定神经元的激活/休眠状态。
 * 一个神经元"激活" = 所在单元 stage ≥ 其 eraGate（unitUnlocked）；否则 dormant。
 */
function unitReport(rows, civilization) {
  const out = [];
  if (!civilization || typeof civilization.listUnits !== 'function') return out;
  for (const unitId of civilization.listUnits()) {
    const bound = rows.filter(r => r.unitId === unitId);
    out.push({
      unitId,
      stage: civilization.unitStage(unitId),
      bound: bound.length,
      active: bound.filter(r => !r.dormant).length,
      dormant: bound.filter(r => r.dormant).length,
      kinds: bound.map(r => ({ kind: r.kind, dormant: r.dormant, eraGate: r.eraGate, id: r.id })),
    });
  }
  return out;
}

module.exports = {
  FAMILIES, PLANNED_KINDS, KIND_REGISTRY,
  listKinds, metaOf, familyOf, catalog, audit,
  snapshot, instanceRow, unitReport,
};
