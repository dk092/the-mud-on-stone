// _verify_workshop_ui.js —— 知识中心（workshop 独立页）UI / 入口 / 内容挂载验证（W2 收尾）
// 沙箱：MUD_DATA_DIR 必须先于任何 server 模块 require
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-ui-verify-'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch {} });

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; } else { fail++; console.error('  ✗ FAIL: ' + msg + (extra == null ? '' : '  :: ' + extra)); }
}

const ROOT = path.join(__dirname, '..', '..');
const CLIENT = path.join(ROOT, 'client');
const workshop = require('../workshop');

// ---- 1. 各公开模块数据非空（与前端 tab 一一对应）----
const physics = workshop.publicPhysics();
ok(Array.isArray(physics) && physics.length === 10, 'physics 应恰为 10 类', '实得 ' + physics.length);
for (const row of physics) {
  ok(row.method && row.formula && row.application && Array.isArray(row.know) && row.know.length,
    `physics #${row.id} 缺 method/formula/application/know`);
}

const species = workshop.publicSpecies();
ok(Array.isArray(species) && species.length >= 11, 'species 应 ≥11 物种', '实得 ' + species.length);
const kinds = new Set(species.map(s => s.kind));
for (const need of ['mammoth', 'deer', 'rhino', 'wild_horse', 'wild_ass', 'aurochs', 'antelope', 'wolf', 'hyena', 'lynx', 'cave_bear']) {
  ok(kinds.has(need), `species 缺 ${need}`);
}

const lm = workshop.publicLandmarks();
ok(Array.isArray(lm.landmarks) && lm.landmarks.length >= 1, 'landmarks 应非空', '实得 ' + (lm && lm.landmarks ? lm.landmarks.length : 'undefined'));

const mats = workshop.publicMaterials();
ok(Array.isArray(mats.cards) && mats.cards.length > 0, 'materials.cards 非空');
ok(Array.isArray(mats.materials) && mats.materials.length > 0, 'materials 聚合来源非空');

// ---- 2. 研究台：主题目录带 costText（中文，不泄英文 key），done 可拉 ----
const topics = workshop.researchTopics();
ok(Array.isArray(topics) && topics.length > 0, '研究主题目录非空', '实得 ' + topics.length);
for (const t of topics) {
  ok(typeof t.costText === 'string' && t.costText.length > 0, `主题 ${t.id} 缺 costText`);
  ok(!/wood|fiber|flint|rope|shell/.test(t.costText), `主题 ${t.id} costText 泄了英文材料 key：${t.costText}`);
}
// 资源不足时错误文案应给中文名，而非英文 key
const poor = { id: 'pPoor', materials: {} };
const cheap = topics.find(t => t.category === 'physics');
const r = workshop.researchStart(poor, { topicId: cheap.id }, Date.now());
ok(!r.ok, '空材料玩家发起研究应被拒', r.error);
ok(r.error && !/wood|fiber/.test(r.error), `资源不足错误应给中文名而非英文 key：${r.error}`);

// done 空态（无 player）应 401
const doneNone = workshop.researchDone(null);
ok(!doneNone.ok && doneNone.status === 401, '无 player 查 done 应 401');

// ---- 3. 游戏页入口：client/index.html 应有 btn-workshop ----
const indexHtml = fs.readFileSync(path.join(CLIENT, 'index.html'), 'utf8');
ok(/id="btn-workshop"/.test(indexHtml), 'index.html 应有 #btn-workshop 入口按钮');
ok(/知识中心/.test(indexHtml), '入口按钮应有「知识中心」字样');
// 旧弹层入口不得被破坏
ok(/id="btn-studio"/.test(indexHtml), '旧 #btn-studio 弹层入口应保留');

// app.js 应绑定 btn-workshop 打开 /workshop.html
const appJs = fs.readFileSync(path.join(CLIENT, 'app.js'), 'utf8');
ok(/btnWorkshop/.test(appJs), 'app.js 应注册 btnWorkshop 元素');
ok(/window\.open\(['"]\/workshop\.html['"]/.test(appJs), 'app.js 应 window.open 打开 /workshop.html');

// ---- 4. 独立页 tab：workshop.html 应有全部模块 tab ----
const wsHtml = fs.readFileSync(path.join(CLIENT, 'workshop.html'), 'utf8');
for (const tab of ['physics', 'species', 'landmarks', 'materials', 'skills', 'research', 'reports']) {
  ok(wsHtml.includes('data-tab="' + tab + '"'), `workshop.html 应有 data-tab="${tab}"`);
}

// ---- 5. 前端逻辑：workshop.js 应渲染报告记事 tab 且调 done 接口 ----
const wsJs = fs.readFileSync(path.join(CLIENT, 'workshop.js'), 'utf8');
ok(/renderReports/.test(wsJs), 'workshop.js 应有 renderReports()');
ok(/research\/done/.test(wsJs), 'workshop.js 应调 /research/done');
// 报告记事应独立成 tab（不再塞在研究台同栏）
ok(!/研究报告记事<\/h3>/.test(wsJs), '研究台 tab 不应再内嵌「研究报告记事」分区（已提升为独立 tab）');

// ---- 6. 研究台补强（f3）：探索联动 / 报告折叠 / 叙事时间 ----
// 研究台 tab 应拉探索进度（复用已有 /api/workshop/discovery 只读端点，不新增服务端路由）
ok(/renderDiscovery/.test(wsJs), 'workshop.js 应有 renderDiscovery() 在研究台展示探索进度');
ok(/\/api\/workshop\/discovery/.test(wsJs), 'workshop.js 研究台应调 /api/workshop/discovery');
// 叙事化时间（不裸报秒数）
ok(/timeNarrative/.test(wsJs), 'workshop.js 应有 timeNarrative() 叙事化时间描述');
// 报告折叠：标题行 + 展开体
ok(/ws-report-item/.test(wsJs) && /ws-report-head/.test(wsJs), '报告记事应折叠（ws-report-item / ws-report-head）');
// 三类复盘标签
ok(/围火复盘/.test(wsJs) && /追踪复盘/.test(wsJs) && /踏勘复盘/.test(wsJs), '研究/报告应带三类复盘标签（围火/追踪/踏勘）');
// 联动提示：踏勘无地标 / 追踪无资源时给提醒（不阻止发起）
ok(/点亮些地标再来复盘/.test(wsJs), '踏勘类无地标时应提示先去荒原走');
ok(/追踪复盘/.test(wsJs), '追踪类无资源时应给类似提示');
// CSS 应有对应类
const wsCss = fs.readFileSync(path.join(CLIENT, 'workshop.css'), 'utf8');
for (const cls of ['ws-discovery-col', 'ws-topic-hint', 'ws-report-item', 'ws-report-body', 'ws-active-item.ready', 'ws-time-done']) {
  ok(wsCss.includes(cls), `workshop.css 应有 .${cls} 样式`);
}

console.log(`workshop UI: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
