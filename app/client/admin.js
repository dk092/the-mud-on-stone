// admin.js — 运营后台前端
// 数据全部来自 /api/admin/*（server/admin.js），写操作需 x-admin-token。
// 后台是**运营视图**：铁律 1「无数值化」只约束面向玩家的呈现，
// 所以这里同时给"玩家看到的档位词"和"运营判断用的数值"，两者并排便于对照。

'use strict';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'mud_admin_token';
let token = localStorage.getItem(TOKEN_KEY) || '';
let view = 'overview';
let timer = null;
let DATA = {};

// 子路径部署时，/api/admin/* 请求需带上页面所在目录前缀，否则被代理 404；根部署时为空。
const API_BASE = (function () {
  const dir = window.location.pathname.replace(/\/[^\/]*$/, '');
  return (window.location.origin + dir).replace(/\/$/, '');
})();

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmtTime(ts) {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); } catch (e) { return String(ts); }
}
function fmtDur(ms) {
  const s = Math.floor((ms || 0) / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return (d ? d + ' 天 ' : '') + (h ? h + ' 小时 ' : '') + m + ' 分';
}

function fmtBytes(bytes) {
  bytes = Number(bytes) || 0;
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

async function api(path, opts) {
  const res = await fetch(API_BASE + '/api/admin/' + path, Object.assign({
    headers: token ? { 'x-admin-token': token } : {}
  }, opts || {}));
  if (res.status === 403) {
    // 服务端的 403 正文带了具体原因（令牌无效 / 需要一次性令牌 / 未开放），优先用它
    let why = '';
    try { const j = await res.json(); why = (j && j.error) || ''; } catch (e) {}
    toast('没有权限：' + (why || (token ? '令牌无效' : '请填写管理员令牌')), true);
    throw new Error('403');
  }
  return res.json();
}

async function doOp(op, args) {
  const res = await fetch(API_BASE + '/api/admin/op', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { 'x-admin-token': token } : {}),
    body: JSON.stringify(Object.assign({ op }, args || {}))
  });
  const j = await res.json();
  if (j && j.ok) { toast('已执行：' + (j.note || op)); refresh(); }
  else toast('失败：' + ((j && j.error) || '未知'), true);
}

function toast(msg, bad) {
  const t = $('admin-toast');
  t.textContent = msg;
  t.className = 'admin-toast' + (bad ? ' bad' : '');
  t.hidden = false;
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.hidden = true; }, 4000);
}

// ============ 各视图渲染 ============
const VIEWS = {};

VIEWS.overview = (d) => {
  const s = d.server || {}, w = d.world || {}, e = d.ecology || {}, c = d.civilization || {}, win = d.winter || {};
  return `
    <div class="card-grid">
      <div class="card">
        <h3>服务器</h3>
        <div class="kv"><span>运行</span><b>${esc(fmtDur(s.uptimeMs))}</b></div>
        <div class="kv"><span>堆内存</span><b>${esc(s.nodeHeapMB)} MB</b></div>
        <div class="kv"><span>常驻</span><b>${esc(s.rssMB)} MB</b></div>
        <div class="kv"><span>托管策略</span><b class="tag">${esc(s.policy)}</b></div>
        <div class="kv"><span>自动翻档</span><b class="tag">${s.autoAdvance ? '开' : '关（等运营）'}</b></div>
      </div>
      <div class="card">
        <h3>世界</h3>
        <div class="kv"><span>族人</span><b>${esc(w.players)}</b></div>
        <div class="kv"><span>在线 / 托管</span><b>${esc(w.online)} / ${esc(w.offline)}</b></div>
        <div class="kv"><span>兽群</span><b>${esc(w.herds)}</b></div>
        <div class="kv"><span>岩洞</span><b>${esc(w.shelters)}</b></div>
        <div class="kv"><span>资源点</span><b>${esc(w.resources)}</b></div>
      </div>
      <div class="card">
        <h3>生态</h3>
        <div class="kv"><span>象群情绪</span><b class="tag">${esc(e.moodName || e.mood || '—')}</b></div>
        <div class="kv"><span>狩猎压力</span><b>${esc(e.huntingPressure)}</b></div>
        <div class="kv"><span>草地存留</span><b>${e.grassRatio == null ? '—' : Math.round(e.grassRatio * 100) + '%'}</b></div>
      </div>
      <div class="card">
        <h3>文明</h3>
        <div class="kv"><span>阶段</span><b class="tag">${esc(c.stage)}</b></div>
        <div class="kv"><span>自</span><b>${esc(fmtTime(c.since))}</b></div>
        <div class="kv"><span>待翻档</span><b>${c.pending ? esc(JSON.stringify(c.pending)) : '无'}</b></div>
      </div>
      <div class="card">
        <h3>过冬家底</h3>
        <div class="kv"><span>仓储（份）</span><b>${esc(win.larderPortions)}</b></div>
        <div class="kv"><span>燃着的火</span><b>${esc(win.litFires)}</b></div>
        <div class="kv"><span>未分割尸体</span><b>${esc(win.carcasses)}</b></div>
        <div class="kv"><span>冻窖</span><b>${esc(win.cacheStores)}</b></div>
        <div class="kv"><span>陷阱</span><b>${esc(win.traps)}</b></div>
      </div>
    </div>
    <p class="hint">数值口径：1 份肉 ≈ 0.375 kg；庇护区 6 份/人·天。冬天 6 份 × 人数 × 180 天 ≈ 需要 0.75 头成年猛犸（≈7200 份）。</p>`;
};

