// workshop.js —— 知识中心独立页前端
// 复用游戏页登录态：localStorage['mud_identity_token']（client/app.js 第 6 行同款键）。
// 双开设计：本页纯 REST，不建 Socket.IO、不 enterWorld，与游戏页互不顶替。
'use strict';

const TOKEN_KEY = 'mud_identity_token';
const $ = (sel) => document.querySelector(sel);

let token = localStorage.getItem(TOKEN_KEY) || '';
let currentTab = 'physics';
let selected = null;       // 当前列表选中项
let pollTimer = null;

const main = $('#ws-main');

// ---------- 初始化登录态 ----------
function initAuth() {
  const input = $('#ws-token');
  input.value = token;
  input.addEventListener('change', () => {
    token = input.value.trim();
    localStorage.setItem(TOKEN_KEY, token);
    refreshAuthState();
    render();
  });
  refreshAuthState();
}
async function refreshAuthState() {
  const pill = $('#ws-auth-state');
  if (!token) { pill.textContent = '未登录'; pill.className = 'ws-pill'; return; }
  // 用私有 skills 接口探活（401 即未登录）
  try {
    const r = await fetch('/api/workshop/skills?token=' + encodeURIComponent(token));
    if (r.ok) { pill.textContent = '已登录'; pill.className = 'ws-pill ok'; }
    else { pill.textContent = '令牌无效'; pill.className = 'ws-pill'; }
  } catch { pill.textContent = '离线'; pill.className = 'ws-pill'; }
}

// ---------- 工具 ----------
async function getJSON(url) {
  const r = await fetch(url);
  return r.json();
}
// 铁律 1：玩家可见文案零裸阿拉伯数字。整数转汉字（公式字段除外——公式是纯符号，允许数字）。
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
function needAuth() {
  if (!token) {
    main.innerHTML = '<div class="ws-col"><p class="ws-empty">还没认出身份——先回游戏页登录你的角色，' +
      '把右上角那串身份令牌粘到本页右上角的输入框里。</p>' +
      '<p class="ws-empty"><a href="/index.html" style="color:var(--ws-accent,#7fe7ff)">回游戏页 ↗</a></p></div>';
    return false;
  }
  return true;
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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
  else if (module === 'landmarks') { rows = data; titleFn = r => r.name; descFn = r => (r.fragment || ''); }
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
  rows.forEach((row) => {
    const li = document.createElement('li');
    li.innerHTML = '<div class="t">' + esc(titleFn(row)) + '</div><div class="s">' + esc(descFn(row)) + '</div>';
    li.addEventListener('click', () => {
      listEl.querySelectorAll('li').forEach(x => x.classList.remove('sel'));
      li.classList.add('sel');
      renderDetail(module, row);
    });
    listEl.appendChild(li);
  });
}

function renderDetail(module, row) {
  const el = $('#ws-detail');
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
  el.innerHTML = html || '<p class="ws-empty">无详情。</p>';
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
  const topics = await getJSON('/api/workshop/research/topics?token=' + encodeURIComponent(token));
  main.innerHTML = '<div class="ws-research-grid">' +
    '<section class="ws-col"><h3>选个研究主题</h3><div class="ws-topics" id="ws-topics"></div></section>' +
    '<section class="ws-col"><h3>进行中 / 可领取</h3><div id="ws-active"></div>' +
    '<p class="ws-empty" style="margin-top:12px">领过的报告收在隔壁「报告记事」里，随时回看。</p></section>' +
    '</div>';
  const box = $('#ws-topics');
  (topics.items || []).forEach(t => {
    const div = document.createElement('div');
    div.className = 'ws-topic';
    div.innerHTML = '<div class="tt">' + esc(t.title) + '</div>' +
      '<div class="td">' + esc(t.desc || '') + '</div>' +
      '<div class="ws-cost">耗料：' + esc(t.costText || '') +
      '　约 ' + cnInt(Math.round(t.durationMs / 1000)) + ' 秒</div>';
    div.addEventListener('click', () => startResearch(t, div));
    box.appendChild(div);
  });
  await refreshResearch();
  if (!pollTimer) pollTimer = setInterval(() => { if (currentTab === 'research') refreshResearch(); }, 3000);
}

async function startResearch(topic, el) {
  const r = await fetch('/api/workshop/research/start?token=' + encodeURIComponent(token), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topicId: topic.id })
  });
  const j = await r.json();
  if (!j.ok) {
    const err = document.createElement('div');
    err.className = 'ws-error'; err.textContent = j.error || '发起失败';
    el.appendChild(err); setTimeout(() => err.remove(), 3000);
    return;
  }
  el.classList.add('sel');
  await refreshResearch();
}

async function refreshResearch() {
  const act = await getJSON('/api/workshop/research/active?token=' + encodeURIComponent(token));
  const actBox = $('#ws-active'); if (!actBox) return;
  if (!act.ok) { actBox.innerHTML = '<p class="ws-error">' + esc(act.reason || '未登录') + '</p>'; return; }
  if (!act.items.length) actBox.innerHTML = '<p class="ws-empty">暂无进行中的研究。点左边主题开一桩。</p>';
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
  main.innerHTML = '<div class="ws-col"><h3>报告记事（' + cnInt((done.items || []).length) + '）</h3>' +
    '<div id="ws-done"></div></div>';
  const doneBox = $('#ws-done');
  if (!done.items.length) doneBox.innerHTML = '<p class="ws-empty">还没有领过研究报告。到「研究台」挑个主题，烧料磨一桩，完了来领。</p>';
  else doneBox.innerHTML = done.items.map(item => reportHTML(item)).join('');
}

function itemHTML(r) {
  const pct = Math.round((r.progress || 0) * 100);
  const btn = r.done
    ? '<button class="ws-btn ghost" data-id="' + esc(r.id) + '">领取报告</button>'
    : '<span class="ws-ready">研究中 · ' + esc(progressWord(r.progress || 0)) + '</span>';
  return '<div class="ws-active-item"><div class="head"><b>' + esc(r.title) + '</b>' + btn + '</div>' +
    '<div class="ws-progress"><i style="width:' + pct + '%"></i></div></div>';
}
function reportHTML(r) {
  const rep = r.report || {};
  return '<div class="ws-report"><p class="rt">' + esc(rep.title || r.title) + '</p>' +
    (rep.lines || []).map(l => '<p>' + esc(l) + '</p>').join('') + '</div>';
}

async function collect(id) {
  const r = await fetch('/api/workshop/research/' + encodeURIComponent(id) + '/collect?token=' + encodeURIComponent(token), { method: 'POST' });
  await r.json();
  await refreshResearch();
}

// ---------- 启动 ----------
initAuth();
initTabs();
render();
