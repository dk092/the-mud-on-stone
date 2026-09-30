'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vpFs = require('fs');
const _vpOs = require('os');
const _vpPath = require('path');
const _vpSandbox = _vpFs.mkdtempSync(_vpPath.join(_vpOs.tmpdir(), 'mud-deploy-'));
process.env.MUD_DATA_DIR = _vpSandbox;
process.on('exit', () => { try { _vpFs.rmSync(_vpSandbox, { recursive: true, force: true }); } catch {} });

// _verify_deploy.js —— 部署形态（P0-1）防线
// ----------------------------------------------------------------------
// 要防的事：整片荒原都在 `server/.data` 一个目录里。容器/云平台上它若落在**临时盘**，
//   一次重新部署 / 缩容到零 / 实例被回收就全部归零 —— 对"1:1 真实时间、因果如实流逝"
//   的游戏，这等于世界重置。
//
// 本文件钉住"镜像形态"这件事（云平台上的点选没法测，但代码/配置侧必须自证）：
//   ① 镜像声明了数据卷，且 MUD_DATA_DIR 与卷路径**一致**（不一致 = 静默存到别处）
//   ② 镜像**不含** live 数据（.dockerignore 排除 .data，避免把某次的世界烤进镜像）
//   ③ 启动时把数据目录打出来（运维一眼能看到它落在哪）
//   ④ 数据根解析真的听 MUD_DATA_DIR（**行为**测，不是看源码）

const { dataRoot } = require('../_dataRoot');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
const ROOT = _vpPath.join(__dirname, '..', '..');
const read = (p) => _vpFs.readFileSync(_vpPath.join(ROOT, p), 'utf8');

// ======================================================================
console.log('== 1. Dockerfile：数据卷声明 ==');
{
  const df = read('Dockerfile');
  const mVol = df.match(/VOLUME\s*\[([^\]]*)\]/);
  ok('声明了 VOLUME', !!mVol, '没找到 VOLUME —— 容器可写层是临时的，重新部署即丢数据');
  const vols = mVol ? mVol[1].split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : [];
  ok('VOLUME 里包含数据目录 /app/server/.data', vols.includes('/app/server/.data'), JSON.stringify(vols));

  const mEnv = df.match(/ENV\s+MUD_DATA_DIR\s*=\s*(\S+)/);
  ok('设置了 MUD_DATA_DIR', !!mEnv, '没设 ⇒ 数据会落到镜像层里，随实例消失');
  const envDir = mEnv ? mEnv[1].trim() : '';
  ok('MUD_DATA_DIR 与 VOLUME 路径**一致**（不一致 = 静默存到卷外面）',
    !!envDir && vols.includes(envDir), `MUD_DATA_DIR=${envDir} VOLUME=${JSON.stringify(vols)}`);

  ok('CMD 启动的是 server/index.js', /CMD\s*\[[^\]]*server\/index\.js/.test(df));
  ok('EXPOSE 了端口', /EXPOSE\s+\d+/.test(df));
}

// ======================================================================
console.log('== 2. 镜像里不该有 live 数据 ==');
{
  const di = read('.dockerignore');
  ok('.dockerignore 排除了 server/.data（否则把某一次的世界烤进镜像）',
    /^server\/\.data\/?$/m.test(di) || /server\/\.data/.test(di));
  const gi = read('.gitignore');
  ok('.gitignore 排除了 server/.data/（存档不进仓库）', /server\/\.data\/?/.test(gi));
  ok('.dockerignore 排除了 node_modules（镜像体积与宿主机二进制污染）', /node_modules/.test(di));
}

// ======================================================================
console.log('== 3. dataRoot：真的听 MUD_DATA_DIR（行为测） ==');
{
  ok('MUD_DATA_DIR 生效（当前指向沙箱）', dataRoot() === _vpSandbox, dataRoot());

  const saved = process.env.MUD_DATA_DIR;
  delete process.env.MUD_DATA_DIR;
  const def = dataRoot();
  process.env.MUD_DATA_DIR = saved;
  ok('未设 MUD_DATA_DIR 时默认落 server/.data', def === _vpPath.join(ROOT, 'server', '.data'), def);
  ok('恢复后仍指向沙箱（没有副作用）', dataRoot() === _vpSandbox);
}

// ======================================================================
console.log('== 4. 启动横幅：运维要能一眼看到数据落在哪 ==');
{
  const srcIndex = read('server/index.js');
  ok('启动时打印了数据目录', /数据目录: \$\{_dataRoot\(\)\}/.test(srcIndex));
  ok('横幅明确点出"持久存储"，否则重新部署会归零', /持久存储|整片荒原归零/.test(srcIndex));
  ok('横幅同时提醒实例数必须锁死（P0-2 的部署侧）', /实例数上限必须锁死/.test(srcIndex));
}

console.log(`\n== _verify_deploy: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
