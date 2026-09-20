# AGENTS.md｜所有 AI 协作约束

> 本文件面向**所有参与本项目的 AI**（WorkBuddy / Trae / 其他）。动手前先读一遍，收工前对照最后一节「收工自检」。
> 人类协作者同样适用。若与某篇 `docs/` 冲突，以本文件的**硬约束**为准，并在 PR/提交里说明。
>
> 最近更新：2026-09-19（起因：三天未提交的工作 + `.data` 累积 137 个测试档案、临时脚本散落根目录）

---

## 0. 项目一句话

《The Mud on Stone｜石上泥痕》——**古早文字 MUD**：单一共享世界（无房间），玩家用文字指令在史前荒原求生；核心特质是**给角色控制加了"托管"的可能**（在线托管赶路 / 离线托管生活 / 育婴日志回归简报）。架构见 `README.md`。

---

## 1. 设计铁律（不可违背，改动前先确认没碰它们）

1. **无数值化**：面向玩家**不弹概率、血条、百分比、攻击力**。伤势/窗口/成败一律用处境叙事（夜色、天亮、日头偏西、体感词）。
2. **1:1 真实时间**：不加速、不暂停、不跳季；离线一律补算。生命状态**默认 1 小时周期刷新 + 操作即时刷新**（`LIFE_CYCLE_MS`），不要改回秒级。
3. **双档信息**：`member` 收直白结论；`scout` 只收**原始观测**，结论自己拼（写死的门槛，改动需同步 docs）。
4. **知识私有**：`marks` / 知识 / 物品**不跨角色继承**；死亡即失。
5. **无组队面板**：协作只靠「说」+ 亲自到场，不做队伍系统。
6. **托管策略化（v0.5.1 起，**已不再是恒定保命**）**：离线角色怎么处置，**一律读 `server/config.js` 的 `hosting.policy`**，不许在业务代码里写死。三档：
   - `protect`——离线=免疫，绝不致死（旧基线；测试服 / 新手期用）。
   - `sustain`——**当前默认**：离线照常消耗；**族人会自动就近取用公共粮仓/冻窖的存粮**（`larder.takeForNearest`）→ 仓里还有吃的就饿不死，**仓空了就真会饿死**。
   - `harsh`——离线与在线完全同权，无人代劳，粮仓也不自动取用。
   "收命只对在线且被 neglect 的角色"这条**只对 `protect` 成立**。sustain/harsh 下**离线同样会死**，这是刻意设计（"下线逃避"不再免费），不要"顺手"改回恒定保命。
   实现要点：`life.tickLife` 的 `opts.policy` **缺省 `'protect'`**（保证既有调用/测试行为不变）；重启补算必须走 `world.settleOfflineLife`（**分段**推进 + 途中代食），否则会把 3 天当作一次 tick、把饥饿一路扣到 0 才轮到取食 → "仓里有粮人却饿死"。

---

## 2. 目录约定（东西放哪儿）

| 内容 | 位置 | 说明 |
|---|---|---|
| 服务端逻辑模块 | `server/*.js` | 单一职责，**避免循环依赖**；`world.js` 是主脑 |
| 可复现验证脚本 | `server/_verify/_verify_<主题>.js` | 断言式；见第 4 节 |
| 试玩 / 演示脚本 | `tools/` | 如 `tools/playthrough.js`，其输出（对话框）也放这里 |
| 设计文档 | `docs/<编号-分类>/<名>-<日期>.md` | 新设计走 `docs/`，别只写进代码注释 |
| 运行时数据 | `server/.data/` | **绝不手改、绝不提交**，由代码再生（见第 3 节） |
| 项目记忆 | `.workbuddy/memory/YYYY-MM-DD.md` | 追加式；重大决策/踩坑写这里 |

---

## 3. 临时文件与数据卫生（**本文件最重要的部分**）

历史教训：曾有三天的工作把 `server/.data/` 堆到 **137 个文件（126 个测试角色）**，每次启动全量加载；根目录散落 `_playthrough.js`、`_tmp_*.js`。**下面每条都是硬约束。**

### 3.1 临时文件
- **禁止**把 `_tmp_*`、`temp_*`、`*_test.js`、`*.bak`、试玩脚本**留在 `server/` 根或项目根**。
- 自测脚本一律放 `server/_verify/`，命名 `_verify_*.js`；**用完即归位**，不得散落。
- 中间产物（日志、截图、导出、`.txt` 对话框）要么放 `tools/` 并加说明，要么**别提交**。

### 3.2 运行时数据（`.data`）
- `server/.data/` 是**可再生**的运行时数据（角色存档、资源、兽群、陷阱、身份、日志、编年史）。**不要提交，不要手工编辑。**
- 需要"干净世界"时，**整体删除 `server/.data/` 即可**，代码会在启动时重建。
- **测试/试玩脚本不得污染真实 `.data`**：跑完后 `.data/world/players/` 必须回到运行前状态。

### 3.3 测试脚本必须自清（模板，直接抄）

**推荐做法（v0.4.4 起已落地）**：数据目录支持 `MUD_DATA_DIR` 环境变量。验证脚本在 `require` **之前**把数据根指向临时沙箱，则所有模块（world / fauna / ecology / identities / traps / chronicle / index）的读写全部落在沙箱里，与真实 `.data` **零接触**，进程退出即删。

在 `_verify_*.js` **最顶部（任何 `require('../world')` 之前）**插入：

```js
'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });
```

> 关键约束：各模块在**加载期**就解析数据根（`server/_dataRoot.js` 的 `dataRoot()`，默认 `server/.data`），所以 `MUD_DATA_DIR` **必须在 require 之前设定**，晚设无效。
> 若脚本内已有 `const fs/path = require(...)`，改用 `_vdFs` / `_vdPath` 之类前缀，避免 `const` 重复声明。
> 当前 `server/_verify/` 下 11 个脚本已全部按此改造；跑完真实 `.data/world/players/` 应回到原状（可用文件数核对）。

---

## 4. 验证脚本规范

- 断言失败：打印 `FAIL` 并 `process.exitCode = 1`；全部通过：打印 `RESULT: ALL OK`（或等价）。
- 覆盖**关键不变量 + 边界**，不要只跑 happy path。
- **改了逻辑就必须补/跑对应 `_verify`**；新增功能应自带一个 `_verify_<功能>.js`。
- 单元测试用**直喂大 `dtMs` 快进**，不要为了好测去改玩法层的 1:1 默认。

---

## 5. 提交与记忆

- **每完成一个可运行增量就 commit**，别攒三天（历史教训：三天工作全部未提交，风险极高）。
- commit message 用中文，写清"做了什么 + 为什么"，一次提交聚焦一件事。
- 重大决策、踩坑、被推翻的方案 → 追加到 `.workbuddy/memory/YYYY-MM-DD.md`。
- 改了对外行为/接口/数据格式 → 同步更新 `README.md` 与相关 `docs/`。

---

## 6. 收工自检清单（每次收工前逐条勾）

- [ ] 没有 `_tmp_*` / 临时文件散落在 `server/` 或项目根
- [ ] `server/.data/world/players/` 没有多余的测试角色（跑完 verify 应回到原状）
- [ ] 改动逻辑 → 跑过对应 `_verify/*`，全绿
- [ ] 全部 `node --check` 通过（含 `client/app.js`）
- [ ] 已 commit（中文 message）
- [ ] 有设计/接口变更 → 更新 README / docs
- [ ] 重大决策 → 写了当日记忆
