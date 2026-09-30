// workshop.js —— 工作室 = 知识橱窗 + 单一游戏入口（不再承担密钥/登录；身份由游戏页自理）
// + 知识中心（7 模块：物理教学 / 族群图鉴 / 地图地标 / 材料工具 / 私有手艺 / 研究台 / 报告记事）
// 走唯一数据层 REST /api/workshop/* 与 /api/identity/*；本页纯 REST，不建 Socket.IO、
// 不 enterWorld，与游戏页互不顶替（PC 可双开）。
// 叙事铁律：面向玩家的展示文案零裸阿拉伯数字（汉字数字化）；公式字段除外（纯符号串）。
'use strict';

const TOKEN_KEY = 'mud_identity_token';
const $ = (sel) => document.querySelector(sel);

let token = localStorage.getItem(TOKEN_KEY) || '';
let currentTab = 'physics';
let selected = null;       // 当前列表选中项
let pollTimer = null;
let discovery = null;      // 研究台 tab 缓存的探索进度（/api/workshop/discovery）
let totalLandmarks = 0;    // 荒原地标总数（/api/workshop/public/landmarks），用来算「未探索」（T3 探索迷雾）

// URL 深链：?tab=<tab>&id=<rowId>（史册页「查看图鉴」入口）
// 仅读参数，不改既有 7 个 tab 结构；无参数时行为与原来完全一致。
const DEEP = (function () {
  const out = { tab: '', id: '' };
  try {
    const q = new URLSearchParams(location.search || '');
    const alias = { landmark: 'landmarks' };  // 兼容 singular 写法 ?tab=landmark
    let t = q.get('tab') || '';
    if (t) t = alias[t] || t;
    const known = ['physics', 'species', 'landmarks', 'materials', 'skills', 'knowledge', 'research', 'reports'];
    if (known.indexOf(t) >= 0) out.tab = t;
    out.id = q.get('id') || '';
  } catch (e) { /* 参数解析失败：退回默认页 */ }
  return out;
})();
if (DEEP.tab) currentTab = DEEP.tab;

// 子路径部署（反向代理 /pre 之类）时，所有 /api/* 请求必须带上页面所在目录前缀，
// 否则会被代理 404。根部署时 pageDir 为空，API_BASE 即 origin，行为不变。
const API_BASE = (function () {
  const dir = window.location.pathname.replace(/\/[^\/]*$/, '');
  return (window.location.origin + dir).replace(/\/$/, '');
})();

const main = $('#ws-main');
const identityEl = $('#ws-identity');

