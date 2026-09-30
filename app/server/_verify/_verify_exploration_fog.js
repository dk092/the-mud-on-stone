// _verify_exploration_fog.js —— T3 探索迷雾·未知感：已探索 vs 未探索
// 沙箱：MUD_DATA_DIR 必须先于任何 server 模块 require
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'expl-fog-verify-'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch {} });

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; } else { fail++; console.error('  ✗ FAIL: ' + msg + (extra == null ? '' : '  :: ' + extra)); }
}

const ROOT = path.join(__dirname, '..', '..');
const CLIENT = path.join(ROOT, 'client');
const workshop = require('../workshop');

// ---- 1. 数据同源：公开地标总数（map.json，铁律口径 = 6）----
const lmPub = workshop.publicLandmarks();
const total = Array.isArray(lmPub.landmarks) ? lmPub.landmarks.length : 0;
ok(total === 6, '荒原地标总数应仍为六（publicLandmarks）', '实得 ' + total);

// ---- 2. 未探索 = 总数 - 已点亮（与 playerDiscovery 一致）----
// 构造玩家：点亮一处地标 + 一处资源
const fakeSeen1 = { marks: { confirmed: [
  { id: 'lm_x', type: 'landmark', name: '白骨河谷', x: 1000, y: 540 },
  { id: 'res_1', type: 'spring', name: '一眼泉', x: 300, y: 200 }
] } };
const disc1 = workshop.playerDiscovery(fakeSeen1);
ok(disc1.landmarkCount === 1, '点亮一处地标 → landmarkCount=1', '实得 ' + disc1.landmarkCount);
ok(disc1.resourceCount === 1, '确认一处资源 → resourceCount=1', '实得 ' + disc1.resourceCount);
const unseen1 = total - disc1.landmarkCount;
ok(unseen1 === 5, '未探索 = 总数六 - 已点亮一 = 五（可复算）', '实得 ' + unseen1);

// 零点亮 → 未探索 = 总数
const disc0 = workshop.playerDiscovery({ marks: { confirmed: [] } });
ok(disc0.landmarkCount === 0 && (total - disc0.landmarkCount) === total, '零点亮 → 未探索 = 总数',
  '实得 ' + (total - disc0.landmarkCount));

// 全点亮（六处）→ 未探索 = 0
const allMarks = lmPub.landmarks.map((l, i) => ({ id: 'lm_' + i, type: 'landmark', name: l.name, x: l.x, y: l.y }));
const discAll = workshop.playerDiscovery({ marks: { confirmed: allMarks } });
ok(discAll.landmarkCount === total && (total - discAll.landmarkCount) === 0,
  '六处全点亮 → 未探索 = 零', '实得 landmarkCount=' + discAll.landmarkCount);

// ---- 3. 前端静态检查：workshop.js 有未探索提示 / 总数来源 / 资源名单 / 定性进度 ----
const wsJs = fs.readFileSync(path.join(CLIENT, 'workshop.js'), 'utf8');
ok(/function fogWord/.test(wsJs), 'workshop.js 应有 fogWord() 定性进度函数');
ok(/未曾亲至/.test(wsJs), '应有「未曾亲至」未探索提示');
ok(/\/api\/workshop\/public\/landmarks/.test(wsJs), '未探索总数应走公开地标目录（不新增端点）');
ok(/totalLandmarks/.test(wsJs), '应有 totalLandmarks 缓存总数');
ok(/ws-discovery-res/.test(wsJs), '应列出已确认资源名单（ws-discovery-res）');
ok(/discovery\.resources/.test(wsJs), '应渲染 discovery.resources（与 marks.confirmed 同源）');
ok(/unseen\s*=\s*Math\.max\(0,\s*total\s*-\s*seen\)/.test(wsJs),
  '未探索应可复算：unseen = total - seen');

// ---- 4. 铁律1：fogWord 内的玩家可见字符串字面量零阿拉伯数字 ----
{
  const m = wsJs.match(/function fogWord[\s\S]*?\n}/);
  ok(!!m, '能抽出 fogWord 函数体');
  if (m) {
    // 抽出函数体内单/双引号字符串字面量
    const lits = m[0].match(/'[^']*'/g) || [];
    const bad = lits.filter(s => /[0-9]/.test(s));
    ok(bad.length === 0, 'fogWord 叙事文案应零阿拉伯数字', bad.join(' | '));
  }
  // 未探索提示模板：数字必须走 cnInt()，模板字面量本身不得含阿拉伯数字
  const unSeenLine = wsJs.match(/还有<b>[^<]*<\/b>处地标未曾亲至[^<]*/);
  ok(unSeenLine, '应有「还有…处地标未曾亲至」模板');
  if (unSeenLine) {
    // 该句中除 cnInt 插值外不得出现裸数字
    const stripInterp = unSeenLine[0].replace(/<b>.*?<\/b>/, '<b>X</b>');
    ok(!/[0-9]/.test(stripInterp), '未探索提示文案零裸数字（数量由 cnInt 给）', stripInterp);
  }
}

// ---- 5. CSS 应有新类 ----
const wsCss = fs.readFileSync(path.join(CLIENT, 'workshop.css'), 'utf8');
for (const cls of ['ws-fog-word', 'ws-fog-bar', 'ws-fog-fill', 'ws-fog-unseen', 'ws-dot-res']) {
  ok(wsCss.includes('.' + cls), 'workshop.css 应有 .' + cls);
}

// ---- 6. 不破坏既有 7 tab / 既有 discovery 调用 ----
const wsHtml = fs.readFileSync(path.join(CLIENT, 'workshop.html'), 'utf8');
for (const tab of ['physics', 'species', 'landmarks', 'materials', 'skills', 'research', 'reports']) {
  ok(wsHtml.includes('data-tab="' + tab + '"'), '既有 tab 不被破坏：data-tab="' + tab + '"');
}
ok(/\/api\/workshop\/discovery/.test(wsJs), '仍调 /api/workshop/discovery（同源，不另起数据层）');

console.log(`exploration fog: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
