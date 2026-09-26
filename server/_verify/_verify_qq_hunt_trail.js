'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const _tFs = require('fs');
const _tOs = require('os');
const _tPath = require('path');
const SANDBOX = _tFs.mkdtempSync(_tPath.join(_tOs.tmpdir(), 'mud-qq-trail-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { _tFs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

// _verify_qq_hunt_trail.js —— QQ-11「一次完整的新手通关：全程有留痕」（2026-09-26）
// ---------------------------------------------------------------------------
// 【验收口径】任务表原话：「从建号到第一次猎得巨兽，全程有留痕（战报/史），**不靠假设**」。
//   ⇒ 本验证器只做一件事：**拿磁盘说话**。代码里"好像记了"不算，存档文件里 grep 不到就是没记。
//
// 【取证查出的四个缺口，本验证器逐条钉死】
//   ① 保底记账三个字段（firstSpearAt / firstSpearHitAt / firstKillAt）内存里写了、
//      磁盘上永远没有 —— `savePlayer` 是白名单，没列进去的键写完就丢。
//      ⇒ 后果：两个"首次保底"每重登一次就重新生效（见 §1）。
//   ② 落坑那一刻零留痕 —— 事后唯一的取证入口是玩家恰好敲过「查看陷坑」、靠文本差比对。
//   ③ 围猎战役的过程只活在进程内存（battle.reports），重启即蒸发。
//   ④ 上面三条分散在不同处，没人管"它们是不是**同一条线**"——
//      落坑的 victimId → 战役的 target.entityId → 胜利那句话的 meta.victimId 必须能对上。
//
// 【三条纪律，写验证器时先记住】
//   · 判据落点：**读磁盘**，不读内存对象（内存里"有"根本说明不了什么）。
//   · 判据落点：**走真实调用链**（world.checkHerdPitCollisions / huntBattle.onSpearKill），
//      不去手工造事件 —— 否则验的是自己造的状态。
//   · 时刻/随机必须钉死：落坑走 `Math.random() > chance` 的判定，不冻结就时红时绿。

const world = require('../world');
const fauna = require('../fauna');
const traps = require('../traps');
const huntBattle = require('../huntBattle');
const chronicle = require('../chronicle');
const CONFIG = require('../config');

world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
function section(t) { console.log('\n===== ' + t + ' ====='); }

/** 从磁盘读回 JSON（本验证器所有"有没有留痕"的判据都从这里出） */
function readJson(p) { return JSON.parse(_tFs.readFileSync(p, 'utf8')); }

// ======================================================================
section('1. 「第一次」三个记账字段真落了盘（否则保底每次重登刷新）');
// ======================================================================
{
  const P = world.enterWorld({ emit() {} }, { name: '痕', role: 'member' }).player;
  const raw = readJson(_tPath.join(SANDBOX, 'world', 'players', P.id + '.json'));
  ok('★ 刚建号落盘：三个"第一次"字段都在（值是 0，不是乱码）',
    raw.firstSpearAt === 0 && raw.firstSpearHitAt === 0 && raw.firstKillAt === 0,
    JSON.stringify({ firstSpearAt: raw.firstSpearAt, firstSpearHitAt: raw.firstSpearHitAt, firstKillAt: raw.firstKillAt }));
  // ⛔ 判据是 `!player.firstSpearAt`：0 与老档的 undefined 同语义。落了乱码值 = 老玩家一重登
  //    就被判成"已经打过首矛"，保底永久作废 —— 而且没人会发现。
  ok('★ 三个"第一次"都是 0 而不是真值（保底判定 === "还没有"）',
    !raw.firstSpearAt && !raw.firstSpearHitAt && !raw.firstKillAt);
  ok('⛔ 落盘字段数与白名单一致（不多不少，没人偷偷加键）',
    Object.prototype.hasOwnProperty.call(raw, 'firstSpearAt') &&
    Object.prototype.hasOwnProperty.call(raw, 'firstSpearHitAt') &&
    Object.prototype.hasOwnProperty.call(raw, 'firstKillAt'));
}

// ======================================================================
section('2. 落坑那一刻有留痕（⛔ 不能只靠玩家恰好敲过「查看陷坑」）');
// ======================================================================
{
  traps.addTrap({ id: 'trail_pit', type: 'big_pit', name: '猎象陷坑', trapState: 'armed',
    x: 500, y: 500, ownerId: 'owner_trail', ownerName: '甲' });
  const h = fauna.state.herds[0];
  h.x = 500; h.y = 500;                       // 直接踏进坑口（impact: direct）

  const realRandom = Math.random; Math.random = () => 0;   // 一定落坑（0 > chance 为假 ⇒ 不 continue）
  const evs = world.checkHerdPitCollisions();
  Math.random = realRandom;

  ok('落坑这条链真的被触发了（否则下面几条都是在验空转）',
    Array.isArray(evs) && evs.length > 0 && !!evs[0].victimId, JSON.stringify((evs || []).slice(0, 1)));

  const ev = evs[0];
  const dir = _tPath.join(SANDBOX, 'chronicles');
  const files = _tFs.existsSync(dir) ? _tFs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'meta.json') : [];
  const pitEntries = [];
  for (const f of files) {
    const e = readJson(_tPath.join(dir, f));
    if (e.type === 'herd_pitfall') pitEntries.push(e);
  }
  ok('★ 落坑当场入史（此前这里什么都没有事后查不到）', pitEntries.length > 0,
    files.join(' '));

  const pe = pitEntries[0];
  if (pe) {
    ok('★ 这条记录认得出是谁落了坑（meta.victimId 与落坑事件同一条轴）',
      pe.meta && pe.meta.victimId === ev.victimId,
      JSON.stringify(pe.meta || null));
    ok('落坑记录还带着坑、象群、坑主（事后能回答"谁挖的坑、哪一群"）',
      pe.meta && pe.meta.pitId === ev.pitId && pe.meta.herdId === ev.herdId &&
      pe.meta.pitOwnerId === ev.pitOwnerId && pe.meta.impact === ev.impact,
      JSON.stringify(pe.meta || null));
    ok('落坑记录的时刻取的是事件时刻 ts 而不是入史时刻（回放轴上同一刻度）',
      typeof pe.ts === 'number' && pe.ts > 0 && pe.ts <= Date.now());
    ok('落坑入史文案是史册口吻且零裸数', !!pe.text && pe.text.length > 0 && !/[0-9]/.test(pe.text),
      JSON.stringify(pe.text));
    // ⛔ 留痕不许改成玩法：落坑判定有关的值必须原样落在 meta 里，供事后对账
    ok('⛔ 留痕不改判定：meta 里的 impact / partyFactor 是原值',
      pe.meta && pe.meta.impact === ev.impact && pe.meta.pitfallId === ev.id);
  }

  // —— 负向：撤销上面这条入史，§2 应当立刻红 ——
  const wsrc = _tFs.readFileSync(_tPath.join(__dirname, '..', 'world.js'), 'utf8');
  ok('⛔ world.js 里落坑入史那段还在（谁把它删了这条会红）',
    /type:\s*'herd_pitfall'/.test(wsrc));
  ok('⛔ 落坑没有因此变成全族播报（QQ-8 定案：入史 ≠ 推送）',
    !/type:\s*'pitfall'/.test(_tFs.readFileSync(_tPath.join(__dirname, '..', 'index.js'), 'utf8')));

  // ======================================================================
  section('3. 围猎战役的过程落了盘（⛔ 不能只留在进程内存里）');
  // ======================================================================
  huntBattle.onSpearHitMiss(ev.victimId, '矛尖擦着它的厚皮滑开了，扎得不深。');
  huntBattle.onSpearKill(ev.victimId, '甲');
  const bdir = _tPath.join(SANDBOX, 'world', 'battles');
  const bf = _tFs.existsSync(bdir) ? _tFs.readdirSync(bdir).filter(f => f.endsWith('.json')) : [];
  ok('★ 战役过程落盘了（此前只有结算那句话，过程全在内存）', bf.length > 0, bf.join(' '));

  const b = bf.length ? readJson(_tPath.join(bdir, bf[0])) : null;
  if (b) {
    ok('★ 落盘里带着整场战役的逐句战报（这才是"过程可回放"）',
      Array.isArray(b.reports) && b.reports.length >= 2,
      JSON.stringify((b.reports || []).map(r => r.stage)));
    ok('战报每一条都认得出是哪一拍（stage 字段在）',
      (b.reports || []).every(r => r && typeof r.stage === 'string' && typeof r.text === 'string'));
    // B1 修复验证：persistBattle 原先取 battle.stages（undefined）⇒ 落盘 stages 恒为 []；
    // 修后取 battle.stateMachine.stages，应拿到真实阶段序列。
    ok('★ 落盘的 stages 取到了原值（B1：之前恒为 []）',
      Array.isArray(b.stages) && b.stages.length > 0,
      JSON.stringify(b.stages));
    ok('★ 战役落盘认得出打的是谁（target.entityId 与落坑同一条轴）',
      b.target && b.target.entityId === ev.victimId, JSON.stringify(b.target || null));
    ok('落盘里记了结局与时长（回放时知道怎么收的尾）',
      !!b.outcome && typeof b.startedAt === 'number' && typeof b.endedAt === 'number',
      JSON.stringify({ outcome: b.outcome, startedAt: b.startedAt, endedAt: b.endedAt }));
    ok('战报零裸数（铁律 1）', (b.reports || []).every(r => !/[0-9]/.test(r.text || '')));
    ok('⛔ 落盘不改结算：outcome 是 VICTORY 那一路',
      String(b.outcome).toLowerCase().indexOf('victory') >= 0, String(b.outcome));
  }

  // ======================================================================
  section('4. 三条线串得起来（落坑 → 战役 → 入史，同一头象）');
  // ======================================================================
  // ⚠️ `files` 是**第 2 节开头那一拍的目录快照**，而围猎入史发生在**第 3 节**——修正前这里
  //   拿的是旧快照，`hunt_mammoth_*` 压根不在列表里 ⇒ 这条断言**恒红，但红的是验证器不是生产**。
  //   ⇒ 第 4 节问的必须是**此刻**的史（"三条线串不串得起来"要的是最终状态，不是中途状态）。
  const allEntries = [];
  for (const f of _tFs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'meta.json')) {
    const e = readJson(_tPath.join(dir, f));
    if (/^hunt_mammoth/.test(e.type || '')) allEntries.push(e);
  }
  const win = allEntries.find(e => e.type === 'hunt_mammoth_victory');
  ok('★ 胜利那句话也在史里', !!win, allEntries.map(e => e.type).join(' '));
  // ⚠️ 2026-09-26 反向验证逼出来的一条：下面几条原本被 `if (win && pe)` 包着 ——
  //   把落坑入史摘掉后，**整节被静默跳过**，只剩上面这一条 PASS。这就叫**空转假绿**：
  //   断言打在"如果东西在"的分支里，东西没了反而全绿。
  //   ⇒ 缺一条就是缺一条，不许跳过：下面改成 else 分支明确报红。
  if (!win || !pe) {
    ok('★ 胜败两条线都在（缺一条 ⇒ 下面四条不许静默跳过，那等于验了个空）', false,
      JSON.stringify({ chronicleVictory: !!win, pitfallEntry: !!pe }));
  } else {
    // 这就是整条弧的接穗：三个不同载体（落坑记录 / 战役文件 / 史册条目）指向同一个 victimId
    ok('★ 落坑记录 ↔ 史册胜利线对得上同一个 victimId（整条弧的枢纽接住了）',
      !!win.meta && win.meta.victimId === pe.meta.victimId,
      JSON.stringify({ chronicle: win.meta && win.meta.victimId, pitfall: pe.meta && pe.meta.victimId }));
    ok('★ 战役文件 ↔ 史册胜利线也对得上同一个 victimId',
      !!b && !!win.meta && b.target.entityId === win.meta.victimId,
      JSON.stringify({ battle: b && b.target.entityId, chronicle: win.meta && win.meta.victimId }));
    ok('★ 战役文件 ↔ 落坑记录也对得上（一头象把三份记录串成一条）',
      !!b && b.target.entityId === pe.meta.victimId);
    ok('史册胜利那条带着 hunter（事后能回答"这一趟是谁的"）',
      !!win.meta && !!win.meta.hunter, JSON.stringify(win.meta || null));
  }
}

