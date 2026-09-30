'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离（AGENTS.md §3.3） ——
const _vaFs = require('fs');
const _vaOs = require('os');
const _vaPath = require('path');
const _vaSandbox = _vaFs.mkdtempSync(_vaPath.join(_vaOs.tmpdir(), 'mud-adm-'));
process.env.MUD_DATA_DIR = _vaSandbox;
process.on('exit', () => { try { _vaFs.rmSync(_vaSandbox, { recursive: true, force: true }); } catch {} });

// _verify_admin_auth.js —— 运营后台鉴权（P0-4）防线
// ----------------------------------------------------------------------
// 【原来的洞】没配 MUD_ADMIN_TOKEN 时"只放行回环"，判据取自 `req.ip`：
//   · 开了 trust proxy ⇒ `req.ip` 来自 **X-Forwarded-For**，客户端可伪造 `127.0.0.1`；
//   · 没开 trust proxy 时，若反向代理与容器同 host network，socket 真实对端**就是** 127.0.0.1。
//   两条都通向"公网无令牌进后台"。而后台能改 hosting.policy（决定离线角色死不死）、
//   翻时代门禁、踢人、全服广播 —— 上线检查里最高危的一条。
//
// 【现在钉住两件事】
//   ① 回环判据只看 **socket 的真实对端**，`req.ip` / `X-Forwarded-For` 一律不参与；
//   ② 监听非回环且未配令牌 ⇒ **生成一次性令牌，等于 fail-closed**（不再默认放行本机）。
//
// 【为什么这里能测而 lock 那边要注入】express 的 handler 可以传**构造出来的 req**，
//   不需要真的起服务；`mount` 也可以挂到一个"只记录注册了什么路由"的假 app 上。

