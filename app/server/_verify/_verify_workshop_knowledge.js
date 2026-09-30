// _verify_workshop_knowledge.js —— 知识库（W4）数据层验证：十一学科清单 + 查阅记录 + 活跃度 + 文档读取
// 沙箱：MUD_DATA_DIR 必须先于任何 server 模块 require
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-kb-verify-'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch {} });

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; } else { fail++; console.error('  ✗ FAIL: ' + msg + (extra == null ? '' : '  :: ' + extra)); }
}

const ROOT = path.join(__dirname, '..', '..');
const workshop = require('../workshop');

// ---- 1. 十一学科清单：数量、字段、命名、零裸数 ----
const subs = workshop.KNOWLEDGE_SUBJECTS;
ok(Array.isArray(subs) && subs.length === 11, '知识库应恰为十一门学科', '实得 ' + subs.length);
const ids = new Set();
for (const s of subs) {
  ok(s.id && typeof s.id === 'string', `学科缺 id`, JSON.stringify(s));
  ok(!ids.has(s.id), `学科 id 重复：${s.id}`);
  ids.add(s.id);
  ok(s.num && s.title && s.file && s.desc, `学科 ${s.id} 缺 num/title/file/desc`, JSON.stringify(s));
  // 文件命名规范：学科-0N-<名>-引路入门.md
  ok(/^学科-\d{2}-.+引路入门\.md$/.test(s.file), `学科 ${s.id} 文件名不符规范`, s.file);
  // 铁律 1：玩家可见文案（title/desc）零裸阿拉伯数字
  ok(!/[0-9]/.test(s.title + s.desc), `学科 ${s.id} title/desc 混入阿拉伯数字`, s.title + ' | ' + s.desc);
}

// ---- 2. knowledgeList：空态（无 player） ----
const listEmpty = workshop.knowledgeList(null);
ok(Array.isArray(listEmpty.subjects) && listEmpty.subjects.length === 11, 'knowledgeList subjects 应为十一门');
ok(Array.isArray(listEmpty.personalRecent) && listEmpty.personalRecent.length === 0, '无 player 时 personalRecent 应为空');
ok(Array.isArray(listEmpty.globalRecent) && listEmpty.globalRecent.length === 0, '无查阅时 globalRecent 应为空');
for (const sub of listEmpty.subjects) {
  ok(sub.viewCount === 0, `空态下 ${sub.id} viewCount 应为零`);
  ok(sub.lastViewedAt === null, `空态下 ${sub.id} lastViewedAt 应为 null`);
}

// ---- 3. knowledgeView：记录查阅 + 持久化 + 鉴权 ----
const playerA = { id: 'player_A' };
const playerB = { id: 'player_B' };
const now = Date.now();

// 无 player → 401
const vNoPlayer = workshop.knowledgeView(null, 'physics', now);
ok(!vNoPlayer.ok && vNoPlayer.status === 401, '无 player 记录查阅应 401');

// 无效学科 → 404
const vBad = workshop.knowledgeView(playerA, 'nonexistent', now);
ok(!vBad.ok && vBad.status === 404, '无效学科记录查阅应 404');

// 有效查阅
const v1 = workshop.knowledgeView(playerA, 'physics', now);
ok(v1.ok, 'playerA 查阅 physics 应成功');
const v2 = workshop.knowledgeView(playerA, 'math', now + 1000);
ok(v2.ok, 'playerA 查阅 math 应成功');
const v3 = workshop.knowledgeView(playerB, 'physics', now + 2000);
ok(v3.ok, 'playerB 查阅 physics 应成功');

// ---- 4. knowledgeList：查阅后活跃度聚合 ----
const listAfter = workshop.knowledgeList(playerA);
const phys = listAfter.subjects.find(s => s.id === 'physics');
ok(phys.viewCount === 2, 'physics 应被查阅两次（A+B）', '实得 ' + phys.viewCount);
ok(phys.lastViewedAt === now + 2000, 'physics lastViewedAt 应为最新一次', '实得 ' + phys.lastViewedAt);
const math = listAfter.subjects.find(s => s.id === 'math');
ok(math.viewCount === 1, 'math 应被查阅一次', '实得 ' + math.viewCount);

// 个人最近查阅：playerA 应有两条，按时间倒序
ok(listAfter.personalRecent.length === 2, 'playerA personalRecent 应有两条', '实得 ' + listAfter.personalRecent.length);
ok(listAfter.personalRecent[0].subjectId === 'math', 'playerA 最近查阅第一条应为 math（时间更新）');
ok(listAfter.personalRecent[1].subjectId === 'physics', 'playerA 最近查阅第二条应为 physics');

// 全局最近查阅：应有三条，按时间倒序
ok(listAfter.globalRecent.length === 3, 'globalRecent 应有三条', '实得 ' + listAfter.globalRecent.length);
ok(listAfter.globalRecent[0].subjectId === 'physics' && listAfter.globalRecent[0].self === false,
  '全局最新一条应为 playerB 的 physics（self=false）');
