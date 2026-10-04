// index.js - 服务入口（全局共享世界，无房间）
// Express 托管 client 静态网页 + Socket.IO 纯文字指令交互
// 监听 0.0.0.0:process.env.PORT || 3000（适配腾讯云 Cloud Run 端口注入）

const path = require('path');
const express = require('express');
const http = require('http');
const { Server: SocketIOServer } = require('socket.io');
const chronicle = require('./chronicle');
const ecology = require('./ecology');
const world = require('./world');
const fauna = require('./fauna');
const life = require('./life');
const explore = require('./explore');
const tutorial = require('./tutorial');
const skills = require('./skills');   // 引导授予技能 / 工艺知识（与 world.js 同口径）
const identities = require('./identities');
const identityClaim = require('./identityClaim');   // 身份公共摘要层（socket 与工作室 REST 同口径）
const notebook = require('./notebook');   // 玩家层 · 记事簿（**机器永不读它的文本**，见模块头）
const knowledge = require('./knowledge');   // 统一知识层（C1：知识项/载体/传播/灭失；弱引用，不 require world）
const CONFIG = require('./config');          // 读取 newbie.walkPacePxPerSec 等配置下发前端（步速单一来源）
const lock = require('./lock');     // 单实例锁（P0-2）：世界态是进程内存单例，多进程 = 多片荒原
// 以下模块只为"关闭时把状态全部落盘"而引入（原先 gracefulShutdown 只存三样，见 flushAllState）
const carcass = require('./carcass');
const larder = require('./larder');
const smoke = require('./smoke');
const traps = require('./traps');
const transport = require('./transport');
const haul = require('./haul');
const defense = require('./defense');
const civilization = require('./civilization');
const eraAdvance = require('./eraAdvance'); // B3：纪元推进评估（enabled=false 默认零副作用；范式包/老服轮回计划）
const neuron = require('./neuron');
const naming = require('./naming');   // 命名系统：观察—称呼—认领（socket 事件装配处）
const nameSemantics = require('./nameSemantics');   // 称呼语义训练样本（真正持盘的持久化模块；naming.save 只是它的委托）
const lut = require('./lut');      // H10 离散度查表（补表缓存/统计落盘）
const audit = require('./audit');   // 指令审计日志（Phase 1b：JSON-Line append-only，运维查询用）
const behaviorLog = require('./behavior-log'); // L0 行为采集（神经元管线：只记 action+情境指纹，不记输入原文）
const snapshot = require('./snapshot');  // 关键帧快照（Phase 1c：定期冻结世界态，带 SHA1 哈希）
const tickDispatcher = require('./tickDispatcher'); // 统一调度三个世界时间定时器（Phase 1a）

// ============ 应用初始化 ============
const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  // 允许 Trae 预览 / 腾讯云容器化跨域接入
  cors: { origin: '*', methods: ['GET', 'POST'] },
  path: '/socket.io/'
});

// B 方案（工作室 = 主登录界面）：根路径进工作室；游戏本体仍在 /index.html，
// 由工作室的「游戏入口」头像跳过去。线下演示时第一屏是知识橱窗，而非游戏登录页。
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'workshop.html'));
});

// 静态托管前端：从项目根的 client 目录
// ⚠️ 开发期零缓存（HTML / JS / CSS），改完客户端直接硬刷就生效；图片保留默认缓存
app.use(express.static(path.join(__dirname, '..', 'client'), {
  maxAge: (res, path) => {
    if (/\.html?$|\.js$|\.css$/i.test(path)) return 0;
    return '7d';
  },
  etag: false,
  lastModified: false
}));
// 世界史册页路由（需求固定 /chronicle；实际文件为 chronicle.html）
app.get('/chronicle', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'chronicle.html'));
});

// 工作室（知识中心）独立页：可开第二个 web 一边游戏一边查知识（B 方案，双开不互斥）
app.get('/workshop', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'workshop.html'));
});
// 静态托管 AI 生成的四格漫画图片：.data/chronicles/images/<chronicleId>/panel-N.ext
app.use('/chronicle-assets', express.static(chronicle.IMAGES_DIR));
// 静态托管 docs 文档配图（docs/images/*.png）：知识库学科配图、文档图片跳转页共用
app.use('/docs-images', express.static(path.join(__dirname, '..', 'docs', 'images')));
// 解析 JSON body
app.use(express.json({ limit: '2mb' }));

// 端口：本地默认 3000；腾讯云 Cloud Run / TKE 注入 PORT 时自动适配
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0'; // 必须 0.0.0.0，满足 Trae 预览与容器外访问

// ============ 单实例锁（P0-2）============
// 世界态是**进程内存里的单例**（world.state.players / fauna.state.herds），落盘只是快照。
// 两个进程共用同一份 .data ⇒ 两片各跑各的荒原、互相覆盖存档（违铁律 2 / 4）。
// 云平台弹性伸缩默认就是这个局面 ⇒ 必须挡在启动口上。
// ⚠️ 必须在载入世界态（world.init）**之前**——否则存档已经读进内存了才拒绝，白读一趟。
{
  const r = lock.acquire({ host: HOST, port: Number(PORT) });
  if (!r.ok) lock.refuseAndExit(r.holder);
}

// ============ 世界与编年史初始化 ============
world.init();
// 玩家层 · 记事簿：**刻意在 world.init() 之外载入**。
//   世界层不认识它（也永远不该认识）——它属于玩家层，只有本文件这个"装配处"同时看得见两边。
notebook.load();
// 统一知识层：纯模型层（不认识世界），与世界层并行载入；载体只是弱引用。
knowledge.load();
// 恢复历史编年史记与漫画归档
chronicle.restoreAll();
// 编年史流水线进度：全局广播（围猎系统下一轮以文字形态接回）
chronicle.init({
  onUpdate: (entry) => {
    io.emit('chronicle:update', {
      id: entry.id,
      expeditionNo: entry.expeditionNo,
      zh: entry.zh,
      en: entry.en,
      textSource: entry.textSource,
      comic: entry.comic,
      createdAt: entry.createdAt
    });
  }
});

// ============ HTTP 路由 ============
app.get('/health', (_req, res) => {
  let online = 0;
  for (const p of world.state.players.values()) if (p.online) online++;
  res.json({
    ok: true,
    players: world.state.players.size,
    online,
    offline: world.state.players.size - online,
    herds: fauna.state.herds.length,
    ts: Date.now()
  });
});

// 世界史册列表：支持 ?type= 分类过滤（hunt / world_event / exploration / season / world）。
// lightEntry 会把 world_event 剥成 {id, createdAt}，这里经 getEntry 补回 kind/type/text/ts/meta，
// 并给狩猎条目补 kind:'hunt' 鉴别字段（纯增量，旧前端忽略未知字段即向后兼容）。
app.get('/api/chronicle', (req, res) => {
  let rows = chronicle.listEntries().map(le => {
    const full = chronicle.getEntry(le.id);
    if (full && full.kind === 'world_event') {
      return { ...le, kind: 'world_event', type: full.type, text: full.text, ts: full.ts, meta: full.meta };
    }
    return { kind: 'hunt', ...le };
  });
  const type = String((req.query && req.query.type) || '').toLowerCase();
  if (type) {
    if (type === 'hunt') rows = rows.filter(e => e.kind === 'hunt');
    else if (type === 'world_event') rows = rows.filter(e => e.kind === 'world_event');
    else if (type === 'exploration') rows = rows.filter(e => e.kind === 'world_event' && String(e.type || '').includes('exploration'));
    else if (type === 'season') rows = rows.filter(e => e.kind === 'world_event' && e.type === 'season');
    else if (type === 'world') rows = rows.filter(e => e.kind === 'world_event' && e.type === 'world');
    // 未知 type 不过滤，保持向后兼容
  }
  // 统一时间线：新条目在前（狩猎条目无 ts，用 createdAt 兜底）
  rows.sort((a, b) => (b.ts || b.createdAt) - (a.ts || a.createdAt));
  res.json({ ok: true, entries: rows });
});

app.get('/api/chronicle/:id', (req, res) => {
  const entry = chronicle.getEntry(req.params.id);
  if (!entry) return res.status(404).json({ ok: false, error: 'not_found' });
  res.json({ ok: true, entry });
});

app.get('/api/ecology', (_req, res) => {
  res.json({ ok: true, ecology: ecology.snapshot() });
});

// 当日日志下载：online=亲手操作，offline=托管自动。两份同格式，可无缝拼接。
app.get('/api/logs/:pid/:channel.txt', (req, res) => {
  const { pid, channel } = req.params;
  if (!['online', 'offline'].includes(channel)) return res.status(400).end('bad channel');
  res.setHeader('Content-Disposition', `attachment; filename="${channel}_${pid.slice(0, 6)}.txt"`);
  res.type('text/plain; charset=utf-8');
  res.send(world.readLogFile(pid, channel));
});

app.get('/api/seed', (_req, res) => {
  res.json({ ok: true, playerId: world.SEED_PLAYER_ID, name: '燧' });
});

// ===== 科研侧标签查询后台（docs/52 P2-④；tag-query.js 只读，匿名输出）=====
// 查询参数：tag / unit / since / until / action / limit / includeSoft
// 安全：输出 pid 一律匿名哈希；不含坐标真值、不含玩家输入原文。
const tagQuery = require('./tag-query');
function tagEngineRulesVersion() {
  try { return require('./tag-engine').rulesVersion(); } catch (e) { return 'unknown'; }
}
app.get('/api/tags/meta', (_req, res) => {
  res.json({ ok: true, version: tagEngineRulesVersion(), tags: tagQuery.availableTags() });
});
app.get('/api/tags/query', async (req, res) => {
  try {
    const r = await tagQuery.query(req.query);
    res.json(r);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err).slice(0, 200) });
  }
});

