// _verify_identity_claim.js — B 方案身份公共层：claim/probe 语义与测试密钥集成
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.MUD_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'idclaim-verify-'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.error('  ✗ ' + msg); } }

const cfg = require('../config');
const identities = require('../identities');
const life = require('../life');
const identityClaim = require('../identityClaim');
const { dataRoot } = require('../_dataRoot');

const TEST_KEY = cfg.config.test.identityKey;

// 1) claim(null)：新建随机密钥；下发 testKey（enabled）；空身份
const fresh = identityClaim.claimSummary(null);
ok(typeof fresh.token === 'string' && fresh.token.length > 0, 'claim(null) 应生成随机密钥');
ok(fresh.token !== TEST_KEY, '随机密钥应不同于测试密钥');
ok(fresh.living === null, '新身份无活角色');
ok(fresh.testKey === TEST_KEY, 'claim 应下发测试密钥（enabled=true 时）');
ok(Array.isArray(fresh.deceased) && fresh.deceased.length === 0, '新身份无已故名录');

// 2) claim(测试密钥)：认领并打 isTest 标记
const testRec = identityClaim.claimSummary(TEST_KEY);
ok(testRec.token === TEST_KEY, 'claim(测试密钥) 应认领同一把密钥');
ok(identities.peekIdentity(TEST_KEY).isTest === true, '测试身份应带 isTest 标记');

// 3) probe：未知密钥 → exists=false + 明说（不建号）
const unknown = 'id_never_seen_before_xyz';
const pU = identityClaim.probeSummary(unknown);
ok(pU.exists === false, '未知密钥 probe 应 exists=false（不建号）');
ok(typeof pU.message === 'string' && pU.message.length > 0, '未知密钥 probe 应带明说文案');
ok(!identities.peekIdentity(unknown), 'probe 未知密钥不应建号');

// 4) probe：测试密钥首次未建号也算已知；随后 claim 建号
const pT = identityClaim.probeSummary(TEST_KEY);
ok(pT.exists === true, '测试密钥首次 probe 应视为已知');
ok(pT.token === TEST_KEY, 'probe 返回同一把密钥');
ok(Array.isArray(pT.deceased), 'probe 返回已故名录数组');

// 5) probe/claim：绑定活角色后 living 摘要（离线角色：写存档文件供 loadPlayerSafe）
const P1 = 'test_player_alpha';
const playerDir = path.join(dataRoot(), 'world', 'players');
fs.mkdirSync(playerDir, { recursive: true });
fs.writeFileSync(path.join(playerDir, P1 + '.json'), JSON.stringify({
  id: P1, name: '岩试', role: 'hunter',
  life: { ageMs: 25 * life.YEAR_MS, dead: false, wounded: false }, online: false
}), 'utf8');
identities.bindCharacter(TEST_KEY, P1);
identities.save();
const withLiving = identityClaim.claimSummary(TEST_KEY);
ok(withLiving.living !== null, '绑定活角色后 claim 应有 living 摘要');
ok(withLiving.living.id === P1, 'living 摘要 id 应为绑定角色');
ok(withLiving.living.name === '岩试', 'living 摘要 name 应来自角色');
ok(withLiving.living.role === 'hunter', 'living 摘要 role 应来自角色');
ok(withLiving.living.age === 25, 'living 摘要 age 应按年折算（25 岁）');
ok(withLiving.living.note === '在族中托管', '离线角色 note 应为「在族中托管」');

// 6) probe 已知密钥 → living 摘要同步
const pL = identityClaim.probeSummary(TEST_KEY);
ok(pL.exists === true && pL.living && pL.living.id === P1, 'probe 已知密钥应带 living 摘要');

// 7) 指针失效复位：绑定不存在角色 → living=null 且 clearCharacter 复位
identities.bindCharacter(TEST_KEY, 'ghost_player_zzz');
identities.save();
const ghost = identityClaim.claimSummary(TEST_KEY);
ok(ghost.living === null, '绑定已失效角色 → living=null（指针复位）');
ok(identities.peekIdentity(TEST_KEY).livingCharacterId === null, '失效指针应被复位为 null');

// 8) 持久化：重载后测试身份仍在（B 方案重启保留）
identities.load();
ok(identities.peekIdentity(TEST_KEY) !== null, '重载后测试身份仍保留');
ok(identities.peekIdentity(TEST_KEY).isTest === true, '重载后 isTest 标记仍保留');

console.log(`identity claim: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
