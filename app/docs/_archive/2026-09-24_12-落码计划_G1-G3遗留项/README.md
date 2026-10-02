# 遗留项落码计划 · docs/12

> **版本**：2026-09-24 · 继 `docs/11`（F1–F10 全部完成）之后的第二批落码计划
> **范围**：三个遗留开放项——① F7 私有技能的 **plaster 应用**（增强施工挂施工链）；② F9 运行时新兽群**持久化**（重启后 generated 兽群丢失）；③ 4 张 AI 信息图**文字漂移修正**（资产修复，非代码）。
> **纪律**：沿用 `docs/11` 数据源纪律——**改规则先改文档再改代码**；每功能一提交、每功能带 `_verify/`；铁律 1（不弹数字）适用于所有玩家可见文案；方案 A 彻底无归属适用于增强处境。

---

## 一、功能映射表

| 编号 | 功能 | 依据文档 | 落点 | 优先级 | 验收标准 |
|---|---|---|---|---|---|
| G1 | plaster 应用·抹墙/砌面/筑火塘壁 → 工事增强处境 | `docs/08/02` §一（状态机 idle→mortar_ready→applying→smoothing→curing→hardened）；`docs/07` §四（私有技能生命周期末段）；`docs/06·02`（工事详情） | `server/world.js`（plasterCmd）+ `server/detailCards.js`（增强卡）+ 客户端详情渲染 | P0 | **已完成**：plasterCmd「抹墙/砌面/筑火塘壁/抹浆」（前置=私有技能 raw_concrete + 砂浆≥1 + 近旁 30px 工事【shelters 洞壁/火塘壁、traps 坑壁】；砂浆消耗一团）；状态机 applying→smoothing→curing→hardened（真实时长）；失败分支=户外坑壁冬季雪水冲刷 / 养护期守火烤裂，可重抹；硬化后实体写 enhanced{grade,hardenedAt}——**全服可见**（他人踏勘/瞭望可见增强行）、**无归属**（无 owner）；detailCards 新增 plaster 卡+别名；commands/plaster.js 注册；tick 接线；_verify_g1_plaster 24 项 |
| G2 | 运行时新兽群持久化 | `docs/10`（族群生成卡）；`server/fauna.js` save()@433 / restore()@446 | **已完成**：`server/fauna.js` restore() 末尾按物种 K + 选址规则恢复 `herd_gen_*`；新增 `spawnPointValid()`（pickSpawn 共用同一套校验：地图边界→box→exclude→近洞→水源→不叠群→避营地）；位置按存档坐标还原（世界记忆，不二次随机）；瞬态字段重置；旧档兼容 | P1 | **已完成**：生成→save→init() 模拟重启→restore 回 state（id/坐标/生命周期保留）；K 满丢弃（实测日志“已达承载量 K”）；坐标失效丢弃（“坐标失效”）；旧档无 generated 字段行为不变；`_verify_g2_fauna_persist.js` 17 项 |
| G3 | 4 张 AI 信息图文字漂移修正 | 生成记录（原 REFERENCED_IMAGES #1–4，CDN 已 404） | **已完成**：`docs/10/06-信息图文字清单.md` 锁定基准 → image_gen 统一重画 4 张（16:9 岩画风）→ OCR+本地 Read 双通道逐字核验零漂移 → 本地落档 `docs/10/07-信息图-01~04.jpg`（防再失效）→ README 引用更新 | P2 | ①世界舆图：北境/中北/中南/南境+主河/古河谷（7 词全对）；②海拔剖面：北境/古河谷/中南/南境/长白余脉（6 词全对，山峰名走底部图注位）；③栖息地：四带+猛犸/披毛犀/大角鹿/野马/狼（9 词全对）；④图鉴：猛犸/披毛犀/大角鹿+“无驯化·无家畜·只猎不养”（长句全对）。地标专名（双乳丘/西风岩画）文生必漂移→由 05-标准地图.svg+04 承担（已注明） |

---

## 二、阶段序与提交规划

阶段序：**G1 → G2 →（G3∥并行）**；每阶段一提交、每功能带 `_verify/`。

