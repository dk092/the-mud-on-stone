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

- **服务端验证套件全部通过（含 P1 新增的 `_verify_site_decay.js`）** —— 均 `exit 0` 且不含 `FAIL`。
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
- [x] **P1 半成品状态机（2026-09-30）**：施工新增 `stored` / `deteriorating` / `abandoned` 三态（按真实时间风化、靠存储保值、久搁遗弃），`tickSiteDecay` 独立 pass 对离线玩家生效；「停建陷阱」按 `nearStorage` 分两类歇手并点出约束，`续接`按状态给不同叙事（含「坑口还敞着」保真）。新增 `_verify/_verify_site_decay.js`，全套验证 0 FAIL。详见 §9。

## 8. 提交说明

本提交将 `the-mud-on-stone/`（完整游戏项目，不含 `node_modules` 与运行时 `.data`）纳入版本库，并删除清理阶段移除的旧演示文件；同时新增本开发指南 `DEV_GUIDE.md`。

## 9. 施工中断的特殊说明 与 P1 半成品状态机（2026-09-30）

按真实施工流程，对「陷阱 / 设施 / 半成品洞」施工指令做了一次**状态机升级**：半成品不再只有「在施工 / 歇手」两态，而是新增「封存 / 风化 / 遗弃」三态，并把「是否靠存储」作为半成品能否保值的核心判据。

### 9.1 全新的施工状态机（`player.building.siteState`）

| 状态 | 含义 | 进入时机 |
|------|------|----------|
| `working` | 施工中（工序在 tick 推进） | 选址开工 / 续接翻回 |
| `stored` | 歇手且**靠存储**（洞旁 / 洞窖 / 堆料点 30px 内）→ 封存保值 | 「停建陷阱」第一次，且 `nearStorage(siteX,siteY)` 为真 |
| `deteriorating` | 歇手且**野地无存储** → 按真实时间风化，残值递减 | 「停建陷阱」第一次，且 `nearStorage` 为假 |
| `abandoned` | 残值跌破阈值 → 原始人遗弃（料子散，不续） | `tickSiteDecay` 结算时 `siteValue ≤ ABANDON_VALUE` |

> ⚠️ 与既有 `b.paused` 的关系：`paused` 仍是「是否歇手」的布尔开关（驱动 `tickConstruction` 跳过推进）；`siteState` 是语义更细的生命周期态。**老存档兼容**：歇手但缺 `siteState` 的工地，首次进 `tickSiteDecay` 会按位置补判一次（野地→`deteriorating`）。

### 9.2 物理 / 数学规则（集中在 `construction.js` 顶部常量）

- `STORAGE_PX = 30`：距储藏点 / 洞窖多远算「有地方收着料子」。
- `SITE_DECAY_DAYS = 14`：远离存储的半成品从满值（1）风化到 0 的真实天数**基准**（投资越深越慢）。
- `ABANDON_VALUE = 0.2`：残值跌破此线 → 遗弃。
- `siteInvestedEffort = (stageIndex−1) / (总工序−1)`：已完成工序占比 [0,1]，越深越「值当留住」。
- 每拍风化量（真实时钟）：`decayPerDay = 1 / (SITE_DECAY_DAYS × (1 + 3 × investedEffort))`；`stored` 态不衰减，`abandoned` 态冻结。

### 9.3 「不合理的打断」—— 约束与处置（特殊说明）

下列打断按真实营造常识做了约束，并在指令文案 / 状态机里落实：

1. **被掠食者 / 险情打断：不丢进度。** 工地始终留在原坐标，`building` 全量落盘；回来发「踏勘挖坑地」等选址令即回到该处（QQ-6「中断可续」）。续接文案明确「坑口还敞着」，进度不丢、不回扣工时。
2. **远离存储会风化、久搁会被遗弃（核心）。** 半成品若在野地（无洞 / 无窖 / 无堆料点）歇手，即进入 `deteriorating`；按真实时间掉残值，**离线也照样结算**（你离开三天回来，半截坑本来就该塌）。残值跌破 `ABANDON_VALUE` → `abandoned`，续接被拦，只能「停建陷阱」填平另起。
3. **靠存储才能保值。** 把工地收在洞旁 / 洞窖 / 堆料点 30px 内歇手 → `stored`，残值永不动，回来原样能接。「停建陷阱」文案当场点出：「靠着洞口收着，料子不散」vs「孤零零撇在野地，日头雨水一泡会慢慢松——能挪到洞边或堆料点旁最好」。
4. **夜间露天续工受限（叙事约束）。** 野地 `deteriorating` 工地在夜里看不清也夯不实，续接文案改提示「得先把它重新夯一遍」（不硬性阻断，但点明风险）；且野地不管昼夜都在风化，夜里的坑不会「停风」。
5. **托管中途被打断：退出托管。** 「停建陷阱」即 `auto=false`，回来得自己发一道工序指令，不会替玩家把跨日工时跑掉。
6. **跨设施续接禁止。** 手上歇着 A，不许用 B 的选址令当续接（那会拿错工序表）；断言见 `_verify_qq_pit_chain.js`。

### 9.4 `tickSiteDecay`：独立风化 pass（对离线玩家生效）

- 必须在 `tickConstruction` **之外**独立成 pass：`tickConstruction` 开头 `if (b.paused) continue;` 把歇手工地整段跳过，半成品恰活在 paused 态——塞进去永不被结算。
- 接入点：`index.js` 主循环在 `tickConstruction` 之后调用 `world.tickSiteDecay([...players], conCtx)`，ctx 结构与指令派发一致（`shelters`/`resources` 供 `nearStorage` 判洞）。
- 不依赖 `p.online`：离线玩家按真实时钟结算；仅在线者推送【遗弃】事件。

### 9.5 验证

- 新增 `_verify/_verify_site_decay.js`（覆盖 stored 保值 / deteriorating 按真实时间风化 / 久搁遗弃 / abandoned 稳定 / tickConstruction 跳过 paused / 老档补判 / 续接被拦 / 指令路径进入半成品态），已并入 `_run_all.js`，全套 160+ 全过（0 FAIL）。
