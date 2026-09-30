// _verify_f5_video_export.js
// 验证「F5 编年史视频化 + 一键导出」（docs/11 F5）：
//   1) buildVideoPrompt：纯函数——把编年史条目（zh 叙事 + 四格分镜）合成 10 秒豆包视频提示词（岩画风格）
//   2) 世界事件条目（无 zh/无分镜）也能兜底导出
//   3) chronicleVideoPromptCmd：空史册拒绝；注入条目后可导出（【导出·豆包视频提示词】前缀 + 提示词本体）
//   4) 编号参数：找不到 → 明确报错
//   5) 指令层：导出视频 经 command() 可达
//   6) 客户端：.video-export 复制按钮 + 样式就位
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-f5-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });

const chronicle = require('../chronicle');
chronicle.init({});
chronicle.restoreAll();

const world = require('../world');
world.init();

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}

console.log('== 1 buildVideoPrompt 纯函数（远征条目：zh + 四格分镜）==');
const entry = {
  id: 'hunt_1',
  expeditionNo: 7,
  zh: '第七次远征，族人在冻原上寻得长毛象群，掘陷阱、举火惊扰，终猎获一头巨兽，荒原多了一枚赭红手印。',
  comic: {
    status: 'ready',
    panels: [
      { index: 1, captionZh: '第一格 · 荒原侦查·寻迹' },
      { index: 2, captionZh: '第二格 · 地形改造·设伏' },
      { index: 3, captionZh: '第三格 · 博弈惊扰·对峙' },
      { index: 4, captionZh: '第四格 · 狩猎收官·存续' }
    ]
  }
};
const prompt = chronicle.buildVideoPrompt(entry);
ok('含岩画美术风格', prompt.includes('岩画') && prompt.includes('赭红'));
ok('含约十秒与叙事', prompt.includes('十秒') && prompt.includes('叙事') && prompt.includes('第七次远征'));
ok('含四格分镜', prompt.includes('第一格') && prompt.includes('第四格'));
ok('含镜头语言', prompt.includes('镜头缓缓推进'));

console.log('== 2 世界事件条目兜底 ==');
const wp = chronicle.buildVideoPrompt({ text: '一场成功的围猎，荒原记下了这一笔。' });
ok('无 zh/无分镜也能导出', wp.includes('一场成功的围猎') && !wp.includes('分镜：undefined'));

console.log('== 2b 分镜 captionZh 缺失兜底（铁律1零裸数）==');
const entryNoCaption = {
  zh: '一场围猎，荒原记下了这一笔。',
  comic: { panels: [{ index: 1 }, { index: 2 }, { index: 3 }, { index: 4 }] }
};
const promptNoCaption = chronicle.buildVideoPrompt(entryNoCaption);
const beatsPart = promptNoCaption.split('分镜：')[1] || '';
ok('captionZh 缺失时兜底为汉字数字（第一格…第四格）',
  beatsPart.includes('第一格') && beatsPart.includes('第二格') && beatsPart.includes('第三格') && beatsPart.includes('第四格'));
ok('兜底分镜输出无阿拉伯数字（铁律1）', !/[0-9]/.test(beatsPart), beatsPart);

console.log('== 3 导出指令：空史册拒绝 ==');
// T2 起：enterWorld 创建新角色会记一条「新族人降临」世界事件（type:world）。
// 因此"空史册"只能在 enterWorld 之前测——用种子角色 id 直接调命令（命令本身不查在线门禁）。
let res = world.chronicleVideoPromptCmd(world.SEED_PLAYER_ID, '');
ok('空史册被拒（提示先完成狩猎）', res.ok === false && /史册上还没有/.test(res.error), res.error || '');

console.log('== 4 注入条目后可导出 ==');
const r0 = world.enterWorld({ name: '史官', role: 'member' });
const pid = r0.player.id;
chronicle.recordWorldEvent({ type: 'hunt_success', text: '一场成功的围猎，荒原记下了这一笔。' });
res = world.chronicleVideoPromptCmd(pid, '');
ok('导出成功（含前缀 + 提示词本体）', res.ok === true && res.message.includes('【导出·豆包视频提示词】') && res.message.includes('岩画'), (res.error || '').slice(0, 60));
ok('无编号时导最近一笔', /最近一笔远征/.test(res.message), res.message.slice(0, 40));
res = world.chronicleVideoPromptCmd(pid, '99');
ok('编号找不到 → 明确报错', res.ok === false && /没有这一笔/.test(res.error), res.error || '');
res = world.command(pid, '导出视频');
ok('「导出视频」注入后成功', res.ok === true && res.message.includes('【导出·豆包视频提示词】'), (res.error || '').slice(0, 60));

console.log('== 5 客户端复制按钮 ==');
const appJs = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'app.js'), 'utf8');
ok('app.js 有 video-export 渲染', /video-export/.test(appJs));
ok('app.js 有复制逻辑（clipboard 回退）', /navigator\.clipboard|execCommand\('copy'\)/.test(appJs));
const css = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'style.css'), 'utf8');
ok('style.css 有 .video-export 样式', /\.video-export/.test(css));

console.log(`F5 编年史视频化验证：${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
