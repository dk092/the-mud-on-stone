// _verify_identity_rest.js — 登录 REST 的 HTTP 集成验证（真起服务）
// 覆盖：GET / → 工作室（B 方案主登录界面）；POST /api/identity/probe|claim 全语义。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-rest-verify-'));
const PORT = 43197;   // 高位端口，降低与本地开发进程冲突概率
const TEST_KEY = 'test-identity-94a7f268bd3c11ef91b50242ac130003';

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.error('  ✗ ' + msg); } }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      MUD_DATA_DIR: SANDBOX,
      PORT: String(PORT),
      MUD_ADMIN_DISABLE: '1'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});

  try {
    // 健康轮询（world.init 在沙箱首跑要一会儿）
    let up = false;
    for (let i = 0; i < 80 && child.exitCode === null; i++) {
      try {
        const r = await fetch('http://127.0.0.1:' + PORT + '/health');
        if (r.ok) { up = true; break; }
      } catch (e) {}
      await sleep(250);
    }
    ok(up, '服务器在端口 ' + PORT + ' 健康可用');

    const base = 'http://127.0.0.1:' + PORT;

    // 1) GET / → 工作室（B 方案：根路径 = 主登录界面）
    const root = await fetch(base + '/');
    const rootText = await root.text();
    ok(root.status === 200 && rootText.includes('工作室'), 'GET / 返回工作室页（根路径主登录界面）');

    // 2) POST /api/identity/claim {token:null} → 新建随机密钥 + testKey 下发
    const c1 = await fetch(base + '/api/identity/claim', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: null })
    });
    const j1 = await c1.json();
    ok(j1.ok === true && typeof j1.token === 'string' && j1.token.length > 0, 'claim(null) 返回新建随机密钥');
    ok(j1.testKey === TEST_KEY, 'claim 下发测试密钥（config.test.enabled=true）');
    ok(j1.living === null && Array.isArray(j1.deceased), '新身份 living=null、deceased 为数组');

    // 3) POST /api/identity/probe 未知 → exists:false + 明说（不建号）
    const p1 = await fetch(base + '/api/identity/probe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'id_unknown_never_seen_xyz' })
    });
    const jp1 = await p1.json();
    ok(jp1.ok === true && jp1.exists === false && typeof jp1.message === 'string' && jp1.message.length > 0,
      'probe 未知密钥 → exists:false 且带明说文案');

    // 4) POST /api/identity/claim {token:测试密钥} → 认领同一把（服务端记 isTest）
    const c2 = await fetch(base + '/api/identity/claim', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TEST_KEY })
    });
    const j2 = await c2.json();
    ok(j2.ok === true && j2.token === TEST_KEY, 'claim(测试密钥) 认领同一把密钥');

    // 5) POST /api/identity/probe 测试密钥 → exists:true
    const p2 = await fetch(base + '/api/identity/probe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TEST_KEY })
    });
    const jp2 = await p2.json();
    ok(jp2.ok === true && jp2.exists === true && jp2.token === TEST_KEY, 'probe 测试密钥 → exists:true');

    // 6) probe 刚认领的随机密钥 → exists:true
    const p3 = await fetch(base + '/api/identity/probe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: j1.token })
    });
    const jp3 = await p3.json();
    ok(jp3.ok === true && jp3.exists === true, 'probe 已认领随机密钥 → exists:true');

    // 7) 容错：claim 无 body 也返回 ok
    const c3 = await fetch(base + '/api/identity/claim', { method: 'POST' });
    const j3 = await c3.json();
    ok(j3.ok === true && typeof j3.token === 'string' && j3.token.length > 0, 'claim 无 body 容错（默认新建密钥）');

    // 8) probe 空 token → 明说不存在（不炸）
    const p4 = await fetch(base + '/api/identity/probe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: '' })
    });
    const jp4 = await p4.json();
    ok(jp4.ok === true && jp4.exists === false, 'probe 空 token → exists:false');
  } catch (e) {
    ok(false, '集成调用异常：' + e.message);
  } finally {
    try { child.kill(); } catch (e) {}
    await sleep(400);
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']); } catch (e) {}
    try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
  }

  console.log(`identity rest: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
