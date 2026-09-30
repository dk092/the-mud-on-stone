'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_survival_rations.js —— S6 §4.9 兜底生存能力边界：
//   "没有远足能力（没有肉干）则可能会饿死"。
//   落点：caretaker 的 hasRations 门（pickTarget 内部）——无肉干 → 只敢去 confirmed 且 ≤300px；
//   有肉干 → confirmed+suspected 且 ≤600px。够不着食物 + sustain 政策 ⇒ 真饿死
//   （饿死本身已由 _verify_hosting_policy.js 验证）。
//   pickTarget 非导出，故经由 caretaker.step 的真实路径观察（mode / targetId）。
const caretaker = require('../caretaker');
const life = require('../life');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

// 让角色"在洞里"（resting 模式），避免归洞移动干扰断言
caretaker.setShelters([{ x: 900, y: 900, width: 200, height: 200, halfBuilt: false, isPrimary: true }]);

function makeP(id, x, y) {
  const p = {
    id, name: id, role: 'scout', x, y,
    life: life.createLifeState({}),
    marks: { confirmed: [], suspected: [], path: [] },
    inventory: [], task: null, building: null, craft: null, caretaker: null,
    online: false, materials: { pebble: 0, flint: 0, wood: 0, rope: 0, bark: 0, fat: 0, sinew: 0 }
  };
  p.life.hunger = 30;   // < 35 触发觅食判定
  p.life.thirst = 100;
  return p;
}
function resAt(d, id, subtype) { return { id, subtype, x: 1000 + d, y: 1000, name: id, lifeCycle: { state: 'ripe' }, stock: 50 }; }
function markOf(r, type) { return { id: r.id, type, x: r.x, y: r.y }; }

// 跑 n 步，返回最终 caretaker 状态
function run(p, ctx, n) {
  caretaker.start(p);
  for (let i = 0; i < n; i++) caretaker.step(p, 5000, ctx);
  return p.caretaker;
}

// ===== 一、远足边界矩阵（经 caretaker.step 真实路径）=====
console.log('== 1. 远足边界：无肉干够不着 / 有肉干够得着（命门：选不到 ⇒ 会饿死）==');
{
  const near = resAt(250, 'near_food', 'berry');
  const far  = resAt(450, 'far_food', 'berry');
  const susp = resAt(450, 'susp_food', 'berry');

  // 无肉干 + 250px confirmed → 敢去
  {
    const p = makeP('u1', 1000, 1000);
    p.marks.confirmed = [markOf(near, 'food')];
    const c = run(p, { resources: [near, far, susp], drinkAt() {}, eatAt() {} }, 15);
    ok('无肉干：250px confirmed 食物 → 进入 seek', c.mode === 'seek' && c.targetId === 'near_food', 'mode=' + c.mode + ' tgt=' + c.targetId);
  }
  // 无肉干 + 450px confirmed → 够不着
  {
    const p = makeP('u2', 1000, 1000);
    p.marks.confirmed = [markOf(far, 'food')];
    const c = run(p, { resources: [near, far, susp], drinkAt() {}, eatAt() {} }, 15);
    ok('无肉干：450px 食物 → 不进入 seek（>300px 够不着）', c.mode !== 'seek', 'mode=' + c.mode);
  }
  // 无肉干 + suspected 450px → 够不着（传闻中的也不认）
  {
    const p = makeP('u3', 1000, 1000);
    p.marks.suspected = [markOf(susp, 'food')];
    const c = run(p, { resources: [near, far, susp], drinkAt() {}, eatAt() {} }, 15);
    ok('无肉干：传闻中的（suspected）450px → 不进入 seek', c.mode !== 'seek', 'mode=' + c.mode);
  }
  // 有肉干 + 450px confirmed → 够得着
  {
    const p = makeP('u4', 1000, 1000);
    p.inventory = [{ type: 'food', kind: 'dried_meat', portions: 2 }];
    p.marks.confirmed = [markOf(far, 'food')];
    const c = run(p, { resources: [near, far, susp], drinkAt() {}, eatAt() {} }, 15);
    ok('有肉干：450px confirmed 食物 → 进入 seek', c.mode === 'seek' && c.targetId === 'far_food', 'mode=' + c.mode + ' tgt=' + c.targetId);
  }
  // 有肉干 + suspected 450px → 也够得着
  {
    const p = makeP('u5', 1000, 1000);
    p.inventory = [{ type: 'food', kind: 'dried_meat', portions: 2 }];
    p.marks.suspected = [markOf(susp, 'food')];
    const c = run(p, { resources: [near, far, susp], drinkAt() {}, eatAt() {} }, 15);
    ok('有肉干：传闻中的（suspected）450px → 进入 seek', c.mode === 'seek' && c.targetId === 'susp_food', 'mode=' + c.mode + ' tgt=' + c.targetId);
  }
  // 水同理
  {
    const wNear = resAt(250, 'near_w', 'spring');
    const wFar = resAt(450, 'far_w', 'spring');
    const p = makeP('uw', 1000, 1000);
    p.marks.confirmed = [markOf(wFar, 'water')];
    p.life.thirst = 20;  // 触发口渴（THIRST_TRIGGER=35）
    const cN = run(p, { resources: [wNear, wFar], drinkAt() {}, eatAt() {} }, 15);
    ok('无肉干：450px 水源 → 不进入 seek', cN.mode !== 'seek', 'mode=' + cN.mode);
    p.inventory = [{ type: 'food', kind: 'dried_meat', portions: 2 }];
    const cR = run(p, { resources: [wNear, wFar], drinkAt() {}, eatAt() {} }, 15);
    ok('有肉干：450px 水源 → 进入 seek', cR.mode === 'seek' && cR.targetId === 'far_w', 'mode=' + cR.mode + ' tgt=' + cR.targetId);
  }
  // ★ 命门：无肉干且只有远处/传闻食物 → 选不到 ⇒ sustain 下会饿死
  {
    const p = makeP('uk', 1000, 1000);
    p.marks.suspected = [markOf(susp, 'food')];
    const c = run(p, { resources: [near, far, susp], drinkAt() {}, eatAt() {} }, 15);
    ok('★命门：无肉干且只有远处/传闻食物 → 够不着（sustain 下会饿死）', c.mode !== 'seek');
  }
}