// ---------- 工具 ----------
async function getJSON(url) {
  const r = await fetch(API_BASE + url);
  return r.json();
}
// 铁律 1：玩家可见文案零裸阿拉伯数字。整数转汉字。
const CN_D = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnInt(n) {
  n = Math.floor(Number(n) || 0);
  if (n < 0) n = 0;
  if (n < 10) return CN_D[n];
  if (n < 20) return '十' + (n % 10 ? CN_D[n % 10] : '');
  if (n < 100) return CN_D[Math.floor(n / 10)] + '十' + (n % 10 ? CN_D[n % 10] : '');
  if (n < 1000) {
    const h = Math.floor(n / 100), r = n % 100;
    return CN_D[h] + '百' + (r === 0 ? '' : (r < 10 ? '零' + CN_D[r] : cnInt(r)));
  }
  if (n < 10000) {
    const th = Math.floor(n / 1000), r = n % 1000;
    return CN_D[th] + '千' + (r === 0 ? '' : (r < 100 ? '零' + cnInt(r) : cnInt(r)));
  }
  if (n < 100000000) {
    const w = Math.floor(n / 10000), r = n % 10000;
    return cnInt(w) + '万' + (r === 0 ? '' : (r < 1000 ? '零' + cnInt(r) : cnInt(r)));
  }
  return String(n);
}
// 进度条上的定性词（不报百分比数字）
function progressWord(p) {
  if (p >= 1) return '已毕';
  if (p >= 0.75) return '将近完成';
  if (p >= 0.5) return '过半';
  if (p >= 0.25) return '才开头';
  return '刚起头';
}
// 探索迷雾：按点亮比例给处境话（不裸报百分比；T3 未知感）
// 比例只用于分支判断，文案一律处境叙事，不出口数字。
function fogWord(seen, total) {
  seen = Math.floor(Number(seen) || 0);
  total = Math.floor(Number(total) || 0);
  if (total <= 0) return '荒原上的地界还没个数，先出去走走看看';
  if (seen <= 0) return '洞口之外四下黑茫茫，还没一处眼熟的火光';
  const r = seen / total;
  if (r < 0.25) return '足迹刚踏出洞口，大半荒原仍藏在雾里';
  if (r < 0.5) return '已踏过几处眼熟的地方，雾散了一角';
  if (r < 0.75) return '足迹已过半壁荒原，雾散了多半';
  if (r < 1) return '快要踏遍这片荒原，只剩零星几处未亲至';
  return '荒原的每一处地标都已踏过，雾散尽了';
}
// 研究类别标签（三类复盘的玩家可读名；与服务端 category 对应）
const CATEGORY_LABEL = { physics: '围火复盘', species: '追踪复盘', landmark: '踏勘复盘' };
function categoryTag(cat) {
  const label = CATEGORY_LABEL[cat] || '复盘';
  return '<span class="ws-tag ws-cat-' + esc(cat || 'x') + '">' + esc(label) + '</span>';
}
// 叙事化时间描述（不裸报秒数/百分比；按火候分段，原始人口吻）
function timeNarrative(progress) {
  if (progress >= 1) return '研好了，来领报告';
  if (progress >= 0.9) return '火候将到，收笔在即';
  if (progress >= 0.6) return '火快熄了，已烧了大半炷香，就差最后一点';
  if (progress >= 0.3) return '火正旺，已烧了半炷香，再等一阵就好';
  if (progress >= 0.1) return '已烧了小半炷香，还得再等一阵';
  return '刚生起火，料才点着，慢慢等';
}
// 地标方位：按 y 像素带归出北/中/南境（与服务端 regionOf 同一把尺）
function bandOfY(y) {
  if (y < 165) return '北境';
  if (y < 330) return '中部';
  return '南境';
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function setToken(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch (e) {} token = t; }
function roleLabel(r) { return ({ scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' })[r] || '族人'; }
function copyText(t, btn) {
  navigator.clipboard.writeText(t).then(function () {
    btn.textContent = '已抄下';
    setTimeout(function () { btn.textContent = '抄下'; }, 1800);
  }).catch(function () { btn.textContent = '抄不了，请手动复制'; });
}
function needAuth() {
  if (!token) {
    main.innerHTML = '<div class="ws-col"><p class="ws-empty">还没认出身份——先点左上角「进入 MUD 世界」去荒原上立契；回来这页，私有手艺 / 研究台 / 报告记事 / 知识库才会亮。</p></div>';
    return false;
  }
  return true;
}

// ============ 入口区：直接进 MUD 世界 ============
// 工作室只做知识橱窗 + 单一入口，身份与密钥交由游戏页（index.html）自理。

// ============ 入口区：直接进 MUD 世界 ============
// 只给一枚入口印信：点一下，在新页面打开游戏；本页保留，可继续翻知识橱窗。
// 去掉旧的二选菜单，不让用户选择——直接新页面打开。
function renderEnterWorld() {
  identityEl.textContent = '';
  identityEl.appendChild(el('p', 'ws-id-note',
    '石上泥痕 · 文字生存 MUD。点下面这枚印信，去荒原上睁眼立契——新开一页，不耽误这页翻知识。'));
  // 用真正的 <a target="_blank"> 而非 window.open：锚点属用户主动导航，不会被浏览器弹窗拦截
  // （window.open 被拦截时只会"闪一下"却不开页，正是"没跳转"的常见成因）。
  const enter = el('a', 'ws-btn ws-btn-enter ws-enter-link', '进入 MUD 世界 →');
  enter.href = 'index.html';
  enter.target = '_blank';
  enter.rel = 'noopener';
  identityEl.appendChild(enter);
}

// ---------- Tab 切换 ----------
function initTabs() {
  document.querySelectorAll('.ws-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ws-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentTab = btn.dataset.tab;
      selected = null;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      render();
    });
  });
  document.querySelector('.ws-tab[data-tab="' + currentTab + '"]').classList.add('active');
}

// ---------- 各模块渲染 ----------
async function render() {
  if (currentTab === 'research') return renderResearch();
  if (currentTab === 'reports') return renderReports();
  if (currentTab === 'knowledge') return renderKnowledge();
  const handlers = {
    physics: renderPublicList, species: renderPublicList, materials: renderPublicList,
    landmarks: renderPublicList, skills: renderPrivateSkills
  };
  const h = handlers[currentTab];
  if (h) await h(currentTab);
}

// 公开模块：左列表 + 右详情
async function renderPublicList(module) {
  const res = await getJSON('/api/workshop/public/' + module);
  if (!res.ok) { main.innerHTML = '<div class="ws-col"><p class="ws-error">加载失败：' + esc(res.error || '') + '</p></div>'; return; }
  const data = res.data;
  // materials 是 {cards, materials}，其余是数组
  let rows, titleFn, descFn;
  if (module === 'physics') { rows = data; titleFn = r => r.method; descFn = r => r.application; }
  else if (module === 'species') { rows = data; titleFn = r => r.label; descFn = r => (r.danger || '') + ' · ' + (r.regions || []).join('、'); }
  else if (module === 'materials') { rows = data.cards; titleFn = r => r.title; descFn = r => (r.hint || '材料/工具卡'); }
  else if (module === 'landmarks') { rows = data.landmarks || []; titleFn = r => r.name; descFn = r => (r.fragment || ''); }
  else rows = [];

  main.innerHTML = '<div class="ws-body">' +
    '<section class="ws-col"><h3>目录（' + cnInt(rows.length) + '）</h3><ul class="ws-list" id="ws-list"></ul>' +
    (module === 'materials' && data.materials && data.materials.length
      ? '<div class="ws-matsrc"><h4>哪里找</h4><ul>' +
        data.materials.map(m => '<li><b>' + esc(m.name) + '</b>：' + esc((m.sources || []).join('；')) + '</li>').join('') +
        '</ul></div>'
      : '') +
    '</section>' +
    '<section class="ws-col ws-detail" id="ws-detail"><p class="ws-empty">选左边一项看详情。</p></section></div>';

  const listEl = $('#ws-list');
  const rowLis = [];
  rows.forEach((row) => {
    const li = document.createElement('li');
    li.innerHTML = '<div class="t">' + esc(titleFn(row)) + '</div><div class="s">' + esc(descFn(row)) + '</div>';
    li.addEventListener('click', () => {
      listEl.querySelectorAll('li').forEach(x => x.classList.remove('sel'));
      li.classList.add('sel');
      renderDetail(module, row);
    });
    listEl.appendChild(li);
    rowLis.push({ row, li });
  });

  // 深链 id：自动选中对应条目并滚动到位（landmarks 按 id/name，species 按 kind/label，其余按 id/key）
  if (DEEP.id) {
    const hit = rowLis.find(x => {
      const r = x.row;
      return String(r.id ?? r.key ?? r.kind ?? r.name ?? r.label ?? '') === DEEP.id;
    });
    if (hit) {
      hit.li.click();
      setTimeout(() => hit.li.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
    }
  }
}

function renderDetail(module, row) {
  const detailEl = $('#ws-detail');
  let html = '';
  if (module === 'physics') {
    html = '<h2 class="title">' + esc(row.method) + '</h2>' +
      '<div class="meta">' + esc(row.application) + '</div>' +
      '<div class="row"><span class="label">公式</span><div class="formula">' + esc(row.formula) + '</div></div>' +
      '<div class="row"><span class="label">心得</span><ul class="know">' +
      row.know.map(k => '<li>' + esc(k) + '</li>').join('') + '</ul></div>';
  } else if (module === 'species') {
    html = '<h2 class="title">' + esc(row.label) + '</h2>' +
      '<div class="meta">' + (row.large ? '<span class="ws-tag hot">大型兽</span>' : '<span class="ws-tag">中型兽</span>') +
      '<span class="ws-tag">' + esc(row.density) + '</span><span class="ws-tag">' + esc(row.danger) + '</span></div>' +
      '<div class="row"><span class="label">栖息带</span><div>' + (row.regions || []).map(esc).join('、') + '</div></div>' +
      '<div class="row"><span class="label">猎法</span><div>' + esc(row.hunt || '——') + '</div></div>' +
      '<div class="row"><span class="label">掉落</span><div>' + esc((row.loot || []).join('、') || '——') + '</div></div>';
  } else if (module === 'materials') {
    html = '<h2 class="title">' + esc(row.title) + '</h2>' +
      (row.hint ? '<div class="meta">' + esc(row.hint) + '</div>' : '') +
      '<div class="row"><span class="label">说明</span><ul class="know">' +
      (row.body || []).map(b => '<li>' + esc(b) + '</li>').join('') + '</ul></div>' +
      ((row.steps && row.steps.length) ? '<div class="row"><span class="label">工序</span><div>' + row.steps.map(esc).join(' → ') + '</div></div>' : '');
  } else if (module === 'landmarks') {
    html = '<h2 class="title">' + esc(row.name) + '</h2>' +
      '<div class="meta">坐标 ≈ ' + cnInt(row.metersX) + ' 米 × ' + cnInt(row.metersY) + ' 米</div>' +
      '<div class="row">' + esc(row.desc || row.fragment || '') + '</div>';
  }
  detailEl.innerHTML = html || '<p class="ws-empty">无详情。</p>';
}

async function renderPrivateSkills() {
  if (!needAuth()) return;
  const [sk, disc] = await Promise.all([
    getJSON('/api/workshop/skills?token=' + encodeURIComponent(token)),
    getJSON('/api/workshop/discovery?token=' + encodeURIComponent(token))
  ]);
  const skRows = (sk.ok && sk.data) || [];
  const d = (disc.ok && disc.data) || {};
  main.innerHTML = '<div class="ws-body">' +
    '<section class="ws-col"><h3>我的私有手艺（' + cnInt(skRows.length) + '）</h3><ul class="ws-list" id="ws-list"></ul></section>' +
    '<section class="ws-col ws-detail"><h3 class="label">探索进度</h3>' +
    '<p>已点亮地标：<b>' + cnInt(d.landmarkCount || 0) + '</b>　确认资源点：<b>' + cnInt(d.resourceCount || 0) + '</b></p>' +
    '<div id="ws-detail"></div></section></div>';
  const listEl = $('#ws-list');
  if (!skRows.length) listEl.innerHTML = '<li class="ws-empty">还没有研出私门手艺。到研究台挑个主题，烧点料磨出心得。</li>';
  skRows.forEach(s => {
    const li = document.createElement('li');
    li.innerHTML = '<div class="t">' + esc(s.name) + '</div><div class="s">做成 ' + cnInt(s.madeCount || 0) + ' 次 · 教过 ' + cnInt(s.taughtTo || 0) + ' 人</div>';
    li.addEventListener('click', () => {
      $('#ws-detail').innerHTML = '<h2 class="title">' + esc(s.name) + '</h2>' +
        '<div>' + esc(s.desc || '') + '</div>' +
        '<div class="row"><span class="label">用料</span><div>' + esc((s.materials || []).join('、')) + '</div></div>' +
        '<div class="row"><span class="label">工序</span><div>' + esc((s.stages || []).join(' → ')) + '</div></div>';
    });
    listEl.appendChild(li);
  });
}

// ---------- 研究台（选主题 / 看进行中） ----------
async function renderResearch() {
  if (!needAuth()) return;
  const [topicsRes, discRes, lmPub] = await Promise.all([
    getJSON('/api/workshop/research/topics?token=' + encodeURIComponent(token)),
    getJSON('/api/workshop/discovery?token=' + encodeURIComponent(token)),
    getJSON('/api/workshop/public/landmarks')
  ]);
  discovery = (discRes && discRes.ok && discRes.data) || null;
  // 地标总数走公开目录（与「地图地标」tab 同源），不新增端点；用来推「未探索」
  totalLandmarks = (lmPub && lmPub.ok && lmPub.data && Array.isArray(lmPub.data.landmarks))
    ? lmPub.data.landmarks.length : 0;
  const topics = topicsRes || { items: [] };
  main.innerHTML = '<div class="ws-research-grid">' +
    '<section class="ws-col"><h3>选个研究主题</h3><div class="ws-topics" id="ws-topics"></div></section>' +
    '<section class="ws-col"><h3>进行中 / 可领取</h3><div id="ws-active"></div>' +
    '<p class="ws-empty" style="margin-top:12px">领过的报告收在隔壁「报告记事」里，随时回看。</p></section>' +
    '<section class="ws-col ws-discovery-col"><h3>探索进度 · 荒原上走过、记下的地方</h3><div id="ws-discovery"></div></section>' +
    '</div>';
  const box = $('#ws-topics');
  (topics.items || []).forEach(t => {
    const div = document.createElement('div');
    div.className = 'ws-topic';
    div.innerHTML = '<div class="tt">' + esc(t.title) + '</div>' +
      '<div class="td">' + esc(t.desc || '') + '</div>' +
      '<div class="ws-cost">耗料：' + esc(t.costText || '') + '　约莫烧一阵</div>';
    const hint = topicHint(t.category);
    if (hint) div.appendChild(el('div', 'ws-topic-hint', hint));
    div.addEventListener('click', () => startResearch(t, div));
    box.appendChild(div);
  });
  renderDiscovery();
  await refreshResearch();
  if (!pollTimer) pollTimer = setInterval(() => { if (currentTab === 'research') refreshResearch(); }, 3000);
}

// 主题与探索联动提示：选了踏勘/追踪类却没走过荒原，先给一句提醒（不阻止发起）
function topicHint(cat) {
  if (!discovery) return '';
  if (cat === 'landmark' && (discovery.landmarkCount || 0) === 0) {
    return '先去荒原上走走，点亮些地标再来复盘——眼下还没一处眼熟的地方。';
  }
  if (cat === 'species' && (discovery.resourceCount || 0) === 0) {
    return '先在荒原上认几处兽迹、记下几样活物再来追踪复盘——眼下还没认过活物。';
  }
  return '';
}

// 研究台底部的「探索进度」面板：已点亮地标数 / 已确认资源数 / 地标名单（名称 + 方位）
// T3 探索迷雾·未知感：加总数→未探索、定性进度话、资源名单（与 marks.confirmed 同源，不另起数据层）
function renderDiscovery() {
  const box = $('#ws-discovery');
  if (!box) return;
  if (!discovery) { box.innerHTML = '<p class="ws-empty">探索进度这会儿拉不出来，先挑主题研究着，回头再看。</p>'; return; }
  const lm = discovery.landmarksSeen || [];
  const resList = discovery.resources || [];
  const seen = discovery.landmarkCount || 0;
  const total = totalLandmarks || 0;
  const unseen = Math.max(0, total - seen);          // 总地标数 - 已点亮 = 未探索
  const ratio = total > 0 ? Math.min(1, seen / total) : 0;
  let html = '<p class="ws-discovery-sum">已点亮地标：<b>' + cnInt(seen) +
    '</b>　确认资源点：<b>' + cnInt(discovery.resourceCount || 0) + '</b></p>';
  // 迷雾定性话（处境叙事，不裸报百分比）
  html += '<p class="ws-fog-word">' + esc(fogWord(seen, total)) + '</p>';
  if (total > 0) {
    // 细条进度：宽度按比例（视觉用，数字只进 style，不进叙事文案）
    const pct = Math.round(ratio * 100);
    html += '<div class="ws-fog-bar" role="img" aria-label="足迹在荒原上的铺开"><div class="ws-fog-fill" style="width:' + pct + '%"></div></div>';
    if (unseen > 0) {
      html += '<p class="ws-fog-unseen">还有<b>' + cnInt(unseen) + '</b>处地标未曾亲至——雾里还压着名字。</p>';
    } else if (seen > 0) {
      html += '<p class="ws-fog-unseen">荒原上的地标都已踏遍，再没有未曾亲至的角落。</p>';
    }
  }
  if (!lm.length) {
    html += '<p class="ws-empty">还没点亮任何地标——去荒原上走走，把眼熟的地方记下来，回来踏勘复盘才有的嚼。</p>';
  } else {
    html += '<ul class="ws-discovery-list">' + lm.map(m =>
      '<li><span class="ws-dot"></span>' + esc(m.name || '无名处') +
      '<span class="ws-muted">（' + bandOfY(m.y) + '一带）</span></li>'
    ).join('') + '</ul>';
  }
  // 已确认资源名单（新列：活物/物料点也亮出来，与地标同属 marks.confirmed）
  if (resList.length) {
    html += '<p class="ws-fog-sub">认过的活物 / 物料：</p><ul class="ws-discovery-list ws-discovery-res">' +
      resList.map(m =>
        '<li><span class="ws-dot ws-dot-res"></span>' + esc(m.name || '一处所在') +
        '<span class="ws-muted">（' + bandOfY(m.y) + '）</span></li>'
      ).join('') + '</ul>';
  }
  box.innerHTML = html;
}

async function startResearch(topic, elBox) {
  const r = await fetch(API_BASE + '/api/workshop/research/start?token=' + encodeURIComponent(token), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topicId: topic.id })
  });
  const j = await r.json();
  if (!j.ok) {
    const err = document.createElement('div');
    err.className = 'ws-error'; err.textContent = j.error || '发起失败';
    elBox.appendChild(err); setTimeout(() => err.remove(), 3000);
    return;
  }
  elBox.classList.add('sel');
  await refreshResearch();
}

