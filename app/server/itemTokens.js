'use strict';
// ======================================================================
// itemTokens.js — 物品命名 Token 层（M02，契约冻结 2026-10-04）
// ----------------------------------------------------------------------
// 【契约（Organizer 冻结，A/B 两个子任务按此实现，勿改导出面）】
//   1. 物品 key = 'item:' + item.uid，沿用既有 'kind:key' 体系：
//      observe-dedup 的 tokenFor / objectToken / renameObject / privateName
//      天然按此 key 工作，无需改 observe-dedup。
//   2. uid 在物品**创建 / 老档加载**时由 world 层幂等赋值（本模块只提供分配器，
//      不主动写世界状态）；稳定唯一、跨重启不碰撞。
//   3. 系统默认名 = 石器时代物品的自然叫法：label 字段优先（食物/鞣皮自带），
//      其次按 type/kind 词典，兜底 type/kind 原值。
//   4. 物品命名链：私人名（observation.renames，随玩家存档）> 系统默认名。
//      族群名链（state.objectNames）由 world.effectiveNameFor 全链处理；
//      本模块是叶子，只提供"私人 > 系统"的只读解析（供 scout 等无环消费方）。
// 【纪律】纯数据/文本层：不落盘额外文件；不产生阿拉伯数字文案（铁律 8）。
// ======================================================================

const observeDedup = require('./observe-dedup');

// —— uid 分配：时间戳36进制 + 进程内递增序列 ——
//   跨重启不碰撞：进程重启后 _seq 归零，但 Date.now() 继续前进，组合仍全局唯一。
let _seq = 0;
function nextItemUid() {
  _seq = (_seq + 1) % 1296; // 36×36 空间，单毫秒内至多 1296 个新物品
  return Date.now().toString(36) + '-' + _seq.toString(36);
}

/** 幂等：已有 uid 保留，否则分配（返回 uid；item 为 null 时返回 null） */
function ensureItemUid(item) {
  if (!item || typeof item !== 'object') return null;
  if (!item.uid) item.uid = nextItemUid();
  return item.uid;
}

// —— 系统默认名词典（石器时代物品的自然叫法，纯汉字，无数值） ——
const TYPE_NAME = {
  stone_axe: '石斧',
  stone_spear: '石矛',
  raw_hide: '生兽皮',
  tanned_hide: '鞣制软皮',
  hide: '兽皮',
  food: '食物',
  spring: '清水',
};

/**
 * 物品系统默认名：label 优先（食物/鞣皮/衣物自带），其次按 kind/type 词典，兜底原值。
 * @param {object} item inventory 条目
 * @returns {string}
 */
function systemItemLabel(item) {
  if (!item || typeof item !== 'object') return '物件';
  if (item.label && typeof item.label === 'string' && item.label.trim()) return item.label.trim();
  if (item.kind && TYPE_NAME[item.kind]) return TYPE_NAME[item.kind];
  if (item.type && TYPE_NAME[item.type]) return TYPE_NAME[item.type];
  return item.kind || item.type || '物件';
}

/**
 * 物品对外显示名（只读，无副作用）：私人名 > 系统默认名。
 *   · 不分配 uid（侦察等纯投影调用方不得写世界状态）：无 uid 的条目只给系统名。
 *   · 族群名链不在本模块（world.effectiveNameFor 负责全链，供观察输出用）。
 * @param {object} player 观察者（存有 observation 的玩家）
 * @param {object} item   inventory 条目（须带 uid 才有私人名可查）
 * @returns {string}
 */
function itemDisplayName(player, item) {
  if (!item || typeof item !== 'object') return '物件';
  if (!item.uid) return systemItemLabel(item);
  const priv = observeDedup.privateName(player, 'item:' + item.uid);
  return priv || systemItemLabel(item);
}

module.exports = { ensureItemUid, systemItemLabel, itemDisplayName, nextItemUid, TYPE_NAME };
