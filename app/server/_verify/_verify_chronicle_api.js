// _verify_chronicle_api.js — T3 史册页升级：/api/chronicle ?type= 过滤 + 结构兼容
// ============================================================================
// 【为什么用子进程 boot】require index.js 会真的 server.listen + 起世界定时器，
//   本项目惯例（见 _verify_shutdown.js 头注）不在验证进程内 require。故写 fixture
//   史记到沙箱，spawn 一次真实服务，用 HTTP 打真实路由——断言的是线上行为，不是复刻。
//
// 断言：
//   1) 无参数 → 全部条目（hunt + 四类 world_event），信封 { ok:true, entries:[] }
//   2) ?type=hunt          → 只有 hunt 条目
//   3) ?type=world_event   → 只有 world_event 条目
//   4) ?type=exploration   → 只有 type 含 exploration 的 world_event（且 meta 透传）
//   5) ?type=season / ?type=world → 精确匹配 type
//   6) 未知 type           → 不过滤（向后兼容）
//   7) 结构兼容：hunt 保留 zh/en/comic 旧字段；world_event 带 kind/type/text/ts/meta
//   8) 前端静态：chronicle.html 有分类筛选按钮 + 图鉴深链；workshop.js 支持 ?tab= 深链
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-chron-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// ---- 写 fixture 史记（restoreAll 启动时读回）----
const CH_DIR = path.join(SANDBOX, 'chronicles');
fs.mkdirSync(CH_DIR, { recursive: true });
const T0 = Date.now() - 50000;  // 固定基准，保证时间序稳定
const fixtures = {
  'chr_demo_hunt1.json': {
    id: 'chr_demo_hunt1', huntId: 'hunt_demo1', roomId: 'room_demo',
    year: '39000BP', expeditionNo: 1, createdAt: T0, durationSec: 120,
    memberCount: 2, members: [{ name: '燧', kind: 'human' }], herdSize: 3,
    highlights: [], zh: 'demo hunt zh', en: 'demo hunt en', textSource: 'template', comic: null
  },
  'world_explore1.json': {
    id: 'world_explore1', kind: 'world_event', type: 'exploration',
    text: '探索条目：发现了一处向阳的岩洞。', ts: T0 + 1000,
    meta: { landmarkId: 'lm_cave_south' }, createdAt: T0 + 1000
  },
  'world_season1.json': {
    id: 'world_season1', kind: 'world_event', type: 'season',
    text: '季节条目：凛冬至。', ts: T0 + 2000, meta: null, createdAt: T0 + 2000
  },
  'world_tribe1.json': {
    id: 'world_tribe1', kind: 'world_event', type: 'world',
    text: '部落条目：远方来了新的族人。', ts: T0 + 3000, meta: null, createdAt: T0 + 3000
  },
  'world_extinct1.json': {
    id: 'world_extinct1', kind: 'world_event', type: 'mammoth_extinct',
    text: '生态条目：最后一群猛犸消失了。', ts: T0 + 4000,
    meta: { attribution: { human: 45, climate: 55 } }, createdAt: T0 + 4000
  }
};
for (const [f, obj] of Object.entries(fixtures)) {
  fs.writeFileSync(path.join(CH_DIR, f), JSON.stringify(obj));
}

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

const PORT = '39917';
const BASE = 'http://127.0.0.1:' + PORT;

