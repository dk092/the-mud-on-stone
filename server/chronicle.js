// chronicle.js - 对局自动复盘 → 双语编年史记 → AI 四格岩画漫画 异步流水线
//
// 触发规则（强制）：
//   - 仅狩猎成功对局触发完整流水线；
//   - 失败对局仅写简易对局日志（.data/hunt-logs/<huntId>.json），不生成史记/漫画。
//
// 归档：
//   - 史记条目：.data/chronicles/<id>.json（内存 Map + 文件双份）
//   - 漫画图片：.data/chronicles/images/<id>/panel-1..4.<ext>
//   - 远征编号：.data/chronicles/meta.json 自增
//
// 全流程异步（setImmediate 启动 async 任务），不阻塞对局结算。

const fs = require('fs');
const path = require('path');
const persist = require('./store');
const ai = require('./ai');
const { dataRoot } = require('./_dataRoot');

// ============ 存储路径 ============
const DATA_DIR = dataRoot();
const CHRONICLES_DIR = path.join(DATA_DIR, 'chronicles');
const IMAGES_DIR = path.join(CHRONICLES_DIR, 'images');
const HUNT_LOGS_DIR = path.join(DATA_DIR, 'hunt-logs');
const META_FILE = path.join(CHRONICLES_DIR, 'meta.json');

// 内存归档：chronicleId -> entry
const chronicles = new Map();

// 广播回调（由 index.js init 注入；接收 {type, chronicle}）
let broadcast = null;
function init({ onUpdate } = {}) {
  broadcast = onUpdate || null;
  ensureDirs();
}
function emitUpdate(entry) {
  if (broadcast) {
    try { broadcast(entry); } catch (err) { console.warn(`[chronicle] 广播失败：${err.message}`); }
  }
}

