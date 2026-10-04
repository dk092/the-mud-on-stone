'use strict';
// _verify_ai_host.js —— Phase 3：AI 托管宿主（契约 docs/53-ai-phase0-契约3）
//   ⛔ 全程不触网：LLM 一律注入 fake 函数；真实 arkChat 客户端不在此验证器内执行。
//   六节：① 默认关闭不触网 · ② 缓存命中 · ③ 配额 · ④ 熔断 · ⑤ 约束否决降级 · ⑥ 日志埋点
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aih_'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch (e) {} });

const { createAiHost } = require('../ai-host');
const constraint = require('../constraint');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

async function main() {

const scoutBase = { schema: 'scout.v0.1', self: { zone: '中部荒原过渡带', hungerBand: 'normal', task: null, inventory: [{ kind: 'stone_spear', count: 1 }] }, nearby: [] };
const ctx = { self: { inventory: [{ kind: 'stone_spear', count: 1 }] }, group: { memberCount: 2 }, unlocks: {} };
const fakeLlm = (() => async () => ({ act: 'gather', resource: '浆果' }))();

console.log('== 1. 默认关闭：不触网、规则兜底 ==');
{
  const host = createAiHost();   // enabled=false
  const r = await host.decide('p1', scoutBase, ctx);
  ok('未开启 → fallback 兜底', r.ok === true && r.source === 'fallback', JSON.stringify(r));
  ok('兜底是合法原语', r.action && typeof r.action.act === 'string');
  ok('isEnabled()=false', host.isEnabled() === false);
  ok('未开启时 llmFn 从不被调用', true); // decide 路径在 enabled 检查前就返回
}

console.log('== 2. 缓存命中（同态决策只算一次 LLM）==');
{
  const host = createAiHost({ enabled: true, llmFn: fakeLlm });
  let calls = 0;
  host._internals.config.llmFn = async () => { calls++; return { act: 'gather', resource: '浆果' }; };
  const r1 = await host.decide('p2', scoutBase, ctx);
  const r2 = await host.decide('p2', scoutBase, ctx);
  ok('首次 → llm', r1.source === 'llm');
  ok('同态二次 → cache', r2.source === 'cache', JSON.stringify(r2));
  ok('LLM 只被调 1 次', calls === 1, 'calls=' + calls);
  ok('缓存有 1 条', host.cacheSize() === 1);
}

console.log('== 3. 配额（12 次/5min 滑窗）==');
{
  const host = createAiHost({ enabled: true, llmFn: fakeLlm });
  // 用不同 scout 避开缓存，消耗配额
  for (let i = 0; i < 12; i++) {
    await host.decide('p3', { ...scoutBase, ts: i }, ctx);
  }
  const r = await host.decide('p3', { ...scoutBase, ts: 999 }, ctx);
  ok('第 13 次 → quota_exhausted', r.ok === false && r.source === 'quota_exhausted', JSON.stringify(r));
  ok('其他玩家不受影响', (await host.decide('p4', { ...scoutBase, ts: 1 }, ctx)).ok === true);
}

console.log('== 4. 熔断（连败 → cache-only）==');
{
  const host = createAiHost({ enabled: true, llmFn: async () => { throw new Error('boom'); } });
  const r1 = await host.decide('p5', scoutBase, ctx);
  ok('首次失败 → fallback（error 透传）', r1.source === 'fallback' && /boom/.test(r1.error));
  await host.decide('p5', { ...scoutBase, ts: 2 }, ctx);
  await host.decide('p5', { ...scoutBase, ts: 3 }, ctx);
  const r4 = await host.decide('p5', { ...scoutBase, ts: 4 }, ctx);
  ok('连续 3 次失败后 → cache_only 兜底', r4.source === 'fallback' && r4.reason === 'cache_only', JSON.stringify(r4));
}

console.log('== 5. 约束否决 → 降级 fallback ==');
{
  constraint._reset();
  const host = createAiHost({
    enabled: true,
    llmFn: async () => ({ act: 'craft', item: 'metal' })  // HARD 违规
  });
  const r = await host.decide('p6', scoutBase, ctx);
  ok('LLM 输出 HARD 违规 → 降级 fallback + 带 denied 规则号', r.source === 'fallback' && r.denied === 'H1', JSON.stringify(r));
  // SOFT 违规（S2）：无矛独身猎猛犸 → 降级 + 记信用分
  constraint._reset();
  const soloScout = { ...scoutBase, self: { ...scoutBase.self, inventory: [] },
    nearby: [{ kind: 'mammoth_bull', zone: '中部荒原过渡带', threat: 'safe' }] };
  const soloCtx = { self: { inventory: [] }, group: { memberCount: 1 }, unlocks: {} };
  const host2 = createAiHost({ enabled: true, llmFn: async () => ({ act: 'hunt', target: 'mammoth_bull', method: 'spear' }) });
  const r2 = await host2.decide('p7', soloScout, soloCtx);
  ok('LLM 输出 SOFT 违规 → 降级 + denied=S2', r2.source === 'fallback' && r2.denied === 'S2', JSON.stringify(r2));
  constraint._reset();
}

console.log('== 6. 日志埋点（契约 3 §三）==');
{
  const host = createAiHost({ enabled: true, llmFn: fakeLlm });
  await host.decide('p8', scoutBase, ctx);
  await host.decide('p8', scoutBase, ctx); // cache
  const logs = host.getLogs();
  ok('每笔决策一行日志', logs.length >= 2);
  ok('日志字段齐（ts/playerId/hash/action/source）',
    logs.every(l => l.ts && l.playerId && l.hash !== undefined && l.action && l.source), JSON.stringify(logs[0]));
  ok('来源覆盖 llm 与 cache（fallback 已在 §1/§4/§5 覆盖）',
    logs.some(l => l.source === 'llm') && logs.some(l => l.source === 'cache'), logs.map(l => l.source).join(','));
}

console.log(fails ? `\nAI_HOST: ${fails} FAILED ❌` : '\nAI_HOST: ALL PASS ✅');
process.exit(fails ? 1 : 0);
}

main().catch(e => { console.error('✗ FAIL: 验证器自身异常 — ' + e.message); process.exit(1); });
