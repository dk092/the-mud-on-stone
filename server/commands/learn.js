// server/commands/learn.js
// 学习与教学：教 / 观摩 / 试做 / 停止教学（S1 面对面传授）＋ 练（S3 异步练习）
//
// 【为什么单独一组】§3.6「知识只能面对面」——前面四条就是**传授的唯一通道**：
//   没有"发一份工序文本给对方"这条路，也没有任何"远程授予"的指令。
//
// 【指令表】（设计稿 §4.2 / §4.3）
//   教 <工序> 给 <角色>[,<角色>…]   施教者发起（逗号 / 顿号 / 空格分隔多名）
//   观摩                             学习者执行，看清一遍门道（**不涨状态**）
//   试做 <工序>                      学习者动手（区别于已有的「试机关」）
//   停止教学                         施教者收场；学习者敲则退出这一场
//   练 <工序>                        独自练手（S3）：**硬前提"已会"**，复用托管引擎，离线也走
//
// 【本文件不做的事】不持有状态、不写存档、不做校验——全部委托 server/learn.js，
//   以免出现"某一组指令绕过状态机"的第二条路。
'use strict';

const learn = require('../learn');

const HANDLERS = [
  // 教 <工序> 给 <角色>[,<角色>…]（允许"教石斧给阿禾"这种无空格写法）
  { test: (raw) => /^教\s*.+?给.+$/.test(raw),
    run: (w, pid, raw) => {
      const m = raw.match(/^教\s*(.+?)\s*给\s*(.+)$/);
      if (!m) return { ok: false, error: '说法：教 <工序> 给 <角色>（多名用逗号隔开）。' };
      return learn.teach(pid, m[1].trim(), m[2].trim());
    } },

  { test: (raw) => raw === '观摩',
    run: (w, pid) => learn.observe(pid) },

  // 试做 <工序>（与已有的「试机关」不同字，不会互相抢）
  { test: (raw) => /^试做\s*\S/.test(raw),
    run: (w, pid, raw) => learn.tryDo(pid, raw.replace(/^试做\s*/, '').trim()) },

  { test: (raw) => raw === '停止教学',
    run: (w, pid) => learn.stopTeaching(pid) },

  // 练 <工序>（S3）：独自练手。**硬前提"已会"**在 learn.practice 里把关（未会者必被拒）
  { test: (raw) => /^练\s*\S/.test(raw),
    run: (w, pid, raw) => learn.practice(pid, raw.replace(/^练\s*/, '').trim()) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(null, playerId, raw);
  }
  return null;
};