// ===== 科研看板聚合统计 + 低置信样本抽样（docs/52 P3；tag-stats.js 只读匿名）=====
// 鉴权复用 admin.js 决策（MUD_ADMIN_TOKEN / 回环）；前端看板传 x-admin-token 头。
const tagStats = require('./tag-stats');
function researchAuth(req) {
  try { return admin.decideAuth(admin.authInput(req)); } catch (e) { return { allow: false, reason: 'no-admin' }; }
}
app.get('/api/tags/stats', async (req, res) => {
  const auth = researchAuth(req);
  if (!auth.allow) return res.status(403).json({ ok: false, error: 'auth_required', reason: auth.reason });
  try {
    const filter = {
      tag: req.query.tag,
      groupId: req.query.groupId,
      since: req.query.since ? Number(req.query.since) : undefined,
      until: req.query.until ? Number(req.query.until) : undefined,
      limit: req.query.limit
    };
    res.json({ ok: true, data: await tagStats.aggregateTagStats(filter) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err).slice(0, 200) });
  }
});
app.get('/api/tags/sample-review', async (req, res) => {
  const auth = researchAuth(req);
  if (!auth.allow) return res.status(403).json({ ok: false, error: 'auth_required', reason: auth.reason });
  try {
    const n = Math.min(Number(req.query.limit || 20), 50);
    res.json({ ok: true, data: await tagStats.sampleLowConfidenceRecords(n) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err).slice(0, 200) });
  }
});
// 科研看板页（静态托管在 client/research-dashboard.html）
app.get('/research', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'client', 'research-dashboard.html'));
});

// ===== 自动实验简报（docs/52 P3-②；report-draft.js 只读匿名）=====
// 返回 markdown 文本；鉴权同科研看板（x-admin-token / 回环）。
const reportDraft = require('./report-draft');
app.get('/api/tags/report', async (req, res) => {
  const auth = researchAuth(req);
  if (!auth.allow) return res.status(403).json({ ok: false, error: 'auth_required', reason: auth.reason });
  try {
    const filter = {
      tag: req.query.tag,
      groupId: req.query.groupId,
      since: req.query.since ? Number(req.query.since) : undefined,
      until: req.query.until ? Number(req.query.until) : undefined,
      limit: req.query.limit
    };
    const md = await reportDraft.draftExperimentReport(filter);
    res.type('text/markdown; charset=utf-8').send(md);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err.message || err).slice(0, 200) });
  }
});

// 运营后台：页面 /admin + 只读快照 /api/admin/:view + 令牌保护的高危操作 /api/admin/op
// 令牌：环境变量 MUD_ADMIN_TOKEN；未配置时只允许本机回环访问。详见 server/admin.js
const admin = require('./admin');
admin.mount(app, io, { host: HOST, port: Number(PORT) });

// 地图元数据（前端启动时一次拉全：世界尺寸、所有洞、区域、地标）
app.get('/api/map-meta', (_req, res) => {
  const regions = world.state.regions.map(r => ({ id: r.id, name: r.name, tag: r.tag, x: r.x, y: r.y, width: r.width, height: r.height, color: r.color }));
  const shelters = world.state.shelters.map(s => ({
    id: s.id, name: s.name,
    x: s.x, y: s.y, width: s.width, height: s.height,
    isPrimary: !!s.isPrimary, halfBuilt: !!s.halfBuilt,
    noWind: !!s.env.noWind, hasHearth: !!s.env.hasHearth,
    desc: s.desc, fragment: s.fragment
  }));
  const landmarks = world.state.landmarks.map(l => ({ id: l.id, name: l.name, x: l.x, y: l.y }));
  res.json({
    ok: true,
    world: { width: world.WORLD_W, height: world.WORLD_H },
    regions, shelters, landmarks
  });
});

// ============ 知识中心（工作室）：只读查询接口 ============
// 双开设计：本组接口纯 REST（不建 Socket.IO、不 enterWorld）——游戏页保持唯一角色
// 控制连接，工作室页用第二个 web 只读查知识，互不顶替（docs/13 README「知识中心」计划）。
// B 方案：工作室 = 主登录界面 → 工作室页不建 Socket.IO，用 REST 完成密钥认领/归来。
//   probe = 只读（对不上明说，不建号）；claim = 认领/新建（与 socket identity:claim 同口径）。
app.post('/api/identity/probe', (req, res) => {
  const body = req.body || {};
  const sum = identityClaim.probeSummary(body.token);
  res.json({ ok: true, exists: sum.exists, token: sum.token, living: sum.living, message: sum.message, deceased: sum.deceased });
});

app.post('/api/identity/claim', (req, res) => {
  const body = req.body || {};
  const sum = identityClaim.claimSummary(body.token || null);
  res.json({ ok: true, token: sum.token, living: sum.living, testKey: sum.testKey, deceased: sum.deceased });
});

const workshop = require('./workshop');
function workshopAuth(token) {
  if (typeof token !== 'string' || !token.trim()) return { ok: false, reason: 'no_token' };
  const rec = identities.peekIdentity(token);
  if (!rec) return { ok: false, reason: 'no_identity' };
  if (!rec.livingCharacterId) return { ok: false, reason: 'no_living' };
  const p = world.state.players.get(rec.livingCharacterId) || loadPlayerSafe(rec.livingCharacterId);
  if (!p) return { ok: false, reason: 'no_player' };
  return { ok: true, player: p };
}
app.get('/api/workshop/meta', (_req, res) => {
  res.json({
    ok: true,
    modules: [
      { key: 'physics', title: '物理教学提纲', public: true, count: workshop.publicPhysics().length },
      { key: 'species', title: '族群/生物图鉴', public: true, count: workshop.publicSpecies().length },
      { key: 'materials', title: '材料/工具图鉴', public: true, count: workshop.publicMaterials().cards.length },
      { key: 'landmarks', title: '地标', public: true, count: workshop.publicLandmarks().length },
      { key: 'tutorial', title: '已授技能', public: true, count: workshop.publicTutorial().observationSkills.length },
      { key: 'skills', title: '私有技能库', public: false },
      { key: 'discovery', title: '探索进度', public: false },
      { key: 'knowledge', title: '知识库（十一门学科）', public: false, count: 11 }
    ]
  });
});
const PUBLIC_MODULES = {
  physics: workshop.publicPhysics,
  species: workshop.publicSpecies,
  materials: workshop.publicMaterials,
  landmarks: workshop.publicLandmarks,
  tutorial: workshop.publicTutorial
};
app.get('/api/workshop/public/:module', (req, res) => {
  const fn = PUBLIC_MODULES[req.params.module];
  if (!fn) return res.status(404).json({ ok: false, error: 'no_module' });
  res.json({ ok: true, module: req.params.module, data: fn() });
});
app.get('/api/workshop/skills', (req, res) => {
  const auth = workshopAuth(req.query.token);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  res.json({ ok: true, data: workshop.playerSkills(auth.player) });
});
app.get('/api/workshop/discovery', (req, res) => {
  const auth = workshopAuth(req.query.token);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  res.json({ ok: true, data: workshop.playerDiscovery(auth.player) });
});

// ============ 研究台（W3）：Web 端并行研究玩法 ============
// 注意路由顺序：字面路由 /topics /start /active /done 必须在 /:id 之前注册，
//   否则 /:id 会把它们当 id 吃掉。
function researchAuth(req) {
  const token = (req.query && req.query.token) || (req.body && req.body.token) || '';
  return workshopAuth(token);
}
app.get('/api/workshop/research/topics', (req, res) => {
  const auth = researchAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  res.json({ ok: true, items: workshop.researchTopics() });
});
app.post('/api/workshop/research/start', (req, res) => {
  const auth = researchAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  const r = workshop.researchStart(auth.player, req.body, Date.now());
  if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
  // 扣了真实资源：落盘玩家（在线即活对象，离线即 loadPlayerSafe 出的存档对象）
  world.savePlayer(auth.player);
  res.json({ ok: true, research: r.research });
});
app.get('/api/workshop/research/active', (req, res) => {
  const auth = researchAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  res.json(workshop.researchActive(auth.player, Date.now()));
});
app.get('/api/workshop/research/done', (req, res) => {
  const auth = researchAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  res.json(workshop.researchDone(auth.player));
});
app.get('/api/workshop/research/:id', (req, res) => {
  const auth = researchAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  const r = workshop.researchGet(auth.player, req.params.id, Date.now());
  if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
  res.json(r);
});
app.post('/api/workshop/research/:id/collect', (req, res) => {
  const auth = researchAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  const r = workshop.researchCollect(auth.player, req.params.id, Date.now());
  if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
  res.json(r);
});

// ============ 知识库（W4）：十一门学科引路入门 + 查阅活跃度 ============
// GET  /api/workshop/knowledge          —— 学科列表 + 个人最近查阅 + 全局最近查阅 + 活跃度（token 门禁，读无副作用）
// POST /api/workshop/knowledge/view     —— 记录一次查阅事件（token 门禁，有副作用写盘）
// GET  /api/workshop/knowledge/:id/doc  —— 读取单篇学科文档 md 原文（token 门禁，读无副作用）
function knowledgeAuth(req) {
  const token = (req.query && req.query.token) || (req.body && req.body.token) || '';
  return workshopAuth(token);
}
app.get('/api/workshop/knowledge', (req, res) => {
  const auth = knowledgeAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  res.json({ ok: true, data: workshop.knowledgeList(auth.player) });
});
app.post('/api/workshop/knowledge/view', (req, res) => {
  const auth = knowledgeAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  const r = workshop.knowledgeView(auth.player, req.body && req.body.subjectId, Date.now());
  if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
  res.json({ ok: true });
});
app.get('/api/workshop/knowledge/:id/doc', (req, res) => {
  const auth = knowledgeAuth(req);
  if (!auth.ok) return res.status(401).json({ ok: false, reason: auth.reason });
  const r = workshop.knowledgeDoc(req.params.id);
  if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
  res.json({ ok: true, data: r });
});