async function refreshResearch() {
  const act = await getJSON('/api/workshop/research/active?token=' + encodeURIComponent(token));
  const actBox = $('#ws-active'); if (!actBox) return;
  if (!act.ok) { actBox.innerHTML = '<p class="ws-error">' + esc(act.reason || '未登录') + '</p>'; return; }
  if (!act.items.length) actBox.innerHTML = '<p class="ws-empty">暂无进行中的研究。挑左边一个主题，烧点料磨一桩。</p>';
  else actBox.innerHTML = act.items.map(itemHTML).join('');
  // 绑定领取按钮
  actBox.querySelectorAll('button.ws-btn.ghost').forEach(btn => {
    btn.addEventListener('click', () => collect(btn.dataset.id));
  });
}

// ---------- 报告记事（已领取的研究报告归档） ----------
async function renderReports() {
  if (!needAuth()) return;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  const done = await getJSON('/api/workshop/research/done?token=' + encodeURIComponent(token));
  if (!done.ok) { main.innerHTML = '<div class="ws-col"><p class="ws-error">' + esc(done.reason || '未登录') + '</p></div>'; return; }
  const items = done.items || [];
  main.innerHTML = '<div class="ws-col"><h3>报告记事（' + cnInt(items.length) + '）</h3>' +
    '<p class="ws-muted">点标题展开看全文；最新领的排在最上面。</p>' +
    '<div id="ws-done"></div></div>';
  const doneBox = $('#ws-done');
  if (!items.length) {
    doneBox.innerHTML = '<p class="ws-empty">还没有领过研究报告。到「研究台」挑个主题，烧料磨一桩，完了来领。</p>';
    return;
  }
  doneBox.innerHTML = items.map(r => reportHTML(r)).join('');
  doneBox.querySelectorAll('.ws-report-head').forEach(head => {
    head.addEventListener('click', () => {
      const item = head.closest('.ws-report-item');
      if (item) item.classList.toggle('open');
    });
  });
}