VIEWS.players = (d) => {
  const rows = (d.players || []).map(p => `
    <tr class="${p.dead ? 'dead' : ''}">
      <td>${esc(p.name)}<div class="sub">${esc(p.roleCn)}</div></td>
      <td>${p.online ? '<b class="tag green">在线</b>' : '<b class="tag">托管</b>'}${p.caretakerMode ? '<div class="sub">' + esc(p.caretakerMode) + '</div>' : ''}</td>
      <td>${esc(p.x)}, ${esc(p.y)}<div class="sub">${p.inShelter ? '洞内' : '露天'}</div></td>
      <td>${esc(p.words.overall || '—')}<div class="sub">${esc(p.words.stage || '')} · ${esc(p.ageYears)} 岁</div></td>
      <td class="num">${esc(p.raw.hunger)} / ${esc(p.raw.thirst)}</td>
      <td class="num">${esc(p.raw.fatigue)} / ${esc(p.raw.health)}</td>
      <td>${esc(p.busy)}<div class="sub">会 ${esc(p.known)} · 熟 ${esc(p.skilled)}</div></td>
      <td>${p.dead ? '<span class="tag red">已长眠</span>' : (p.wounded ? '<span class="tag red">濒死窗口</span>' : (p.illness ? '<span class="tag">染病</span>' : '—'))}</td>
      <td>${p.online ? `<button class="admin-btn tiny" data-kick="${esc(p.id)}">交回托管</button>` : '—'}</td>
    </tr>`).join('');
  return `<div class="card wide">
    <h3>族人（${(d.players || []).length}）</h3>
    <div class="table-scroll"><table>
      <thead><tr><th>名字</th><th>状态</th><th>位置</th><th>体感（玩家所见）</th><th>饱/渴</th><th>累/健康</th><th>手上活计</th><th>异常</th><th>操作</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="9" class="empty">荒原上还没有人。</td></tr>'}</tbody>
    </table></div>
    <p class="hint">饱/渴、累/健康是 0-100 的**运营数值**，玩家只能看到左边的档位词（铁律 1）。</p>
  </div>`;
};

VIEWS.ecology = (d) => {
  const s = d.snapshot || {}, pr = d.pressure || {}, at = d.attribution;
  const herds = (d.herds || []).map(h => `
    <tr class="${h.gone ? 'dead' : ''}">
      <td>${esc(h.name || h.id)}</td><td>${esc(h.kind || '—')}</td>
      <td class="num">${esc(h.count)}</td><td>${esc(h.x)}, ${esc(h.y)}</td>
      <td>${h.gone ? '<span class="tag red">已灭绝</span>' : (h.irrecoverable ? '<span class="tag red">不可恢复</span>' : '在野')}</td>
    </tr>`).join('');
  return `<div class="card-grid">
      <div class="card"><h3>情绪与压力</h3>
        <div class="kv"><span>情绪</span><b class="tag">${esc(s.moodName || s.mood || '—')}</b></div>
        <div class="kv"><span>狩猎压力</span><b>${esc(s.huntingPressure)}</b></div>
        <div class="kv"><span>累计·人为</span><b>${esc(pr.human)}</b></div>
        <div class="kv"><span>累计·气候</span><b>${esc(pr.climate)}</b></div>
      </div>
      <div class="card"><h3>灭绝归因</h3>
        ${at ? `<div class="kv"><span>人为</span><b>${esc(at.human)}%</b></div>
        <div class="kv"><span>气候</span><b>${esc(at.climate)}%</b></div>
        <p class="hint">这是**编年史素材**：玩家永远看不到百分比，只会读到一段叙事。</p>`
        : '<p class="empty">兽群尚在，谈不上归因。</p>'}
      </div>
    </div>
    <div class="card wide"><h3>兽群</h3>
      <div class="table-scroll"><table>
        <thead><tr><th>群</th><th>物种</th><th>头数</th><th>位置</th><th>状态</th></tr></thead>
        <tbody>${herds || '<tr><td colspan="5" class="empty">没有兽群。</td></tr>'}</tbody>
      </table></div>
    </div>
    <div class="card wide"><h3>线下运营素材（exportForOffline）</h3>
      <pre class="code">${esc(JSON.stringify(d.offlinePack, null, 2))}</pre>
    </div>`;
};