// ============ Socket：纯文字指令交互 ============
// socket.data.playerId 绑定角色；一个连接 = 一个玩家角色
io.on('connection', (socket) => {
  console.log(`[+] ${socket.id} 已连接`);

  /**
   * 玩家层 · 记事簿的可见性门禁 —— **只看身份与在线态，绝不读薄子里的文本**。
   * 这是记事簿唯一的不变量（`AGENTS.md`）允许的例外之②：判断"要不要显示"。
   * 用 `peekIdentity`（无副作用）而不是 `claimIdentity`：后者会给未知 token 建记录，
   * 于是"随便发个 token 来问事"就能往身份层里灌垃圾。
   */
  function notebookGate(token) {
    const rec = identities.peekIdentity(token);
    if (!rec) return { ok: false, reason: 'no_identity' };
    const p = rec.livingCharacterId
      ? (world.state.players.get(rec.livingCharacterId) || loadPlayerSafe(rec.livingCharacterId))
      : null;
    return notebook.canAccess({ living: rec.livingCharacterId || null }, p);
  }

  /** 执行一条记事簿指令并广播结果（两条入口共用：指令框拦截 / 入口页薄子面板） */
  function runNotebook(socket, text, token, ack) {
    const t = (typeof token === 'string' && token.trim()) ? token.trim() : (socket.data.token || null);
    const parsed = notebook.parseCommand(text);
    if (!parsed) return false;                    // 不是薄子指令 ⇒ 交回世界层
    const gate = t ? notebookGate(t) : { ok: false, reason: 'no_identity' };
    // 身份层里查不到这个 token ⇒ 当"没有主"处理（不要拿一个不认识的身份去开门，
    // 否则任何随手编的 token 都能在玩家层里留下无主的薄子）。
    const res = notebook.execute(parsed, gate.reason === 'no_identity' ? null : t, gate.ok);
    socket.emit('notebook:update', res);
    if (typeof ack === 'function') ack({ ok: !!res.ok, notebook: true, error: res.error || null });
    return true;
  }

  // 身份认领：client 连上后 emit { token|null }；server 查/建身份，回活角色与已故名录
  socket.on('identity:claim', ({ token } = {}, ack) => {
    // 公共摘要层（identityClaim）：与工作室 REST /api/identity/claim 完全同口径
    const sum = identityClaim.claimSummary(token);
    socket.data.token = sum.token;   // 玩家层（记事簿）要它；后续 player:enter 也复用
    if (typeof ack === 'function') ack({
      ok: true, token: sum.token, living: sum.living,
      // 内部测试入口：仅当 config.test.enabled 时下发固定密钥，前端据此显示「载入测试密钥」
      testKey: sum.testKey,
      // 【死了白死 · 报告 §11.4】白名单下发：只有 名字 / 分工 / 失去踪迹的方向 / 时间。
      //   ⛔ 曾经回传的是整条记录（含 `epitaph` 里的凶手名 + `cause`）⇒ 入口页的碑文列表
      //      等于一个公开的红名榜 + 死因表。用户第四轮已否掉。
      deceased: sum.deceased
    });
  });

  // 凭密钥回来：只读探测某串密钥是否已知（用 peekIdentity，**不建号**——未知密钥直接告知对不上，
  //   绝不静默新建身份。密钥丢了就是丢了，荒原不提供找回。）
  socket.on('identity:probe', ({ token } = {}, ack) => {
    // 公共探测层（identityClaim）：与工作室 REST /api/identity/probe 同口径
    const sum = identityClaim.probeSummary(token);
    if (typeof ack === 'function') ack({
      ok: true, exists: sum.exists, token: sum.token,
      living: sum.living, message: sum.message, deceased: sum.deceased
    });
  });

  // 引导步完成时授予技能 / 工艺知识（系统代族长；非面对面教学流）
  function applyTutorialGrant(player, doneStepId) {
    if (!player || !doneStepId) return;
    const g = tutorial.grantForStep(doneStepId);
    if (!g) return;
    if (g.type === 'skill') skills.grantSkill(player, g.key, skills.SYSTEM_TEACHER);
    else if (g.type === 'craft') skills.setCraftTaught(player, g.key, skills.SYSTEM_TEACHER);
    world.savePlayer(player);
  }

  // ---- 登录门禁 / 分工提示：两个可复用的小工具（放在事件注册之前，供下面复用）----

  // 登录门禁：把"当前该读的那一份"推给客户端。
  //   ⚠️ 抽出来的原因：门禁遮罩可能被客户端关掉（重连兜底 / 掉线重来 / 漏收事件），
  //      而服务端 pendingRead 还在 —— 那之后所有指令都被拒，玩家没有任何 UI 可读 → 死锁。
  //      抽出后，凡是"指令被门禁挡下"的地方都能重新推一次门禁，流程自己接得回来。
  function emitReportGate(sock, pr) {
    if (!pr) return;
    const token = sock && sock.data ? sock.data.token : null;
    sock.emit('report:gate', pr.step === 'session'
      ? { step: 'session', index: 1, total: pr.total, session: pr.session }
      : {
          step: 'briefing',
          index: pr.total > 1 ? 2 : 1,
          total: pr.total,
          briefing: notebook.hasAny(token) ? { ...pr.briefing, notebookHint: notebook.T.briefHint } : pr.briefing
        });
  }

  // 分工提示（P4）：引导收尾 / 转职后置位 → 弹分工遮罩。
  //   ⚠️ 每条连接只提示一次（socket.data.rolePrompted）——防止"每敲一条指令都弹一遍"的鬼打墙；
  //      同时补"漏提示"的兜底：只要引导已收尾且还没定过分工，睁眼 / 读完报告 / 任一指令后都会补一次。
  //      roleChosen 一旦落定就再也不会问（「转职」走另一条线，不受这个开关影响）。
  function maybePromptRole(sock, player) {
    // ⛔ 临时禁掉引导收尾的分工选择弹窗：职业选择 UI 有 bug 待修
    //    恢复时：删掉下面这行 return false，让条件判断继续走
    return false;
    // --- 原逻辑（禁掉） ---
    if (!player || player.roleChosen) return false;
    if (!(player.tutorial && player.tutorial.finished)) return false;
    if (sock.data && sock.data.rolePrompted) return false;
    if (sock.data) sock.data.rolePrompted = true;
    sock.emit('role:prompt', { current: player.role });
    return true;
  }

  // 进入世界：建立角色 / 角色回归（playerId 由客户端 localStorage 持久化；新建走 token）
  // 【命名系统】新建角色只选 avatar + gender，不输入名字（name=null，由族人称呼）
  socket.on('player:enter', ({ playerId, avatar, gender, token } = {}, ack) => {
    const result = world.enterWorld(socket, { playerId, avatar, gender, token });
    if (!result.ok) {
      if (typeof ack === 'function') ack(result);
      return;
    }
    socket.data.playerId = result.player.id;
    socket.join('world');
    // 身份 token 回填：记事簿等**玩家层**功能需要它。
    //   优先用客户端这次带来的；缺了就反查（"断线重连后自动回归"与"回到荒原"两条路径
    //   都不会再带 token —— 前者根本不重发 identity:claim，后者只发 playerId）。
    if (typeof token === 'string' && token.trim()) socket.data.token = token.trim();
    if (!socket.data.token) socket.data.token = identities.findTokenByCharacter(result.player.id) || null;
    // 【登录门禁（v0.7.20 · 用户定案）】带未读报告回归 → 先不发"上线广播"，
    //   按顺序发报告（上一趟的交代 → 生存日志），读完最后一份才真正睁眼
    //   （由 report:read 的 done 分支补发 player:you / world:report / roster）。
    if (result.pendingRead) {
      emitReportGate(socket, result.pendingRead);
      if (typeof ack === 'function') ack({ ok: true, isNew: false, playerId: result.player.id, gate: true });
      return;
    }
    // 新玩家：初始化新手引导
    if (result.isNew) {
      const p = world.state.players.get(result.player.id);
      p.tutorial = tutorial.initTutorial();
      world.savePlayer(p);
      const curStep = tutorial.getCurrentStep(p.tutorial);
      socket.emit('tutorial:update', {
        finished: false,
        currentStep: curStep ? { id: curStep.id, step: curStep.step, title: curStep.title, hint: curStep.hint } : null,
        rewardText: '',
        completedSteps: p.tutorial.completedSteps,
        totalSteps: tutorial.TUTORIAL_STEPS.length,
        allSteps: tutorial.getAllSteps(),
      });
    } else if (result.player.tutorial && !result.player.tutorial.finished) {
      // 老玩家回归且引导未完成：继续显示
      const curStep = tutorial.getCurrentStep(result.player.tutorial);
      socket.emit('tutorial:update', {
        finished: false,
        currentStep: curStep ? { id: curStep.id, step: curStep.step, title: curStep.title, hint: curStep.hint } : null,
        rewardText: '',
        completedSteps: result.player.tutorial.completedSteps,
        totalSteps: tutorial.TUTORIAL_STEPS.length,
        allSteps: tutorial.getAllSteps(),
      });
    }
    // 推送角色信息（含持久化 id，客户端存 localStorage）
    // ⚠️ 把步速/比例尺一并下发，前端冻结栏「回家预计时间」与「步速」不再写死常量（单一来源：config.newbie.walkPacePxPerSec）
    socket.emit('player:you', {
      ...result.player, shelter: world.getShelter(),
      walkPacePxPerSec: CONFIG.config.newbie?.walkPacePxPerSec || 0.2222,
      pxPerMeter: explore.PX_PER_METER
    });
    // 初始 / 回归可视范围报告（含生存状态与经验地图）
    // ⚠️ 与下面三处 world:report **必须同形状**：扁平 { tactical, survival, life, marks, shelter }。
    //    客户端 world:report 处理器读的正是顶层 data.life / data.shelter；
    //    这里若只发 result.report（它天然是扁平的 {tactical,survival}），life/shelter 就是 undefined。
    //    形状一致性由 `server/_verify/_verify_contract.js` 【2】钉住。
    socket.emit('world:report', {
      ...result.report,
      life: result.player.life, marks: result.player.marks, shelter: world.getShelter()
    });
    // 生存简报（育婴日志）
    if (result.briefing) {
      // 【玩家记事簿 · 报告 §4.4 曝光点】回归简报上附一句"你走之前留下过一段话"。
      //   ⚠️ 这里用的是 `hasAny()` —— 它**只回布尔**，简报永远不知道薄子里写了什么。
      //      这正是那条不变量的例外之③（存在性判断），别改成把条目内容塞进简报。
      socket.emit('life:briefing', notebook.hasAny(socket.data.token)
        ? { ...result.briefing, notebookHint: notebook.T.briefHint }
        : result.briefing);
      // 离线期间的托管记录，记入 offline 日志
      world.appendLog(result.player.id, 'offline', (result.briefing.summary || '托管简报') + ' ' + (result.briefing.timeline || []).map(t => t.text).join(' / '));
    }
    // 离线期间的荒原变迁提醒
    for (const n of (result.notices || [])) socket.emit('world:notice', n);
    // 全局在线名册
    io.emit('world:roster', roster());
    // 兜底：引导已收尾却没定过分工（末步也可能由神经元 / 世界推进完成，没走指令那条线）→ 补一次提示
    maybePromptRole(socket, world.state.players.get(result.player.id));
    console.log(`[enter] ${result.player.name}（${result.player.role}）${result.isNew ? '新生' : '回归'}，在线 ${roster().filter(p => p.online).length} / 角色 ${roster().length}`);
    if (typeof ack === 'function') ack({ ok: true, isNew: result.isNew, playerId: result.player.id });
  });

  // 登录门禁：玩家读完一份报告 → 服务端推进；读完最后一份 → 真正睁眼（补发上线广播）
  socket.on('report:read', ({ which } = {}, ack) => {
    const playerId = socket.data.playerId;
    if (!playerId) {
      if (typeof ack === 'function') ack({ ok: false, error: '请先建立角色' });
      return;
    }
    const result = world.advanceReportGate(playerId, which);
    if (!result.ok) {
      if (typeof ack === 'function') ack({ ok: false, error: result.error });
      return;
    }
    if (result.next) {
      socket.emit('report:gate', result.next);
      if (typeof ack === 'function') ack({ ok: true, next: true });
      return;
    }
    // done：真正睁眼 —— 补发 player:enter 本该发的广播
    const p = world.state.players.get(playerId);
    if (p) {
      if (p.tutorial && !p.tutorial.finished) {
        const curStep = tutorial.getCurrentStep(p.tutorial);
        socket.emit('tutorial:update', {
          finished: false,
          currentStep: curStep ? { id: curStep.id, step: curStep.step, title: curStep.title, hint: curStep.hint } : null,
          rewardText: '',
          completedSteps: p.tutorial.completedSteps,
          totalSteps: tutorial.TUTORIAL_STEPS.length,
          allSteps: tutorial.getAllSteps(),
        });
      }
      socket.emit('player:you', {
        ...result.player, shelter: world.getShelter(),
        walkPacePxPerSec: CONFIG.config.newbie?.walkPacePxPerSec || 0.2222,
        pxPerMeter: explore.PX_PER_METER
      });
      socket.emit('world:report', {
        ...result.report, life: p.life, marks: p.marks, shelter: world.getShelter()
      });
      // 离线期间的托管记录，记入 offline 日志
      if (result.briefing) {
        world.appendLog(playerId, 'offline', (result.briefing.summary || '托管简报') + ' ' + (result.briefing.timeline || []).map(t => t.text).join(' / '));
      }
      // 读完简报睁眼：若引导已收尾却还没定分工，这里补一次提示（否则睁眼后没有下文，看着像流程卡住）
      maybePromptRole(socket, p);
    }
    for (const n of (result.notices || [])) socket.emit('world:notice', n);
    io.emit('world:roster', roster());
    if (typeof ack === 'function') ack({ ok: true, done: true });
  });

  // 文字指令：观察 / 向东走1小时 托管 / 采集 / 捕鱼 / 搜索 / 说 / 记录 / 停止 / 帮助
  socket.on('player:command', ({ text } = {}, ack) => {
    // 【玩家层 · 记事簿（v0.7.18）】★ 必须在 `world.command()` **之前**拦截。
    //   为什么在最前：`world.command` 末尾有一段**很宽**的方向解析（含"东/南/西/北"就当移动），
    //   本项目"菜单写了没接"的复发病根因全是它 ⇒ 任何带自由文本的新指令都必须早于它 return。
    //   记事簿干脆**不进世界层**（它属于玩家层，世界层不认识它）。
    //   附带好处：角色不在世上（离线托管中 / 还没进世界）时，这一条照样能用。
    if (runNotebook(socket, text, null, ack)) return;

    const playerId = socket.data.playerId;
    if (!playerId) {
      if (typeof ack === 'function') ack({ ok: false, error: '请先建立角色' });
      return;
    }
    const result = world.command(playerId, text);

    // 指令审计（Phase 1b）：每条经过 world.command 的指令都追加一行 JSON-Line
    //   （记事簿不走 world.command，有自己的玩家层语义，不归此处审计）
    try {
      const _p = world.state.players.get(playerId);
      audit.appendLog({
        ts: Date.now(),
        playerId,
        playerName: _p?.name || '',
        rawCmd: String(text || '').trim(),
        ok: !!result.ok,
        action: result.action || '',
        error: result.error || '',
        brief: (result.message || result.help || result.title || '').trim()
      });
    } catch {}

    // L0 行为采集（神经元管线）：与 audit 并列，但**绝不带 rawCmd/text**——
    //   audit 是运维排障用（带原文），behavior-log 是神经元分析用（只记动作类型+情境指纹）。
    //   D1：action 经 mapWorldAction 把宽伞 'scout' 按 title 二级分流成规范枚举；
    //   失败时只透传 ≤40 字短码（record 内白名单截断，不抄 message 全文）。
    //   D2：补 nearby 情境指纹——之前 p.nearby 恒 undefined ⇒ nearbyOf 全 false。
    //       现在每次指令时现算（浆果/水源/兽群/火堆在不在身边），不存盘、不进 savePlayer。
    try {
      const _bp = world.state.players.get(playerId);
      if (_bp) {
        // —— nearby 指纹（粗粒度空间查询，半径取"几步内"）——
        const R_NEAR = 30;  // px ≈ 150m
        const _nx = _bp.x || 0, _ny = _bp.y || 0;
        // 浆果/灌木
        const _berry = (world.state.resources || []).some(r =>
          (r.subtype === 'berry' || r.subtype === 'bush') &&
          (r.stock == null || r.stock > 0) &&
          Math.hypot((r.x || 0) - _nx, (r.y || 0) - _ny) <= R_NEAR);
        // 泉水
        const _spring = (world.state.resources || []).some(r =>
          r.subtype === 'spring' &&
          Math.hypot((r.x || 0) - _nx, (r.y || 0) - _ny) <= R_NEAR);
        // 兽群（1.5x 半径——动静大）
        const _herd = !!(fauna.state && Array.isArray(fauna.state.herds) &&
          fauna.state.herds.some(h => !h.gone && h.count > 0 &&
            Math.hypot((h.x || 0) - _nx, (h.y || 0) - _ny) <= R_NEAR * 1.5));
        // 火堆
        const _fire = smoke.nearby(_nx, _ny, R_NEAR, ['fire']).length > 0;
        _bp.nearby = { berry: _berry, herd: _herd, spring: _spring, fire: _fire };
      }
      behaviorLog.record(
        _bp,
        behaviorLog.mapWorldAction(result),
        !!result.ok,
        { err: result.ok ? '' : String(result.error || '') }
      );
    } catch {}

    // 新手引导：指令后检查是否推进进度
    const player = world.state.players.get(playerId);
    if (player && player.tutorial && !player.tutorial.finished) {
      const tutResult = tutorial.onCommand(player.tutorial, text);
      if (tutResult.advanced) {
        // 授予本步对应的技能 / 工艺知识（系统代族长）
        const doneStepId = player.tutorial.completedSteps[player.tutorial.completedSteps.length - 1];
        applyTutorialGrant(player, doneStepId);
        // 新手引导 bootstrap：step 2 完成时给玩家注入 home 周围的 confirmed 点
        if (doneStepId === 'know_home') world.bootstrapPlayerMap(player);
        // ✅ 每步完成 → 把当前位置推私有地图 confirmed + 给下一步注入 suspected 方向提示
        const nextStepId = tutResult.step ? tutResult.step.id : null;
        try { world.recordTutorialStepLocation(player, doneStepId, nextStepId); } catch (err) { console.warn(`[tutorial-map] record failed: ${err.message}`); }
        // ⚠️ 必须加 `!player.roleChosen`（v0.7.19）：引导**可以整段重走**（「请教 引导」，
        //   族中长者常驻）—— 没这道门，一个走了三趟荒原的老玩家重走一遍引导，
        //   照样会被当成新人再问一次"你在族里干什么"。分工是"定过就不该再问"的东西。
        //   （「转职」是玩家主动要改，走的是另一条路 —— 那条**不该**被这道门挡住。）
        if (tutResult.completed && !player.roleChosen) player._promptRole = true;
        const nextStep = tutResult.step
          ? { id: tutResult.step.id, step: tutResult.step.step, title: tutResult.step.title, hint: tutResult.step.hint }
          : null;
        socket.emit('tutorial:update', {
          finished: tutResult.completed,
          currentStep: nextStep,
          rewardText: tutResult.rewardText,
          completedSteps: player.tutorial.completedSteps,
          totalSteps: tutorial.TUTORIAL_STEPS.length,
          allSteps: tutorial.getAllSteps(),
        });
      }
    }

    // 「请教 引导」（v0.7.19）：新手引导**整段重走**（族中长者常驻，这一步永久作数）。
    //   世界层已经把 `player.tutorial` 重置回第一步 —— 必须把**重置后**的状态推回前端，
    //   否则只有服务端在走，玩家手里的引导卡片还停在"已结束"，点了也没反应。
    //   ⚠️ 不能图省事复用上面那块"按步推进"：那是"又走了一步"（`completedSteps` 递增），
    //      这是"整段回到开头"（`completedSteps` 清空）—— 混用会让前端进度点一直全亮。
    if (result.action === 'tutorial_restart' && player && player.tutorial) {
      const step = tutorial.getCurrentStep(player.tutorial);
      socket.emit('tutorial:update', {
        finished: !!player.tutorial.finished,
        currentStep: step ? { id: step.id, step: step.step, title: step.title, hint: step.hint } : null,
        rewardText: null,
        completedSteps: player.tutorial.completedSteps,
        totalSteps: tutorial.TUTORIAL_STEPS.length,
        allSteps: tutorial.getAllSteps(),
      });
    }

    if (result.report) socket.emit('world:report', { ...result.report, life: result.life, marks: result.marks, shelter: world.getShelter() });
    if (result.help) socket.emit('world:help', { text: result.help, menu: result.menu || null });
    if (result.action === 'move' || result.action === 'gaze' || result.action === 'task_started') {
      // 坐标/朝向变更 → 同步客户端 me 对象（SceneEngine / map 相机都靠它刷新）
      const pAfter = world.state.players.get(playerId);
      if (pAfter) {
        socket.emit('player:you', {
          id: pAfter.id, x: pAfter.x, y: pAfter.y, facing: pAfter.facing,
          shelter: world.getShelter(), task: pAfter.task || null,
          walkPacePxPerSec: explore.PX_PER_METER / 5 / 60,
          pxPerMeter: explore.PX_PER_METER
        });
      }
    }
    if (result.message) { socket.emit('world:message', { text: result.message }); world.appendLog(playerId, 'online', result.message); }
    if (result.action === 'scout') {
      socket.emit('world:scout', { title: result.title, lines: result.lines });
      world.appendLog(playerId, 'online', (result.title || '') + ' ' + (result.lines || []).join(' / '));
    }
    // F1 状态机详情卡（docs/06）：key → 文本块，前端渲染为详情面板
    if (result.card) socket.emit('world:detail', result.card);
    if (result.action === 'task_started') socket.emit('world:task_started', { task: result.task });
    // 【这一趟 · 交代】(v0.7.19)：
    //   · 主动歇下（「托付族里」）→ 弹「歇下」卡片（mode='left'）+ 名册变更；
    //   · 「报告」回看 → 同一张卡片（mode='review'）。
    //   两条共用一个事件，前端只写一套渲染；`mode` 决定它是盖住屏幕的卡片还是终端里的一栏。
    //   ⚠️ `lines` / `mode` 必须有（前端靠它们判断"有交代"还是"还没歇下过"），
    //      这条由 `_verify_contract.js` 第②层钉住。
    if (result.action === 'left_world' && result.card) {
      socket.emit('session:report', {
        mode: 'left', at: result.card.at, title: result.card.title,
        lines: result.card.lines || [], note: null
      });
      io.emit('world:roster', roster());
    } else if (result.action === 'session_report') {
      socket.emit('session:report', {
        mode: 'review', at: result.at || null, title: result.title || '',
        lines: result.lines || [], note: result.note || null
      });
    }
    // 聊天广播：说者本人也会收到自己的话（统一呈现）
    if (result.action === 'chat') io.emit('world:chat', result.chat);
    // 世界级公告（如投放滚石的轰鸣）：全体在线族人都能听到
    if (result.worldNotice) io.emit('world:notice', result.worldNotice);
    // ⛔ 落坑事件**不做**全族播报（作者定案 2026-09-26，QQ-8）：
    //    "我们对游戏内的各种资源的控制，都源自玩家自己的侦查"——一头巨兽掉进谁挖的坑，
    //    是**世界内部发生的事**，不是全族都该知道的新闻。知道了却走不过去，等于凭空送信息。
    //    玩家的自有途径：走到坑边敲「查看陷坑」（world.checkPitCmd 读困兽），或「下一步」要一句下一步。
    //    ⚠️ 仍在跑的副作用不能跟着删：checkHerdPitCollisions 负责生成困兽 / 开围困战役 / 坑转破损。
    if (result.action === 'harvest' || result.action === 'drink' || result.action === 'record' || result.action === 'fish' || result.action === 'search' || result.huntRoleChanged) {
      io.emit('world:roster', roster());
    }
    // 分工选择提示（P4）：转职 / 引导收尾置位后，推前端弹出分工选择
    // ⛔ 临时禁掉：职业选择 UI 有 bug 待修。roleChosen 标记仍落盘，恢复时取消注释 emit
    if (player && player._promptRole) {
      player._promptRole = false;
      world.savePlayer(player);
      // socket.emit('role:prompt', { current: player.role });  // 临时禁掉
      if (socket.data) socket.data.rolePrompted = true;
    } else {
      // 兜底：引导已收尾却没定过分工（末步若由神经元 / 世界推进完成，就走不到上面那条线）→ 补一次
      maybePromptRole(socket, player);  // 已在函数内 return false 禁掉
    }
    // 门禁自愈：指令被门禁挡下时，把"当前该读的那份"重新推一次。
    //   否则遮罩一旦被关掉（重连兜底 / 漏收事件），玩家没有任何入口把报告读完，
    //   而所有指令又都被 world.command 挡着 —— 流程死锁。这里让门禁自己接回来。
    if (result && result.gateBlocked && player && player.pendingRead) emitReportGate(socket, player.pendingRead);
    if (typeof ack === 'function') ack(result);
  });

  // 玩家层 · 记事簿：入口页薄子面板走这条独立通道。
  //   为什么不复用 player:command？因为薄子**要在"还没进世界"时就能用**——
  //   那正是"角色离线托管中"的窗口，也正是它唯一合法的可读可写时刻（报告 §4.1）。
  //   两条入口（指令框 / 本事件）共用 `runNotebook`，门禁与文案只有一份实现。
  socket.on('notebook:cmd', ({ token, text } = {}, ack) => {
    if (!runNotebook(socket, text, token, ack) && typeof ack === 'function') {
      ack({ ok: false, error: notebook.T.usage });
    }
  });

  // —— 私有地图编辑器：playerNotes 增删改 ——
  socket.on('player:mapNote', (payload = {}, ack) => {
    const pid = socket.data.playerId;
    const player = pid ? world.state.players.get(pid) : null;
    if (!player) { if (typeof ack === 'function') ack({ ok: false, error: '还没进世界' }); return; }
    if (!player.marks.playerNotes) player.marks.playerNotes = [];
    const notes = player.marks.playerNotes;
    if (payload.action === 'add') {
      if (!payload.name || !payload.name.trim()) { if (typeof ack === 'function') ack({ ok: false, error: '没给名字' }); return; }
      const note = {
        id: 'pn_' + notes.length + '_' + Date.now(),
        type: 'player_note',
        x: Math.round(payload.x), y: Math.round(payload.y),
        name: payload.name.trim().slice(0, 12),
        note: (payload.note || '').trim().slice(0, 60),
        symbol: payload.symbol || 'note',
        ts: Date.now()
      };
      notes.push(note);
      world.savePlayer(player);
      if (typeof ack === 'function') ack({ ok: true, note });
      // —— 新手引导：放标记 = 完成 step 2（know_home）的替代触发 ——
      if (player.tutorial && !player.tutorial.finished) {
        const tutResult = tutorial.onCommand(player.tutorial, '__map_note_added__');
        if (tutResult.advanced) {
          const doneStepId = player.tutorial.completedSteps[player.tutorial.completedSteps.length - 1];
          applyTutorialGrant(player, doneStepId);
          // GUI 放标记也可能完成 step 2
          if (doneStepId === 'know_home') world.bootstrapPlayerMap(player);
          socket.emit('tutorial:update', {
            finished: false,
            rewardText: tutResult.rewardText,
            completedSteps: player.tutorial.completedSteps,
            totalSteps: tutorial.TUTORIAL_STEPS.length,
            allSteps: tutorial.getAllSteps(),
          });
        }
      }
    } else if (payload.action === 'update') {
      const idx = notes.findIndex(n => n.id === payload.id);
      if (idx < 0) { if (typeof ack === 'function') ack({ ok: false, error: '找不到那条标记' }); return; }
      if (payload.name) notes[idx].name = payload.name.trim().slice(0, 12);
      if (payload.note !== undefined) notes[idx].note = payload.note.trim().slice(0, 60);
      if (payload.symbol) notes[idx].symbol = payload.symbol;
      world.savePlayer(player);
      if (typeof ack === 'function') ack({ ok: true, note: notes[idx] });
    } else if (payload.action === 'delete') {
      const before = notes.length;
      player.marks.playerNotes = notes.filter(n => n.id !== payload.id);
      if (player.marks.playerNotes.length < before) world.savePlayer(player);
      if (typeof ack === 'function') ack({ ok: true });
    } else {
      if (typeof ack === 'function') ack({ ok: false, error: '未知操作' });
    }
  });

  // 工作室 · 只读知识橱窗（登录后、角色离线托管时打开）。

  // 途中发现的决断：继续 / 采集 / 饮水 / 记录 / 停止
  socket.on('player:confirm', ({ choice } = {}, ack) => {
    const playerId = socket.data.playerId;
    if (!playerId) return;
    const result = world.confirmEvent(playerId, choice);
    if (result.report) socket.emit('world:report', { ...result.report, life: result.life, marks: result.marks, shelter: world.getShelter() });
    if (result.message) socket.emit('world:message', { text: result.message });
    if (typeof ack === 'function') ack(result);
  });

  // 取消托管
  socket.on('player:cancel', (_p, ack) => {
    const playerId = socket.data.playerId;
    if (!playerId) return;
    const result = world.cancelTask(playerId);
    if (result.report) socket.emit('world:report', { ...result.report, life: result.life, marks: result.marks, shelter: world.getShelter() });
    if (result.message) socket.emit('world:message', { text: result.message });
    socket.emit('world:task_ended', {});
    if (typeof ack === 'function') ack(result);
  });

  // 选定 / 转换分工（P4）：引导收尾或「转职」后由前端弹出选择，这里落定
  socket.on('player:chooseRole', ({ role } = {}, ack) => {
    const playerId = socket.data.playerId;
    if (!playerId) { if (typeof ack === 'function') ack({ ok: false, error: '请先建立角色' }); return; }
    const r = world.setRole(playerId, role);
    if (!r.ok) { if (typeof ack === 'function') ack(r); return; }
    const p = world.state.players.get(playerId);
    const result = { player: world.publicPlayer(p) };
    socket.emit('player:you', {
      ...result.player, role: p.role, shelter: world.getShelter(),
      walkPacePxPerSec: CONFIG.config.newbie?.walkPacePxPerSec || 0.2222,
      pxPerMeter: explore.PX_PER_METER
    });
    io.emit('world:roster', roster());
    if (typeof ack === 'function') ack({ ok: true, role: p.role });
  });

  // ============================================================
  // 命名系统 socket 事件（观察—称呼—认领）
  // ============================================================
  // 给范围内玩家（与 target 相距 ≤30px 的在线者）发事件
  function emitToRange(target, event, payload) {
    for (const p of world.state.players.values()) {
      if (!p.online || !p.socket) continue;
      const dx = p.x - target.x, dy = p.y - target.y;
      if (dx * dx + dy * dy <= 30 * 30) p.socket.emit(event, payload);
    }
  }
  // 给范围内玩家发事件——**接受任意 rangePx**（虎啸=400px≈2km，鹿鸣=80px≈400m）
  // 用于动物发声广播（原始人耳朵能听到几公里外的虎啸，但鹿鸣只能闻到身边几百米）
  function emitToRangeScaled(target, rangePx, event, makePayload) {
    const r2 = rangePx * rangePx;
    for (const p of world.state.players.values()) {
      if (!p.online || !p.socket) continue;
      const dx = p.x - target.x, dy = p.y - target.y;
      if (dx * dx + dy * dy <= r2) {
        // makePayload 允许按目标玩家位置自定义 payload（填充方位 {dir}）
        const payload = typeof makePayload === 'function' ? makePayload(p, Math.hypot(dx, dy)) : makePayload;
        if (payload) p.socket.emit(event, payload);
      }
    }
  }

  // 推荐称呼：基于目标的观察特征 + 词源池给 3-5 个候选
  socket.on('name:recommend', ({ targetId } = {}, ack) => {
    const meId = socket.data.playerId;
    if (!meId) { if (typeof ack === 'function') ack({ ok: false, error: '请先建立角色' }); return; }
    const me = world.state.players.get(meId);
    const target = world.state.players.get(targetId);
    if (!me || !target) { if (typeof ack === 'function') ack({ ok: false, names: [] }); return; }
    const names = naming.recommendNames(me, target);
    if (typeof ack === 'function') ack({ ok: true, names });
  });

  // 提议称呼：过滤 + 距离 + 去重，写入 target.naming.pending，并向 target 发 name:proposed
  socket.on('name:propose', ({ targetId, name } = {}, ack) => {
    const meId = socket.data.playerId;
    if (!meId) { if (typeof ack === 'function') ack({ ok: false, error: '请先建立角色' }); return; }
    const me = world.state.players.get(meId);
    const target = world.state.players.get(targetId);
    if (!me || !target) { if (typeof ack === 'function') ack({ ok: false, error: '找不到这个族人。' }); return; }
    const r = naming.proposeName(me, target, name);
    if (!r.ok) { if (typeof ack === 'function') ack(r); return; }
    // 通知被喊者
    if (target.socket) {
      target.socket.emit('name:proposed', {
        fromId: me.id,
        fromAvatar: me.avatar || 'walker',
        fromGender: me.gender || 'male',
        name: String(name).trim(),
        observation: naming.describeTargetBrief(target),
      });
    }
    // 提议后立刻查群体共识（同区域≥50% 提议同一称呼 → 事实生效）
    const nearby = [...world.state.players.values()].filter(p => {
      const dx = p.x - target.x, dy = p.y - target.y;
      return dx * dx + dy * dy <= 60 * 60;
    });
    const consensusName = naming.checkConsensus(target, nearby);
    if (consensusName) {
      world.savePlayer(target);
      emitToRange(target, 'name:consensus', { targetId: target.id, name: consensusName });
      io.emit('world:roster', roster());
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  // 认领 / 否认：accept=true 认领，accept=false 否认
  socket.on('name:claim', ({ fromId, name, accept } = {}, ack) => {
    const meId = socket.data.playerId;
    if (!meId) { if (typeof ack === 'function') ack({ ok: false, error: '请先建立角色' }); return; }
    const me = world.state.players.get(meId);   // me 是被喊者本人
    if (!me) { if (typeof ack === 'function') ack({ ok: false, error: '找不到你。' }); return; }
    if (accept) {
      const r = naming.claimName(me, fromId, name);
      if (!r.ok) { if (typeof ack === 'function') ack(r); return; }
      world.savePlayer(me);
      // 范围内所有人收到 name:claimed
      emitToRange(me, 'name:claimed', { targetId: me.id, name: r.name });
      io.emit('world:roster', roster());
      if (typeof ack === 'function') ack({ ok: true, name: r.name });
    } else {
      naming.denyName(me, fromId, name);
      world.savePlayer(me);
      // 通知提议者
      const proposer = world.state.players.get(fromId);
      if (proposer && proposer.socket) {
        proposer.socket.emit('name:denied', { targetId: me.id, name });
      }
      if (typeof ack === 'function') ack({ ok: true });
    }
  });

  // 断线：角色保留在世界中（位置/状态存档），下次回归
  // 守卫：只有当前绑定该角色的连接断开才离场（多标签页顶替后旧连接断开不误删）
  socket.on('disconnect', () => {
    const playerId = socket.data.playerId;
    const holder = playerId ? world.state.players.get(playerId) : null;
    if (playerId && (!holder || holder.socket === socket)) {
      const p = world.leaveWorld(playerId);
      if (p) console.log(`[-] ${p.name} 离开世界（角色留世托管），在线 ${roster().filter(x => x.online).length} / 角色 ${roster().length}`);
      io.emit('world:roster', roster());
    }
  });
});


// 兜底：身份指向的活角色若不在内存，从存档读出来供 claim 摘要
const { dataRoot: _dataRoot } = require('./_dataRoot');
function loadPlayerSafe(id) {
  try {
    const f = require('path').join(_dataRoot(), 'world', 'players', id.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
    if (!require('fs').existsSync(f)) return null;
    return JSON.parse(require('fs').readFileSync(f, 'utf8'));
  } catch (e) { return null; }
}

// —— 把 (dx, dy) 转成相对方位词（左/右/前/后）——
// 玩家面向 me.facing，兽群在玩家的哪个方位
function dirFromDxdy(dx, dy, facing = null) {
  // 先算绝对方位
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  // dx=dy=0 → 没方向
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return '';
  // 简化版：按 8 扇区返回方位词（不依赖玩家 facing——因为声响是环境音，不说"你左边"，说"XX 方"）
  const dirs = ['东', '东南', '南', '西南', '西', '西北', '北', '东北'];
  const idx = Math.round((angle + 360) / 45) % 8;
  return dirs[idx];
}

function roster() {
  return [...world.state.players.values()].map(p => ({
    id: p.id, name: p.name, role: p.role,
    avatar: p.avatar || 'walker', gender: p.gender || 'male',
    claimedName: (p.naming && p.naming.claimedName) || null,
    x: Math.round(p.x), y: Math.round(p.y),
    online: !!p.online,
    caretakerMode: p.online ? null : (p.caretaker?.mode || null),
    huntRole: p.huntRole || null
  }));
}
// 火堆/熏沟/熏房 轻量数组（给客户端 scene-engine 渲染用）
function fires() {
  try {
    const smoke = require('./smoke');
    return (smoke.state.points || []).map(p => ({
      id: p.id, type: p.type,                // 'fire' | 'trench' | 'house'
      x: Math.round(p.x), y: Math.round(p.y),
      isLit: p.burnLeftSec > 0 || (p.type !== 'fire' && (p.wood || 0) > 0),
      burnLeftSec: p.burnLeftSec || 0,
      wood: p.wood || 0,
      // 客户端需要这个渲染可视范围光圈（fireWarmRadiusPx 在 config 里，客户端知道）
      // 但 client 端只渲染"正在烧的"——所以 isLit 就够了
    }));
  } catch (e) { return []; }
}

// ============ 世界时间循环（1:1 真实时间） ============
// —— tickDispatcher 统一调度三个定时器（stopAll() 用于 gracefulShutdown）——

// 每 5 秒推进托管赶路（真实速度 4km/h），途中发现立即暂停请示
tickDispatcher.start('5s:tasks+caretaker', 5000, () => {
  const events = world.tickTasks();
  for (const e of events) {
    const sock = e.player.socket;
    if (!sock) continue;
    if (e.type === 'event') {
      sock.emit('world:event', { discovery: e.discovery });
    } else if (e.type === 'log') {
      sock.emit('world:log', { logs: e.logs });
    } else if (e.type === 'arrived') {
      // ⚠️ 必须转发 `distanceWord`（world.js:3530 已算好的相对里程词）：客户端 v0.7.17 起读的是
      //    这一字段，漏转发 ⇒ 玩家永远只看得到兜底句「这一段路终于到了头」。
      //    同时**不再转发 `distanceMeters`**——那个数字没有任何消费方（铁律 1：能不上线就不上线）。
      //    ✅ 额外带上抵达落点 x/y：客户端据此把角色坐标刷新为真实位置，
      //      冻结区「回家预计时间」才能翻成「已到家」、地图镜头也跟过来（否则永远停在出发估值）。
      sock.emit('world:arrived', { distanceWord: e.distanceWord, x: e.player.x, y: e.player.y });
      // ⚠️ 与其余 world:report 同形状（扁平 + life/marks/shelter），客户端读的是顶层字段
      sock.emit('world:report', { ...e.report, life: e.life, marks: e.marks, shelter: world.getShelter() });
    } else if (e.type === 'craft') {
      // 打制石斧：工序/崩刃/完工叙事，走 scout 面板（title + lines）
      sock.emit('world:scout', { title: e.title, lines: e.lines });
      world.appendLog(e.player.id, 'online', (e.title || '') + ' ' + (e.lines || []).join(' / '));
      if (e.report) sock.emit('world:report', { ...e.report, life: e.life, marks: e.marks, shelter: world.getShelter() });
    } else if (e.type === 'learn') {
      // 学习中断（S2）：这一场散了（人走开 / 施教者累垮 / 兽群突袭 / 火灭）
      sock.emit('world:scout', { title: e.title, lines: e.lines });
      world.appendLog(e.player.id, 'online', (e.title || '') + ' ' + (e.lines || []).join(' / '));
    } else if (e.type === 'scout') {
      // S5 狩猎侧离合托管（搬运石球 / 分肉）按 tick 推进的叙事
      sock.emit('world:scout', { title: e.title || '', lines: e.lines || [] });
      world.appendLog(e.player.id, 'online', (e.title || '') + ' ' + (e.lines || []).join(' / '));
    }
  }
  // 离线角色托管推进（归洞/补给/休息，1:1 真实时间）
  world.tickCaretaker(5000);
  // 长期跟踪象群：按真实时间推进阶段观测，推给在线跟踪者
  for (const ev of world.tickTracking([...world.state.players.values()])) {
    world.applyTrackingEvent(ev);
    if (ev.player.socket) ev.player.socket.emit('world:scout', { title: '', lines: [ev.text] });
  }
  // 陷阱施工（陷坑/落石/半成品洞）：按真实时间推进工序节点，推给施工者本人
  for (const ev of world.tickConstruction([...world.state.players.values()])) {
    world.applyConstructionEvent(ev);
    if (ev.player && ev.player.__pendingShelterComplete) {
      const sid = ev.player.__pendingShelterComplete;
      ev.player.__pendingShelterComplete = null;
      world.completeHalfBuiltShelter(sid);
    }
    if (ev.player.socket) ev.player.socket.emit('world:scout', { title: ev.title || '', lines: ev.lines || [ev.text] });
  }
  // 半成品工地风化 / 遗弃：独立 pass（对离线玩家也生效，按真实时钟结算）
  {
    const conCtx = { resources: world.state.resources, shelter: world.state.shelter, shelters: world.state.shelters.filter(s => !s.halfBuilt), halfBuiltShelters: world.state.shelters.filter(s => s.halfBuilt) };
    for (const ev of world.tickSiteDecay([...world.state.players.values()], conCtx)) {
      if (ev.player && ev.player.socket) ev.player.socket.emit('world:scout', { title: ev.title || '', lines: ev.lines || [] });
    }
  }
  // 半成品洞施工完成的全服广播（新据点开放）
  for (const n of world.drainShelterNotices()) {
    io.emit('world:notice', n);
  }
  // 陷坑修复（复用）：破损坑按真实时间推进修复工序，推给坑主本人
  for (const ev of world.tickTrapRepair([...world.state.players.values()])) {
    if (ev.player.socket) ev.player.socket.emit('world:scout', { title: ev.title || '', lines: ev.lines || [] });
  }
  // 落石陷阱被动触发：小兽路过才响，事件只发给建造者本人
  for (const ev of world.tickDeadfall([...world.state.players.values()])) {
    if (ev.player && ev.player.socket) ev.player.socket.emit('world:scout', { title: ev.title || '', lines: ev.lines || [] });
  }
  // 被困个体阶段推进（愤怒→疲惫→绝望）
  world.tickTrapped();
  // G1 plaster 增强施工推进（抹墙/砌面/筑火塘壁：压平→养护→增强生效/冲刷烤裂失败）
  for (const ev of world.tickPlaster([...world.state.players.values()])) {
    if (ev.player && ev.player.socket) ev.player.socket.emit('world:scout', { title: ev.title || '', lines: ev.lines || [] });
  }
  // 轮换歇着的族人按真实时间把力气攒回来
  world.tickHuntRest();
  // 托管角色位置持续变化，广播全员（含在线/离线状态）
  io.emit('world:roster', roster());
  // 火堆/熏沟/熏房 位置广播（客户端 scene-engine 渲染用）
  io.emit('world:fires', fires());
}); // tickDispatcher: 5s:tasks+caretaker

// 每小时：24h 仿真生命体系推进（原始人无有效计时设备 → 1 小时为一个"生命周期"）。
// 无操作时按此慢周期推进；玩家一旦有操作（进食/饮水/移动/交互），由 world 指令处理器即时刷新一次。
tickDispatcher.start('1h:life', life.LIFE_CYCLE_MS, () => {
  // 返回本 tick 新死亡角色用于广播（tickLife 内部按 now-lastTick 补算，不会与动作刷新重复计时）
  const newlyDead = world.tickLife();
  for (const d of newlyDead) {
    // 【死了白死 · 报告 §11.2 通道 2】本人只收到**现场观测句**，不再收到死因结论。
    //   ⛔ 载荷里**刻意不带 `cause`**（死因留在服务端 `life.deathCause` 给后台）——
    //      带上就等于"改个客户端就能读出来"，防线见 `_verify_death_sight.js`。
    //   ✅ 这条通道本来就只发本人 socket、**没有全服广播**（现状比预想保守，保持住）。
    if (d.socket) d.socket.emit('life:death', {
      name: d.name,
      text: life.deathSightText({ self: true, inShelter: !!d.life.inShelter })
    });
  }
}); // tickDispatcher: 1h:life

// 每分钟：食物生命周期 + 兽群游荡/惊逃/迁徙 + 洞狼夜间巡逻 + 昼夜翻转 + 存档
let lastNightState = null;
// 定期 full flush 倒计时（秒，分钟 tick 每 60s 减 60）；启动时按 config 初始化
let _cfg_pers = require('./config').persistence || {};
let fullFlushCountdownSec = (_cfg_pers.fullFlushIntervalSec > 0) ? _cfg_pers.fullFlushIntervalSec : 0;
let keyframeCountdownSec = (_cfg_pers.keyframeIntervalSec > 0) ? _cfg_pers.keyframeIntervalSec : 0;
tickDispatcher.start('60s:world+flush', 60000, () => {
  world.advanceResources(Date.now(), false);
  // 被动大陷坑周期检测：兽群路过才可能踩中（不路过永不触发）。
  //   ⛔ 这里**只取副作用**、不播报（作者定案 2026-09-26 QQ-8，见 command() 里那处说明）：
  //   落坑是"世界内部发生的事"，玩家要靠自己的侦查知道，不能全族广播。
  try { world.checkHerdPitCollisions(); } catch (e) {}
  // 玩家增长统计（Level B-2：netPlayerGrowth 联动）→ 喂给 ecology 历史
  const onlinePlayers = [...world.state.players.values()].filter(p => p.online);
  try { ecology.recordPlayerCount(world.state.players.size, onlinePlayers.length, Date.now()); } catch (e) {}
  // B3 纪元推进评估（D1/D3 开放决策点）：enabled=false（默认）时 tick() 直接返回 null、零副作用；
  //   开启后也只评估记录、不翻档（autoAdvance=false 基调）。先喂在线人数作活跃信号。
  try { eraAdvance.tick(Date.now(), { onlinePlayers: onlinePlayers.length }); } catch (e) {}
  fauna.tick(Date.now(), onlinePlayers);
  // 兽群世界事件（如象群灭绝）→ 全服广播
  // 但动物主动发声（animal_sound）→ 按 soundRangePx 范围广播（虎啸传 2km，鹿鸣只传 400m）
  try {
    const notices = fauna.drainNotices();
    for (const nt of notices) {
      if (nt.type === 'animal_sound') {
        const dx = Math.round(Math.cos(0) * 20);  // 占位，实际方向在 makePayload 里算
        emitToRangeScaled({ x: nt.x, y: nt.y }, nt.soundRangePx, 'world:notice',
          (player, distPx) => {
            if (!player) return null;
            // 填充方位 {dir}：按玩家相对于兽群的位置算出方位
            const hdx = player.x - nt.x, hdy = player.y - nt.y;
            const dir = dirFromDxdy(hdx, hdy);
            const text = nt.textTemplate.replace(/\{dir\}/g, dir);
            // 距离分级：远→"隐约传来" / 中→"清楚听到" / 近→"震耳"
            const distMeters = Math.round(distPx * 5);
            let distHint = '';
            if (distMeters < 200) distHint = '（很近，可能就在{dir}方几百步内）';
            else if (distMeters < 800) distHint = '（大约{dir}方一两公里）';
            else distHint = '（远处，{dir}方好几公里外）';
            return {
              type: 'animal_sound', ts: Date.now(),
              herdKind: nt.herdKind, herdName: nt.herdName,
              soundLabel: nt.soundLabel,
              text: text + distHint,
              dir, distPx: Math.round(distPx),
              // 给客户端 scene-engine 音波涟漪用
              sourceX: nt.x, sourceY: nt.y, sourceRangePx: nt.soundRangePx
            };
          }
        );
      } else {
        io.emit('world:notice', nt);  // 其他（灭绝/迁徙等）照旧全服广播
      }
    }
  } catch (e) {}
  // 尸体与粮仓按真实时间+气温衰败（自然死落尸也在这一步）；变质事件全服广播
  try {
    for (const ev of world.tickDecay(Date.now())) {
      if (ev.type === 'rot') {
        io.emit('world:notice', { type: 'carcass_rot', ts: Date.now(),
          text: `【荒原】${ev.desc || '一具尸体'}在原地烂尽了，只剩一副骨架——迟来的分割，什么也留不下。` });
      } else if (ev.type === 'larder_rot') {
        io.emit('world:notice', { type: 'larder_rot', ts: Date.now(),
          text: `【仓廪】${ev.name}里存的吃食坏掉了——这样的天，光靠洞里的阴凉是存不住的。` });
      } else if (ev.type === 'frozen_waste') {
        // 处理不及时 = 资源纯浪费（全服可见的社会后果：不点名，但人人知道某处糟蹋了一头巨兽）
        io.emit('world:notice', { type: 'carcass_frozen_waste', ts: Date.now(),
          text: `【荒原】彻骨的冷把${ev.desc || '一具尸体'}整具冻成了铁块——石刀砍不进去，剩下的肉再没能割下来，白白废在了原地。` });
      } else if (ev.kind === 'neuron_notice') {
        // Level D-2: 神经元 notice 正确分发
        const noticeObj = { type: `neuron_${ev.neuronKind || 'generic'}`, ts: Date.now(), text: ev.notice };
        if (ev.global) {
          // hunter_pressure 全局 neuron → 广播给全体在线玩家
          io.emit('world:notice', noticeObj);
        } else if (ev.playerId) {
          // v2 玩家级神经元（water_seeker / food_gather / warmth / sleep / health / trap_setter / meat_process）→ 定向发给该玩家
          const sock = world.state.players.get(ev.playerId)?.socket;
          if (sock) {
            sock.emit('world:notice', noticeObj);
            // v2 教程集成：如果有 tutorial 信息，同步给前端
            if (ev.tutorial) {
              sock.emit('tutorial:neuron_hint', ev.tutorial);
              sock.emit('tutorial:update', {
                ...ev.tutorial.tutorialState,
                step: ev.tutorial.completedStep ? null : {
                  id: ev.tutorial.stepId,
                  hint: ev.tutorial.hintText,
                },
                rewardText: ev.tutorial.rewardText,
              });
              // 神经元触发完成最后一步 → 授予技能 + 引导收尾提示选择分工
              if (ev.tutorial.tutorialState && ev.tutorial.tutorialState.finished) {
                const ts = world.state.players.get(ev.playerId);
                if (ts) {
                  const doneId = ts.tutorial.completedSteps[ts.tutorial.completedSteps.length - 1];
                  applyTutorialGrant(ts, doneId);
                  sock.emit('role:prompt', { current: ts.role });
                }
              }
            }
          }
        } else if (ev.shelterId) {
          // camp_defense / fire_guard → 定向发给该洞玩家
          const shelter = world.getShelter(ev.shelterId);
          if (shelter) {
            for (const pid of shelter.occupants) {
              const sock = world.state.players.get(pid)?.socket;
              if (sock) sock.emit('world:notice', noticeObj);
            }
          }
        } else {
          // 兜底：不知道发给谁 → 广播（旧逻辑兼容）
          io.emit('world:notice', noticeObj);
        }
      } else if (ev.kind === 'season_notice') {
        // 换季全局叙事（seasonNarrative 模板库，铁律 1 零裸数）→ 广播全体在线玩家
        io.emit('world:notice', { type: 'season', ts: Date.now(), text: ev.notice });
      } else if (ev.kind === 'battle_report') {
        // A3：战役 tick 战报（狩猎/未来入侵共用）——全族广播的叙事流，铁律 1 零裸数
        io.emit('world:notice', { type: 'battle_report', battleId: ev.battleId, ts: ev.ts || Date.now(), text: ev.text });
      } else if (ev.notice) {
        // 火塘烧尽 / 熏制点出批（smoke.noticeFor 已备好文案）
        io.emit('world:notice', ev.notice);
      }
    }
  } catch (e) {}
  // 洞狼夜间警戒事件（文字事件，需玩家决断）
  for (const hit of world.nightPatrol()) {
    const sock = world.state.players.get(hit.playerId)?.socket;
    if (sock) sock.emit('world:event', { discovery: hit.event });
  }
  // 营地防御：夜间野兽侵扰判定（洞口有火/有工事压概率；离线营地直接结算，掉粮不致死）
  try {
    const rd = (world.tickDefenseNight && world.tickDefenseNight()) || { events: [], notices: [] };
    for (const hit of rd.events) {
      const sock = world.state.players.get(hit.playerId)?.socket;
      if (sock) sock.emit('world:event', { discovery: hit.event });
    }
    for (const nt of rd.notices) io.emit('world:notice', nt);
  } catch (e) {}
  // 昼夜翻转：给全体在线族人一句天色提示（真实钟点，18:00 入夜 / 06:00 天亮）
  const nightNow = explore.isNight();
  if (lastNightState !== null && lastNightState !== nightNow) {
    io.emit('world:notice', {
      type: 'daynight', ts: Date.now(),
      text: nightNow
        ? '【天色】太阳沉了下去，荒原暗了下来。夜里的世界只有二十步宽——火光和洞穴是仅有的亮处。'
        : '【天色】东方泛起灰白，天亮了。你能看清五十步内的东西了。'
    });
  }
  lastNightState = nightNow;
  world.flushOnlinePlayers();
  // 定期全量落盘（Phase 1a）：config.persistence.fullFlushIntervalSec > 0 时启用
  if (fullFlushCountdownSec > 0) {
    fullFlushCountdownSec -= 60;
    if (fullFlushCountdownSec <= 0) {
      const t0 = Date.now();
      const failed = flushAllState();
      const dtSec = ((Date.now() - t0) / 1000).toFixed(1);
      // digit-ok: 服务器运维日志，显示模块数量与耗时（不推给玩家，console 专用）
      if (failed.length) console.warn(`[persistence] 定期 full flush 完成（${dtSec}s，失败 ${failed.length} 项）：${failed.join('、')}`);
      else console.log(`[persistence] 定期 full flush 完成（${dtSec}s，${flushAllState.stepCount} 模块全绿）`);
      fullFlushCountdownSec = _cfg_pers.fullFlushIntervalSec;
    }
  }
  // 定期关键帧快照（Phase 1c）：
  //   必须先 flushAllState（确保磁盘是最新的）→ 再 captureKeyframe → purgeOldSnapshots
  if (keyframeCountdownSec > 0) {
    keyframeCountdownSec -= 60;
    if (keyframeCountdownSec <= 0) {
      try {
        // 1. 先 flushAllState（确保磁盘文件是最新的，快照才有意义）
        flushAllState();
        // 2. 生成快照
        const r = snapshot.captureKeyframe();
        if (r.ok) {
          // digit-ok: 运维日志，显示快照编号与文件数
          console.log(`[snapshot] 关键帧 ${r.meta.dir} 已生成（${r.meta.fileCount} 文件，sha1=${r.meta.sha1Hash.slice(0,8)}...）`);
          // 3. 清老快照
          const purged = snapshot.purgeOldSnapshots(_cfg_pers.maxKeyframes || 0);
          if (purged > 0) console.log(`[snapshot] 清理 ${purged} 个过期快照`);
        } else {
          console.error(`[snapshot] 关键帧生成失败：${r.error}`);
        }
      } catch (e) {
        console.error(`[snapshot] 关键帧异常：${e.message}`);
      }
      keyframeCountdownSec = _cfg_pers.keyframeIntervalSec;
    }
  }
}); // tickDispatcher: 60s:world+flush

server.listen(PORT, HOST, () => {
  console.log(`The Mud on Stone｜石上泥痕 服务已启动（共享世界模式）`);
  console.log(`监听: http://${HOST}:${PORT}`);
  console.log(`本地访问: http://localhost:${PORT}`);
  console.log(`资源点: ${world.state.resources.length} 个；兽群: ${fauna.state.herds.length} 个；角色: ${world.state.players.size} 名（含离线托管）`);

  // —— 数据位置横幅（P0-1）——
  // 整片荒原（角色档案 / 粮仓 / 兽群 / 编年史 / 逝者名录）都在这一个目录里。
  // 容器/云平台上它若落在**临时盘**，一次重新部署就全没了 —— 每行日志都是在提醒这件事。
  console.log('');
  console.log(`数据目录: ${_dataRoot()}`);
  console.log('  ⛔ 重新部署 / 缩容到零 / 实例被回收时，这个目录必须落在**持久存储**上，否则整片荒原归零。');
  console.log('     · 容器：挂持久卷，并把 MUD_DATA_DIR 指向它（镜像已声明 VOLUME /app/server/.data）');
  console.log('     · 自建：直接用带云硬盘的机器跑，默认路径即可');
  console.log('  ⛔ 实例数上限必须锁死（只允许一个实例）：世界态是进程内存单例，多实例即多片互相覆盖的荒原。');
  console.log('');
});

// ============ 优雅关闭：存档 ============
// 清单必须**覆盖所有持有状态的模块**。
// 原先只 flush players / resources / fauna，其余靠各模块"改动即存"侥幸兜着——
// 关机瞬间正好有一处没落盘，就是一次静默丢失（发版频繁时这种窗口会一次次出现）。
// ⚠️ 新增持久化模块时，把它加到这里（`_verify_shutdown.js` 会核对清单完整性）。
function flushAllState() {
  const steps = [
    ['角色', () => { for (const p of world.state.players.values()) world.savePlayer(p); }],
    ['全局资源', () => world.saveResources()],
    ['已完成洞', () => world.saveCompletedShelters()],
    ['兽群', () => fauna.save()],
    ['被困个体', () => fauna.saveTrapped()],
    ['尸体', () => carcass.save()],
    ['储藏点', () => larder.save()],
    ['火塘/熏沟', () => smoke.save()],
    ['共享陷阱', () => traps.save()],
    ['拖架', () => transport.save()],
    ['石球堆', () => haul.save()],
    ['营地防御', () => defense.save()],
    ['身份层', () => identities.save()],
    ['玩家记事簿', () => notebook.save()],
    ['统一知识层', () => knowledge.save()],
    ['文明阶段', () => civilization.save()],
    ['纪元推进评估', () => eraAdvance.save()],
    ['全局生态', () => ecology.save()],
    ['神经元', () => neuron.save()],
    // 称呼语义样本：真正持盘的是 nameSemantics（naming.save 只是它的委托）。
    //   两处字面都写出来，是为了过 _verify_shutdown 的"凡导出 save 的模块都被 flush"自动核对——
    //   两者落点同一文件，第二次写是幂等的，无副作用。
    ['称呼语义样本', () => { naming.save(); nameSemantics.save(); }],
    ['离散度查表', () => lut.save()],
    ['指令审计', () => audit.flush()]
  ];
  flushAllState.stepCount = steps.length;  // 供日志报数——⛔ 别在日志/注释里写死模块数量（会漂，AGENTS.md §3.5）

  // P4 flush 成本实测（docs/00-定档与spec/P4）：config 打开时逐步打印耗时
  const _doTiming = !!(CONFIG && CONFIG.persistence && CONFIG.persistence.flushTiming);
  const _timings = _doTiming ? [] : null;

  const failed = [];
  for (const [name, fn] of steps) {
    // 逐个隔离：一个模块存不下来，不该带崩整轮关机
    if (_doTiming) {
      const t0 = Date.now();
      try { fn(); } catch (e) { failed.push(`${name}(${e.message})`); }
      const dt = Date.now() - t0;
      _timings.push({ name, dt });
    } else {
      try { fn(); } catch (e) { failed.push(`${name}(${e.message})`); }
    }
  }

  if (_doTiming) {
    const total = _timings.reduce((s, t) => s + t.dt, 0);
    // 只打印 >1ms 的项（噪音比）；全量压测时用 MUD_DATA_DIR 沙箱跑 _verify_flush_bench.js
    // digit-ok: 服务端调试日志（非玩家文案），毫秒数是性能数据，不脱敏
    const hot = _timings.filter(t => t.dt >= 1);
    console.log(`[flushTiming] 总计 ${total}ms（${flushAllState.stepCount} 步）——${hot.length} 步 ≥1ms`);
    for (const t of hot) console.log(`  [flushTiming] ${t.name}: ${t.dt}ms`);
  }

  if (failed.length) console.error('[shutdown] 以下模块保存失败：' + failed.join('、'));
  return failed;
}

function gracefulShutdown(reason) {
  console.log(`\n[shutdown] 收到 ${reason}，开始保存世界状态...`);
  // 1. 先停所有定时器 —— 防止 flush 过程中又有新 tick 进来改状态
  tickDispatcher.stopAll();
  // 2. 把当前内存态全量落盘（最后的权威性写）
  flushAllState();
  lock.release();
  console.log('[shutdown] 保存完成，退出进程');
  process.exit(0);
}
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

// 进程级兜底：定时器 / socket 回调里任何一处未捕获异常，原先都会让进程**直接死**，
// 连 gracefulShutdown 都不走 ⇒ 最多丢掉自上一个分钟 tick 以来的世界态。
// 现在先存盘再退（仍以非 0 退出，交给平台/进程管理器重启）——
// ⛔ 不要改成"捕获后继续跑"：此时状态可能已经坏了。
function fatal(kind, err) {
  try { console.error(`\n[fatal] ${kind}：`, (err && err.stack) || err); } catch {}
  // 与 gracefulShutdown 同口径：**先停 tick 再落盘**（否则存档期间还有新 tick 在改状态）。
  // 原先这里漏了 stopAll——因为随后 process.exit(1) 影响不大，但哪天改成"不退出继续跑"就会出事。
  try { tickDispatcher.stopAll(); } catch {}
  try { flushAllState(); lock.release(); } catch {}
  process.exit(1);
}
process.on('uncaughtException', (e) => fatal('未捕获异常', e));
process.on('unhandledRejection', (r) => fatal('未处理的 Promise 拒绝', r));
// 第二道：无论走哪条路退出，都确保锁被释放（release 幂等）
process.on('exit', () => { try { lock.release(); } catch {} });

// ============ 兜底：404 ============
app.use((_req, res) => {
  res.status(404).json({ ok: false, error: 'not_found' });
});