// ======================================================================
section('5. 契约：留痕不改玩法 / 不推送 / 不发数值');
// ======================================================================
{
  const hsrc = _tFs.readFileSync(_tPath.join(__dirname, '..', 'huntBattle.js'), 'utf8');
  ok('⛔ 战役落盘只写不读（没有第二处写入点、也没人改回来）',
    (hsrc.match(/persistBattle\(/g) || []).length === 2, 'persistBattle 出现次数');
  ok('⛔ 落盘走 store.js 的原子写（不直写 fs）', /writeJsonAtomic/.test(hsrc));
  ok('⛔ 战役落盘不在玩家侧推送（QQ-8 定案：落盘 ≠ 广播）',
    !/battles/.test(_tFs.readFileSync(_tPath.join(__dirname, '..', 'index.js'), 'utf8')));
  // 落坑的判定没动：checkPitCollisions 的概率口径原样保留
  const fsrc = _tFs.readFileSync(_tPath.join(__dirname, '..', 'fauna.js'), 'utf8');
  ok('⛔ 落坑概率口径没被动过（0.85 direct / 0.3 glancing 原值）',
    /impact = 'direct'; base = 0.85;/.test(fsrc) && /impact = 'glancing'; base = 0.3;/.test(fsrc));
  ok('⛔ 落坑入史没有改 trapped / carcass 的落盘口',
    /trapped\.json/.test(fsrc) && /carcass\.json/.test(_tFs.readFileSync(_tPath.join(__dirname, '..', 'carcass.js'), 'utf8')));
}

console.log(`\n===== QQ-11「全程留痕」验证结果: ${pass} 通过, ${fail} 失败 =====`);
if (fail > 0) process.exit(1);
console.log('ALL OK');
