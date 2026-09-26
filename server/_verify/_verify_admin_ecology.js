'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _veFs = require('fs');
const _veOs = require('os');
const _vePath = require('path');
const _veSandbox = _veFs.mkdtempSync(_vePath.join(_veOs.tmpdir(), 'mud-eco-'));
process.env.MUD_DATA_DIR = _veSandbox;
process.on('exit', () => { try { _veFs.rmSync(_veSandbox, { recursive: true, force: true }); } catch {} });

// _verify_admin_ecology.js —— S2 运营后台生态只读面板
// ----------------------------------------------------------------------
// 验收：
//   ① /api/admin/ecologyPanel 返回完整生态 JSON（季节窗/种群密度/狩猎压力/栖息地/掠食者开关/驯化/文明）
//   ② 每条指标含 value + tier + label + source
//   ③ 数值在合理范围（密度/压力/收缩 ∈ [0,1]，月份 ∈ 1..12）
//   ④ 只读：面板不写生态状态；admin.js 源码里没有任何写 config.ecosystem 的 OPS 分支
//   ⑤ 鉴权不破：未带令牌的远端请求仍被 403 拒绝

const admin = require('../admin');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (o) => { r.body = o; return r; };
  return r;
}
function fakeReq(peer, params, query) {
  return {
    socket: { remoteAddress: peer || '127.0.0.1' },
    params: params || {},
    query: query || {},
    get: () => ''
  };
}
/** 假 app：只记录注册了哪些路由 */
function fakeApp() {
  const routes = {};
  return {
    routes,
    get: (p, h) => { routes['GET ' + p] = h; },
    post: (p, h) => { routes['POST ' + p] = h; }
  };
}

// 监听回环 + 未配令牌 ⇒ 本机 127.0.0.1 免令牌（与 _verify_admin_auth §4.3 同一路径）
// ⚠️ env 必须 delete，不能赋 undefined（Node 里会变字符串 "undefined"）
delete process.env.MUD_ADMIN_DISABLE;
delete process.env.MUD_ADMIN_TOKEN;
const app = fakeApp();
admin.mount(app, null, { host: '127.0.0.1', port: 3000 });

const getHandler = app.routes['GET /api/admin/:view'];
ok('路由 GET /api/admin/:view 已挂载', typeof getHandler === 'function');

// ======================================================================
console.log('== 1. 拉取生态面板 /api/admin/ecologyPanel ==');
let panel = null;
{
  const req = fakeReq('127.0.0.1', { view: 'ecologyPanel' }, {});
  const res = fakeRes();
  getHandler(req, res);
  ok('200 返回', res.statusCode === 200, 'status=' + res.statusCode);
  ok('ok=true', res.body && res.body.ok === true);
  panel = res.body;
}

// ======================================================================
console.log('== 2. 顶层结构齐全 ==');
{
  ok('readOnly=true（显式声明只读）', panel.readOnly === true);
  for (const key of ['season', 'windows', 'seasonalShift', 'mammothDensity', 'preyDensity',
    'predatorCount', 'huntingPressure', 'cumulativePressure', 'habitatShrink',
    'grasslandRatio', 'irrecoverable', 'predatorConfig', 'domestication',
    'civilization', 'species']) {
    ok('含指标 ' + key, panel[key] !== undefined && panel[key] !== null);
  }
}

// ======================================================================
console.log('== 3. 季节与季节窗 ==');
{
  ok('season 含 value/raw/month/label',
    typeof panel.season.value === 'string' && ['spring','summer','autumn','winter'].includes(panel.season.raw) &&
    panel.season.month >= 1 && panel.season.month <= 12 && typeof panel.season.label === 'string',
    JSON.stringify(panel.season));
  for (const w of ['breed', 'fatten', 'hibernation', 'migration']) {
    ok('windows.' + w + ' 是布尔', typeof panel.windows[w] === 'boolean');
  }
  // 月份与窗一致性：当前月应命中对应窗（直接用 config 口径反推）
  const month = panel.season.month;
  const expect = {
    breed: [3,4,5].includes(month), fatten: [9,10].includes(month),
    hibernation: [11,12,1,2].includes(month), migration: [10,11,2,3].includes(month)
  };
  for (const w of Object.keys(expect)) {
    ok('windows.' + w + ' 与月份 ' + month + ' 一致', panel.windows[w] === expect[w],
      panel.windows[w] + ' vs ' + expect[w]);
  }
}

// ======================================================================
console.log('== 4. 种群与密度（数值 ∈ [0,1]，带档位词） ==');
{
  function in01(v) { return typeof v === 'number' && v >= 0 && v <= 1; }
  ok('mammothDensity.value ∈ [0,1]', in01(panel.mammothDensity.value), panel.mammothDensity.value);
  ok('mammothDensity.tier ∈ {丰饶,正常,紧张,危急,灭绝}',
    ['丰饶','正常','紧张','危急','灭绝'].includes(panel.mammothDensity.tier), panel.mammothDensity.tier);
  ok('mammothDensity 有 label/source', !!panel.mammothDensity.label && !!panel.mammothDensity.source);

  ok('preyDensity.value ∈ [0,1]', in01(panel.preyDensity.value), panel.preyDensity.value);
  ok('predatorCount.value ≥ 0 且 breakdown 含狼/鬣狗/猞猁/洞熊',
    panel.predatorCount.value >= 0 &&
    typeof panel.predatorCount.breakdown.wolf === 'number' &&
    typeof panel.predatorCount.breakdown.hyena === 'number' &&
    typeof panel.predatorCount.breakdown.lynx === 'number' &&
    typeof panel.predatorCount.breakdown.cave_bear === 'number',
    JSON.stringify(panel.predatorCount.breakdown));

  // species 覆盖 fauna.HERD_CAPACITY 的全部 11 物种
  const CFG = require('../config');
  const fauna = require('../fauna');
  const kinds = Object.keys(fauna.HERD_CAPACITY || {});
  ok('species 覆盖全部 ' + kinds.length + ' 个物种', kinds.every(k => panel.species[k]),
    kinds.filter(k => !panel.species[k]).join(','));
  for (const k of kinds) {
    const s = panel.species[k];
    ok('  species.' + k + ' 有 value{count,capacity,ratio}/tier/label/source',
      s && typeof s.value.count === 'number' && typeof s.value.capacity === 'number' &&
      typeof s.value.ratio === 'number' && !!s.tier && !!s.label && !!s.source);
  }
}

