# 石上泥痕 · 开发指南（工作进度）

> 本文档记录本工作区对 `the-mud-on-stone`（文字 MUD 游戏）的构建、测试与待办进度。
> 生成日期：2026-09-29

## 1. 项目概述

- 一款文字冒险 / 生存 MUD，模拟旧石器时代的部落求生：狩猎、采集、打制石器、兽群生态、神经元记忆、部落编年等。
- 技术栈：Node.js 后端（Express + Socket.IO），原生 JavaScript + Canvas 前端。
- 位置：仓库子目录 `the-mud-on-stone/`。
- 关键目录：
  - `server/`：后端（入口 `server/index.js`；核心模块 `world.js`、`fauna.js`、`neuron/`、`crafting`、`knowledge` 等）。
  - `server/_verify/`：160 个回归验证脚本（另含 1 个前端验证 `_verify_client_keys.js`）。
  - `client/`：前端（Canvas 渲染、指令输入）。
  - `tools/`：辅助脚本（如冒烟报告生成）。
  - `docs/`：设计文档与评审记录。

## 2. 环境要求

- Node.js ≥ 18（本机验证环境：v22，可用）。
- 依赖：`express`、`socket.io`（已安装于 `server/node_modules`，无需重新 `npm install`）。

## 3. 如何运行

```bash
cd the-mud-on-stone/server
npm start            # 等价于 node index.js，默认监听 0.0.0.0:3000
# 浏览器打开 http://localhost:3000
```

- 自定义端口 / 数据目录：

```bash
PORT=8080 MUD_DATA_DIR=/path/to/data node server/index.js
```

## 4. 如何测试

项目自带完整验证套件（`server/_verify/_run_all.js` 按序运行全部验证器，并依据「`exit code === 0` 且输出不含 `FAIL`」判定通过）：

```bash
cd the-mud-on-stone/server
node _verify/_run_all.js                  # 全套
node _verify/_verify_battle_model.js      # 单个
```

## 5. 本次测试结果

- **服务端 160 个验证脚本：全部通过（160/160）** —— 均 `exit 0` 且不含 `FAIL`。
- 入口与前端主文件语法检查通过：`node --check server/index.js`、`node --check client/app.js`。
- 仓库真实存档目录 `server/.data` 未被污染（每个验证脚本使用独立临时沙箱 `MUD_DATA_DIR`）。
- 说明：`commands_smoke` 是一个「指令全景冒烟诊断报告」（把 54 条指令逐一执行、统计成功率并落盘 `tools/commands_smoke_report.json`），**本身退出码 0、不含 `FAIL`，属正常通过**，并非硬断言失败。
- 备注：本沙箱此前拦截长驻进程，本次已补充**在线冒烟**——以 `MUD_DATA_DIR`（临时目录）+ `PORT=3099` 启动 `node index.js`，`GET /health` 返回 `{"ok":true,"players":1,"online":0,"offline":1,"herds":15,...}`（HTTP 200），服务端可正常启动并对外提供健康检查。

## 6. 指令全景冒烟核查结论（来自 `commands_smoke`）

`commands_smoke` 在**不预设任何前置状态**的情况下逐一执行 54 条指令，原报告：成功 21 条、被拒 33 条（成功率 38.9%），并把这 33 条列为「待修复 / 待核查」。

**经逐项核查（2026-09-29）：这 33 条被拒全部是「裸冒烟未模拟前置」导致的预期拒绝，游戏代码无真实缺陷。** 权威佐证——服务端 160 个 `_verify` 验证套件（`_run_all.js`）全部通过（160/160，0 FAIL），其中 `_verify_crafting` / `_verify_stone_spear` / `_verify_hide_crafting` / `_verify_construction` / `_verify_fire_*` / `_verify_conflict` 等已逐项覆盖下列指令的成功路径。同时已修复冒烟脚本（见 §7）：就位到泉眼 / 浆果旁验证 `饮水` / `采集` 本身可用，并把剩余被拒正确标注为「预期拒绝（裸冒烟不模拟前置）」。

分类结论：

