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
  // === 「下一步」（QQ-7 起：围猎现场 / QQ-9 起：猎后加工链）：按现场事实给一句可执行的下一步 ===
  { test: (raw) =>
      raw === '下一步' || raw === '接下来' || raw === '现在该干什么' || raw === '该做什么' || raw === '下一步干什么',
    run: (w, pid) => w.nextStepCmd(pid) },

  // === 应对象群（退开/站住/快跑）—— 从 world.CHARGE_CHOICE 动态读取 ===
  { test: (raw, w) => {
      return w.CHARGE_CHOICE.some(c => c.keys.includes(raw));
    },
    run: (w, pid, raw) => {
      const match = w.CHARGE_CHOICE.find(c => c.keys.includes(raw));
      return w.confrontHerdCmd(pid, match ? match.choice : raw);
    } },

  // === 查看陷坑 ===
  { test: (raw) =>
      raw === '查看陷坑' || raw === '看陷坑' || raw === '探坑' || raw === '看坑里',
    run: (w, pid) => w.checkPitCmd(pid) },

  // === 掷矛（H8：抛体弹道 · 远程猎兽/驱赶）===
  { test: (raw) =>
      raw === '掷矛' || raw === '投矛' || raw === '抛矛' || raw === '扔矛' ||
      /^掷矛\s/.test(raw) || /^投矛\s/.test(raw),
    run: (w, pid) => w.throwSpearCmd(pid) },

  // === 刺杀 ===
  { test: (raw) =>
      raw.startsWith('刺') || raw.startsWith('扎') || raw.startsWith('捅') ||
      // v0.7.16：菜单写着「刺杀 / 收尾」，但外层只认"刺/扎/捅"开头 ⇒ 「收尾」掉到方向解析里去了
      raw === '收尾' || raw === '了断',
    run: (w, pid, raw) => {
      let target = null;
      if (/腹|肚子|肚皮/.test(raw)) target = 'belly';
      else if (/肌腱|腿筋|后腿|脚筋/.test(raw)) target = 'tendon';
      else if (/腋下|胳肢|肋|心脏|心口/.test(raw)) target = 'armpit';
      else if (/刺杀|收尾|结果|了断/.test(raw)) target = 'auto';
      if (!target) return { ok: false, error: '刺哪里？刺腹/扎肌腱/捅腋下/刺杀（自动）' };
      return w.spearKillCmd(pid, target);
    } },

  // === 驱熊（Q2 · 原型待评审）：多人协作把占洞的洞熊赶出洞（逻辑住 bearCave.js）===
  { test: (raw) =>
      raw === '驱熊' || raw === '赶熊' || raw === '驱赶洞熊' || raw === '赶洞熊',
    run: (w, pid) => require('../bearCave').driveBearCmd(pid) },

  // === 正面捕猎成年雄象（A3 · D3：玩家自选目标）===
  { test: (raw) =>
      raw === '猎雄' || raw === '猎公象' || raw === '猎成年雄象' || raw === '正面捕猎' ||
      raw === '围猎雄象' || raw === '拦象' || raw.startsWith('集体猎象'),
    run: (w, pid) => w.huntBullCmd(pid) },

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

  // === 战利品分配（S5 · 离合项）：分肉 <成数> [给 <角色>] / 看分配 ===
  { test: (raw) => /^分肉/.test(raw),
    run: (w, pid, raw) => w.allocCmd(pid, raw) },
  { test: (raw) => raw === '看分配' || raw === '查看分配' || raw === '分配情况',
    run: (w, pid) => w.viewAllocCmd(pid) },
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
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw, w)) {
      return h.run(w, playerId, raw);
    }
  }
  return null;
};
