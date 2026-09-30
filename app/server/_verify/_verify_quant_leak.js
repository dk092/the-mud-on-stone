'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vdFs = require('fs');
const _vdOs = require('os');
const _vdPath = require('path');
const _vdSandbox = _vdFs.mkdtempSync(_vdPath.join(_vdOs.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = _vdSandbox;
process.on('exit', () => { try { _vdFs.rmSync(_vdSandbox, { recursive: true, force: true }); } catch {} });

// _verify_quant_leak.js - 「裸份」泄漏体检（任务板 2026-09-22 §二点五 N2）
//   背景：铁律 1（无数值化）+ 审计 A3（"份"泄漏）。玩家可见文案里**不许出现"数字 + 份"**，
//   量感一律走 server/quant.js（身体给量感、仓廪只给状态）。
//   两层：
//     ① **出口体检**：驱动真实指令路径（成熟标牌 / 采集回话 / 熏肉缺料 / 刮脂 / 装架），逐个查返回值；
//     ② **源码防线**：静态扫 server/*.js 与 server/commands/*.js 的**字符串字面量**——
//        任何 `数字 + 份` 或 `${…} 份` 都算泄漏。注释里出现的数字不算（那不会发给玩家）。
//   为什么要有第 ② 层：N2 当初只被登记为"harvest 一处"，实际同一类泄漏有 6 处（还有一处藏
//   `manualSteps.hint` 里）。出口体检只能覆盖"想得到要去点的路"，源码防线才能兜住"没想到的那条"。
const world = require('../world');
const carcass = require('../carcass');
const transport = require('../transport');
const civilization = require('../civilization');
const skills = require('../skills');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
/** 「数字 + 份」检测器：与 _verify_smoke §11 同一条口径，另收 `${…} 份` 这种模板拼接 */
const NAKED = /\d\s*份|\$\{[^}]*\}\s*份/;
function noNaked(name, text) {
  const t = Array.isArray(text) ? text.join(' ') : String(text || '');
  ok(name, !NAKED.test(t), t.slice(0, 140));
}

/**
 * 逐字符扫出**字符串字面量**（单/双引号/模板串），并顺手跳过注释。
 * 为什么要自己扫而不直接正则：注释里也会写 `// 不报"要 6 份、你只有 2 份"` 这种话，
 * 拿正则抓引号会把**注释里的举例**误判成泄漏（本条防线第一次跑就踩了）。
 * @returns {Array<{body:string, line:number}>}
 */
function stringLiterals(src) {
  const out = [];
  let i = 0, line = 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') { line++; i++; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch, startLine = line;
      let j = i + 1, body = '';
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') { body += src[j + 1] || ''; j += 2; continue; }
        if (c === quote) break;
        if (c === '\n') line++;
        body += c; j++;
      }
      out.push({ body, line: startLine });
      i = j + 1; continue;
    }
    i++;
  }
  return out;
}

const fakeSocket = { data: {}, emit() {} };
const r = world.enterWorld(fakeSocket, { name: '辰', role: 'member' });
const p = world.state.players.get(r.player.id);
// #28：dried_meat 现为「需被教 + 文明门禁」工艺；解锁后第 3 段才能走到"缺料"分支
civilization.setStage(2, 'verify');
skills.setCraftTaught(p, 'dried_meat');
p.x = 700; p.y = 700; p.task = null; p.craft = null; p.fireTask = null;
p.materials = { pebble: 0, flint: 0, wood: 0, rope: 0, fat: 0, sinew: 0 };
p.inventory = [];

console.log('== 1. 成熟标牌：只给量感，不报"还剩几份" ==');
{
  const at = (stock) => world.describeFoodState({
    subtype: 'berry', stock, lifeCycle: { state: 'ripe', since: 0, nextAt: 0 }
  }).label;
  for (const n of [1, 3, 8, 20, 60]) {
    const label = at(n);
    ok(`枝头余量 ${n} → 文案无裸份（${label}）`, !NAKED.test(label));
  }
  // 单调性：报的量感必须随余量"变大"，否则这张牌就是瞎写的
  const rows = [1, 3, 8, 20].map(at);
  ok('量感随余量单调变化（四个档位互不相同）', new Set(rows).size === rows.length, rows.join(' / '));
}