VIEWS.stock = (d) => {
  const stores = (d.stores || []).map(s => `<tr>
    <td>${esc(s.name || s.id)}</td><td>${esc(s.kind || '—')}</td>
    <td>${esc(s.x)}, ${esc(s.y)}</td>
    <td class="num">${esc(s.used)} / ${esc(s.cap)}</td>
    <td><pre class="code inline">${esc(JSON.stringify(s.summary))}</pre></td></tr>`).join('');
  const fires = (d.fires || []).map(f => `<tr><td>${esc(f.id)}</td><td>${esc(f.x)}, ${esc(f.y)}</td><td>${f.lit ? '燃着' : '灭了'}</td><td class="num">${esc(f.secLeft)}s</td></tr>`).join('');
  const bodies = (d.carcasses || []).map(c => `<tr><td>${esc(c.id)}</td><td>${esc(c.kind || '—')}</td><td>${esc(c.x)}, ${esc(c.y)}</td><td class="num">${esc(c.portions)}</td><td>${c.frozen ? '<span class="tag red">冻透作废</span>' : esc(c.state || '—')}</td></tr>`).join('');
  const pits = (d.traps || []).map(t => `<tr><td>${esc(t.id)}</td><td>${esc(t.type || '—')}</td><td>${esc(t.x)}, ${esc(t.y)}</td><td>${esc(t.state || '—')}</td><td>${esc(t.owner || '—')}</td></tr>`).join('');
  return `
    <div class="card wide"><h3>粮仓 / 冻窖</h3><div class="table-scroll"><table>
      <thead><tr><th>名</th><th>类型</th><th>位置</th><th>存量/容量</th><th>明细</th></tr></thead>
      <tbody>${stores || '<tr><td colspan="5" class="empty">还没有存粮。</td></tr>'}</tbody></table></div></div>
    <div class="card"><h3>火塘</h3><div class="table-scroll"><table>
      <thead><tr><th>ID</th><th>位置</th><th>状态</th><th>余烬</th></tr></thead>
      <tbody>${fires || '<tr><td colspan="4" class="empty">没有火。</td></tr>'}</tbody></table></div>
      <p class="hint">半径 45px（≈225 m）内尸体不冻透——柴烧多久就能割多久。</p></div>
    <div class="card"><h3>熏沟 / 熏房</h3><pre class="code">${esc(JSON.stringify(d.smokePoints, null, 2))}</pre></div>
    <div class="card wide"><h3>尸体</h3><div class="table-scroll"><table>
      <thead><tr><th>ID</th><th>物种</th><th>位置</th><th>剩余份</th><th>状态</th></tr></thead>
      <tbody>${bodies || '<tr><td colspan="5" class="empty">没有尸体。</td></tr>'}</tbody></table></div></div>
    <div class="card wide"><h3>陷阱</h3><div class="table-scroll"><table>
      <thead><tr><th>ID</th><th>类型</th><th>位置</th><th>状态</th><th>主人</th></tr></thead>
      <tbody>${pits || '<tr><td colspan="5" class="empty">没有陷阱。</td></tr>'}</tbody></table></div></div>`;
};

VIEWS.culture = (d) => {
  const crafts = (d.crafts || []).map(c => `<tr><td>${esc(c.name || c.craft)}</td><td class="num">${esc(c.know)}</td><td class="num">${esc(c.skilled)}</td></tr>`).join('');
  const hist = (d.history || []).map(h => `<li>${esc(JSON.stringify(h))}</li>`).join('');
  return `<div class="card-grid">
      <div class="card"><h3>文明阶段</h3>
        <div class="kv"><span>当前</span><b class="tag">${esc(d.stage)}</b></div>
        <div class="kv"><span>自</span><b>${esc(fmtTime(d.stageSince))}</b></div>
        <div class="kv"><span>自动翻档</span><b class="tag">${d.autoAdvance ? '开' : '关（等运营）'}</b></div>
        <div class="kv"><span>待翻档</span><b>${d.pending ? esc(JSON.stringify(d.pending)) : '无'}</b></div>
        <p class="hint">铁律 8 §8.4：判据全是**生态压力**（人多兽少），没有一条是"角色饿了"。</p>
      </div>
      <div class="card"><h3>进阶判据</h3><pre class="code">${esc(JSON.stringify(d.thresholds, null, 2))}</pre></div>
    </div>
    <div class="card wide"><h3>技能传播（只有面对面传授一条路）</h3>
      <div class="table-scroll"><table>
        <thead><tr><th>工序</th><th>会（人）</th><th>熟练（人）</th></tr></thead>
        <tbody>${crafts || '<tr><td colspan="3" class="empty">还没有人会任何工序。</td></tr>'}</tbody></table></div>
      <p class="hint">这张表就是部落的真实科技树：知识不跨角色继承、不能隔屏转手，人死了就带走。</p>
    </div>
    <div class="card wide"><h3>翻档史</h3><ul class="plain">${hist || '<li class="empty">尚无。</li>'}</ul></div>`;
};