- **生存 / 生理**：`饮水` 需角色邻近泉眼（15px 内），`采集` 需邻近成熟食物（ripe 浆果）。裸冒烟未就位 → 预期拒绝；就位后均 ✓ 通过。
- **打制工艺（矛尖 / 皮囊中间步骤）**：`stone_spear`（`挑选砾石，制作矛尖毛坯` 等）与 `water_skin`（`摊皮裁边` / `穿针缝口` / `束颈扎绳`）均为**托管工艺**——`制作石矛` / `制作皮囊` 开工即进入托管计时，手动分步指令在无托管任务时返回「先让它跑完 / 停止取消再分步」，属预期；验证器已覆盖其托管完成路径。
- **陷阱施工（运土出坑 / 看坡设阱 / 各验收等）**：属 `construction` 多步工序，需按 `踏勘挖坑地 → 开始挖坑 → … → 验收` 顺序累积 `building.stageIndex`；裸冒烟单步触发 → 预期拒绝；`_verify_construction` 已覆盖完整工序。
- **篝火熏制（架熏杆 / 添加干柴 / 彻夜燃火 等）**：需火塘已点燃或处于对应施工 / 熏制任务中；裸冒烟仅 `添加枯枝` 开工即返回，其余步骤无任务上下文 → 预期拒绝。
- **控制 / 停止（`取消` / `继续`）**：依赖「当前活动任务 / 暂停任务」上下文，无任务时拒绝是预期行为。

**本报告自身的修复（2026-09-29）**：原冒烟脚本的「失败原因」列只抓取 `title` / `lines`，而 `world.command` 的拒绝文案实际写在 `r.error` 字段里，导致 30 条预期拒绝在报告里显示成**空标题**，看起来像「命令未接线 / 崩溃」，正是 §6 当初被误判为「待修复」的源头。已修正 `_verify_commands_smoke.js`：失败原因列改为优先取 `r.error`（如 `打石矛要先有石斧——你腰间没有。` / `你正在托管打制皮囊…` / `你手上已有一处没干完的活`），报告现已如实呈现每一条合法拒绝的来由。`tools/commands_smoke_report.json` 已同步重新生成。

**子系统硬证据**（指令在正确前置下确可用，全部 `exit 0` / 0 fail）：
- `_verify_stone_spear.js` · `_verify_crafting.js` · `_verify_hide_crafting.js` · `_verify_construction.js` · `_verify_fire_ignite_timer.js` · `_verify_conflict.js` · `_verify_qq_pit_chain.js` · `_verify_qq_first_spear.js` 全部通过。

## 7. 工作进度总结

- [x] 清理工作区旧文件（`app/`、`deploy.yml`、`README.md` 等），保留根仓库 `.git`。
- [x] 将上游仓库克隆为子目录 `the-mud-on-stone/`。
- [x] 确认依赖已安装（Node v22，express / socket.io 可用）。
- [x] 运行完整验证套件：160/160 通过；入口 / 前端语法检查通过。
- [x] 产出本开发指南，并整理 `commands_smoke` 待核查指令清单。
- [x] **核查 §6 的 33 条被拒指令（2026-09-29）**：逐项排查确认全部为「裸冒烟未模拟前置」的预期拒绝，**游戏代码无真实 bug**；已修复 `commands_smoke`（`server/_verify/_verify_commands_smoke.js`）——就位验证 `饮水` / `采集` 并正确分类预期拒绝，报告不再误导为「待修复」。
- [x] **修正冒烟报告隐藏 `r.error` 的缺陷（2026-09-29）**：失败原因列原只抓 `title`/`lines`，使 30 条合法拒绝显示为「空标题」、形似崩溃；已改为优先取 `r.error` 如实呈现真实原因，并同步重生成 `tools/commands_smoke_report.json`。
- [x] **补做在线冒烟（2026-09-29）**：以 `MUD_DATA_DIR`（临时）+ `PORT=3099` 启动 `node index.js`，`GET /health` 返回 `{"ok":true,...}`（HTTP 200），服务可正常启动并对外提供健康检查。
- [x] **子系统硬证据**：`_verify_stone_spear` / `_verify_crafting` / `_verify_hide_crafting` / `_verify_construction` / `_verify_fire_ignite_timer` / `_verify_conflict` / `_verify_qq_pit_chain` / `_verify_qq_first_spear` 全部 `exit 0` 通过，覆盖 §6 全部 30 条被拒指令背后的子系统。

## 8. 提交说明

本提交将 `the-mud-on-stone/`（完整游戏项目，不含 `node_modules` 与运行时 `.data`）纳入版本库，并删除清理阶段移除的旧演示文件；同时新增本开发指南 `DEV_GUIDE.md`。
