// _verify_workshop_research.js —— 知识中心「研究台」玩法验证（W3）
// 沙箱：MUD_DATA_DIR 必须先于任何 server 模块 require
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-research-'));
process.env.MUD_DATA_DIR = sandbox;
process.env.RESEARCH_ALLOW_SHORT = '1'; // 测试环境放开短时长（1s 完成一桩），与线上默认钳制区分
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} });

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; } else { fail++; console.error('  ✗ FAIL: ' + msg + (extra == null ? '' : '  :: ' + extra)); }
}

const workshop = require('../workshop');

// ---- 0. 主题目录非空，三类齐全 ----
const topics = workshop.researchTopics();
ok(Array.isArray(topics) && topics.length >= 10, '研究主题目录非空（应 ≥10，实得 ' + topics.length + '）');
const cats = new Set(topics.map(t => t.category));
ok(cats.has('physics') && cats.has('species') && cats.has('landmark'), '主题覆盖物理/物种/地标三类');
for (const t of topics) {
  ok(t.id && t.title && t.cost && Object.keys(t.cost).length > 0 && t.durationMs > 0,
    `主题 ${t.id} 缺字段`);
}

// ---- 1. 未登录（无 player）→ 401 ----
let r = workshop.researchStart(null, { topicId: topics[0].id }, Date.now());
ok(!r.ok && r.status === 401, '未登录发起研究应 401', r.status);
r = workshop.researchActive(null, Date.now());
ok(!r.ok && r.status === 401, '未登录查 active 应 401');
r = workshop.researchDone(null);
ok(!r.ok && r.status === 401, '未登录查 done 应 401');

// ---- 2. 缺参数 → 400 ----
const playerA = { id: 'pA', name: '甲', materials: { wood: 5, fiber: 5, flint: 5, rope: 5, shell: 5 } };
r = workshop.researchStart(playerA, {}, Date.now());
ok(!r.ok && r.status === 400, '缺 topicId 应 400', r.error);
r = workshop.researchStart(playerA, { topicId: '不存在的主题' }, Date.now());
ok(!r.ok && r.status === 400, '非法 topicId 应 400', r.error);

// ---- 3. 资源不足 → 400 且不扣料 ----
const poorPlayer = { id: 'pPoor', name: '穷', materials: { wood: 0, fiber: 0 } };
const cheapTopic = topics.find(t => t.category === 'physics'); // cost wood+fiber
r = workshop.researchStart(poorPlayer, { topicId: cheapTopic.id, durationMs: 1000 }, Date.now());
ok(!r.ok && r.status === 400, '资源不足应 400', r.error);
ok(poorPlayer.materials.wood === 0 && poorPlayer.materials.fiber === 0, '资源不足时不得扣料');

// ---- 4. 正常发起 → active 含此条 → 进度 < 100% → 到时 collect → done 含此条 ----
const now0 = Date.now();
r = workshop.researchStart(playerA, { topicId: cheapTopic.id, durationMs: 1000 }, now0);
ok(r.ok, '正常发起研究应成功', r.error);
const rid = r.research.id;
ok(r.research.progress >= 0 && r.research.progress < 1, '刚发起时进度应 <100%', r.research.progress);
// 扣料核对
const cost = cheapTopic.cost;
ok(playerA.materials.wood === 5 - cost.wood && playerA.materials.fiber === 5 - cost.fiber, '发起后扣减对应材料');

let act = workshop.researchActive(playerA, now0);
ok(act.ok && act.items.some(x => x.id === rid), 'active 列表应包含刚发起的研究');

// 未到时间 collect → 400
r = workshop.researchCollect(playerA, rid, now0 + 500);
ok(!r.ok && r.status === 400, '未到时领取应 400', r.error);

// 到时 collect
r = workshop.researchCollect(playerA, rid, now0 + 1200);
ok(r.ok && !r.already, '到时领取应成功', r.error);
ok(r.research.collected === true, '领取后应标记 collected');
ok(r.research.report && Array.isArray(r.research.report.lines) && r.research.report.lines.length > 0, '领取应生成研究报告');

// active 应已不含、done 应含
act = workshop.researchActive(playerA, now0 + 1200);
ok(!act.items.some(x => x.id === rid), '领取后 active 应移除该条');
let done = workshop.researchDone(playerA);
ok(done.ok && done.items.some(x => x.id === rid), 'done 列表应包含已领取报告');

// ---- 5. 重复 collect 幂等 ----
r = workshop.researchCollect(playerA, rid, now0 + 2000);
ok(r.ok && r.already === true, '重复 collect 应幂等返回 already:true', JSON.stringify(r));
done = workshop.researchDone(playerA);
ok(done.items.filter(x => x.id === rid).length === 1, '重复 collect 不得在 done 里重复生成');

// ---- 6. 跨玩家访问他人研究 → 403 ----
const playerB = { id: 'pB', name: '乙', materials: { wood: 5, fiber: 5 } };
// B 自己发起一桩
const rB = workshop.researchStart(playerB, { topicId: cheapTopic.id, durationMs: 1000 }, now0);
ok(rB.ok, 'B 发起研究应成功');
// A 试图读 B 的研究详情
r = workshop.researchGet(playerA, rB.research.id, now0);
ok(!r.ok && r.status === 403, 'A 读 B 的研究详情应 403', r.status);
// A 试图领 B 的研究
r = workshop.researchCollect(playerA, rB.research.id, now0 + 2000);
ok(!r.ok && r.status === 403, 'A 领 B 的研究应 403', r.status);

// ---- 7. 持久化：重新 require 层（新对象）仍能读到（落盘文件存在）----
const storeFile = path.join(process.env.MUD_DATA_DIR, 'world', 'workshop-research.json');
ok(fs.existsSync(storeFile), '研究状态应落盘到 workshop-research.json');
const saved = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
ok(saved.players && saved.players.pA && Array.isArray(saved.players.pA.done), '落盘文件含 pA 的 done');

console.log(`workshop research: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