// D3 · 神经元注册目录 / 监控面板（docs/15 §5）
VIEWS.neuron = (d) => {
  const fam = d.byFamily || {}, fams = d.families || {};
  const auditOk = !!(d.audit && d.audit.ok);
  const famCards = ['A', 'B', 'C', 'D'].map(f => `
    <div class="kv"><span>${f} · ${esc((fams[f] && fams[f].name) || f)}</span>
      <b class="tag">${esc(fam[f] || 0)} 实例</b></div>`).join('');
  const catRows = (d.catalog || []).map(c => `
    <tr>
      <td>${esc(c.kind)}</td>
      <td><span class="tag">${esc(c.family)}</span></td>
      <td>${esc(c.domain)}</td>
      <td class="num">${esc(c.scope)}</td>
      <td class="num">${esc(c.eraGate)}</td>
      <td>${c.hasGates ? '✓' : '—'}</td>
      <td class="zh">${esc(c.blurb)}</td>
    </tr>`).join('');
  const unitRows = (d.units || []).map(u => `
    <tr>
      <td>${esc(u.unitId)}</td>
      <td class="num">${esc(u.stage)}</td>
      <td class="num">${esc(u.bound)}</td>
      <td><b class="tag green">${esc(u.active)}</b> / <span class="tag red">${esc(u.dormant)}</span></td>
      <td class="zh">${(u.kinds || []).map(k => esc(k.kind) + (k.dormant ? '(休)' : '')).join('、')}</td>
    </tr>`).join('');
  // —— QQ-10 · 这条弧的视角 ——
  //   运营打开面板，第一个要答的问题是「第一次狩猎这条弧涉及的念头，现在响不响？」
  //   ⚠️ 2026-09-26 之前答不了：弧的 kind 清单只活在 tools/ 的一个常量里，server/ 与 client/ 零引用。
  const arcData = d.arc || null;
  const arcCheck = d.arcCheck || null;
  const arcSegRows = [];
  if (arcData) {
    for (const seg of (arcData.segments || [])) {
      for (const k of (seg.kinds || [])) {
        arcSegRows.push(`<tr class="${k.dormant ? 'dead' : ''}">
          <td>${esc(seg.name)}</td>
          <td class="zh">${esc(k.kind)}</td>
          <td class="num">${esc(k.instances)}</td>
          <td class="num">${esc(k.totalFired)}</td>
          <td>${k.hot ? '<span class="tag green">已响应</span>' : '<span class="tag">未响应</span>'}${k.dormant ? ' <span class="tag red">门禁休眠</span>' : ''}</td>
          <td class="zh">${esc(k.blurb)}</td>
        </tr>`);
      }
    }
  }
  const arcCard = arcData ? `
    <div class="card wide"><h3>这条弧（${esc(arcData.title)}）—— ${esc(arcData.fired)} / ${esc(arcData.totalKinds)} 个念头已响应</h3>
      ${(arcCheck && !arcCheck.ok) ? `<p class="hint">弧清单里的 <b class="tag red">${esc((arcCheck.ghosts || []).join('、'))}</b> 不在注册表里 —— 面板会列幽灵 kind。</p>` : ''}
      ${(arcData.silent || []).length ? `<p class="hint">${esc(arcData.silent.length)} 个 kind 有实例却从未触发（恒静息）：${esc(arcData.silent.map(s => s.kind).join('、'))}</p>` : ''}
      <div class="table-scroll"><table>
        <thead><tr><th>弧段</th><th>念头</th><th>实例</th><th>累计触发</th><th>状态</th><th>作用</th></tr></thead>
        <tbody>${arcSegRows.join('') || '<tr><td colspan="6" class="empty">无。</td></tr>'}</tbody>
      </table></div>
      <p class="hint">只读呈现 —— 每个实例的权重（驱动力）与门控（前提条件）见运行实例表；受限调节只有休眠/唤醒，不动 eraGate。</p>
    </div>` : '';
  const instRows = (d.instances || []).map(n => `
    <tr class="${n.dormant ? 'dead' : ''}">
      <td>${esc(n.id)}<div class="sub">${esc(n.kind)}${n.blurb ? ' · ' + esc(n.blurb) : ''}</div><div class="sub">${esc(n.domain)}</div></td>
      <td><span class="tag">${esc(n.family)}</span></td>
      <td>${n.unitId ? esc('单元 ' + n.unitId) : (n.playerId ? esc('玩家 ' + n.playerId) : (n.shelterId ? esc('洞 ' + n.shelterId) : '全局'))}</td>
      <td class="num">${esc(n.membrane)} / ${esc(n.threshold)}</td>
      <td class="num">${esc(n.totalFired)}</td>
      <td>${n.dormant ? '<span class="tag red">门禁休眠</span>' : (n.hibernated ? '<span class="tag">CPU休眠</span>' : '<span class="tag green">活跃</span>')}</td>
      <td>${n.dormant ? '—' : (n.hibernated
        ? `<button class="admin-btn tiny" data-nwake="${esc(n.id)}">唤醒</button>`
        : `<button class="admin-btn tiny" data-nsleep="${esc(n.id)}">休眠</button>`)}</td>
    </tr>`).join('');
  const planned = (d.planned || []).map(p => `<li><b class="tag">${esc(p.family)}</b> ${esc(p.kind)} — ${esc(p.blurb)}</li>`).join('');
  return `<div class="card-grid">
      <div class="card"><h3>总览（${esc(d.total)} 实例）</h3>
        ${famCards}
        <div class="kv"><span>CPU 休眠</span><b>${esc(d.hibernated)}</b></div>
        <div class="kv"><span>门禁休眠（dormant）</span><b class="tag red">${esc(d.dormant)}</b></div>
        <div class="kv"><span>目录核对</span><b class="tag ${auditOk ? 'green' : 'red'}">${auditOk ? '一致' : '漂移'}</b></div>
      </div>
      <div class="card"><h3>四族口径（docs/15）</h3>
        <div class="kv"><span>A 行为决策</span><b>${esc((fams.A && fams.A.desc) || '')}</b></div>
        <div class="kv"><span>B/C/D</span><b>社交 / 知识关联 / 观察样本（预留）</b></div>
        <p class="hint">dormant kind 永不 firing、永不推 notice（铁律 8）。</p>
      </div>
    </div>
    ${arcCard}
    <div class="card wide"><h3>注册目录（${(d.catalog || []).length} kind）</h3>
      <div class="table-scroll"><table>
        <thead><tr><th>kind</th><th>族</th><th>域</th><th>scope</th><th>eraGate</th><th>门控</th><th>作用</th></tr></thead>
        <tbody>${catRows || '<tr><td colspan="7" class="empty">无。</td></tr>'}</tbody></table>
      </div>
    </div>
    <div class="card wide"><h3>文明单元级激活/休眠（配合 B1）</h3>
      <div class="table-scroll"><table>
        <thead><tr><th>单元</th><th>阶段</th><th>绑定</th><th>激活/休眠</th><th>绑定 kind</th></tr></thead>
        <tbody>${unitRows || '<tr><td colspan="5" class="empty">尚无按单元绑定的神经元。</td></tr>'}</tbody></table>
      </div>
      <p class="hint">同服可并存不同纪元的单元：旧石器单元的战斗念头 dormant，新石器单元的同源念头激活。</p>
    </div>
    <div class="card wide"><h3>运行实例（${(d.instances || []).length}）</h3>
      <div class="table-scroll"><table>
        <thead><tr><th>id / kind</th><th>族</th><th>归属</th><th>膜电位/阈值</th><th>累计触发</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${instRows || '<tr><td colspan="7" class="empty">尚无实例。</td></tr>'}</tbody></table>
      </div>
    </div>
    <div class="card wide"><h3>预留未落地 kind（B/C/D 族）</h3><ul class="plain">${planned || '<li class="empty">无。</li>'}</ul></div>`;
};