const admin = require('../admin');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ::  ' + extra : '')); }
}
/** 造一个 express 风格的 req：socket 对端与代理头可以分别设定（这正是要区分的东西）。 */
function fakeReq({ peer, ip, xff, token, query } = {}) {
  const headers = {};
  if (xff !== undefined) headers['x-forwarded-for'] = xff;
  if (token !== undefined) headers['x-admin-token'] = token;
  return {
    socket: { remoteAddress: peer },
    ip,
    query: query || {},
    get: (k) => headers[String(k).toLowerCase()]
  };
}
/** 假 app：只记录注册了哪些路由 */
function fakeApp() {
  const routes = [];
  return {
    routes,
    get: (p) => routes.push('GET ' + p),
    post: (p) => routes.push('POST ' + p)
  };
}
function withEnv(env, fn) {
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  const warn = [];
  const ow = console.warn;
  // ⚠️ 只截 console.warn（mount 的令牌横幅走 warn）；**绝不截 console.log**——
  //    否则 ok() 自己的输出会被吞掉，看起来"这一节一条都没跑"。
  console.warn = (...a) => warn.push(a.join(' '));
  try { fn(warn); } finally {
    console.warn = ow;
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

// ======================================================================
console.log('== 1. isLoopbackHost：什么才算"这个端口没对外开" ==');
{
  const L = admin.isLoopbackHost;
  ok('127.0.0.1 → 回环', L('127.0.0.1') === true);
  ok('127.0.0.5 → 回环（整个 127/8 都是）', L('127.0.0.5') === true);
  ok('localhost → 回环', L('localhost') === true);
  ok('::1 → 回环', L('::1') === true);
  ok('0.0.0.0 → **不是**回环（容器必用，默认路径）', L('0.0.0.0') === false);
  ok(':: → 不是回环', L('::') === false);
  ok('10.0.0.1 → 不是回环', L('10.0.0.1') === false);
  ok('空值 → 不是回环（保守）', L('') === false && L(undefined) === false);
}

// ======================================================================
console.log('== 2. peerAddress：只认 socket 的真实对端，代理头一律不看 ==');
{
  const req = fakeReq({ peer: '203.0.113.9', ip: '127.0.0.1', xff: '127.0.0.1, 10.1.1.1' });
  ok('★ 伪造 X-Forwarded-For / req.ip 都无效，取到的是真实对端',
    admin.peerAddress(req) === '203.0.113.9', admin.peerAddress(req));
  ok('::ffff:127.0.0.1（IPv4-mapped）归一成 127.0.0.1',
    admin.peerAddress(fakeReq({ peer: '::ffff:127.0.0.1' })) === '127.0.0.1');
  ok('::1 归一成 127.0.0.1', admin.peerAddress(fakeReq({ peer: '::1' })) === '127.0.0.1');
  ok('没有 socket 信息时返回空串（不误判成回环）', admin.peerAddress({}) === '');
}

// ======================================================================
console.log('== 3. decideAuth：八条分支（纯函数，确定性） ==');
{
  const D = admin.decideAuth;
  ok('配了令牌 + 令牌正确 → 放行(token)',
    JSON.stringify(D({ configuredToken: 's3cret', peer: '203.0.113.9', gotToken: 's3cret' }))
    === JSON.stringify({ allow: true, via: 'token' }));
  ok('配了令牌 + 令牌错误 → 拒绝(bad-token)',
    D({ configuredToken: 's3cret', peer: '203.0.113.9', gotToken: 'wrong' }).reason === 'bad-token');
  ok('配了令牌 + 没带令牌 → 拒绝',
    D({ configuredToken: 's3cret', peer: '127.0.0.1' }).allow === false);
  ok('一次性令牌 + 正确 → 放行(ephemeral)',
    D({ ephemeralToken: 'a'.repeat(32), peer: '203.0.113.9', gotToken: 'a'.repeat(32) }).via === 'ephemeral');
  ok('一次性令牌 + 错误 → 拒绝(need-ephemeral)',
    D({ ephemeralToken: 'a'.repeat(32), peer: '203.0.113.9', gotToken: 'x' }).reason === 'need-ephemeral');

  ok('监听回环 + 对端回环 + 无令牌 → 放行(loopback)',
    D({ loopbackBind: true, peer: '127.0.0.1' }).via === 'loopback');
  ok('监听回环 + 对端远端 + 无令牌 → 拒绝',
    D({ loopbackBind: true, peer: '203.0.113.9' }).reason === 'remote-on-loopback-bind');

  ok('★ 监听 0.0.0.0 + 对端是 127.0.0.1 + 无令牌 → **拒绝**（这就是原洞的堵法）',
    D({ loopbackBind: false, peer: '127.0.0.1' }).allow === false,
    JSON.stringify(D({ loopbackBind: false, peer: '127.0.0.1' })));
  ok('监听 0.0.0.0 + 对端远端 + 无令牌 → 拒绝(no-token-public-bind)',
    D({ loopbackBind: false, peer: '203.0.113.9' }).reason === 'no-token-public-bind');
}

// ======================================================================
console.log('== 4. mount 的真实行为（挂在假 app 上，看它设了什么状态） ==');
{
  // 4.1 公网监听 + 未配令牌 ⇒ 生成一次性令牌（fail-closed）
  withEnv({ MUD_ADMIN_TOKEN: undefined, MUD_ADMIN_DISABLE: undefined }, (warn) => {
    const app = fakeApp();
    admin.mount(app, null, { host: '0.0.0.0', port: 3000 });
    ok('路由确实挂上了（>0 条）', app.routes.length > 0, app.routes.join(','));
    const text = warn.join('\n');
    const m = text.match(/[0-9a-f]{32}/);
    ok('启动日志里打出了一枚一次性令牌', !!m, m ? m[0] : '（没找到 32 位十六进制）');
    ok('启动日志警告了要配 MUD_ADMIN_TOKEN', /MUD_ADMIN_TOKEN/.test(text));
    if (m) {
      ok('拿这枚令牌 → 放行（哪怕对端是远端）',
        admin.allow(fakeReq({ peer: '203.0.113.9', token: m[0] })) === true);
      ok('不带令牌 → 拒绝', admin.allow(fakeReq({ peer: '203.0.113.9' })) === false);
    }
    ok('★ 对端是 127.0.0.1 也不放行（监听 0.0.0.0 时回环不是安全边界）',
      admin.allow(fakeReq({ peer: '127.0.0.1' })) === false);
  });

  // 4.2 配了令牌 ⇒ 走令牌，不打一次性令牌
  withEnv({ MUD_ADMIN_TOKEN: 's3cret', MUD_ADMIN_DISABLE: undefined }, (warn) => {
    const app = fakeApp();
    admin.mount(app, null, { host: '0.0.0.0', port: 3000 });
    ok('配了令牌 → 正确令牌放行', admin.allow(fakeReq({ peer: '203.0.113.9', token: 's3cret' })) === true);
    ok('配了令牌 → 错误令牌拒绝', admin.allow(fakeReq({ peer: '203.0.113.9', token: 'nope' })) === false);
    ok('配了令牌 → 回环且不带令牌也拒绝（不再有"本机免令牌"后门）',
      admin.allow(fakeReq({ peer: '127.0.0.1' })) === false);
    ok('不再打一次性令牌横幅', !/[0-9a-f]{32}/.test(warn.join('\n')));
  });

  // 4.3 监听回环 + 未配令牌 ⇒ 保留免令牌的本机便利（端口没对外开）
  withEnv({ MUD_ADMIN_TOKEN: undefined, MUD_ADMIN_DISABLE: undefined }, () => {
    const app = fakeApp();
    admin.mount(app, null, { host: '127.0.0.1', port: 3000 });
    ok('监听回环 → 本机免令牌放行', admin.allow(fakeReq({ peer: '127.0.0.1' })) === true);
    ok('监听回环 → 远端仍拒绝', admin.allow(fakeReq({ peer: '203.0.113.9' })) === false);
  });

  // 4.4 总开关
  withEnv({ MUD_ADMIN_TOKEN: undefined, MUD_ADMIN_DISABLE: '1' }, () => {
    const app = fakeApp();
    admin.mount(app, null, { host: '0.0.0.0', port: 3000 });
    ok('MUD_ADMIN_DISABLE=1 → 一条路由都不挂', app.routes.length === 0, app.routes.join(','));
  });
}

// ======================================================================
console.log('== 5. 下线接线：index.js 把监听信息交给了后台 ==');
{
  const srcIndex = _vaFs.readFileSync(_vaPath.join(__dirname, '..', 'index.js'), 'utf8');
  ok('admin.mount 传了 { host, port }（否则无法判断该不该生成令牌）',
    /admin\.mount\(\s*app\s*,\s*io\s*,\s*\{[^}]*host\s*:/.test(srcIndex));
  // 源码层确认没有再拿 req.ip 当鉴权依据
  const srcAdmin = _vaFs.readFileSync(_vaPath.join(__dirname, '..', 'admin.js'), 'utf8');
  ok('admin.js 的鉴权路径不再出现 req.ip',
    !/req\.ip/.test(srcAdmin.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')),
    '（注释里提及不算）');
}

console.log(`\n== _verify_admin_auth: ${pass} passed, ${fail} failed ==`);
process.exit(fail ? 1 : 0);
