// server/commands/state.js
// 角色状态 / 背包 / 查询 / 标记 / 饮水 / 逝者 / 冲突
'use strict';

const HANDLERS = [
  // === 状态查询 ===
  { test: (raw) =>
      raw === '查询当前体力饥饿状态' || raw === '查看体力' || raw === '查看饥饿' ||
      raw === '查看状态' || raw === '当前状态' || raw === '查看我的状态' ||
      // ⚠️ v0.7.16：菜单与新手引导第 2 步都写的是「生命状态」（引导 triggers 还带「状态」），
      //    但这里一直没收 ⇒ 玩家照着提示敲，收到的是"未识别方向"，引导卡死。
      raw === '生命状态' || raw === '状态',
    run: (w, pid) => w.viewLifeStatus(pid) },

  // === 饮水（喝储备水，非泉眼即时喝）===
  { test: (raw) => raw === '喝一口水' || raw === '喝水',
    run: (w, pid) => w.drinkWater(pid) },

  // === 标记资源点 ===
  { test: (raw) =>
      raw === '标记果林点位' || raw === '标记果林' || raw === '标记野果' || raw === '标记水源',
    run: (w, pid, raw) => w.markResource(pid, raw) },

  // === 查询指令（craft_commands.md §四）===
  { test: (raw) => raw === '查询制作进度' || raw === '查看制作进度' || raw === '当前打制',
    run: (w, pid) => w.queryCraftProgress(pid) },
  { test: (raw) => raw === '查询场景环境' || raw === '查看环境' || raw === '当前环境',
    run: (w, pid) => w.querySceneEnv(pid) },
  { test: (raw) => raw === '查看兽皮状态' || raw === '查询兽皮' || raw === '兽皮状态',
    run: (w, pid) => w.queryHideStatus(pid) },
  { test: (raw) => raw === '查询可用指令' || raw === '制作指令',
    run: (w, pid) => w.listCraftCommands(pid) },

  // === 行囊 ===
  { test: (raw) => raw === '背包' || raw === '查看携带' || raw === '行囊' || raw === '看背包',
    run: (w, pid) => w.viewInventory(pid) },

  // === 逝者 ===
  { test: (raw) => raw === '逝者名录' || raw === '看看逝者' || raw === '看看死者',
    run: (w, pid) => w.listDeceasedCmd(pid) },
  // === 冲突：commands/conflict.js 已接管 ===
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) return h.run(w, playerId, raw);
  }
  return null;
};