ok(listAfter.globalRecent[1].subjectId === 'math' && listAfter.globalRecent[1].self === true,
  '全局第二条应为 playerA 的 math（self=true）');

// playerB 视角：个人最近只有 physics
const listB = workshop.knowledgeList(playerB);
ok(listB.personalRecent.length === 1 && listB.personalRecent[0].subjectId === 'physics',
  'playerB personalRecent 应只有一条 physics');

// ---- 5. knowledgeDoc：读取 md 文档 ----
// 注意：文档可能尚未全部生成（子代理并行中），只验证已存在的文件能读、不存在的给 404
const docPhysics = workshop.knowledgeDoc('physics');
if (docPhysics.ok) {
  ok(docPhysics.subject && docPhysics.subject.title === '物理学', 'physics 文档 subject.title 应为物理学');
  ok(typeof docPhysics.content === 'string' && docPhysics.content.length > 100, 'physics 文档内容非空');
  ok(docPhysics.content.indexOf('# 物理学') >= 0 || docPhysics.content.indexOf('物理学') >= 0, 'physics 文档应含标题');
} else {
  console.log('  ⓘ physics 文档文件尚未生成（子代理并行中），跳过内容校验');
}
const docBad = workshop.knowledgeDoc('nonexistent');
ok(!docBad.ok && docBad.status === 404, '无效学科 knowledgeDoc 应 404');

// ---- 6. 持久化：workshop-knowledge.json 应已落盘 ----
const kbFile = path.join(process.env.MUD_DATA_DIR, 'world', 'workshop-knowledge.json');
ok(fs.existsSync(kbFile), 'workshop-knowledge.json 应已落盘', kbFile);
if (fs.existsSync(kbFile)) {
  const raw = JSON.parse(fs.readFileSync(kbFile, 'utf8'));
  ok(Array.isArray(raw.views) && raw.views.length === 3, '持久化 views 应有三条', '实得 ' + (raw.views && raw.views.length));
}

// ---- 7. 前端入口：workshop.html 应有 knowledge tab ----
const html = fs.readFileSync(path.join(ROOT, 'client', 'workshop.html'), 'utf8');
ok(html.indexOf('data-tab="knowledge"') >= 0, 'workshop.html 应有 knowledge tab 按钮');
ok(html.indexOf('知识库') >= 0, 'workshop.html 应含「知识库」文案');

// ---- 8. 前端 JS：应有知识库渲染函数与 markdown 渲染器 ----
const js = fs.readFileSync(path.join(ROOT, 'client', 'workshop.js'), 'utf8');
ok(js.indexOf('renderKnowledge') >= 0, 'workshop.js 应有 renderKnowledge 函数');
ok(js.indexOf('renderMarkdown') >= 0, 'workshop.js 应有 renderMarkdown 函数');
ok(js.indexOf('openKnowledgeDoc') >= 0, 'workshop.js 应有 openKnowledgeDoc 函数');
ok(js.indexOf('/api/workshop/knowledge') >= 0, 'workshop.js 应调用知识库 API');
ok(js.indexOf("'knowledge'") >= 0 || js.indexOf('"knowledge"') >= 0, 'workshop.js 应注册 knowledge tab');

// ---- 9. 前端 CSS：应有知识库样式 ----
const css = fs.readFileSync(path.join(ROOT, 'client', 'workshop.css'), 'utf8');
ok(css.indexOf('.kb-grid') >= 0, 'workshop.css 应有 .kb-grid 样式');
ok(css.indexOf('.kb-card') >= 0, 'workshop.css 应有 .kb-card 样式');
ok(css.indexOf('.kb-float') >= 0, 'workshop.css 应有 .kb-float 浮出样式');
ok(css.indexOf('.kb-bubble') >= 0, 'workshop.css 应有 .kb-bubble 气泡样式');
ok(css.indexOf('.kb-doc') >= 0, 'workshop.css 应有 .kb-doc 文档样式');
ok(css.indexOf('kb-pulse-anim') >= 0, 'workshop.css 应有活跃度脉冲动画');

// ---- 10. 后端路由：index.js 应注册知识库三路由 ----
const indexJs = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
ok(indexJs.indexOf("/api/workshop/knowledge'") >= 0 || indexJs.indexOf('"/api/workshop/knowledge"') >= 0,
  'index.js 应注册 /api/workshop/knowledge GET 路由');
ok(indexJs.indexOf('/api/workshop/knowledge/view') >= 0, 'index.js 应注册 knowledge/view POST 路由');
ok(indexJs.indexOf('/api/workshop/knowledge/:id/doc') >= 0, 'index.js 应注册 knowledge/:id/doc GET 路由');

console.log('\n知识库（W4）验证：' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail > 0 ? 1 : 0);
