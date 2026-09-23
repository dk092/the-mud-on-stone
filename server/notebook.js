// notebook.js - 玩家层 · 记事簿
// ============================================================================
// 【定位】三层模型的**最外层**（设计源：`玩家记事簿·托管分层·恶名记录-设计评审-2026-09-23.md`
//   §三 / §四；定案摘要见 `.workbuddy/memory/DESIGN-DECISIONS.md`）。
//
//   角色层（会死，`marks`/知识随死清空）
//   → 身份层（`identities.js`：token 跨角色存活，**被游戏规则读取**）
//   → **玩家层（本模块）**：记事簿，token 跨角色存活，★**机器永不读取它**
//
// ---------------------------------------------------------------------------
// ★ 唯一的不变量（已写进 `AGENTS.md`）：
//
//     **玩家层的文本，游戏逻辑永不读取。**
//
//   允许的调用方**只有**三类：
//     ① 记事簿自己的 read / write / delete（`list` / `add` / `removeAt` / `clear`）；
//     ② "这一段要不要显示出来"的**可见性门禁**（`canAccess`，只看身份与在线态，不读文本）；
//     ③ 回归简报上那句"你走之前留下过一段话"的**存在性**判断（`hasAny`，只回布尔）。
//
//   ⛔ **任何 `if`、任何 `.some()`、任何计算都不许碰 `list()` 返回的文本。**
//      写「我在西北被坑了」是合法的；一旦有人写出
//      `if (notebook.list(t).some(l => /陷阱/.test(l.text))) player.alert += 1`
//      —— 那就同时破掉铁律 4（知识私有）与本条不变量，**必须当 P0 事故处理**。
//      这条不是洁癖：承认"玩家有记忆"与"角色无知识继承"能同时成立，全靠这道墙。
// ---------------------------------------------------------------------------
// 【为什么不算违铁律 4】红线原话是「文本可传，能力不可传」。
//   文本**一直**可传（截图发微信、在 `说` 里转述，我们从来没能力阻止）；
//   能力**传不过去**（薄子里写一万遍"我会做陷阱"，`learn.madeCount` 还是 0）。
//   ⇒ 记事簿不是继承通道，是"承认既成事实、并给它一个体面的位置"。
//
// 【可见性】仅当"此刻没有**玩家正在操控的在线活角色**"时可读可写（`canAccess`）。
//   这不是惩罚，是**合法性来源**：角色不在场时，玩家看到的任何东西都污染不了角色的认知。
//   UX 上没有额外摩擦——角色转入托管后，**同一个页面**上的薄子就解锁了（不必关页面）。
//
// 【存哪】独立文件 `.data/world/notebooks.json`（**刻意不塞进 identities.json**）：
//   身份层被 `judgeDeath` / `rebirthStatus` 读，而本层机器永不读 ⇒ 物理隔离最省心。
//   结构 { savedAt, books: { [token]: { lines:[{text,at}], updatedAt } } }
//
// 【边界】不产生任何世界影响（不占物资、不计工时、不出现在 `观察` 里）；
//   只本人可见 ⇒ 不是留言板 / 邮件 / noteboard，不碰铁律 5（无组队面板）。
// ============================================================================

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const { dataRoot } = require('./_dataRoot');

const WORLD_DIR = path.join(dataRoot(), 'world');
const FILE = path.join(WORLD_DIR, 'notebooks.json');

// 单笔上限与总笔数上限。**不是**玩法摩擦（§1.7 不适用：薄子是 OOC 工具，不参与游戏难度），
// 纯粹是存储卫生：防止一条几万字的记录或无限追加把 JSON 档撑坏。
// ⚠️ 这两个数字**不许出现在玩家文案里**（铁律 1 + `_verify_digit_leak`）——超限的提示语不带数。
const MAX_LINES = 200;
const MAX_LEN = 100;

// 指令名（**刻意不登记进 `world.HELP_MENU`**）：
//   契约防线第 ④ 层会遍历 HELP_MENU 并逐条丢给 `world.command()`，断言"菜单写了必须真接线"。
//   而本模块的指令**有意不经过 world.command**（它属于玩家层，世界层不认识它）
//   ⇒ 写进 HELP_MENU 会立刻触发 FAIL。薄子的可用性由客户端面板自述（见 `notebook-ui`）。
//   这条由 `_verify_notebook.js` 钉住：**不许把这些指令塞进 HELP_MENU**。
const CMDS = ['记事簿', '簿子', '记', '划掉', '擦掉'];