async function waitUp(child) {
  for (let i = 0; i < 40; i++) {
    if (child.exitCode != null) throw new Error('服务进程提前退出 code=' + child.exitCode);
    try {
      const r = await fetch(BASE + '/health');
      if (r.ok) return;
    } catch (e) { /* 还没起来 */ }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('服务启动超时');
}
async function getJSON(url) {
  const r = await fetch(url);
  return r.json();
}

(async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
    env: { ...process.env, PORT, MUD_DATA_DIR: SANDBOX },
    stdio: 'ignore'
  });
  try {
    await waitUp(child);

    console.log('== 1 无参数返回全部 ==');
    const all = await getJSON(BASE + '/api/chronicle');
    ok('信封 { ok:true, entries:[] }', all.ok === true && Array.isArray(all.entries));
    ok('全部 5 条（1 hunt + 4 world_event）', all.entries.length === 5, '实际 ' + all.entries.length);
    ok('按时间倒序（最新在前）',
      all.entries[0].id === 'world_extinct1' && all.entries[4].id === 'chr_demo_hunt1',
      all.entries.map(e => e.id).join(','));

    console.log('== 2 ?type=hunt ==');
    const hunt = await getJSON(BASE + '/api/chronicle?type=hunt');
    ok('只返回 hunt 条目', hunt.entries.length === 1 && hunt.entries[0].kind === 'hunt',
      hunt.entries.map(e => e.id).join(','));
    ok('hunt 旧字段保留（zh/en/textSource/comic）',
      hunt.entries[0].zh === 'demo hunt zh' && hunt.entries[0].en === 'demo hunt en' &&
      hunt.entries[0].textSource === 'template' && 'comic' in hunt.entries[0]);

    console.log('== 3 ?type=world_event ==');
    const we = await getJSON(BASE + '/api/chronicle?type=world_event');
    ok('4 条全是 world_event', we.entries.length === 4 && we.entries.every(e => e.kind === 'world_event'),
      we.entries.map(e => e.id).join(','));

    console.log('== 4 ?type=exploration ==');
    const ex = await getJSON(BASE + '/api/chronicle?type=exploration');
    ok('只返回 exploration 类 world_event',
      ex.entries.length === 1 && ex.entries[0].id === 'world_explore1' &&
      String(ex.entries[0].type).includes('exploration'), ex.entries.map(e => e.id).join(','));
    ok('world_event 展示字段透传（text/ts/meta.landmarkId）',
      ex.entries[0].text === '探索条目：发现了一处向阳的岩洞。' &&
      ex.entries[0].ts === T0 + 1000 &&
      ex.entries[0].meta && ex.entries[0].meta.landmarkId === 'lm_cave_south',
      JSON.stringify(ex.entries[0].meta));

    console.log('== 5 ?type=season / ?type=world ==');
    const se = await getJSON(BASE + '/api/chronicle?type=season');
    ok('?type=season 精确命中', se.entries.length === 1 && se.entries[0].type === 'season',
      se.entries.map(e => e.id).join(','));
    const wo = await getJSON(BASE + '/api/chronicle?type=world');
    ok('?type=world 精确命中', wo.entries.length === 1 && wo.entries[0].type === 'world',
      wo.entries.map(e => e.id).join(','));

    console.log('== 6 未知 type 向后兼容 ==');
    const foo = await getJSON(BASE + '/api/chronicle?type=not_a_type');
    ok('未知 type 不过滤，返回全部', foo.entries.length === 5, '实际 ' + foo.entries.length);

    console.log('== 7 前端静态：筛选按钮 + 深链 ==');
    const chronicleHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'chronicle.html'), 'utf8');
    ok('chronicle.html 有分类筛选条', /id="filter-bar"/.test(chronicleHtml) &&
      /data-type="hunt"/.test(chronicleHtml) && /data-type="exploration"/.test(chronicleHtml) &&
      /data-type="world_event"/.test(chronicleHtml));
    // 兼容两种写法：裸 '/api/chronicle' + qs，或 API_BASE + '/api/chronicle' + qs（当前实现带 API_BASE 前缀）
    ok('筛选请求带 ?type=', /fetch\((?:API_BASE \+ )?'\/api\/chronicle' \+ qs\)/.test(chronicleHtml));
    ok('探索条目有「查看图鉴」深链到 /workshop?tab=', /查看图鉴/.test(chronicleHtml) &&
      /href="\/workshop\?\$\{qs\}"/.test(chronicleHtml) && /'tab=' \+ tab/.test(chronicleHtml));
    const workshopJs = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'workshop.js'), 'utf8');
    ok('workshop.js 读 URL ?tab= 深链参数', /URLSearchParams/.test(workshopJs) &&
      /DEEP\.tab/.test(workshopJs) && /currentTab = DEEP\.tab/.test(workshopJs));
    ok('workshop.js 支持 ?id= 自动选中条目', /DEEP\.id/.test(workshopJs) && /scrollIntoView/.test(workshopJs));
  } finally {
    child.kill('SIGTERM');
  }

  console.log(`chronicle API 过滤验证：${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch(err => {
  console.error('  FAIL 测试未跑完 :: ' + err.message);
  process.exit(1);
});
