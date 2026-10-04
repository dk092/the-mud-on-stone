'use strict';
// _verify_civilization_legacy.js —— L2：文明档案冻结移交（docs/00-服务器史诗/文明落地方案 §3）
//   ① freezeLegacy 生成 §3.1 结构档案（calendar/observation/authority/playerLegacy）
//   ② 完整版 vs 默认档案兜底（stage≥3 → 完整；否则伏羲传说版）
//   ③ 1 对 1 铁律：已冻结拒绝重复冻结；force 可覆盖
//   ④ playerLegacy 写入接口 + 进档案
//   ⑤ legacy 只读（readLegacy 读回一致）；⑥ 数字纪律（汉字段无阿拉伯数字）
const fs = require('fs');
const os = require('os');
const path = require('path');

// 独立数据目录沙箱，避免污染真实世界存档
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'civlegacy_'));
process.env.MUD_DATA_DIR = sandbox;
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (e) {} });

const civilization = require('../civilization');
const cal = require('../calendar');

let fails = 0;
function ok(name, cond, extra) {
  if (cond) console.log(`  ✓ ${name}`);
  else { fails++; console.log(`  ✗ FAIL: ${name} ${extra == null ? '' : '— ' + extra}`); }
}

console.log('== 1. freezeLegacy 生成 §3.1 结构 ==');
{
  const r = civilization.freezeLegacy('验证沙箱：时代更迭');
  ok('freeze ok', r.ok === true, JSON.stringify(r));
  ok('档案文件已落盘', fs.existsSync(civilization.LEGACY_FILE));
  const legacy = civilization.readLegacy();
  ok('readLegacy 读回非空', legacy && legacy.legacy, JSON.stringify(legacy && legacy.legacy && legacy.legacy.era));
  ok('calendar 字段齐（双轨历/常数）',
    legacy.legacy.calendar.system === '双轨历' &&
    Math.abs(legacy.legacy.calendar.civilTrackDays - cal.Y) < 1e-9 &&
    Math.abs(legacy.legacy.calendar.lunarTrackDays - cal.M) < 1e-9 &&
    Math.abs(legacy.legacy.calendar.driftPerYear - cal.DRIFT) < 1e-9 &&
    legacy.legacy.calendar.metonicYears === 19 &&
    legacy.legacy.calendar.ropeYear12 === 12 && legacy.legacy.calendar.ropeYear13 === 13,
    JSON.stringify(legacy.legacy.calendar));
  ok('observation 双窗口 + 双天赋', legacy.legacy.observation.duskOpen === true && legacy.legacy.observation.dawnElite === true &&
    legacy.legacy.observation.twoTalentTracks.length === 2, JSON.stringify(legacy.legacy.observation));
  ok('authority 字段齐', legacy.legacy.authority.holder && legacy.legacy.authority.power && Array.isArray(legacy.legacy.authority.knowledgeLayers));
  ok('playerLegacy 字段存在', legacy.legacy.playerLegacy && typeof legacy.legacy.playerLegacy === 'object');
  ok('冻结时间戳记录', civilization.eraFrozen() !== null);
}

console.log('== 2. 完整版 vs 默认档案兜底 ==');
{
  // 上面 freeze 时默认单元 stage=1（未到农耕）→ 兜底版（旧石器狩猎）
  const l1 = civilization.readLegacy();
  ok('stage<3 → 兜底版（旧石器狩猎 + 伏羲传说）',
    l1.complete === false && l1.legacy.era === '旧石器狩猎' && l1.legacy.authority.holder === '伏羲（传说）',
    JSON.stringify({ complete: l1.complete, era: l1.legacy.era }));
  // 翻到农耕（stage≥3）→ 完整版（畴人 + 研究层）
  civilization.setStage(3, '验证：翻到农耕');
  const r4 = civilization.freezeLegacy('验证：农耕完整版', { force: true });
  const l2 = civilization.readLegacy();
  ok('stage≥3 → 完整版（农耕初期 + 畴人 + 研究层）',
    r4.ok === true && l2.complete === true && l2.legacy.era === '农耕初期' &&
    l2.legacy.authority.holder === '畴人' && l2.legacy.authority.knowledgeLayers.length === 2,
    JSON.stringify({ complete: l2.complete, era: l2.legacy.era, holder: l2.legacy.authority.holder }));
}

console.log('== 3. 1 对 1 铁律：已冻结拒绝重复冻结 ==');
{
  const r2 = civilization.freezeLegacy('再来一次');
  ok('重复冻结被拒', r2.ok === false && /已冻结/.test(r2.reason), JSON.stringify(r2));
  const r3 = civilization.freezeLegacy('覆盖', { force: true });
  ok('force 允许覆盖', r3.ok === true);
}

console.log('== 4. playerLegacy 写入接口 + 进档案 ==');
{
  const w = civilization.setPlayerLegacy('守夜岗传统', '玩家X持续守夜N夜→夜间校验者传承');
  ok('setPlayerLegacy ok', w.ok === true);
  ok('playerLegacy 查询回读', civilization.playerLegacy()['守夜岗传统'] === '玩家X持续守夜N夜→夜间校验者传承');
  const r = civilization.freezeLegacy('含玩家遗产', { force: true });
  ok('覆盖冻结后 playerLegacy 进档案', r.ok === true && civilization.readLegacy().legacy.playerLegacy['守夜岗传统'] !== undefined);
}

console.log('== 5. legacy 只读（不随文明状态漂移）==');
{
  const snap = JSON.stringify(civilization.readLegacy());
  civilization.setStage(2, '验证：翻档'); // 冻结后翻档不影响已冻结档案
  ok('冻结后翻档，档案不变', JSON.stringify(civilization.readLegacy()) === snap);
}

console.log('== 6. 数字纪律（档案汉字段无阿拉伯数字）==');
{
  const src = fs.readFileSync(civilization.LEGACY_FILE, 'utf8');
  const legacy = JSON.parse(src);
  const walk = (obj, pathStr) => {
    if (typeof obj === 'string') {
      if (/[\u4e00-\u9fff]/.test(obj) && /\d/.test(obj)) return [pathStr + '=' + obj];
      return [];
    }
    if (obj && typeof obj === 'object') {
      const hits = [];
      for (const k of Object.keys(obj)) hits.push(...walk(obj[k], pathStr + '.' + k));
      return hits;
    }
    return [];
  };
  const hits = walk(legacy, 'legacy');
  ok('档案内无"中文+阿拉伯数字"混合字段', hits.length === 0, hits.join(' | '));
}

console.log(fails ? `\nCIVILIZATION_LEGACY: ${fails} FAILED ❌` : '\nCIVILIZATION_LEGACY: ALL PASS ✅');
process.exit(fails ? 1 : 0);