// ======================================================================
console.log('== 5. 压力与威胁 ==');
{
  ok('huntingPressure.value ∈ [0,1]', panel.huntingPressure.value >= 0 && panel.huntingPressure.value <= 1,
    panel.huntingPressure.value);
  ok('huntingPressure.tier ∈ {高,中,低}', ['高','中','低'].includes(panel.huntingPressure.tier),
    panel.huntingPressure.tier);
  ok('cumulativePressure.value ≥ 0（累计量）', panel.cumulativePressure.value >= 0);
  ok('habitatShrink.value ∈ [0,1]', panel.habitatShrink.value >= 0 && panel.habitatShrink.value <= 1,
    panel.habitatShrink.value);
  ok('grasslandRatio.value ∈ [0,1]', panel.grasslandRatio.value >= 0 && panel.grasslandRatio.value <= 1,
    panel.grasslandRatio.value);
  ok('habitatShrink + grasslandRatio ≈ 1（互补）',
    Math.abs((panel.habitatShrink.value + panel.grasslandRatio.value) - 1) < 0.02,
    panel.habitatShrink.value + '+' + panel.grasslandRatio.value);
  ok('irrecoverable.value 是布尔', typeof panel.irrecoverable.value === 'boolean');
  ok('seasonalShift.value ∈ [0,1]', panel.seasonalShift.value >= 0 && panel.seasonalShift.value <= 1,
    panel.seasonalShift.value);
}

// ======================================================================
console.log('== 6. 掠食者管理开关（只读展示 config 值） ==');
{
  const pc = panel.predatorConfig.value;
  ok('mode === "natural"（M0.1 落地值）', pc.mode === 'natural', pc.mode);
  ok('followSensitivity === 1.0', pc.followSensitivity === 1.0, pc.followSensitivity);
  ok('scavengerHangAround === true', pc.scavengerHangAround === true);
  ok('reducePopulation === false', pc.reducePopulation === false);
  ok('predatorConfig.tier === "只读"', panel.predatorConfig.tier === '只读');
}

// ======================================================================
console.log('== 7. 驯化进度（stage1 恒 0 占位） ==');
{
  ok('domestication.value === 0', panel.domestication.value === 0, panel.domestication.value);
  ok('domestication.tier === "未开启"', panel.domestication.tier === '未开启');
}

// ======================================================================
console.log('== 8. 文明阶段（运营调节人数压力的核心指标） ==');
{
  const civ = panel.civilization;
  ok('stage ∈ {1,2,3}', [1,2,3].includes(civ.value), civ.value);
  ok('populationPressure ∈ [0,1]', civ.populationPressure >= 0 && civ.populationPressure <= 1,
    civ.populationPressure);
  ok('nextThreshold 指向 toStage2（stage1 时）或 null（最终阶段）',
    civ.value === 1 ? !!civ.nextThreshold && civ.nextThreshold.populationPressure === 0.6 : true,
    JSON.stringify(civ.nextThreshold));
  ok('含 autoAdvance 布尔', typeof civ.autoAdvance === 'boolean');
}

// ======================================================================
console.log('== 9. 只读保证：源码层确认没有写生态配置的 OPS 分支 ==');
{
  const src = _veFs.readFileSync(_vePath.join(__dirname, '..', 'admin.js'), 'utf8');
  // 去掉注释再扫，避免误报
  const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('OPS 表里没有写 config.ecosystem 的操作', !/config\.ecosystem\s*[.\[]/.test(code) ||
    // 允许读：ecologyPanel 里读 config.ecosystem.windows / .predator；不允许赋值
    !/config\.ecosystem\.\w+\s*=\s*[^=]/.test(code),
    '（只允许读，不允许 = 赋值）');
  ok('OPS 表键里不含 ecology 写操作', !/^\s*(ecology\w*?)\s*:\s*\(/m.test(code.replace(/VIEWS[\s\S]*?};/, '')));
  ok('面板函数名 ecologyPanel 未出现在 OPS 写操作映射里',
    !/OPS\s*=\s*\{[^}]*ecologyPanel/.test(src));
}

// ======================================================================
console.log('== 10. 鉴权不破：远端无令牌仍被拒 ==');
{
  const req = fakeReq('203.0.113.9', { view: 'ecologyPanel' }, {});
  const res = fakeRes();
  getHandler(req, res);
  ok('远端无令牌 → 403（fail-closed 回环判据不变）', res.statusCode === 403,
    'status=' + res.statusCode);
  ok('403 时不泄露面板数据', res.body && res.body.ok === false);
}

// ======================================================================
console.log(`\n== _verify_admin_ecology: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
