// admin.js — 运营后台：只读快照 + 少量**高危**操作（令牌保护 + 审计日志）
//
// 设计前提（对齐 AGENTS.md）：
//   · 铁律 1「无数值化」约束的是**面向玩家**的呈现。后台是运营视图，给数值是必要的
//     （否则无法判断"粮够不够过冬"），但每条都同时给出档位词，方便对照玩家看到的是什么。
//   · 铁律 8 §8.4：文明阶段默认 autoAdvance=false，只评估不翻档——**翻档由人类下指令**，
//     所以后台必须提供"推进到下一阶段"这个手动入口（这才是本作最关键的运营动作）。
//   · 不改任何平衡量的持久化值：托管策略 / autoAdvance 的切换是**运行时**生效，
//     重启后回到 config.js 的书面值（避免运营误操作被写死进配置）。
//
// 安全：MUD_ADMIN_TOKEN 未配置时**只允许回环地址访问**（本机自托管），
// 配置了令牌则必须带 x-admin-token 头。所有写操作进 .data/admin-audit.log。

const fs = require('fs');
const path = require('path');
const { dataRoot } = require('./_dataRoot');

const world = require('./world');
const fauna = require('./fauna');
const ecology = require('./ecology');
const life = require('./life');
const CFG = require('./config');
const config = CFG.config;
const civilization = require('./civilization');
const larder = require('./larder');
const smoke = require('./smoke');
const carcass = require('./carcass');
const traps = require('./traps');
const chronicle = require('./chronicle');
const learn = require('./learn');
const permit = require('./permit');
const snapshot = require('./snapshot');
const cmdAudit = require('./audit'); // 玩家指令审计（别名，避撞本地 audit() 运营操作审计）
const identities = require('./identities');   // 身份层（密钥制登录）
const neuron = require('./neuron');          // D3 · 神经元注册目录 / 监控面板
const correction = require('./behavior-correction');      // D2 · L4 知识校正
const correctionBridge = require('./behavior-correction-bridge'); // D2 · 校正样本→C1 知识项桥

const AUDIT_FILE = path.join(dataRoot(), 'admin-audit.log');
const STARTED_AT = Date.now();
let IO = null;

