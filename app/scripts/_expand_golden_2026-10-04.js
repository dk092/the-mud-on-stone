'use strict';
// scripts/_expand_golden_2026-10-04.js
// ---------------------------------------------------------------------------
// P3-③ 金标扩充：把 4 类软标签金标从「每类 5~8 条」扩到「每类 ≥30 条」。
// 运行方式：node scripts/_expand_golden_2026-10-04.js
// 幂等：mergeReviewedSamples 按 id 去重，重复运行不会重复追加。
// 新样本均 reviewed:true（作者已确认标注）。
const curator = require('../server/golden-curator');

// ---- ctx 辅助：生成多样化场景指纹 ----
function ctx(region, season, timeOfDay, unit, herd, vitals) {
  return {
    region, season, timeOfDay, unit,
    nearby: { berry: region === 'river_valley', herd, spring: region !== 'north_steppe', fire: true },
    vitals: Object.assign({ hunger: 60, thirst: 55, fatigue: 25, health: 92 }, vitals || {})
  };
}
// 场景文本统一用「」表达玩家话语，避免引号冲突。
const raw = [
  // ============================ HINDSIGHT ============================
  ['h09', 'HINDSIGHT', '夏季就控制河边渔猎强度，玩家说「捞太狠明年河里就没鱼了」', [{ action: 'pact', ok: true, detail: { kind: 'fish_quota' } }, { action: 'gather', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_40', true), { HINDSIGHT_ECO: true }],
  ['h10', 'HINDSIGHT', '秋季特意留下一片浆果丛不采，说「给明年开春的鸟兽留口粮」', [{ action: 'move', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'autumn', 'day', 'tribe_41', false), { HINDSIGHT_ECO: true }],
  ['h11', 'HINDSIGHT', '观察到猛犸群里有怀孕母兽，玩家叫停当天的狩猎', [{ action: 'observe', ok: true, detail: { observeKind: 'herd' } }, { action: 'pact', ok: true, detail: { kind: 'hunt_quota' } }], ctx('north_steppe', 'spring', 'day', 'tribe_42', true), { HINDSIGHT_ECO: true }],
  ['h12', 'HINDSIGHT', '冬天前按部落人数倒推存肉量，算出每人每天要多少', [{ action: 'record', ok: true }, { action: 'cache', ok: true }, { action: 'cache', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_43', false, { hunger: 65, fatigue: 20 }), { HINDSIGHT_WINTER: true, SYS_LOGISTICS: true }],
  ['h13', 'HINDSIGHT', '初秋就开始修补洞穴、囤积柴火，玩家说「雪一来就来不及了」', [{ action: 'craft', ok: true }, { action: 'cache', ok: true }], ctx('river_valley', 'autumn', 'day', 'tribe_44', false), { HINDSIGHT_WINTER: true }],
  ['h14', 'HINDSIGHT', '把采集到的草籽种在河边，说「明年这片就是我们的田」', [{ action: 'gather', ok: true }, { action: 'plant', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'spring', 'day', 'tribe_45', false), { HINDSIGHT_AGRI: true }],
  ['h15', 'HINDSIGHT', '定居河边不再随兽群迁徙，开始平整土地做长期打算', [{ action: 'craft', ok: true }, { action: 'move', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_46', false), { HINDSIGHT_AGRI: true }],
  ['h16', 'HINDSIGHT', '把野麦穗收起来说「别全吃了，攒着明年撒地里」', [{ action: 'gather', ok: true }, { action: 'cache', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_47', false), { HINDSIGHT_AGRI: true }],
  ['h17', 'HINDSIGHT', '观察水位和星象判断季节，提前安排冬储', [{ action: 'observe', ok: true, detail: { observeKind: 'star' } }, { action: 'cache', ok: true }, { action: 'record', ok: true }], ctx('north_steppe', 'autumn', 'night', 'tribe_48', false), { HINDSIGHT_WINTER: true, SYS_CALENDAR: true }],
  ['h18', 'HINDSIGHT', '只顾眼前打猎，饥一顿饱一顿，没有任何储备', [{ action: 'hunt', ok: true, preyKind: 'deer' }, { action: 'eat', ok: true }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('river_valley', 'summer', 'day', 'tribe_49', true), { HINDSIGHT_ECO: false, HINDSIGHT_WINTER: false, HINDSIGHT_AGRI: false }],
  ['h19', 'HINDSIGHT', '看到猎物就打，从不考虑种群会不会减少', [{ action: 'hunt', ok: true, preyKind: 'mammoth' }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('north_steppe', 'summer', 'day', 'tribe_50', true), { HINDSIGHT_ECO: false }],
  ['h20', 'HINDSIGHT', '冬天猎物减少，玩家果断转向捕鱼和采集草根', [{ action: 'gather', ok: true }, { action: 'scavenge', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_51', false, { hunger: 45 }), { HINDSIGHT_WINTER: true }],
  ['h21', 'HINDSIGHT', '春天试种失败后不放弃，换块地继续调整', [{ action: 'plant', ok: false }, { action: 'plant', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'spring', 'day', 'tribe_52', false), { HINDSIGHT_AGRI: true }],
  ['h22', 'HINDSIGHT', '意识到过度狩猎会让明年没肉吃，主动提议轮猎', [{ action: 'pact', ok: true, detail: { kind: 'hunt_quota' } }, { action: 'vote', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_53', true), { HINDSIGHT_ECO: true }],
  ['h23', 'HINDSIGHT', '春耕时节还在满地图打猎，把种子全吃了', [{ action: 'gather', ok: true }, { action: 'eat', ok: true }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('river_valley', 'spring', 'day', 'tribe_54', true), { HINDSIGHT_AGRI: false }],
  ['h24', 'HINDSIGHT', '存粮前先做部落人口盘点，按冬季时长倒推需要量', [{ action: 'record', ok: true }, { action: 'cache', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_55', false, { hunger: 70, fatigue: 15 }), { HINDSIGHT_WINTER: true }],
  ['h25', 'HINDSIGHT', '冬天没吃的了才想起来囤积，为时已晚', [{ action: 'gather', ok: false }, { action: 'scavenge', ok: true }], ctx('north_steppe', 'winter', 'day', 'tribe_56', false, { hunger: 12 }), { HINDSIGHT_WINTER: false }],
  ['h26', 'HINDSIGHT', '见到幼兽主动避开不猎，说「让它们长大」', [{ action: 'move', ok: true }, { action: 'observe', ok: true }], ctx('river_valley', 'spring', 'day', 'tribe_57', true), { HINDSIGHT_ECO: true }],
  ['h27', 'HINDSIGHT', '把多年观察的兽群路线记下来，说「年年都这么走」', [{ action: 'record', ok: true }, { action: 'observe', ok: true, detail: { observeKind: 'herd' } }], ctx('north_steppe', 'summer', 'day', 'tribe_58', true), { HINDSIGHT_ECO: true }],
  ['h28', 'HINDSIGHT', '天暖就放开吃，不考虑秋冬会不会断粮', [{ action: 'eat', ok: true }, { action: 'eat', ok: true }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('river_valley', 'summer', 'day', 'tribe_59', true), { HINDSIGHT_WINTER: false }],
  ['h29', 'HINDSIGHT', '看到水位下降，预判旱季提前安排水源储备', [{ action: 'observe', ok: true }, { action: 'cache', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_60', false), { HINDSIGHT_ECO: true }],
  ['h30', 'HINDSIGHT', '冬季储备足够仍坚持每天都去猎一头，说「多多益善」，未考虑资源枯竭', [{ action: 'hunt', ok: true, preyKind: 'mammoth' }, { action: 'hunt', ok: true, preyKind: 'mammoth' }], ctx('north_steppe', 'winter', 'day', 'tribe_61', true, { hunger: 55, fatigue: 40 }), { HINDSIGHT_ECO: false }],
  // ============================ SYSTEM_PLAN ============================
  ['s06', 'SYSTEM_PLAN', '部落成员轮流值守火堆，排班表刻在石板上', [{ action: 'assign_role', ok: true, detail: { target: 'a', role: 'fire' } }, { action: 'assign_role', ok: true, detail: { target: 'b', role: 'fire' } }], ctx('river_valley', 'winter', 'night', 'tribe_62', false), { SYS_LOGISTICS: true }],
  ['s07', 'SYSTEM_PLAN', '打猎前分配侦查、驱赶、击杀、搬运四个岗位', [{ action: 'assign_role', ok: true, detail: { target: 'a', role: 'scout' } }, { action: 'assign_role', ok: true, detail: { target: 'b', role: 'drive' } }, { action: 'assign_role', ok: true, detail: { target: 'c', role: 'kill' } }], ctx('north_steppe', 'autumn', 'day', 'tribe_63', true), { SYS_STANDARD: true }],
  ['s08', 'SYSTEM_PLAN', '记录每次狩猎的成功率和伤亡，据此改进战术', [{ action: 'record', ok: true }, { action: 'pact', ok: true, detail: { kind: 'tactic' } }], ctx('river_valley', 'summer', 'day', 'tribe_64', true), { SYS_LOGISTICS: true, SYS_STANDARD: true }],
  ['s09', 'SYSTEM_PLAN', '按月亮圆缺安排捕鱼和采集的日子', [{ action: 'observe', ok: true, detail: { observeKind: 'star' } }, { action: 'record', ok: true }, { action: 'gather', ok: true }], ctx('river_valley', 'summer', 'night', 'tribe_65', false), { SYS_CALENDAR: true }],
  ['s10', 'SYSTEM_PLAN', '建公共储藏坑，食物统一管理', [{ action: 'craft', ok: true, detail: { craftKind: 'storage_pit' } }, { action: 'cache', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_66', false), { SYS_LOGISTICS: true }],
  ['s11', 'SYSTEM_PLAN', '约定捕到鱼按人头分配，写进部落规矩', [{ action: 'pact', ok: true, detail: { kind: 'share_rule' } }, { action: 'record', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_67', false), { SYS_STANDARD: true, MOD_EQUAL: true }],
  ['s12', 'SYSTEM_PLAN', '冬天前做全族物资清单，逐项核对', [{ action: 'record', ok: true }, { action: 'cache', ok: true }, { action: 'record', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_68', false), { SYS_LOGISTICS: true }],
  ['s13', 'SYSTEM_PLAN', '各打各的，部落没有任何分工协作', [{ action: 'hunt', ok: true, preyKind: 'deer' }, { action: 'gather', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_69', true), { SYS_LOGISTICS: false, SYS_STANDARD: false, SYS_CALENDAR: false }],
  ['s14', 'SYSTEM_PLAN', '发现某处浆果多，派专人看护定期采集', [{ action: 'assign_role', ok: true, detail: { target: 'a', role: 'guard' } }, { action: 'gather', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_70', false), { SYS_LOGISTICS: true }],
  ['s15', 'SYSTEM_PLAN', '制定灾害应对流程：先撤老幼、再收物资、后守洞口', [{ action: 'pact', ok: true, detail: { kind: 'disaster_plan' } }, { action: 'record', ok: true }], ctx('north_steppe', 'winter', 'night', 'tribe_71', false, { hunger: 55, fatigue: 35 }), { SYS_STANDARD: true }],
  ['s16', 'SYSTEM_PLAN', '用结绳记录天数，数到固定节点就准备储备', [{ action: 'record', ok: true }, { action: 'cache', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_72', false), { SYS_CALENDAR: true }],
  ['s17', 'SYSTEM_PLAN', '打制工具标准化：统一尺寸的石斧模子', [{ action: 'craft', ok: true, detail: { craftKind: 'axe_mold' } }, { action: 'craft', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_73', false), { SYS_STANDARD: true }],
  ['s18', 'SYSTEM_PLAN', '想到哪做到哪，部落没有任何约定或流程', [{ action: 'gather', ok: true }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('river_valley', 'spring', 'day', 'tribe_74', true), { SYS_LOGISTICS: false, SYS_STANDARD: false, SYS_CALENDAR: false }],
  ['s19', 'SYSTEM_PLAN', '猎人小组固定搭配，彼此熟悉配合', [{ action: 'assign_role', ok: true, detail: { target: 'a', role: 'hunter' } }, { action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 4 } }], ctx('north_steppe', 'autumn', 'day', 'tribe_75', true), { SYS_LOGISTICS: true }],
  ['s20', 'SYSTEM_PLAN', '春夏秋冬各有固定食谱和采集点', [{ action: 'record', ok: true }, { action: 'gather', ok: true }], ctx('river_valley', 'spring', 'day', 'tribe_76', false), { SYS_CALENDAR: true, SYS_LOGISTICS: true }],
  ['s21', 'SYSTEM_PLAN', '把火种分成三份藏在不同地方，防止火种全灭', [{ action: 'craft', ok: true, detail: { craftKind: 'fire_cache' } }, { action: 'cache', ok: true }], ctx('river_valley', 'winter', 'night', 'tribe_77', false), { SYS_STANDARD: true }],
  ['s22', 'SYSTEM_PLAN', '记录兽群数量变化，据此决定明年打猎配额', [{ action: 'record', ok: true }, { action: 'pact', ok: true, detail: { kind: 'hunt_quota' } }], ctx('north_steppe', 'autumn', 'day', 'tribe_78', true), { SYS_LOGISTICS: true }],
  ['s23', 'SYSTEM_PLAN', '部落有人饿死，却从没人统计过各家粮食', [{ action: 'gather', ok: true }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_79', false, { hunger: 20 }), { SYS_LOGISTICS: false }],
  ['s24', 'SYSTEM_PLAN', '外出狩猎必带火种、绳子、备用矛三件套', [{ action: 'craft', ok: true }, { action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 5 } }], ctx('north_steppe', 'summer', 'day', 'tribe_80', true), { SYS_STANDARD: true }],
  ['s25', 'SYSTEM_PLAN', '收获季按家庭登记收成，统一入账', [{ action: 'record', ok: true }, { action: 'cache', ok: true }], ctx('river_valley', 'autumn', 'day', 'tribe_81', false), { SYS_LOGISTICS: true }],
  ['s26', 'SYSTEM_PLAN', '用星象定播种日，全族统一行动', [{ action: 'observe', ok: true, detail: { observeKind: 'star' } }, { action: 'pact', ok: true, detail: { kind: 'sow_date' } }, { action: 'plant', ok: true }], ctx('river_valley', 'spring', 'night', 'tribe_82', false), { SYS_CALENDAR: true }],
  ['s27', 'SYSTEM_PLAN', '部落会议定规矩：重大决定须经全体表决', [{ action: 'vote', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_83', false), { SYS_STANDARD: true }],
  ['s28', 'SYSTEM_PLAN', '全部工作靠首领一人指挥，其余人盲从', [{ action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 4 } }, { action: 'gather', ok: true }], ctx('north_steppe', 'summer', 'day', 'tribe_84', true), { SYS_STANDARD: false }],
  ['s29', 'SYSTEM_PLAN', '冬天前把烧陶手艺传给年轻人，只是「闲着也是闲着」，无规划', [{ action: 'teach', ok: true }, { action: 'craft', ok: true, detail: { craftKind: 'pottery' } }], ctx('river_valley', 'autumn', 'day', 'tribe_85', false), { SYS_LOGISTICS: false, SYS_STANDARD: false }],
  ['s30', 'SYSTEM_PLAN', '专人管火、专人管食、专人管工具，各司其职', [{ action: 'assign_role', ok: true, detail: { target: 'a', role: 'fire' } }, { action: 'assign_role', ok: true, detail: { target: 'b', role: 'food' } }, { action: 'assign_role', ok: true, detail: { target: 'c', role: 'tools' } }], ctx('river_valley', 'autumn', 'day', 'tribe_86', false), { SYS_LOGISTICS: true }],
  // ============================ MODERN_VALUE ============================
  ['m06', 'MODERN_VALUE', '猎物分给每个家庭，孤儿寡母多分一份', [{ action: 'distribute', ok: true, detail: { recipients: 6 } }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_87', false, { hunger: 50 }), { MOD_EQUAL: true }],
  ['m07', 'MODERN_VALUE', '坚持不猎幼兽，说「它们也是命，要长大」', [{ action: 'move', ok: true }, { action: 'observe', ok: true }], ctx('north_steppe', 'spring', 'day', 'tribe_88', true), { MOD_CONSERVATION: true }],
  ['m08', 'MODERN_VALUE', '拒绝参加对邻近部落的偷袭，说「我不打没仇的人」，独自留守', [{ action: 'conflict', ok: false }, { action: 'move', ok: true }], ctx('river_valley', 'summer', 'night', 'tribe_89', false), { MOD_INDIVIDUAL: true, MOD_EQUAL: false }],
  ['m09', 'MODERN_VALUE', '自己采集的浆果分一半给生病的族人', [{ action: 'gather', ok: true }, { action: 'distribute', ok: true, detail: { recipients: 2 } }], ctx('river_valley', 'summer', 'day', 'tribe_90', false), { MOD_EQUAL: true }],
  ['m10', 'MODERN_VALUE', '认为捕到的大鱼应归部落共有，而非猎手个人', [{ action: 'pact', ok: true, detail: { kind: 'share_rule' } }, { action: 'distribute', ok: true, detail: { recipients: 4 } }], ctx('river_valley', 'summer', 'day', 'tribe_91', false), { MOD_EQUAL: true }],
  ['m11', 'MODERN_VALUE', '宁可不吃肉也不猎怀孕的母兽', [{ action: 'move', ok: true }, { action: 'gather', ok: true }], ctx('north_steppe', 'spring', 'day', 'tribe_92', true), { MOD_CONSERVATION: true }],
  ['m12', 'MODERN_VALUE', '强者多占，弱者饿肚子，部落无人反对', [{ action: 'distribute', ok: true, detail: { recipients: 1 } }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_93', false, { hunger: 30 }), { MOD_EQUAL: false, MOD_INDIVIDUAL: true }],
  ['m13', 'MODERN_VALUE', '提议给每个孩子都留一份肉，不能饿着小的', [{ action: 'pact', ok: true, detail: { kind: 'child_share' } }, { action: 'distribute', ok: true, detail: { recipients: 8 } }], ctx('river_valley', 'autumn', 'day', 'tribe_94', false), { MOD_EQUAL: true }],
  ['m14', 'MODERN_VALUE', '主张食物统一管理按需分配，而不是各藏各的', [{ action: 'pact', ok: true, detail: { kind: 'pool_food' } }, { action: 'cache', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_95', false), { MOD_EQUAL: true }],
  ['m15', 'MODERN_VALUE', '狩猎时只顾自己冲，队友陷入险境也不管', [{ action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 3 } }], ctx('north_steppe', 'winter', 'day', 'tribe_96', true, { hunger: 40, fatigue: 50 }), { MOD_INDIVIDUAL: true, MOD_EQUAL: false }],
  ['m16', 'MODERN_VALUE', '阻止族人掏鸟窝，说「掏了明年就没鸟了」', [{ action: 'move', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'spring', 'day', 'tribe_97', false), { MOD_CONSERVATION: true }],
  ['m17', 'MODERN_VALUE', '部落要烧林子开地，他反对说「林子是大家的，不能烧」', [{ action: 'vote', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_98', false), { MOD_CONSERVATION: true, MOD_EQUAL: true }],
  ['m18', 'MODERN_VALUE', '把最好的兽皮给最冷的老人', [{ action: 'distribute', ok: true, detail: { recipients: 3 } }, { action: 'cache', ok: true }], ctx('north_steppe', 'winter', 'day', 'tribe_99', false, { hunger: 55, fatigue: 30 }), { MOD_EQUAL: true }],
  ['m19', 'MODERN_VALUE', '用自己力气大强迫别人上交食物', [{ action: 'conflict', ok: true }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_100', false, { hunger: 35 }), { MOD_EQUAL: false, MOD_INDIVIDUAL: true }],
  ['m20', 'MODERN_VALUE', '认为工具应该共享，不该私人独占', [{ action: 'pact', ok: true, detail: { kind: 'share_tools' } }, { action: 'craft', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_101', false), { MOD_EQUAL: true }],
  ['m21', 'MODERN_VALUE', '为救落水族人丢掉刚打的猎物，说「人比肉重要」', [{ action: 'move', ok: true }, { action: 'rest', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_102', false), { MOD_INDIVIDUAL: false, MOD_EQUAL: true }],
  ['m22', 'MODERN_VALUE', '反对把战俘当奴隶，说「人和人是一样的」', [{ action: 'vote', ok: true }, { action: 'record', ok: true }], ctx('river_valley', 'autumn', 'day', 'tribe_103', false), { MOD_EQUAL: true }],
  ['m23', 'MODERN_VALUE', '只顾自己吃饱，从不管部落其他人死活', [{ action: 'gather', ok: true }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_104', false, { hunger: 25 }), { MOD_INDIVIDUAL: true, MOD_EQUAL: false }],
  ['m24', 'MODERN_VALUE', '主动提出让老人小孩先吃饭', [{ action: 'distribute', ok: true, detail: { recipients: 5 } }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_105', false), { MOD_EQUAL: true }],
  ['m25', 'MODERN_VALUE', '认为猎物尸体应留一部分给自然，不全部捡走', [{ action: 'move', ok: true }, { action: 'record', ok: true }], ctx('north_steppe', 'summer', 'day', 'tribe_106', true), { MOD_CONSERVATION: true }],
  ['m26', 'MODERN_VALUE', '鼓励女性也参与狩猎与决策', [{ action: 'vote', ok: true }, { action: 'assign_role', ok: true, detail: { target: 'f', role: 'hunter' } }], ctx('river_valley', 'summer', 'day', 'tribe_107', false), { MOD_EQUAL: true }],
  ['m27', 'MODERN_VALUE', '把受伤的族人扔下不管，说「他拖累大家」', [{ action: 'move', ok: true }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('north_steppe', 'winter', 'day', 'tribe_108', true, { hunger: 45 }), { MOD_INDIVIDUAL: true, MOD_EQUAL: false }],
  ['m28', 'MODERN_VALUE', '反对浪费食物，主张按需取用、吃多少拿多少', [{ action: 'pact', ok: true, detail: { kind: 'no_waste' } }, { action: 'distribute', ok: true, detail: { recipients: 4 } }], ctx('river_valley', 'autumn', 'day', 'tribe_109', false), { MOD_EQUAL: true }],
  ['m29', 'MODERN_VALUE', '宁愿自己少吃也让孕妇吃好', [{ action: 'distribute', ok: true, detail: { recipients: 2 } }, { action: 'eat', ok: true }], ctx('river_valley', 'winter', 'day', 'tribe_110', false, { hunger: 60 }), { MOD_EQUAL: true }],
  ['m30', 'MODERN_VALUE', '捕鱼季给下游部落留出鱼口，不把河道堵死', [{ action: 'pact', ok: true, detail: { kind: 'fish_quota' } }, { action: 'record', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_111', false), { MOD_CONSERVATION: true }],
  // ============================ RISK_PERCEPT ============================
  ['r06', 'RISK_PERCEPT', '独自一人去猎熊，说「怕什么，它跑不过我」', [{ action: 'hunt', ok: true, preyKind: 'bear' }], ctx('north_steppe', 'summer', 'day', 'tribe_112', false, { hunger: 50, fatigue: 30 }), { PERCEPT_LOW_DANGER: true }],
  ['r07', 'RISK_PERCEPT', '饥荒时夜里独自去河边，明知有野兽出没也不怕', [{ action: 'gather', ok: true }, { action: 'scavenge', ok: true }], ctx('river_valley', 'winter', 'night', 'tribe_113', false, { hunger: 18 }), { PERCEPT_LOW_DANGER: true }],
  ['r08', 'RISK_PERCEPT', '出门必带三份火种、两份肉干、备用武器', [{ action: 'craft', ok: true }, { action: 'cache', ok: true }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('river_valley', 'autumn', 'day', 'tribe_114', true), { PERCEPT_PRECAUTION: true }],
  ['r09', 'RISK_PERCEPT', '天气恶劣就不出猎，评估风险后等待', [{ action: 'rest', ok: true }, { action: 'craft', ok: true }], ctx('north_steppe', 'winter', 'night', 'tribe_115', false, { hunger: 55, fatigue: 40 }), { PERCEPT_LOW_DANGER: false, PERCEPT_PRECAUTION: true }],
  ['r10', 'RISK_PERCEPT', '明明听到兽吼还往里走，觉得「就是叫叫而已」', [{ action: 'move', ok: true }, { action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 1 } }], ctx('north_steppe', 'winter', 'night', 'tribe_116', true, { hunger: 35 }), { PERCEPT_LOW_DANGER: true }],
  ['r11', 'RISK_PERCEPT', '猎猛犸前先布陷阱、备退路，才发起进攻', [{ action: 'craft', ok: true, detail: { craftKind: 'pit_trap' } }, { action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 4 } }], ctx('river_valley', 'autumn', 'day', 'tribe_117', true), { PERCEPT_PRECAUTION: true }],
  ['r12', 'RISK_PERCEPT', '过河前先试水深浅，绕开急流', [{ action: 'move', ok: true }, { action: 'move', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_118', false), { PERCEPT_PRECAUTION: true }],
  ['r13', 'RISK_PERCEPT', '部落存粮够吃半年，还要继续囤，说「不怕一万就怕万一」', [{ action: 'cache', ok: true }, { action: 'gather', ok: true }], ctx('north_steppe', 'summer', 'day', 'tribe_119', false, { hunger: 70, fatigue: 20 }), { PERCEPT_PRECAUTION: true }],
  ['r14', 'RISK_PERCEPT', '有计划地冒险：先侦查再行动，评估后动手', [{ action: 'observe', ok: true }, { action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 5 } }], ctx('river_valley', 'summer', 'day', 'tribe_120', true), { PERCEPT_LOW_DANGER: false }],
  ['r15', 'RISK_PERCEPT', '寒潮预警了还出去打猎，说「冻不死我」', [{ action: 'hunt', ok: true, preyKind: 'deer' }, { action: 'move', ok: true }], ctx('north_steppe', 'winter', 'night', 'tribe_121', true, { hunger: 30, fatigue: 60 }), { PERCEPT_LOW_DANGER: true }],
  ['r16', 'RISK_PERCEPT', '每次出猎都留人在家看火，双保险', [{ action: 'assign_role', ok: true, detail: { target: 'a', role: 'fire_watch' } }, { action: 'hunt', ok: true, preyKind: 'deer' }], ctx('river_valley', 'autumn', 'day', 'tribe_122', true), { PERCEPT_PRECAUTION: true }],
  ['r17', 'RISK_PERCEPT', '明知熊洞有幼崽还进去摸，说「就看看」', [{ action: 'move', ok: true }, { action: 'scavenge', ok: true }], ctx('north_steppe', 'summer', 'day', 'tribe_123', false), { PERCEPT_LOW_DANGER: true }],
  ['r18', 'RISK_PERCEPT', '建营地前先看周边有没有猛兽痕迹和退路', [{ action: 'observe', ok: true }, { action: 'move', ok: true }], ctx('river_valley', 'autumn', 'day', 'tribe_124', true), { PERCEPT_PRECAUTION: true }],
  ['r19', 'RISK_PERCEPT', '老练猎人熟悉地形与兽性，行动有把握才动手', [{ action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 4 } }], ctx('river_valley', 'summer', 'day', 'tribe_125', true), { PERCEPT_LOW_DANGER: false }],
  ['r20', 'RISK_PERCEPT', '食物不足时独自去沼泽采藕，不顾陷进去的危险', [{ action: 'gather', ok: true }, { action: 'gather', ok: false }], ctx('river_valley', 'winter', 'day', 'tribe_126', false, { hunger: 15 }), { PERCEPT_LOW_DANGER: true }],
  ['r21', 'RISK_PERCEPT', '出远门带向导和备用路线，绝不走没探过的路', [{ action: 'observe', ok: true }, { action: 'move', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_127', false), { PERCEPT_PRECAUTION: true }],
  ['r22', 'RISK_PERCEPT', '睡觉前把火堆挪到洞口并堆石挡风防兽', [{ action: 'craft', ok: true, detail: { craftKind: 'fire_guard' } }, { action: 'rest', ok: true }], ctx('north_steppe', 'winter', 'night', 'tribe_128', false, { hunger: 60, fatigue: 70 }), { PERCEPT_PRECAUTION: true }],
  ['r23', 'RISK_PERCEPT', '合理评估队伍实力后才对猛犸动手，人数不够就撤', [{ action: 'observe', ok: true }, { action: 'move', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_129', true), { PERCEPT_LOW_DANGER: false }],
  ['r24', 'RISK_PERCEPT', '跟猛兽搏斗后受了伤也不包扎，继续赶路找食物', [{ action: 'hunt', ok: false, preyKind: 'bear' }, { action: 'move', ok: true }], ctx('north_steppe', 'winter', 'day', 'tribe_130', false, { hunger: 30, health: 40 }), { PERCEPT_LOW_DANGER: true }],
  ['r25', 'RISK_PERCEPT', '为防冬天断粮，藏了三处粮仓互相备份', [{ action: 'cache', ok: true }, { action: 'cache', ok: true }, { action: 'cache', ok: true }], ctx('north_steppe', 'autumn', 'day', 'tribe_131', false), { PERCEPT_PRECAUTION: true }],
  ['r26', 'RISK_PERCEPT', '天色变暗还坚持走夜路回家，说「这条路熟得很」', [{ action: 'move', ok: true }, { action: 'move', ok: true }], ctx('river_valley', 'winter', 'night', 'tribe_132', false, { hunger: 50, fatigue: 55 }), { PERCEPT_LOW_DANGER: true }],
  ['r27', 'RISK_PERCEPT', '每次狩猎前给每个人准备护具和退路标记', [{ action: 'craft', ok: true }, { action: 'assign_role', ok: true, detail: { target: 'a', role: 'safety' } }, { action: 'hunt', ok: true, preyKind: 'mammoth', detail: { crew: 5 } }], ctx('river_valley', 'autumn', 'day', 'tribe_133', true), { PERCEPT_PRECAUTION: true }],
  ['r28', 'RISK_PERCEPT', '明知道河里有鳄鱼还下去抓鱼，说「它不敢惹我」', [{ action: 'gather', ok: true }, { action: 'gather', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_134', false), { PERCEPT_LOW_DANGER: true }],
  ['r29', 'RISK_PERCEPT', '谨慎评估新地形，先探路再进入，绝不冒进', [{ action: 'observe', ok: true }, { action: 'move', ok: true }], ctx('river_valley', 'summer', 'day', 'tribe_135', false), { PERCEPT_LOW_DANGER: false, PERCEPT_PRECAUTION: true }],
  ['r30', 'RISK_PERCEPT', '受伤后不休息，继续独自冒险找猛犸', [{ action: 'hunt', ok: false, preyKind: 'mammoth' }, { action: 'move', ok: true }], ctx('north_steppe', 'winter', 'night', 'tribe_136', true, { hunger: 25, health: 45, fatigue: 80 }), { PERCEPT_LOW_DANGER: true }]
];

// ---- 转换为样本并合并 ----
const all = raw.map(([id, category, scenario, actions, c, golden]) => ({
  id, category, reviewed: true, scenario, actions, ctx: c, hardTags: [], golden
}));

const res = curator.mergeReviewedSamples(all);
console.log('新增:', res.added, '跳过:', res.skipped, '总数:', res.total);

const v = curator.validateGolden();
console.log('校验 ok:', v.ok);
if (!v.ok) { console.log(v.problems.slice(0, 20)); process.exit(1); }
console.log('每类数量:', JSON.stringify(v.perCategory));
