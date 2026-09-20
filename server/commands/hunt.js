// server/commands/hunt.js
// 狩猎主链路：驱赶 → 落坑 → 围困 → 刺杀收尾 + 尸体处理
'use strict';

const HANDLERS = [
  // === 投放滚石 ===
  { test: (raw) =>
      raw === '投放滚石' || raw === '放滚石' || raw === '拉滚石绳',
    run: (w, pid) => w.releaseBoulderCmd(pid) },

  // === 呐喊驱赶 ===
  { test: (raw) =>
      raw === '呐喊' || raw === '吼叫' || raw === '吓兽群' || raw === '大声喊',
    run: (w, pid) => w.shoutCmd(pid) },

  // === 围猎分工 ===
  { test: (raw) =>
      raw === '分工' || /^分工\s/.test(raw) || /^领活/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw === '分工' ? '' : raw.replace(/^(分工|领活)\s*/, '').trim();
      return w.huntRoleCmd(pid, arg);
    } },
  { test: (raw) =>
      raw === '队伍' || raw === '分工情况' || raw === '看队伍' || raw === '谁在干什么',
    run: (w, pid) => w.teamCmd(pid) },

  // === 应对象群（退开/站住/快跑）===
  { test: (raw) => {
      const keys = ['退开','后退','慢慢退','站住','别动','迎着它','迎着','快跑','跑','逃'];
      return keys.includes(raw);
    },
    run: (w, pid, raw) => {
      const choiceMap = { '退开':'退开','后退':'退开','慢慢退':'退开',
                          '站住':'站住','别动':'站住','迎着它':'站住','迎着':'站住',
                          '快跑':'快跑','跑':'快跑','逃':'快跑' };
      return w.confrontHerdCmd(pid, choiceMap[raw] || raw);
    } },

  // === 查看陷坑 ===
  { test: (raw) =>
      raw === '查看陷坑' || raw === '看陷坑' || raw === '探坑' || raw === '看坑里',
    run: (w, pid) => w.checkPitCmd(pid) },

  // === 刺杀 ===
  { test: (raw) =>
      raw.startsWith('刺') || raw.startsWith('扎') || raw.startsWith('捅'),
    run: (w, pid, raw) => {
      let target = null;
      if (/腹|肚子|肚皮/.test(raw)) target = 'belly';
      else if (/肌腱|腿筋|后腿|脚筋/.test(raw)) target = 'tendon';
      else if (/腋下|胳肢|肋|心脏|心口/.test(raw)) target = 'armpit';
      else if (/刺杀|收尾|结果|了断/.test(raw)) target = 'auto';
      if (!target) return { ok: false, error: '刺哪里？刺腹/扎肌腱/捅腋下/刺杀（自动）' };
      return w.spearKillCmd(pid, target);
    } },

  // === 尸体处理 ===
  { test: (raw) =>
      raw === '查看尸体' || raw === '看尸体' || raw === '查看尸骸' || raw === '看尸骸',
    run: (w, pid) => w.inspectCarcassCmd(pid) },
  { test: (raw) =>
      raw === '屠宰' || raw === '割肉' || raw === '分割' ||
      /^割肉\s*\d*$/.test(raw) || /^屠宰\s*\d*$/.test(raw),
    run: (w, pid, raw) => {
      const arg = raw.replace(/^(割肉|屠宰|分割)\s*/, '').trim();
      return w.butcherCmd(pid, arg);
    } },
  { test: (raw) =>
      raw === '剥离兽皮' || raw === '剥皮' || raw === '剥兽皮' || raw === '取皮',
    run: (w, pid) => w.flayHideCmd(pid) },
  { test: (raw) =>
      raw === '刮取兽脂' || raw === '刮兽脂' || raw === '刮脂' || raw === '取脂',
    run: (w, pid) => w.scrapeFatCmd(pid) },
  { test: (raw) =>
      raw === '剥离兽筋' || raw === '剥兽筋' || raw === '剥筋' || raw === '取筋',
    run: (w, pid) => w.stripSinewCmd(pid) },
  { test: (raw) =>
      raw === '拾荒' || raw === '寻找尸体' || raw === '找尸体' || raw === '搜寻尸骸',
    run: (w, pid) => w.scavengeCmd(pid) },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  for (const h of HANDLERS) {
    if (h.test(raw)) {
      const w = require('../world');
      return h.run(w, playerId, raw);
    }
  }
  return null;
};