const ROLE_CN = { scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' };

// ============ 审计 ============
function audit(action, detail) {
  try {
    const line = JSON.stringify({ ts: Date.now(), action, detail: detail || null }) + '\n';
    fs.appendFileSync(AUDIT_FILE, line, 'utf8');
  } catch (e) { /* 审计失败不该让运营操作失败 */ }
}

function readAudit(limit = 50) {
  try {
    if (!fs.existsSync(AUDIT_FILE)) return [];
    const lines = fs.readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().map(l => { try { return JSON.parse(l); } catch (e) { return { ts: 0, action: '坏行', detail: l }; } });
  } catch (e) { return []; }
}

// ============ 鉴权（P0-4：fail-closed）============
// 【原先的洞】未配置 MUD_ADMIN_TOKEN 时"只放行回环地址"，判据取自 `req.ip`：
//   · `req.ip` 在 **开启 trust proxy** 时会变成 X-Forwarded-For 里的值，而那是**客户端可伪造**的
//     ⇒ 伪造 `X-Forwarded-For: 127.0.0.1` 即可绕过；
//   · 即便没开 trust proxy，只要反向代理/网关与容器处于**同一 host network 或作为侧车**，
//     socket 的真实对端就**真的是** 127.0.0.1 ⇒ 公网任何人无令牌进后台。
//   而后台能改 hosting.policy（决定离线角色死不死）、手动翻时代门禁、踢人、全服广播。
//   这是上线检查里最高危的一条。
//
// 【现在两条，一起做才算修好】
//   ① **回环判据改用 socket 的真实对端地址**（`req.socket.remoteAddress`）——
//      它永远不受 trust proxy / XFF 影响。`req.ip` 一律不再参与鉴权。
//   ② **不再"没令牌就默认放行本机"**。监听地址非回环（生产恒为 0.0.0.0）且未配
//      MUD_ADMIN_TOKEN 时，本模块**自动生成一枚一次性令牌**并打进启动日志 ⇒ fail-closed：
//      拿不到令牌就进不去，且故障方向偏向"多问一句"而不是"敞着门"。
//
// 【为什么生成而不是直接禁用】`HOST` 恒为 0.0.0.0（容器外访问需要），直接禁用会把本机
//   开发一起锁死。自动生成既堵死匿名访问，又保留零配置可用性（前端本就有令牌输入框）。
//   ⚠️ 若启动日志会外发（云平台日志服务），请改设 MUD_ADMIN_TOKEN —— 那才是生产姿势。
//
// 【开关】MUD_ADMIN_DISABLE=1 ⇒ 整个后台不挂载（不留任何入口）。

const crypto = require('crypto');

/** 一次性令牌（仅在"没配令牌 + 监听非回环"时生成） */
let EPHEMERAL_TOKEN = '';
/** 监听地址本身是否回环（只有这种情况下才允许"无令牌访问"） */
let LOOPBACK_BIND = false;

function isLoopbackHost(h) {
  const s = String(h || '').trim().toLowerCase();
  return s === '127.0.0.1' || s === 'localhost' || s === '::1' || s.startsWith('127.');
}

/**
 * 请求的**真实对端地址**（TCP 层，不受任何代理头影响）。
 * ⛔ 不要改回 `req.ip`：它会受 trust proxy / X-Forwarded-For 影响，客户端可伪造。
 */
function peerAddress(req) {
  const a = (req.socket && req.socket.remoteAddress) || (req.connection && req.connection.remoteAddress) || '';
  return String(a).replace('::ffff:', '').replace(/^::1$/, '127.0.0.1');
}

/**
 * 纯鉴权决策（抽出来是为了**能确定性地测**每一条分支，见 _verify_admin_auth.js）。
 * @param {{configuredToken?:string, ephemeralToken?:string, loopbackBind?:boolean, peer?:string, gotToken?:string}} s
 * @returns {{allow:boolean, via?:string, reason?:string}}
 */
function decideAuth(s) {
  const configured = s.configuredToken || '';
  const expected = configured || s.ephemeralToken || '';
  if (expected) {
    if ((s.gotToken || '') === expected) return { allow: true, via: configured ? 'token' : 'ephemeral' };
    return { allow: false, reason: configured ? 'bad-token' : 'need-ephemeral' };
  }
  if (s.loopbackBind && s.peer === '127.0.0.1') return { allow: true, via: 'loopback' };
  return { allow: false, reason: s.loopbackBind ? 'remote-on-loopback-bind' : 'no-token-public-bind' };
}

/** 从请求里提取鉴权所需的全部输入。 */
function authInput(req) {
  return {
    configuredToken: process.env.MUD_ADMIN_TOKEN || '',
    ephemeralToken: EPHEMERAL_TOKEN,
    loopbackBind: LOOPBACK_BIND,
    peer: peerAddress(req),
    gotToken: (typeof req.get === 'function' ? req.get('x-admin-token') : '') ||
      (req.query && req.query.token) || ''
  };
}

function allow(req) {
  return decideAuth(authInput(req)).allow;
}

function guard(req, res) {
  if (allow(req)) return true;
  const { reason } = decideAuth(authInput(req));
  const MSG = {
    'bad-token': '管理员令牌无效',
    'need-ephemeral': '后台需要一次性令牌：请查看服务端启动日志里那串十六进制令牌（或配置 MUD_ADMIN_TOKEN 后重启）',
    'no-token-public-bind': '后台未开放：监听地址不是回环且未配置 MUD_ADMIN_TOKEN',
    'remote-on-loopback-bind': '后台只允许本机访问'
  };
  res.status(403).json({ ok: false, error: MSG[reason] || '无权访问后台' });
  return false;
}

// ============ 只读快照 ============
function num(v, d = 0) { const n = Number(v); return Number.isFinite(n) ? n : d; }

function playerRow(p) {
  const l = p.life || {};
  const desc = life.describeLife ? life.describeLife(l) : {};
  let marks = { confirmed: 0, suspected: 0 };
  try {
    marks = {
      confirmed: (p.marks && p.marks.confirmed ? p.marks.confirmed.length : 0),
      suspected: (p.marks && p.marks.suspected ? p.marks.suspected.length : 0)
    };
  } catch (e) {}
  let known = 0, skilled = 0;
  try {
    const cs = p.craftState || {};
    for (const k of Object.keys(cs)) {
      const c = num(cs[k] && cs[k].madeCount, 0);
      if (c >= (learn.LEARNED_AT || 1)) known++;
      if (c >= (learn.SKILLED_AT || 2)) skilled++;
    }
  } catch (e) {}
  return {
    id: p.id, name: p.name, role: p.role, roleCn: ROLE_CN[p.role] || '族人',
    online: !!p.online,
    caretakerMode: p.online ? null : (p.caretaker && p.caretaker.mode) || null,
    x: Math.round(p.x), y: Math.round(p.y),
    ageYears: Math.floor(num(l.ageMs, 0) / (life.YEAR_MS || 31536000000)),
    dead: !!l.dead, wounded: !!l.wounded, illness: !!l.illness,
    inShelter: !!l.inShelter,
    // 档位词 = 玩家看到的；数值 = 运营判断用（不推给玩家）
    words: {
      overall: desc.overall, stage: desc.stage, hunger: desc.hunger, thirst: desc.thirst,
      fatigue: desc.fatigue, temperature: desc.temperature, sleep: desc.sleep, health: desc.health,
      shelterText: desc.shelterText
    },
    raw: {
      hunger: Math.round(num(l.hunger, 0)), thirst: Math.round(num(l.thirst, 0)),
      fatigue: Math.round(num(l.fatigue, 0)), temperature: Math.round(num(l.temperature, 0)),
      sleep: Math.round(num(l.sleep, 0)), health: Math.round(num(l.health, 0))
    },
    marks, known, skilled,
    busy: p.task ? '赶路中' : (p.craft ? '手上有活计' : (p.building ? '施工/打制中' : (p.fireTask ? '拢柴生火中' : '闲着')))
  };
}

function overview() {
  const players = [...world.state.players.values()];
  const online = players.filter(p => p.online).length;
  let eco = {};
  try { eco = ecology.snapshot() || {}; } catch (e) {}
  let grass = null;
  try { grass = ecology.grasslandRatio(Date.now()); } catch (e) {}
  let stock = 0, fires = 0, carcasses = 0, cacheStores = 0, litTraps = 0;
  try { stock = larder.list().reduce((s, st) => s + num(larder.usedCapacity(st), 0), 0); } catch (e) {}
  try { fires = (smoke.fires() || []).filter(f => smoke.isLit ? smoke.isLit(f) : true).length; } catch (e) {}
  try { carcasses = (carcass.list() || []).length; } catch (e) {}
  try { cacheStores = larder.list().filter(s => s.kind === 'cache' || /窖/.test(s.name || '')).length; } catch (e) {}
  try { litTraps = (traps.allTraps() || []).length; } catch (e) {}
  const mem = process.memoryUsage();
  return {
    ok: true,
    ts: Date.now(),
    server: {
      uptimeMs: Date.now() - STARTED_AT,
      nodeHeapMB: Math.round(mem.heapUsed / 1048576),
      rssMB: Math.round(mem.rss / 1048576),
      policy: config.hosting && config.hosting.policy,
      autoAdvance: !!(config.civilization && config.civilization.autoAdvance)
    },
    world: {
      players: players.length, online, offline: players.length - online,
      herds: (fauna.state && fauna.state.herds ? fauna.state.herds.length : 0),
      shelters: (world.state.shelters || []).length,
      resources: (world.state.resources || []).length,
      size: { w: world.WORLD_W, h: world.WORLD_H }
    },
    ecology: { mood: eco.mood, moodName: eco.moodName, huntingPressure: eco.huntingPressure, grassRatio: grass },
    civilization: {
      stage: civilization.stage(), since: civilization.since(),
      pending: civilization.pending(), autoAdvance: !!(config.civilization && config.civilization.autoAdvance)
    },
    winter: { larderPortions: Math.round(stock), litFires: fires, carcasses, cacheStores, traps: litTraps }
  };
}

function players() {
  return { ok: true, players: [...world.state.players.values()].map(playerRow) };
}

function ecologyView() {
  let snap = {};
  try { snap = ecology.snapshot() || {}; } catch (e) {}
  const global = (fauna.state && fauna.state.global) || {};
  let herds = [];
  try {
    herds = (fauna.state.herds || []).map(h => ({
      id: h.id, name: h.name, kind: h.kind,
      count: num(h.count, (h.ages ? undefined : 0)),
      x: Math.round(num(h.x, 0)), y: Math.round(num(h.y, 0)),
      gone: !!h.gone, mood: h.mood || null,
      irrecoverable: !!h.irrecoverable
    }));
  } catch (e) {}
  let offlinePack = null;
  try { offlinePack = fauna.exportForOffline ? fauna.exportForOffline({}) : null; } catch (e) {}
  return {
    ok: true,
    snapshot: snap,
    pressure: global.pressure || {},
    attribution: global.extinctAttribution || null,
    extinct: !!global.extinctAt,
    herds,
    offlinePack
  };
}

// ============ 生态神经元面板（运营只读 · S2） ============
// 设计目的：运营唯一杠杆 = 调节人数带来的压力（civilization 阈值）。
// 本面板把 L1 生态数值（fauna/ecology/life/config）聚合成一屏，每条同时给数值+档位词，
// 让运营判断"粮够不够过冬 / 压力是否够触发文明阈值"。
// ⚠️ 只读：本函数不写任何生态状态，也不挂 POST/PUT——定案"运营不调其他生态量"。
const SEASON_CN = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };
const PREDATOR_KINDS = ['wolf', 'hyena', 'lynx', 'cave_bear'];
const PREY_KINDS = ['mammoth', 'deer', 'rhino', 'wild_horse', 'wild_ass', 'aurochs', 'antelope'];

