#!/usr/bin/env node
/**
 * check_doc_sync.js · 文档防漂移检查（G3 交付，docs/38 主线索 G）
 *
 * 职责：在"文档事实单一来源"规则下，扫描 docs/30–38 与索引是否与新战略/实际状态同步。
 * 检查项：
 *   [1] docs/30–38 统一头部四要素（状态 / 边界 / 关联代码 / 给 AI 阅读须知）
 *   [2] 标题编号 vs 文件名编号一致（docs/30–38）
 *   [3] 滞后词扫描（"尚未施工 / 未施工 / 接入未施工"等明确滞后表述，排除显式"待拍板/待评审/未接"边界声明）
 *   [4] README §二 状态表已登记 docs/30–38（每份交付文档在 README 中有引用）
 *   [5] docs/README.md 索引已收录 docs/30–38
 * 用法：node tools/check_doc_sync.js
 * 退出码：0 = 全 PASS；1 = 有 FAIL
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const README = path.join(ROOT, 'README.md');
const DOCS_README = path.join(DOCS_DIR, 'README.md');

const DOCS_RANGE = [30, 38];

// 滞后词（出现在 docs/3x 正文时警告；出现在状态/边界头以外的一般性描述也算，需人工复核）
const LAG_WORDS = ['尚未施工', '未施工', '接入未施工'];
// 允许的"未接/待"边界声明（不算滞后）
const ALLOWED_LAG = ['未接', '待接', '未切', '未执行', '待作者拍板', '待评审', '待拍板', '搁浅', '暂未切换', '暂未'];
// 显式标注为历史引用 / 已修正的行，豁免滞后词（防误报）
const ALLOWED_HISTORY = ['历史引用', '原写', '已修正'];

function fail(msg) { console.log('  ❌ FAIL  ' + msg); return 1; }
function pass(msg) { console.log('  ✅ PASS  ' + msg); return 0; }

function fileExists(p) { return fs.existsSync(p); }

function findDocs() {
  const files = fs.readdirSync(DOCS_DIR).filter(f => /^3\d-.*\.md$/.test(f));
  const map = {};
  for (const f of files) {
    const n = parseInt(f.slice(0, 2), 10);
    if (n >= DOCS_RANGE[0] && n <= DOCS_RANGE[1]) map[n] = f;
  }
  return map;
}

function headOf(p) {
  const txt = fs.readFileSync(p, 'utf8');
  return txt.slice(0, 600);
}

function main() {
  console.log('文档防漂移检查 tools/check_doc_sync.js · 基准：docs/38（G3）');
  let total = 0, bad = 0;

  // —— [1] 头部四要素 + [2] 编号一致 + [3] 滞后词 ——
  const docMap = findDocs();
  for (let n = DOCS_RANGE[0]; n <= DOCS_RANGE[1]; n++) {
    const f = docMap[n];
    total++;
    if (!f) { bad += fail(`docs/${n}-* 缺失（应存在 docs/${n} 交付文档）`); continue; }
    const p = path.join(DOCS_DIR, f);
    const txt = fs.readFileSync(p, 'utf8');
    const head = txt.slice(0, 1200);

    // [2] 标题编号
    const m = head.match(/^#\s*(\d{2})/);
    if (!m || parseInt(m[1], 10) !== n) {
      bad += fail(`docs/${n}：标题编号与文件名不一致（标题=#${m ? m[1] : '无'}）`);
    } else {
      pass(`docs/${n} 标题编号一致`);
    }

    // [1] 头部四要素
    const elems = ['**状态**', '**边界**', '**关联代码**', '**给 AI 阅读须知**'];
    const miss = elems.filter(e => !head.includes(e));
    if (miss.length) {
      bad += fail(`docs/${n} 头部缺要素：${miss.join(' / ')}`);
    } else {
      pass(`docs/${n} 头部四要素齐全`);
    }

    // [3] 滞后词（仅正文首 60 行外也可全文档扫；这里扫全文档，人工复核输出）
    for (const w of LAG_WORDS) {
      const lines = txt.split('\n');
      const hits = [];
      lines.forEach((ln, i) => {
        if (ln.includes(w) && !ALLOWED_LAG.some(a => ln.includes(a)) && !ALLOWED_HISTORY.some(a => ln.includes(a))) hits.push(i + 1);
      });
      if (hits.length) {
        bad += fail(`docs/${n} 含滞后词「${w}」于行 ${hits.join(',')}（若为历史契约描述请显式标注）`);
      }
    }
  }

  // —— [4] README §二 登记 ——
  if (!fileExists(README)) { bad += fail('README.md 缺失'); }
  else {
    const rt = fs.readFileSync(README, 'utf8');
    for (let n = DOCS_RANGE[0]; n <= DOCS_RANGE[1]; n++) {
      total++;
      if (rt.includes(`docs/${n}`)) pass(`README 已登记 docs/${n}`);
      else bad += fail(`README 未登记 docs/${n}`);
    }
  }

  // —— [5] docs/README.md 索引 ——
  if (!fileExists(DOCS_README)) { bad += fail('docs/README.md 缺失'); }
  else {
    const dt = fs.readFileSync(DOCS_README, 'utf8');
    for (let n = DOCS_RANGE[0]; n <= DOCS_RANGE[1]; n++) {
      total++;
      if (dt.includes(`${n}-`)) pass(`docs/README.md 已收录 docs/${n}`);
      else bad += fail(`docs/README.md 未收录 docs/${n}`);
    }
  }

  console.log(`\n—— 核对完成：${total} 项，FAIL ${bad} 项 ——`);
  process.exit(bad ? 1 : 0);
}

main();
