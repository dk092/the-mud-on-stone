// _verify_f10_landmarks.js
// 验证「F10 地标坐标 + 标准地图」（docs/10/04·05）：
//   1) world.state.landmarks 六大地标齐全（白骨河谷/双乳丘/西风岩画/东坡松林/古战场/长白余脉）
//   2) 查看地标：每个地标给「名」+ 方位词 + 距离词 + 残片，整段无坐标数字（铁律 1）
//   3) 站在地标正上方 → 该地标报"不远的一段路"
//   4) 指令层可达：「查看地标 / 地标」经 command() 到达
//   5) 标准地图资产在 client 静态区（前端可展示 /map-standard.svg）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f10-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const world = require('../world');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

const r = world.enterWorld({ name: '匠', role: 'member' });
const pid = r.player.id;
const p = world.state.players.get(pid);
p.online = true;

console.log('== 1 六大地标齐全（docs/10/04 §一）==');
const NAMES = ['白骨河谷', '双乳丘', '西风岩画', '东坡松林', '古战场', '长白余脉'];
ok('landmarks 层 6 个', (world.state.landmarks || []).length === 6, `实际 ${world.state.landmarks.length}`);
for (const nm of NAMES) {
  ok(`地标在册：${nm}`, world.state.landmarks.some(l => l.name === nm));
}

console.log('== 2 查看地标：方位词 + 距离词 + 残片，无坐标数字 ==');
const NO_DIGIT = /[0-9]/;
p.x = 1100; p.y = 1240;   // 南境主洞：长白余脉(300,1200)在西、东坡松林(2100,780)在北偏东
let res = world.landmarkListCmd(pid);
ok('指令返回 scout 面板', res.ok === true && res.action === 'scout' && Array.isArray(res.lines));
ok('列出全部 6 个地标', res.lines.length === 6, `lines=${res.lines.length}`);
let allOk = true;
for (const nm of NAMES) {
  const line = res.lines.find(l => l.includes('「' + nm + '」'));
  if (!line) { allOk = false; ok(`条目在列：${nm}`, false); continue; }
  const hasDir = /(北方|东北方|西北方|东方|西方|南方|东南方|西南方)/.test(line);
  const hasDist = /不远的一段路|挺长一段路|很远的一段路|不知多远的一段路/.test(line);
  const noDigits = !NO_DIGIT.test(line);
  ok(`条目完整：${nm}（方向+距离+无数字）`, hasDir && hasDist && noDigits, line);
  if (!(hasDir && hasDist && noDigits)) allOk = false;
}
ok('六条目全部含方向词与距离词且无数字', allOk);
const west = res.lines.find(l => l.includes('长白余脉'));
ok('长白余脉方向合理（含西方）', /西/.test(west), west);
const east = res.lines.find(l => l.includes('东坡松林'));
ok('东坡松林方向合理（含北或东）', /北|东/.test(east), east);

console.log('== 3 站在地标正上方 → 报"不远的一段路" ==');
const bg = world.state.landmarks.find(l => l.name === '白骨河谷');
p.x = bg.x; p.y = bg.y;
res = world.landmarkListCmd(pid);
const nearLine = res.lines.find(l => l.includes('白骨河谷'));
ok('正上方地标报"不远的一段路"', /不远的一段路/.test(nearLine), nearLine);

console.log('== 4 指令层可达 ==');
p.x = 1100; p.y = 1240;
let c = world.command(pid, '查看地标');
ok('「查看地标」经 command() 可达', c.ok === true && c.lines && c.lines.length === 6, c.error || '');
c = world.command(pid, '地标');
ok('「地标」经 command() 可达', c.ok === true && c.lines && c.lines.length === 6, c.error || '');

console.log('== 5 标准地图资产（前端可展示）==');
const svgPath = path.join(__dirname, '..', '..', 'client', 'map-standard.svg');
ok('client/map-standard.svg 存在', fs.existsSync(svgPath), svgPath);
if (fs.existsSync(svgPath)) {
  const svg = fs.readFileSync(svgPath, 'utf8');
  ok('SVG 含比例尺与指北（docs/10/05 定稿要素）', /比例尺/.test(svg) && /北/.test(svg));
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'index.html'), 'utf8');
  ok('前端有「查看地图」按钮', /id="map-btn"/.test(html));
  const appJs = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'app.js'), 'utf8');
  ok('前端按钮打开 /map-standard.svg', /map-standard\.svg/.test(appJs));
}

console.log(`F10 地标+标准图验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
