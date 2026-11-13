'use strict';
// demoCast.js —— 演示族人：把新手任务整条流程"摊开"在洞里，让玩家一进主洞就看得见有人在过这些日子
// ============================================================================
// 【用户定案（2026-11-13）】
//   "继续安排几个虚拟人物，有一个或者两个在某一流程，然后另外一个在另一个流程。
//    有的人跟着听课，有的人在做实验，有的人已经初步学会，这些人消耗的东西走虚拟的量，
//    不走正常世界用量，只为演示功能，要把整个流程新手任务都演示一遍，
//    都有人在处于两个状态或三个状态。"
//
// 【这四个人是干什么的】
//   他们不是"更强的虚拟族人"，是**一排活的状态标本**：玩家 `观察` 或走进主洞时，
//   能看见"有人在听课""有人正跟着学手艺""有人已经做成过一次""有人整套都学全了"。
//   于是新手不必靠 NPC 台词解释"这游戏有这些阶段"—— 洞里就摆着四个阶段。
//
//   | 名字 | 引导走到第几步 | 另外两个状态 |
//   |------|----------------|--------------|
//   | 石   | 前四步（观察/踏勘/追踪/瞭望） | 课时内跟着长者听课；散课守在火塘边等开讲 |
//   | 炎   | 前六步（…到看清自己的饥渴） | 跟着禾学皮囊：已看过一遍，正自己动手试做 |
//   | 禾   | 前十步（…到学会皮囊）       | 皮囊做成过一次（"初步学会"）；正手把手教炎 |
//   | 溪   | 十二步全走完                | 皮囊熟练、燧石片会做；在洞口晾皮 |
//   ⇒ 十二步里每一步，都至少有一个族人"已经走过"；四种阶段（听课 / 试做 / 初步学会 / 学全）
//     在主洞里同时可见。
//
// 【⚠️ 消耗走虚拟的量（这是用户明确要的一条）】
//   ① `life.metabolismMul = 0.02`：饿渴几乎不动（真实世界里"他们有自己的口粮"，不跟玩家抢）。
//   ② 掉到线下就**从自家虚拟储备补满**：`hunger/thirst → 88`。
//      ⛔ 绝不调 `harvest / fishAt / searchBush`——那三个会扣世界资源库存。
//      演示角色**一件世界物资都不吃**，所以他们出现/消失不影响任何真人玩家的采集账本。
//   ③ 疲劳封顶 30：不演出"累垮"，也不会把课堂/教学会话撞断（`teacherFatigueBreak` 那条线他们够不着）。
//
// 【⚠️ 他们身上写进去的状态，必须是**真实字段**】
//   引导进度 → `tutorial.completeStepById`（与「听课」同一条路）
//   工艺"做成过" → `learn.markMade`（**唯一写入点**，绝不直接改 `craftState`）
//   工艺"被教过" → `skills.setCraftTaught`
//   技能 → `skills.grantSkill`
//   ⇒ 这样玩家 `观察` 他们时读到的东西是**世界真的知道**的，不是贴上去的一句话。
//
// 【⚠️ 会话（teaching / learning）不落盘（learn.js 的设计）】
//   ⇒ 每次 tick 检查一遍、缺了就补回来。重启后照样成立，不靠存档。
// ============================================================================

const life = require('./life');
const learn = require('./learn');
const tutorial = require('./tutorial');
const skills = require('./skills');
const persist = require('./store');        // 全项目唯一落盘入口
const fs = require('fs');
const path = require('path');
const { dataRoot } = require('./_dataRoot');

const RECORD = () => path.join(dataRoot(), 'world', 'demo-cast.json');

const METABOLISM_MUL = 0.02;   // 虚拟口粮：饿渴几乎不动
const REFILL_BELOW = 40;       // 掉到这条线就去拿自家口粮
const REFILL_TO = 88;          // 补到这份上
const FATIGUE_CAP = 30;        // 不演出"累垮"
const PIN_PX = 3;              // 偏离站位超过这么多就走回去

/**
 * 名单本体。`at` 是相对**主洞中心（火塘）**的偏移（px，1px=5m）。
 * 四个人都落在主洞矩形内（`inCave` 为真）且彼此 ≤ 40px（`learn.sameSpotPx`），
 * 所以"禾教炎"这场会话在洞里是成立的。
 */