VIEWS.chronicles = (d) => {  const rows = (d.entries || []).map(e => `<tr>
    <td>${esc(e.expeditionNo)}</td><td>${esc(e.year)}</td>
    <td class="zh">${esc((e.zh || '').slice(0, 120))}…</td>
    <td>${esc(e.textSource || '—')}</td>
    <td>${esc(fmtTime(e.createdAt))}</td></tr>`).join('');
  return `<div class="card wide"><h3>编年史（${(d.entries || []).length}）</h3>
    <div class="table-scroll"><table>
      <thead><tr><th>#</th><th>纪年</th><th>正文</th><th>来源</th><th>时刻</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="empty">尚未有成功远征。</td></tr>'}</tbody></table></div>
    <p><a class="admin-btn" href="/chronicle" target="_blank">打开世界史册 ↗</a></p></div>`;
};

VIEWS.ops = () => {
  const d = DATA.overview || {};
  const cur = (d.server || {}).policy;
  const stage = (d.civilization || {}).stage;
  return `<div class="card wide"><h3>全服公告</h3>
    <p class="hint">以「族中传闻」推给全体在线族人。别写数字、别写概率——玩家侧要的是叙事。</p>
    <div class="row">
      <input type="text" id="op-text" maxlength="200" placeholder="例：北边的兽群连夜南徙了，谁去探探路？" />
      <button class="admin-btn" id="op-send">发布</button>
    </div></div>
    <div class="card"><h3>托管策略</h3>
      <div class="row wrap">
        ${['protect', 'sustain', 'harsh'].map(p => `<button class="admin-btn ${p === cur ? 'on' : ''}" data-policy="${p}">${p}</button>`).join('')}
      </div>
      <p class="hint">protect=绝不致死；<b>sustain</b>=照常消耗、自动取粮仓，粮尽真死；harsh=与在线同权。运行时生效，重启回到 config.js。</p>
    </div>
    <div class="card"><h3>时代门禁</h3>
      <div class="row wrap">
        ${[1, 2, 3].map(s => `<button class="admin-btn ${s === stage ? 'on' : ''}" data-stage="${s}">阶段 ${s}</button>`).join('')}
      </div>
      <div class="row"><label class="admin-toggle"><input type="checkbox" id="op-auto" ${(d.server || {}).autoAdvance ? 'checked' : ''}> 达标即自动翻档</label></div>
      <p class="hint">这是本作**最重的运营动作**：翻档才会解锁新的念头与工艺（农耕不是被饥饿逼出来的）。</p>
    </div>
    <div class="card wide"><h3>高危操作说明</h3>
      <ul class="plain">
        <li>「交回托管」只是把在线角色转交 caretaker，<b>不删档</b>。</li>
        <li>所有写操作都会写进 <code>.data/admin-audit.log</code>（审计页可查）。</li>
        <li>本后台<b>没有</b>授予技能 / 发放物资这类接口——按设计，能力只能面对面传授（AGENTS.md §3.8 红线）。</li>
      </ul></div>`;
};

