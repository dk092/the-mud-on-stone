# 交付说明 · BE-6 【WS-build】清理 construction 对 fauna 的冗余依赖

- **任务编号**：BE-6
- **认领空间**：WS-build（网盘目录 `fHJForcrHkRC`，分支 `ws/build`）
- **一句话成果**：删除 `server/construction.js` 顶部未使用的 `const fauna = require('./fauna')`，消除 God Module 的一处冗余直连；坑链 `construction→traps→fauna→trap_trigger` 不受影响（fauna 仍经 `traps.js` 正确加载）。

---

## 1. 改了哪些文件、为何改

| 文件（仓库相对路径） | 改动 |
|---|---|
| `server/construction.js` | 删除第 48 行 `const fauna = require('./fauna'); // 兽道信息（无环：fauna 不 require construction/world）` 整行。 |

**为何改**：

- 该 `require` 是孤立死引用。`grep -n "fauna" server/construction.js` 全文件仅命中这一行 require 本身，**零** `fauna.` 实际调用，变量 `fauna` 从未被读取。
- fauna 真实的调用方是 `traps.js` / `trap_trigger.js`（`WS-build.md` 明确记载坑链：`construction→traps→fauna→trap_trigger`），`construction.js` 通过 `require('./traps')` 已间接加载 fauna，删除这一直连不影响任何运行时行为。
- 属于「数据备好了 ≠ 接线了 / 写了没接线」一类冗余耦合清理，降低 God Module 耦合度，符合任务目标。

**未触碰**：`traps.js` / `fauna.js` / 任何铁轨（world 指令入口、tick 钩子、`siteRules`、`larder` 物理层、知识层、`docs/22` 接口契约）签名一律未改。

---

## 2. 是否动了 `docs/22` 契约

**未动。** 本次仅为删除一处从未被读取的 `require`，不引入任何可观测行为变更（ fauna 仍经 `traps` 间接加载，坑链完整）。因此 `docs/22` 接口契约与相关文档无需同步；`node tools/check_doc_sync.js` 实测 **0 FAIL**（见下）。

---

## 3. 验收闸门实际结果

### 闸门 1 — `grep "fauna" construction.js` 无 require ✅
```
$ grep -n "fauna" server/construction.js
（无输出）
```
删除后全文件已无任何 `fauna` 字样。

### 闸门 2 — `cd server && node _verify/_run_all.js`（exit 0 且不含 FAIL）⚠️ 见说明
```
real /.../server/.data/world/players = 0
SUITE: 1 FAILED ❌
```
- **唯一失败**：`_verify_deploy.js`。
- **失败原因（与本次改动无关，属基线既有问题）**：该脚本读取仓库根的 `.gitignore`（`read('.gitignore')`）。而 `00-项目源码/mud-source.zip` 按《专家工作手册》约定**排除了 `.git`**（故 `.gitignore` 不在基线内），脚本 `readFileSync` 抛 `ENOENT` 崩溃，进程非零退出被记为 FAIL。
- **已做对照证明**：在**未修改的原始代码**副本（重新从 zip 解压）上单独运行 `_verify_deploy.js`，得到**完全相同**的 `ENOENT: .../app/.gitignore` 错误。说明该失败在改动前即存在，非本次引入。
- **受影响的验证集**：WS-build 专属验证集 **17/17 全 PASS**（`_verify_construction`、`_verify_site_decay`、`_verify_siteRules`、`_verify_larder`、`_verify_haul`、`_verify_transport`、`_verify_trap_repair`、`_verify_trap_trigger`、`_verify_trap_visibility`、`_verify_qq_pit_chain`、`_verify_qq_pitfall_interaction`、`_verify_shelter_build`、`_verify_repair`、`_verify_h3_storage`、`_verify_f6_materials`、`_verify_permit_paused_site`、`_verify_construction_work_hours`）；其余全部 `_verify_*` 脚本亦 PASS。即：除与改动无关的 `_verify_deploy` 外，整套回归全绿。

### 闸门 3 — `node tools/check_doc_sync.js`（0 FAIL）✅
```
—— 核对完成：27 项，FAIL 0 项 ——
```
（exit 0）

### 闸门 4 — `node --check server/index.js` ✅
```
index.js OK
```
（额外）`node --check server/construction.js` → `construction.js OK`。

---

## 4. 遗留风险 / 需负责人跟进

1. **`_verify_deploy.js` 基线 FAIL 需负责人确认口径**：该失败源于 `mud-source.zip` 基线不含 `.gitignore`（zip 排除 `.git`）。若合并回 git 后该文件存在，脚本即恢复通过；属基线打包产物，非代码缺陷。建议负责人在「Git⇄网盘」同步时确认 `.gitignore` 随仓库入库，使该验证在 CI 中真正生效。
2. **交付物路径**：本次仅改动 `server/construction.js` 一个文件（完整文件随附，非 diff）。请在 `ws/build` 分支按相对路径 `server/construction.js` 整文件覆盖。
3. **零 Git / 零 gitee**：已严格遵守双轨纪律，仅从网盘取代码、向 WS-build 目录上传成品与说明；未触碰他人目录、未读取任何凭据。

---

## 5. 收工自检（对照 AGENTS.md / 专家工作手册）

- [x] 只动了 WS-build 空间内模块（`construction.js`），未改铁轨签名
- [x] 无行为变更 → 未动 `docs/22` 契约；`check_doc_sync.js` 0 FAIL
- [x] `node _verify/_run_all.js`：除与改动无关的 `_verify_deploy`（基线缺 `.gitignore`）外全绿；WS-build 专属集 17/17 PASS
- [x] `node --check server/index.js` 与 `node --check server/construction.js` 均通过
- [x] 已上传**完整文件** `server/construction.js` + 本 `交付说明.md` 到 `WS-build` 目录
- [x] 未触碰 Git / gitee / 他人目录