// ===== 二、端到端：有肉干真的向远处食物移动 =====
console.log('== 2. 端到端：有肉干向远处食物移动；无肉干原地不动 ==');
{
  // 洞是 x∈[900,1100] y∈[900,1100]，角色起点 (1000,1000) **在洞里**
  // 洞内 mode=resting → 每步触发 CHECK_INTERVAL_MS=60000ms（但 run 用 dt=5000ms，所以要 12 步才能触发一次决策！）
  // 然后 pickTarget 选到 far 目标 → 切 seek → moveToward
  const farNo = { id: 'fn', subtype: 'berry', x: 1500, y: 1000, name: 'fn', lifeCycle: { state: 'ripe' }, stock: 50 }; // 距洞 400px
  // 无肉干：400px > 300 够不着 → resting 里决策找不到 → warning → 继续 resting，x 不变
  const p = makeP('u6', 1000, 1000);
  p.marks.confirmed = [markOf(farNo, 'food')];
  p.life.hunger = 20;
  const x0 = p.x;
  run(p, { resources: [farNo], drinkAt() {}, eatAt() {} }, 30); // 30 步够覆盖一次决策（每 12 步一次）+ 后续
  ok('无肉干 + 400px 远处食物：够不着 → 继续 resting，x 不变', p.x === x0, `x0=${x0} x=${p.x} mode=${p.caretaker && p.caretaker.mode}`);

  // 有肉干：400px ≤ 600 够得着 → 决策后切 seek → moveToward → x 改变
  const p2 = makeP('u7', 1000, 1000);
  p2.inventory = [{ type: 'food', kind: 'dried_meat', portions: 2 }];
  p2.marks.confirmed = [markOf(farNo, 'food')];
  p2.life.hunger = 20;
  const x1 = p2.x;
  run(p2, { resources: [farNo], drinkAt() {}, eatAt() {} }, 30);
  ok('有肉干 + 400px 远处食物：进入 seek 并向食物移动', p2.x !== x1, `x0=${x1} x=${p2.x} mode=${p2.caretaker && p2.caretaker.mode}`);
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL OK' : 'FAIL'} (pass=${pass} fail=${fail})`);
if (fail > 0) process.exitCode = 1;
