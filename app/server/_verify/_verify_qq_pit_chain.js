'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定）——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_qq_pit_chain.js —— QQ-6「挖坑链的可发现性与续接」验证
//   验收口径（docs/42 §四）：
//     ① 帮助 + 引导给出起点 —— 新人知道从哪起头；
//     ② 中断可续 —— 中途撂下，回来还得接着干，且不白干。
//   本验证器因此**不只是测流程**，还要测"玩家看得到的信息"；
//   每条判据都在后面配了反向验证（见 docs/42 §五之五）。
const world = require('../world');
const tutorial = require('../tutorial');
world.init();

let pass = 0, fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}  ${detail || ''}`); }
}

const fakeSocket = { data: {}, emit() {} };
const newPlayer = (name, role) => {
  const r = world.enterWorld(fakeSocket, { name, role });
  const P = world.state.players.get(r.player.id);
  P.task = null;   // 清除自动归家引导任务（startGoHome）
  return P;
};

// 找一块能成功定址的平缓荒地
function surveyBigPit(p) {
  for (const [x, y] of [[100, 250], [120, 260], [150, 240], [80, 280], [200, 250]]) {
    p.x = x; p.y = y;
    world.command(p.id, '踏勘挖坑地');
    if (p.building && p.building.type === 'big_pit') return true;
  }
  return false;
}

// =====================================================================
console.log('\n[1] 可发现性：起点在帮助里、在引导末梢里');
{
  // 走玩家真会走的那条路拿帮助：help 数组是私有常量，只有「帮助」这一条出口能取到它
  const hp = newPlayer('查帮人', 'member');
  const hr = world.command(hp.id, '帮助');
  const help = String(hr && hr.help || '');   // 出口已经帮你拼好了字符串
  ok('「帮助」指令给得出完整指令表', hr && hr.ok === true && help.length > 0);
  ok('【陷阱施工】帮助写明了大型陷坑的入口指令', /踏勘挖坑地/.test(help));
  ok('帮助写明了整条工序链（挖坑→运土→插尖桩→伪装→验收）',
    /开始挖坑 → 运土出坑 → 插尖桩/.test(help) && /伪装坑面 → 验收/.test(help));
  ok('帮助写明了歇手之后怎么回（重发选址令＝回工地）', /歇手后重发此令|回到那处工地/.test(help));
  ok('帮助写明了「停建陷阱」的两种后果（续 / 填平作废）', /填平作废/.test(help) && /就能续/.test(help));

  const step = tutorial.TUTORIAL_STEPS.find(s => s.id === 'pit_survey');
  ok('引导有第十二步指向陷阱施工（pit_survey 存在）', !!step);
  ok('这一步的提示里直接给了起手指令', !!step && step.hint.includes('踏勘挖坑地'));
  ok('这一步把"跨日 / 撂下不算白费"这条隐性知识一起给了',
    !!step && /跨日/.test(step.hint) && /接着挖就是/.test(step.hint));
  ok('这一步不送手艺（grants = null）', !!step && tutorial.grantForStep('pit_survey') === null);
}

// =====================================================================
console.log('\n[2] 中断不毁工地：停建＝歇手，状态一个不少');
const p = newPlayer('歇脚人', 'member');
ok('新角色手上没活', p.building === null);
ok('选址成功', surveyBigPit(p));
const snapshot = JSON.parse(JSON.stringify(p.building));
const rStop = world.command(p.id, '停建陷阱');
ok('「停建陷阱」受理', rStop.ok === true);
ok('工地还在（没被抹掉）', p.building !== null);
ok('标记为歇手中（paused）', p.building && p.building.paused === true);
ok('工序下标没退回去', p.building && p.building.stageIndex === snapshot.stageIndex);
ok('累计失败次数没清零', p.building && p.building.fails === snapshot.fails);
ok('里程碑进度没退', p.building && p.building.mileIdx === snapshot.mileIdx);
ok('工地坐标还在', p.building && p.building.siteX === snapshot.siteX && p.building.siteY === snapshot.siteY);
ok('歇手文案说清了"没挪、也没塌"', /没挪/.test((rStop.lines || []).join('')));
ok('★ 歇手文案当场给出续接指令（下一道工序名）',
  /接着干/.test((rStop.lines || []).join('')) && /开始挖坑/.test((rStop.lines || []).join('')));

// =====================================================================
console.log('\n[3] 歇手期间：tick 一拍都不走（人歇着，坑不许自己挖完）');
if (!p.building || !p.building.paused) {
  // 上一节已经把工地弄没了 —— 这里不再往下崩，只把"前置不成立"记一笔
  ok('前置：工地确实歇在这儿（否则本节的零推进无从验证）', false);
} else {
  const before = JSON.parse(JSON.stringify(p.building));
  const fatigueBefore = p.life.fatigue;
  // 回拨到"已开工很久"，若 tick 没被拦住，下一拍必然完工
  p.building.stageStartedAt = Date.now() - 24 * 3600 * 1000;
  p.building.startedAtStage = p.building.stageIndex;
  const startedAtStageSet = p.building.startedAtStage;
  const evs = world.tickConstruction([p]);
  ok('歇手期间 tick 不产出任何施工事件', !evs || evs.length === 0, `事件数 ${evs && evs.length}`);
  ok('工序下标没动', p.building && p.building.stageIndex === before.stageIndex);
  ok('已开工标记没动（不会"半路自己接着干"）',
    p.building && p.building.startedAtStage === startedAtStageSet);
  ok('这一拍也没偷耗疲劳', Math.abs(p.life.fatigue - fatigueBefore) < 0.0001,
    `${fatigueBefore} → ${p.life.fatigue}`);
}

// =====================================================================
console.log('\n[4] 续接入口：重发选址令＝回到那处工地');
{
  const rResume = world.command(p.id, '踏勘挖坑地');
  ok('重发选址令受理', rResume.ok === true);
  ok('paused 已翻回 false（就是"接着干"，不是重新开工）', p.building && p.building.paused === false);
  ok('工序下标原样保留（进度没丢）', p.building && p.building.stageIndex === 1);
  ok('续接文案给出下一道指令', /接着干/.test((rResume.lines || []).join('')));
  ok('续接文案说了坑没塌', /还敞着/.test((rResume.lines || []).join('')));
}

// =====================================================================
console.log('\n[5] 续接后重新计时：歇的那阵不算进工时（不白送、也不回扣）');
{
  const bb = p.building || {};
  const r = world.command(p.id, '开始挖坑');
  ok('续接后的工序指令受理', r.ok === true);
  ok('计时从当下起算', Math.abs(bb.stageStartedAt - Date.now()) < 5000);
  const elapsed = Date.now() - bb.stageStartedAt;
  ok('歇手的几小时没有被算成已干完', elapsed < 3600 * 1000, `elapsed=${elapsed}ms`);
}

// =====================================================================
console.log('\n[6] 双档：scout 续接只给原始观测');
{
  const s = newPlayer('歇脚的追踪者', 'scout');
  surveyBigPit(s);
  world.command(s.id, '停建陷阱');
  const r = world.command(s.id, '踏勘挖坑地');
  const text = (r.lines || []).join('');
  ok('scout 续接也给得出路（有文案）', r.ok === true && text.length > 0);
  ok('★ scout 档不替玩家下结论（不出现"工具没被谁动过"这类断言）', !/没被谁动过/.test(text));
  ok('scout 档照样指出下一步敲什么', /接着干/.test(text));
}

// =====================================================================
console.log('\n[7] 端到端：中途歇手 → 续接 → 一路做到成坑');
{
  const e = newPlayer('中途歇脚', 'member');
  surveyBigPit(e);
  e.inventory.push({ type: 'stone_axe', name: '石斧' });
  // 全程定随机（挖坑有 0.22 的塌方分支 —— 让它掷到"永不塌"，否则这段会偶发飘红）
  const realRandom = Math.random;
  Math.random = () => 1;
  world.command(e.id, '开始挖坑');
  e.building.stageStartedAt = Date.now() - 48 * 3600 * 1000;
  world.tickConstruction([e]);
  ok('挖坑完成，推进到运土出坑', e.building && e.building.stageIndex === 2,
    `stageIndex=${e.building && e.building.stageIndex}`);

  // —— 中途撂下 ——
  world.command(e.id, '停建陷阱');
  ok('撂在中途：工地仍留着', e.building !== null && e.building.paused === true);

  // —— 过了一天回来续接 ——
  world.command(e.id, '踏勘挖坑地');
  ok('续接成功，仍停在同一道工序', e.building && e.building.paused === false && e.building.stageIndex === 2);

  // —— 托管到底：证明中断没有把这条链"耗死" ——
  e.building.auto = true;
  e.life.fatigue = 0;
  let guard = 0;
  while (e.building && guard++ < 30) {
    e.building.stageStartedAt = Date.now() - 24 * 3600 * 1000;
    world.tickConstruction([e]);
  }
  Math.random = realRandom;
  ok('续接后能把这处坑做到成坑（building 收尾清空）', e.building === null, `guard=${guard}`);
  ok('坑落进了自己的经验地图（私有、不跨人）',
    !!(e.marks && e.marks.confirmed && e.marks.confirmed.some(m => /陷坑/.test(m.name || ''))),
    (e.marks && e.marks.confirmed || []).map(m => m.name).join('、'));
  Math.random = realRandom;
}

// =====================================================================
console.log('\n[8] 两条出口：歇手可续，填平作废');
{
  const f = newPlayer('填平手', 'member');
  surveyBigPit(f);
  world.command(f.id, '停建陷阱');
  const rFill = world.command(f.id, '停建陷阱');
  ok('第二次「停建陷阱」＝填平作废', rFill.ok === true && f.building === null);
  ok('填平文案说清了后果（算废了 / 另择址）', /算废了/.test((rFill.lines || []).join('')));
  world.command(f.id, '踏勘挖坑地');
  ok('填平之后能另择址重新开工（没有死胡同）',
    f.building !== null && f.building.paused !== true);
  const rMine = world.command(f.id, '停建陷阱');  // 歇手
  ok('歇手状态下，别的活也进不来（仍占着一个工地）',
    rMine.ok === true && f.building !== null);
  const rOther = world.command(f.id, '看坡设阱');
  ok('歇手中再开别的设施 ⇒ 提示先把这处了结（不许跨设施续接）',
    rOther.ok === false && /填平|接着干/.test(rOther.error || ''), rOther.error || '');
}

console.log(`\nRESULT: ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