function ensureDirs() {
  for (const d of [DATA_DIR, CHRONICLES_DIR, IMAGES_DIR, HUNT_LOGS_DIR]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

// ============ 远征编号自增 ============
function readMeta() {
  try {
    return persist.readJson(META_FILE, '[chronicle] 远征编号') || { nextExpeditionNo: 1 };
  } catch {
    return { nextExpeditionNo: 1 };
  }
}
function writeMeta(meta) {
  persist.writeJsonAtomic(META_FILE, meta, '[chronicle] 远征编号');
}
// 取下一个远征编号并持久化
function nextExpeditionNo() {
  const meta = readMeta();
  const no = meta.nextExpeditionNo || 1;
  meta.nextExpeditionNo = no + 1;
  writeMeta(meta);
  return no;
}

// ============ 持久化 ============
function saveEntry(entry) {
  ensureDirs();
  persist.writeJsonAtomic(path.join(CHRONICLES_DIR, `${entry.id}.json`), entry, `[chronicle] ${entry.id}`);
}

// ============ 世界事件编年史（Level D-1）============
/** 写入一条**世界事件**编年史条目——不走狩猎复盘流水线、没有四格漫画。
 *  用于：猛犸灭绝、种群密度阈值突破、气候大事件等。
 *  @param {object} opts
 *  @param {string} opts.type  事件类型（如 'mammoth_extinct' / 'density_threshold' / 'climate_shift'）
 *  @param {string} opts.text  叙事文案（无数值化铁律，文案里不能有数字）
 *  @param {number} opts.ts    事件发生时间戳（ms）
 *  @param {object} [opts.meta]  线下运营用的 metadata（如 { attribution: {human:45, climate:55} }）
 *  @returns {string} entry.id
 */
function recordWorldEvent({ type, text, ts, meta }) {
  const entry = {
    id: `world_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    kind: 'world_event',
    type: type || 'generic',
    text: text || '(无描述)',
    ts: ts || Date.now(),
    meta: meta || null,
    createdAt: Date.now(),
  };
  chronicles.set(entry.id, entry);
  saveEntry(entry);
  emitUpdate(entry);
  console.log(`[chronicle] 世界事件已归档：${type} — ${text.slice(0, 40)}${text.length > 40 ? '…' : ''}`);
  return entry.id;
}

// ============ 托管大事回声（T2）：按 type+targetId 节流的入史 ============
// 【为什么单独一层】recordWorldEvent 是通用入口（季节/部落/生态大事都走它），
//   而托管完工（修坑 / 搬石球 / 分肉）是高频重复事件——同一口坑一天里反复修好又砸破，
//   同一堆石球一上午卸好几回，同一具尸体几个人轮番分。部落史册不该被这些琐碎刷屏。
//   故在 chronicle 侧加一层「按 type+targetId 节流」：同一类型同一目标在窗口内只记一次。
//   窗口默认一个游戏日（≈二十四小时真实毫秒）；调用方按需传 windowMs 覆盖（测试用）。
// 【不影响老调用方】recordWorldEvent 原样不动；season/new_player 等一次性事件继续直调它。
const TRUSTEE_THROTTLE_DEFAULT_MS = 24 * 3600 * 1000;   // 一个游戏日
const lastTrusteeEvents = new Map();   // key=`${type}:${targetId}` -> 上次入史 ts
function recordTrusteeEvent({ type, text, targetId, ts, meta, windowMs }) {
  if (!type || !targetId) return null;
  const now = ts || Date.now();
  const key = `${type}:${targetId}`;
  const win = (typeof windowMs === 'number' && windowMs >= 0) ? windowMs : TRUSTEE_THROTTLE_DEFAULT_MS;
  const last = lastTrusteeEvents.get(key) || 0;
  if (now - last < win) return null;    // 窗口内已记过 ⇒ 静默跳过
  const id = recordWorldEvent({ type, text, ts: now, meta: meta || null });
  lastTrusteeEvents.set(key, now);
  return id;
}

// ============ 启动恢复 ============
function restoreAll() {
  ensureDirs();
  const files = fs.readdirSync(CHRONICLES_DIR).filter(f => f.endsWith('.json') && f !== 'meta.json');
  for (const f of files) {
    try {
      // 单篇史记损坏不该拖垮整册：readJson 留档 *.corrupt 后返回 null，此处跳过该篇
      const entry = persist.readJson(path.join(CHRONICLES_DIR, f), `[chronicle] ${f}`);
      if (!entry || !entry.id) continue;
      // 进程崩溃在生成中途的条目标记为 interrupted，前端可显示"刻痕中断"
      if (entry.comic && entry.comic.status === 'generating') {
        entry.comic.status = 'interrupted';
      }
      chronicles.set(entry.id, entry);
    } catch (err) {
      console.warn(`[chronicle] 恢复 ${f} 失败：${err.message}`);
    }
  }
  console.log(`[chronicle] 恢复史记 ${chronicles.size} 篇`);
  return chronicles.size;
}

// ============ 查询 ============
function listEntries() {
  // 时序倒序（新远征在前），剥离重字段
  return [...chronicles.values()]
    .sort((a, b) => b.expeditionNo - a.expeditionNo)
    .map(lightEntry);
}
function getEntry(id) {
  return chronicles.get(id) || null;
}
// 对外列表轻量结构（保留漫画展示所需全部字段，仅剥离完整 replay.eventLog）
function lightEntry(e) {
  return {
    id: e.id,
    huntId: e.huntId,
    roomId: e.roomId,
    year: e.year,
    expeditionNo: e.expeditionNo,
    createdAt: e.createdAt,
    durationSec: e.durationSec,
    memberCount: e.memberCount,
    members: e.members,
    herdSize: e.herdSize,
    highlights: e.highlights,
    zh: e.zh,
    en: e.en,
    textSource: e.textSource,
    comic: e.comic
  };
}

// ============ 失败对局：仅简易日志 ============
function logFailedHunt(replay) {
  try {
    ensureDirs();
    const file = path.join(HUNT_LOGS_DIR, `${replay.huntId}.json`);
    persist.writeJsonAtomic(file, {
      huntId: replay.huntId,
      roomId: replay.roomId,
      result: 'failed',
      failReason: replay.failReason,
      startedAt: replay.startedAt,
      endedAt: replay.endedAt,
      durationSec: replay.durationSec,
      members: replay.members,
      tracksFound: replay.stages.scout.tracksFound,
      trapsArmed: replay.stages.prepare.trapsArmed,
      camouflage: replay.stages.prepare.camouflage,
      startleCount: replay.stages.confront.startleCount,
      eventCount: replay.eventLog.length
    }, `[chronicle] 失败对局 ${replay.huntId}`);
    console.log(`[chronicle] 失败对局仅记录日志：${replay.huntId}（${replay.failReason || 'unknown'}）`);
  } catch (err) {
    console.warn(`[chronicle] 失败日志写入失败：${err.message}`);
  }
}

// ============ 成功对局：完整异步流水线 ============
/**
 * 处理一局成功狩猎（异步，不阻塞调用方）
 * @param {object} replay hunt.buildReplay(room) 的输出
 * @returns {object} 立即返回的 pending 条目
 */
function processSuccessfulHunt(replay) {
  const expeditionNo = nextExpeditionNo();
  const id = 'chr_' + replay.huntId.replace(/^hunt_/, '');
  const panels = ai.buildComicPanels(replay);

  const entry = {
    id,
    huntId: replay.huntId,
    roomId: replay.roomId,
    year: '39000BP',
    expeditionNo,
    createdAt: Date.now(),
    durationSec: replay.durationSec,
    memberCount: replay.memberCount,
    members: replay.members,
    herdSize: replay.herd.size,
    highlights: replay.highlights,
    // 轻量复盘摘要（完整 eventLog 不进史记归档，避免膨胀）
    digest: {
      tracksFound: replay.stages.scout.tracksFound,
      trapsArmed: replay.stages.prepare.trapsArmed,
      camouflage: replay.stages.prepare.camouflage,
      startleCount: replay.stages.confront.startleCount,
      herdFinalState: replay.herd.finalState
    },
    zh: null,
    en: null,
    textSource: null,  // 'llm' | 'template'
    comic: {
      status: 'generating',  // generating | ready | failed | interrupted
      panels: panels.map((p, i) => ({
        index: i + 1,
        key: p.key,
        captionZh: p.captionZh,
        captionEn: p.captionEn,
        prompt: p.prompt,
        src: null,
        status: 'pending'  // pending | ready | placeholder
      }))
    }
  };

  chronicles.set(id, entry);
  saveEntry(entry);
  emitUpdate(entry);

  // 异步执行：先文本后四格图片，逐步落盘 + 广播，前端「荒原刻痕生成中...」逐步刷新
  setImmediate(() => runPipeline(entry, replay).catch(err => {
    console.error(`[chronicle] 流水线异常：${err.stack || err.message}`);
  }));

  return entry;
}

async function runPipeline(entry, replay) {
  // 1) 双语编年史记
  try {
    const text = await ai.generateChronicle(replay, entry.expeditionNo);
    entry.zh = text.zh;
    entry.en = text.en;
    entry.textSource = text.source;
    saveEntry(entry);
    emitUpdate(entry);
    console.log(`[chronicle] 史记 ${entry.id} 文本完成（${text.source}）`);
  } catch (err) {
    console.warn(`[chronicle] 史记文本失败：${err.message}`);
  }

  // 2) 四格岩画漫画（逐格生成，失败的格子降级占位图）
  const imgDir = path.join(IMAGES_DIR, entry.id);
  if (!fs.existsSync(imgDir)) fs.mkdirSync(imgDir, { recursive: true });

  let anyOk = false;
  for (const panel of entry.comic.panels) {
    const outNoExt = path.join(imgDir, `panel-${panel.index}`);
    const r = await ai.fetchPanelImage(panel.prompt, outNoExt);
    if (r.ok) {
      panel.status = 'ready';
      anyOk = true;
    } else {
      panel.status = 'placeholder';
    }
    panel.src = `/chronicle-assets/${entry.id}/panel-${panel.index}.${r.ext}`;
    saveEntry(entry);
    emitUpdate(entry);
    console.log(`[chronicle] ${entry.id} 第 ${panel.index} 格完成（${panel.status}）`);
  }
  entry.comic.status = anyOk ? 'ready' : 'failed';
  saveEntry(entry);
  emitUpdate(entry);
  console.log(`[chronicle] 流水线完成 ${entry.id}，远征编号 ${entry.expeditionNo}`);
}

// ============ F5 编年史视频化（docs/11 F5）============
// 编年史只记"可文生视频的关键节点"（狩猎成功对局才触发流水线，见本文件头部触发规则）；
// 导出 = 把一篇远征做成 10 秒豆包视频提示词（复用 ai.js 岩画美术语言；中文化，方便直接粘贴）。
const VIDEO_STYLE_ZH = '旧石器时代岩画质感动画短片，约十秒：赭红、炭黑、土黄矿物颜料，粗粝手绘岩画线条，原始人剪影与长毛象，冰期冻原，大地色调，无文字、无现代物件';
const CN_PANEL_NUM = ['', '一', '二', '三', '四']; // 四格漫画 index 1-4 → 汉字（铁律1零裸数）
function buildVideoPrompt(entry) {
  const story = (entry && entry.zh) ? entry.zh : (entry && entry.text) || '(编年史待成文)';
  const panels = (entry && entry.comic && entry.comic.panels) || [];
  const beats = panels.length ? panels.map(px => px.captionZh || '第' + (CN_PANEL_NUM[px.index] || px.index) + '格').join('；') : '';
  return VIDEO_STYLE_ZH + '。叙事：' + story + (beats ? '。分镜：' + beats : '') + '。镜头缓缓推进，风掠过冻原，兽群惊动，尘埃扬起。';
}

module.exports = {
  init,
  buildVideoPrompt,
  restoreAll,
  processSuccessfulHunt,
  logFailedHunt,
  listEntries,
  getEntry,
  // —— Level D-1：世界事件编年史 ——
  recordWorldEvent,
  // —— T2：托管大事回声（按 type+targetId 节流）——
  recordTrusteeEvent,
  IMAGES_DIR
};