console.log('== 2. 采集回话：有货 / 采尽 两条分支 ==');
{
  // 造一丛成熟的浆果丛（坐标对齐 harvest 的中心偏移：它量的是 res.x+8, res.y+8）
  const mkBerry = (id, stock) => {
    const res = {
      id, name: '野果丛', subtype: 'berry',
      x: p.x - 8, y: p.y - 8, stock,
      lifeCycle: { state: 'ripe', since: 0, nextAt: 0 }
    };
    world.state.resources.push(res);
    return res;
  };
  const bush1 = mkBerry('r_leak_1', 8);
  const got1 = world.harvest(p.id, { carry: true });
  ok('采集成功（有货）', got1.ok === true, JSON.stringify(got1.error));
  ok('确实走了"还剩"分支（否则这条断言是空的）', /丛中/.test(got1.message || ''), got1.message);
  noNaked('采集回话（连采后仍有货）无裸份', got1.message);
  ok('采走一份后余量确实减少', bush1.stock === 7, 'stock=' + bush1.stock);

  const bush2 = mkBerry('r_leak_2', 1);
  world.state.resources = world.state.resources.filter(x => x !== bush1);   // 否则最近的那丛还是 bush1
  const got2 = world.harvest(p.id, { carry: true });
  ok('采集成功（最后一颗）', got2.ok === true, JSON.stringify(got2.error));
  ok('确实走了"采尽"分支', /采尽/.test(got2.message || ''), got2.message);
  noNaked('采集回话（采尽）无裸份', got2.message);
  ok('采尽后该丛被标记 depleted', bush2.lifeCycle.state === 'depleted', bush2.lifeCycle.state);

  // 收尾：把这两丛挪走，免得干扰后面的段落
  world.state.resources = world.state.resources.filter(x => x !== bush1 && x !== bush2);
}

console.log('== 3. 熏肉缺料：不说"要 6 份、你只有 2 份"，改说量感 ==');
{
  const empty = world.command(p.id, '熏肉');
  ok('无肉时被拒', empty && empty.ok === false, JSON.stringify(empty && empty.ok));
  noNaked('熏肉（身上一块都没有）报错无裸份', empty && empty.error);

  world.addFoodToBag(p, 'meat', '猛犸肉', 2);   // 有 2 份，远不够一批
  const few = world.command(p.id, '熏肉');
  ok('肉不够时被拒', few && few.ok === false, JSON.stringify(few && few.error));
  ok('确实走了"不够"分支', /备足/.test((few && few.error) || ''), few && few.error);
  noNaked('熏肉（只凑得出一点）报错无裸份', few && few.error);
  p.inventory = [];                             // 清干净，别影响后面的段落
}

console.log('== 4. 刮脂：小块状取出物的量词 ==');
{
  p.inventory = [{ type: 'stone_flake', label: '石片', quality: 'fine', wear: 0 }];
  p.life.hunger = 70; p.life.fatigue = 0;
  const c = carcass.spawn({ kind: 'mammoth', x: p.x, y: p.y });
  c.fatScraped = false;
  const fat = world.command(p.id, '刮取兽脂');
  ok('刮脂成功（证明走到了 feedback 那一步）', fat && fat.ok === true, JSON.stringify(fat && fat.error));
  noNaked('刮脂反馈无裸份', fat && fat.lines);
  ok('刮出来的脂真进了身（fat > 0）', (p.materials.fat || 0) > 0, 'fat=' + p.materials.fat);
}

console.log('== 5. 装架：只报"挪了什么"，不报挪了几份 ==');
{
  const t = transport.craft(p, Date.now(), 'fine');   // 造架并自动挂肩
  ok('拖架造好并挂上肩', !!t && transport.attachedOf(p.id) === t);
  world.addFoodToBag(p, 'meat', '猛犸肉', 30);
  world.addFoodToBag(p, 'dried_meat', '肉干', 4);
  const r2 = world.command(p.id, '装架');
  ok('装架成功', r2 && r2.ok === true, JSON.stringify(r2 && r2.error));
  ok('确实走了"挪上皮兜"分支', /挪上皮兜/.test((r2 && r2.lines || []).join('')), (r2 && r2.lines || []).join(' '));
  noNaked('装架叙事无裸份', r2 && r2.lines);
  ok('架上的肉确实变多了', transport.loadSummary(t).meat > 0, JSON.stringify(transport.loadSummary(t)));
}

console.log('== 6. 源码防线：字符串字面量里不许再长出"数字 + 份" ==');
{
  // 白名单（只有一条，且写明理由）：config.describe() 是**给运维/文档看的自述**，不发给玩家
  const SKIP_FILE = { 'config.js': 'describe() 自述只给运维/文档看，不发给玩家' };
  const serverDir = _vdPath.join(__dirname, '..');
  const files = [];
  for (const d of ['', 'commands']) {
    const dir = d ? _vdPath.join(serverDir, d) : serverDir;
    for (const f of _vdFs.readdirSync(dir)) {
      if (!f.endsWith('.js')) continue;
      if (d === '' && SKIP_FILE[f]) continue;
      files.push(_vdPath.join(dir, f));
    }
  }
  const skipVerify = _vdPath.join(serverDir, '_verify') + _vdPath.sep;
  const leaks = [];
  for (const file of files) {
    if (file.startsWith(skipVerify)) continue;
    const src = _vdFs.readFileSync(file, 'utf8');
    for (const lit of stringLiterals(src)) {
      if (!NAKED.test(lit.body)) continue;
      leaks.push(`${_vdPath.basename(file)}:${lit.line}  ${lit.body.slice(0, 60)}`);
    }
  }
  ok('扫到的文件数合理（> 10，确认没扫空）', files.length > 10, 'files=' + files.length);
  ok('源码里没有"数字 + 份"的玩家文案', leaks.length === 0, leaks.join(' | '));
  console.log('     （白名单）' + Object.entries(SKIP_FILE).map(([k, v]) => k + ' — ' + v).join('；'));
}

console.log(`\n== _verify_quant_leak: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
