# 本次主要功能落码计划

> 版本：2026-09-24
> 范围：把本会话产出的 `docs/06–10` 设计落成代码。
> 硬约束：
> 1. **遵循新架构**：tickDispatcher / audit / snapshot（`docs/00-定档与spec/新架构适配评估与开发思路-2026-09-24.md`），所有落码以其口径为准；
> 2. **WIP 不混入**：每个功能**单独提交**，未 commit 的无关改动不混入本批；
> 3. 已定决策为输入：方案A（彻底无归属）、兽道落坑不加成（只物理属性）、滚石一拉即放+三级警告（不设锁）、编年史只写可文生视频节点+一键导出、材料账本**只加不改名**、上线**先开全图（方案A，90km²）**。
> 4. 数据源锚点：`docs/10/02` 生成卡 JSON、`docs/07` §六落地清单（含精确 文件:行）。

## 一、功能清单（docs → 代码映射）

| # | 功能 | 文档 | 落码到 | 优先级 | 验收要点 |
|---|---|---|---|---|---|
| F1 | 状态机前端详情卡 | docs/06 | 前端详情渲染器 + server 文本块（`key→文本`，不弹数字） | P2 | **已完成**：server/detailCards.js 18 张卡（火堆/施工总览+7 子工程/象群/陷阱/生态/死亡/托管/追踪/文明/工艺/F6 材料）；「查看详情 <主题>」指令 + world:detail 事件 + 客户端详情卡渲染（用什么·去哪找·一步步来·提醒）；帮助菜单「📖 详情 · 懂原理」组；README §五 登记；_verify_f1_detail_cards 24 项（含零数字铁律） |
| F2 | 施工·选址映射层 | docs/07 §六P0 | `construction.js` 新增 siteRules：**读真实地形高程替换 `detRand` 伪随机**（`boulderJudge` construction.js:219-241） | **P0** | 坡度/选址由真实地形决定，非确定性伪随机 |
| F3 | 无归属可见化 | docs/07 §六P1 | `world.js` surveyTrapLines **补 boulder 分支**（world.js:2669/2682）；`trap_repair.js` 去 owner（trap_repair.js:114） | P1 | 大型工事全服可见、无归属；滚石不再被误读成小型落石 |
| F4 | 滚石一拉即放+三级警告 | docs/07 决策 | `construction.js` releaseBoulder（construction.js:1307）：**去 owner 锁**；放行时三级警告（提醒在场"有人来了不知恶意"/警告接近者"勿站落石路径"/人数多于恶意者可武力威慑） | P1 | 无锁；一拉即放；三级警告文案就位 |
| F5 | 编年史视频化+一键导出 | docs/07 §八P4 | 复用 `ai.js` 岩画提示词资产；前端"一键导出 10s 豆包视频" | P4 | **已完成**：chronicle.buildVideoPrompt（岩画美术语言+zh 叙事+四格分镜→约十秒豆包视频提示词）；world.chronicleVideoPromptCmd「导出视频 [编号]」（最近一笔/指定编号/空史册提示，world:message 前缀标记）；commands/export.js 注册；帮助菜单「导出视频」；客户端 world:message 前缀→一键复制按钮（clipboard+回退）+ .video-export 样式；_verify_f5_video_export 14 项；数字铁律全绿 |
| F6 | 增强材料/原始混凝土 | docs/08 | `config.js` carry + 新材料账本（`shell/lime/fiber/clay` 只加不改名）+ 采集/加工/应用/研究四类状态机 | P2 | **已完成（采集+加工+账本+节点）**：world.js 新增 pickShell/cutFiber/pickClay/grindLime/mixMortar + 账本键 shell/lime/fiber/clay/mortar（只加不改名）；采集判定走世界坐标资源点（fish/spring/pebble 近水摸贝、bush 草甸割草筋、clay_slope 缓坡黏地取土）；冬季门（seasonOf=winter 冰面/雪覆禁采）；磨粉 2贝→1钙粉、疲劳>75 粗磨判废；和泥三档组分校验（土泥<草筋泥<钙粉泥·原始混凝土）；commands/enhance.js 注册（拾贝/割草/取土/磨粉/和泥/和草筋泥/和钙粉泥）；_verify_f6_materials 24 项。**节点**：ensureEcology 程序化补点 8 贝滩（shell_bank 沿主河）+ 8 河滩草甸（bush 子类），黏土滩沿用 clay_slope 12 处，石灰崖不落（docs/08 权威：钙粉=贝磨）；_verify_f6_nodes 16 项；F6 采集/加工文案铁律 1 零裸数字（quant.cnNum）。**plaster 应用与研究随 F7/G1 完成** |
| F7 | 私有技能生成 | docs/07/08 | 自然语言→私有配方（试错门槛+超纲否决）+ 私有技能可传播教学 | P3 | **已完成**：researchCmd「研究 <做法>」（模板白名单 raw_concrete + 超纲词否决【水泥/金属/玻璃/窑/烧制…】+ 试错门槛【亲手摸贝/草筋/黏土/钙粉 + 累计≥5】+ 幂等）；teachSkillCmd「教 <技能名>」当面教学（近旁 60px 在线玩家习得、owner 版权留痕、taughtTo 记录）；F6 采集/加工挂试错计数；player 层 privateSkills/privateResearch（读档兜底）；commands/research.js 注册；_verify_f7_private_skills 23 项 |
| F8 | 地形/河道/栖息地 | docs/09 | `map.json` 地形属性（海拔带/河道/高程）+ 栖息地合规修正 | P2 | **已完成**：regions 层补数值海拔（四带 ASL）+ world 映射 elevMmin/elevMmax；披毛犀北移北境岩泉旁、南境改野牛；_verify_f8_terrain 17 项 |
| F9 | 族群生成 + 80% | docs/10 | `fauna.js` 生成卡（boxes/roam/water/K 校验）+ 补 8 物种到 11 | P1 | **已完成**：GENERATION_CARDS+spawnHerd（时代/K/box/水源/洞穴/避重叠校验）；map.json 补 8 兽群到 11 种、资源节点 64→72；_verify_fauna_gen 20 项 |
| F10 | 地标坐标 + 标准地图 | docs/10/04·05 | `map.json` landmarks 层 + 前端方位显示 | P2 | **已完成**：landmarkListCmd「查看地标/地标/方位」（六大命名地标：方位词+距离词+残片，零数字）；commands/landmark.js 注册；帮助菜单挂「查看地标」；docs/10/05 标准图复制为 client/map-standard.svg + 顶部「查看地图」按钮新标签打开；_verify_f10_landmarks 25 项 |

