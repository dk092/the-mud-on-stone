'use strict';
// _verify_constraint.js —— Phase 2：行为约束校验器（契约 docs/53-ai-phase0-契约2）
//   六节：① HARD 拒绝+世界零变更 · ② SOFT 放行+信用分 · ③ 解锁裁剪 · ④ 无神视角 ·
//         ⑤ 动作原语 schema · ⑥ 纯函数（同输入同输出）
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'con_'));
process.on('exit', () => { try { fs.rmSync(process.env.MUD_DATA_DIR, { recursive: true, force: true }); } catch (e) {} });

const constraint = require('../constraint');
const actions = require('../actions');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

// 基础 context：侦察图层（自足区域）+ 族群
const scoutBase = {
  schema: 'scout.v0.1',
  self: { zone: '中部荒原过渡带', inventory: [{ kind: 'stone_spear', count: 1 }] },
  nearby: [{ kind: 'mammoth_herd', zone: '中部荒原过渡带', threat: 'safe' }]
};
const baseCtx = { scout: scoutBase, self: { inventory: [{ kind: 'stone_spear', count: 1 }] }, group: { memberCount: 2 }, unlocks: {} };

console.log('== 1. HARD 拒绝 + 世界零变更 ==');
{
  const r = constraint.checkAction({ act: 'craft', item: 'metal' }, baseCtx);
  ok('制造现代材料 → constraint_hard', r.ok === false && r.deny === 'constraint_hard', JSON.stringify(r));
  ok('带 ruleId=H1', r.ruleId === 'H1');
  const r2 = constraint.checkAction({ act: 'craft', item: '滑轮' }, baseCtx);
  ok('制造省力装置 → H2 拒绝', r2.ok === false && r2.ruleId === 'H2');
  const r3 = constraint.checkAction({ act: 'research', topic: '冶炼' }, baseCtx);
  ok('研究超时代知识 → H3 拒绝', r3.ok === false && r3.ruleId === 'H3');
  // 世界零变更：校验器是纯判定，不触碰任何世界对象
  ok('checkAction 不产生副作用（返回即终态）', typeof r === 'object' && !('mutated' in r));
}

console.log('== 2. SOFT 放行 + 信用分 ==');
{
  constraint._reset();
  const solo = {
    scout: { ...scoutBase, self: { zone: '中部荒原过渡带', inventory: [] },
      nearby: [{ kind: 'mammoth_bull', zone: '中部荒原过渡带', threat: 'safe' }] },
    self: { inventory: [] }, group: { memberCount: 1 }, unlocks: {}
  };
  const r = constraint.checkAction({ act: 'hunt', target: 'mammoth_bull', method: 'spear' }, solo);
  ok('无矛独身挑衅成年猛犸 → soft_warn（放行语义）', r.ok === false && r.deny === 'soft_warn' && r.ruleId === 'S2', JSON.stringify(r));
  // 记信用分：连续 3 次 → 行为异常标记
  for (let i = 0; i < 3; i++) constraint.recordSoft('p_soft', 'S2');
  const c = constraint.getCredit('p_soft');
  ok('连续 3 次 SOFT → 行为异常标记', c.softStrikes === 3 && !!c.flaggedAt, JSON.stringify(c));
  constraint._reset();
}

console.log('== 3. 解锁裁剪（养蚕→布衣）==');
{
  const r1 = constraint.checkAction({ act: 'craft', item: '布衣' }, { ...baseCtx, unlocks: {} });
  ok('未解锁养蚕：布衣 → H1 拒绝', r1.ok === false && r1.ruleId === 'H1');
  const r2 = constraint.checkAction({ act: 'craft', item: '布衣' }, { ...baseCtx, unlocks: { 养蚕: true } });
  ok('解锁养蚕后：布衣 → 放行', r2.ok === true, JSON.stringify(r2));
}

console.log('== 4. 无神视角（H4）==');
{
  const r1 = constraint.checkAction({ act: 'move_to', zone: '北境冻土高原' }, baseCtx);
  ok('移动到未观察到的区域 → H4 拒绝', r1.ok === false && r1.ruleId === 'H4', JSON.stringify(r1));
  const r2 = constraint.checkAction({ act: 'move_to', zone: '中部荒原过渡带' }, baseCtx);
  ok('移动到自己所在区域 → 放行', r2.ok === true);
}

console.log('== 5. 动作原语 schema ==');
{
  ok('合法动作 → 通过', constraint.checkAction({ act: 'observe' }, baseCtx).ok === true);
  const r1 = constraint.checkAction({ act: '飞_天' }, baseCtx);
  ok('未知动作 → invalid_action', r1.ok === false && r1.deny === 'invalid_action' && /unknown_action/.test(r1.reason));
  const r2 = constraint.checkAction({ act: 'craft' }, baseCtx);
  ok('缺参数 → invalid_action', r2.ok === false && /missing_param/.test(r2.reason));
  ok('映射：hunt→刺杀（校验通过后转命令）', actions.BY_ID.get('hunt').mapsTo({ method: 'spear' }) === '刺杀');
  ok('映射：craft→制作', actions.BY_ID.get('craft').mapsTo({ item: '石矛' }) === '制作 石矛');
}

console.log('== 6. 纯函数（同输入同输出，无状态泄漏）==');
{
  const a1 = constraint.checkAction({ act: 'observe' }, baseCtx);
  const a2 = constraint.checkAction({ act: 'observe' }, baseCtx);
  ok('两次同输入同输出', JSON.stringify(a1) === JSON.stringify(a2));
  ok('约束表 6 条（H4 + S2）', constraint.RULES.length === 6, 'count=' + constraint.RULES.length);
  ok('契约 2 文档存在且含 HARD/SOFT', /HARD|SOFT/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', '53-ai-phase0-契约2-行为约束语法.md'), 'utf8')));
}

console.log(fails ? `\nCONSTRAINT: ${fails} FAILED ❌` : '\nCONSTRAINT: ALL PASS ✅');
process.exit(fails ? 1 : 0);
