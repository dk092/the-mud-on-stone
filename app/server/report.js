// report.js —— 「这一趟 · 交代」（主动下线「托付族里」时的那张卡片，也是「报告」能回看的那一份）
// ============================================================================
// 【它是什么】玩家主动歇下时，系统替他把**这一段在线时间里真的发生过的事**收拾成一张卡片：
//   做过什么 / 眼下怎样 / 留了哪些活计 / 往后谁替他张罗。
//   「报告」可以把上一次的这张卡片翻回来看——这就是"上线期间的行动报告"。
//
// 【它是哪一层的】（别搞混，混了会出事）
//   · **不是玩家层**（`notebook.js`）：那是"玩家自己的记性"，机器**永不读**它的文本。
//   · 这一份是**角色在某一段时间里真的做过的事**，来源是世界层的日志 ⇒ 归世界层：
//     挂在角色存档上、随 `world.savePlayer` 落盘、角色没了就没了（铁律 4）。
//
// 【铁律】
//   · 铁律 1（无数值化）：卡片里不出现体感数值。时长走 `life.formatDuration` ——
//     那是铁律 2 的 1:1 真实时间，本来就要告诉玩家"你歇了多久"。
//   · 铁律 4（知识私有）：卡片刻在**角色**身上，不跨角色、不继承。
//   · 它**不产生任何世界影响**：只是把已经发生的事写下来（不占物资、不计工时）。
//
// ⛔ 本文件是**纯函数 + 文案表**：不 require world（避免成环）、不读写文件、不抛。
//    一切要算的东西（时长措辞 / 活计清单 / 保护档位）都由调用方（world.js）算好传进来。
'use strict';

const life = require('./life');

/** 卡片最多列几条动静（`world` 侧的会话缓冲另有更大的上限） */
const MAX_EVENTS = 12;

/** 文案表（玩家可见；**不写阿拉伯数字**——`_verify_digit_leak` 会扫本文件） */
const T = {
  title: '【托付族里 · 这一趟】',
  open(dur) { return `你把这一趟的事交代给族里，转身歇下——前后在荒原上待了 ${dur}。`; },
  idle: '你这一趟没留下什么动静：蹲着、走着、看看天。荒原上的时辰不等人，也不白过。',
  more: '（这一趟的动静太多，记到这儿为止。）',
  survivalLead: '歇下时你是这副光景：',
  workKept: '你留下的活计，族里接着替你推：',
  workDropped: '有几样活计你还没独自做成过——人一走，它就撂下了：',
  workNone: '你手头没有活计，走得干净。',
  planLead: '往后的安排：',
  noReport: '你还没有可看的交代——这一趟刚开头，还没歇下过。',
  usage: '敲「托付族里」歇下，族里会把这一趟的事收拾成一张交代；往后敲「报告」就能翻回来看。',
  // 回归简报上的那半句提示（教你「报告」这个入口）
  reviewHint: '你走之前把这一趟交代给了族里——敲「报告」能翻回来看。'
};

/**
 * 指令名。**必须与 `world.HELP_MENU` 里的写法一致**——
 * 世界层靠它分流，菜单靠它教学，两处对不上就会出现"菜单里写着、敲了没反应"。
 * （本项目反复出现的病，见 AGENTS.md §1.6 与 `_verify_contract.js` 第 ④ 层。）
 */
const CMDS = ['报告', '查看报告', '上次的交代'];

function isReportCmd(raw) {
  return CMDS.indexOf(String(raw == null ? '' : raw).trim()) >= 0;
}

/** 某个保护档位下，"往后谁替你张罗"那句话（判据来自 world.hostingPolicyFor） */
function planTextFor(policy) {
  if (policy === 'protect') return '族里替你守着这一摊——你不在，也不叫你出事。';
  if (policy === 'sustain') return '族里替你张罗：睡在洞里，就近取仓里的存粮；仓里还有，你就饿不着。';
  return '没人替你张罗——你不在，这一摊就照真实时辰一路消耗下去。';
}

/** HH:MM（1:1 真实时间，铁律 2）。life 不导出 formatTime，故就地写一个。 */
function hhmm(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/**
 * 拼一张交代卡片。
 * @param {object} o
 * @param {string} o.durText      这一趟待了多久（`life.formatDuration` 的措辞）
 * @param {Array<{at:number,text:string}>} [o.events]  这一趟记下的动静
 * @param {string} [o.survival]   歇下时的整体状态（`life.describeLife().overall`）
 * @param {string} [o.shelterText] 人在哪（`life.describeLife().shelterText`）
 * @param {Array<string>} [o.keptWork]    留下、由族里接着推的活计
 * @param {Array<string>} [o.droppedWork] 撂下的活计
 * @param {string} [o.policy]     保护档位（`world.hostingPolicyFor` 的返回值）
 * @returns {{at:number,title:string,lines:Array<string>}}
 */
function build(o) {
  const opts = o || {};
  const lines = [];

  lines.push(T.open(opts.durText || '片刻'));

  const events = Array.isArray(opts.events) ? opts.events : [];
  const shown = events.slice(-MAX_EVENTS);
  if (shown.length) {
    for (const e of shown) lines.push(`· ${hhmm(e.at)}  ${e.text}`);
    if (events.length > MAX_EVENTS) lines.push(T.more);
  } else {
    lines.push(T.idle);
  }

  if (opts.survival) {
    const where = opts.shelterText ? `；人在${opts.shelterText}` : '';
    lines.push(`${T.survivalLead}${opts.survival}${where}。`);
  }

  const kept = Array.isArray(opts.keptWork) ? opts.keptWork : [];
  const dropped = Array.isArray(opts.droppedWork) ? opts.droppedWork : [];
  if (kept.length) lines.push(`${T.workKept}${kept.join('、')}。`);
  else if (!dropped.length) lines.push(T.workNone);
  if (dropped.length) lines.push(`${T.workDropped}${dropped.join('、')}。`);

  lines.push(`${T.planLead}${planTextFor(opts.policy)}`);

  return { at: Date.now(), title: T.title, lines };
}

/** 「报告」回看：卡片 → 玩家可见回话（与 `build` 同形状，便于前端复用一套渲染） */
function review(card) {
  if (!card || !Array.isArray(card.lines) || !card.lines.length) {
    return { ok: false, error: T.noReport };
  }
  return { ok: true, at: card.at, title: card.title, lines: card.lines.slice() };
}

module.exports = { T, CMDS, MAX_EVENTS, isReportCmd, planTextFor, build, review, hhmm };