/** 密度比档位：≥0.7 丰饶 / 0.4-0.7 正常 / 0.2-0.4 紧张 / <0.2 危急 */
function densityTier(r) {
  if (r >= 0.7) return '丰饶';
  if (r >= 0.4) return '正常';
  if (r >= 0.2) return '紧张';
  return '危急';
}
/** 压力档位：≥0.7 高 / 0.4-0.7 中 / <0.4 低 */
function pressureTier(p) {
  if (p >= 0.7) return '高';
  if (p >= 0.4) return '中';
  return '低';
}
/** 收缩档位：≥0.7 严重 / 0.4-0.7 明显 / <0.4 轻微 */
function climateTier(c) {
  if (c >= 0.7) return '严重';
  if (c >= 0.4) return '明显';
  return '轻微';
}
/** 统一指标壳：value=数值（运营看），tier=档位词（对照玩家感知），label/source 溯源 */
function ecoMetric(value, tier, label, source) { return { value, tier, label, source }; }

function ecologyPanel() {
  const now = Date.now();
  const month = new Date(now).getMonth() + 1;
  const season = life.seasonOf(now);

  // —— 季节窗（config.ecosystem.windows）——
  const win = (config.ecosystem && config.ecosystem.windows) || {};
  const inWindow = (w) => !!(w && Array.isArray(w.months) && w.months.includes(month));
  const windows = {
    breed: inWindow(win.breed),
    fatten: inWindow(win.fatten),
    hibernation: inWindow(win.hibernation),
    migration: inWindow(win.migration),
    label: '季节窗', source: 'config.ecosystem.windows'
  };

  // —— 换季突变强度 [0,1]（SEASONAL_SHIFT 数据源，全图用中部纬度代表）——
  let seasonalShift = 0;
  try { seasonalShift = typeof world.seasonalShiftAt === 'function' ? world.seasonalShiftAt(240, now) : 0; } catch (e) {}

  // —— 物种种群 / 承载量 K（按 kind 聚合存活兽群）——
  const herds = (fauna.state && fauna.state.herds) || [];
  const byKind = {};
  for (const h of herds) {
    if (!h || h.status === 'gone') continue;
    byKind[h.kind] = byKind[h.kind] || { count: 0, capacity: 0, herds: 0, irrecoverable: false };
    byKind[h.kind].count += num(h.count, 0);
    byKind[h.kind].capacity += (typeof fauna.effectiveCapacity === 'function'
      ? fauna.effectiveCapacity(h.kind, now)
      : num(h.capacity, (fauna.HERD_CAPACITY || {})[h.kind] || 12));
    byKind[h.kind].herds++;
    if (h.irrecoverable) byKind[h.kind].irrecoverable = true;
  }
  const species = {};
  const kindsTable = fauna.HERD_CAPACITY || {};
  for (const kind of Object.keys(kindsTable)) {
    const agg = byKind[kind] || { count: 0, capacity: 0, herds: 0, irrecoverable: false };
    const ratio = agg.capacity > 0 ? agg.count / agg.capacity : 0;
    species[kind] = {
      value: { count: agg.count, capacity: Math.round(agg.capacity * 10) / 10, herds: agg.herds, ratio: Math.round(ratio * 100) / 100 },
      tier: agg.count <= 0 ? '灭绝' : densityTier(ratio),
      label: (fauna.KINDS && fauna.KINDS[kind] && fauna.KINDS[kind].label) || kind,
      source: 'fauna',
      irrecoverable: !!agg.irrecoverable
    };
  }

  // —— 猛犸密度比（hunter_pressure 神经元 MAMMOTH_DENSITY 数据源）——
  const mm = byKind['mammoth'] || { count: 0, capacity: 0 };
  const mammothRatio = mm.capacity > 0 ? Math.max(0, Math.min(1, mm.count / mm.capacity)) : 1;

  // —— 大型猎物总密度（草食，非掠食者）——
  let preyCount = 0, preyCap = 0;
  for (const k of PREY_KINDS) {
    const a = byKind[k]; if (!a) continue;
    preyCount += a.count; preyCap += a.capacity;
  }
  const preyRatio = preyCap > 0 ? preyCount / preyCap : 1;

  // —— 掠食者数量（狼/鬣狗/猞猁/洞熊）——
  let predatorCount = 0;
  const predatorBreakdown = {};
  for (const k of PREDATOR_KINDS) {
    const c = (byKind[k] ? byKind[k].count : 0);
    predatorBreakdown[k] = c;
    predatorCount += c;
  }

  // —— 狩猎压力：当前（衰减量，喂 civilization.populationPressure）+ 累计（编年史用）——
  const saturation = (config.extinction && config.extinction.lv && config.extinction.lv.saturation) || 120;
  let recentP = 0;
  try { recentP = fauna.recentHuntingPressure ? fauna.recentHuntingPressure(now) : 0; } catch (e) {}
  const populationPressure = Math.min(1, recentP / saturation);
  const cumHuman = (fauna.state && fauna.state.global && fauna.state.global.pressure) ? fauna.state.global.pressure.human : 0;

  // —— 栖息地收缩（CLIMATE_IMPACT 数据源）——
  let grass = 1;
  try { grass = ecology.grasslandRatio(now); } catch (e) {}
  const climateImpact = Math.max(0, Math.min(1, 1 - grass));

  // —— 不可恢复标记（IRRECOVERABLE 数据源）——
  let anyIrrecoverable = false;
  for (const k of Object.keys(species)) if (species[k].irrecoverable) anyIrrecoverable = true;

  // —— 掠食者管理开关（只读展示运行时值）——
  const predCfg = (config.ecosystem && config.ecosystem.predator) || {};

  // —— 文明阶段（运营调节人数压力的核心指标）——
  const civStage = civilization.stage();
  const civPending = civilization.pending();
  const civTh = (config.civilization && config.civilization.thresholds) || {};
  const nextRule = civStage === 1 ? civTh.toStage2 : civStage === 2 ? civTh.toStage3 : null;

  return {
    ok: true,
    ts: now,
    readOnly: true,   // 显式声明：本面板不提供任何修改生态数值的操作
    season: {
      value: SEASON_CN[season] || season,
      raw: season, month,
      label: '当前季节', source: 'life.seasonOf'
    },
    windows,
    seasonalShift: ecoMetric(Math.round(seasonalShift * 100) / 100,
      seasonalShift >= 0.7 ? '剧变' : seasonalShift >= 0.3 ? '过渡' : '平稳',
      '换季突变强度', 'world.seasonalShiftAt'),
    mammothDensity: ecoMetric(Math.round(mammothRatio * 100) / 100, densityTier(mammothRatio), '猛犸密度比', 'fauna'),
    preyDensity: ecoMetric(Math.round(preyRatio * 100) / 100, densityTier(preyRatio), '大型猎物总密度', 'fauna'),
    predatorCount: {
      value: predatorCount,
      breakdown: predatorBreakdown,
      tier: predatorCount > 0 ? '在场' : '绝迹',
      label: '掠食者总数（狼/鬣狗/猞猁/洞熊）', source: 'fauna'
    },
    huntingPressure: ecoMetric(Math.round(populationPressure * 100) / 100, pressureTier(populationPressure), '当前狩猎压力（衰减量）', 'fauna.recentHuntingPressure'),
    cumulativePressure: ecoMetric(Math.round(num(cumHuman, 0) * 100) / 100, '累计', '累计狩猎压力（只增不减）', 'fauna.global.pressure.human'),
    habitatShrink: ecoMetric(Math.round(climateImpact * 100) / 100, climateTier(climateImpact), '栖息地收缩度', 'ecology.grasslandRatio'),
    grasslandRatio: ecoMetric(Math.round(grass * 100) / 100, climateTier(1 - grass), '草原比例', 'ecology.grasslandRatio'),
    irrecoverable: {
      value: anyIrrecoverable,
      tier: anyIrrecoverable ? '已不可恢复' : '可逆',
      label: '猛犸不可恢复标记', source: 'fauna.herds[].irrecoverable'
    },
    predatorConfig: {
      value: {
        mode: predCfg.mode || 'natural',
        followSensitivity: num(predCfg.followSensitivity, 1.0),
        scavengerHangAround: !!predCfg.scavengerHangAround,
        reducePopulation: !!predCfg.reducePopulation
      },
      tier: '只读',
      label: '掠食者管理开关（运行时配置）', source: 'config.ecosystem.predator'
    },
    domestication: ecoMetric(0, '未开启', '驯化进度（eraGate:2 后累积，stage1 恒 0）', '神经元占位'), // digit-ok: 运营面板内部标注 eraGate 阶段号，非玩家可见文案
    civilization: {
      value: civStage,
      stageCn: civStage === 1 ? '狩猎' : civStage === 2 ? '前农耕萌芽' : '农耕',
      populationPressure: Math.round(populationPressure * 100) / 100,
      pending: civPending,
      nextThreshold: nextRule,
      autoAdvance: !!(config.civilization && config.civilization.autoAdvance),
      tier: civPending ? '待翻档' : '稳定',
      label: '文明阶段（运营调节人数压力的核心指标）', source: 'civilization'
    },
    species
  };
}

