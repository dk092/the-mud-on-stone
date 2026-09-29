// _verify_g2_fauna_persist.js — G2 运行时兽群持久化（docs/12 §四）
// 场景：① generated 兽群 save→模拟重启→restore 回 state；② 物种 K 已满 → 超 K 存档群丢弃；
//       ③ 坐标失效（出地图）→ 丢弃；④ 旧档无 generated 字段 → 行为与现状一致（只合并预置群）。
'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require world/fauna 之前）——
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-g2-'));
const fauna = require('../fauna');
const { dataRoot } = require('../_dataRoot');
const FAUNA_FILE = path.join(dataRoot(), 'world', 'fauna.json');

let passed = 0, failed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

console.log('== 0 环境 ==');
fauna.init();
const presetCount = fauna.state.herds.filter(h => !h.generated).length;
ok('地图预置兽群已加载', presetCount > 0, 'preset=' + presetCount);
ok('存档文件路径在沙箱内', FAUNA_FILE.includes('mud-verify-g2-'));

// 模拟重启：fauna.init() = loadFromMap（重置 state.herds 为预置群）→ restore（读存档恢复 generated 群）
// 注：fauna 未导出 restore，init() 内部链路即"重启"语义

console.log('== 1 持久化还原（生成→落盘→重启→恢复）==');
// 注：地图预置群已含 11 种（F9 注入）；antelope 预置 12 < K16，余量 4 头 → 可生成 2 群 count=2
const h1 = fauna.spawnHerd('antelope', { count: 2 });
const h2 = fauna.spawnHerd('antelope', { count: 2 });
ok('spawnHerd 生成 2 群 antelope', !!h1 && !!h2, JSON.stringify([h1 && h1.id, h2 && h2.id]));
const genIds = [h1.id, h2.id];
fauna.save();
const onDisk = JSON.parse(fs.readFileSync(FAUNA_FILE, 'utf8'));
ok('save 落盘含 generated 群', (onDisk.herds || []).filter(h => h.generated).length >= 2, 'disk gen=' + (onDisk.herds || []).filter(h => h.generated).length);
fauna.init(); // 模拟重启：loadFromMap 重置预置群 + restore 读存档
const back = fauna.state.herds.filter(h => h.generated && h.kind === 'antelope');
ok('restore 恢复 generated 群回 state', back.length >= 2, 'restored=' + back.length);
ok('恢复群 id 保留（世界记忆）', genIds.every(id => back.some(h => h.id === id)), JSON.stringify(back.map(b => b.id)));
const rb = back[0];
ok('恢复群坐标按存档还原（不二次随机）', Math.round(rb.x) === Math.round(h1.x) && Math.round(rb.y) === Math.round(h1.y), rb.x + ',' + rb.y + ' vs ' + h1.x + ',' + h1.y);
ok('恢复群瞬态字段重置', rb.mode === 'grazing' && typeof rb.nextMoveAt === 'number' && rb.updatedAt > 0, 'mode=' + rb.mode);
ok('恢复群生命周期字段保留', rb.count === 2 && rb.ages && typeof rb.ages === 'object' && rb.capacity > 0, 'count=' + rb.count);
ok('恢复群无归属冲突（generated 标记保留）', back.every(b => b.generated === true));

console.log('== 2 物种 K 已满 → 超 K 存档群丢弃 ==');
// 构造存档：fakeA 先推（count=100，坐标用 h1 合法点）；fakeB 同物种后推（count=2，坐标 h2 合法点）
// 预置 antelope 12 + fakeA 100 = 112 ≥ effectiveCapacity（恒 < 100 即丢弃）→ fakeB 卡在 K 校验被丢弃
const fakeA = { id: 'herd_gen_antelope_k0', kind: 'antelope', generated: true, x: h1.x, y: h1.y, count: 100 };
const fakeB = { id: 'herd_gen_antelope_k1', kind: 'antelope', generated: true, x: h2.x, y: h2.y, count: 2 };
fs.writeFileSync(FAUNA_FILE, JSON.stringify({ savedAt: Date.now(), herds: [fakeA, fakeB], global: {} }));
fauna.init();
const genAfterK = fauna.state.herds.filter(h => h.generated && h.kind === 'antelope');
ok('K 满：只推入第一群（cur<K）', genAfterK.length === 1 && genAfterK[0].id === fakeA.id, JSON.stringify(genAfterK.map(g => g.id)));
ok('K 满：第二群（cur≥K）被丢弃', !fauna.state.herds.some(h => h.id === fakeB.id));

console.log('== 3 坐标失效（出地图）→ 丢弃 ==');
fs.writeFileSync(FAUNA_FILE, JSON.stringify({ savedAt: Date.now(), herds: [{ id: 'herd_gen_out', kind: 'antelope', generated: true, x: 99999, y: 300, count: 2 }], global: {} }));
fauna.init();
ok('坐标失效群被丢弃', !fauna.state.herds.some(h => h.id === 'herd_gen_out'));
ok('坐标失效不污染预置群', fauna.state.herds.filter(h => !h.generated).length === presetCount);

console.log('== 4 旧档兼容（无 generated 字段）==');
fs.writeFileSync(FAUNA_FILE, JSON.stringify({ savedAt: Date.now(), herds: [{ id: 'herd_gen_legacy', kind: 'antelope', x: h1.x, y: h1.y, count: 2 }], global: {} }));
fauna.init();
ok('旧档不推入任何 generated 群', !fauna.state.herds.some(h => h.id === 'herd_gen_legacy'));
ok('旧档下预置群仍保留', fauna.state.herds.filter(h => !h.generated).length === presetCount);
ok('旧档下无新增兽群（行为与现状一致）', fauna.state.herds.filter(h => h.generated).length === 0);

console.log('G2 兽群持久化验证：' + passed + ' passed, ' + failed + ' failed');
process.exit(failed > 0 ? 1 : 0);