| 阶段 | 功能 | 提交策略 | 验证 |
|---|---|---|---|
| H（P0） | G1 plaster 应用 | ✅ 已完成（world.js plasterCmd/tickPlaster + commands/plaster.js + detailCards plaster 卡） | `_verify_g1_plaster.js` 24 项 |
| I（P1） | G2 兽群持久化 | ✅ 已完成（fauna.js spawnPointValid + restore 末尾恢复 generated） | `_verify_g2_fauna_persist.js` 17 项 |
| J（P2） | G3 AI 图修正 | ✅ 已完成（0d4f176） | OCR+本地 Read 逐字核验，零漂移 |

> G3 与 G1/G2 互不依赖，可在任何阶段并行；G3 产出是图片资产，不触碰服务端验证基线。

---

## 三、G1 详细口径（plaster 应用）

### 3.1 目标实体（世界坐标、无归属、全服可见）

| 可抹对象 | 实体集合 | 代码锚点 | 增强处境 |
|---|---|---|---|
| 洞壁（岩洞修缮·封墙 / 半成品洞开凿） | `state.shelters[]`（含 env.hasHearth、halfBuilt） | `world.js@644` 初始化、`construction.js` SHELTER_FINISH@729 | 更牢（耐久处境 +1 档，全服可见） |
| 火塘壁 | `state.shelters[]` 中 `env.hasHearth` 的岩洞；熏房 `smoke_hut` 实体 | `construction.js` smoke 工序表 | 更耐烧（火塘/熏房火势更稳） |
| 坑壁（大型猎象陷坑 big_pit / 落石 deadfall） | `state.traps[]`（F3/F4 已共享化，无 owner） | `world.js` surveyTrapLines/releaseBoulder 同源 traps 实体 | 更牢（塌方/磨损更慢） |

### 3.2 指令与状态机

- 指令：`抹墙` / `砌面` / `筑火塘壁`（并入 F6 的 `commands/enhance.js` 或新建 `commands/plaster.js`）。
- 前置判定（硬性，缺一不可）：
  1. 目标工事在近旁（≤30m，复用 F6 采集判定模式）；
  2. 玩家持有对应**私有技能**（`privateSkills.raw_concrete`；未持有 → "这面墙还看不出能怎么抹——有人琢磨过这类浆，你得先研究或当面学"）；
  3. 玩家材料有 `mortar`（钙粉泥/草筋泥/土泥三档，`mortarGrade` 记录档位）。
- 状态机（对齐 docs/08/02 §一，真实时长）：
  - `mortar_ready`（备砂浆，和泥档位决定强度处境：土泥<草筋泥<钙粉泥）
  - `applying`（抹涂/砌筑，真实时长档）
  - `smoothing`（压平）
  - `curing`（养护晾干；**未干遇雨/雪 → 冲刷失败**，可重抹；未干就烤火 → 开裂失败）
  - `hardened`（增强生效 → 实体写入 `enhanced: { mortarGrade, hardenedAt }`）
- 铁律 1：增强处境只给"更牢/更耐烧/更防水"类描述，不弹强度数字。
- 方案 A：`enhanced` 是实体属性，**无 owner**——全服 scout/详情卡可见；私有的是"谁会做这种浆"的知识（研究/教学已在 F7 闭环）。

### 3.3 前端与详情卡

- `server/detailCards.js` 新增/修订卡：`plaster`（增强施工）+ 在 cave/smoke_hut/big_pit 卡补"增强层"标签：若实体 `enhanced` → 显示"这面墙抹过钙粉泥的浆，比单用土泥结实得多"。
- 客户端 `world:detail` 渲染器已就位（F1），增强标签直接复用 `.detail-card` 系列。

### 3.4 验证（`_verify_g1_plaster.js`）

- 未持技能者抹墙 → 拒绝；
- 持技能 + 有砂浆 + 目标在旁 → 进入 `applying`；
- 养护期注入"雨/雪"事件 → 冲刷失败，可重抹；
- 养护完成 → 实体 `enhanced.mortarGrade` 写入、scout 报告出现增强处境、全服可见（另一玩家 scout 同实体可见）；
- 无归属：实体无 owner 字段；
- 文案无数字。

---

## 四、G2 详细口径（兽群持久化）

### 4.1 现状与缺口（已核实代码）

- `save()@433`：`state.herds` **包含** generated 兽群 → 落盘数据在；
- `restore()@446`：`saved = Map(data.herds by id)`，随后只对 `state.herds`（map.json 预置兽群）按 id 合并 → **存档中的 `herd_gen_*` 从未回到 `state.herds`，重启即丢**。