function itemHTML(r) {
  const pct = Math.round((r.progress || 0) * 100);
  const done = !!r.done;
  const btn = done
    ? '<button class="ws-btn ghost ws-collect" data-id="' + esc(r.id) + '">领报告</button>'
    : '<span class="ws-ready">研究中</span>';
  const timeLine = done
    ? '<div class="ws-time ws-time-done">研好了，来领报告</div>'
    : '<div class="ws-time">' + esc(timeNarrative(r.progress || 0)) + '</div>';
  return '<div class="ws-active-item' + (done ? ' ready' : '') + '">' +
    '<div class="head"><b>' + esc(r.title) + '</b>' + btn + '</div>' +
    categoryTag(r.category) +
    timeLine +
    '<div class="ws-progress"><i style="width:' + pct + '%"></i></div></div>';
}
function reportHTML(r) {
  const rep = r.report || {};
  const lines = rep.lines || [];
  return '<div class="ws-report-item">' +
    '<button class="ws-report-head" type="button">' +
      '<span class="ws-caret">▸</span>' +
      categoryTag(r.category) +
      '<span class="ws-report-title">' + esc(rep.title || r.title) + '</span>' +
    '</button>' +
    '<div class="ws-report-body">' +
      lines.map(l => '<p>' + esc(l) + '</p>').join('') +
    '</div></div>';
}