// ---------------------------------------------------------------------------
// 文案（全部不含阿拉伯数字；改措辞前先过 `_verify_digit_leak`）
// ---------------------------------------------------------------------------
const T = {
  online: '他还醒着——薄子先收起来。等他歇下，再看你自己记下的东西。',
  onlineWrite: '他还醒着。这时候写下的字，会混进他脑子里——等他歇下再说。',
  empty: '薄子还是空的。趁他不在，记者一笔：明天要带什么、哪处有坑、谁拿走了什么。',
  emptyWord: '空',
  hint: '你自己记的。',
  // 回归简报末尾附的一句（报告 §4.4 曝光点）。**只是提醒"有"，不是内容**——
  // 简报拿到的只有 `hasAny()` 的布尔值。
  briefHint: '你走之前留下过一段话——薄子就在那儿。',
  legend: '记 <一行> 添一笔 · 划掉 <序号> 去掉一笔 · 擦掉 清空',
  added: '记下了。',
  tooLong: '这一笔太长了——薄子只记得住一句话，写得短些。',
  full: '薄子写满了，先划掉几笔。',
  removed: '划掉了。',
  noSuch: '薄子上没有这一笔。',
  confirmClear: '擦掉就一笔不剩了。真想清空，再发一次「擦掉 确定」。',
  cleared: '薄子擦干净了。',
  usage: '薄子只认这几样：记事簿（看） · 记 <一行>（添） · 划掉 <序号>（去） · 擦掉（清空）。',
  noToken: '先认领一个身份，薄子才有主。'
};

// 内存：token -> { lines:[{text,at}], updatedAt }
let books = {};

function ensureDir() { fs.mkdirSync(WORLD_DIR, { recursive: true }); }

/** 从 notebooks.json 载入；文件不存在即空层（首启正常） */
function load() {
  books = {};
  if (!fs.existsSync(FILE)) return;
  try {
    const data = persist.readJson(FILE, '[notebook] 玩家层');
    if (data && typeof data === 'object' && data.books) books = data.books;
  } catch (e) {
    console.error('[notebook] 玩家层加载失败：', e.message);
  }
}

/** 落盘（写失败不影响游戏，仅日志） */
function save() {
  try {
    ensureDir();
    persist.writeJsonAtomic(FILE, { savedAt: Date.now(), books }, '[notebook] 玩家层');
  } catch (e) {
    console.error('[notebook] 玩家层落盘失败：', e.message);
  }
}

/** 取（或按需创建）某个身份的薄子 —— 内部用，不导出 */
function bookOf(token, create) {
  if (!token) return null;
  if (!books[token]) {
    if (!create) return null;
    books[token] = { lines: [], updatedAt: 0 };
  }
  if (!Array.isArray(books[token].lines)) books[token].lines = [];
  return books[token];
}

// ---------------------------------------------------------------------------
// 读 / 写 / 删 —— **本模块唯一被允许触碰文本的三个动作**
// ---------------------------------------------------------------------------

/** 全部条目（**只给记事簿自己用**；见文件头不变量的①②） */
function list(token) {
  const b = bookOf(token, false);
  if (!b) return [];
  return b.lines.map((l, i) => ({ no: i + 1, text: l.text, at: l.at || null }));
}

/** 追加一笔，剥成单行 */
function add(token, raw) {
  const text = String(raw == null ? '' : raw).replace(/[\r\n]+/g, ' ').trim();
  if (!text) return { ok: false, error: T.usage };
  if (text.length > MAX_LEN) return { ok: false, error: T.tooLong };
  const b = bookOf(token, true);
  if (b.lines.length >= MAX_LINES) return { ok: false, error: T.full };
  b.lines.push({ text, at: Date.now() });
  b.updatedAt = Date.now();
  save();
  return { ok: true, message: T.added };
}

/** 划掉第 no 笔（序号 = 显示时看到的序号，从 1 起） */
function removeAt(token, no) {
  const b = bookOf(token, false);
  const i = Number(no) - 1;
  if (!b || !Number.isInteger(i) || i < 0 || i >= b.lines.length) return { ok: false, error: T.noSuch };
  b.lines.splice(i, 1);
  b.updatedAt = Date.now();
  save();
  return { ok: true, message: T.removed };
}

/** 擦干净 */
function clear(token) {
  const b = bookOf(token, true);
  b.lines = [];
  b.updatedAt = Date.now();
  save();
  return { ok: true, message: T.cleared };
}

/**
 * 薄子上有没有东西 —— **只回布尔，不回内容**。
 * 这是回归简报那句"你走之前留下过一段话"的唯一依据（不变量③）：
 * 简报只知道"有"，不知道"写了什么"。
 */
function hasAny(token) {
  const b = bookOf(token, false);
  return !!(b && b.lines.length);
}

/** 条数（面板标题用；**不下发给玩家当数字**，仅客户端计数用） */
function count(token) {
  const b = bookOf(token, false);
  return b ? b.lines.length : 0;
}

// ---------------------------------------------------------------------------
// 指令解析与门禁 —— 这两件是"允许碰它"的例外：只看文本的**形状**与身份在线态
// ---------------------------------------------------------------------------

/**
 * 把原始输入解析成薄子指令。
 * ⚠️ `记` 必须**要求空白分隔**，否则会吞掉世界指令「记录」（`^记\s` 不匹配「记录」）。
 * ⛔ 判据里**不许**出现 `记`、`划`、`擦` 之外的宽松前缀匹配。
 * @returns {{action:'list'|'add'|'remove'|'clear', arg?:string|number}|null} null = 不是薄子指令
 */