### 4.2 修复方案（restore() 末尾追加）

1. 从 `data.herds` 中筛 `h.generated === true` 且 `state.herds` 中无同 id 者；
2. 按物种逐个重新推入，**逐条校验**：
   - 物种 K 未满（复用 `effectiveCapacity` / 当前同物种数量口径）；
   - 坐标仍在地图有效盒内（复用 `pickSpawn` 的 box/exclude/避重叠判定；位置按存档坐标还原，不做二次随机——还原的是"世界记忆"）；
   - 超出 K 或坐标失效 → 丢弃该群（计入启动日志）。
3. 推入后字段补全：`mode:'grazing'`、`nextMoveAt`、`lifeCheckedAt` 等瞬态字段重置（对齐现有 restore 对瞬态字段的处理）；
4. 旧档兼容：`data.herds` 无 generated 字段（地图预置群）→ 行为与现在完全一致。

### 4.3 验证（`_verify_g2_fauna_persist.js`）

- 沙箱：init 地图 → spawnHerd 生成若干 `herd_gen_*` → `save()` → **重建世界实例**（模拟重启）→ restore → 断言 generated 兽群回到 state；
- 物种 K 已满场景：填满某物种 K 后 spawnHerd 返回 null（现状），且 restore 不推入已超 K 的存档群；
- 坐标失效场景：把存档群坐标改到地图外 → restore 丢弃；
- 旧档兼容：构造无 generated 字段的存档 → restore 行为与现状一致（只合并预置群）。

---

## 五、G3 详细口径（AI 图修正）

### 5.1 锁定文字清单（修正基准）

| 图 | 现状（漂移） | 修正为 | 修正方式候选 |
|---|---|---|---|
| #1 世界舆图总览 | "吉古河-努河" | "吉古河"（docs/10 水系名核对后锁定） | image_edit 局部改字 |
| #1 世界舆图总览 | "西瓦丘" | 地标名核对（西风岩画/双乳丘/长白余脉…） | image_edit 局部改字 |
| #2 海拔与山峰剖面 | "珠穆朗玛峰/全球最高峰" | 本地山峰剖面（四带海拔 400–1650m，docs/09） | image_edit 或重画 |
| #2 海拔与山峰剖面 | "双辽丘/东麓松林" | "双乳丘/东坡松林" | image_edit 局部改字 |
| #3 动物栖息地分布 | "北非/南非/中南美洲/雨林" | 本地四带：北境苔原/东坡针叶林/中南草原/南境疏林 | 文字量最大，优先重画③ |
| #4 核心猎物图鉴 | "无固定·无家圈" | "无驯化·无家畜·只猎不养" | image_edit 局部改字 |

### 5.2 修正流程

1. **先锁文字清单**（上表 + 与 docs/10 地标/水系/族群档案逐项核对，产出 `docs/10/06-信息图文字清单.md`）；
2. 逐张 `image_edit`（保持岩画风格与画面主体，只改漂移文字）；#3 若逐字修复失败 → 按锁定清单重画；
3. 渲染复查（resvg_py 或直接 Read 预览）+ 文字对照清单逐项打勾；
4. 更新图片资产引用与 `docs/10` README。

---

## 六、回归与收尾

- G1/G2 提交后各跑一次**全套 verify**（当前基线：86 个文件零失败、冒烟金样 marks=11）；
- G3 提交只动 docs 与图片资产，不触碰服务端基线；
- 全部完成后更新本文件状态行（✅ 已完成）并推送 `neuron-dev`。

---

## 七、状态跟踪

| 功能 | 状态 |
|---|---|
| G1 plaster 应用 | ✅ 已完成（world.js plasterCmd/tickPlaster + commands/plaster.js + detailCards plaster 卡；未持私有技能/无砂浆/工事不在旁→拒绝；养护雨雪冲刷失败可重抹；硬化后实体 enhanced 全服可见无归属） |
| G2 兽群持久化 | ✅ 已完成：spawnPointValid 抽取 + restore 恢复 generated 群（K/坐标双校验），17 项验证 |
| G3 AI 图修正 | ✅ 已完成（0d4f176）：文字清单+重画 4 张+本地落档+README 更新 |