async function collect(id) {
  const r = await fetch(API_BASE + '/api/workshop/research/' + encodeURIComponent(id) + '/collect?token=' + encodeURIComponent(token), { method: 'POST' });
  await r.json();
  await refreshResearch();
}

// ============ 知识库（W4）：十一门学科引路入门 + 查阅活跃度浮出 ============

// 相对时间叙事（不裸报秒数/分钟数，按火候分段，原始人口吻）
function timeAgo(ts) {
  if (!ts) return '还没人翻过';
  const diff = Date.now() - ts;
  if (diff < 60000) return '刚刚有人翻过';
  if (diff < 300000) return '方才还有人在读';
  if (diff < 1800000) return '今晨有人翻阅';
  if (diff < 43200000) return '今日有人读过';
  if (diff < 172800000) return '这两天有人翻过';
  if (diff < 604800000) return '这几日有人读过';
  return '前些日子有人翻过';
}
// 查阅次数定性词（不裸报数字，按热度分段）
function heatWord(count) {
  if (!count) return '还没人翻过';
  if (count < 3) return '零星有人翻阅';
  if (count < 8) return '不时有人来读';
  if (count < 20) return '常有人翻阅';
  return '门庭若市的一卷';
}
// 学科 id → 标题（供个人/全局最近查阅浮出用）
function subjTitle(id) {
  const m = (window.__kbSubjects || []).find(s => s.id === id);
  return m ? m.title : id;
}

