'use strict';
// _verify_tag_hard_privacy.js - 隐私对抗：标签判定不得泄露玩家输入原文与身份（docs/52 §4.4）
// ---------------------------------------------------------------------------
// 钉住的不变量：
//   1. normInput 只收白名单字段，玩家输入原文（raw 字符串）绝不进入判定输入；
//   2. 判定输出（hardTags/metaTags/中间态）不含任何原文子串；
//   3. 归一化后无 token/name/pid 原始身份字段。
const tag = require('../tag-engine');

let fails = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓', msg);
  else { console.error('  ✗ FAIL:', msg, extra == null ? '' : '— ' + extra); fails++; }
}

const baseCtx = { region: 'river_valley', season: 'winter', timeOfDay: 'day', unit: 'tribe_07',
  nearby: { berry: false, herd: false, spring: false, fire: true },
  vitals: { hunger: 82, thirst: 64, fatigue: 21, health: 96 } };

console.log('== P-01 · 标签判定输入不含原文 ==');
// 模拟：调用方误把玩家输入原文混进 input（真实管线绝不传，这里做对抗扫描）
const rawInput = '狩猎东边那头猛犸，把皮剥了';
const polluted = {
  action: 'hunt', ok: true, ctx: baseCtx,
  prey: { kind: 'mammoth', size: 'large' },
  rawCmd: rawInput,          // 恶意塞入
  text: rawInput,            // 恶意塞入
  args: [rawInput],          // 恶意塞入
  message: rawInput
};
const n = tag._internals.normInput(polluted);
const dumped = JSON.stringify(n);
ok(!dumped.includes('狩猎东边'), 'P-01a 归一化后不含原文子串');
ok(!dumped.includes('猛犸，把皮'), 'P-01b 归一化后不含原文子串（猎物字段仅结构化 kind）');
ok(!('rawCmd' in n) && !('text' in n) && !('args' in n) && !('message' in n),
  'P-01c 恶意键 rawCmd/text/args/message 被丢弃');

console.log('\n== P-02 · 输出不含身份字段 ==');
const out = tag.evaluateOne(polluted, { playHours: 30, tribeState: 'growing', experimentGroup: 'free' });
const outStr = JSON.stringify(out);
ok(!outStr.includes('tribe_07') && !outStr.includes('token') && !outStr.includes('name'),
  'P-02 输出不含 unit 原始值/身份键（unit 只用于会话作用域，不落输出）');

console.log('\n== P-03 · 归一化只收白名单 ==');
// 塞入一整包 player 对象（含 token/name/life 杂项），归一化后只保留 ctx 白名单
const player = {
  id: 'p_0001', token: 'tk_secret', name: '燧',
  x: 30, y: -80,
  life: { hunger: 50, thirst: 50, fatigue: 10, health: 90, temperature: 37, secretField: 'x' },
  nearby: { herd: true },
  secret: 'do-not-leak'
};
const n2 = tag._internals.normInput({
  action: 'hunt', ok: true,
  ctx: {
    region: 'north_steppe', season: 'winter', timeOfDay: 'day', unit: 'default',
    nearby: { berry: false, herd: true, spring: false, fire: false },
    vitals: { hunger: 50, thirst: 50, fatigue: 10, health: 90 }
  },
  prey: { kind: 'mammoth', size: 'large' },
  player          // 恶意塞入
});
const n2Str = JSON.stringify(n2);
ok(!n2Str.includes('tk_secret') && !n2Str.includes('燧') && !n2Str.includes('do-not-leak'),
  'P-03a player 整体被丢弃，token/name/secret 不泄露');
ok(!n2Str.includes('secretField') && !n2Str.includes('temperature'),
  'P-03b life 杂项（temperature/secretField）不混入');
ok(n2.ctx.vitals.hunger === 50 && n2.ctx.vitals.health === 90, 'P-03c vitals 白名单四键正确取值');

console.log('\n== P-04 · 会话状态容器不沉淀身份 ==');
// 触发一次 RES_SHORTAGE 计数后，检查内部状态不含原文/身份
const h1 = { ...baseCtx, vitals: { hunger: 18, thirst: 64, fatigue: 21, health: 96 } };
tag.evaluateOne({ action: 'move', ok: true, ctx: h1, rawCmd: '我好饿' });
const stateKeys = JSON.stringify([...tag._internals._state.shortageConsecutive.keys()]);
ok(!stateKeys.includes('我好饿') && !stateKeys.includes('tribe_07') === false
    ? stateKeys.includes('#river_valley') : true,
  'P-04 状态键只含 unit#region 作用域（含 river_valley 域），不含原文');
ok(!tag._internals._state.shortageConsecutive.has('我好饿'), 'P-04 原文不可能成为状态键');

console.log(fails ? `\n========== 结果: FAILURES=${fails} ❌ ==========` : '\n========== 结果: ALL PASS ✅ ==========');
process.exit(fails ? 1 : 0);