VIEWS.audit = (d) => {
  const rows = (d.lines || []).map(l => `<tr><td>${esc(fmtTime(l.ts))}</td><td>${esc(l.action)}</td><td><pre class="code inline">${esc(JSON.stringify(l.detail))}</pre></td></tr>`).join('');
  return `<div class="card wide"><h3>运营操作审计（最近 ${(d.lines || []).length} 条）</h3>
    <div class="table-scroll"><table>
      <thead><tr><th>时刻</th><th>动作</th><th>详情</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="3" class="empty">尚无运营操作记录。</td></tr>'}</tbody></table></div></div>`;
};

VIEWS.snapshots = (d) => {
  const snaps = (d.snapshots || []);
  const cfg = (d.config && d.config.persistence) || (DATA.config && DATA.config.persistence) || {};
  const rows = snaps.map(s => `<tr>
    <td>${esc(s.name)}</td>
    <td class="num">${esc(s.meta.keyframe)}</td>
    <td>${esc(fmtTime(s.meta.createdAt))}</td>
    <td class="num">${esc(s.meta.fileCount)}</td>
    <td class="num">${esc(fmtBytes(s.size))}</td>
    <td><pre class="code inline">${esc(s.meta.sha1Hash.slice(0, 12))}…</pre></td>
    <td>
      <button class="admin-btn tiny" data-snap-verify="${esc(s.name)}">验</button>
      <button class="admin-btn tiny" data-snap-rollback="${esc(s.name)}">回滚</button>
    </td></tr>`).join('');
  return `<div class="card-grid">
    <div class="card"><h3>快照定时</h3>
      <div class="kv"><span>定期关键帧</span><b>${esc(cfg.keyframeIntervalSec || '—')} s</b></div>
      <div class="kv"><span>定期全量 flush</span><b>${esc(cfg.fullFlushIntervalSec || '—')} s</b></div>
      <div class="kv"><span>最多保留</span><b>${esc(cfg.maxKeyframes || 12)} 份</b></div>
      <p class="hint">改配置要重启。快照目录：<code>.data/snapshots/keyframe_XXXXXXX/</code></p>
    </div>
    <div class="card"><h3>手动操作</h3>
      <div class="row"><button class="admin-btn" id="snap-capture">立即生成关键帧</button></div>
      <div class="row wrap"><button class="admin-btn" id="snap-purge">清理旧快照（留最近 12 份）</button></div>
      <p class="hint">回滚是高危操作：替换文件系统上的世界状态，进程需要重启才能加载。</p>
    </div>
  </div>
  <div class="card wide"><h3>现有快照（${snaps.length}）</h3>
    <div class="table-scroll"><table>
      <thead><tr><th>目录</th><th>#</th><th>创建时间</th><th>文件数</th><th>大小</th><th>SHA1</th><th>操作</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="empty">尚无快照。可点上方"立即生成关键帧"。</td></tr>'}</tbody></table></div></div>`;
};