function neuronView() {
  try {
    return neuron.adminSnapshot();
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

// D2 · L4 校正闭环面板：按文明单元铺开"对齐/偏离"账本（只读校正日志 + C1 知识项反查）
function correctionView() {
  try {
    const reports = correction.unitReports();
    // 附每个单元已登记的校正样本知识项数（C1 桥接读数；失败不阻塞主报告）
    const samples = {};
    for (const unit of Object.keys(reports)) {
      try { samples[unit] = correctionBridge.unitKnowledgeSamples(unit).length; }
      catch { samples[unit] = 0; }
    }
    return {
      ok: true,
      note: '第四层校正闭环：校正结论按文明单元聚合，供范式包微调与运营决策；★不在线改神经元权重。',
      evidenceTiers: correction.EVIDENCE_TIERS,
      reports,
      knowledgeSamples: samples
    };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

function stockView() {
  let stores = [];
  try {
    stores = larder.list().map(s => ({
      id: s.id, name: s.name, kind: s.kind,
      x: Math.round(num(s.x, 0)), y: Math.round(num(s.y, 0)),
      used: Math.round(num(larder.usedCapacity(s), 0)),
      cap: Math.round(num(larder.capacityOf(s), 0)),
      summary: (function () { try { return larder.stockSummary(s) || null; } catch (e) { return null; } })()
    }));
  } catch (e) {}
  let fires = [];
  try {
    fires = (smoke.fires() || []).map(f => ({
      id: f.id, x: Math.round(num(f.x, 0)), y: Math.round(num(f.y, 0)),
      secLeft: Math.round(num(smoke.fireSecLeft ? smoke.fireSecLeft(f) : 0, 0)),
      lit: smoke.isLit ? !!smoke.isLit(f) : true
    }));
  } catch (e) {}
  let smokePoints = [];
  try {
    smokePoints = (smoke.all() || []).filter(p => p.type !== 'fire').map(p => ({
      id: p.id, type: p.type, x: Math.round(num(p.x, 0)), y: Math.round(num(p.y, 0)),
      input: (function () { try { return smoke.inputSummary(p) || null; } catch (e) { return null; } })(),
      output: (function () { try { return smoke.outputSummary(p) || null; } catch (e) { return null; } })()
    }));
  } catch (e) {}
  let bodies = [];
  try {
    bodies = (carcass.list() || []).map(c => ({
      id: c.id, kind: c.kind, x: Math.round(num(c.x, 0)), y: Math.round(num(c.y, 0)),
      portions: Math.round(num(c.portions, 0)), state: c.state || null,
      frozen: !!c.frozenHard
    }));
  } catch (e) {}
  let pitList = [];
  try {
    pitList = (traps.allTraps() || []).map(t => ({
      id: t.id, type: t.type, state: t.state,
      x: Math.round(num(t.x, 0)), y: Math.round(num(t.y, 0)), owner: t.ownerName || t.owner || null
    }));
  } catch (e) {}
  return { ok: true, stores, fires, smokePoints, carcasses: bodies, traps: pitList };
}

function cultureView() {
  // 技能传播：只有"面对面传授"一条路，所以"谁会什么"就是部落的真实tech树
  const byCraft = {};
  const ps = [...world.state.players.values()];
  for (const p of ps) {
    const cs = p.craftState || {};
    for (const k of Object.keys(cs)) {
      const c = num(cs[k] && cs[k].madeCount, 0);
      byCraft[k] = byCraft[k] || { craft: k, know: 0, skilled: 0 };
      if (c >= (learn.LEARNED_AT || 1)) byCraft[k].know++;
      if (c >= (learn.SKILLED_AT || 2)) byCraft[k].skilled++;
    }
  }
  let shortNames = {};
  try { for (const k of Object.keys(byCraft)) shortNames[k] = learn.shortName ? learn.shortName(k) : k; } catch (e) {}
  return {
    ok: true,
    stage: civilization.stage(),
    stageSince: civilization.since(),
    pending: civilization.pending(),
    history: civilization.history(),
    autoAdvance: !!(config.civilization && config.civilization.autoAdvance),
    thresholds: (config.civilization && config.civilization.thresholds) || null,
    scoutGateState: (config.learn && config.learn.scoutGateState) || null,
    crafts: Object.values(byCraft).map(c => ({ ...c, name: shortNames[c.craft] || c.craft }))
      .sort((a, b) => b.know - a.know)
  };
}

// ============ 写操作（全部走审计） ============
function opBroadcast(text) {
  const t = String(text || '').trim();
  if (!t) return { ok: false, error: '公告不能为空' };
  // digit-ok: 这段是**运营后台**的操作提示（只有管理员看得到），不进入荒原叙事，铁律 1 不适用
  if (t.length > 200) return { ok: false, error: '太长了（上限 200 字）' };
  if (IO) IO.emit('world:notice', { type: 'admin', ts: Date.now(), text: `【族中传闻】${t}` });
  audit('broadcast', { text: t });
  return { ok: true, delivered: '全体在线族人' };
}

function opPolicy(p) {
  const allow3 = ['protect', 'sustain', 'harsh'];
  if (!allow3.includes(p)) return { ok: false, error: '可选：protect / sustain / harsh' };
  const before = config.hosting.policy;
  config.hosting.policy = p;      // 运行时生效，重启回到 config.js 书面值
  audit('policy', { from: before, to: p });
  return { ok: true, from: before, to: p, note: '运行时生效，重启后回到 config.js 的书面值' };
}

function opStage(to) {
  const target = num(to, 0);
  // digit-ok: 同上，运营后台提示；「1 / 2 / 3」是文明阶段的档位编号，不是角色体感
  if (![1, 2, 3].includes(target)) return { ok: false, error: '阶段只能是 1 / 2 / 3' };
  const before = civilization.stage();
  civilization.setStage(target, '运营手动翻档');
  audit('stage', { from: before, to: target });
  return { ok: true, from: before, to: civilization.stage() };
}

function opAutoAdvance(on) {
  config.civilization.autoAdvance = !!on;
  audit('autoAdvance', { to: !!on });
  return { ok: true, autoAdvance: !!on };
}

/** L2 · 时代更迭：运营手动下达，冻结石器段世界状态为 civilization-legacy.json（1 对 1 铁律）。 */
function opEraSwitch(reason) {
  const r = civilization.freezeLegacy(reason || '运营手动时代更迭');
  audit('era_switch', { ok: r.ok, complete: r.complete, reason: r.reason || r.error });
  return r;
}

function opKick(id) {
  const p = world.state.players.get(id);
  if (!p) return { ok: false, error: '没有这个角色' };
  if (!p.online) return { ok: false, error: '该角色本就不在线（已在托管中）' };
  if (typeof world.leaveWorld === 'function') world.leaveWorld(id);   // 转交 caretaker，不是删档
  if (IO) IO.emit('world:roster', null);
  audit('kick', { id, name: p.name });
  return { ok: true, name: p.name, note: '已交回托管（角色不删档）' };
}

const OPS = {
  broadcast: (a) => opBroadcast(a.text),
  policy: (a) => opPolicy(a.value),
  stage: (a) => opStage(a.value),
  autoAdvance: (a) => opAutoAdvance(a.value),
  eraSwitch: (a) => opEraSwitch(a.reason),
  kick: (a) => opKick(a.playerId),
  snapshotCapture: () => {
    try {
      const r = snapshot.captureKeyframe();
      audit('snapshotCapture', r);
      return { ok: r.ok, keyframe: r.keyframe, dir: r.meta && r.meta.dir };
    } catch (e) { return { ok: false, error: String(e.message || e) }; }
  },
  snapshotVerify: (a) => {
    const name = a && a.name;
    if (!name) return { ok: false, error: '缺少 name' };
    const r = snapshot.verifyHash(name);
    audit('snapshotVerify', { name, ok: r.ok, expect: r.expect, actual: r.actual });
    return r;
  },
  snapshotRollback: (a) => {
    const name = a && a.name;
    if (!name) return { ok: false, error: '缺少 name' };
    const r = snapshot.rollbackTo(name);
    audit('snapshotRollback', { name, ok: r.ok, backup: r.rollbackBackup });
    if (r.ok) r.note = '回滚是文件系统级替换 — 进程内存态未重置，**必须重启进程后生效**';
    return r;
  },
  snapshotPurge: (a) => {
    const keep = Math.max(1, Math.min(200, Number(a && a.keep) || 12));
    const purged = snapshot.purgeOldSnapshots(keep);
    audit('snapshotPurge', { keep, purged });
    return { ok: true, purged, keep };
  },
  neuronSleep: (a) => {
    const id = String(a && a.id || '').trim();
    if (!id) return { ok: false, error: '缺少 id' };
    const r = neuron.sleepNeuron(id);
    audit('neuronSleep', r);
    return r;
  },
  neuronWake: (a) => {
    const id = String(a && a.id || '').trim();
    if (!id) return { ok: false, error: '缺少 id' };
    const r = neuron.wakeNeuron(id);
    audit('neuronWake', r);
    return r;
  },
  identityPurgeTest: () => {    // 高危：删除全部 isTest 标记的测试身份（身份记录 + 绑定角色存档），不可恢复
    const recs = identities.all();
    const testTokens = Object.keys(recs).filter(t => recs[t].isTest);
    const removed = [];
    for (const t of testTokens) {
      const rec = recs[t];
      const pid = rec.livingCharacterId || null;
      if (pid) {
        const p = world.state.players.get(pid);
        if (p && p.online && typeof world.leaveWorld === 'function') {
          try { world.leaveWorld(pid); } catch (e) {}   // 先交回托管再删
        }
        try {
          const f = path.join(dataRoot(), 'world', 'players', String(pid).replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
          if (fs.existsSync(f)) fs.unlinkSync(f);        // 删角色存档
        } catch (e) {}
      }
      identities.dropIdentity(t);
      removed.push({ token: t, characterId: pid });
    }
    audit('identityPurgeTest', { removed });
    return { ok: true, purged: removed.length, removed, note: '测试身份与角色存档已删除（不可恢复）' };
  }
};

// ============ 挂载 ============
/**
 * @param {*} app  express app
 * @param {*} io   socket.io server
 * @param {{host?:string, port?:number}} [opts] 监听信息（决定是否需要一次性令牌）
 */
function mount(app, io, opts) {
  IO = io || null;

  if (process.env.MUD_ADMIN_DISABLE === '1') {
    console.warn('[admin] MUD_ADMIN_DISABLE 已开启 —— 运营后台**未挂载**（/admin 与 /api/admin/* 均不存在）');
    return;
  }

  const host = (opts && opts.host) || process.env.MUD_ADMIN_HOST || '0.0.0.0';
  const port = (opts && opts.port) || process.env.PORT || 3000;
  LOOPBACK_BIND = isLoopbackHost(host);
  EPHEMERAL_TOKEN = '';   // 每次挂载重新决定（避免上一次挂载的一次性令牌残留）

  const configured = process.env.MUD_ADMIN_TOKEN || '';
  if (!configured && !LOOPBACK_BIND) {
    // fail-closed：生成一次性令牌，匿名访问一律进不来
    EPHEMERAL_TOKEN = crypto.randomBytes(16).toString('hex');
    const shownHost = host === '0.0.0.0' ? 'localhost' : host;
    console.warn('');
    console.warn('┌────────────────────────────────────────────────────────────────┐');
    console.warn('│  ⚠️  运营后台：未配置 MUD_ADMIN_TOKEN，已生成一次性令牌          │');
    console.warn('└────────────────────────────────────────────────────────────────┘');
    console.warn(`  监听地址 ${host}:${port} 不是回环 ⇒ 不能"默认放行本机"（反向代理下`);
    console.warn('  对端地址本身就是本机回环地址，那等于把后台敞开给公网）。');
    console.warn('');
    console.warn(`  本次令牌：${EPHEMERAL_TOKEN}`);
    console.warn(`  访问方式：http://${shownHost}:${port}/admin`);
    console.warn('            （打开后把上面那串令牌粘进"令牌"输入框）');
    console.warn('');
    console.warn('  ⛔ 生产环境请设 MUD_ADMIN_TOKEN：一次性令牌会打进日志，而日志可能外发。');
    console.warn('  ⛔ 不想开后台：设 MUD_ADMIN_DISABLE');
    console.warn('');
  } else if (configured) {
    console.log('[admin] 运营后台已启用（令牌保护）');
  } else {
    console.log('[admin] 运营后台已启用（监听回环，免令牌）');
  }

  // 后台页面
  app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'client', 'admin.html'));
  });

  const VIEWS = {
    overview, players, ecology: ecologyView, ecologyPanel, stock: stockView,
    culture: cultureView,
    neuron: neuronView,
    correction: correctionView,
    chronicles: () => ({ ok: true, entries: chronicle.listEntries() }),
    audit: () => ({ ok: true, lines: readAudit(60) }),
    config: () => ({
      ok: true,
      hosting: config.hosting,
      death: config.death,
      civilization: { stage: config.civilization.stage, autoAdvance: config.civilization.autoAdvance, thresholds: config.civilization.thresholds },
      learn: { scoutGateState: config.learn && config.learn.scoutGateState },
      permit: { enabled: typeof permit.enabled === 'function' ? permit.enabled() : null },
      persistence: {
        fullFlushIntervalSec: config.persistence && config.persistence.fullFlushIntervalSec,
        keyframeIntervalSec: config.persistence && config.persistence.keyframeIntervalSec,
        maxKeyframes: config.persistence && config.persistence.maxKeyframes
      }
    }),
    identityTest: () => {
      // 运维视图：列出 config.test 固定密钥建立的测试身份（isTest 标记），供清理决策
      const recs = identities.all();
      const tests = [];
      for (const t of Object.keys(recs)) {
        const r = recs[t];
        if (r.isTest) {
          tests.push({
            token: t,
            livingId: r.livingCharacterId || null,
            deceased: (r.deceased || []).length,
            hasRestriction: (Number(r.restoreAt) || 0) > 0
          });
        }
      }
      return { ok: true, total: Object.keys(recs).length, testCount: tests.length, tests };
    },
    snapshots: () => {
      try {
        const snaps = snapshot.listSnapshots();
        return { ok: true, snapshots: snaps, stats: snapshot._internalStats ? snapshot._internalStats() : null };
      } catch (e) { return { ok: false, error: String(e.message || e) }; }
    },
    cmdAudit: (q) => {
      try {
        const limit = Math.min(500, Math.max(10, Number(q && q.limit) || 100));
        const opts = { limit };
        if (q && q.playerId) opts.playerId = String(q.playerId);
        if (q && q.onlyOk) opts.onlyOk = true;
        return {
          ok: true,
          stats: cmdAudit.stats(),
          entries: cmdAudit.readRecent(opts)
        };
      } catch (e) { return { ok: false, error: String(e.message || e) }; }
    }
  };

  app.get('/api/admin/:view', (req, res) => {
    if (!guard(req, res)) return;
    const fn = VIEWS[req.params.view];
    if (!fn) return res.status(404).json({ ok: false, error: '没有这个视图' });
    try { res.json(fn(req.query || {})); } catch (e) { res.status(500).json({ ok: false, error: String(e && e.message || e) }); }
  });

  app.post('/api/admin/op', (req, res) => {
    if (!guard(req, res)) return;
    const { op, ...args } = req.body || {};
    const fn = OPS[op];
    if (!fn) return res.status(400).json({ ok: false, error: '没有这个操作' });
    try {
      const r = fn(args);
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: String(e && e.message || e) }); }
  });
}

module.exports = {
  mount, audit, readAudit, allow, overview, players,
  // 神经元只读快照入口（= VIEWS.neuron 的同一实现）。
  // ⚠️ 2026-09-26（QQ-10）补进导出面：`overview` / `players` 这些只读视图都在导出面里，
  //   只有 neuronView 漏了 —— 于是「管理面板这条链路」无法被验证器直接调用，
  //   只能靠 grep 源码猜（而 grep 源码盯不住"改了没接线"）。⛔ 别再让它只活在 VIEWS 表里。
  neuronView,
  // 鉴权内部件（供 _verify_admin_auth.js 做确定性测；勿在业务代码里依赖）
  decideAuth, peerAddress, isLoopbackHost
};
