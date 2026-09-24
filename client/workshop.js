/* client/workshop.js — 工作室（知识中心）独立页渲染
   走唯一数据层 REST /api/workshop/*（B 方案：独立页为主、游戏内弹层为辅，双开不互斥）。
   叙事铁律：面向玩家的展示文案零裸阿拉伯数字（汉字数字化）。 */
'use strict';

(function () {
  var TOKEN_KEY = 'mud_identity_token';
  var main = document.getElementById('ws-main');
  var nav = document.getElementById('ws-nav');
  var loading = document.getElementById('ws-loading');
  var current = 'physics';

  var D = '零一二三四五六七八九';
  function cnNum(n) {
    n = Math.max(0, Math.floor(n || 0));
    if (n === 0) return '零';
    var s = '', r = n, i;
    var units = [['千', 1000], ['百', 100], ['十', 10]];
    for (i = 0; i < units.length; i++) {
      var v = units[i][1], q = Math.floor(r / v);
      if (q) { s += D[q] + units[i][0]; r -= q * v; }
      else if (s) s += '零';
    }
    if (r) s += D[r];
    return s;
  }
  function madeText(c) { return c <= 0 ? '还没做出来过' : c === 1 ? '做成过一回' : c < 5 ? '做成了几回' : '做过许多回'; }
  function taughtText(c) { return c <= 0 ? '还没教过人' : c === 1 ? '教过一个人' : c < 5 ? '教过几个人' : '教过许多人'; }
  function coordText(xm, ym) { return '地图坐标：' + cnNum(xm) + ' · ' + cnNum(ym); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function esc(s) { return String(s == null ? '' : s); }
  function showLoading(msg) { loading.textContent = msg || '正在拂开石尘、点亮面板……'; loading.style.display = 'block'; }
  function hideLoading() { loading.style.display = 'none'; }
  function clear() { main.textContent = ''; }

  function setNav(m) {
    current = m;
    var bs = document.querySelectorAll('.ws-tab');
    for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('active', bs[i].dataset.mod === m);
  }
  function token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }

  // ============ 身份区（B 方案：工作室 = 主登录界面）============
  // 工作室页不建 Socket.IO，登录走 REST：probe 只读（对不上明说），claim 认领/新建。
  var identityEl = document.getElementById('ws-identity');
  var CLAIM_URL = '/api/identity/claim';
  var PROBE_URL = '/api/identity/probe';
  var testKeyCache = '';
  var goSel = null;   // 进游戏二选菜单（新开 / 跳转）

  function postJSON(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      credentials: 'same-origin'
    }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  function setToken(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch (e) {} }
  function roleLabel(r) { return ({ scout: '追踪者', crafter: '工匠', spearer: '矛手', leader: '首领', member: '族人' })[r] || '族人'; }
  function copyText(t, btn) {
    navigator.clipboard.writeText(t).then(function () {
      btn.textContent = '已抄下';
      setTimeout(function () { btn.textContent = '抄下'; }, 1800);
    }).catch(function () { btn.textContent = '抄不了，请手动复制'; });
  }

  function renderIdentityGuest(msg) {
    identityEl.textContent = '';
    identityEl.appendChild(el('p', 'ws-id-note', msg || '这里是身份门槛：没有密钥，就没有你这个人。密钥即身份，丢了就没了。'));
    var btnNew = el('button', 'ws-btn', '新建密钥');
    btnNew.type = 'button';
    btnNew.addEventListener('click', function () {
      postJSON(CLAIM_URL, { token: null }).then(function (j) {
        if (!j.ok) { renderIdentityGuest('认领失败，稍后再试。'); return; }
        testKeyCache = j.testKey || '';
        setToken(j.token);
        renderIdentityHome(j);
      }).catch(function () { renderIdentityGuest('认领失败，稍后再试。'); });
    });
    identityEl.appendChild(btnNew);
    var row = el('div', 'ws-id-row');
    var input = el('input', 'ws-key-input');
    input.type = 'text';
    input.placeholder = '凭密钥归来：贴进那串密钥';
    var btnGo = el('button', 'ws-btn', '归来');
    btnGo.type = 'button';
    function go() { resumeKey(input.value); }
    btnGo.addEventListener('click', go);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    row.appendChild(input); row.appendChild(btnGo);
    identityEl.appendChild(row);
    var tb = el('button', 'ws-btn ws-btn-ghost', '载入测试密钥（内部）');
    tb.type = 'button';
    tb.hidden = !testKeyCache;
    tb.addEventListener('click', function () { if (testKeyCache) resumeKey(testKeyCache); });
    identityEl.appendChild(tb);
  }

  function resumeKey(k) {
    k = (k || '').trim();
    if (!k) { renderIdentityGuest('把你存下的那串密钥贴进来。'); return; }
    postJSON(PROBE_URL, { token: k }).then(function (j) {
      if (!j.ok || !j.exists) { renderIdentityGuest((j && j.message) || '这串密钥对不上任何已知身份——是不是记岔了？'); return; }
      return postJSON(CLAIM_URL, { token: j.token }).then(function (c) {
        if (!c.ok) throw new Error('claim fail');
        testKeyCache = c.testKey || '';
        setToken(c.token);
        renderIdentityHome(c);
      });
    }).catch(function () { renderIdentityGuest('归来失败，稍后再试。'); });
  }

  function renderIdentityHome(sum) {
    identityEl.textContent = '';
    // 头像 = 游戏入口（B 方案核心：点头像回荒原；新开 / 跳转二选）
    var avatar = el('button', 'ws-avatar', '');
    avatar.type = 'button';
    avatar.title = '游戏入口：点这里回荒原';
    avatar.addEventListener('click', goGame);
    avatar.appendChild(el('div', 'ws-avatar-face', sum.living ? (sum.living.name || '族').slice(0, 1) : '新'));
    identityEl.appendChild(avatar);
    var info = el('div', 'ws-id-info');
    if (sum.living) {
      info.appendChild(el('p', 'ws-id-name', sum.living.name));
      info.appendChild(el('p', 'ws-id-sub', '分工：' + roleLabel(sum.living.role) + ' · ' + (sum.living.note || '')));
    } else {
      info.appendChild(el('p', 'ws-id-name', '还没有角色'));
      info.appendChild(el('p', 'ws-id-sub', '点开头像，去荒原上睁眼立契。'));
    }
    info.appendChild(el('p', 'ws-id-key', '密钥已定，抄下留好——丢了就是没了：'));
    var keyline = el('div', 'ws-key-line');
    keyline.appendChild(el('code', 'ws-key-code', sum.token));
    var btnCopy = el('button', 'ws-btn ws-btn-ghost', '抄下');
    btnCopy.type = 'button';
    btnCopy.addEventListener('click', function () { copyText(sum.token, btnCopy); });
    keyline.appendChild(btnCopy);
    info.appendChild(keyline);
    var enter = el('button', 'ws-btn ws-btn-enter', sum.living ? '进入荒原 →' : '去荒原立契 →');
    enter.type = 'button';
    enter.addEventListener('click', goGame);
    info.appendChild(enter);
    identityEl.appendChild(info);
    // 换一个人：抹掉本机密钥（角色还在，但没了密钥就回不来）
    var forget = el('button', 'ws-btn ws-btn-ghost', '换一个人（忘掉这把密钥）');
    forget.type = 'button';
    forget.addEventListener('click', function () {
      if (!confirm('把这串密钥从这台机器上抹掉？角色还在，但没了密钥就回不来了。')) return;
      try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
      renderIdentityGuest();
    });
    identityEl.appendChild(forget);
  }

  // 进游戏二选：新开一页（PC 双开：一边游戏一边查知识）或当前页跳转
  function goGame() {
    if (goSel) { goSel.remove(); goSel = null; return; }
    goSel = el('div', 'ws-go-sel');
    goSel.appendChild(el('p', 'ws-go-hint', '游戏入口，选个打开方式：'));
    var a1 = el('button', 'ws-btn', '新开一页（可一边游戏一边查知识）');
    a1.type = 'button';
    a1.addEventListener('click', function () { window.open('index.html', '_blank'); });
    var a2 = el('button', 'ws-btn', '就在这一页进入');
    a2.type = 'button';
    a2.addEventListener('click', function () { window.location.href = 'index.html'; });
    goSel.appendChild(a1); goSel.appendChild(a2);
    identityEl.appendChild(goSel);
  }

  function initIdentity() {
    var t = token();
    if (!t) { renderIdentityGuest(); return; }
    postJSON(CLAIM_URL, { token: t }).then(function (j) {
      if (!j.ok) { renderIdentityGuest('身份确认失败，稍后再试。'); return; }
      testKeyCache = j.testKey || '';
      renderIdentityHome(j);
    }).catch(function () { renderIdentityGuest('身份确认失败，稍后再试。'); });
  }

  function fetchJSON(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function card(title, sub, bodyEls) {
    var c = el('div', 'card');
    if (title) c.appendChild(el('h3', null, title));
    if (sub) c.appendChild(el('div', 'sub', sub));
    for (var i = 0; i < bodyEls.length; i++) { var n = bodyEls[i]; if (n) c.appendChild(n); }
    return c;
  }

  function renderPhysics(rows) {
    clear(); hideLoading();
    var head = el('div', 'mod-head');
    head.appendChild(el('span', 'mod-title', '物理教学提纲'));
    head.appendChild(el('span', 'mod-desc', '背后支撑这个世界的真实公式——会用数学，活得更久。'));
    main.appendChild(head);
    var grid = el('div', 'grid');
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], items = [];
      items.push(el('p', 'sub', '用在：' + r.application));
      items.push(el('div', 'formula', r.formula));
      var ul = el('ul');
      (r.know || []).forEach(function (k) { ul.appendChild(el('li', null, k)); });
      items.push(ul);
      grid.appendChild(card(r.method, '提纲第 ' + cnNum(r.id) + ' 则', items));
    }
    main.appendChild(grid);
  }

  function dangerCls(d) { return d === '温驯' ? 'danger-low' : d === '需留心' ? 'danger-mid' : 'danger-high'; }
  function renderSpecies(list) {
    clear(); hideLoading();
    var head = el('div', 'mod-head');
    head.appendChild(el('span', 'mod-title', '族群图鉴'));
    head.appendChild(el('span', 'mod-desc', '这些走兽住在哪、怕什么、怎么猎——猎前先看这本账。'));
    main.appendChild(head);
    var grid = el('div', 'grid');
    for (var i = 0; i < list.length; i++) {
      var s = list[i], items = [];
      items.push(el('div', 'sub', '栖于：' + (s.regions.join('、') || '荒原') + (s.large ? ' · 庞然大物' : '')));
      items.push(el('p', null, s.habit));
      items.push(el('p', null, '猎法：' + esc(s.hunt) + (s.needsWater ? ' · 逐水而居，靠近水泉更常见' : '')));
      items.push(el('p', null, '可得的：' + ((s.loot || []).join('、') || '—')));
      var tags = el('div');
      tags.appendChild(el('span', 'tag ' + dangerCls(s.dangerText), '危险：' + s.dangerText));
      tags.appendChild(el('span', 'tag', '出没：' + s.densityText));
      items.push(tags);
      grid.appendChild(card(s.label, '', items));
    }
    main.appendChild(grid);
  }

  function renderLandmarks(data) {
    clear(); hideLoading();
    var head = el('div', 'mod-head');
    head.appendChild(el('span', 'mod-title', '地图地标'));
    head.appendChild(el('span', 'mod-desc', '这片荒原的命名之地与天地分界——认得出它们，就认得出路。'));
    main.appendChild(head);
    var g1 = el('div', 'grid');
    (data.landmarks || []).forEach(function (l) {
      var items = [];
      if (l.fragment) items.push(el('p', null, '残片：' + l.fragment));
      items.push(el('p', null, l.desc));
      items.push(el('p', 'coord', coordText(l.metersX, l.metersY)));
      g1.appendChild(card(l.name, '命名的地标', items));
    });
    main.appendChild(g1);
    var bandTitle = el('div', 'mod-head');
    bandTitle.style.marginTop = '24px';
    bandTitle.appendChild(el('span', 'mod-title', '天地分界（地形带）'));
    bandTitle.appendChild(el('span', 'mod-desc', '由北到南，地势与草木如何分野。'));
    main.appendChild(bandTitle);
    var g2 = el('div', 'grid');
    (data.bands || []).forEach(function (b) {
      var items = [];
      items.push(el('p', null, '草木：' + b.veg + ' —— ' + b.detail));
      items.push(el('p', null, b.slopeFeel));
      var c = card(b.name, '', items);
      c.classList.add('band');
      g2.appendChild(c);
    });
    main.appendChild(g2);
  }

  function renderSkills(list) {
    clear(); hideLoading();
    var head = el('div', 'mod-head');
    head.appendChild(el('span', 'mod-title', '私有技能库'));
    head.appendChild(el('span', 'mod-desc', '你自己琢磨出来的私门手艺——研究来的，教给族人的。'));
    main.appendChild(head);
    if (!list.length) {
      main.appendChild(el('p', 'empty', '还没有自己研究出来的手艺。用「研究 做法」去荒原上琢磨吧，或让族人当面教你。'));
      return;
    }
    var grid = el('div', 'grid');
    for (var i = 0; i < list.length; i++) {
      var s = list[i], items = [];
      if (s.desc) items.push(el('p', null, s.desc));
      if (s.materials && s.materials.length) items.push(el('p', null, '用料：' + s.materials.join('、')));
      if (s.stages && s.stages.length) items.push(el('p', null, '工序：' + s.stages.join(' → ')));
      var tags = el('div');
      tags.appendChild(el('span', 'tag', madeText(s.madeCount)));
      tags.appendChild(el('span', 'tag', taughtText(s.taughtTo)));
      items.push(tags);
      grid.appendChild(card(s.name, '私门手艺', items));
    }
    main.appendChild(grid);
  }

  function renderReport(chronicle, discovery) {
    clear(); hideLoading();
    var head = el('div', 'mod-head');
    head.appendChild(el('span', 'mod-title', '研究报告记事'));
    head.appendChild(el('span', 'mod-desc', '这个世界记下的要事，与你走过的足迹。'));
    main.appendChild(head);
    if (discovery) {
      var d = el('div', 'card');
      d.appendChild(el('h3', null, '我的足迹'));
      var t = el('div');
      t.appendChild(el('span', 'tag', '点亮地标 ' + cnNum(discovery.landmarkCount)));
      t.appendChild(el('span', 'tag', '认下资源 ' + cnNum(discovery.resourceCount)));
      d.appendChild(t);
      if (discovery.landmarksSeen.length) d.appendChild(el('p', null, '见过：' + discovery.landmarksSeen.map(function (m) { return m.name; }).join('、')));
      else d.appendChild(el('p', null, '还没点亮过任何命名地标。'));
      main.appendChild(d);
    }
    var cTitle = el('div', 'mod-head');
    cTitle.style.marginTop = '20px';
    cTitle.appendChild(el('span', 'mod-title', '编年史'));
    cTitle.appendChild(el('span', 'mod-desc', '族里记下的要事——只记值得世代传说的，不记琐碎。'));
    main.appendChild(cTitle);
    var entries = chronicle && chronicle.entries ? chronicle.entries : (Array.isArray(chronicle) ? chronicle : []);
    if (!entries.length) { main.appendChild(el('p', 'empty', '还没有传世的篇章。时代的刻痕，要等你们去书写。')); return; }
    var grid = el('div', 'grid');
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i], items = [];
      items.push(el('p', null, e.text || e.title || e.entry || ''));
      if (e.author) items.push(el('p', 'sub', '记：' + e.author));
      grid.appendChild(card(e.title || '一则记事', '', items));
    }
    main.appendChild(grid);
  }

  function fail(msg, e, cta) {
    clear(); hideLoading();
    main.appendChild(el('p', 'error', msg + (e && e.message ? '（' + e.message + '）' : '')));
    if (cta) {
      var a = el('a', 'ws-enter', cta);
      a.href = 'index.html';
      var wrap = el('div'); wrap.style.textAlign = 'center'; wrap.appendChild(a);
      main.appendChild(wrap);
    }
  }

  function loadPhysics() {
    showLoading('正在拂开石尘、点亮面板……');
    fetchJSON('/api/workshop/public/physics').then(function (j) { renderPhysics(j.data || []); }).catch(function (e) { fail('物理教学读不到，稍后再试。', e); });
  }
  function loadSpecies() {
    showLoading('正在点数走兽、记下习性……');
    fetchJSON('/api/workshop/public/species').then(function (j) { renderSpecies(j.data || []); }).catch(function (e) { fail('族群图鉴读不到，稍后再试。', e); });
  }
  function loadLandmarks() {
    showLoading('正在丈量天地、命名地标……');
    fetchJSON('/api/workshop/public/landmarks').then(function (j) { renderLandmarks(j.data || { landmarks: [], bands: [] }); }).catch(function (e) { fail('地图地标读不到，稍后再试。', e); });
  }
  function loadSkills() {
    showLoading('正在翻检私门手艺……');
    var t = token();
    if (!t) { fail('要先登录荒原，才能看自己的手艺账。', null, '去登录'); return; }
    fetchJSON('/api/workshop/skills?token=' + encodeURIComponent(t)).then(function (j) { renderSkills(j.data || []); }).catch(function (e) { fail('技能库读不到，稍后再试。', e); });
  }
  function loadReport() {
    showLoading('正在展开编年史、描画足迹……');
    var t = token();
    Promise.all([
      fetchJSON('/api/chronicle').catch(function () { return { entries: [] }; }),
      t ? fetchJSON('/api/workshop/discovery?token=' + encodeURIComponent(t)).catch(function () { return null; }) : Promise.resolve(null)
    ]).then(function (rs) { renderReport(rs[0].data || rs[0], rs[1] ? rs[1].data : null); }).catch(function (e) { fail('研究报告读不到，稍后再试。', e); });
  }

  var LOADERS = { physics: loadPhysics, species: loadSpecies, landmarks: loadLandmarks, skills: loadSkills, report: loadReport };

  nav.addEventListener('click', function (e) {
    var b = e.target.closest('.ws-tab');
    if (!b) return;
    setNav(b.dataset.mod);
    (LOADERS[b.dataset.mod] || loadPhysics)();
  });

  setNav('physics');
  loadPhysics();
  initIdentity();   // B 方案：工作室打开即确认身份（未登录 → 身份门槛；已登录 → 头像游戏入口）
})();