## 二、实施阶段（依赖序）

> 每阶段一功能一提交；阶段间有依赖的严格串行，无依赖的（标 ⚡）可并行。

- **阶段 A（P0，先行）**：**F2 选址映射层**——最根基。真实地形高程替换 detRand，后续 F3/F4/F9 的地图/坐标/工事都依赖它。
- **阶段 B（P1）**：**F3 无归属可见化 + F4 滚石三级警告**——工事可见性 + 去 owner + 触发规则。依赖 A 的真实地形定位。
- **阶段 C（P1）**：**F9 族群生成 80%**——fauna 生成卡 + 新物种 + K 校验。数据源直取 `docs/10/02`。
- **阶段 D（P2）**：**F1 前端详情卡 + F8 地形栖息地修正 + F6 增强材料**（⚡ F1/F8 可并行）。F8 ✅、F6 采集/加工/账本 ✅（应用部分随 F7）、F1 ✅——阶段 D 完成。
- **阶段 E（P3）**：**F7 私有技能生成**——✅ 已完成（研究+教学闭环；plaster 应用工序挂施工链为后续增强项）。
- **阶段 F（P4，⚡ 独立可并行）**：**F5 编年史视频化 + 一键导出**——✅ 已完成。
- **阶段 G（P2，可并 F5）**：**F10 地标坐标 + 标准地图落地**——✅ 已完成。

**建议执行顺序：A → B → C → (D ∥ F10) → E → F**

## 三、待定夺项 → 已定默认（2026-09-24 定，尽量不卡流程）

> 以下三项按建议定默认值，落码时可直接执行；如后续要改，改回本文档并同步对应 docs。

1. **F2 真实地形高程数据来源**：**扩展 `map.json` 分区 properties 的 elevation（已含北境 1400–1650m 等）＋ 新增分区"地形特征"字段（坡度等级/落石可用度）**。`siteRules` 读取该字段判定选址，**不另建 terrain 层**——保持 map.json 为单一数据源，避免重做地图结构。
2. **私有技能生成机制**：**机器模板白名单为主**（可自动生成的模板先落地）＋ **超纲否决**（`docs/08` 研究：试错门槛+超纲否决）＋ 可选人工待审兜底。暂不引入人工审核队列。
3. **docs/09 三问**：① 披毛犀**北移**至北境/古河谷带（docs/10 已推进，采纳）；② 中南猛犸**核验后偏林缘则北移**至中北古河谷；③ **补 8 物种到 80%**（野马/野驴/野牛/羚羊/狼/最后斑鬣狗/猞猁/洞熊，采纳 docs/10）。

> 落码时若发现上述默认与真实代码冲突（如 map.json 结构不容 extension），以"最小侵入"为准，先落无冲突功能，冲突项单独提出。

## 四、验证与收工纪律

- 每功能带 `_verify/` 回归脚本（项目惯例），跑 `_verify_*.js` 通过后再提交。
- 数据源一致性：F9 生成卡以 `docs/10/02` JSON 为准，改规则先改文档再改代码。
- 提交信息带功能编号（如 `F2 施工选址映射层：真实地形替换 detRand`）。
- 收工前 `git status` 干净；未 commit 的无关 WIP 不混入本批。

---

> **后续计划**：F1–F10 全部完成后，遗留三个开放项（plaster 应用、兽群持久化、AI 图修正）已排入 `docs/12-遗留项落码计划/README.md`（G1–G3）。