// 简易 Markdown → HTML 渲染（覆盖知识库文档用到的元素：标题/列表/粗体/行内代码/代码块/引用/表格/段落/分割线）
function renderMarkdown(md) {
  const lines = String(md || '').split('\n');
  let html = '';
  let inCode = false, codeLang = '', codeBuf = [];
  let inTable = false, tableBuf = [];
  let inList = false, listType = '';
  function closeList() { if (inList) { html += '</' + listType + '>'; inList = false; listType = ''; } }
  function closeTable() {
    if (inTable && tableBuf.length >= 2) {
      const header = tableBuf[0].split('|').slice(1, -1).map(c => c.trim());
      const rows = tableBuf.slice(2).map(r => r.split('|').slice(1, -1).map(c => c.trim()));
      html += '<table><thead><tr>' + header.map(h => '<th>' + inline(h) + '</th>').join('') + '</tr></thead><tbody>';
      for (const row of rows) html += '<tr>' + row.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>';
      html += '</tbody></table>';
    }
    inTable = false; tableBuf = [];
  }
  function inline(s) {
    return mdLink(mdImage(esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')));
  }
  // Markdown 图片 ![alt](url) → <img>（行内 + 独立行均走此转换；url 仅接受同源 /docs-images/ 路径）
  function mdImage(s) {
    return s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_m, alt, url) {
      const safe = /^\/docs-images\//.test(url) ? url : '';
      if (!safe) return '';
      return '<img class="kb-img" src="' + esc(url) + '" alt="' + esc(alt) + '" loading="lazy">';
    });
  }
  // Markdown 超链接 [text](url) → <a>（考古主题链接；仅允许同源 / 锚点 / http(s)，其它协议按纯文本，防 javascript: 注入）
  function mdLink(s) {
    return s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_m, text, url) {
      if (/^https?:\/\//i.test(url)) {
        return '<a class="kb-link" href="' + url + '" target="_blank" rel="noopener">' + text + '</a>';
      }
      if (/^[/#]/.test(url)) {
        return '<a class="kb-link" href="' + url + '">' + text + '</a>';
      }
      if (/\.md$/i.test(url)) {
        // 知识库内部文档链接：点一下跳到对应学科卷（避免真的跳到 404 的 .md 路径）
        return '<a class="kb-link kb-link-doc" href="#" data-md="' + esc(url) + '">' + text + '</a>';
      }
      return text; // javascript: 等危险协议 → 只留文字，丢链接
    });
  }
  // 知识库 .md 文档链接 → 学科 id 映射（与 server/workshop.js KNOWLEDGE_SUBJECTS 同源；用于文档内超链接跳转）
  var KB_DOC_FILE_TO_ID = {
    '学科-01-物理学-引路入门.md': 'physics',
    '学科-02-数学几何与测量-引路入门.md': 'math',
    '学科-03-天文学-引路入门.md': 'astronomy',
    '学科-04-历法纪时与置闰-引路入门.md': 'calendar',
    '学科-05-生态学动物行为-引路入门.md': 'ecology',
    '学科-06-考古学人类演化-引路入门.md': 'archaeology',
    '学科-07-地质学地貌与河道-引路入门.md': 'geology',
    '学科-08-植物学粟作与物候-引路入门.md': 'botany',
    '学科-09-材料工艺石器与用火-引路入门.md': 'craft',
    '学科-10-气候气象冰期与过冬-引路入门.md': 'climate',
    '学科-11-医学草药与伤病-引路入门.md': 'medicine'
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 代码块
    if (line.trim().startsWith('```')) {
      if (!inCode) { closeList(); closeTable(); inCode = true; codeLang = line.trim().slice(3); codeBuf = []; }
      else {
        html += '<pre><code' + (codeLang ? ' class="lang-' + esc(codeLang) + '"' : '') + '>' + esc(codeBuf.join('\n')) + '</code></pre>';
        inCode = false; codeLang = ''; codeBuf = [];
      }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }
    // 表格行
    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      closeList();
      if (!inTable) { inTable = true; tableBuf = []; }
      tableBuf.push(line.trim());
      continue;
    } else { closeTable(); }
    // 独立图片行（整行即 ![alt](url)）→ figure 图册块
    const imgLine = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (imgLine) { closeList(); const safe = /^\/docs-images\//.test(imgLine[2]) ? imgLine[2] : ''; if (safe) { html += '<figure class="kb-fig"><img class="kb-img" src="' + esc(safe) + '" alt="' + esc(imgLine[1]) + '" loading="lazy">' + (imgLine[1] ? '<figcaption>' + esc(imgLine[1]) + '</figcaption>' : '') + '</figure>'; } continue; }
    // 标题
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { closeList(); const level = h[1].length; html += '<h' + level + '>' + inline(h[2]) + '</h' + level + '>'; continue; }
    // 分割线
    if (/^-{3,}$/.test(line.trim())) { closeList(); html += '<hr>'; continue; }
    // 引用
    if (line.trim().startsWith('>')) { closeList(); html += '<blockquote>' + inline(line.trim().replace(/^>\s*/, '')) + '</blockquote>'; continue; }
    // 无序列表
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList || listType !== 'ul') { closeList(); html += '<ul>'; inList = true; listType = 'ul'; }
      html += '<li>' + inline(line.replace(/^\s*[-*]\s+/, '')) + '</li>';
      continue;
    }
    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      if (!inList || listType !== 'ol') { closeList(); html += '<ol>'; inList = true; listType = 'ol'; }
      html += '<li>' + inline(line.replace(/^\s*\d+\.\s+/, '')) + '</li>';
      continue;
    }
    // 空行
    if (!line.trim()) { closeList(); continue; }
    // 普通段落
    closeList();
    html += '<p>' + inline(line) + '</p>';
  }
  closeList(); closeTable();
  if (inCode) html += '<pre><code>' + esc(codeBuf.join('\n')) + '</code></pre>';
  return html;
}