VIEWS.cmdAudit = (d) => {
  const entries = d.entries || [];
  const st = d.stats || {};
  const rows = entries.map(e => `<tr>
    <td>${esc(fmtTime(e.ts))}</td>
    <td>${esc(e.pid)}</td>
    <td>${esc(e.who || '—')}</td>
    <td class="zh">${esc(e.cmd)}</td>
    <td>${e.ok ? '<span class="tag green">成</span>' : '<span class="tag red">败</span>'}</td>
    <td>${esc(e.act || '—')}</td>
    <td class="zh">${esc(e.brief || e.err || '—')}</td></tr>`).join('');
  return `<div class="card-grid">
    <div class="card"><h3>审计文件</h3>
      <div class="kv"><span>文件</span><b><pre class="code inline">${esc(st.file || '—')}</pre></b></div>
      <div class="kv"><span>已落盘</span><b>${esc(fmtBytes(st.totalBytes || 0))}</b></div>
      <div class="kv"><span>缓冲未刷</span><b>${esc(st.bufferedEntries || 0)} 条</b></div>
      <div class="kv"><span>累计已写</span><b>${esc(st.flushedEntries || 0)} 条</b></div>
    </div>
    <div class="card"><h3>过滤</h3>
      <div class="row"><input type="text" id="cmd-pid" placeholder="只看某角色 id（留空=全部）" /></div>
      <div class="row wrap"><label class="admin-toggle"><input type="checkbox" id="cmd-onlyOk" /> 只看成功</label></div>
      <div class="row"><button class="admin-btn" id="cmd-refresh">刷新</button></div>
      <p class="hint">实时接口 <code>/api/admin/cmdAudit?limit=50&playerId=xxx&onlyOk=1</code></p>
    </div>
  </div>
  <div class="card wide"><h3>指令记录（${entries.length}）</h3>
    <div class="table-scroll"><table>
      <thead><tr><th>时刻</th><th>角色 ID</th><th>名</th><th>指令</th><th>结果</th><th>动作</th><th>摘要</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="empty">尚无指令记录。</td></tr>'}</tbody></table></div>
    <p class="hint">审计文件是 JSON-Line append-only，永不删改。谁做了什么出了纠纷，翻这里。</p></div>`;
};

VIEWS.identityTest = (d) => {
  const tests = d.tests || [];
  const rows = tests.map(t => `
    <tr>
      <td><code title="${esc(t.token)}">${esc(t.token.slice(0, 24))}…</code></td>
      <td>${t.livingId ? esc(t.livingId) : '—'}</td>
      <td class="num">${esc(t.deceased)}</td>
      <td class="num">${t.hasRestriction ? '是' : '否'}</td>
    </tr>`).join('');
  return `
    <div class="card wide">
      <h3>测试身份（isTest 标记）</h3>
      <p class="hint">总身份 ${esc(d.total)} · 测试身份 ${esc(d.testCount)}。测试身份由 config.test 固定密钥建立；「清理全部」会删除其身份记录与角色存档（含在线角色，先踢下线），不可恢复。</p>
      <div class="table-scroll"><table>
        <thead><tr><th>密钥</th><th>绑定角色</th><th>已故数</th><th>受限</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4" class="empty">没有测试身份。</td></tr>'}</tbody>
      </table></div>
      <div class="row">
        <button class="admin-btn" id="purge-test" type="button">清理全部测试身份</button>
      </div>
    </div>`;
};

// ============ 调度 ============
async function refresh() {
  try {
    const d = await api(view);
    DATA[view] = d;
    $('admin-content').innerHTML = (VIEWS[view] || (() => '<div class="card">未实现的视图</div>'))(d);
    bindOps();
    $('admin-conn').textContent = '已连接';
    $('admin-conn').className = 'admin-chip ok';
  } catch (e) {
    $('admin-conn').textContent = '取数失败';
    $('admin-conn').className = 'admin-chip bad';
  }
}