function parseCommand(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (/^(记事簿|簿子|我的记事簿)$/.test(s)) return { action: 'list' };

  // ⚠️ 用 `[\s\S]` 而不是 `.`：`.` 不匹配换行，粘贴多行文本时整条指令会**静默失配**
  //    （不是薄子指令 ⇒ 交回世界层 ⇒ 玩家看见的是"没听明白"）。`add()` 会把多行压成一行。
  let m = s.match(/^记\s+([\s\S]+)$/);
  if (m) return { action: 'add', arg: m[1] };

  m = s.match(/^划掉\s*(\d+)$/);
  if (m) return { action: 'remove', arg: Number(m[1]) };

  // 二次确认：第一次「擦掉」只给警告，带「确定」那次才真清空。
  // 刻意用**两级文本**而不是服务端计时器/客户端状态：无状态、可离线重放、入口页也能用。
  m = s.match(/^擦掉(?:\s*(确定|确认|清空))?$/);
  if (m) return m[1] ? { action: 'clear', confirm: true } : { action: 'clear', confirm: false };

  return null;
}

/**
 * 门禁：此刻有没有"玩家正在操控的在线活角色"？
 * **纯函数**（不 require world ⇒ 可在验证器里穷举）。
 *   - 没有活角色（死了 / 未建号）      ⇒ 开门
 *   - 有活角色但不在世上（离线托管中）  ⇒ 开门 ← **这就是薄子解锁的那一刻**
 *   - 有活角色且 `online === true`     ⇒ 关门
 * @param {{living?:string|null}|null} rec   身份记录（`identities.claimIdentity` 的返回）
 * @param {object|null} livingPlayer         该活角色在世界里的对象（不在世界 / 已死 ⇒ null）
 * @returns {{ok:boolean, reason?:string}}
 */
function canAccess(rec, livingPlayer) {
  if (!rec || !rec.living) return { ok: true };
  const p = livingPlayer;
  if (!p || !p.life || p.life.dead) return { ok: true };
  if (p.online === true) return { ok: false, reason: 'online' };
  return { ok: true };
}

/**
 * 执行一条**已被解析**的薄子指令（门禁由调用方先过）。
 * @param {{action:string, arg?:*, confirm?:boolean}} parsed
 * @param {string} token
 * @param {boolean} gateOpen
 * @returns {{handled:true, ok:boolean, action:string, lines?:Array, message?:string, error?:string}}
 */
function execute(parsed, token, gateOpen) {
  const action = parsed.action;
  // ⚠️ 顺序有意义：**先判"有没有主"再判门禁**。反过来的话，一个连 token 都还没有的连接
  //    会收到"他还醒着"——那是一句错话，玩家会以为自己的角色在线。
  if (!token) return { handled: true, ok: false, action, error: T.noToken, lines: [] };
  if (!gateOpen) {
    // 读与写分开说：读被拦是"这会儿别翻"，写被拦是"写了会混进他脑子里"——
    // 后者的理由（污染角色认知）跟玩家**能不能改**无关，所以必须单独讲清楚。
    const writing = (action === 'add' || action === 'remove' || action === 'clear');
    return { handled: true, ok: false, action, error: writing ? T.onlineWrite : T.online, lines: [] };
  }

  if (action === 'list') {
    const lines = list(token);
    return {
      handled: true, ok: true, action,
      lines,
      empty: lines.length === 0,
      message: lines.length ? T.hint : T.empty,
      legend: T.legend
    };
  }
  if (action === 'add') {
    const r = add(token, parsed.arg);
    if (!r.ok) return { handled: true, ok: false, action, error: r.error, lines: list(token) };
    return { handled: true, ok: true, action, message: r.message, lines: list(token) };
  }
  if (action === 'remove') {
    const r = removeAt(token, parsed.arg);
    if (!r.ok) return { handled: true, ok: false, action, error: r.error, lines: list(token) };
    return { handled: true, ok: true, action, message: r.message, lines: list(token) };
  }
  if (action === 'clear') {
    if (!parsed.confirm) {
      return { handled: true, ok: true, action, needConfirm: true, message: T.confirmClear, lines: list(token) };
    }
    const r = clear(token);
    return { handled: true, ok: true, action, message: r.message, lines: [] };
  }
  return { handled: true, ok: false, action, error: T.usage, lines: list(token) };
}

/**
 * 便捷入口：解析 + 门禁 + 执行。不是薄子指令 ⇒ 返回 `null`（交回给世界层）。
 * @param {string} raw
 * @param {{token:string|null, gateOpen:boolean}} ctx
 */
function handle(raw, ctx = {}) {
  const parsed = parseCommand(raw);
  if (!parsed) return null;
  return execute(parsed, ctx.token || null, ctx.gateOpen !== false);
}

module.exports = {
  // 存储
  load, save, FILE,
  // 读 / 写 / 删（唯一被允许触碰文本的三个动作）
  list, add, removeAt, clear,
  // 不变量③：只回布尔
  hasAny, count,
  // 指令
  CMDS, T, parseCommand, canAccess, execute, handle,
  MAX_LINES, MAX_LEN
};