// 知识库主渲染：活跃度浮出（个人/全局最近查阅）+ 十一学科卡片网格 + 文档详情
async function renderKnowledge() {
  if (!needAuth()) return;
  const res = await getJSON('/api/workshop/knowledge?token=' + encodeURIComponent(token));
  if (!res.ok) { main.innerHTML = '<div class="ws-col"><p class="ws-error">加载失败：' + esc(res.reason || '') + '</p></div>'; return; }
  const data = res.data || {};
  window.__kbSubjects = data.subjects || [];
  const personal = data.personalRecent || [];
  const global = data.globalRecent || [];

  // 浮出层：个人最近查阅 + 全局最近查阅（气泡形式，赛博霓虹 × 石器质感）
  let floatHTML = '<div class="kb-float-row">';
  floatHTML += '<div class="kb-float kb-float-me"><h4>你最近查阅</h4>';
  if (personal.length) {
    floatHTML += '<div class="kb-bubbles">' + personal.map(p =>
      '<span class="kb-bubble kb-bubble-me" title="' + esc(subjTitle(p.subjectId)) + '">' +
      esc(subjTitle(p.subjectId)) + '<i class="kb-bubble-time">' + esc(timeAgo(p.at)) + '</i></span>'
    ).join('') + '</div>';
  } else {
    floatHTML += '<p class="kb-empty">还没翻过任何一卷——挑一门点开看看。</p>';
  }
  floatHTML += '</div>';
  floatHTML += '<div class="kb-float kb-float-others"><h4>其他族人最近查阅</h4>';
  if (global.length) {
    floatHTML += '<div class="kb-bubbles">' + global.map(g =>
      '<span class="kb-bubble ' + (g.self ? 'kb-bubble-me' : 'kb-bubble-other') + '" title="' + esc(subjTitle(g.subjectId)) + '">' +
      (g.self ? '你' : '族人') + ' · ' + esc(subjTitle(g.subjectId)) +
      '<i class="kb-bubble-time">' + esc(timeAgo(g.at)) + '</i></span>'
    ).join('') + '</div>';
  } else {
    floatHTML += '<p class="kb-empty">还没有其他族人翻过书——你可以做第一个。</p>';
  }
  floatHTML += '</div></div>';

  // 图册（文档配图）：docs/images 下十一门学科的 KB 配图，点击即跳到对应学科卷
  let galleryHTML = '<div class="kb-gallery" id="kb-gallery">';
  for (const sub of data.subjects) {
    if (!sub.image) continue;
    galleryHTML += '<button class="kb-thumb" type="button" data-id="' + esc(sub.id) + '" title="' + esc(sub.num + ' · ' + sub.title) + '">' +
      '<img class="kb-thumb-img" src="' + esc(sub.image) + '" alt="' + esc(sub.title) + '" loading="lazy">' +
      '<span class="kb-thumb-cap">' + esc(sub.num) + ' ' + esc(sub.title) + '</span>' +
      '</button>';
  }
  galleryHTML += '</div>';

  // 十一学科卡片网格
  let gridHTML = '<div class="kb-grid" id="kb-grid">';
  for (const sub of data.subjects) {
    const hot = heatWord(sub.viewCount);
    const recent = sub.lastViewedAt && (Date.now() - sub.lastViewedAt < 1800000);
    gridHTML += '<div class="kb-card" data-id="' + esc(sub.id) + '" tabindex="0" role="button">' +
      '<div class="kb-card-num">' + esc(sub.num) + '</div>' +
      '<div class="kb-card-body">' +
        '<h3 class="kb-card-title">' + esc(sub.title) + '</h3>' +
        '<p class="kb-card-desc">' + esc(sub.desc) + '</p>' +
        '<div class="kb-card-meta">' +
          '<span class="kb-heat">' + esc(hot) + '</span>' +
          (recent ? '<span class="kb-pulse">有人在读</span>' : '') +
        '</div>' +
      '</div>' +
    '</div>';
  }
  gridHTML += '</div>';

  main.innerHTML = '<div class="kb-wrap">' + floatHTML +
    '<h3 class="kb-section-title">学科配图 · 文档图册</h3>' +
    galleryHTML +
    '<h3 class="kb-section-title">十一门学科 · 引路入门</h3>' +
    gridHTML +
    '<section class="kb-doc" id="kb-doc" hidden></section>' +
    '</div>';

  // 绑定卡片点击：记录查阅 → 拉取文档 → 渲染
  document.querySelectorAll('.kb-card').forEach(card => {
    const open = function () {
      document.querySelectorAll('.kb-card').forEach(c => c.classList.remove('sel'));
      card.classList.add('sel');
      openKnowledgeDoc(card.dataset.id);
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
  // 绑定图册缩略图点击：跳到对应学科文档
  document.querySelectorAll('.kb-thumb').forEach(thumb => {
    const jump = function () { openKnowledgeDoc(thumb.dataset.id); };
    thumb.addEventListener('click', jump);
    thumb.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(); } });
  });
  // 文档正文内 .md 超链接（README 等）→ 跳转对应学科卷（委托一次，随 tab 复渲染不重复绑定）
  if (!main._kbLinkBound) {
    main.addEventListener('click', function (e) {
      const a = e.target.closest && e.target.closest('.kb-link-doc');
      if (a) {
        e.preventDefault();
        const id = KB_DOC_FILE_TO_ID[a.getAttribute('data-md')];
        if (id) openKnowledgeDoc(id);
      }
    });
    main._kbLinkBound = true;
  }
}