function bindOps() {
  const send = $('op-send');
  if (send) send.onclick = () => {
    const t = $('op-text').value.trim();
    if (!t) return toast('先写点什么', true);
    if (!confirm('向全体在线族人发布这条公告？')) return;
    doOp('broadcast', { text: t });
  };
  document.querySelectorAll('[data-policy]').forEach(b => {
    b.onclick = () => {
      if (!confirm('切换托管策略为 ' + b.dataset.policy + '？\n（sustain / harsh 下离线角色真的会死）')) return;
      doOp('policy', { value: b.dataset.policy });
    };
  });
  document.querySelectorAll('[data-stage]').forEach(b => {
    b.onclick = () => {
      if (!confirm('把文明阶段翻到 ' + b.dataset.stage + '？这会解锁/关闭一批念头与工艺。')) return;
      doOp('stage', { value: Number(b.dataset.stage) });
    };
  });
  const auto = $('op-auto');
  if (auto) auto.onchange = () => doOp('autoAdvance', { value: auto.checked });
  document.querySelectorAll('[data-kick]').forEach(b => {
    b.onclick = () => {
      if (!confirm('把这位族人交回托管（不删档）？')) return;
      doOp('kick', { playerId: b.dataset.kick });
    };
  });
  // ===== D3 · 神经元手动休眠/唤醒（CPU 休眠态，不改 eraGate）=====
  document.querySelectorAll('[data-nsleep]').forEach(b => {
    b.onclick = () => doOp('neuronSleep', { id: b.dataset.nsleep });
  });
  document.querySelectorAll('[data-nwake]').forEach(b => {
    b.onclick = () => doOp('neuronWake', { id: b.dataset.nwake });
  });
  // ===== 测试身份清理 =====
  const purgeTest = $('purge-test');
  if (purgeTest) purgeTest.onclick = () => {
    if (!confirm('删除全部测试身份（身份记录 + 角色存档）？\n⚠️ 不可恢复，只影响 isTest 标记的测试账号。')) return;
    if (!confirm('再确认一次：测试账号及其角色将彻底删除。')) return;
    doOp('identityPurgeTest', {});
  };
  // ===== 快照按钮 =====
  const snapCap = $('snap-capture');
  if (snapCap) snapCap.onclick = () => {
    if (!confirm('立即生成一份关键帧快照？（会 .snapshots/keyframe_XXXXXXX/）')) return;
    doOp('snapshotCapture', {});
  };
  const snapPurge = $('snap-purge');
  if (snapPurge) snapPurge.onclick = () => {
    if (!confirm('清理旧快照，只保留最近 12 份？')) return;
    doOp('snapshotPurge', { keep: 12 });
  };
  document.querySelectorAll('[data-snap-verify]').forEach(b => {
    b.onclick = () => doOp('snapshotVerify', { name: b.dataset.snapVerify });
  });
  document.querySelectorAll('[data-snap-rollback]').forEach(b => {
    b.onclick = () => {
      const name = b.dataset.snapRollback;
      if (!confirm('⚠️ 回滚到 ' + name + '？\n\n这是文件系统级替换，会把当前世界状态备份到 world.pre_rollback_*，然后替换为快照内容。**进程需要重启才能加载回滚后的状态。**')) return;
      if (!confirm('再确认一次：世界状态将被替换，继续？')) return;
      doOp('snapshotRollback', { name });
    };
  });
  // ===== 指令审计刷新 =====
  const cmdRefresh = $('cmd-refresh');
  if (cmdRefresh) cmdRefresh.onclick = () => {
    const pidInput = $('cmd-pid');
    const pid = pidInput ? pidInput.value.trim() : '';
    const onlyOk = !!$('cmd-onlyOk') && $('cmd-onlyOk').checked;
    const qs = new URLSearchParams();
    qs.set('limit', 100);
    if (pid) qs.set('playerId', pid);
    if (onlyOk) qs.set('onlyOk', 1);
    view = 'cmdAudit';
    refresh(); // refresh 会用当前 view 自动刷新
  };
}

function setView(v) {
  view = v;
  document.querySelectorAll('#admin-nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  refresh();
}

async function init() {
  // 设备适配：桌面 = 左侧目录双栏；手机 / 平板 = 顶部横向 tab + 单列
  if (window.MUDDevice) {
    const d = window.MUDDevice.apply();
    $('admin-device').textContent = d.kind === 'phone' ? '手机' : (d.kind === 'tablet' ? '平板' : '桌面');
    window.MUDDevice.onChange(() => {
      const n = window.MUDDevice.apply();
      $('admin-device').textContent = n.kind === 'phone' ? '手机' : (n.kind === 'tablet' ? '平板' : '桌面');
    });
  }
  // 先探测一次：能直接拿到数据（监听回环的本机自托管）就不弹窗打扰
  if (!token) {
    let passed = false;
    try { const probe = await api('overview'); passed = !!(probe && probe.ok); } catch (e) { passed = false; }
    if (!passed) {
      const t = prompt('管理员令牌（看服务端启动日志里那串十六进制；生产请配置 MUD_ADMIN_TOKEN）：');
      if (t === null) { $('admin-conn').textContent = '未授权'; $('admin-conn').className = 'admin-chip bad'; return; }
      token = t.trim();
      if (token) localStorage.setItem(TOKEN_KEY, token);
    }
  }
  $('btn-token').onclick = () => {
    const t = prompt('管理员令牌（留空 = 清除）', token);
    if (t === null) return;
    token = t.trim();
    if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY);
    refresh();
  };
  document.querySelectorAll('#admin-nav button').forEach(b => { b.onclick = () => setView(b.dataset.view); });
  $('auto-refresh').onchange = (e) => {
    if (e.target.checked) { timer = setInterval(refresh, 15000); toast('每 15 秒自动刷新'); }
    else { clearInterval(timer); timer = null; }
  };
  setView('overview');
}

init();