const CAST = [
  {
    key: 'shi', name: '石', gender: 'female', avatar: 'walker',
    at: { x: -14, y: 6 },
    steps: 4,                       // 观察 / 踏勘 / 追踪 / 瞭望
    persona: 'attend',              // 跟着长者听课
    note: '火塘边最靠里那个'
  },
  {
    key: 'yan', name: '炎', gender: 'male', avatar: 'walker',
    at: { x: 16, y: 4 },
    steps: 6,                       // …到"看清自己的饥渴"
    persona: 'learn',               // 跟着禾学皮囊（已看过，正试做）
    learnsFrom: 'he', craftKey: 'water_skin',
    note: '手上还沾着皮绳的油'
  },
  {
    key: 'he', name: '禾', gender: 'female', avatar: 'walker',
    at: { x: 6, y: 16 },
    steps: 10,                      // …到"学会皮囊"
    persona: 'teach',               // 教炎
    teachesTo: 'yan', craftKey: 'water_skin',
    made: { water_skin: 1 },        // 亲手做成过一次 → 初步学会（也是施教者门槛）
    note: '皮囊就摆在脚边'
  },
  {
    key: 'xi', name: '溪', gender: 'male', avatar: 'walker',
    at: { x: 0, y: 52 },            // 靠洞口（里世界一角，晾东西）
    steps: 12,                      // 十二步全走完
    persona: 'done',
    made: { water_skin: 2, stone_flake: 1 },   // 皮囊熟练 / 燧石片会做
    note: '在洞口把皮囊摊开晾着'
  }
];

let W = null;
const S = { ready: false, errors: [], calls: 0 };
let _ids = null;   // 认领条的内存副本（每 tick 都要按 key 找人，不必每拍读一次盘）

function attach(world) { W = world; return true; }

function dummySocket(key) {
  return {
    id: 'demo:' + key, connected: true,
    data: {}, emit() {}, on() {}, join() {}, leave() {}, to() { return this; }
  };
}

// ============================================================================
// 一、建档 / 认领
// ============================================================================
/**
 * 读认领条，返回 **`{key: playerId}` 的平表**。
 *
 * ⚠️ 这里踩过一次：曾把整个记录对象（`{ids:{…}, at}`）当成 `ids` 又写回去，
 *   文件变成 `{ids:{ids:{…}, at}, at}`；重启后读出来是嵌套结构、`ids['shi']` 取不到，
 *   于是**再建一批同名角色**（世界里冒出一排 `石_2 / 炎_2 / 禾_2 / 溪_2`）。
 *   所以：读出来先拆一层，写的时候**只写平表**。
 */
function readRecordFile() {
  try {
    const f = RECORD();
    if (!fs.existsSync(f)) return {};
    const rec = persist.readJson(f, '[demoCast] 认领条');
    if (!rec) return {};
    const flat = (rec.ids && rec.ids.ids) ? rec.ids.ids : rec.ids;   // 兼容一次事故留下的嵌套形状
    if (!flat || typeof flat !== 'object') return {};
    const out = {};
    for (const k of Object.keys(flat)) {
      if (typeof flat[k] === 'string' && flat[k]) out[k] = flat[k];
    }
    return out;
  } catch { return {}; }
}

function readRecord() {
  if (!_ids) _ids = readRecordFile();
  return _ids;
}

function writeRecord(ids) {
  _ids = ids;
  try {
    fs.mkdirSync(path.dirname(RECORD()), { recursive: true });
    persist.writeJsonAtomic(RECORD(), { ids, at: Date.now() }, '[demoCast] 认领条');
  } catch (e) { S.errors.push('record: ' + e.message); }
}

function centerOf() {
  const sh = W && W.getShelter && W.getShelter();
  if (!sh) return null;
  return { x: sh.x + sh.width / 2, y: sh.y + sh.height / 2 };
}

function standOf(c, center) { return { x: center.x + c.at.x, y: center.y + c.at.y }; }