// 打开单篇学科文档：POST 记录查阅 → GET 文档内容 → 渲染 markdown
async function openKnowledgeDoc(subjectId) {
  const docEl = $('#kb-doc');
  if (!docEl) return;
  docEl.hidden = false;
  docEl.innerHTML = '<p class="ws-loading">正在拂开石尘、展开这卷典籍……</p>';
  docEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // 记录查阅（有副作用；失败不阻塞阅读）
  fetch(API_BASE + '/api/workshop/knowledge/view?token=' + encodeURIComponent(token), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subjectId: subjectId })
  }).catch(() => {});
  // 拉取文档
  try {
    const res = await getJSON('/api/workshop/knowledge/' + encodeURIComponent(subjectId) + '/doc?token=' + encodeURIComponent(token));
    if (!res.ok || !res.data) { docEl.innerHTML = '<p class="ws-error">这卷典籍拉不出来——' + esc((res && res.error) || '稍后再试') + '</p>'; return; }
    const sub = res.data.subject || {};
    const cover = sub.image
      ? '<figure class="kb-cover">' +
        '<a class="kb-cover-link" href="kb-image.html?img=' + encodeURIComponent(sub.image) +
          '&title=' + encodeURIComponent(sub.num ? sub.num + ' · ' + sub.title : sub.title) + '" target="_blank" rel="noopener">' +
          '<img class="kb-cover-img" src="' + esc(sub.image) + '" alt="' + esc(sub.title || '') + '" loading="lazy">' +
        '</a>' +
        '<figcaption class="kb-cover-cap">本门学科配图 · <a href="kb-image.html?img=' + encodeURIComponent(sub.image) +
          '&title=' + encodeURIComponent(sub.num ? sub.num + ' · ' + sub.title : sub.title) + '" target="_blank" rel="noopener">查看大图 →</a></figcaption>' +
        '</figure>'
      : '';
    docEl.innerHTML = '<div class="kb-doc-head">' +
      '<button class="ws-btn ws-btn-ghost kb-doc-back" type="button">← 回到学科目录</button>' +
      '<h2 class="kb-doc-title">' + esc(sub.num ? sub.num + ' · ' : '') + esc(sub.title || '') + '</h2>' +
      '</div>' +
      cover +
      '<div class="kb-doc-body">' + renderMarkdown(res.data.content) + '</div>';
    docEl.querySelector('.kb-doc-back').addEventListener('click', () => {
      docEl.hidden = true;
      document.querySelectorAll('.kb-card').forEach(c => c.classList.remove('sel'));
      $('#kb-grid').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  } catch (e) {
    docEl.innerHTML = '<p class="ws-error">典籍展开失败——稍后再试。</p>';
  }
}

// ---------- 启动 ----------
renderEnterWorld();  // 单一入口：点「进入 MUD 世界」新页面打开游戏（身份/密钥由游戏页自理）
initTabs();
render();
