// server/commands/craft.js
// 采集 + 工艺 + 吃 + 过滤器
// 分步指令 dispatchManualCraft 留在 world.js command() 里（需要 playerId 做 match 判定，不适合通用 test 模式）
'use strict';

const HANDLERS = [
  // === 采集 ===
  { test: (raw) => raw === '采集', run: (w, pid) => w.harvest(pid) },
  { test: (raw) => raw === '采摘野果' || raw === '摘野果' || raw === '采野果',
    run: (w, pid) => w.harvest(pid, { carry: true }) },
  { test: (raw) => /^采集.*(收着|收起来|带着|带上|存一份|存着|留着|收进)/.test(raw),
    run: (w, pid) => w.harvest(pid, { carry: true }) },
  { test: (raw) => /^(采野果|摘果|摘野果).*收/.test(raw), run: (w, pid) => w.harvest(pid, { carry: true }) },

  // === 捕鱼 ===
  { test: (raw) => raw === '捕鱼', run: (w, pid) => w.fishAt(pid) },
  { test: (raw) => /^(捕鱼|抓鱼|捞鱼|烤鱼).*(收着|收起来|带着|带上|存一份|存着)/.test(raw),
    run: (w, pid) => w.fishAt(pid, { carry: true }) },

  // === 搜索 ===
  { test: (raw) => raw === '搜索' || raw === '搜索灌木', run: (w, pid) => w.searchBush(pid) },
  { test: (raw) => /^(搜索|搜灌木).*(收着|收起来|带着|带上|存一份|存着)/.test(raw),
    run: (w, pid) => w.searchBush(pid, { carry: true }) },

  // === 武器材料采集 ===
  { test: (raw) => raw === '捡鹅卵石' || raw === '捡石头' || raw === '河滩捡拾砾石' || raw === '捡砾石',
    run: (w, pid) => w.gatherMaterial(pid, 'pebble') },
  { test: (raw) => raw === '敲燧石' || raw === '找燧石' || raw === '岩壁敲取石料',
    run: (w, pid) => w.gatherMaterial(pid, 'flint') },
  { test: (raw) => raw === '削木柄' || raw === '取木柄' || raw === '捡枯枝' || raw === '砍伐长木杆' || raw === '砍长杆' || raw === '捡拾枯木枝干',
    run: (w, pid) => w.gatherMaterial(pid, 'wood') },
  { test: (raw) => raw === '剥离树皮纤维', run: (w, pid) => w.gatherMaterial(pid, 'bark') },

  // === 搓皮绳 ===
  { test: (raw) => raw === '搓皮绳' || raw === '搓绳子' || raw === '拧皮绳', run: (w, pid) => w.twistRope(pid) },

  // === 过滤器 ===
  { test: (raw) => raw === '过滤储备清水' || raw === '储备清水' || raw === '过滤清水' || raw === '取水',
    run: (w, pid) => w.filterWater(pid) },

  // === 吃 ===
  { test: (raw) => raw === '吃肉' || raw === '吃烤肉' || raw === '吃兽肉', run: (w, pid) => w.eatFromBag(pid, 'meat') },
  { test: (raw) => raw === '吃肉干' || raw === '嚼肉干', run: (w, pid) => w.eatFromBag(pid, 'dried_meat') },
  { test: (raw) => raw === '吃野果' || raw === '吃浆果' || raw === '吃果子', run: (w, pid) => w.eatFromBag(pid, 'berry') },
  { test: (raw) => raw === '进食' || raw === '吃东西' || raw === '吃一口', run: (w, pid) => w.eatFromBag(pid, 'any') },

  // === 一键 craft ===
  { test: (raw) => raw === '制作石片' || raw === '打石片' || raw === '打制石片',
    run: (w, pid) => w.startCraft(pid, 'stone_flake') },
  { test: (raw) => raw === '制作石球' || raw === '打磨石球' || raw === '琢石球',
    run: (w, pid) => w.startCraft(pid, 'stone_ball') },
  { test: (raw) => raw === '制作木杆' || raw === '削长杆',
    run: (w, pid) => w.startCraft(pid, 'wood_handle') },
  { test: (raw) => raw === '剥树皮取纤维' || raw === '制作树皮纤维',
    run: (w, pid) => w.startCraft(pid, 'bark_fiber') },
  { test: (raw) => raw === '制作石斧' || raw === '打石斧' || raw === '打制石斧', run: (w, pid) => w.craftStoneAxe(pid) },
  { test: (raw) => raw === '制作石矛' || raw === '打石矛' || raw === '打制石矛', run: (w, pid) => w.craftStoneSpear(pid) },
  { test: (raw) =>
      raw === '熏肉' || raw === '熏肉干' || raw === '做肉干' || raw === '熏制' ||
      raw === '风干' || raw === '晒肉干' || raw === '风干肉',
    run: (w, pid) => w.craftDriedMeat(pid) },
  // 晾干（#28）：背阴通风处单人慢干，不靠火 —— 与「做肉干」(火制) 同源产出但更慢、须岩洞背阴
  { test: (raw) =>
      raw === '晾肉' || raw === '阴干' || raw === '晾肉干' || raw === '挂肉阴干' ||
      raw === '背阴处晾肉' || raw === '风干肉条',
    run: (w, pid) => w.craftAirDry(pid) },

  // === 鞣制 / 缝制（hide craft）===
  { test: (raw) =>
      raw === '鞣制软皮' || raw === '鞣皮' || raw === '做鞣皮' ||
      raw === '制作鞣制软皮' || raw === '鞣制兽皮',
    run: (w, pid) => w.startCraft(pid, 'tann_hide') },
  { test: (raw) =>
      raw === '做斗篷' || raw === '缝制斗篷' || raw === '制作斗篷' ||
      raw === '兽皮斗篷' || raw === '做兽皮斗篷',
    run: (w, pid) => w.startCraft(pid, 'cloak_hide') },
  { test: (raw) =>
      raw === '做裹腿' || raw === '缝制裹腿' || raw === '制作裹腿' ||
      raw === '兽皮裹腿' || raw === '做兽皮裹腿',
    run: (w, pid) => w.startCraft(pid, 'leggings_hide') },

  // === 水囊（搬运水的工具，P5；须先被教，requireTaught）===
  { test: (raw) =>
      raw === '制作皮囊' || raw === '打制皮囊' || raw === '做皮囊' ||
      raw === '缝皮囊' || raw === '打皮囊' || raw === '缝制水囊',
    run: (w, pid) => w.startCraft(pid, 'water_skin') },
];

module.exports = function dispatch(raw, playerId, _worldRef) {
  const w = require('../world');
  for (const h of HANDLERS) {
    if (h.test(raw)) {
      return h.run(w, playerId, raw);
    }
  }
  return null;
};