/** 给这个人按上"演示标本"的全套真实状态（幂等，重复调用不重复记账） */
function kit(p, c) {
  if (!p) return p;
  p.virtual = true;
  p.demo = Object.assign({}, p.demo || {}, { key: c.key, label: p.demo && p.demo.label || '', note: c.note });
  // —— ① 引导进度：走真实入口，一步不多一步不少 ——
  if (!p.tutorial) p.tutorial = tutorial.initTutorial();
  const done = new Set(p.tutorial.completedSteps || []);
  for (let i = 0; i < c.steps && i < tutorial.TUTORIAL_STEPS.length; i++) {
    const st = tutorial.TUTORIAL_STEPS[i];
    if (done.has(st.id)) continue;
    const r = tutorial.completeStepById(p.tutorial, st.id, 'demo');
    done.add(st.id);
    // 这一步声明的授予（技能 / 被教过的工艺）——与「听课」同一条落法
    const g = tutorial.grantForStep(st.id);
    if (!g) continue;
    if (g.type === 'skill' && g.key && skills.SKILLS[g.key]) {
      if (!skills.hasSkill(p, g.key)) skills.grantSkill(p, g.key, skills.SYSTEM_TEACHER);
    } else if (g.type === 'craft' && g.key) {
      try { skills.setCraftTaught(p, g.key, skills.SYSTEM_TEACHER); } catch {}
    }
  }
  // —— ② "亲手做成过几次"：唯一写入点是 learn.markMade ——
  for (const [key, n] of Object.entries(c.made || {})) {
    const have = learn.madeCountOf(p, key);
    for (let i = have; i < n; i++) learn.markMade(p, key, Date.now(), skills.SYSTEM_TEACHER);
  }
  // —— ③ 虚拟口粮（饿渴几乎不动） ——
  if (p.life) {
    p.life.metabolismMul = METABOLISM_MUL;
    p.life.lastTick = Date.now();
    if (typeof p.life.hunger !== 'number' || p.life.hunger < REFILL_TO) p.life.hunger = REFILL_TO;
    if (typeof p.life.thirst !== 'number' || p.life.thirst < REFILL_TO) p.life.thirst = REFILL_TO;
    if (typeof p.life.fatigue !== 'number' || p.life.fatigue > FATIGUE_CAP) p.life.fatigue = FATIGUE_CAP;
  }
  p.inventory = p.inventory || [];
  p.marks = p.marks || { confirmed: [], suspected: [], path: [], seenSpecies: [] };
  return p;
}

/** 建一位（世界里有就只补设定）；返回角色对象 */
function ensureMember(c) {
  if (!W) return null;
  const center = centerOf();
  if (!center) return null;
  const ids = readRecord();
  let p = null;
  // ① 按认领条找（enterWorld 生成的 id 是随机的，不能按常量找）
  if (ids[c.key]) {
    const q = W.state.players.get(ids[c.key]);
    if (q && !(q.life && q.life.dead)) p = q;
  }
  // ② 兜底：世界里已有同 key 的演示角色（认领条丢了）
  if (!p) {
    for (const q of W.state.players.values()) {
      if (q.virtual && q.demo && q.demo.key === c.key && !(q.life && q.life.dead)) { p = q; break; }
    }
  }
  // ②b 再兜一层：按"virtual + 同名"认（`demo` 字段也丢的老档也能认回来）
  //    ⚠️ 没有这一层，认领条一坏就会建出 `石_2` 这样的重名角色（已经真发生过一次）。
  if (!p) {
    for (const q of W.state.players.values()) {
      if (q.virtual && q.name === c.name && !(q.life && q.life.dead)) { p = q; break; }
    }
  }
  if (!p) {
    const r = W.enterWorld(dummySocket(c.key), {
      playerId: 'p_demo_' + c.key, avatar: c.avatar, gender: c.gender, name: c.name, silent: true
    });
    if (!r || !r.ok) { S.errors.push('enter:' + c.key + ': ' + JSON.stringify((r && r.error) || r)); return null; }
    p = W.state.players.get((r.player && r.player.id) || ('p_demo_' + c.key));
    if (!p) { S.errors.push('enter:' + c.key + ': 未落进世界态'); return null; }
  }
  if (p.id !== ids[c.key]) { ids[c.key] = p.id; writeRecord(ids); }
  kit(p, c);
  // 站到火塘边（建档后世界给的是随机出生点，挪回来）
  const pos = standOf(c, center);
  p.x = pos.x; p.y = pos.y;
  p.facing = '向火';
  p.online = true;
  return p;
}

function ensureSpawned() {
  if (!W) return [];
  const out = [];
  for (const c of CAST) {
    const p = ensureMember(c);
    if (p) out.push(p);
  }
  S.ready = out.length === CAST.length;
  try { if (W.flushOnlinePlayers) W.flushOnlinePlayers(); } catch {}
  return out;
}

// ============================================================================
// 二、每 tick：钉位 / 维持会话 / 虚拟口粮 / 演示标签
// ============================================================================
/** 这一位此刻该被人看见的"他在干什么"（一句，不带数字） */
function labelOf(c, p, now) {
  if (c.persona === 'attend') {
    let elderSchool = null;
    try { elderSchool = W && W.elderSchool; } catch {}
    if (elderSchool && W.elder) {
      const l = elderSchool.lessonAt(now);
      if (l) {
        const teacher = W.elder.NAME || '族长';
        return `就着火塘边的浮土，跟着${teacher}听「${elderSchool.stepTitle(l.step)}」`;
      }
      const nx = elderSchool.nextLesson(now);
      if (nx) return `守着火塘边等开讲——下一节要等${nx.slot.word}`;
    }
    return '守在火塘边，等人开讲';
  }
  if (c.persona === 'learn') {
    const tName = nameOf(c.learnsFrom) || '禾';
    const short = craftLabel(c.craftKey);
    return `跟着${tName}学${short}——看过一遍，正自己动手`;
  }
  if (c.persona === 'teach') {
    const who = nameOf(c.teachesTo) || '炎';
    return `手上做着${craftLabel(c.craftKey)}的示范，教${who}看门道`;
  }
  return '把晾干的皮囊一张张翻过面来';
}

