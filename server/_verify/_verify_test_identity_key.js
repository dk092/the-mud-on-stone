// _verify_test_identity_key.js — 测试固定密钥：认领/标记/持久化（重启保留=B 方案）
// 沙箱：MUD_DATA_DIR 必须先于任何 server 模块 require
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'test-key-verify-'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.error('  ✗ ' + msg); } }

const cfg = require('../config');
const identities = require('../identities');

const KEY = cfg.config.test.identityKey;
ok(typeof KEY === 'string' && KEY.length > 0, 'config.test.identityKey 应为非空字符串');
ok(cfg.config.test.enabled === true, 'config.test.enabled 应为 true（本次放行）');

// 1) 测试密钥认领 → 身份记录带 isTest 标记
const rec = identities.claimIdentity(KEY);
ok(rec.token === KEY, 'claimIdentity(测试密钥) 返回同一把密钥');
const stored = identities.peekIdentity(KEY);
ok(stored && stored.isTest === true, '测试密钥身份应带 isTest 标记（供按标记清理）');
ok(stored.livingCharacterId === null && Array.isArray(stored.deceased), '新测试身份应为空记录');

// 2) 普通随机密钥不应带 isTest
const normal = identities.claimIdentity(null);
ok(normal.token !== KEY, '随机生成的密钥应不同于测试密钥');
ok(!identities.peekIdentity(normal.token).isTest, '普通密钥身份不应带 isTest 标记');

// 3) isTestKey 判定
ok(identities.isTestKey(KEY) === true, 'isTestKey(测试密钥) 应为 true');
ok(identities.isTestKey(normal.token) === false, 'isTestKey(普通密钥) 应为 false');
ok(identities.isTestKey('') === false, 'isTestKey(空串) 应为 false');

// 4) 持久化（B 方案：重启保留）：save → 重新 load → 标记仍在
identities.save();
identities.load();
const afterReload = identities.peekIdentity(KEY);
ok(afterReload && afterReload.isTest === true, 'save→load 后测试身份仍保留（重启不丢，B 方案）');
ok(!!afterReload.livingCharacterId === false, '测试身份空记录重载后仍为空');

// 5) 绑定活角色后持久化：绑定 → 重载 → 活指针保留（测试进度不因重启丢失）
identities.bindCharacter(KEY, 'test_player_1');
identities.save();
identities.load();
const afterBind = identities.peekIdentity(KEY);
ok(afterBind.livingCharacterId === 'test_player_1', '测试身份绑定的活角色重启后仍保留（进度持久化）');

// 6) 清理语义：isTest 标记可用于定向清理（只验证过滤能力，不真删）
const all = identities.claimIdentity(null); // 造一个普通身份兜底
const testTokens = [];
const fileRaw = fs.readFileSync(identities.FILE, 'utf8');
const parsed = JSON.parse(fileRaw);
for (const t of Object.keys(parsed.identities || {})) {
  if (parsed.identities[t].isTest) testTokens.push(t);
}
ok(testTokens.includes(KEY), '落盘文件里可按 isTest 过滤出测试身份（手动清理通道）');
ok(all.token !== KEY, '普通身份不受测试清理通道波及');

console.log(`test identity key: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
