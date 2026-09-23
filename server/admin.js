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

// ============ 鉴权 ============
function clientIp(req) {
  return String(req.ip || (req.connection && req.connection.remoteAddress) || '')
    .replace('::ffff:', '').replace('::1', '127.0.0.1');
}

function allow(req) {
  const token = process.env.MUD_ADMIN_TOKEN || '';
  if (token) {
    const got = req.get('x-admin-token') || (req.query && req.query.token) || '';
    return got === token;
  }
  // 未配置令牌：只放行本机（自托管 / 本地开发），远程一律 403
  return clientIp(req) === '127.0.0.1' || clientIp(req) === 'localhost';
}

function guard(req, res) {
  if (allow(req)) return true;
  res.status(403).json({
    ok: false,
    error: process.env.MUD_ADMIN_TOKEN ? '管理员令牌无效' : '未配置 MUD_ADMIN_TOKEN，后台只允许本机访问'
  });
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
  kick: (a) => opKick(a.playerId)
};

// ============ 挂载 ============
function mount(app, io) {
  IO = io || null;

  // 后台页面
  app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'client', 'admin.html'));
  });

  const VIEWS = {
    overview, players, ecology: ecologyView, stock: stockView,
    culture: cultureView,
    chronicles: () => ({ ok: true, entries: chronicle.listEntries() }),
    audit: () => ({ ok: true, lines: readAudit(60) }),
    config: () => ({
      ok: true,
      hosting: config.hosting,
      death: config.death,
      civilization: { stage: config.civilization.stage, autoAdvance: config.civilization.autoAdvance, thresholds: config.civilization.thresholds },
      learn: { scoutGateState: config.learn && config.learn.scoutGateState },
      permit: { enabled: typeof permit.enabled === 'function' ? permit.enabled() : null }
    })
  };

  app.get('/api/admin/:view', (req, res) => {
    if (!guard(req, res)) return;
    const fn = VIEWS[req.params.view];
    if (!fn) return res.status(404).json({ ok: false, error: '没有这个视图' });
    try { res.json(fn()); } catch (e) { res.status(500).json({ ok: false, error: String(e && e.message || e) }); }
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

module.exports = { mount, audit, readAudit, allow, overview, players };