function nameOf(key) {
  const c = CAST.find(x => x.key === key);
  if (!c || !W) return null;
  const ids = readRecord();
  const p = ids[c.key] ? W.state.players.get(ids[c.key]) : null;
  return (p && p.name) || c.name;
}

function craftLabel(key) {
  try {
    const cfgs = (W && W.CRAFTS) || {};
    return (cfgs[key] && cfgs[key].label) || '皮囊';
  } catch { return '皮囊'; }
}

/** 会话维护：teaching / learning 不落盘 ⇒ 每次 tick 补回来（缺了就补，多了不重复） */
function maintainSession(c, p) {
  if (c.persona === 'teach' && c.craftKey) {
    const lid = idOf(c.teachesTo);
    const learner = lid && W.state.players.get(lid);
    if (learner && learner.online) {
      const t = p.teaching;
      if (!t || t.craftKey !== c.craftKey || !Array.isArray(t.learnerIds) || t.learnerIds.indexOf(lid) < 0) {
        p.teaching = { craftKey: c.craftKey, learnerIds: [lid], startedAt: Date.now(), fireAtStart: false };
      }
    }
  }
  if (c.persona === 'learn' && c.craftKey && c.learnsFrom) {
    const tid = idOf(c.learnsFrom);
    const teacher = tid && W.state.players.get(tid);
    if (teacher && teacher.online) {
      const l = p.learning;
      if (!l || l.teacherId !== tid || l.craftKey !== c.craftKey) {
        p.learning = { teacherId: tid, craftKey: c.craftKey, observed: true, startedAt: Date.now() };
      }
    }
  }
}

function idOf(key) {
  const ids = readRecord();
  return ids[key] || null;
}

function tick(dtMs, nowOverride) {
  if (!W) return;
  const center = centerOf();
  if (!center) return;
  S.calls = (S.calls || 0) + 1;
  // `nowOverride` 只给验证器用（与项目"时间可注入"的口径一致）；线上永远走真实钟点。
  const now = (typeof nowOverride === 'number') ? nowOverride : Date.now();
  for (const c of CAST) {
    const p = ensureMember(c);
    if (!p || !p.life || p.life.dead) continue;
    // 钉位（他们守着火塘边不动；偏离就走回去 —— 不走位就没有"标本"的样子）
    const pos = standOf(c, center);
    if (Math.abs(p.x - pos.x) > PIN_PX || Math.abs(p.y - pos.y) > PIN_PX) { p.x = pos.x; p.y = pos.y; }
    if (!p.online) p.online = true;
    p.life.inShelter = true;
    p.life.lastTick = now;                 // 不补算"离线那段"的代谢
    p.life.metabolismMul = METABOLISM_MUL;
    // 虚拟口粮（⛔ 不碰世界资源库存）
    if ((p.life.hunger | 0) < REFILL_BELOW) p.life.hunger = REFILL_TO;
    if ((p.life.thirst | 0) < REFILL_BELOW) p.life.thirst = REFILL_TO;
    if ((p.life.fatigue | 0) > FATIGUE_CAP) p.life.fatigue = FATIGUE_CAP;
    maintainSession(c, p);
    const label = labelOf(c, p, now);
    if (!p.demo || p.demo.label !== label) {
      p.demo = Object.assign({}, p.demo || {}, { key: c.key, label, note: c.note });
    }
  }
}

// ============================================================================
// 三、对外
// ============================================================================
/** 一个演示角色"此刻在干什么"（供 `观察` 里的在场族人那一行） */
function describe(p) {
  if (!p || !p.demo) return null;
  return (p.demo && p.demo.label) || null;
}

function status() {
  return {
    ready: S.ready,
    cast: CAST.map(c => {
      const ids = readRecord();
      const p = ids[c.key] && W ? W.state.players.get(ids[c.key]) : null;
      return {
        key: c.key, name: c.name, spawned: !!p, online: !!(p && p.online),
        steps: p && p.tutorial ? (p.tutorial.completedSteps || []).length : 0,
        label: (p && p.demo && p.demo.label) || null,
        life: p ? { hunger: Math.round(p.life.hunger), thirst: Math.round(p.life.thirst), fatigue: Math.round(p.life.fatigue || 0) } : null
      };
    }),
    errors: S.errors.slice(-5)
  };
}

module.exports = { CAST, attach, ensureSpawned, tick, describe, status, kit, METABOLISM_MUL };
