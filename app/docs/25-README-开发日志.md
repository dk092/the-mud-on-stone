# README 拆分 · 开发日志（原 README §十三，Changelog 全量）

> **本文档由 `README.md` 拆分而来（2026-09-25）**，内容与拆分前一致，仅结构调整。
> **给 AI 的阅读须知（防止遗漏）**：
> - 本文是**历史记录（Changelog）**，**按需查阅，不是必读**；
> - 用途：查某个版本的改动动机、用户定案、遗留项时，在本文按版本号检索；
> - 当前版本始终以 `README.md §二` 与 `docs/24 §十八` 为准；
> - 新版功能落地后，**在本文**（及 `README.md §二`）追加一条版本日志，格式沿用 `### vX.Y.Z · 日期 · 标题`。

---

## 十三、开发日志（Changelog）

### v0.8.13 · 2026-10-02 · 私有地图自动发现 + 引导足迹自动标记 + 家相对方位叙事 + 3 个 Bug 修复

> **commit `93b9f91`** · 5 文件 / +646 / -120 · 服务器端 14/14 引导流程端到端测试通过
> 核心需求：观察到的地标/兽群/火堆自动进私有地图；引导每步完成位置自动进私有地图；不说绝对坐标只说"家左侧远处有象群"

**① 私有地图自动发现系统（world.js）**
- `recordDiscovery(player, entity)` 统一发现函数：所有 observe/explore 看到的地标/资源/兽群/火堆/洞 → 自动推 `marks.confirmed`，幂等去重。动态实体（兽群/火堆）时间戳刷新，地图显示"X分钟前见着"
- observe 自动发现兽群（15 种，视野 1.5x）+ 火堆（视野 1.2x），附带 home-relative 方位播报
- 散落 `confirmed.push` 全部重构：observe L1908 + recordNearby L3514 + bootstrapPlayerMap 三处统一走 recordDiscovery
- 注意：资源实体 subtype≠type，gather_wood/filter_water 等 find_next 需按 `r.subtype === typeFilter` 匹配

**② 家相对方位叙事（world.js）**
- `homeRelativeDirection(homeX, homeY, tx, ty)` → `{side, distance, text, px}`。8 方位 × 4 距离档（200/600/1500/∞ px）。不说 (x,y)，只说"左侧远处""右前方近处"
- cmdMyMap 拆成五块：① 静态实体（玩家相对）② 动态实体（家相对 + 时间戳"X分钟前见着"）③ 道听途说 ④ 自己画的记号 ⑤ 引导足迹
- 静态/动态分开叙事：探索时玩家关心"我面朝哪边有什么"；规划远征时关心"离家多远"——两套独立方位系统

**③ 引导足迹自动标记（world.js + index.js）**
- `TUTORIAL_STEP_META`：14 步 → 语义标签 + 下一步 typeFilter（如 step 4 track → next gather_wood → typeFilter='wood'）
- `recordTutorialStepLocation(player, doneStepId, nextStepId)`：每步完成推 confirmed `type:tutorial`（如"初次观察"→"踏勘脚下"→"捡柴处"→"坑址"）+ 下一步 suspected `type:tutorial_next`（home-relative 方位提示）
- index.js L644：每步推进自动调（try/catch 兜底）
- player-map.js 渲染：金色★大圆圈 + 年龄衰减（超1小时 100%→30%）+ 橙色◇虚线 + 半透明

**④ 3 个 Bug 修复**
| Bug | 根因 | 修复 |
|---|---|---|
| 睁眼叙事刷屏 | player:you 每次推送（包括 movement 后同步 marks）都无条件输出 | `_firstEnterShown` + `isGenuinelyNew`（completeSteps 为空才播）|
| BLACKOUT 死锁 | SceneEngine 屏蔽后，BLACKOUT 一刀切拦截全部指令 → step 永远不推进 | BLACKOUT 放行 step 1 triggers（观察/查看周围/look），非 step 1 继续拦截 |
| player:mapNote 返回"还没进世界" | handler 写了 `socket.playerId`（undefined） | 改 `socket.data.playerId` |

**工作任务（留档）**
- [ ] 客户端完整浏览器测试：走完 14 步引导 → 每步后打开地图验证金色★累积 + 橙色◇消失（下一步完成后应该消，现实现是 suspected 累积未清理）
- [ ] cmdMyMap 终端输出：测试 suspected tutorial_next 清理逻辑（步骤 4 完成后 step 11 filter_water 注入的 suspected 不应一直残留）
- [ ] bootstrapPlayerMap：引导走完后 confirmed 应 ≥ 24（4 静态 + 14 引导足迹 + 6 兽群），需写 verify 断言
- [ ] 玩家首次引导走完后私有地图画布渲染：金色★ age 衰减 1 小时后变淡，需截图验证
- [ ] 动态实体（兽群）移动后：confirmed 里的 type:herd 是快照位置还是实时更新？当前实现是快照 + 时间戳刷新，未随兽群游荡移动

**文件清单**
- app/server/world.js  (+499) recordDiscovery / homeRelativeDirection / recordTutorialStepLocation / TUTORIAL_STEP_META + observe 兽群火堆自动发现 + cmdMyMap 五块结构 + 散落 push 重构
- app/server/index.js  每步推进调 recordTutorialStepLocation + socket.data.playerId 修复
- app/client/app.js    睁眼 gate + window.me/socket 全局挂载
- app/client/player-map.js  tutorial★/◇ 专用渲染 + age 衰减
- app/client/tutorial-ui.js BLACKOUT 放行 step 1

### v0.8.12 · 2026-09-25 · H1：知识驱动行为读口切换（象群绕行从 mem.dangers 切到 trap_location 知识项）

> 子线索 H1（`docs/38`）交付：把 C2 的"镜像写"升级为**知识项驱动真实行为**——象群绕行读口不再只读 fauna 本地 `h.memory.dangers`，改由统一知识层 `trap_location` 知识项**门控**。状态【待评审】。依据 `docs/36`（行为读口暂未切，本文切它）、`docs/32 §五`、铁律 4/8。

**① 新增读口 `fauna.herdDangerList(h, now)`（gate 式）**：
- `config.knowledge.driveHerdDetour=true`（默认）：先问 `knowledge.have(本群,TRAP_LOCATION)`——本群在账本里持有的险点才真避让；**无知识项 ⇒ 返回空 ⇒ 不绕行、照常走旧道**（C3 负例 / 铁律 8）。本地记险点必须与账本已知坐标(15px)对上才生效。
- 接入三处避让读口：`grazeTarget` / `grazeNear`（游荡点避开险地半径）/ `dangerRefusal`（行进腿下一站踩进险地 ⇒ 原地驻足拒行）。
- **几何/重量/两天淡忘/老象丢最旧段仍取 fauna 本地记忆**（docs/36 §2.4：群内部分遗忘不投影进 C1 账本）——"知道不知道"归账本，"躲多远、记多久"归生物记忆。
- 账本读失败一律 **fail-open 回退本地**，账本故障绝不把象群送回陷阱。

**② 可回退开关**：`config.knowledge.driveHerdDetour=false` ⇒ `herdDangerList` 原样返回 `h.memory.dangers`，与切换前逐字节一致。

**③ 写口不动**：`recordDanger` 仍双写本地记忆 + 镜像 `knowledge.emit`；`abandonWaterFor`（同地二次落坑 weight≥2 的真换道）仍由 `recordDanger` 写路径触发；`recordExtinction` 群灭摘挂不变（铁律 4：群灭知识灭失、新群不继承）。神经元 `herd_trap_avoid` 未改——它本就读 `knowledge.have`，现与走道**同读一个账本**，闭环不再脱节。

**验证**：`_verify/_verify_knowledge_behavior.js`（19 断言，MUD_DATA_DIR 沙箱）——端到端落坑→知识项→拒行+换道+念头 firing / **无知识项走旧道负例** / **开关回退旧管道** / 群灭摘挂不跨代。全套 `_run_all.js` ALL PASS，既有 `_verify_fauna_*`/`_verify_knowledge_*`/`_verify_neuron_*` 全绿。行为差异对照表见 `docs/39 §三`。

### v0.8.11 · 2026-09-25 · C3：知识反哺行为神经元（知识项 → 念头 → 行为）

> 子线索 C3（`docs/29`）交付：让 C1/C2 统一知识层反喂行为——**有陷阱知识的象群产生绕行念头**、**有威胁预警的部落产生戒备念头**。状态【待评审】。依据 `docs/19` §4.4、`docs/15` C 族。

**① 新增两个 A 族 kind（registry 域=知识反哺）**：
- `herd_trap_avoid`（per-herd，绑 herdId）：读本群 `knowledge.have(TRAP_LOCATION)` → 绕行险地的叙事念头；实际换道路径仍走 fauna 既有管道（`mem.abandonedWater`/`abandonWaterFor`），**不另起行为系统**（硬约束 6）。
- `tribe_vigilant`（per-player，绑 playerId）：读本玩家 `knowledge.have(THREAT_WARNING)` → 夜里多留个心眼的叙事念头（production 暂无 threat_warning 发射点 ⇒ 恒静息；注册/持久化/接口全在，待 raid/情报网络扩展接入）。

**② 施工纪律（`docs/27` §1.5，与 seed_curious 同款）**：
- 新树突 `KNOWLEDGE_TRAP` / `KNOWLEDGE_THREAT`（dendrites.js）：raw=`knowledge.have()` 数组，**空数组→0**、有知识→60~100（多记一处 +10、吃过代价 weight≥2 再 +15）。
- 两 kind 都把该知识树突**同时作 weights（+1.0 唯一正驱动）与 gates（≥1 前提）**：知识项不存在 ⇒ 树突=0 ⇒ gate 关 ⇒ 目标电位回静息、**永不 firing**（核心负例，铁律 8）。每 kind 除知识树突外**无其他正权重**，杜绝"没知识也被别的正项推过阈值"。

**③ 信号喂线（`worldTick.js`）**：
- 新增 `deps.getHerdSignals(herdId)` = 全局生态信号 + 本群 `have(TRAP_LOCATION)` 数组；`neuron/index.js` 信号循环在全局分支前加 `herdId` 路由分支——现有 B 族群神经元（繁殖/惊逃/冬眠）照拿全局信号，**不回归**。
- `getPlayerSignals` 内新增 `KNOWLEDGE_THREAT`（本玩家 have(THREAT_WARNING) 归一化）。两路全 try/catch 降级空数组，不阻塞 tick。

**④ 轴突 / 注册**：`axons.js` 新增 `HERD_DETOUR`/`TRIBE_VIGILANT` + KIND_TO_AXONS；`registry.js` 登记两 kind（audit 自动核 SCHEMES↔目录一致）；`constraints.js` 加 `handleTribeVigilant` 纯叙事 handler。

**验证**：`_verify/_verify_knowledge_neuron.js`（30 断言）——归一化口径 / 落坑知识端到端→绕行念头 firing / **无知识长时间零 firing 负例** / 注册目录 gates 与单正权重纪律。全套 138 验证通过，仅 3 组既有 FAIL（contract/report/digit_leak，README 拆分遗留），无新增。

### v0.8.10 · 2026-09-25 · B3：纪元推进机制与老服生命周期（D1/D3 待拍板）

> 子线索 B3（`docs/29`）交付：落地纪元推进的**参数化评估骨架**与老服到顶处理的**文档方案**。
> ⛔ D1（推进公式）/ D3（老服轮回）均为开放决策点——本次只做"参数化 + 待拍板文档"，
> `config.eraAdvance.enabled=false`（默认）时 `tick()` 零副作用，线上行为与改动前完全一致。
> 方案与待拍板清单见 `docs/37`。

**① 推进机制参数化（`server/eraAdvance.js`）**：
- 公式 `progress = timeProgress × (1 + activity × activityBoostMax)`——时间打底（铁律 2：1:1 真实时间，不快进）+ 活跃度加速（经验×需求）。
- `ready` 仍要求过既有 `civilization.thresholds` 生态判据（农耕是"人多兽少"逼出来的）；且 **ready=true 也不翻档**（autoAdvance=false 基调延续），翻档仍由运营 `setUnitStage()`。
- 配置入口 `config.eraAdvance`：`timeBaselineDays/activityBoostMax/activitySatPerDay/requireEcologicalPressure/maxStage` 全可配。

**② 范式包按文明单元下发**：
- `getParadigmPack(unitId)` 只读返回该单元当前阶段该激活/该休眠的 eraGate 与神经元 kind（复用 `neuron/registry.catalog`），为"新服=原始纪元、老服=农耕/春秋纪元"提供下发接口。

**③ 老服轮回（D3）**：
- `planReincarnation(unitId)` 只产出计划对象（保留/重置/待拍板清单），`executable=false`，⛔ 不执行任何重置。玩家积累保留清单见 `docs/37 §3.2`。

**接线与验证**：60s tick（tickDispatcher 既有定时器）守卫调用，默认关闭态 no-op；`flushAllState` 加 `eraAdvance.save()`。契约测试 `_verify/_verify_era_advance.js` 全绿。

### v0.8.9 · 2026-09-25 · C2：统一知识层接三大对象（象群=最小文明单元原型）

> 子线索 C2（`docs/29`）交付：把 C1（`server/knowledge.js`）的知识项模型接上线索分解指定的三个世界对象——猛犸象群 / 部落 L4 知识库 / 文明对抗情报。三者共用"产生→存储→传播→灭失"同一机制，只是表达复杂度不同。状态【待评审】。映射文档见 `docs/36`。

**① 猛犸象群（行为记忆隐式存储）**：
- `server/fauna.js` 惰性 require `knowledge`；`recordDanger` 落坑全群目睹后**镜像** emit 一条 `trap_location` 知识项，载体=`{kind:'herd',id}`，传播 `within_group`。
- `recordExtinction`（象群全灭）开头调 `knowledge.onCarrierDead({kind:'herd',id})`——铁律 4：陷阱知识随群消失、不跨代继承。
- **行为侧一行未动**：避让/拒绝前进/换道仍读 `h.memory.dangers`；知识层只是并行账本投影。披毛犀 `hasMemory:false` 早退不 emit（天然对照）。

**② 部落 L4 知识库（显式条目）**：
- `knowledge.js` `KIND` 新增 `lore_subject`（C2 扩展 kind）。
- `server/workshop.js` `knowledgeView`：玩家查阅十一门学科 ⇒ emit `lore_subject`，topic=`lore:<subjectId>`，载体=该玩家；同学问多人查阅幂并、carriers 累加（=知识共享/代际教学落点）。

**③ 文明对抗（情报条目，随 A3 战报自动产生）**：
- `server/huntBattle.js` 新增 `emitIntelligence(battle,result)`，在公共出口 `writeChronicle`（胜/负/平/中止四钩共用）内调：战役结算 ⇒ emit `enemy_habit`，topic=`hunt:<猎物id>`，载体=参战猎人。无人参战 ⇒ emit 零载体返回 null（从未被发现=情报不存在）。

**④ 传播结算 tick**：`server/worldTick.js` 每轮 `knowledge.settle(nowMs)`（不裸起定时器，挂现有 60s tickDispatcher）。

**⑤ 纪律与验证**：三处镜像全 try/catch 兜底、失败不影响主流程；payload 只放结构标识（铁律 8 不弹现代词、不下发玩家）；载体只是弱引用字符串键（§1.8 不进 players）；落盘仍只走 store.js。新增 `server/_verify/_verify_knowledge_integration.js`（MUD_DATA_DIR 沙箱，三对象全链+负例+静态纪律）；`_verify_fauna*.js` 全套与既有验证器不新增 FAIL。行为读口暂未切到知识层，留待 C3 神经元反哺。

### v0.8.8 · 2026-09-25 · D2：L4 知识校正闭环 + C1 知识项接口

> 子线索 D2（`docs/29`）交付：L4 校正从"只写日志"升级为**闭环反馈**——校正结论（对齐/偏离）按文明单元聚合后作为范式包微调与运营决策输入；并与 C1 统一知识层打通（偏离样本=知识项来源之一）。状态【待评审】。设计与接口见 `docs/35`。

**① `server/behavior-correction.js` 扩展（不改既有校正逻辑）**：
- `markAligned` / `markDeviation` 末尾新增可选 `opts.unit`——传入才写 `entry.unit`；旧调用不传 opts 则不带 unit 字段（向后兼容）。
- 新增 `unitReport(unitId, recentLimit=10)` 与 `unitReports()`：按文明单元聚合校正日志，产出 `{total, aligned, deviation, byAction, byTier, deviationDir, recent}` 账本。无 unit 的历史记录归 `'default'`（与 L0 `ctx.unit` 缺省同尺）。★只读校正日志，不在线改神经元权重。

**② 新文件 `server/behavior-correction-bridge.js`（约 116 行，L4↔C1 唯一接缝）**：
- `sampleToKnowledge(deviationEntry, unitId)`：把一条 deviation 记录翻译成一次 `knowledge.emit()`，`kind='l4_correction'`（docs/32 §二允许 KIND 扩展）、topic 幂等键 `correction:<unit>:<action>:<direction>`、载体=`{kind:'unit',id}`、传播=文化级/代际（teaching）。
- 非 deviation 记录不登记知识项；同键重复 emit 幂等合并。`exportUnitDeviations` 批量导出、`unitKnowledgeSamples` 反查。
- 为何单开桥：L4 铁律要求"沙箱 world/ 下只出现 correction-log.json"，故不直接 require knowledge；且桥是显式按需调用，L4 在线跑批绝不自动 emit。**不改 knowledge.js 核心**。

**③ 运营后台**：`admin.js` `VIEWS` 新增 `correction`（`GET /api/admin/correction`），返回全部文明单元的校正报告 + 各单元已登记知识项数。裸共识率仅运营可见（铁律 1）。

**④ 纪律**：两文件均远低于 1500 行/80KB；无新定时器；落盘仍只走 store.js；L4 与桥源码均不 require neuron（验证器正则钉死）。`_verify_behavior_correction.js` 扩 §7–§9 全绿；全套 `_run_all.js` 仅 3 组既有 FAIL（contract/report/digit_leak，非本线索引入）。

### v0.8.7 · 2026-09-25 · B2：同服区域分片底座 + 战役临时合并/还原

> 子线索 B2（`docs/29`）交付：方案 X（同服区域分片，已定案）的工程底座——世界按区域分片、片间交互最少化；跨片最密集场景（大型狩猎/军事冲突）按战役临时合并相关片、结束自动还原；单进程承载。状态【待评审】。

**① 新文件 `server/sharding.js`（注册表 + 片间事件路由，约 260 行）**：
- **注册表**：`shards()` / `shardAt(x,y)` / `shardsNear(x,y,r)` 回答"坐标落在哪片 / 战场碰到哪几片"。关闭态（默认）世界=单片 `world`；开启态按 `config.sharding.regions` 划分，缺省 2×2 网格。
- **事件路由**：`on(type, handler, {shard})` / `emit(ev)`——事件默认不出片（片间交互最少化），全局订阅者照收；目标片正被某战役并走时，事件流水进战役合并上下文（`mergeEvents(battleId)`）。
- **铁律 2/4 不分裂世界**：本模块**不搬移任何世界状态**——玩家/兽群/资源/尸体仍各归其模块、同处一份共享世界。它只做"圈范围"的注册表，未来"按片错峰 tick"的消费方来读它即可；在那之前是接口齐全、零副作用的骨架。
- **战役合并钩子对接 A1**：`prepareBattleMerge(shardIds)` 返回 `{merged, onMerge, onRestore}`，形状严格匹配 `battleRuntime.start` 的 `spec.shards`——战役启动自动并片、`settle` 末尾自动还原，**不另起炉灶**。冲突校验先全量校验再落地（半并状态不残留）；`onRestore` 幂等。

**② 开关可配（`config.sharding.enabled`，默认 false）**：
- 关闭态：`shardAt` 恒返 `world`；`prepareBattleMerge` 返回空钩子（onMerge/onRestore=null）——与 battleRuntime 今天"不带 shards"的行为**完全一致**，现有玩法零影响。
- 开启态：分片路由生效，合并态在内存随战役生灭。

**③ 纪律遵守（docs/27 §3.5）**：
- 不裸起 `setInterval`；不导出 `save()`、不落盘（布局来自 config；合并态与 battleRuntime 同一取舍——进程重启后战役句柄消失，但被困巨兽等实体仍在各自模块存档里）；审计入口仍唯一挂在 `world.command`，本模块路由是世界内部投递管道、不产生审计记录；日志不写死模块数量。

**验证器 `_verify/_verify_shard_merge.js`（全绿）**：开关关闭回归（钩子为空、无合并残留）→ 开启后坐标路由与片间隔离 → 真 battleRuntime 全链（启动并片 → 合并窗口内审计照常落盘不丢不重、store 原语写的片内状态完整 → 结算自动还原）→ 异常路径（结算钩子炸也还原 / 重复并片冲突不殃及在先战役 / 重复 teardown 幂等）。沙箱 `MUD_DATA_DIR` 隔离。

**既有基线**：3 组既有 FAIL（contract / report / digit_leak）为 README 拆分遗留与 A1/A2 数字漏标，非本线索引入，本线索未新增 FAIL。

### v0.8.6 · 2026-09-25 · D3：神经元注册目录 + 监控面板 + 单元级生命周期

> 子线索 D3（`docs/29`）交付：按 `docs/15` 把"神经元有哪些、属哪一族、绑什么主体、谁在休眠"从靠人记得的约定，落成**可被自动核对的数据**。状态【待评审】。

**① 新文件 `server/neuron/registry.js`（只读目录，约两百行）**：
- **四族认知分类**（docs/15 §2.1 唯一口径）：A 行为决策 / B 社交认知 / C 知识关联 / D 观察样本。现有 37 个 kind 全部归 A（它们 firing 后都产 action/notice）；B/C/D 真实 kind（name_recognition / name_consensus / assoc_* / obs_sample）尚未落地，登记在 `PLANNED_KINDS` 预留。
- **`KIND_REGISTRY` = 已实现 kind 的唯一注册目录**：每个 kind 标注 family / domain（A 族内子分组：火塘/玩家照料/营地/生态全局/兽群/战斗）/ blurb。
- **`audit()` 自动核对**：SCHEMES ↔ KIND_REGISTRY 严格双向一致 + family 合法。新增 kind 漏登记 ⇒ 红（验收①）。A2 六个战斗 kind 已并入，不重复注册。
- **`snapshot(graph, {civilization})` 只读快照**：byFamily / byDomain / byKind 实时聚合（不写死模块数量，§3.5）+ `unitReport` 按文明单元汇总激活/休眠。

**② 运营后台「神经元」面板（docs/22 §六之二）**：
- 后端：`admin.js` 新增只读视图 `neuron`（调 `neuron.adminSnapshot()`，惰性 require civilization——避免模块加载期覆写 CFG 单元门禁 provider 而打破 `_verify_neuron_core` [13]）；新增写操作 `neuronSleep` / `neuronWake`（手动 CPU 休眠/唤醒，走 `audit()` 落日志；**不动 eraGate**——dormant kind 永不 firing 是 `core.isDormant()` 的硬保证，铁律 8）。
- 前端：`client/admin.html` 加「神经元」tab；`client/admin.js` 渲染四族计数 / 注册目录全表 / **文明单元级激活-休眠**（配合 B1 方案 X：同服旧石器部落 stage1 的战斗念头 dormant、新石器城邦 stage2 同源念头 active）/ 运行实例膜电位与休眠·唤醒按钮。

**③ 验证器 `_verify/_verify_neuron_registry.js`（24 断言全绿）**：
- kind 清单自动核对（SCHEMES↔目录双向 + 族别合法 + 37 kind）；
- 单元级激活/休眠：stage1 单元战斗念头 dormant，喂满信号膜电位恒 0、过 graph.tick 零事件（铁律 8）；单元翻档 stage2 后同源念头激活；同服双纪元并存；
- 手动 sleep/wake hibernated 翻转；admin 快照聚合自洽。

**纪律遵守**：registry 只读不落盘（不进 flushAllState）；未改 schemes/core 动力学；未触碰他人并行改动（config/world/worldTick/huntBattle/sharding）。既有 3 组 FAIL（contract / report / digit_leak）非本线索引入，未新增。

### v0.8.5 · 2026-09-25 · A3：猛犸狩猎挂到战役运行时 + tick 战报流

> 子线索 A3（`docs/29`）交付：把现有猛犸狩猎（侦查→驱赶→落坑→围困→收尾→结算）**无损迁移**到 A1 战役运行时上，每 tick 吐一条**叙事化战报**（铁律 1：零裸数；铁律 5：只写可见之事），结算胜负都入 `chronicle`。为未来"入侵/raid"留好同一个战报管道。状态【待评审】。

**① 新文件 `server/huntBattle.js`（观察/呈现层，约四百行）**：
- 三条钩子挂在既有流程上，**不改一行结算逻辑**：
  - `onPitfall(ev)`：`world.checkHerdPitCollisions` 在 `trapFromHerd` 后调用 → 开一场 `kind='hunt_mammoth'` 战役，锚定 `victimId`，状态机 stages = `scout/drive/trap/besiege/finish/settle`。
  - `onSpearKill(victimId, hunterName)`：`world.spearKillCmd` 刺杀得手后调用 → 战役 VICTORY。
  - `onBullHuntOutcome({player,herd,success,lines})`：`world.huntBullCmd` 正面拦公象的成/败两条返回前各调用一次 → 开一场短促战役立刻结算。
- `siegeOnTick(battle,now,dtMs)`：每 tick 读 `fauna.trapped` 真实状态——阶段迁移（愤怒→疲惫→绝望）吐一句叙事；象群回坑救援来回吐一句（防抖）；检测到 `victim.escaped`/`victim.dead(无 killedBy)` 自动 settle DEFEAT。
- **D7 伤亡规则**：所有 hunt 战役 `settlement.casualtyRule=null`，绝不擅自填"永久死亡+繁衍补充"。

**② 战报管道（tick → 玩家 → 编年史）**：
- `worldTick.js` 60s 循环改调 `huntBattle.tick(now)`（内部调 `battleRuntime.tick`），把新战报包成 `{kind:'battle_report', battleId, text}` 事件。
- `index.js` 世界 tick 事件分发新增 `ev.kind==='battle_report'` 分支 → `io.emit('world:notice', {type:'battle_report', battleId, text})`（复用既有 `world:notice` 广播通道，不新增 socket 事件名）。
- 结算钩子 `onVictory/onDefeat/onDraw/onAbort` 走 `chronicle.recordWorldEvent({type:'hunt_mammoth_victory|defeat|draw|abort', text, meta})`——**成功失败都留痕**（Level D-1 世界事件编年史，不触发四格漫画流水线，与既有成功狩猎复盘解耦）。

**③ 不破坏既有玩法（验证基线）**：
- 围猎分工 / 象群救援（`herd_rescue`）/ 收尾刺杀 / 拖架运输 / 正面猎雄 / 三种猎杀模式叙事——一行结算逻辑没动；钩子全 try/catch 兜底，失败不影响原指令返回值。
- `_verify_hunt_commands` / `_verify_hunt_balance` / `_verify_hunt_roles` / `_verify_hunt_not_hostable` / `_verify_fauna*` / `_verify_transport` / `_verify_battle_runtime` / `_verify_battle_model` 全绿。

**新增验证器**：`_verify/_verify_hunt_battle_report.js`（落坑开战役 / tick 战报流 / 阶段迁移叙事 / 刺杀 VICTORY 入史 / 自然困死 DEFEAT / 象群救援脱逃 DEFEAT / 正面猎雄一锤定音 / 全文无阿拉伯数字 / D7 casualtyRule=null / 失败也入史）。

**开放决策点（不擅自定案）**：
- ⛔ D7 伤亡规则仍为 null（A1 已参数化，A3 不设默认值）。
- 战役句柄不落盘（进程重启后被困巨兽仍在坑里，玩家继续「刺」即恢复；A1 骨架刻意取舍）。

### v0.8.2 · 2026-09-25 · A2：战斗神经元 + 代差战斗模型（复用层原型）

> 子线索 A2（`docs/29`）交付：落地 `docs/19 §3.3` 的复用层——把"狩猎猛犸 = 文明入侵"共用的**战斗念头**与**代差数值**做出来，与 A1 战役运行时对接。状态【待评审】。

**① 六个战斗神经元（`neuron/schemes.js` 扩展）**：
- 新增 kind：`battle_scout / battle_alert / battle_attack / battle_pursue / battle_retreat / battle_rally`。
- **整族 eraGate:2**（认知边界铁律 8）：旧石器部落脑子里没有"有组织地攻击/追击另一群人"，stage1 恒 dormant——注册/持久化/接口全在，膜电位恒 0、永不 firing。
- **gates 管许可、weights 管多想**（§1.5 纪律）：无敌人不警戒（`ENEMY_NEAR≥1`）、敌未溃不追（`ENEMY_ROUTED≥1`）、无号不聚（`MUSTER_SIGNAL≥1`）、小挫不撤（`OUR_LOSSES≥40`）、无利不打（`WAR_SPOIL≥1`+没基本胜算不浪战）。
- 配套：`dendrites.js` 加战斗树突族（`ENEMY_NEAR/ENEMY_WEAKNESS/WAR_SPOIL/OUR_LOSSES/...`，口径收敛在归一化）；`axons.js` 加对应轴突（`BATTLE_ALERT_STAND/HIGH` 分档）；`core.js` 加六个工厂 + `unitId` 单元级 eraGate（有 unitId 读 `eraUnlockedIn`，否则退回全局，向后兼容）。

**② 代差战斗模型（`server/battleModel.js`，纯函数）**：
- 基准：骑兵 3.0 vs 旧石器步兵 1.0；乘地形（旷野冲 ×1.5 / 林道 ×0.6 / 洞窟强攻折半）、乘季节（深冬远征 ×0.5，守方不受）、乘士气 [0.7,1.3] → 战力比 → 五档（overwhelm/edge/even/disadvantage/rout）。
- 可复算：同文明对拼=ratio 1.0/even；骑兵旷野夏季=5.84/overwhelm（代差碾压）；密林+战术防御=1.15/even（地形把碾压拉回相持）。
- **§3.4 四分歧点全参数化**：防御方智能（instinct/tactical）/后果深度（event/lasting）/目标可灭性（部落不可灭、只能击退掠夺）/第三方参与方。
- **铁律 1**：数值只在内部，`playerFacing` 只给档位 `lean`，不弹比率/战力。

**开放决策点（不擅自定案）**：
- ⛔ **D6 指挥模式**：`battleModel.COMMAND_MODE_STUB.decision=null`，讨论倾向"玩家下大方向+AI 执行细节"，待作者拍板。
- ⛔ **D7 伤亡规则**：本模块不算伤亡，不导出 casualty 函数；仍走 A1 的 `settlement.casualtyRule=null`。

**验证**：`_verify/_verify_battle_model.js`（21 断言全绿：基准表/代差边界/地形季节士气方向/四分歧点/D6D7 纪律/铁律1）；`_verify_neuron_core.js` 新增 [13]（战斗神经元注册/gates/stage1 dormant/解锁后生成端 firing），全套 75 通过 0 失败。

**数值文档**：`docs/34-代差战斗模型数值表-2026-09-25.md`。

### v0.8.4 · 2026-09-25 · F3：匿名神经元训练数据回流管道（合规骨架）

> 子线索 F3（`docs/29`）交付：按 `docs/19 §六`（已定案）的回流四约束，把 L0 behavior-log 中**已单独授权**的记录去标识化后落成离线 staging 文件。本版是**管道骨架 + 合规闸门**，状态【待评审】——不接玩家授权 UI、不接对外出站网络。

**新增 `server/data-backfill.js`**（叶子模块，不 require world/tickDispatcher）：
- **四约束钉在代码里**：①单独授权（`backfill-consent.json` 逐 pid 登记 `{grantedAt,v}`，可 revoke）；②默认关闭（`config.dataBackfill.enabled=false`，env `MUD_DATA_BACKFILL=1` 才开；关闭态 `exportBatch()` 直接 return 0、连文件都不建）；③去标识化（pid→`HMAC_SHA256(salt,pid)` 稳定假名、精确 ts→本地零点日桶、字段白名单 + 隐私黑名单 `FORBIDDEN_KEYS` 双保险）；④服务器不跑游戏 tick（无 `setInterval`/`setTimeout`、不 require world/worldTick；导出只能由离线脚本显式调 `exportBatch()`）。
- **★隐私双保险**：源头 `behavior-log.js` 本就不收原文；导出侧白名单摘完字段后再扫一遍黑名单，D1 将来误塞原文键会被整条丢弃。
- **在线/离线隔离**：behavior-log.json 是世界本地存档（只读），导出产物 `backfill-export.json` 是旁路 staging，tick/广播/flushAllState 都不碰；离线沙盒（D2 已定案不联网）走同一代码，作者本地开 env。
- **D1 扩展位**：`D1_EXTRA_WHITELIST`（当前空 Set）——D1 落地新字段时登记点路径即进导出，不改剥字段逻辑。
- 落盘只走 `store.js`（consent + staging 均原子写）；本模块无长生命周期游戏态，**不需进 flushAllState**。

**配置**：`config.js` 新增 `dataBackfill.enabled=false` 块（默认关）。

**验证 `server/_verify/_verify_data_compliance.js`**（`MUD_DATA_DIR` 沙箱，18 断言全绿）：默认关闭零流出 → 未授权有记录也零流出 → 授权后去标识化（无原始 pid/有稳定 pseudo/ts 变日桶/白名单在位/黑名单不命中/salt 不离服务器/同 pid 两次 pseudo 一致）→ revoke 后不再流出 → 源码静态扫描无 tick 钩子 → 导出只读 behavior-log 不改写。

**接口文档**：`docs/33-匿名神经元训练数据回流管道-F3-2026-09-25.md`（数据流图 + 授权/去标识化说明 + 与 D1 字段白名单对照表）。

### v0.8.5 · 2026-09-25 · D1：L0 行为采集规模化 + L3 文明单元级共识

> 子线索 D1（`docs/29`）交付：把 v0.8 试点的 L0 采集从「knowledge_view + 透传 result.action」扩为覆盖**狩猎/制作/托管/观察/研究台查阅**五大动作族；L3 共识支持**文明单元级群体信号**（与 B1 `civilization.js` 挂钩）。状态【待评审】。

**① L0 `server/behavior-log.js`**：
- 新增 **`mapWorldAction(result)`**：把 `world.command` 的宽伞 `scout`（70+ 返回点全塞一个 action）按中文 `result.title` 二级分流成规范枚举——`hunt`（掷矛/屠宰/跟踪/兽道…）、`craft`（打制/搓皮绳/抹墙/工事/熏制…）、`host`（`left_world` 托付族里 + 「托管·…」指令）、`observe`（瞭望/地标/水源/踏勘）、`gather`（捡食/拾荒）、`fire_start/fire_add`、`study`（请教/教手艺）；兜不住归 `other`。直取动作 move/drink/record/fish/search/eat(harvest)/rest(cancelled) 不变。
- **情境指纹新增 `ctx.unit`**：取 `player.unitId||civUnit`，缺省 `'default'`（与 B1 默认单元同尺）——L3 单元聚合的分组键。玩家暂未挂 membership，现阶段一律 default。
- `record()` extra 白名单新增 `err`：仅 `ok=false` 时落 ≤40 字失败短码，不抄 message 全文；★隐私铁律不变（仍无 rawCmd/text/args/input/content）。

**② 埋点 `server/index.js`**：`player:command` 处改用 `behaviorLog.mapWorldAction(result)` 落 action（原先透传 `result.action`，scout 全糊一团）；失败短码透传。`workshop.js` 的 knowledge_view / knowledge_seek_ecology 直埋不变。

**③ L3 `server/behavior-consensus.js`（仍★只读无副作用）**：
- `actionConsensus(action,season,region,windowMs,opts)` 新增第 5 参 `{unit}` 单元过滤（旧 4 参调用零改动）。
- 新增 **`unitActionConsensus(unitId,action,season,windowMs)`** 与 **`unitGroupConsensus(unitId,season,windowMs)`**（返回 `{action:0-100}` 群体信号 map，样本不足动作不出现）；`getConsensusSignals(pid,{unit})` 带 unit 时附带 `unitGroup`，不带则与试点期形状完全一致。
- 吞吐：在线混合约 16 人（`docs/19 §五`），单遍 O(n≤5000) 扫描毫秒级可承受；未上 60s 时间缓存（`_verify_seed_curious_consensus` 依赖写后即读新鲜度），mtime 级增量缓存留待 F2 压测。

**④ 回流对齐**：`data-backfill.js` 的 `D1_EXTRA_WHITELIST` 登记 `'ctx.unit'`（D1 新字段只有显式登记才随授权回流）。

**枚举口径文档**：`docs/03-神经中间件/D1-L0动作枚举与覆盖清单-2026-09-25.md`（动作枚举表 + 五族覆盖清单 + ctx/L3 接口对照）。

**验证**：`_verify_behavior_log.js` 新增 §6 mapWorldAction 全枚举分流 / §7 ctx.unit / §8 err 短码；`_verify_behavior_consensus.js` 新增 §8 单元级聚合（跨单元隔离/样本门槛/unitGroup map/向后兼容）。全套验证器仅 3 组既有 FAIL（contract/digit_leak/report，非本线索引入），**0 新增 FAIL**。

### v0.8.3 · 2026-09-25 · C1：统一知识层（知识项与载体集合模型）

> 子线索 C1（`docs/29`）交付：把 docs/19 §四"知识生命周期"从三个对象（象群 danger 记忆 / 部落 L4 / 情报）抽象为统一模型层。
> 本版是**纯模型骨架**（状态：【待评审】）——三大对象接入由 C2 做；本版不接任何既有行为，`_verify_fauna_*` 等全绿是红线。

**新增 `server/knowledge.js`**（约 400 行，叶子模块，**不 require world**，无环）：
- **知识项**：`kind`（trap_location / threat_warning / prey_route / enemy_habit，C2 可扩）+ `topic` 语义键（同 kind+topic 幂等合并）+ `payload` 黑盒（本模块永不读其内容）。
- **载体集合**：carriers 只是弱引用 `{kind,id}` 键集合——**不持有载体实体、不进 state.players**（§1.8 布景不是角色）；谁死了由调用方调 `onCarrierDead(ref)` 摘挂。
- **传播参数化**：`propagation.{scope, latencyMs, trigger}`——scope（within_group 群内警告 / contact 当面 / cultural 文化级）记录在项上；`latencyMs` 是真计时（transmit 排 pending，到期由 `settle(nowMs)` 惰性结算）；候选名单由调用方按世界几何圈定（本模块不知道兽群在哪）。
- **两大灭失条件可触发**：① **载体全灭**=最后一个载体摘空 ⇒ 项立 `extinct`，墓碑留档（`listExtinct` 仅审计），`have/query` 永不可见、不借尸还魂；② **从未被发现**=`emit` 无载体 ⇒ 返回 null 不创建（未暴露的陷阱=威胁知识为零）。
- **铁律 4 落点**：死亡即摘挂、**不继承给新载体**；同 topic 灭失后再被发现=新 kid、新条目。
- **落盘纪律**：只走 `store.js`（persist 别名），文件 `.data/world/knowledge.json`；已加进 `index.js` 的 `flushAllState()`（`_verify_shutdown` 自动核对）。**不裸起任何周期定时器**（传播到期靠公开入口惰性结算）。
- **时钟纪律**：模块自带 `clockNow`——公开入口收到 nowMs 即推进它，未传 nowMs 的惰性 settle 跟着注入时钟走（测试大 dt 快进不会被墙钟一口气结清 pending）。

**验证 `server/_verify/_verify_knowledge_lifecycle.js`**（沙箱 `MUD_DATA_DIR`，29 断言全绿）：
负例先行（零载体 emit=null / 未暴露陷阱 query 恒 null）→ 产生（象群目睹落坑）→ 传播（latencyMs=1000：500ms 未学会、1500ms 学会）→ 单载体死亡摘挂不灭失 → 最后载体全灭=灭失（query/have 全空、墓碑留档）→ 灭失不复活（同 topic 再发现=新 kid）→ save/load 往返状态与墓碑完整恢复 → 静态纪律（不 require world / 不裸定时器 / 不直写 JSON）。

**接口文档**：`docs/32-统一知识层-C1知识项模型与C2接口-2026-09-25.md`（数据结构 + C2 三对象接入契约 + C3 神经元反哺入口 `have(ref)`）。

### v0.8.2 · 2026-09-25 · B1：文明单元状态容器（eraGate 降级到单元级）

> 子线索 B1（`docs/29`）交付：把 `server/civilization.js` 的"服务器全局单一文明阶段"扩展为**文明单元级容器**——一个部落/城邦 = 一个独立纪元状态。方案 X（同服区域分片，D4 已定案）的状态底座；神经元实例级按单元绑定 dormant、范式包按单元下发留给 B2/B3/D3。

**`server/civilization.js` 重构为单元容器**（单文件，落盘仍走 `store.js`/`persist`，已在 `flushAllState`）：
- **`units` 容器**：`{ [unitId]: { id, stage, stageSince, pending, history } }`。每个单元独立持有自己的阶段/达标评估/可追溯历史；翻档与评估只作用于目标单元，同服可并存 ≥2 个不同纪元的文明单元、互不干扰。
- **新 API**：`listUnits()` / `getUnit(id)` / `createUnit(id,{stage})` / `unitStage(id)` / `unitUnlocked(id,gate)` / `unitSince(id)` / `unitPending(id)` / `unitHistory(id)` / `setUnitStage(id,to,reason,now)` / `evaluateUnit(id,signals,now)`。
- **旧 API 全保留、行为不变**：`stage()`/`unlocked(gate)`/`since()`/`pending()`/`history()`/`evaluate()`/`setStage()` 一律作用于默认单元 `default`；`config.eraUnlocked(gate)` 不变。新增 `config.eraUnlockedIn(unitId, gate)`（经 `setUnitEraProvider` 注入，避免循环依赖）。
- **读路径优雅降级**：未知/未归属单元按 `config.civilization.stage` 默认阶段算（未归属实体走全局默认纪元）。
- **旧数据兼容迁移**：`civilization-level.json` 升到 `schemaVersion:2 = { stage, stageSince, pending, history（默认单元投影）, units:{...} }`。读到 v1 顶层 `stage` 时自动迁入 `units.default`；顶层字段每次 save 重写为默认单元投影，旧读者/旧验证器无感。
- **基调不变**：`autoAdvance=false`（单元评估只记 pending、不翻档）；铁律 8 未解锁念头不 firing、不推 notice 不变。

**验证 `server/_verify/_verify_civilization_unit.js`**（沙箱 `MUD_DATA_DIR`，全绿）：v1 老档自动迁移 → 同服三单元（旧石器部落 stage1 / 农耕城邦 stage3 / 默认 stage2）并存 → 门禁隔离（同个 `eraGate:2` 对部落关、对城邦开）→ 翻档/评估互不污染 → 未知单元读降级 → 落盘 `units` 容器 + 顶层投影双读兼容 → 旧全局 API 形状回归保护。

**未动既有行为**：所有消费 `config.eraUnlocked`/`civilization.stage()` 的模块（smoke/learn/elder/world/neuron core/ecology/admin）仍读默认单元，零改动；`_verify_cognitive_boundary` / `_verify_domestication` / `_verify_elder` / `_verify_dried_meat` / `_verify_food_preserve` / `_verify_smoke` / `_verify_neuron_l1l2` / `_verify_shutdown` / `_verify_store` / `_verify_injection_guard` 等保持绿。

### v0.8.1 · 2026-09-25 · A1：通用战役运行时（五要素引擎骨架）

> 子线索 A1（`docs/29`）交付：把现有"猛犸狩猎流程"的生命周期提炼为与题材无关的战役运行时。
> 本版是**引擎骨架**（状态：【待评审】），狩猎流程尚未迁移——迁移由 A3 做。

**新增 `server/battleRuntime.js`**（约 280 行，叶子模块，不 require world，无环）：
- **五要素参数化**：调用方在 `start(spec)` 时注入 `participants`（攻击/防御/第三方，多参与方）、`target`（战利品钩子）、`battlefield`（坐标/半径/地形/季节）、`stateMachine`（阶段序列可配，默认 `scout→contact→engage→pursue→settle`，狩猎可换 `scout→drive→trap→besiege→finish→settle`，入侵可换 `scout→contact→pillage→pursue→settle`）、`settlement`（胜负钩子 + 伤亡规则）。
- **生命周期**：`start → tick(now) → advance(stage) → settle(outcome, result) → teardown`。`settle` 自动调 `teardown`；幂等；异常路径（onRestore 抛错）也保证战役从注册表移除、无残留。
- **战役期间临时合并相关片**（docs/19 §五）：`spec.shards.{ onMerge, onRestore, merged }`——start 时调 `onMerge`，teardown 时调 `onRestore`。引擎不假设片长什么样，只保证"合并必发生、还原必发生"。
- **tick 战报制**（D5 已定案）：每 tick 产生一条叙事战报 `{ts, stage, text}`，**无数值化**（铁律 1），存在 `battle.reports`，由题材侧决定怎么广播/入史。
- **tick 走哪里**：⛔ 不裸起 `setInterval`（docs/27 §3.5）。`battleRuntime.tick(now)` 挂在现有 `60s:world+flush`（tickDispatcher）定时器上——在 `worldTick.js` 的 `tickDecay` 末尾以 try/catch 调用，无活动战役时零开销。
- **时长上限**：`maxDurationMs`（默认 3 小时）到点强制 `DRAW`，防战役挂死。
- **持久化边界（刻意取舍）**：战役句柄在内存，不落盘；underlying 实体（被困巨兽 / 兽群 / 尸体 / 拖架）仍由 `fauna` / `carcass` 各自落盘。进程重启后句柄消失，但被困巨兽仍在坑里、玩家仍可走既有指令收尾。A3 迁移狩猎时再决定是否把战役句柄也落盘。
- **⛔ D7 伤亡规则（开放决策点）**：`settlement.casualtyRule` 默认 `null`。未拍板时 `settle` 跳过伤亡应用、在战报里记一条"（伤亡如何处置——还没个定法，这一遭先不记账。）"并打 warn 日志；**绝不擅自填"永久死亡+繁衍补充"或任何其他倾向**。拍板后由调用方传入函数即可。

**验证 `server/_verify/_verify_battle_runtime.js`**（沙箱 `MUD_DATA_DIR`，9 组断言全绿）：
启动五要素齐全 → tick 产出无数字战报 → advance 阶段迁移 → D7 null 跳过伤亡/teardown 还原无残留 → 同一引擎跑 raid 题材（不同 stages + 第三方参与方）→ 超时长强制 DRAW 且 D7 已配置时被调用 → onRestore 抛错不残留 → 缺必填 start 抛错 → settle 幂等。

**未动既有行为**：`worldTick.js` 只在末尾加了一行 `try { battleRuntime.tick(nowMs); }`，`_verify_hunt_*.js` / `_verify_fauna_*.js` / `_verify_tickDispatcher.js` / `_verify_injection_guard.js` / `_verify_shutdown.js` / `_verify_store.js` 全部保持绿。

**待作者拍板项（A1 范围内）**：
- D7 伤亡规则：讨论倾向"永久死亡 + 繁衍补充"，**未拍板**。引擎已参数化，传入即生效。
- 战役句柄是否落盘（重启后是否要恢复未结算战役）：本版默认不落盘，待 A3 迁移时定。

### v0.8.0 · 2026-09-25 · 第二个分水岭：族群文明的知识体系化开启

> 从 v0.8.0 起进入**第二个大的分水岭阶段**：第一阶段（v0.1–v0.7.22）解决"角色如何在荒原上活下来"；第二阶段解决"**族群如何把经验沉淀成知识，知识又如何反哺观察与行为**"。本轮为阶段开局，命名 / 知识 / 行为进化三线齐落（文档先行，代码随设计稿落）：

**① 命名系统（观察—称呼—认领）**——新角色**无名字**（创建只选头像 + 性别，`name=null`）；称呼由**其他玩家在观察后给出**（系统推荐 + 玩家自输入，`server/naming.js` 状态核心，不直接 emit socket）；被喊者收提醒后**认领或否认**，否认等下一个称呼；**族群全体用同一称呼呼喊时，即使未认领也事实生效**；认领后**单人系统交互不显示名字、玩家间交互显示称呼**。配套两道防线：`nameFilter.js`（词库 + 规则两层：只挡现代侮辱词 / 出戏词，不限制古朴短名）+ `nameSemantics.js`（**方案 A 结构化拆词**——认领称呼拆为 方位/特征/身份 三槽位，关联角色场景与身份信息成**训练样本**反哺观察系统；不做向量化）。`identityClaim.js` 统一 socket（`identity:claim / identity:probe`）与工作室 REST（`/api/identity/*`）两路"密钥 → 身份 → 活角色摘要"逻辑，避免两处漂移。

**② 知识库 / 工作室（登录后额外知识界面）**——`client/workshop.*` + `server/workshop.js`（**唯一数据层**：REST `/api/workshop/*`，不建 Socket.IO、不 enterWorld、双开互不干扰；吸收并废弃旧 `studio.js` 的叙事化词表）：知识库 tab 接入**十一学科引路入门**（`docs/14-知识库/`，物理学→医学）+ **查阅活跃度浮出**（个人 / 全局轨迹）；研究台探索面板**已探索 vs 未探索**（探索迷雾）；T1 区域探索入史（北境 / 中部 / 南境首次踏入自动入史册）+ 史册页 `?type=` 过滤 / 分类筛选 / 时间线 + 深链知识中心（`workshop ?tab=`）。

**③ 玩家行为进化（神经元全域管理系统 · L0/L3/L4 试点落地）**——`docs/03-神经中间件/大神经元模型-玩家行为进化-整体框架-2026-09-25.md` 定五层架构（L0 采集 / L1 个体 / L2 关联 / L3 共识 / L4 校正），本轮落地管线三件：**L0 行为采集**（`behavior-log.js`：动作枚举 + 粗粒度情境指纹，★隐私铁律——**不记输入原文**，无 rawCmd / text / message 字段）、**L3 统计共识**（`behavior-consensus.js`：L0 × workshop 查阅记录 → 群体级信号，★只读无副作用、绝不写盘）、**L4 知识校正**（`behavior-correction.js`：证据三档知识基线 × L3 群体共识率 → 对齐/偏离校正日志 `correction-log.json`，★**永不在线修改神经元权重**）；L2 侧试点 **seed_curious 共识信号注入**（粟作物候端到端链路）。全架构与 A/B/C/D 四族扩展、P1/P2/P3 分期见 `docs/15-神经元全域管理系统-架构补充.md` + `docs/03-神经中间件/全域神经元管理系统-设计方案-2026-09-25.md`（待评审）。

**④ 历法 / 文明 / 命名史等文档定稿**——历法三件套（`docs/02-时代规则/历法-核心准则-双轨观测与自然分工.md` / `历法-原始人类观测分工推演-2026-09-25.md` / `历法-19年置闰与十字架刻度几何-原理分析-2026-09-25.md`：十九年置闰数学 / 耕种绳协议 / 刻度偏移方程 / 十字架几何）；文明进化引擎（因果规则手册 + 主干标准剧本回归测试 + 架构图）；文明落地方案（**双游戏文明进度联合**：单服务器文明阶段推进架构）；`docs/14-中国命名史查询依据.md`（四要素【案例/原理/史实/来源】+ 证据三档【已查证/待核/一方称】+ 13 类短名模式，命名系统的史实底座）；`docs/17-资料生产/`（短名词源扩充 location 30 / feature 50 / identity 24 词、观察描述模板库 126 条、古文字词条库 27 字——三份数据均与基础词表 / nameFilter 零冲突校验）；`docs/18-刻痕历法文字与框架论.md`（刻痕起源考古证伪 + 四层框架论）；`docs/00-服务器史诗/核心思维-作者主权与推理合规准则-2026-09-25.md`。

**⑤ 版本与验证**——`package.json` 0.7.22 → **0.8.0**；`server/_verify/` 新增行为管线 / 命名认领 / 工作室 / seed_curious 共识等验证器，总量 **120 个**。

### v0.7.21 · 2026-09-23 · 死因管理整体关闭 + 系统不再发仓 + 新增技能「辨食」（用户定案三条）

> 来源：用户定案 ——
> ① *"先不做死因管理的系统，也不统计，因为不影响游戏的可玩性，也暂时不管理恶意玩家。因为以后要考虑收点卡，频繁死，也浪费玩家的钱。所以用未来的营运策略来管理。"*
> ② *"离线托管吃东西，是一个技能……所以，游戏初期不设置公共粮仓，玩家自己的洞穴内的东西，任何人都可以拾取。"*
> ③ *"肉类坏掉不能食用的问题，需要增加一个判断食物是否可吃的技能，这样托管也不怕有问题，增加神经元对肉类和粮食坏掉的管理。"*
> （③ 的两处追问定案：授予方式 = **进引导 + 长者补教**；吃到坏肉的后果 = **吃下去才知坏，会致病**。）
> 前两条属**减法**：把系统替玩家做掉的事，还给玩家与社会机制。第三条**不是加难度**——
> 它落的是铁律 8 第一类"真实但不被认知"：腐坏**照实算**，只是"看得出坏没坏"要学。

**A. 死因管理整体关闭（`config.death.enforce = false`）**
- 关掉的不是"某一档"，而是**三条一起**：`judgeDeath` 不跑 `neglect` / `repeat` 判据、`finalizeDeath`
  **不写**判定字段、`enterWorld` 的出生门禁放行。**既而"也不统计"**：`identities.json` 里
  **连 `malicious` / `judgedAs` 这两个键都不存在**（不是写成 `false`）——连"某次死被看过一眼"的痕迹都没有。
- ★ **判据是"关着的"，不是"删掉的"**。两条判据、`rebirthRestrictionText` 文案、`rebirthStatus` 接口
  全部保留（`judgeDeath` 里以**墓志铭**形式写明两处已知冲突，见下），将来接点卡运营时可原样打开。
  就地打开一次仍会正常工作 —— `_verify_death_identity.js` §5.6 就是钉这一条的。
- 顺**补了一个真洞**：旧代码只有"下一次死亡时顺手清掉限制"这条归零路径，而**受限身份建不了号 ⇒
  死不了 ⇒ 永远走不到那一次**。于是"营运期开过又关"会把当时的受限身份锁在门外直到窗口自然到期。
  新增 `identities.clearRestriction()`，`enterWorld` 在关闭态**就地解禁**（§5.7 钉住）。
- ⚠️ **恢复之前先读** `world.js#judgeDeath` 的墓志铭：① `repeat` 没有死因过滤 ⇒ 72h 内三次**自然死**
  也会判恶意，与铁律 7「自然死不受罚」直接冲突；② `harsh` 托管档下"离线死在洞里 + 仓里有粮"是**设计**
  （没人替你取粮），而 `neglect` 恰好把这**同一个情形**判成"守着满仓自绝"。**别直接打开开关。**
- 铁律 7 与 `AGENTS.md` 收工自检同步更新（新增一条"死因开关只有一个读点"）。

**B. 系统不再设公共粮仓（洞内堆放点，`kind:'ground'`）**
- **删掉两个自动登记点**：`world.initCaveLarder()`（世界启动按岩洞坐标登记 `larder_cave`）与
  `world.registerShelterStore()`（洞开凿完成登记 `larder_cave_<洞id>`）。⇒ `world.init()` 之后
  `larder.json` 里**一处都没有**：荒原上还没人堆过东西。
- **懒创建**：`larder.ensurePile(洞id, 洞心x, 洞心y, 洞名)` —— 唯一的诞生地是"有人在**完整**岩洞里
  真放下吃食"那一刻（`world.storeToLarderCmd` / `unloadTravoisCmd` 共用的 `ensurePileHere`）。
  一洞一堆（id `pile_<洞id>`），半成品洞里放不了（没挖完的洞不挡风）。
- **容量小**：`CAPACITY.ground = 400`（冻窖 4000）——一摊地面堆不下"一冬的粮"，这正是把玩家推向
  冻窖（`CACHE_PIT` 工艺）与肉干（熏制 / 晾干）的原因，也让"文明度解锁保存法"有落点。
- **无归属、无锁、无账目**（铁律 7）：别人的洞里堆着的东西，走过去一样能拿走 —— 这是**设计不是欠债**。
  系统也不再"替你管仓"：离线 `sustain` 代食仍走 `larder.takeForNearest`（就近取用），
  但**仓是人堆的**（`离线托管吃东西是一份技能` = `steward`，v0.7.19 已落地）。
- **旧档不丢东西**：`world.migrateLegacyLarders()` 把老档里的 `kind:'cave'`「岩洞公共仓」
  **就地改格**成该洞的堆放点（`larder.rekindStore`：换 id / 换 kind / 降容量），**里面存着的吃食一份不动**
  ——超容的堆放点会自然地"塞不下了"，只能靠取出/吃掉慢慢腾地方。
- ⛔ **别把"自动建仓"加回来**：那正是这条定案要拿掉的东西。缺粮的正面解法是**工艺**。
- 顺修一个旧坑：堆放点登记在**洞心**，而洞是 40×150px 的矩形 —— 人站在洞口离洞心 60–70px，
  旧版"`larder.nearby(..., 20)`"的取用方式在这里**永远够不着自己洞里的东西**。
  新增 `world.storeAt(player)`（先脚下 20px，再"我在哪个洞里"⇒ 该洞的堆放点），三处存取指令与卸架共用。

**C. 新增技能「辨食」（`food_safety`）—— 铁律 8 第一类的地面落点**
- 判据在 `skills.knowsFoodSafety(player)`：**认不认得出吃食坏了**。
  `hasSkill('food_safety')` 为真 ⇒ 认得；**没有 `tutorial` 字段**（引导之前的老档 / 系统种子角色）
  ⇒ 视为认得（兼容取向**与 `requireSkill` 同源**：老档不被新限制惩罚 —— 升级前他本来就能看见"发馊"）。
- ⛔ **判据只落在"呈现"上，绝不落在结算上**。`life.isFoodSpoiled` 处处照实算，被门禁的只是
  "这句话说不说"。若有人写出 `if (!knowsFoodSafety(p) && isFoodSpoiled(...)) return false`
  （"不会辨食就吃不坏"），那是把认知边界**反着**用 —— `skills.js` 该函数头注释里钉着这条。
- **授予**：引导第 7 步「找点吃的」`grants: { type:'skill', key:'food_safety' }`
  （吃的动作不用教，**"认得出坏没坏"要教**）+ 长者「请教 辨食」补教（老档的补救路径）。
  老档存量由 `skills.backfillTutorialGrants()` 在同一不变量下补齐（`_verify_steward.js` §2.1 钉住）。
- **坏食管理神经元 `food_rot_guard`（v0.7.21，同一定案的"管理"一半）**：`neuron/schemes.js` 新增，
  绑玩家（scope=player）。**两道门必须同时开**才起念头——`FOOD_SAFETY ≥ 1`（认得辨食，**不会辨食的人脑子里没有"这肉要坏了"的念头，永不 firing**，铁律 8 第一类）+ `FOOD_ROT ≥ 50`（身边吃食确实临期/已坏，别去烦正常玩家）。
  触发后：**在线 ⇒ 只提醒处置**；**托管/离线 ⇒ 自动清掉已发馊的吃食**（行囊 + 脚下仓，`clearSpoiledFood`，"托管再久也不误食馊肉"）；**harsh 策略 ⇒ 不代劳**（与明火/照料同口径）。判据只落门控、不动结算——`isFoodSpoiled` 照实算。喂线见 `world.foodRotRaw`、清理见 `world.clearSpoiledFood`/`countSpoiledFood`；验证 `_verify_neuron_food_rot.js`（27 断言全绿）。
- **六处呈现站点全部按档门禁**（`_verify_food_spoil.js` §0 / `_verify_larder.js` §6 钉住）：
  行囊 scout `（发馊）` · 行囊 member"别吃" · 盘点 scout · 盘点 member · 取窖提示 ·
  以及 `eatFromBag` 的**两档文案**（认得的人下口前就点破；不认得的人**咽下去才尝出不对** ⇒ 染病 + 扣健康、不补饥）。
- 兼容/回归保障：`_verify_transport.js` 那条"冻结的肉不该标发馊"补了**前提断言**——
  从这一版起"没看见发馊"只有在"他认得出"时才有证明力，否则断言会变成空洞的真。
- 门禁是**防御性**的：引导不可跳过 ⇒ 正常玩家走到第 7 步必授。`cmd: []`（同 `steward`）——
  它不拦任何指令，只决定"看不看得出"。

**D. 验证**
- `_verify_larder.js` 22 → **38 断言**（新增"启动时一处都没有""懒创建一洞一堆""迁移不丢存量"
  "目标 id 占用不覆盖"等；含"world.js 里没有 `initCaveLarder` / `registerShelterStore`"的源码层防线）。
  再 +6 → **44**（§6：盘点文案的辨食门禁，member / scout 双档 + 老档兼容）。
- `_verify_death_identity.js` §5 整段重写：关闭态语义 + 「名单里没有那两个键」+ 就地打开复活的对照。
- `_verify_shelter_build.js` 23 → **34**（新增"挖成后洞里仍然什么都没有"→"存窖就地腾出一摊"→
  "站洞角也够得着"→"半成品洞里放不了"整条真链路）；`_verify_hosting_policy.js` / `_verify_smoke.js` /
  `_verify_transport.js` / `_verify_camp_defense.js` 同步改口径（验证器自造 `kind:'ground'` 的摊子）。
- 辨食相关：`_verify_food_spoil.js` +12（§0 整段新增：未辨食看不出 → 照样吃得坏 → 长者补教 →
  兼容三分支）；`_verify_tutorial_neuron.js` [1c] 钉第 7 步授予；`_verify_elder.js` §4 新增
  "「请教 辨食」端到端"与"表驱动 ⇒ 新授予自动进长者名目"；`_verify_steward.js` §2.1 新增
  "老档补齐必有 `food_safety`"。

### v0.7.22 · 2026-09-23 · 食物保存（晾干 / 烤干）接文明度门禁 + 知识私有

> 来源：用户 Phase B 定案 —— *"需要在背阴通风的地方放置食物，肉类还要增加烤干和晾干的技能。作为文明度解锁的因子。"*
> 范围（经 AskUserQuestion 确认）：① 保存法 = **新增被动技「晾干」**（不靠火、单人可操作）+ 保留火制「做肉干」；② 文明度因子 = **由文明门禁 `eraGate:2` 解锁**（不改 `civilization.evaluate()` 进阶逻辑）。

**A. 新增「晾干」工艺 `air_dry`（不靠火，单人慢干）**
- `CRAFTS.air_dry`：6 份鲜肉 → 2 份 `dried_meat`，约 12 时辰（无明火加速，比火制慢一倍）；`shadedVentilated: true` ⇒ `startCraft` 强制要求在**岩洞背阴通风**处（以 `inCave()` 代理），露天被「背阴通风处才能挂肉阴干」拦截。指令别名：`晾肉 / 阴干 / 晾肉干 / 挂肉阴干 / 背阴处晾肉 / 风干肉条`。
- 与火制「做肉干」**同源产出**（`dried_meat`，常温 60 天、冻窖可存满上限），区别只在"靠不靠火 / 快慢 / 协作"。

**B. 两道闸门：`startCraft` 先查「须被教」、再查「文明门禁」**
- `dried_meat` 与 `air_dry` 均加 `requireTaught: true`（知识私有，仿「辨食」）+ `eraGate: 2`。
- 修正一处**既有漏洞**：`availableCrafts`（清单侧）按 `eraGate` 过滤，但**开工入口 `startCraft` 从未查 `eraGate`** —— 现补 `cfg.eraGate && !CONFIG.eraUnlocked` 拦截（"这个年代还没有人想到把肉存起来"）。
- 顺手把"存肉"设施也纳入同一门禁：`smoke.js` 的 `deposit()` 与 `ensureSmokePoint()`（熏沟 / 熏房）加 `CONFIG.eraUnlocked(2)` 拦截 —— 认知边界一致：这个年月还没想到存肉，熏制也不该出现。

**C. 解锁路径不另改引导**
- `elderTeachables()` 遍历 `CRAFTS`，凡 `eraGate && CONFIG.eraUnlocked` 的工序**自动进「请教」清单**；`elder.canTeach` 也已查 `eraGate`。⇒ stage≥2 后长者「请教 晾肉 / 做肉干」即可学，**无需改 `tutorial.js`**（阶段 2 是未来文明知识，经长者补教更符铁律 8）。

**D. 验证**
- 新增 `_verify_food_preserve.js`（**15 断言**）：stage=1（即便被教过）两工艺均被文明门禁拦截 / stage=2 未受教被「先有人教」拦截 / 露天被「背阴通风」拦截、岩洞内开工成功 / 托管 12h 产出 2 份肉干 / 肉干常温耐放对照。
- 修复 `_verify_dried_meat.js` 与 `_verify_smoke.js`：进测试前 `civilization.setStage(2)` + `skills.setCraftTaught`（适配新加的 `requireTaught` + `eraGate`）。
- 验证器 **71 → 72 项**，全绿。

### v0.7.20 · 2026-09-23 · 主动歇下「托付族里」+「这一趟 · 交代」+ 族中长者（`请教`）

> 来源：用户六条定案。本版**不加新玩法难度**，补的是三处"玩家手里缺的东西"：一个**能主动下线**的指令（原来只能靠关页面）、一张**下线卡片 + 之后可回看**的行动报告、以及一个**常在的教官**（族中长者）。
> 另**顺带修好一个一直挂着会崩的指令**（`当日日志` / `查看日志`，见 D）。
> 三个新模块：`report.js` / `elder.js` / `commands/elder.js`；两个新验证器：`_verify_report.js` / `_verify_elder.js`。

**A. 主动下线「托付族里」+《这一趟 · 交代》（新模块 `server/report.js`）**
- **为什么需要它**：原先"离线"只发生在**断线**时——玩家没法主动歇下，也就**读不到**自己离线那段的行动报告（人一走，页面就没了）。现补一条指令：`托付族里` 主动歇下，角色**留在世上**由族人照看（`config.hosting.policy` 那套保护阶梯照常生效），玩家随后可以慢慢读。
- **报告两条路**（用户定案"下线卡片 + 之后可回看"）：① 歇下瞬间**盖屏卡片**（`session:report`，`mode='left'`）交代"这一趟做了什么、哪些活计留给了族里、往后谁替你张罗"；② 之后随时打 `报告 / 查看报告 / 上次的交代`（`mode='review'`）同卡片落回终端。再上线的回归简报（`life:briefing`）会附 `reportHint` 提示这条入口。
- **"留了哪些活计"是真算的**：`describeRunningWork()` 按 **离线许可**（`permit.hasPermit`）分堆——**许可在手**的活计（赶路 / 打制 / 施工 / 补火）**接着做**；**未解锁**的（离合项：修陷阱 / 搬石球 / 战利品分配，以及未学过的手艺）**当场作废**——与 §1 铁律 6 的 S4 离线许可**同一判据**，不另写一份。
- **不是流水账**：`noteSessionEvent()` 只留**第一条指令**（玩家敲"往东走 3 小时"后跟着几百条转场日志，全记下来等于没记）、60 秒去重、单条 80 字、上限 40 条；**只收在线频道**（托管记录另有一份）。卡片里每个时辰都带 `[HH:MM]`。
- 会话缓冲**不落盘**（它是"这一趟"的），但 `lastSessionReport` 落盘（不然歇下后重连就翻不回来了）。
- ⚠️ `report.js` **不 require world**（避免成环）、不写文件、**永不抛**。⚠️ `world.js` 里 `require('./report')` 必须**起别名**（`sessionReport`）——`observe()` 里有个局部 `const report` 会把它遮蔽掉（本项目有前科，`store` → `persist`）。这条由 `_verify_report.js` 钉住。

**B. 族中长者（新模块 `server/elder.js` + `commands/elder.js`）**
- **用户定案**：族长取 **b 案 · 有位置、不可杀**；**永久可以学新手引导任务**；**NPC 不代工**。
- ★ **他是布景，不是角色**：⛔ **不进 `state.players`**。一进去会**同时**触发四件事、且**一件都不报错**——① `roster()` 把他当在场族人广播；② `tickLife()` 按真实时间把他饿死并走 `finalizeDeath`（编年史 / 碑文 / 身份层全被牵连）；③ `trapTrigger` 与冲突指令把他当可作用目标（"不可杀"当场作废）；④ `savePlayer` 给他写一份存档（重启再读回来 = 一个复活的假角色）。⇒ 他"可被观察"只需 `observe()` 多给一句。
- **位置现算、不落盘**：`position(shelter)` = 主洞矩形中心（火塘边），主洞是 `map.json` 里的固定矩形 ⇒ 每次启动都一样，不需要存档。
- **得走到跟前**（`elder.askGate`，半径同"其他族人踪迹"的近档）：他不是一块能随身带走的面板。远离时观察只给"洞子深处盘腿坐着一个人"。
- ⚠️ **可见性判据是"人在不在洞里"那个布尔，不是可视半径 `rangePx`**——`rangePx` 是荒原上的可视距离（入夜收窄到几步），拿它量洞内的火塘边，会把"同在一处洞里的人"判成看不见。故 `describeNear()` **刻意不收 `rangePx` 参数**（收了迟早有人拿它去收窄）。
- **三条指令**：`请教`（列出他**还没教过**你的入门技能 / 工艺——发现入口，不靠猜指令）· `请教 <名目>`（补学）· `请教 引导`（引导**整段重走**；正在走则不重置，进度不能丢）。
- **教什么 = 表驱动**：`elderTeachables()` 只读**一处数据源**——引导声明的授予（`TUTORIAL_STEPS[].grants`）＋"挂了 `eraGate` 且这个年月已解锁"的工序。后一条就是用户定案"**未来时代解锁也走同一入口**"的落点：将来新东西挂上 `eraGate`，时代一到，照旧敲 `请教 <名目>` 即可，不必新挖入口，也不必再写一份清单。⛔ 别在 `askElder` 里另写"可教清单"（"菜单写了、代码没接"是同一个病）。
- ⛔ **他不代工**（用户定案）：`askElder()` **不产物、不推进工序、不动背包与材料**；工艺路径只写 `learnedCrafts`（"被教过"），**绝不写 `madeCount`**（`learn.js` 的红线：唯一写入点是 `markMade`，只由工序完工调用）。做成什么样是玩家自己动手的事。
- **引导重走不再问一次分工**：`index.js` 收尾那句加了 `!player.roleChosen`——没有这道门，一个走了三趟荒原的老玩家重走引导，照样被当成新人再问一遍"你在族里干什么"。（「转职」是主动要改，走另一条路，不受这道门限制。）

**C. 在线门禁（`world.command` 补的一个真洞）**
- `command()` **此前从没查过 `player.online`**——因为离场只发生在断线时（断了自然没人再发指令），这个洞一直是隐形的。加"主动下线"之后，**连接还在**（`socket.data.playerId` 没清）⇒ 不补门禁，歇下之后敲什么都会被照常执行，等于**"歇下"根本没生效**。
- ⚠️ 顺序要紧：「报告」的**只读**分流排在门禁**前面**（那张卡片就是"歇下之后才要看的东西"，挡在后面等于永远看不到）；其余一切排在后面。`cancelTask` 同样加了这道门。
- 顺带修：5 个验证器因这道门变红（种子玩家是**离线**创建的）——修法是让它们**显式置 `online = true`**（照实反映"在线测试"这件事），不是把门禁放宽。

**D. 顺带修好一个"一敲就崩"的指令：`当日日志` / `查看日志`**
- `world.todayLog()` 调了 `chronicle.recent(...)` —— 而 `world.js` **从未 require 过 `chronicle`**，`chronicle` 也没有 `recent()` ⇒ 这是个 `ReferenceError`，而这两个指令**已经接线**，玩家一敲就崩。
- 改法：**合并两份磁盘日志**（亲手记录 / 托管记录），按 `[HH:MM:SS]` 排序取最近 40 条 —— 日志本来就一直在写，只是没人把它们拼起来。

**E. 玩家侧文案纪律**
- 新增文案全程守住铁律 1：`report.js` 里没有阿拉伯数字（时辰用 `[HH:MM]` 是**记录时间戳**，不是体感数值）；长者与族人的话**只说指令名，绝不写具体按键**。

---

### v0.7.19 · 2026-09-23 · 玩家层记事簿 + 托管技能化（保护阶梯）+「死了白死」告知通道

> 来源：用户定案「交战窗口现在不做，恶名也不做，先补其他功能的代码」。本版落地《玩家记事簿·托管分层·恶名记录-设计评审-2026-09-23.md》§11.7 落地顺序里**不依赖那两个搁置问题**的全部条目：新增两个模块（`notebook.js` / 一条 `skills` 技能线不是模块）、改 6 个模块、补 3 个验证器、往 `AGENTS.md` 写进 3 条不变量。**不做**新玩法（交战窗口时限 / 恶名衰减仍待定夺）。

**A. 玩家层 · 记事簿（新模块 `server/notebook.js` + 客户端面板）**
- **三层模型落地**：角色层（会死）→ 身份层（`identities.js`，**被游戏规则读取**）→ **玩家层（记事簿，★机器永不读取）**。承认"玩家有记忆"与"铁律 4 知识不跨角色继承"**同时成立**，靠的就是这道墙。
- ★ **唯一的不变量**（已写进 `AGENTS.md` 铁律 4）：**玩家层的文本，游戏逻辑永不读取**。允许的调用方只有三类：记事簿自己的 `list`/`add`/`removeAt`/`clear`、可见性门禁 `canAccess`（只看身份与在线态，**不看文本**）、以及"存在性"判断 `hasAny`（**只回布尔**）。
- 指令（MUD 约定形状）：`记事簿` / `记 <一行>` / `划掉 <序号>` / `擦掉`（**二次确认** = `擦掉 确定`，无状态、可离线重放、入口页也能用）。⚠️ `记` 的判据要求**空白分隔**，否则会吞掉世界指令「记录」。
- **可见性**：仅当"此刻没有玩家正在操控的在线活角色"时可读可写——**这不是惩罚，是合法性来源**（角色不在场时，玩家看到的任何东西都污染不了角色的认知）。UX 上没有额外摩擦：角色转入托管后，**同一个页面**上的薄子就解锁（入口页 + 抽屉各一个入口）。
- **曝光点**（报告 §4.4）：回归简报上附一句"你走之前留下过一段话"——依据是 `hasAny()` 的**布尔值**，简报永远不知道薄子里写了什么。
- **隔离**：独立文件 `.data/world/notebooks.json`（**刻意不塞进 `identities.json`**——身份层被 `judgeDeath` 读，本层机器永不读，物理隔离最省心）；只在 `index.js`（装配处）require。
- 顺带新增 `identities.peekIdentity(token)`：**无副作用**只读查表。`claimIdentity` 会给未知 token **建记录并落盘** ⇒ 门禁若用它，"随便发个 token 来问事"就能往身份层灌垃圾。
- 防线 `server/_verify/_verify_notebook.js`（**67 断言**）：★**扫全仓**（只允许 `index.js` 装配该模块、且只允许调 `hasAny`；`world/life/death/commands` 一律不许出现 `notebook`）· 门禁六情形穷举 · 指令解析含撞名排查 · 完整流程（添/看/去/清 + 二次确认 + 越界 + 超长 + 写满 + 多行压一行）· **指令名不许进 `HELP_MENU`** · 落盘往返 · **`index.js` 接线**（薄子拦截必须**早于** `world.command`；门禁用 `peekIdentity`；装配与关机落盘）。

**B. 托管技能化（`steward`「托付族里」+ 保护阶梯）**
- 新增技能 `steward`（叙事名「托付族里」），**由新手引导第 9 步授予**（`cmd: []` ⇒ 不拦任何指令；`neuron: null` ⇒ 不劫持引导的双轨触发）。
- 保护阶梯 `world.hostingPolicyFor`：会了 ⇒ 照 `config.hosting.policy`；**没有 `tutorial` 字段**（更老的档 / 测试角色）⇒ 兼容放行；引导中 ⇒ `protect` 兜底；引导已完却**没学会** ⇒ `harsh`（无人代劳，留在原地按真实时间消耗，**这是有意的，不是 bug**）。`stewardAllowed` 共用同一把尺子。
- ★ **不变量：引导完成 ⇒ 必有 `steward`**。引导不可跳过（v0.7.17）+ 完成即必授 ⇒ 保护网没有缺口；`loadAllPlayers` / `enterWorld` 两处调 `skills.backfillTutorialGrants()` 做**存量补齐**（老档升级）。
- ★ **顺序是硬要求**：`backfillTutorialGrants()` 必须早于 `settleOfflineLife` / `startCaretakerIfAllowed`（`hostingPolicyFor` 读 `skills`；补发晚一步，本轮离线补算按"没学会"跑完，而**重启补算只跑一次** ⇒ 永久错过）。
- ⛔ 删除 `caretaker.resumeAll()`：全仓 0 处调用，却是一条**绕过 `steward` 门禁的后门**。恢复托管统一走 `world.loadAllPlayers` ⇒ `startCaretakerIfAllowed`。
- 防线 `server/_verify/_verify_steward.js`（**49 断言**）：引导交付 · 补齐幂等 / 不误补 / 不抛 · ★**源码顺序**（匹配**调用语法**而非裸 `indexOf`——否则会命中注释）· 阶梯逐档穷举 · 托管启动口 · 存档带 `skills`/`learnedCrafts`。

**C. 「死了白死」——四条告知通道只给现场观测**
- **死因照算照落档**（`life.deathCause` 留在服务端、名录里的 `cause` 留给判定与后台），**只是不给玩家**。玩家想弄清，只能走到现场去认（`观察` / `踏勘` / `观察兽迹`）。
- 新增 `life.deathSightText({ inShelter, self, name })` —— ⛔ **签名里刻意没有 `cause`**，从接口上堵死"给它一个结论"；`deathText` 保留为**内部** `deathCause → 中文` 映射（只给后台/运维），头注释明写"本函数已不再面向玩家"。
- 四条通道逐条收口：① 濒死预兆（scout 档**只有看清了才点名**，否则"可你始终没看清对面是谁"）② `life:death` 载荷**去掉 `cause`**，只发本人 socket ③ 回归简报时间线改为现场观测（**不再**"已长眠于荒原——他是饿死的"）④ 碑文 `woundEpitaph` 改为**只回答"往哪边去了"**，⛔ 根本不读 `deathCause`/`woundSource`。
- **信息在"世界"里，不在"弹窗"里**：`identities.publicDeceased(token)` 白名单（`name` / `role` / `lostAt` / `diedAt`）——⛔ **无死因、无 `deathSite` 内部坐标**；`naturalQuarter()` 给出"太阳升起的那一边 / 正午日头当顶的那一边 / 日头落下的那一边 / 夜里星斗最密的那一边"，**绝不出罗盘词**。
- 防线 `server/_verify/_verify_death_sight.js`（**56 断言**）：静态扫四条通道的下发面（带 `stripComments()`——本项目源码里到处是"⛔ 刻意不带 cause"这类注释，裸扫描会把注释当真）· 运行时抓 `identity:cleared` 载荷 · `deathSightText` 传 `cause` 被无视 · 碑文不点名凶手 · 濒死预兆双档 · 名录白名单形状 · 方位不出罗盘词。

**D. 顺带挖出并修掉的一个 P0（`world.savePlayer` 不存 `skills`）**
- `savePlayer` **完全不落盘 `skills` / `learnedCrafts`**，而 `skills.requireSkill` 只拦"引导已完成且未授予" ⇒ **一次发版重启后，所有做完引导的玩家永久失去观察 / 踏勘 / 观察兽迹 / 瞭望 / 探查水源**，且引导已完成 ⇒ **再也学不回来**。
- 修复：`savePlayer` 补两个字段；`loadAllPlayers` / `enterWorld` 两条加载路径都调 `backfillTutorialGrants`（"引导不可跳过 ⇒ 完成即必授"是这个补救合法的**唯一**依据）；`_verify_steward` 第 6 节读盘断言。
- ⚠️ 发现时机：本轮要在 `skills` 上新建 `steward` 才顺手查了落盘——**在这之前它一直静默存在**。

**E. 验证与收尾**
- 验证器 **66 → 69 项**（`_verify_notebook` / `_verify_steward` / `_verify_death_sight`），全套 **0 FAIL**。
- `README §五` 事件契约表：新增 `notebook:cmd` / `notebook:update`；订正 `life:death`（去 `cause`）、`identity:cleared`、`life:briefing`（`notebookHint?`）、`player:enter`（`token?`）；**修掉 `world:arrived` 一行陈旧登记**（仍写 `distanceMeters`，而代码只发 `distanceWord`）。
- `AGENTS.md`：铁律 4 追加三层模型与"玩家层文本机器永不读"；铁律 6 追加托管技能化的两条不变量。
- `package.json` 0.7.18 → **0.7.19**。
- **仍未做**（用户明确搁置）：交战窗口时限、恶名是否衰减 ⇒ 依赖它们的 `inflictWound(sourceId)` / `notoriety.js` / 后台恶名视图**均未动**。

### v0.7.18 · 2026-09-23 · 上线阻断项（P0）代码侧修复：原子写 + 单实例锁 + 后台鉴权 fail-closed + 数据卷

> 来源：用户定案「游戏能不能上线——一边开发一边运营」→ 评估结论是**代码侧 OK、部署形态不 OK**；随后定案「先做 P0 的 4 件代码侧工作，云平台与手机实测暂缓，当前重心是完善玩法与框架」。本版**不做新玩法**，只把"能开服"这件事补齐，并顺手修掉两处已发生的真实缺陷。完整评估见 `上线检查报告-2026-09-23.md`。

**A. 存档原子写 + 坏档留证（`server/store.js`，P0-3）**
- 新增全仓**唯一落盘入口** `persist.writeJsonAtomic(file, value, label)`：写 `<file>.tmp` → `fsync` → `rename` 覆盖（`rename` 在同一文件系统内原子；**`fsync` 必须在 `rename` 之前**，否则断电可能留下"元数据已改名但内容没落盘"的 0 字节目标）。`rename` 对 Windows 的 `EPERM/EBUSY/EACCES` 做 5 次退避重试，全失败则删 tmp 并抛出（不静默）。
- `persist.readJson(file, label)`：文件不存在**静默返回 null**（正常首次启动）；**0 字节 / JSON 解析失败**则**不静默**——打日志、把原文件另存 `<file>.<时间戳>.corrupt` 留证、返回 null。根因：此前 `world.loadPlayer` 读失败**静默 `return null`** ⇒ 发版频繁时角色可能被截断且**无声消失**。
- **迁移 16 处调用点**：`world.js`（shelters / resources / savePlayer / loadPlayer / loadAllPlayers）、`carcass` `larder` `identities` `defense` `haul` `fauna` `traps` `smoke` `transport` `ecology` `civilization` `chronicle` `neuron/index`。⚠️ 统一以别名 `persist` 引入——`store` 已是多个模块内的局部标识符（`world.js` 11 处、`larder.js` 20 处、`defense.js` 6 处），**同名局部变量遮蔽 require 进来模块**在本项目已有一次"verify 全绿但生产静默死"的前科。
- 防线 `server/_verify/_verify_store.js`（**24 断言**）：原子性 / 不留 tmp 残留 / "写完 tmp 就被杀"现场模拟（目标档案保持完整）/ 源码扫 `fsync` 早于 `rename` / `readJson` 四态（缺失 / 截断 / 空 / 完好）+ `.corrupt` 逐字节保真 / **全仓禁止 `fs.writeFileSync(…, JSON.stringify(` 直写**（逃生口 `// store-exempt`）。

**B. 单实例锁（`server/lock.js`，P0-2）**
- 世界态是**进程内存单例**。两个进程共用一份 `.data` 会各跑一片平行荒原并互相覆盖存档（违铁律 2 真实时间 / 铁律 4 知识不跨角色）。启动时在数据目录写 `instance.lock`（记 pid / 时间 / 数据目录）。
- `pidAlive(pid)` 用 `process.kill(pid, 0)`（`EPERM` 视为活着，`ESRCH` 视为已死）。持有者活着 ⇒ **fail-closed 拒绝启动并 `exit 1`**，打印带框中文提示（单一世界铁律 / 实例数上限锁死 / 逃生口 `MUD_ALLOW_MULTI` / 锁文件路径）；持有者已死 ⇒ 警告后接管（Windows 上 Node 收不到 `SIGTERM`，靠这条 pid 死亡兜底，**不会留死锁**）；锁的 pid 是自己 ⇒ `ours` 幂等（重复 acquire 安全）。
- 接线：`index.js` 在 **`world.init()` 之前** acquire；`gracefulShutdown` / `fatal` / `process.on('exit')` 三条路径都 release。
- 防线 `server/_verify/_verify_lock.js`（**38 断言**）：`pidAlive` / `decide` 全分支（take / refuse / steal / ours）/ 真实文件 acquire+release / 拒绝路径**不碰持有者的锁** / 文案要点齐全 / **真死 pid 的接管** / `MUD_ALLOW_MULTI` 旁路 / index.js 接线（require / acquire / refuseAndExit / release / acquire 早于 `world.init()`）。

**C. 运营后台鉴权 fail-closed（`server/admin.js`，P0-4）**
- 原先"未配 `MUD_ADMIN_TOKEN` 就只放行回环"，判据取自 **`req.ip`** ⇒ ①客户端伪造 `X-Forwarded-For` 可冒充回环；②反代与容器同 host network 时 `req.ip` 本就表现为回环 ⇒ **公网无令牌即可进后台**，而它能改 `hosting.policy`（`sustain/harsh` 下会死人）、翻时代门禁、踢人、全服广播。
- 现在：回环判据改用 **socket 真实对端地址**（`req.socket.remoteAddress`，剥 `::ffff:` / 归一 `::1`）；监听非回环时若未配令牌，则**自动生成一次性十六进制令牌并打进启动日志**（fail-closed，不默认放行）。抽成纯函数 `decideAuth(state)`，便于验证器穷举分支。
- 防线 `server/_verify/_verify_admin_auth.js`（**36 断言**）：`isLoopbackHost` 边界 / `peerAddress` **无视伪造 XFF** / `decideAuth` 八分支（含关键一条"监听 `0.0.0.0` + 对端 `127.0.0.1` + 无令牌 ⇒ 拒绝"）/ `mount` 在假 app 上的四种环境行为（自动令牌 / 已配令牌 / 回环绑定 / `MUD_ADMIN_DISABLE`）。

**D. 镜像声明数据卷 + 启动横幅（`Dockerfile` / `index.js`，P0-1）**
- `Dockerfile` 增 `ENV MUD_DATA_DIR=/app/server/.data` + `VOLUME ["/app/server/.data"]` 并附大段说明——**两者必须一致**，不一致即静默写到卷外、**首次重新部署抹掉整片荒原**。启动监听后打印数据目录横幅，明示"数据目录必须落在持久存储 / 实例数上限必须锁死"。
- 防线 `server/_verify/_verify_deploy.js`（**15 断言**）：`VOLUME` 与 `MUD_DATA_DIR` 一致性 / `.dockerignore`、`.gitignore` 排除 `.data` / **行为级**验证 `dataRoot()` 认 `MUD_DATA_DIR` 且缺省回落 `server/.data` / 启动横幅关键词。

**E. 优雅关闭与崩溃兜底（`index.js`）**
- 新增 `flushAllState()`：**16 步具名**落盘（角色循环 / 全局资源 / 已完成洞 / 兽群 / 被困个体 / 尸体 / 粮仓冻窖 / 火塘熏沟 / 共享陷阱 / 拖架 / 石球堆 / 营地防御 / 身份层 / 文明阶段 / 全局生态 / 神经元），每步独立 try/catch，失败项汇总打日志——**不再只 flush 三个模块**。
- 新增 `fatal(kind, err)` 挂 `uncaughtException` + `unhandledRejection`：打日志 → flush → release 锁 → `exit 1`。原先无任何兜底，进程崩掉即**全量丢档**。
- 防线 `server/_verify/_verify_shutdown.js`（**19 断言**）：**自动发现**所有导出 `save` 的模块并断言其出现在 `index.js` 的 flush 列表里（新增持久化模块不可能被静默漏掉）/ 具名步骤存在 / 每步 try-catch / 信号与崩溃处理器 / 关闭与退出都 release 锁。

**F. 顺带修复的两处真实缺陷**
- **`world:arrived` 漏转发 `distanceWord`**：`world.js` 算好了相对方位词，`index.js` 转发事件时**手挑字段**只带 `distanceMeters` ⇒ 客户端（v0.7.17 起读 `distanceWord`）**永远只见兜底句**。修复后补 2 条契约断言（必须带 `distanceWord`、**不得**带 `distanceMeters`）。⚠️ 当时 61 项验证**全绿也没抓到**——因为无防线钉该字段，这就是"事件转发层最易静默丢字段"的又一实例。
- **验证留档每跑一次污染工作树**：`_verify_commands_smoke.js` 把内嵌 `Date.now()` 的快照复制成**被 git 跟踪**的 `tools/commands_smoke_report.json` ⇒ 跑一次全套脏一次树。修复为归档前归零易变时间戳（含 JSON 字符串里嵌的 `craftState`），当前稳定哈希 `b937270a470a8612`。

**G. 验证与收尾**
- 验证器 **61 → 66 项**（+`_verify_store` / `_verify_lock` / `_verify_shutdown` / `_verify_admin_auth` / `_verify_deploy`），`cd server && node _verify/_run_all.js` **66 项 0 FAIL**。
- 真实 `server/.data/world/players` 全程 **11 个文件、mtime 未变**（沙箱隔离有效，未污染生产数据）；临时沙箱已清理。
- `package.json` 版本 0.7.10 → **0.7.18**（v0.7.11–v0.7.17 期间漏更，本次一并订正）。
- **未做**（用户明确暂缓）：云平台控制台配置（持久卷挂载 / 实例数上限 = 1 / 设 `MUD_ADMIN_TOKEN`）、手机真机实测。代码侧已就绪，**部署侧仍是这 3 件事 + 备份**。

### v0.7.17 · 2026-09-23 · 新手引导不可跳过 + 分工后置 + 观察类技能由引导授予 + 皮囊工艺需被教

> 来源：用户定案「教程不可跳过；初级技能都在新手引导阶段完成；吃东西不用教、搬运水的工具要别人教；角色分工开局引导、之后随时可改（转职）」。配套 v0.7.16 已落的相对方位（P2）与客户端隐藏"340m"数字（P1）。

**A. 新手引导重写为 10 步、纯系统引导、不可跳过**
- `server/tutorial.js` 扩到 10 步：`观察 → 踏勘 → 观察兽迹 → 瞭望 → 找水 → 生命状态 → 找吃的 → 点火 → 托管 → 学做皮囊`。
- **不可跳过**：删除 `跳过引导 / 跳过新手 / 跳过教程` 三条指令（`world.js` 引导块 + `HELP_MENU` 对应项）；双轨触发保留（指令主动完成 + 神经元辅助 hint）。
- **纯系统引导，不出角色**：引导文案由系统代「族中长者」讲述，**不生成任何 NPC**（`SYSTEM_TEACHER = '族中长者'`）。

**B. 观察类技能由引导授予（新模块 `server/skills.js`，刻意独立于 `learn.js` 的 madeCount 红线）**
- 5 个观察技能 `observe / survey / track / lookout / findwater` 在引导对应步**完成时**经 `skills.grantSkill` 落定（授予走 `index.js` 的 `applyTutorialGrant`，不是 `learn.js`）。
- **技能门禁**（向后兼容 60+ 验证器）：`world.command()` 顶部加 `skills.requireSkill`——**仅当** `player.tutorial` 存在、已 `finished`、且尚未授予该技能时才拦截；新玩家（`tutorial=null`）、引导进行中、老档（无 `skills` 字段）一律放行。

**C. 分工后置 + 「转职」随时可改（P4）**
- 创建遮罩移除分工单选；`enterWorld` 不再收 `role`，改为 `roleChosen:false`。
- 引导收尾（`applyTutorialGrant` 判定 `tutorialState.finished`）通过新增 `role:prompt` 事件弹出分工选择遮罩；`转职 / 转换分工 / 换分工` 指令随时可触发，无代价（`world.setRole` 校验 5 档：`scout/crafter/spearer/leader/member`）。

**D. 皮囊（搬运水的工具）须先被教（P5）**
- 新增 `CRAFTS.water_skin`（生皮 1 + 皮绳 1，缝边/缝口/束颈三工序），`requireTaught:true`；
- 是否为「被教过」读 `skills.hasCraftKnowledge`（= `learnedCrafts[key]` 或 `learn.madeCountOf>=1`）——教学态唯一写入点 `skills.setCraftTaught`（引导末步 `carry_water` 授予）；
- `commands/craft.js` 接 `制作皮囊/打制皮囊/缝皮囊` 等别名，`learn.js` 的 `CRAFT_ALIAS` 补 `皮囊/水囊/水袋`。

**E. 契约同步（未引入回归）**
- `README §五` 事件契约表补 `role:prompt`（服务端→客户端）与 `player:chooseRole`（客户端→服务端）；
- `index.js` 的 `player:chooseRole` 处理器改为与 `enterWorld` 同形的 `player:you` 载荷（`{ ...result.player, role, shelter }`）；
- 重写 `_verify_tutorial_neuron.js`（10 步 + 新 neuron/grants 断言）、`_verify_commands_smoke.js`（移除已删的跳过指令，改跑 `转职` 与 `制作皮囊`）。**全套 61 项验证 0 FAIL。**

**F. 前端沉浸感收尾（v0.7.17）**
- **长者署名**：引导卡片与神经元气泡统一署「族中长者」之名（`client/app.js` + `client/style.css`），让"系统代族长在教你"这件事在界面上看得见；引导进度条缺省步数 6 → 10。
- **两个戏眼**：「睁眼」创建遮罩补一句荒原白描、「你的活计」遮罩补长者的发问——开局与选分工不再是干巴巴的表单。
- **分工后置落到实处**：`world.publicPlayer` 新增下发 `roleChosen`；未选定活计的新角色，开局**不再谎报"（分工：族人）"**（原来是开局就报了默认档，与"引导收尾才问"自相矛盾）；选定后终端以长者口吻确认。
- **修一处存量前端 bug**：`--color-ok` / `--color-border` 两个 CSS 变量**被 8 处规则引用却从未定义**，浏览器静默丢弃整条声明 ⇒ **引导进度点（未完成 / 已完成两档）与引导奖励的分隔线一直画不出来**；在 `:root` 补上定义后恢复（顺带让 `.login-card`、指令输入框的描边生效）。

### v0.7.16 · 2026-09-23 · 契约防线 `_verify_contract.js` + 「菜单写了没接线」清创

> 来源：v0.7.14 前端审计遗留项；用户定案"先把前几轮提的建议做完，手机接键盘的真机验证暂缓"。

**A. 新增 `server/_verify/_verify_contract.js`（34 条断言，已并入 `_run_all.js`）**
四层防线，专治"载荷形状 / 事件登记 / 指令接线"三类没人说得清的事：
1. **运行时**：`enterWorld` 的 `report` 是**扁平**的，而 `command('观察')` 的 `report` 是**嵌套** `{report:{…}}`——两者都钉住（审计 P0 的根因就是这层差异常年被忽略）。
2. **源码**：扫 `index.js` 每一次 `emit`，断言 `world:report` **每处**都扁平展开且补齐 `life/marks/shelter`；`world:notice` 的 payload 必是对象（不可能是裸字符串）。
3. **文档**：客户端 `socket.on('X')` 的**每一个**事件都必须在 §五 登记（顺带把 `connect` / `disconnect` / `reconnect_failed` 三个 Socket.IO 内建事件写进表里）。
4. **菜单 ↔ 实现**：《帮助》菜单声明的指令逐个喂给 `world.command()`，凡返回"未识别方向"或被方向解析劫持成 `action:'move'` 的，直接 FAIL。

**B. 这一层立刻挖出 5 条"菜单写了、代码没接"的死指令**（全部已修）
| 指令 | 病状 | 修法 |
|---|---|---|
| `说 xxx` | `chat()` 写好了却**从没被调用**；句子里的方位字还被末尾方向解析吞掉——「说 北边的兽群南徙了」= 人往北走 | `world.js` 在方向解析**之前**接线 `说` |
| `生命状态` / `状态` | 菜单和新手引导第 2 步都这么写，但只认 `查看状态` ⇒ 玩家照提示敲，收到"未识别方向"，**引导卡死** | `commands/state.js` 补别名 |
| `收尾` | 菜单写着「刺杀 / 收尾」，外层只认"刺/扎/捅"开头 | `commands/hunt.js` 补 `收尾` / `了断` |
| `卸下` | 菜单写着「卸下 / 下货」，只认 `下货` | `commands/transport.js` 补 `卸下` |
| `瞭望东` | 判据是 `/^瞭望\s/`（要空格），菜单里那条**不带空格** | `commands/scout.js` 改 `/^瞭望/` |

**C. 顺带修掉的（审计 B / C / D / E 项）**
- `world:report` 形状统一：`enterWorld` 那处原先只发 `result.report`（**没带** life/marks/shelter），与另外三处不一致 ⇒ 四处全部同形。
- `world:task_ended` 是**死推送**（客户端没监听）⇒ 客户端补监听，顺手收起可能卡住的"途中发现"确认面板（托管取消后 `pendingConfirm` 已作废，那个面板没人能点掉）。
- `chronicle.html`：`expeditionNo` / `memberCount` / `durationSec` / 时间 原先直接插进 `innerHTML` 未转义 ⇒ 全部过 `esc()`。
- `.chat-from`（终端里说话人）**一直没落样式** ⇒ 补上；快捷栏硬编码的 `'说 '` 字面量（两处各写一遍）⇒ 收成 `FILL_ONLY_CMDS` 常量 + `runQuickCmd()`，`data-cmd` 多敲一个空格也不再失配。
- `style.css` 清理「房间时代」遗留：`.room-info` / `.actor-list` / `.messages-panel` / `.message-list` / `.chat-input` / `.explore-*` / `.mini-map` 共 ~120 行无引用样式删除（留注释标明勿补回；`围猎 HUD` / `生存简报` 两组样式仍在建，保留）。
- `_verify_digit_leak.js` 拦下 `admin.js` 两处数字 ⇒ 就地 `// digit-ok:` 署名放行（**运营后台提示，不是荒原叙事**，铁律 1 不适用）。

### v0.7.15 · 2026-09-23 · 「按 E」残留清创 + 可重映射快捷键 / 手柄系统

> 起因：用户贴来一句新成员简报里的建议文案——**「靠近浆果丛按 E 可采集充饥，靠近泉眼按 E 可饮水」**。

**A. 追查与清创**
- 出处：`server/life.js:1047`，`generateBriefing()` 的**新成员简报**分支（`suggestion` 字段）。
- 来历：`git log -S` 定位到提交 **`68c22ad`（2026-09-14 ·「离线生存简报（育婴日志）+ 邮箱系统」）**——那时还是**房间架构时代**（同提交改的是 `server/game.js` 的 `createRoom/joinRoom`）。这句是 v1 模板里随手写的建议，**照抄了通用按键生存游戏的交互提示**；房间架构 v0.3.1 已物理删除，这句残留却活到了今天，并且是**每个新族人上线看到的第一句引导**。
- 危害：本作从头到尾是纯文字指令，**从来没有"按 E"这个交互**——新玩家会真的去按 E。
- 已改为：`饿了就走到浆果丛边说「采集」，渴了到泉眼边说「饮水」；困了少走动，在洞里歇着，力气自己会回来。`
- **顺带定下一条原则**：**服务端文案只说指令名，绝不写具体按键**——键位玩家可改，写死即错误引导。键位由客户端渲染到按钮角标上。

**B. 快捷键 / 手柄系统（`client/keys.js`）**
- 约束（用户定案）：① **一个按键只能关联一个功能**；② **一个功能最多两个键**（主键 / 副键）；③ 三个键区：主键盘 / 小键盘 / 手柄。
- 键位用 `KeyboardEvent.code`（物理键位）⇒ 主键盘 `E` 与小键盘 `1` 天然不冲突，换键盘布局也不错位。
- 改键时若该键已被占用，**自动从原主人那一槽收回**并提示；同一动作内主/副键重复会被顶掉。
- 手柄走 Standard Gamepad Mapping（Xbox 与通用 USB 一致）：`A/B/X/Y`、`LB/RB/LT/RT`、十字键、双摇杆四向；轮询 + 按下沿触发。
- **只在有实体键盘时露出**：PC 默认开；手机 / 平板靠"输入框之外收到 ≥2 个物理键码"翻成"有键盘"（软键盘不产生这种事件），也可在面板里手动强制开启。
- **上下文高亮**：脚下有浆果 / 泉眼 / 鱼汛时，对应指令按钮亮起并显示它当前的键——这才是"靠近浆果丛可以采集"的正确形态。
- 防线：`client/_verify_keys.js`（`node client/_verify_keys.js`，14 条断言）覆盖上面两条硬约束与持久化。

### v0.7.14 · 2026-09-23 · 运营后台 `/admin` + PC / 手机 / 平板三档适配 + 前端契约清创

> 来源：前端全量审计（见仓库根 `前端审计-2026-09-23.md`）+ 网络通行 MUD 运营需求对照。

**A. 前端契约清创（12 项 bug，详见审计报告）**
- **P0**：顶部「天色 / 位置」永不更新——客户端读 `data.report?.tactical`，而服务端下发的是**扁平** `{tactical, survival, life, marks, shelter}`。已在 §五 把载荷形状写死。
- **P0**：天色是叙事句（"天光大亮…" / "夜色浓稠…"），没有 `天色：` 前缀 ⇒ 改为关键词判昼夜 + 本地钟点兜底。
- **P1**：连接灯类名 `online` ≠ CSS `.connected`（从未亮过）；`dimNums(esc(t))` 把 `&#39;` 切成乱码；生命状态漏填 阶段/睡眠/健康；教程进度点按 length 点亮；断线重连用尽后卡死（补「重连」按钮）；**手机端地图不能缩放拖动**（补单指平移 + 双指捏合）。
- 删掉 `drawMap()` / `drawMapWithCamera()` 两份重复绘制（176 行），只留相机版；地图关闭时不再全量重画 2400×1488。

**B. PC / 手机 / 平板三档适配**
- `client/device.js`：粗指针 + 视口宽 + UA 交叉判档（iPadOS 13+ 的 UA 是 Macintosh，单看 UA 会误判）。
- 桌面：双栏 + 常驻侧栏（同行族人 / 常用指令 / 快捷键），不要 tab bar；平板：触摸优先、指令不折叠；手机：单栏 + tab + 抽屉，输入框 16px（防 iOS 聚焦缩放）。
- 只有档位真变才重排（防抖 180ms），软键盘弹出不会抖动页面。

**C. 运营后台 `/admin`（`server/admin.js` + `client/admin.html` + `client/admin.js`）**
- 八视图：概览 / 族人 / 生态兽群 / 过冬家底 / 文明技艺 / 编年史 / 运营操作 / 审计。
- 写操作：`broadcast` / `policy` / `stage` / `autoAdvance` / `kick`，`MUD_ADMIN_TOKEN` 保护（未配置则只放行回环），全部落 `.data/admin-audit.log`。
- ⛔ 刻意不做授予技能 / 发放物资（AGENTS.md §3.8 红线）。

**D. 顺手修**：`chronicle.html` 读 `data.chronicles`，而 `/api/chronicle` 返回 `entries` ⇒ 史册页永远空白。

### v0.7.13 · 2026-09-22 · construction/trap_repair `linesFor` 接 scoutGate 分流

> **来源**：S6 收尾第三步——CRAFTS 已接 scoutGate（v0.7.12），construction/trap_repair 还只是按 role 分；两者都已在 finishBuilding / trap_repair 完工时 `markMade`（v0.7.12），craftState 已攒好，只差 linesFor 分流。

- **核心改动**：`construction.js` / `trap_repair.js` 的 `linesFor(player, member, scout)` 从
  `isScout(player) ? scout : member` 改成——
  ① scout 角色 → 永远 scout（铁律 3 双档不变）；
  ② member 角色 → `learn.passesScoutGate(player, key)` 才给 member 简化指导，否则也给 scout 原始观测。
- **craftKey**：construction 读 `player.building.type`（big_pit / deadfall / boulder / cache_pit / smoke_trench / smoke_house / shelter_finish）；
  trap_repair 硬编码 `'repair:trap'`。
- **影响范围**：construction 所有 7 种类型 × 多道 stage（每道 start/done/fail/finish）自动分流；trap_repair 3 道 stage 自动分流。
- **验证**：`_verify_construction`（deadfall 完工）+ `_verify_trap_repair`（repair:trap 完工）各补 `learn.madeCountOf >= 1` 断言；58/58 ALL PASS。

### v0.7.12 · 2026-09-22 · 学习系统 S6 收尾

> **来源**：设计稿 §八 落地排序 **S6**——学习系统最后三块拼图：scoutGate 门控、construction/trap_repair 进 craftState、caretaker §4.9 肉干边界。

**A. scoutGateState 门**（`server/learn.js` + `server/world.js`）

- **三态**：`config.learn.scoutGateState` 控制"member 角色看工艺指导的门槛"：
  - `'learned'`（缺省）：会过 1 次 ⇒ 可看简化指导；
  - `'skilled'`：会过 2 次才给；
  - `'unlearned'`（关门）：不管会不会，一律给简化指导。
- **分流点**：`world.startCraft` —— member 且 `passesScoutGate` 走 `startMember`（简化指导），否则走 `startScout`（原始观测）；scout 角色永远 startScout（铁律 3）。
- **craftKey**：CRAFTS 的 key（stone_axe / dried_meat / stone_ball 等）。
- **验证**：`_verify/_verify_scoutGate.js`（10 组断言覆盖三态、跨 craft、不遗忘、scout 不越权）。

**B. construction / trap_repair 完工进 craftState**

- `construction.finishBuilding`（7 种类型完工）+ `trap_repair`（试机关收尾）各加 `learn.markMade(player, key, Date.now())`。
- markMade **单调递增、不遗忘**（写入 `player.craftState[key].madeCount`），为 scoutGate 门攒数据。
- 与 permit.grant **解耦**：permit 离线许可和 craftState 是两套独立机制（permit 管离线能不能做，craftState 管会不会看指导）。

**C. caretaker §4.9 肉干边界 + generateBriefing 清理**

- **肉干边界**：`caretaker.start` 按有没有肉干分档敢走多远——没肉干只敢去 confirmed + 近旁；有肉干敢去 suspected + 远处（`MAX_SEEK_NO_RATIONS_PX=300` vs `MAX_SEEK_WITH_RATIONS_PX=600`）。
- **generateBriefing 清理**：删掉 ADVANCED_EVENTS 虚构事件（"高级托管"不该凭空造事件，应该如实陈述"这段时间没发生什么"）。

### v0.7.11 · 2026-09-22 · 学习系统 S5 狩猎侧托管补齐（离合项三件）

> **来源**：设计稿 §八 落地排序 **S5**——permit.CLUTCH（离合项）：狩猎侧三件事永不获得离线许可，因为它们需要现场判断。

- **permit.CLUTCH**：维护陷阱 / 搬运石球 / 战利品分配——grant() 收到这些 key 直接 no-op、hasPermit 离线恒 false。
- **判据**：`repair:trap` 踩"在线专属"硬约束（手动修坑 + 试机关判断能不能复用）；搬运石球需要现场指挥；战利品分配需要协商。
- **落点**：`server/permit.js` 新增 `CLUTCH` Set；`trap_repair.tickRepairs` 对离线未许可者把阶段退回"开工未动工"（进度不白送）。
- **验证**：`_verify_trap_repair.js` §6 重写为双向断言（离线零推进 + 离合硬约束绕过离线许可）。

### v0.7.10 · 2026-09-22 · 收口 N6（玩家可见阿拉伯数字）+ 学习系统 S4（**离线许可**）

> **来源**：N6 为 v0.7.9 顺手扫出、登记待修；S4 为设计稿 §八 落地排序第三步（§3.7 / §4.8）。
> **一句话**：N6 让**体感量**回归叙事、把**双档原始观测**逐行署名放行；S4 给"托管 = 技能的实施"补上
> 那条被反复强调的线——**线上无门槛，线下需许可**。

**A. N6｜玩家可见的阿拉伯数字（分类收口）**

- **三类判据**（详见任务板 §十五）：
  - ① **体感量**（疲劳 / 饥饿 / 健康 / 百分比 / 进度 / 强度 / "崩了几回"）⇒ **必改**，换成叙事词；
  - ② **scout 双档原始观测**（坐标 / 距离 / 蹄印宽 / 坡度 / 气味 / 受困时长）⇒ **保留**，逐行署名；
  - ③ **结构性/非实时通道**（指令语法示例 / LLM prompt / 编年史正文）⇒ **保留**，逐行署名。
- **就地署名放行**（不建中央白名单，避免"隐形累积"）：字面量起始行（多行模板则起始行前三行内）
  打 `// digit-ok: 理由`，扫描器即放行；白名单**随代码走**，删代码即失效。
- **两类防线**：`server/_verify/_verify_digit_leak.js` = ① **出口体检**（驱动真实路径、断言玩家可见输出无数字）
  + ② **源码防线**（扫字符串字面量、**递归进 `${…}` 内层字面量**、剔除纯代码数字）。
  静态扫描抓字面量数字，出口体检抓 `${Math.round(x)}` 这类**算出来的**数字。
- **改的体感量（举要）**：`viewLifeStatus` 曾把饥饿度**报反**（顺手修掉一个潜伏 bug，改走 `life.describeLife`）；
  `querySceneEnv` 的 `💪 疲劳 78` 连**阈值**一起报（铁律 1 正面违例）⇒ 叙事；`listHostingTasks` 的 `（37%）` /
  `已完成 2/4 步` ⇒ 档位词；救援面板 `受困时长：约 N 小时` / `体力评估 N/100` / `救援进度 N%` ⇒ 档位叙事；
  打制崩裂 `（已崩 N 次）` ⇒ `quant.timesWord`；`life.generateBriefing` 把"每 12 小时 / 未来 48 小时"写给玩家
  ⇒ "按昼夜时段刷新 / 往后几日"。
- **`server/quant.js`** 新增 `progressWord / remainWord / timesWord / scaleWord`（与 `cnNum / bagWord` 同族，
  **数值进 config、措辞进 quant**）。

**B. 小卫生**

- `_verify/_it_scout_trail.js` → **`_verify/_verify_beast_trail_cmd.js`**（AGENTS.md §3.1 命名规范），
  并纳入 `_run_all.js`；它测的是 `勘察兽道` 指令 × `player.beastTrail`（与 `_verify_beast_trail.js` 测 fauna 模型不同）。
- 删掉一处 `_d.txt` 重定向残渣。

**C. S4｜离线许可（`permit`）**

- **一句话**：**线上无门槛**（在线做任何工序都不需要许可）；**线下（离线托管）需许可**——
  否则"托管 = 技能的自动化"会变成"隔屏学会技能"的后门，与铁律「知识只能面对面传授」相抵。
- **解锁规则（不回收）**：`状态 ≥ 会了`（`learn.knows`）**或** `在线完整跑完过一次`（OR）即解锁；
  **解锁一旦发生永不失**（无 revoke / 无过期 / 无衰减）。
- **未解锁项下线即中止**：`world.leaveWorld` 在 `caretaker.start` **之前**调
  `permit.suspendUnpermitted`——已解锁的活计照旧留给 caretaker 续做，未解锁的清掉并留一句叙事。
- **豁免**：`caretaker:survive`（兜底生存）与 `fire:auto`（火堆自动补燃）**不设门槛**（§4.9：生理驱动）。
- **落点 `server/permit.js`**（新模块）：唯一写入口 `permit.grant`（**只有在线**能写）；`hasPermit` 判定；
  开关 `config.hosting.offlinePermit.enabled`（缺省 `true`）。**无 fs、无 neuron require、无"按 id 授予"**。
- **各工序接线**：`world.js`（craft / fireTask / travel）、`construction.js`（`finishBuilding` 授予 + `tickConstruction` 离线门）、
  `trap_repair.js`（**特殊**：修复进度存在**共享的 `trap.repair`**、不在 `player.*`，故 `suspendUnpermitted` 够不着，
  由 `tickRepairs` 对离线未许可者**把该阶段退回"开工未动工"**）。
- **验证**：新增 `_verify/_verify_offline_permit.js`（**63 断言**）——命门**两个方向都断言**
  （未许可 ⇒ 离线零进展；已许可 ⇒ 离线照常推进，防假绿）；`_verify_trap_repair.js` §6 重写为双向断言。
  ⚠️ **假绿陷阱**：`big_pit` 阶段 0「定坑址」是 `instant:true`，`tick` 直接跳过 ⇒ 用 stage 0 测"离线推进"
  **两个方向都显示零进展**。改用 `stageIndex 1`（挖坑）断 `1 → 2`。此坑已写进任务板。
- **全套 `_verify` 56/56 ALL PASS**；`.data/world/players` 基准 **1** 无污染。
- **收尾**：`package.json` 0.7.9 → **0.7.10**；AGENTS.md 铁律 6 追加"v0.7.10 · S4 离线许可"；
  设计稿 §3.7 标记 ✅ 已落地。

### v0.7.9 · 2026-09-22 · 学习系统 S3（`练 <工序>` 异步练习）+ 顺带收口 N5（缺料文案的数字）

> **来源**：设计稿 §八 落地排序 **S3**（`docs/01-核心系统/技能习得与一对多教学-2026-09-22.md` §4.3）。
> **一句话**：**`练` 不新建任何机制**——它只是给既有的"托管工序引擎"加一道**前提门**（已会）与一个**乘子**（无人纠错更易崩）。
> **托管是"会了之后"的自动化，不是学会的捷径。**

- **硬前提（命门）**：`!learn.knows(player, craftKey)` ⇒ **必被拒**，回话把玩家指向"先找会的人当面教你一场"。
  这是 §3.6「文本可以传，能力不能传」的落点之一——**知道指令语法 ≠ 会做**。
- **复用托管，不自己实现工序**：`learn.practice()` 直接调 `world.startCraft()`，扣料 / 门槛 / 阶段崩裂 / 完工全归 CRAFTS 引擎。
  命令层只加一个 `练 <工序>` 字头（`commands/learn.js`），**命令层不实现工序**（已加源码断言）。
- **乘子叠乘**：`failMul = stateFailMul(自己的状态) × practiceFailMul`——两项**都只看这个人自己**
  （§1.7：无人数项、无收益衰减）。熟练者 `0.75×1.25` 低于会了的人 `1.0×1.25`。
  另打 `player.craft.practice = true` 标记（供 S4 判许可 / 验证用，本身不影响成败）。
- **离线也继续**：无需新代码——`world.tickTasks` 对 `player.craft` **不分在线离线**；
  且 `练` 自身就满足 §3.7 的离线许可（"状态 ≥ 会了"）⇒ **S4 的许可门不该拦它**。
- **行为口径（都有断言）**：手上已有活计 / 正跟着人学 / 工序名不认识 ⇒ 一律拒；
  被拒**一律不留痕**（不开工、状态仍空）；练成**照样算数**（完工走同一个 `markMade` 收口，1 → 2 ⇒ 熟练）。
  ⚠️ "手上已有活计"必须**自己挡一道**：`startCraft` 遇到已在打制的会回"打制中"**状态面板**（`ok:true`），那是播报不是拒绝。
- **两个"不做"（用户定案，写死在 `config.learn` 注释里）**：
  - ⛔ **不做"每日练习上限"**（原 `dailyGainCap` 已删）："防挂机堆次数"属 §3.8 说的**"防现代人"**，与 §1.7 相抵。
  - ⛔ **不做"收益减半"**（原 `practiceMul` 已删）：状态机只有一个 `madeCount` 计数器，"半次"**没有可落的状态量**。
- **顺带收口 N5**（登记为"随 S3/S6 文案整治一并改"）——`startCraft` 的缺料提示曾报阿拉伯数字：
  - `server/quant.js` 新增 **`cnNum(n)`**（1–99 → 汉字），与 `bagWord / carveWord / pieceWord` 同族；**数值进 config、措辞进 quant**。
  - `server/world.js` 新增 **`MATERIAL_LABEL`（物料量词短语的唯一出处）**——原先 `startCraft` 与 `dispatchManualCraft`
    各写了一份，正是"登记一处 ≠ 改一处"的老坑。
  - 一并整治 6 处：`needStr` / `还差 N` ×2 / `inventoryNeed` 的 `N 张` ×2 / `返工补耗` / `又耗` /
    分步工序清单里的 **`（崩了重敲耗 1pebble）`**（原文把内部键名直接抛给玩家，属明显破句）。
- **验证**：`_verify/_verify_learn.js` 93 → **122 断言**（新增 §10 八组：命门 / 叠乘乘子 / 熟练者更低 / 练完记数 /
  离线照走 / 不叠开 / 未知工序 / 缺料无数字；§11 加 2 条源码断言）。
  全套 `_verify` **54/54 ALL PASS**；`.data/world/players` 基准 **1** 无污染。
- **收尾**：`package.json` 0.7.8 → **0.7.9**。
- **⚠️ 顺手扫出一处更大的（登记为 N6，未修）**：`world.js` 里还有一整片玩家可见的阿拉伯数字，
  最硬的是 `querySceneEnv`（`【打制环境】`）直接报 `💪 疲劳 78`、并把**阈值**一起说给玩家（铁律 1 的正面违例）；
  另有 `listHostingTasks` 的 `（37%）` / `已完成 2/4 步` 等。**要分两类判**：体感量（疲劳/百分比/进度/强度）必须改，
  `scout` 的 `X1234 Y567` / `约 340m` 之类**可能是有意为之**（铁律 3 双档观测），需运营确认。详见任务板 §十四。

### v0.7.8 · 2026-09-22 · 学习系统 S2（一对多收口 + **四类中断齐**）

> **来源**：设计稿 §八 落地排序 **S2**。S1 时一对多其实已经能跑（`教` 一直支持名单），
> v0.7.7 又去掉了人数上限与收益衰减 ⇒ S2 真正剩下的只有**中断**。
> **一句话**：**一场教学靠"前提"而存在**——前提没了（人走了 / 老师累垮了 / 野兽来了 / 火灭了），
> 这一场就散，**用不着谁去"关"它**。

- **形状**：三类中断一律做成**前提检查**（`learn.breakReason`，纯函数、无副作用）——
  与既有的"同坐标 + 同时在线"**同一个形状**：前提不成立 ⇒ 会话**不可能**继续。
- **三类判据**（`server/learn.js` §六之二）：
  - **施教者累垮**：`config.learn.teacherFatigueBreak` = 85（与 `construction.needs.fatigueMax` **同口径**，
    不另发明数字）。同一条线也管**开场**——累垮的人开不了新场。
  - **兽群突袭**：`pendingConfirm.type` 为 `raid`（洞口响动）/ `wolf`（夜遇洞狼）才算；**资源发现类不算**
    （"路上看见一丛浆果"不该把课搅了）。
  - **火灭**：**只有开场时就在火塘边**（`teaching.fireAtStart = smoke.litFireNear(...)`）的场子才受约束；
    本就没火的露天场子**不受影响**（§1.7：不给玩家加无谓干扰）。
- **主动告知**（`learn.tickSessions`，由 `world.tickTasks` 每 5 秒调用）：被中断的会话**当场解散并捎话**，
  学习者与施教者各收一句（`index.js` 新增 `type:'learn'` → `world:scout`）。
  ⚠️ 它**不是**状态的来源，只是"提前打扫 + 捎个话"——不调它语义也不变（每条指令都会重校验）。
- **中断的收尾**（`learn.dissolveOne`）：**已得状态保留**（`madeCount` 不动）、
  **未完成的"试做"作废**（只清 `craft.taughtBy` 标记的那一件，别人的活计不动）。
- **新增 `config.learn` 旋钮**：`teacherFatigueBreak`、`fireNearPx`。
- **验证**：`_verify/_verify_learn.js` 67 → **93 断言**（新增 §9 六组：累垮 / 开场拒 / 兽袭两类 + 反面 /
  火灭 + 露天反面 / tickSessions 幂等与捎话 / 作废与保留）。全套 `_verify` **54/54 ALL PASS**。
- **收尾**：`.data/world/players` 基准 **1** 无污染；`package.json` 0.7.7 → **0.7.8**。

### v0.7.7 · 2026-09-22 · 【用户定案】学习系统**去掉人数上限与收益衰减**（新增 AGENTS.md §1.7）

> **来源**：用户定案。原 S2 计划里的"单次人数上限 + 一对多收益衰减"**取消**，改为**两者都不做**。
> **一句话**：**"给玩家加难度"必须先自证**——文明推进的快慢**不靠摩擦控制**，由**时代门禁**控制。
> 用户原话：*"去掉上限，衰减也没必要。……以后的设计也要考虑是否会因为增加难度过程而影响玩家可玩性。
> 我们的目的是尽量减少对玩家的影响，虽然会影响世界文明进度。但是主要技能不开放的情况下，玩家制作不出木头的自行车。"*

- **`AGENTS.md` 新增 §1.7「设计判据：可玩性优先——'给玩家加难度'必须先自证」**（与 §1.6 同源、更进一步）：
  任何"增加难度过程"的设计（衰减 / 上限 / 冷却 / 额外门槛）**先假定为负收益**；
  **"防玩家做得太快"不构成理由**（那正是 §3.8 说的"防现代人"那一类）；
  自检三问："它还原了哪条真实约束？" / "它只是让玩家更慢吗？" / "去掉它，世界会失控到什么程度？"——
  若第三问的答案只是"文明进度快一点"，**去掉它**。
- **代码删除**：`config.learn.maxStudents`、`config.learn.teachDecay`；`learn.crowdFailMul` / `learn.attemptFailMul`。
  `learn.teach`（`教`）**不再有人数检查**（同名去重保留）；`learn.tryDo`（`试做`）的崩裂乘子改为**只调 `stateFailMul`**。
- **保留的两条唯一边界**：**同坐标**（都得在跟前）+ **亲自实操**（学的人自己动手才作数）。
- **验证同步**（`_verify/_verify_learn.js`，**67 断言**全绿）：新增"一场带五人**开成**"、
  "一对一与一对五崩裂乘子**逐位一致**"、"同场其余人**未被牵连**"、"同名重复**只算一次**"、
  "`crowdFailMul`/`attemptFailMul` 与那两个 config 键**已不存在**"；删去原"一对一收益 > 一对多"断言。
- **收尾**：全套 `_verify` **54/54 ALL PASS**；`.data/world/players` 基准 **1** 无污染；`package.json` 0.7.6 → **0.7.7**。

### v0.7.6 · 2026-09-22 · 学习系统 S1（状态机 `craftState` + 面对面传授 `教 / 观摩 / 试做 / 停止教学`）

> **来源**：`docs/01-核心系统/技能习得与一对多教学-2026-09-22.md` §八 的落地排序 **S1**
> （任务板 `docs/00-服务器史诗/每日任务板-2026-09-22.md` §十二 重排后的第一项）。
> **一句话**：**不为"防玩家偷懒"设计任何东西**，只为还原原始人的能力边界——
> **文本可以传，能力不能传；知道指令 ≠ 会做。**

- **新增 `server/learn.js`（状态机 + 教学会话）**：
  - §4.1 **没有"熟练度"，只有状态机 + 一个计数器**：`player.craftState[工序] = { madeCount, lastMadeAt, lastTaughtAt, taughtBy }`，
    `madeCount` 0=未会 / 1=会了 / 2+=熟练；**只增不减、不遗忘**（模块刻意**不导出**任何减少/回退函数）。
  - §3.6 **知识只能面对面**：状态**唯一**写入点是 `markMade()`，而它只由 CRAFTS 引擎完工处调用
    （`world.finishCraft` + 分步打制最终步，共两处）。⇒ 没有任何"设置 / 授予状态"的对外入口，
    也没有"导入工序文本"的接口——伺服器压根不给这条路。
  - §4.2 **一对多面对面教学**：`教 <工序> 给 <角色>[,…]`（施教者须**已会** + **人到场** + **示范物资齐**）、
    `观摩`（只记"看过"）、`试做 <工序>`（**委托真工序引擎**动手，扣料/崩裂/完工都归它）、`停止教学`。
  - **命门拒绝分支**：施教者没做成过 / 现场缺料 / 学习者**异地** / **离线** / **已比你熟** / 查无此人 ——一律拒。
  - **无人数上限、无收益衰减**（**v0.7.7 定案**，AGENTS.md §1.7）：长者当众示范一遍，本来就能被很多人看见；
    崩裂乘子**只看学习者自己的状态**（未会 ×1.25 / 会了 ×1.0 / 熟练 ×0.75），与同场人数**无关**。
    （v0.7.6 曾有的 `maxStudents` / `teachDecay` 已删。）
- **新增 `server/commands/learn.js`** + 注册进 `commands/index.js`（紧跟 `craft` 组）；`帮助` 里新增「传授 · 面对面学艺」一组。
- **新增 `config.learn`**（平衡量单一入口；`scoutGateState` 是 S6 的**预留旋钮**，本轮不读取。`practiceMul` / `dailyGainCap` 已在 v0.7.9 删除，见下）。
- **`world.js` 接线**（7 处）：玩家对象 / `savePlayer` / `enterWorld` 兜底 / `loadAllPlayers` 补 `craftState`；
  `finishCraft` 与分步最终步各 `learn.markMade`；`advanceCraft` 消费 `craft.failMul` 与熟练体力乘子；
  `leaveWorld` 调 `learn.onLeave`（人一走，会话即散）；导出 `CRAFTS`。
- **新增 `_verify/_verify_learn.js`（67 断言，全绿）**：状态机单调不遗忘、落盘可回读、
  异地/离线/已熟被拒、**观摩不涨到"会了"**、试做各自独立判定、**一场带多人开成**、
  **源码层无授予入口**（`markMade` 在 `world.js` 只有两处调用）、learn.js 不接神经元。
- **收尾**：全套 `_verify` **54/54 ALL PASS**（53 基线 + 新增 1）；`.data/world/players` 基准 1 无污染；`package.json` 0.7.5 → **0.7.7**（v0.7.6 未单独提交，与 v0.7.7 一并落地）。
- **⚠️ 本轮发现（既存，非本轮引入）**：`world.startCraft` 的缺料提示仍是 `打石斧要 2 块卵石、3 块燧石……`
  ——**含阿拉伯数字**，与铁律 1「不弹数字」的口径相左（`_verify_quant_leak` 只禁"数字+份"，故此漏网）。
  ⇒ **已在 v0.7.9 修掉**（`quant.cnNum` + `world.MATERIAL_LABEL`，见上）；同一片问题登记为 **N6**。

### v0.7.5 · 2026-09-22 · 神经元引擎升级为率模型（A 方案，修 N3a）+ 门控 `gates` + 四处喂线缺陷

> **来源**：用户"先做 A"——即 v0.7.4 登记待议的 N3a（判据退化）推荐修法。
> 标定过程中又暴露出**线性 drive 把"许可"当"需求"**这一结构性缺陷，于是同轮引入 `gates`。

- **率模型（A 方案，修 N3a）**：`core.js` 的 RK4 五秒子步循环整体换掉 ——
  `E_inf = 100·tanh(drive / driveScale)`（目标电位有界、光滑、单调）、`dE/dt = (E_inf − E)·decay`（`decay` 语义变成**时间常数** `τ=1/decay`）、
  `E(t+dt) = E_inf + (E − E_inf)·exp(−dt·decay)`（**闭式精确解**，O(1)、无步长误差，为将来上千 neuron 铺路）。
  新增 `config.neuron.driveScaleFactor = 35`：`driveScale` 缺省 = 正权和 × 35 ⇒ "所有正项同时满标度"时 `E_inf≈99`（顶档可达）、"只有一项非零"通常够不到阈值。
- **`strength` 归一化**：`(E − θ)/(100 − θ) × 100`（`E=θ→0`、`E=100→100`）。
  旧式上限 `110 − θ` 废除 ⇒ `fire_guard` 三档（0/60/85）与 `hunter_pressure` 四档（30/60/80/95）**全部恢复可达**（实测 st98 / st99）。
- **门控 `gates`（新字段）**：`{ dendriteKey: 最小门限 }`，任一门未开 ⇒ 目标电位回静息、**不可能** firing。
  纯加法会把"许可"（托管中 / 附近有兽群 / 洞口有肉）变成"需求"——实测 `water_seeker` 只喂 `HOSTED=100` 会推到 E74、让"不渴的被托管者"去喝水。
  已配：`water_seeker←THIRST`、`trap_setter←HERD_NEARBY`、`meat_process←MEAT_ATTRACT`。缺省 `{}`，向后兼容。
- **修掉四处喂线/语义缺陷**（都是标定的副产物）：
  ① `world.js` 把 `life.temperature`（体感尺度）当**摄氏**喂 `TEMP_ENV` ⇒ 改喂 `life.ambientTempC()`；
  ② `fire_guard` 的 `TEMP_GAP` **从未被喂**（权重最大项长期空转）⇒ `getFireSignals` 补喂；
  ③ `TEMP_GAP` 旧量程窄（−15℃ 以下才非零）⇒ 重写为 26℃ 起感、−16℃ 满标度；
  ④ `HEALTH` **从未被喂**（`player_health`/`medical_treat` 的死权重）⇒ 补喂并按 N1 同类翻正为**需求度**。
- **N1 同类翻正扩到 SLEEP / HEALTH**：负权只能抑制、不能驱动 ⇒ 改为 dendrite 输出需求度（100 − 满足度）配**正**权。
- **权重重标定**：`fire_guard`（`BURN_URGENCY .25→.35`、`TEMP_GAP .5→.45`、`HOSTED .2→.15`）、
  `player_warmth`（**主驱动改为 `TEMP_GAP +.45`**，原正驱动只有 FATIGUE/HOSTED ⇒ "冷"推不动、"累"反触发）、
  `player_sleep.SLEEP -0.3→+0.3`、`player_health.HEALTH -0.4→+0.4`、`medical_treat.HEALTH -0.3→+0.3`。
- **回归**：`_verify_neuron_core.js` 按率模型**重写**（43 断言，含 [9] 分档可达 / [10] 等效门槛 `atanh(θ/100)×driveScale` / [11] 门控 / [12] N1 同类翻正）；
  `_verify_neuron_fauna.js` §2 与 `_verify_neuron_integration.js` §6 改为**生产形态**（每轮重填信号 + 生产步长、期望值按公式算而非写死）。
- **文档**：`docs/03-神经中间件/神经元引擎已知的动力学退化-2026-09-22.md` 重写为"**现行率模型 + 历史档案**"（旧公式/六组实测/全表作为"为什么必须换"的证据保留）；
  `AGENTS.md` §1.5 纪律按新引擎重写（**驱动力 vs 前提条件** / 率模型三公式 / 需求度符号 / 时间与频率 / 生成端验证 / graph 每轮重填信号），收工自检同步。
- **验证**：全套 **53 个 `_verify` ALL PASS**；`server/.data/world/players` 基准 1 无污染。
- **待议**（本轮未动，见文档 §十）：`fire_guard.WOOD_LEFT` 负权在"火将熄但在柴堆充足"时静默；`player_health.HEALTH` 单项目前仍不足以单独触发。

### v0.7.4 · 2026-09-22 · 神经元引擎时间流速修正（N3b）+ N3 取证与施工纪律

> **来源**：用户提问"这个版本会被 N3 影响吗、如何影响、我如何排版、走向有什么不同、不做这个能做什么"。
> 取证过程中 N3 从"一条架构隐患"变成"**一条已经吃掉两条叙事线的缺陷 ＋ 一个独立 bug**"，于是拆成 **N3a / N3b**，先收后者。

- **N3b（纯 bug，已修）**：`NeuronGraph.tick` 的 `dtSec` 取上层全局 60 秒，而 `shouldSkip()` 跳过的 tick **不补时间** ⇒ 实际积分时间 = 墙钟 × `60s/minIntervalMs`（`fire_guard` 只有 1/5、15 分钟级的 neuron 只有 1/15）。
  修法：`Neuron` 新增 `pendingDtSec`，被跳过的 tick 把 `dtSec` 攒起来，下次真正 step 时 `effDtSec = dtSec + pendingDtSec`，然后清零；并入 `toState` 持久化。
  **不动 `decay`** —— `core.js` 原注释"0.005 = 200 秒衰减一半"本就是按"时间不丢"写的，所以这是**修 bug** 而非改设计。
  两处"丢时间"有意保留：休眠（信号与膜电位都 < 10 只做 ×0.98）、`eraGate` dormant（膜电位直接归零）。
- **N3a（登记待议，本版不修）**：`decay` 极小 ⇒ ① `firing ⟺ drive ≥ threshold × decay`（`fire_guard` 仅 **0.325** ＝满标度的 0.33%，任何单个非零正权重都够触发，负权重挡不住）；② `strength` 上限 = `110 − threshold` ⇒ `fire_guard` 的警告(60)/危急(85) 与 `hunter_pressure` 的第三(80)/四档(95) **永久不可达**（火要灭了仍只说"火还旺着，但柴堆不多了"——**文案与实情相反**）。
  ~~留作 v0.8 主题（推荐 `drive` 过 `100 × tanh(drive/100)` 饱和）~~ → **已于 v0.7.5 按 A 方案落地**（率模型 + 门控），三个选项的评估记录见文档 §九。
- **新文档**：`docs/03-神经中间件/神经元引擎已知的动力学退化-2026-09-22.md` —— 三个可查表公式 + 六组实测 + 13 个 neuron 全表 + 玩家可见后果 + 修法三选 + 回归落点。
- **落纪律**：`AGENTS.md` 新增 **§1.5 神经元施工纪律**（单驱动原则 / 先算 `strength` 上限 / 频率与时间 / 验证打在生成端），收工自检同步加一条；README §十六 加 §5 同题小节。
- **回归全部打在生成端**：`_verify_neuron_core.js` 新增 [9] `strength` 上限（6 断言，兼作修 A 方案时的**变更哨兵**）与 [10] 等效驱动阈（3 断言）；`_verify_neuron_integration.js` 新增 §6 时间累积（4 断言）。
  原有 [7] 是拿**人造 strength** 直测 `pickFor` 映射表，恰好绕过生成端 —— N3a 因此藏了一整版没人发现。
- **验证**：全套 **52 个 `_verify` ALL PASS**；`server/.data/world/players` 基准 1 无污染。

### v0.7.3 · 2026-09-22 · N2「裸份」泄漏清干净 + 升级为源码防线（quant 口径补两个词表）

> **来源**：任务板 §二点五 里唯一还挂着没修的、且是 🟠 **铁律级**的问题（N2）。
> 顺手证明了一件事：**登记的是"一处"，实际是"一类"**——同一类泄漏全仓共 7 处，其中一处还藏在**工序提示文本**里。

- **口径**：量感一律走 `server/quant.js`（**数值进 config.js，措辞进 quant.js**）。本次新增两个词表：
  `plantWord(stock)`（枝头野果余量，"还剩 8 份"这种话从玩家视野里彻底消失）、
  `pieceWord(n)`（小块状取出物——兽脂这类；与肉用的 `carveWord` 分开，混用会说成怪话）。
- **修掉的 7 处**：①`harvest()` 收尾（N2 本尊，`丛中还剩约 N 份`）②`describeFoodState('ripe')` 成熟标牌
  （`约 N 份可采`）③`startCraft` 熏肉缺料（`要 6 份、你只有 2 份`）④`scrapeFatCmd` 刮脂反馈（`刮出了 N 份兽脂`）
  ⑤`loadTravoisFromBagCmd` 装架（`猛犸肉 30 份`）⑥`HELP_MENU` 的 `上架 5份` 示例（改 `上架 [份数]`，与文本版帮助统一）
  ⑦`hide_tan` 工序 **hint**（`取 1 份兽脂…`）——**藏在提示文本里，最容易漏的那一处**。
- **新增防线** `server/_verify/_verify_quant_leak.js`（**29 断言**），两层：
  ① **出口体检**（驱动真实路径）：成熟标牌 5 档 / 采集"有货"与"采尽"两条分支 / 熏肉缺料两档 / 刮脂 / 装架；
  ② **源码防线**：逐字符扫出 `server/*.js` 与 `server/commands/*.js` 的**字符串字面量**（自动跳过注释），
  任何 `数字 + 份` 或 `${…} 份` 都判为泄漏。白名单只有一条：`config.js` 的 `describe()` 是"给运维/文档看的自述"。
- **为什么非要第 2 层**：出口体检只覆盖"想得到要去点的路"——7 处里就有 1 处是靠它扫出来的。
  **并做过负控**：临时造一个文件写 `丛中还剩 5 份。` → 防线如期报出文件与行号（验完即删）。
  一个永远通过的检测器等于没有检测器。
- **验证**：全套 **52 个 `_verify` 全绿**（51 + quant_leak），改动文件 `node --check` 通过，
  `server/.data/world/players` 无污染。

### v0.7.2 · 2026-09-22 · 生火工序化 + 披毛犀（无经验陷阱对照）+ 改造自然的神经元系列

> **来源**：用户当日三条指令——「生火可以做成技能，但生火的**工序不用玩家操作**，给一个时间用来改变柴堆状态
> （下指令后角色开始动作，屏幕报告**预估十分钟**后可以点燃）；然后**增加披毛犀**；最后把核验对话精简进设计文档。
> 0.5B 与 LLM 是远景、当前未用，先不考虑。」

- **生火工序化（不再即时改状态）**：`生火` / `点火` / `架火` / `烧火` 改走 `world.startFireCmd`——
  指令只让角色**开始刮木取火**（扣柴、返回叙事「约莫要磨上十来分钟」），真正点着由
  `tickTasks → completeFireTask` 到点结算（**在线/离线都走完**）。防呆三道：工序中重复下令拒绝、
  走远/`停止`则 `fireTask` 作废（**柴白费、火不追着人跑**）、到点时人若不在柴堆旁则散堆不点。
  参数进 `config.smoke.fireIgniteMs`（默认 10 分钟）/ `fireIgniteWood`（默认 1 根）——**不写死在业务代码里**。
  旧系统 `igniteOrFeed`（无火堆时的 2 柴路径）也改走同一工序，不再有第二条即时点火的路。
- **披毛犀群（v0.7.2 新物种）**：`fauna.KINDS.rhino` + `map.json` 6 号兽群（南境 1500,1200，三四头）。
  **设定核心**：`hasMemory: false` ⇒ 落坑不记、不绕行、不"拒绝前进"，**同一处坑反复抓到同一类犀**——
  与"落坑即全群记险、两天绕行、反复损失后弃水换道"的猛犸构成**有经验 / 无经验对照组**（陷阱复用机制的真实意义由此显形）。
  落坑按大型兽半径（`herds.kind` 的 `large` 标记，猛犸与披毛犀都有、鹿没有）；出肉 ≈3000 份（≈2t）；
  足迹/闻声/目击三层叙事，目击档明写「好像从不为旧事惊慌，惊过也不绕道」。
- **顺手修掉一个既有结构隐患**：`checkPitCollisions` 原先用 `herd.kind === 'mammoth'` 硬判体型，
  改为读物种表的 `large` 标记（**猛犸也补上 `large: true`**——否则体型判据一改，猛犸全族的落坑判定会静默失效）。
- **设计文档**：新增 `docs/03-神经中间件/人类改造自然的能力-神经元系列-2026-09-22.md`——
  ① 五条已核验边界（状态机跑世界 / 玩家只能做局部扰动 / **陷阱是唯一无主物** / 洞穴天然不可挖 /
  **0.5B 与 LLM 是远景，当前一律不接入**）；② 新方向：人类改造自然的能力统一编成**神经元系列**（L2 个体 → 影响环境；
  未来向上抽象成**队伍/城镇/政治/军事**用于自动推演）；③ 硬约束：这四个词是**推演抽象层**，不是队伍 UI
  （与 `世界地图与探索-开发决策.md`「不做组队」一致）。生火工序化同步进 `stoneage-camp-food-defense.md` 火塘节。
- **待议（已写进文档 §五）**：`trap-reuse-and-mammoth-memory.md` 原稿要求披毛犀"个体记忆、不传递给同类"，
  而本模型只有**群体记忆**一个位置——两者不能同时满足。现取**不记**（保"无经验对照组"效果），
  待 L3 需要区分个体/群体经验时再给 `memory` 加"个体位"。
- **验证**：新增 `_verify_fire_ignite_timer.js`（**19 断言**：进入工序时不点着 / 时间内不点着 / 到点点着 /
  移动与停止取消 / 走开后不点着且不瞬移 / 无柴与重复下令拒绝）、`_verify_rhino.js`（**14 断言**：
  不记险 / 危险点永不活跃 / 绝不拒行 / 体型半径门控（**同时锁住猛犸不被改坏**）/ 落坑生成 victim 但不记记忆 / 对照猛犸真记）。
  全套 **51 个 `_verify` 全绿**（49 + 这两件），改动文件 `node --check` 通过。**本轮全套回归抓出 2 个真回归**
  （`_verify_beast_trail` / `_verify_hunt_balance` / `_verify_herd_memory` / `_verify_smoke` 先红后绿）——
  分别是 `large` 标记漏给猛犸、以及 `dangerRefusal` 被顺手放宽到鹿群。

### v0.7.1 · 2026-09-22 · 认知边界两条铁律 + 文明阶段状态机（AGENTS.md 铁律 8）

- **【新增铁律 8 · 认知边界】**（用户定案，写进 `AGENTS.md`——**它才是约束 AI 的文件**）：
  一类「真实但不被认知」（败血症 / 感染）⇒ 后端照实算、**不主动推**、不用现代词；
  二类「有需求但无行为」（饥饿 ≠ 种植）⇒ **不能因为需求存在就生成行为**。
  共同根：**世界的真实 ≠ 角色的认知**。展开与例证见 `docs/02-时代规则/石器时代禁项与工艺白名单.md` §四。
- **V1 念头门禁**：`neuron/core.js` 的 `Neuron` 新增 `eraGate` + `isDormant()`——未解锁的念头
  **膜电位恒 0、不积分、不 firing、不推 notice**（与"休眠"不同：休眠省 CPU，门禁是语义上不存在）。
  `schemes.seed_curious` 标 `eraGate: 2` ⇒ **石器时代角色再也不会冒出"想种点什么"**（旧实现只要有芽就 firing，违反禁项 1.3）。
- **V2 文明阶段状态机**：新增 `server/civilization.js`，持久化 `.data/world/civilization-level.json`
  （`stage / stageSince / pending / history` 可追溯）。进阶判据**只有生态压力**（人多兽少 + 持续天数），
  **没有一条是"角色饿了"**；`config.civilization.autoAdvance=false` ⇒ **只评估不翻档、不打扰玩家**。
  `config.setStageProvider()` 把持久化真值接回 `eraUnlocked()`（config 不反向 require，避免循环依赖）。
- **V3 感染不推送 + 去现代化**：感染事件由 `warning` 降为 `event`，措辞只讲身体感受
  （"摸上去烫手，边上渗出了浑水"）；检视 / 敷药 / 侦察建议三处同步去掉"感染 / 抗菌"与 **Markdown 粗体**。
- **V4 败血症终态**：`config.sepsis` 进参数（发作窗口 / 时概率 / `careNoLongerHeals` / `worsenMul` / `dressMul`）。
  感染 → 败血后**妥善照料不再让伤口好转**（只能靠外敷拖慢）⇒ 净恶化 ⇒ 终态；死因落 `illness`
  （**自然死，不受重生惩罚**，合铁律 7），死亡叙事"那阵烫退了下去，人却跟着一起凉了"——**不点病名**。
- **顺带修掉既存 bug**：`neuron/index.js` **漏导出 `DENDRITES`** ⇒ `world.js` 的
  `neuron.DENDRITES.MAMMOTH_DENSITY` 每帧抛错，**全局灭绝感知神经元（hunter_pressure）从来没收到过信号**。已补导出。
- **验证**：新增 `_verify_cognitive_boundary.js`（**47 条断言**：门禁 dormant / 只评估不翻档 / pending 回落清零 /
  历史可追溯 / 感染文案无现代词且是 event / 败血终态净恶化与对照组 / 死因 illness / 新伤不带感染）；
  `_verify_neuron_l1l2.js` 里"有芽就 firing"的断言改写成**两态**（石器时代沉默 / stage 2 才 firing）。
- **M1 打制工艺独立验证（`_verify_crafting.js`，32 断言）**：断言不变量而非"函数没报错"——
  材料链增量扣对料 / 半成品保留（中断不退体力）/ 断线可续（restore 后进度不丢）/ 崩刃返工（耗料不退、缺料无产物）/
  打制链终点 `石斧→石矛` 缺料拒绝且文案无数字。零业务改动。
- **M2 拖架被拖走的叙事可见性（B2 一半，不做归属锁）**：`transport.attach` 在他人拖走主人拖架时记
  `lastTakenBy/lastTakenAt/lastTakenFrom`；主人 `查看` 拖架返回"只剩两道拖痕往×去了"的叙事（**无真名、无数字**，
  合知识私有 + 铁律 1）；`_verify_travois_notice.js`（15 断言）断言"他人仍拖得动"（防顺手加锁）。
- **M3 单人遭遇接回「试探逼近」**：`world.js` 兽群遭遇 choices 加 `试探逼近`，调 `fauna.probeHerd` 把象群姿态沿阶梯
  前推一档（封顶 `warning`，**不**触发猎杀 / 不减 count / 不落坑）；`_verify_encounter_probe.js`（12 断言）断言
  逼近不猎杀、文案无数字。设计冻结：单人只可"试探逼近"不可独自围猎（`config.hunt.minParty=4` 铁律）。
- **N1 修复 · HUNGER/THIRST dendrite 语义翻正**：`neuron/dendrites.js` 的 `normalize()` 把 `HUNGER/THIRST`
  从"原样透传饱腹度"改为输出**需求度 = 100 − 饱腹度/润泽度**；`food_gather`/`water_seeker` 的 `+0.4` 正权现在才表示
  "越饿越该去"（此前是"越饱越想去"）。`_verify_neuron_l1l2.js` 新增 §9 回归（7 断言：dendrite 翻正 + `饿着 drive 40 > 吃饱 0`）。
  所有既有 neuron verify 不受影响。
  全套 **49 个 `_verify` 全绿**（46 + crafting / travois_notice / encounter_probe 三件），改动文件 `node --check` 通过。

### v0.6.3 · 2026-09-20~21 · 冲突 / 医疗 / 维修三组指令 · 陷阱复用 · 猛犸记忆 · 营地防御（commands/ · fauna · traps · defense）

- **冲突指令组（f198e5b，mud-commands §六）**：`动手 / 投掷石块 / 威慑 / 拆除陷阱 / 刨开伪装 / 推倒石台`——破坏他人陷阱 / 工事会**发出声响，有概率被附近角色察觉**；`威慑` 不造成伤害但可**迫使对方中断当前动作**。与铁律第 7 条一致：**系统不加锁、不定罪**，后果由世界里的人承担。
- **医疗指令组（92b8b45，§七）**：`检视伤口 / 包扎 / 敷兽脂` + **感染机制**——伤口不处理会持续恶化、抬高体力消耗、压低劳作成功率；包扎减缓失血、敷兽脂降低感染概率。
- **工具维修指令组（52099ea，§八）**：`检视工具 / 修补石矛 / 重磨刃口` + **耐久度体系**——石器用过会磨损，耐久过低提高制作失败与陷阱失效概率；修补需兽筋，磨刃耗时间。

- **陷阱复用（25c4fe4）**：大坑触发后转 `broken`（破损可修复），四道修复工序按真实时间推进（`server/trap_repair.js`），不再一用即弃；修复进度落 `traps.json` 重启不丢。
- **猛犸象危险记忆（23d27ab）**：落坑记险 → 绕行避让 → 拒绝前进驻足 → 反复损失后弃水换道；鹿七日即忘、老象死亡丢失最旧记忆（fauna.js 核心循环）。
- **营地防御骨架（2b12afb）**：搬石头/堆枝堵洞工事、掩埋尸体除味、夜间野兽侵扰（在线 → 文字决断三选一，离线 → 掉粮非致死结算，`server/defense.js`）；离线夜袭取粮锚点统一到洞体中心（修大洞偷不到粮的真 bug）。
- **验证卫生（0d6a930）**：8 个 `_verify` 补齐 `MUD_DATA_DIR` 沙箱头；`_verify_transport` 间歇失败用 mock 随机数根治（travois 15% 失手 × 无返工料）。
- **全链路模拟（1799c24）**：`tools/playthrough_1h.js` 本地 1 小时模拟（在线操作 → 托管续作 → 双汇报），回归简报接入 `offlineSnapshot` 走 `before` 分支。
- **决断链路改用可注入时钟（498d3c0，全套唯一红灯已修）**：`defense.resolveRaid` 曾用 `Date.now()` 落 `lastRaidAt`，与 `tickNight(now)` 的模拟时钟可相差 20h 以上 ⇒ 冷却判据失效、同一夜被袭两次。改为 `ctx.now || Date.now()`，`world.confirmEvent(playerId, choice, opts)` 支持 `opts.now` 转发，线上不传则行为不变。**约定：凡把时间戳落进持久层的函数，一律接受可注入 `now`，禁止裸 `Date.now()`**（离线补算与 `_verify` 传的都是模拟时钟）。
- **进食 / 饮水叙事文案修正**：托管日志曾写「族人**吃了些泉水**（饥饿 → 饥饿…）」——动词错配且状态段无变化也照写。现按食物形态选动词（**水用"饮下些"、果肉用"吃了些"**；玩家文案同步为「你饮下泉水 / 你吃下兽肉」），状态段**只写真跨了档的那一档，一段没跨就不写括号**；收尾感受也分家——**纯水解渴 ≠ 顶饿**，泉水不再说"也顶了些饥"。`life.feed` / `life.drink` 两处托管日志同规则（无变化时作「腹中如故 / 口舌如故」）。新增 `_verify_life_narration.js`（19 断言，含全食物表遍历）。

### v0.6.2 · 2026-09-20 · 指令模块化 · 相机化大地图 · 打制工艺 · 兽皮鞣制（commands/ · client · craft）

> 这一版做两件事：**把 `world.js` 拆开**（指令按语义分到 14 个组），**把放大后的地图重新看得见**（相机化）。

- **指令全量模块化（0c8db90 / 7756adf / ce0b517 / c10e0e7）**：`server/commands/` 14 组——`scout / hunt / craft / trap / larder / smoke / transport / hosting / state / conflict / medical / repair / defense / index`。每组导出 `dispatch(raw, playerId, worldRef)`，`index.js` 顺序委派，`world.command` 只留组外指令；世界实体模块（`defense` / `smoke` / `transport`）自带 `dispatch` 薄转发。**新增指令组照此范式，不要再往 `world.js` 里堆**。
- **相机化大地图（8136b1e）**：地图扩到 2400×1488 后原"整图铺满"渲染失效，改为 `client/app.js` 相机系统——滚轮缩放（0.3×~2×）、拖拽平移、`M` 定位到我、`F` 全图；绘制统一走 `ctx.setTransform`，边界 clamp 不越图；半成品洞以**灰色虚线框**渲染，完整洞橙色。
- **结构化帮助菜单**：`world.js` 的 `HELP_MENU` 输出 10 组结构化指令表，`client/app.js` 渲染为**可点击折叠面板**（`<details>`），纯文本 `HELP_TEXT` 仍作 fallback（§十五 近期任务第 4 条的前半已完成）。
- **打制工艺系统（32fafc0）**：材料链 `制作石片 / 制作石球 / 制作木杆 / 剥树皮取纤维` → `制作石斧` → `制作石矛`；分步指令 + 查询指令 + 材料链增量落盘，**半成品保留**、`停止` 不退已耗体力、断线可续。采集侧补齐 `捡鹅卵石 / 敲燧石 / 削木柄 / 捡枯枝 / 砍伐长木杆 / 搓皮绳`。
- **兽皮鞣制与衣物（e7df568）**：屠宰副产 `剥离兽皮 / 刮取兽脂 / 剥离兽筋` → `鞣制软皮` → `做斗篷 / 做裹腿`，完整后端闭环（分步工序 + 托管续作 + 品质档）。
- **托管 / 生存子系统补齐（289332d / 80ef924 / c7a1ea0）**：净水**真入袋**、火堆**自动补燃**、高级托管解锁；补齐玩法剧本所需的指令薄壳（挂接 / 托管兼容 / 行囊渲染）。

### v0.6.4 · 2026-09-21 · 半成品洞施工状态机（construction · world · larder）

- **半成品洞施工（P3，README §十五 #1）**：新增 `server/construction.js` 工序类型 **SHELTER_FINISH**——把 `half_built=true` 的半成品洞开凿成真正的庇护所。工序链：`勘洞`（择最近半成品洞并记录 `shelterId`）→ `清碎石` → `扩洞膛` → `支顶加固`（需石斧）→ `封挡风墙` → `验收`（instant）。真实时间推进、双档文案（scout 原始观测 / member 结论）、无数值化；沿用既有施工状态机（`startStage` / `advance` / `finishBuilding`），"托管建陷阱"自动续作照样可用（仅要求施工期间不离洞太远）。
- **完工并入庇护所体系**：`construction.finishBuilding` 把认领的洞 id 经 `player.__pendingShelterComplete` 交回 `world.completeHalfBuiltShelter`——把该洞 `halfBuilt` 翻 **false**，并重同步 `caretaker.setShelters` 与 `defense.setShelters`。从此该洞**参与庇护区计算**：离线归洞、夜袭、工事判定全部生效；并自动登记一处**岩洞公共仓**（`larder_cave_<id>`，可就近存粮）。
- **持久化（重启不丢）**：已完成洞 id 落盘 `.data/world/shelters_done.json`；`world.loadMap` 启动时读取并翻转，`getShelters()` / `getHalfBuiltShelters()` 据此过滤。
- **验证**：新增 `_verify_shelter_build.js`（**24 断言**：远处无法开工 / 走近才能勘洞 / 五道工序推进 / 完工翻 halfBuilt 并入庇护区 / 自动登记公共仓 / 落盘 / 重启后仍为非半成品）；全套 **31 个 `_verify` 全绿**，真实 `.data/world/players` 零污染。

### v0.7 · 2026-09-21 · 神经中间件 + 需求-响应回路补全 + G1 仲裁层启动

> **阶段定位**：从"神经元被动触发"升级为"六环完整生命回路"（NEEDS → NETS → ARBITER → CONSTRAINTS → EXEC → FEEDBACK）。v0.7 是架构补全，不是新玩法；核心工作是**把既有的 12 个神经元接到回路里**，不碰物理层/铁律/数值。

- **神经中间件 12 神经元全链**：`server/neuron/` 新增 dendrites（25 键：WOOD_LEFT / BURN_URGENCY / HUNGER / THIRST / OBSTACLE_GAP / RECENT_RAID ...）、axons（9 输出：FIRE_CRITICAL / WATER_SEEK_GO / CAMP_BARRICATE ...）、schemes（12 kind 权重/阈值/频率）、constraints（三类 handler：fire_guard / player_care / camp_barricate）、core（Neuron 类 + NeuronGraph + 工厂函数）、index（tickDecay 集成）。
- **绑定实体字段修复**：Neuron 构造函数显式挂 `fireId/shelterId/playerId`（此前被静默吞掉 → constraints.handle 找不到 fire）；NeuronGraph.tick() 输出 event 显式带这三字段；测试 tick 间隔对齐 minIntervalMs=300s。
- **4 小时洞穴生存模拟**：新增 `_verify_life_4h.js`——静态修改角色（托管+挂 5 neuron+marks+水袋）+ 虚拟时钟 + 沙箱隔离 → 跑完 4h，玩家 2 次出洞采 berry、2 次出洞饮水，最终 hunger=81/thirst=92/health=89 存活，berry 90→84 消耗 6 颗。9 断言全绿。
- **需求-响应回路补全文档**：`docs/03-神经中间件/需求-响应回路补全-2026-09-21.md` 把架构蓝图的五层模型套进六环视角，标注三个缺口（无仲裁层 / 行为→需求缺显式反馈 / 营运策略不主动推），G1 仲裁层接口与验收标准 §3。
- **玩家需求三层九条**：`docs/02-玩法设计/玩家需求三层九条-2026-09-21.md` 从"认真把托管角色当自己的原始人"的玩家视角反推：第一层即时生理（体温安全感 S1 / 饮水可达性 S2 / 洞穴活着 S3），第二层中期社会（族人性格 M1 / 死亡有分量 M2 / 事件密度 M3），第三层长期意义（时间有重量 L1 / 信任机制 L2 / 终局回归 L3）。
- **G1 仲裁层**：启动（接口设计完成、代码落地 `server/neuron/arbiter.js` 见回路补全 §3.2）。

- **P1 Level B（低风险部分）：栖息地收缩 → 承载量 K 动态化**：`server/ecology.js` 新增 `grasslandRatio(now)`（按世界纪元 `worldEpoch` 月数线性插值收缩曲线 1.0→0.9→0.7→0.4→0.2→0.1，封底 `minRatio=0.1`）；`server/fauna.js` 新增 `effectiveCapacity(kind, now)`，spawn 与 `tickLifecycle` 每 tick 重算承载量 K（`HERD_CAPACITY.mammoth` 12 不再写死）。K5「栖息地收缩先于种群崩溃」落地：栖息地先缩、种群过冲靠出生封顶 + 自然死亡缓慢回落。验证 `server/_verify/_verify_herd_k_dynamic.js`（全绿）；被波及的旧 verify 已修：`_verify_herd_lifecycle.js` 重写为钉 `ratio=1.0` 专测固定 K 动力学、`_verify_herd_memory.js` 修正为嵌套 ages 结构（原扁平结构被 Level A 升级迁移误判灭绝）。**Level B-2 外来象群刷新 + netPlayerGrowth 联动已于 commit `cd1cff5` 落地**：`ecology.recordPlayerCount / netPlayerGrowth / peakPlayerGrowth`（玩家增长历史：采样节流 + 持久化 + 峰值跟踪）；`fauna.spawnMigrationHerds()` 从南/东边缘生成"迁徙"象群（规模 8–18 头），D4 门控 `netPlayerGrowth < peak × 0.5` → 停止刷新（净流入低谷 = 地球承载力到头，D2/D4 定版）；`tick()` 每 `intervalMin`(30) 分钟评估；`index.js` 每轮喂玩家计数。验证 `server/_verify/_verify_herd_migration.js`。

- **A3 正面捕猎成年雄象（command 层）**：`server/commands/hunt.js` 新增指令 `猎雄 / 猎公象 / 正面捕猎 / 集体猎象 [成年雄象]` → `world.huntBullCmd`：领队须持石矛、近旁须有壮年公象、在场须满编（`config.hunt.bull.minParty`=8，满编 12）才敢正面拦下；成事走 `fauna.onHerdLoss({mode:'target', band:'adult', sex:'male'})` 抽走一头成年公象并原地落尸；成年公象 50% 反扑伤一人（D3：玩家自选目标、代价更高）。`world.huntModeFlavor(mode)` 统一三种猎杀模式的叙事（玩家自选 target / 托管 primitive / 陷阱随机 trap；trap 已接进落坑公告）。平衡量全走 `config.hunt.bull`。验证 `server/_verify/_verify_hunt_commands.js`（27 断言全绿）。

- **P1 Level C（架构师 · `7e1852a`）**：`fauna.state.global` 全局压力汇总；`onHerdLoss` 按猎杀模式权重累加 `pressure.human`（trap 1.0 / primitive 1.2 / target 1.5）；`evaluateLifecycleStep` 逐月累加气候压力 `(1-grasslandRatio)×(1-popDensity)`；全部猛犸群 `gone` 时生成 `extinctAttribution {human%, climate%}`（归因只进 metadata 与线下运营，玩家侧只有叙事）；`neuron/dendrites.js` 新增 `MAMMOTH_DENSITY / HUMAN_IMPACT / CLIMATE_IMPACT / IRRECOVERABLE`；`schemes.js` 新增 `hunter_pressure` 全局 neuron；`fauna.exportForOffline(opts)` 只读导出。**顺带修复 Level A 遗留 bug**：trap 模式 `roundDiff` 的 `const`→`let` 与漏写的赋值。验证 `_verify_fauna_global_pressure.js`（24 断言）。

- **P1 Level D（架构师 · `148286e`）**：`chronicle.recordWorldEvent()` 世界事件编年史（灭绝自动归档 + metadata 挂 attribution）；**修复旧 bug**——`neuron_notice` 原先不分 `global` 一律全体广播，现按 `global` / `shelterId` 正确分发；`fauna.setTribePolicy({huntBoost})` L3 部落决策钩子（不持久化，重启清零）；`exportForOffline` 的 `herdsAlive` 改为只数 mammoth；新增 `_verify_e2e_30days.js`（180 天快进）。

- **物理模型升级（架构师 · `4434a0b`）**：`life.tickLife` 体温改牛顿冷却解析解 `T(t)=Teq+(T0-Teq)·e^(-k·dt)`（衣物 / 洞内 / 火塘分别改 k 与 Teq）；`fauna.evaluateLifecycleStep` 繁殖率再乘 `(1-α·humanImpact)`（Lotka-Volterra 捕食项）。⚠️ **审评发现两处缺陷，已登记 §十七**——洞内体温量纲错乱（中部严冬露天体温反升到 75，季节失效）、LV 用累计压力导致繁殖压制不可逆。

- **🔧 物理模型缺陷修复（架构师 · 2026-09-22，见 §十七）**：上一条落地后的交叉审评查出量纲与语义两处硬伤，本条为修复：
  - **体温量纲修正**：原先把 `temperatureByY()`（**体感尺度** 25/55/80）当摄氏度再映射一次（等价 `2×T_geo−35`），
    导致中部 −16℃ 严冬露天体温反而升到 75、南境 100，**季节与庇护所双双失效**。现改走 `ambientTempC()` 摄氏口径，
    换算统一由 `config.tempCToLife()` 承担；**洞内取当地年均温**（`life.caveTempC()`——真实洞穴恒温）+ 挡风加成 +
    `shelterFloorLife` 兜底 → 三区洞内 46 / 56 / 64，与露天 0 / 10 / 24 拉开 40+ 点。
    全部系数收进新增的 **`config.body`**；`tickLife` 支持注入 `opts.now`。
  - **Lotka-Volterra 捕食项改用衰减量**：原先拿只增不减的累计量 `pressure.human` 当"当前狩猎强度"，
    繁殖压制**永久锁死**、停猎不恢复（与 D1/D2 冲突）。现新增 `pressure.recentHuman`
    （按 `config.extinction.lv.halfLifeDays` 指数衰减，闭式求值、与调用顺序无关），
    `fauna` 捕食项与 `world.js` 的 `HUMAN_IMPACT` dendrite 同改；累计量保留给编年史 / 灭绝归因。
  - 复核澄清：`hosted` 实际是 `immune`（`hosted && policy==='protect'`）的别名，托管体温夹取本就只在 protect 档生效 —— 初版审评的"未读 hosting.policy"是误报。
  - 新增两份"不变量型"验证：`_verify_temperature_cave.js`（22 断言）、`_verify_lv_pressure.js`（21 断言）。全量 **44/44 全绿**。

| **L1/L2 完备化 + 灭绝时间戳可注入（架构师 · 2026-09-22）**：
  - **3 个新 dendrite**：`POPULATION_PRESSURE`（**当前**狩猎强度——吃昨天修好的衰减量 `recentHuman`，不是只增不减的累计量）/ `SEASONAL_SHIFT`（换季突变：未来 30 天气温变化 ÷ 季节摆幅，换季时冲顶、季中归零）/ `FIRST_SEED_TRY`（近旁有从没见过的芽，距离越近值越大）。
  - **L1 侧先造物**：`ecology.js` 新增"籽与芽"——摘野果有几率在脚边留下籽（`config.seed.dropChance`），3-7 天后可能发芽（`sproutChance`），无人照料 10 天枯死，照料一次延 7 天。**只做"世界里有芽"这个事实，不做种植玩法**（那是 L4 的事）。
  - **新 neuron `seed_curious`**（玩家级）：农耕起源的好奇心。**权重刻意只留 `FIRST_SEED_TRY` 一个正驱动**——因为本引擎 decay 极小 ⇒ "是否 firing"几乎等价于"drive 是否 > 0"，多一个正权重就会让没芽时也 firing。季节与果丛改成在 dendrite 归一化里做调制。
  - **灭绝时间戳可注入**：`h.goneAt` / `state.global.extinctAt` 改吃 `opts.now`（原先裸 `Date.now()` 落持久层，离线补算会把灭绝写成"现在"）。
  - 新增 `_verify_neuron_l1l2.js`（35 断言）；`_verify_fauna_extinction.js` 补 §7（灭绝时间戳 = 注入值）。全量 **45/45 全绿**。

- **P1+ N1-N4 新神经元（架构师 · `1b08ecf`）**：`neuron/schemes.js` 新增 N1-N4 四条 neuron；`core.js` / `index.js` 的 `tick()` 信号填充通用化。

- **新手引导 v2（架构师 · `a8d39e0`）**：`tutorial.js` 改为**神经元驱动的 6 步教程**（按 neuron firing 推进，非固定脚本），前端气泡样式进 `client/style.css`；验证 `_verify_tutorial_neuron.js`。

- **史诗路线图**：`docs/00-服务器史诗/旧石器到农耕历史对照与史诗路线图-2026-09-21.md` — 真实考古时间线对照服务器设计，明确**猛犸灭绝=被迫农耕倒逼**是 2-3 年史诗的核心转折，补充**第四层：历史使命层**玩家需求（6 条新需求：H1 猛犸狩猎真实代价 / H2 被迫农耕临界点 / H3 第一个种籽谁发现 / H4 农历第一个守护者 / H5 有组织vs无组织分岔 / H6 提前结束旧时代评估线）。六幕史诗：狩猎时代→黄昏→灭绝→被迫转身→结绳记事→春秋之门（时代演进规则细节见 `02-时代规则/文明进化与时代更迭.md`）。

### v0.6.1 · 2026-09-20 · 地图扩容 2400×1488 + 7 岩洞体系（map.json · world · client）

- **地图扩容（da5e182）**：`server/map.json` 由 **800×496 → 2400×1488**（1px≈5m，≈12×7.4 km）。**世界尺寸的唯一数据源是 `map.json`**（`loadMap` 动态读取；`world.js` 里的 800/496 只是测试兜底初值），改地图别动代码常量。
- **7 岩洞体系**：南境主洞·族群之家（**主洞**：粮仓 / 熏房锚点，`is_primary` + `has_hearth`）、北境猎营洞、白骨河谷洞、燧石原洞、东坡野洞，+ **2 个半成品洞**（西风荒洞 `180,500` / 东南谷洞 `2100,1280`，`half_built=true`）。半成品洞**不算庇护所**：离线归洞、夜袭、工事判定全部跳过。
- **新玩家锚点**：出生点落在**半成品洞附近 250px** 且排除所有完整洞矩形——离群者的起点，为「从半成品洞长出全族聚落」留口子（**施工链已于 v0.6.4 实现**）。
- **地图解析口径**：洞的判定走 `element_type=shelter` 属性或 `type=cave`；`half_built / is_primary / has_hearth / no_wind / constant_temp` 全在 Tiled 的 `properties` 里，而 **properties 是数组 `[{name,value}]`，须用 `propsOf()` 转成对象**——直接读 `o.properties.half_built` 恒为 `undefined`（踩过）。

### v0.6.0 · 2026-09-20 · 火与熏制（火塘保温 · 熏沟半干肉 · 熏房量产 · 存量口径统一）

> 这一版解决 v0.5.2 审计里两条**同源**的硬伤——**A1（熏制吞吐是真实天花板）**与**冻透墙**。
> 它们其实是**同一件事：火**。有火 → 尸体不冻透，分割窗口从 12 小时变成"柴烧多久就多久"；
> 有熏 → 量产肉干。而**两件都要求人多**，所以"大量和玩家合作"是机制必需，不是设计口号。

- **新增 `server/smoke.js`**：**火塘 / 熏沟 / 熏房**三类**世界实体**（独立持久化 `.data/world/smoke.json`）。指令：`生火` `添柴 [n]` `查看火` `挖熏沟` `建熏房` `装熏 [n]` `取熏` `查看熏制`。
- **火塘破冻透墙**：`config.smoke.fireWarmRadiusPx = 45`（≈225m）内**尸体不冻透**——`carcass.decay` 先问 `smoke.isWarmAt(x,y)`，命中则**不累积 `frozenSince` 且清零**。于是「12 小时割不完就整块作废」的硬墙，变成「**柴烧多久就能割多久**」（1 根枯木 = 1 小时火，`fireSecPerWood`）。**但火只解冻、不解腐**——热了反而坏得快，这条刻意保留。
- **熏沟（现场粗制）**：施工链 `选址 → 掘沟 → 砌石膛 → 架横杆 → 验收`（`construction.js` **SMOKE_TRENCH**），**须紧邻一处点着的火塘**。一批 60 份鲜肉 → 60 份**半干肉**（**1:1，只脱水不掉热量**），4 人·小时/批。推荐选址 **白骨河谷 (400,100)**——离兽道拐角 144px。
- **熏房（大量合作量产）**：施工链 `选址 → 立柱 → 编墙 → 抹泥封顶 → 架熏杆 → 验收`（**SMOKE_HOUSE**，须在庇护区内）。一批最多 **1200 份**投入 → **400 份肉干**，**120 人·小时/批**，耗 12 根枯木。**在场少于 3 人（`houseMinTenders`）则不推进**——"烟压不住"。效率 **0.3 人·小时/产出份**（手熏为 3），**快 10 倍**；但**单干不是"慢"，是被门槛直接禁止**。
- **两段式保存（新增食物 `half_dried` 半干肉）**：饱腹 **45（= 鲜肉，只脱水不掉热量）**、重 **0.24 kg（鲜肉 0.64×）**、10℃ 基准保质 **5 天**（vs 鲜肉 24h），**可在熏房续熏成肉干且不再损耗**。
  ⇒ **漏斗口径**：熏沟 `1:1`、熏房 `6:2`（`config.smoke.conversion` 分开配）。于是「60 鲜肉 → 沟 → 60 半干 → 房 → 20 肉干」与「60 鲜肉 → 房 → 20 肉干」**终点完全相同**，粗制那一段**不额外损耗**。坑边粗制一轮，**搬运量立减 36% 并赢得 5 天缓冲**。
- **`入熏留名`（审计 A2 的第一味药）**：谁在什么时候码进多少，`查看熏制` 会报出来（"最早那一批是**辰**两天前码进去的"）。**只加账目、不加锁、不加配额**——把"谁在养谁"变可见，治理交回社群。
- **新增 `server/quant.js`（审计 A3）**：存量 / 量感的**唯一措辞出处**（叶子模块、无依赖）。`bagWord / fillWord / fuelWord / fireWord / ageWord / batchWord / carveWord / plantWord / pieceWord`。**身体给量感**（"小半兜"）、**仓廪只说状态**（"刚铺了个底"）——世界全境**玩家可见文案不再出现裸"份"+数字**，由 `_verify_smoke` §11 逐出口体检。
  > 与 `config.js` 的关系对称：**数值进 `config.js`，措辞进 `quant.js`**。
- **顺手修掉的既有缺陷**：① `construction.nearCave` 量的是**岩洞资源点**而非**洞内矩形**（洞心反而被判"远离岩洞"），改用 `ctx.shelter` 判定——**这同时修好了既有的"岩洞底下挖猎象陷坑无人拦"**；② `checkNeeds` 的 `nearResource` 在 `ctx.resources` 为空时**未按注释跳过**（托管续作被卡住）；③ 熏沟/熏房四道工序**照抄陷阱的 `nearResource` 约束**，而地图上没有任何一站同时满足"石+木 30px"或"洞边+木 30px" ⇒ **两类设施当时根本建不起来**，已按 README §4.8 规格去掉越界约束。
- **验证**：新增 `_verify_smoke.js`（**112 断言**：火塘保温半径内外 / 冻透清零 / 燃料守恒（不多不少一根）/ 灭与复燃 / 沟房容量与人数门槛 / 两段式总产出一致 / 入熏留名 / 重启持久化 / 文案不含 Markdown 与裸"份"）。全套 **22 个 `_verify` 全绿**，真实 `.data/world/players` **9 → 9 零污染**。
- **死因约束（并入铁律第 7 条）**：只对**死因**做约束，不碰资源。`config.death` 调控块（可一键改）：**自绝**（洞里守着满仓粮/近水却饿死渴死，阈值 `neglectPortions = 40` 份）与**惯犯**（`repeatDeaths = 3` 次 / `repeatWindowMs = 72h`）→ 身份进入 `maliciousRebirthMs = 72h` 的**限制重生窗口**，`enterWorld` 拒绝并给叙事；**自然死一概不罚**（荒野饿死 / 被兽杀 / 被人所杀 / 力竭 / 寿终），且**自然死会清掉旧限制**（给改过者出路）。落点：`world.judgeDeath` + `identities.clearCharacter/rebirthStatus/deathsWithin`；`_verify_death_identity` 扩至 **33 断言**。
- **资源约束按设计放弃（AGENTS.md 第 7 条）**：**不**给无主资源加归属 / 配额 / 锁 / 账目（审计 A2 的治理方案整体否决，只保留已落地的"入熏留名"可见性）。设计依据：真实原始人亦然——需结盟、生产力低下时一人偷不走多少、且会失去后续合作而撑不过夏天食物难存的时期，**第二个冬天必死**；这是世界自身的反噬，不是系统护栏。
- **地图固定资产与物资安置（第一次做游戏的测试基线）**：新增 `docs/03-场景与托管/地图固定资产与物资清单.md`（全量盘点 + 锚点距离表 + 各玩法选址核验）。
- **采集修复（两个真 bug，`_verify` 抓出）**：① `gatherMaterial` 用 `find()` 取**数组第一个**同类资源点 → 全服采木永远只命中"冻木残堆"，站到别的枯木丛旁采不了；改为**就近最近节点**。② 量的是资源**西北角**而非**中心**（16×16 对象恒差 ≈57m）→ 站在点旁也被判"还有约 57m"；改用量中心。
- **燧石矿脉可再生**：全图仅 1 条矿脉、stock=3 且**无任何再生逻辑**（游戏文案却写"过些日子风化出新的"）→ 全服最多 3 把石矛后**永久瘫痪**。按"资源约束合理放弃"精神改为**缓慢风化再生**：`config.resources.flintRegrowMs = 3 天/块`、上限 `flintRegrowCap = 6`、**首见锚定不追溯**（采空后从发现日起算，防离线积欠），随 `advanceResources` 主循环与重启补算自然推进。

### v0.5.2 · 2026-09-20 · 拖架运输（travois · 两级运力 · 按气温防腐）

- **新增 `server/transport.js`**：拖架（travois）**世界实体层**，独立持久化 `.data/world/travois.json`。可撂在原地、他人可拖走（公共工具 / 可被偷）、主人死亡不销毁。API：`craft / attach / detach / addLoad / takeAll / loadKg / loadSummary / syncPos / describe / nearby / haulSpeedFactor`。
- **`world.js`**：新增 `CRAFTS.travois`（石斧 + 木杆×2 + 皮绳×2 + 2.5h，含失败与品质档），`finishCraft` 支持 `spawns` 分支产出世界实体；六条新指令 **造拖架 / 上架[n] / 装架 / 卸架 / 松架 / 查看拖架**；`上架` = 就地从尸体割肉直接码到架上（省掉"先背一趟"）；移动时按拖曳状态传 `speedMul` 并加 `fatigueMul` 疲劳；抵达/行进中 `transport.syncPos` 让架子跟随；`player.travoisId` 纳入 `savePlayer` / restore；`finalizeDeath` 解挂并广播"架子上还撂着谁的东西"。
- **`config.js`**：新增 `transport` 块（`maxKg: 150` / `speedMul: 0.6` / `fatigueMul: 2.2` / `loadFromCarcass`）；`carry.maxKg` 由 100 校准为 **50**（真实施加于脊柱的负重极限），差额交给拖架；新增 `travoisPortions() / kgPerHaulerTrip() / haulSpeedMul(attached, loaded)`，`describe()` 一并打印。
- **`explore.js`**：`computeEndPoint(startX, startY, direction, durationMs, speedMul)` 增加可选速度倍率（**默认 1，向后兼容**）。
- **修复两个真 bug（本轮 `_verify` 抓出）**：
  - **转移洗白保质期**：`addFoodToBag` 一律 `storedAt: Date.now()` → **卸架 / 取窖会把肉"变新"**，反复存取 = 无限保鲜。改为 `addFoodToBag(player, kind, label, n, opts)` 可传 `storedAt`；`larder.withdraw` 回传 `storedAt`。
  - **随身食物不随气温腐坏**：`world.js` 7 处 `isFoodSpoiled` 调用**都没传 `tempC`** → 背包与拖架上一律按 10℃ 基准馊，v0.5.0 的温度模型只对尸体/粮仓生效。新增 `spoilOpts(player)`（洞内取 `larder.CAVE_TEMP_C`，露天取 `world.ambientHere`）贯穿全部调用点。
- **`death.js` 崩溃修复（v0.5.1 遗留，本轮发现）**：`woundEpitaph(name, life = {})` 的形参 `life` **遮蔽了模块级 `require('./life')`** → 任何自然死（饥荒 / 寿终）都 `TypeError` 崩主循环。
- **`life.js`**：`tickLife` 的 `opts.inShelter` **此前被静默忽略**（只有 `life.inShelter` 字段生效），导致洞内离线者睡眠照常衰减、被判"力竭"死于第 76 小时。改为参数权威。
- **平衡**：收完一头象的最低人数由 **5 人 → 2 人**（12h 冻透宽限内：5 人 9h35m → 3h52m；3 人 17h02m → 7h12m；2 人 25h33m → 10h49m）。但 2 人只有 8.2% 落坑率——**两把锁各管一段**。真实依据：travois 双杆 A 字 + 横档抗弯 + 肩索拖曳；人力雪橇实测 90–160 kg、16–24 km/天（≈2–3 km/h，对比空身 4 km/h）。
- **验证**：新增 `_verify_transport.js`（**75** 断言）；重写 `_verify_food_spoil.js` 加入**温度契约**与**转移不洗白**断言；`_verify_hunt_balance` / `_verify_carcass` 按新口径更新。全套 **21 个 `_verify` 全绿**，真实 `.data/world/players` **9 → 9 零污染**。
- **文档**：`docs/02-玩法设计/大型狩猎平衡与运营调控.md` → **五条轴** + §3 两级运力三张账 + §3.5 拖架现实依据 + §6 场景 E/F；`现代猎手过冬玩法.md` §5 状态表 + §7 拖架专章；`tools/simulate_winter_hunt.js` 第 7 步改为真驱动拖架（含 `carveOutMin()` 反事实推演）；`package.json` → **0.5.2**。

### v0.5.1 · 2026-09-20 · 大型狩猎平衡与运营调控（托管策略化 · 围猎人数曲线 · 资源浪费防护）

本阶段的主题是**大型狩猎**。要让它成立，必须先解决两件事：**① 托管不死让玩家可以逃避游戏**；**② 少数人侥幸得手 = 世界资源的纯浪费（等同运营作弊）**。

**新增 `server/config.js` = 唯一调控入口**（所有平衡量收在一处，改数字即可生效，**不重写代码**）：
- **围猎人数曲线** `partyFactor(n)`：`minParty=4 / fullParty=12 / minFactor=0.06 / smoothstep`。落点 `fauna.checkPitCollisions(herd, pits, partyN)` 的 `chance × partyFactor`；`partyN` 由 `world.huntPartyCount` 数"在场且在线、40px 内"的人。**省略 `partyN` 不缩放**（旧调用/旧测试行为不变）。
- **携带上限 100 kg**（`carry.maxKg` = 266 份）：`world.meatSpace` / `bagMeatKg` 按 kg 结算（肉干按 1/3 重计）；刺杀结算改为"**落尸 + 只带走能带的**"。
- **分割限速 4 秒/份**（`butcher.secPerPortion`）：`player.carveAt` + `config.carveBudget`，**多人并行各算各的**（人越多越快）；额度上限 `maxBankSec=3600` 防离线攒成天文数字；`carveAt` 已持久化。
- **冻透禁割**（`butcher.frozenBlocks` / `freezeGraceMs=12h`）：`carcass` 新增 `frozenSince/frozenHard`，冻透后**石器切不动**、剩余肉作废并广播 `carcass_frozen_waste`；`canCarve` 给出双档叙事。

**托管策略化（改 `AGENTS.md` 第 6 条铁律）**：`hosting.policy` 三档——**`sustain`（新默认）** / `protect`（旧"绝不致死"）/ `harsh`。
- `life.tickLife` 新增 `opts.policy`，**缺省 `'protect'`** 以保持向后兼容；只有 `protect` 才"离线免疫"。
- `world.tickLife` 主循环按 policy 推进；新增 `autoFeedOffline`（从最近粮仓取食，**取不到不兜底**）与 `autoDrinkOffline`（洞中/近水才喝）。
- 新增 `world.settleOfflineLife`：**重启补算必须分段**（30 分钟一结 + 途中代食），否则把 3 天当一次 tick、饥饿一路扣到 0 才轮到取食 → "仓里有粮人却饿死"；`loadAllPlayers` 与 `enterWorld` 兜底路径统一走它。
- **结果**：空仓离线 **43 小时**饿死；仓里有粮则活得下来（耗粮 **6 份/人·天**，与 `_verify_life` 实测一致）。**"狩猎 → 存粮 → 过冬"的因果链第一次闭合**（5 人一冬 5400 份 ≈ 0.75 头象）。

**顺带修掉三个真 bug**（都是本轮 `_verify` 抓出来的）：
- `death.js`：`woundEpitaph` 的形参名为 `life`，**遮蔽了模块级 `require('./life')`** → 任何自然死（饥荒/寿终）都会 `TypeError` 崩溃主循环 → 已改名 `lifeState`。
- `life.js`：`opts.inShelter` **一直被静默忽略**（只有 `life.inShelter` 字段生效），导致主循环/离线补算算出的庇护状态传进来不起作用 → 洞内离线者**睡眠照常衰减，最终被判"力竭"而死**（实测死于第 76 小时）→ 已让参数生效并写回字段。
- `_run_all.js`：污染自证路径查的是仓库根 `../../.data`（恒为 0，等于没查）→ 已改用 `_dataRoot.dataRoot()`。

**验证**：新增 `_verify_hunt_balance`(22) / `_verify_hosting_policy`(16)，`_verify_carcass` 扩到 27；**全套 20 个 `_verify` 全绿**，真实 `.data/world/players` **9 → 9 零污染**。
**文档**：新增 `docs/02-玩法设计/大型狩猎平衡与运营调控.md`（四问全答 + 一键调控预设）、`docs/03-场景与托管/线下狩猎游乐场指南.md`（涿州实景园建设与运营指南，含机制→环节对照表与安全合规清单）；`tools/simulate_winter_hunt.js` 增加"人数对照实验 / 分割搬运工时账 / 托管策略对照 / 一键调控"四段，重生成 `tools/winter_hunt_dialog.txt`。

### v0.5.0 · 2026-09-20 · 猎获之后（真实出肉 · 尸体实体 · 季节气温 · 冻窖与肉干）

把"杀完之后"这一整段从设计稿变成代码。此前**"把象杀死"有完整代码，"把象变成过冬的粮"几乎全空**——出肉只有 12 份（≈600 倍低估），且没有尸体、没有储藏、没有加工、腐坏与季节无关。本版补齐：

- **真实出肉（`carcass.js` 新模块）**：出肉量按体重折算——1 份 ≈ 0.375 kg，成年猛犸 6 t × 45–50% 可食 → **≈7200 份 / 2.7 t**（`fauna.estimateMeat` 同步由 12 改为 7200；鹿 ≈140 份）。杀死 / 老死 / 被别的猎食者放倒**都落尸**，尸体是地图上的实体：可**反复屠宰取肉**、随时间与气温变质、**招食腐兽**、肉烂尽后只剩骨架，可**拾荒**找到。
- **季节气温与温度相关腐坏（`life.js`）**：新增 `seasonOf` / `ambientTempC` / `spoilDurationMs`。气温 = 季节基准 + **按季节加权**的南北地理偏移（大陆性气候：北境冬酷寒而夏差别不大）——北境 冬≈**−24℃**、春≈**+1℃**、夏≈**+12℃**、秋≈**−2℃**。腐坏时长随气温缩放：**≤0℃ 即天然冷冻**（微生物近乎停止，鲜肉可存 60 天），零上按 **Q10≈4** 加速；上限 240 天。
- **公共粮仓与冻窖（`larder.js` 新模块）**：岩洞公共仓（恒温 ≈2℃）+ 冻窖（**追随环境气温**）。存取走**先进先出**，避免老粮烂在底下；按各自温度结算腐坏，坏粮全服广播。冻窖由 `construction.js` 新增工序 **CACHE_PIT `察地备窖 → 挖窖 → 衬层 → 覆土 → 验窖`** 挖成，完工**自动登记为储藏点**（它不是陷阱，不进 traps 层）。
- **熏制 / 风干（`CRAFTS.dried_meat`）**：**6 份鲜肉 → 2 份肉干**（脱水约 3:1），基准气温保质 **60 天**、冻窖里可存满保鲜上限——这是"秋季一头象吃到开春"的抓手（现实里旧石器人正是靠风干+熏制扛过解冻期）。走既有打制状态机，**真实 1:1 工时、可托管离线完工**。
- **新指令**：`查看尸体` / `屠宰`·`割肉 [份数]` / `拾荒` / `熏肉`·`风干` / `存窖` / `取窖` / `查看粮仓` / `吃肉干`（均双档叙事，入 `帮助` 指南）。`index.js` 主循环每轮推进尸体与粮仓衰败并广播（`carcass_rot` / `larder_rot`）。
- **验证**：新增 `_verify_carcass`（23 断言）、`_verify_larder`（20 断言）、`_verify_dried_meat`（13 断言）；**18 个 `_verify` 全绿**；真实 `.data/world/players` **9 → 9 零污染**。`_run_all.js` 修好污染自证路径（此前误查仓库根 `.data`，恒为 0）。
- **模拟**：`tools/simulate_winter_hunt.js` 重跑（假时钟 + 隔离沙箱），第 6–8 步改为**真驱动**新代码：落尸 → 查看尸体 → 割肉（皮囊满被拒）→ 熏肉腾位 → 再割 → 存窖 → 查看粮仓，全链路真实输出写入 `tools/winter_hunt_dialog.txt`；审计由 ✅12 / ⚠️2 / ❌9 变为 **✅20 / ⚠️2 / ❌2**（仍空：运输工具、营养缺乏）。
- **文档**：新增 `docs/02-玩法设计/现代猎手过冬玩法.md`（以"5 个现代人、思维纯现代、只是没有先进攻击工具"为前提补全玩法）、`docs/03-场景与托管/从侦查到过冬-代码审计.md`、重写 `docs/03-场景与托管/过冬指南.md`（真实生物学/考古数字基线）。


> 按时间倒序。

### v0.4.9 · 2026-09-20 · 象群年龄结构 + 承载量 + 猎杀切割（恶意猎杀对策）

把 v0.4.8 的"种群数"升级成**有承载量、有年龄结构**的种群，并回答"无天敌时多大 / 年龄怎么分布 / 猎杀如何切割 / 打光要几个玩家 / 要不要拦恶意猎杀"。设计依据见 `docs/02-玩法设计/象群生命周期.md` §7。

- **承载量 K**（`fauna.js`）：地图 ≈9.92 km² × ≈1.2 头/km² → **K≈12**；出生率随 `1−count/K` 线性衰减，**满载不出生**，跌破 K 繁殖回升（但不过 K）。无天敌时唯一自然死因是**老象寿终**（`ELDER_MORT`）。
- **年龄结构**：满员稳定分布 **幼2/少2/青2/成4/老2**（权重 2:2:2:4:2），可育（青年+成年）=6；按真实时长升档（幼→少 24 月…成→老 240 月）。
- **猎杀切割年龄**：`onHerdLoss` 按 **成年→青年→老象→少年→幼象** 抽人（先取肉多的壮年）→ 重猎先抽空**繁殖核心**；可育归零但仍有头数 → **年龄断层**（`structureBroken`，`status=dwindling`）——只剩老象与幼崽、出生归零、不可逆衰亡。失去成象后**幼崽失哺饿毙**。
- **恶意猎杀对策：不硬拦，自食其果**（四层反噬）：① 越猎越难（fleeing/迁徙）；② 结构断层不可逆；③ 灭绝后大块肉源断绝 → **在线**玩家易因粮不够被动减员（**离线托管者仍保命不死**，恶意者想享用猎物就得上线、同样受饥荒）；④ 灭绝全服广播（`world:notice`，"这一群象，从草场上消失了"），交由社群约束、不点名。
- **叙事（双档，无数字）**：目击"队尾拖着几头步履迟缓的老象""群里竟没有一头壮年的成象——只剩老象与幼崽"；踪迹"蹄印里再没有壮年象那碗口大的深坑"。
- 新增 `world:notice` 联动：`fauna.drainNotices()` → `index.js` 每轮广播（灭绝事件）。
- `_verify_herd_lifecycle.js` 重写为 22 条断言（承载力 / 稳定年龄分布 / 满载不出生 / 低密度回升 / 猎杀取用顺序 / 断层 / 灭绝广播 / 年龄持久化）；共 **15 个 `_verify` 全绿**；真实 `.data/world/players/` 保持 9 不变。

### v0.4.8 · 2026-09-20 · 象群生命周期起步（真实种群 · 季节生灭 · 狩猎压垮）

把"象群数量演化"从 v2 设想挪进现实——象群不再是永不增减的布景，而是有真实人口、会随真实时间长大衰老、会被狩猎压垮的活种群。设计依据见新增 `docs/02-玩法设计/象群生命周期.md`。

- **真实种群模型**（`fauna.js`）：猛犸 herd 新增 `count / young / status / lifeCheckedAt / stressedUntil / goneAt`；按 `LIFECYCLE_STEP_MS`（1 游戏月）推演，春（3–5 月）出生、冬（11–2 月）老象亡故，离线补算随重启自动发生。
- **狩猎压力 → 应激**：`ecology.getMood()` 为 fleeing/resisting，或最近猎杀后的 `stressedUntil` 窗口内 → 出生率骤降（0.12→0.04）、死亡率抬升（0.05→0.11）。
- **真实减员**：落坑巨兽被长矛了结（`attemptSpear`）或困死坑中（`tickTrapped`）→ `onHerdLoss(herdId, 1)` 减员；逃生/被救者不计减员。
- **灭绝**：`count` 跌破 0 → `status='gone'`、记录 `goneAt`；绝群后 `tick` 跳过其游荡/姿态，`describeNearby` 在踪迹层提示"兽道还在，象群不见了"。
- **双档叙事（无数字）**：新生崽（目击/闻声/踪迹三层）、种群衰减（踪迹层"蹄印比从前稀了"）、绝群（"兽道空荡"）——把玩家此前私有的兽道知识变成"这里曾经有象"的残迹。
- **顺手修一处真实技术债**：`addFoodToBag`（`world.js`）原按 `find` 首个同种类批次合并，若已馊批次排在前面，新采新鲜食物会误起碎片批次；改为优先并入"仍新鲜"的同种类批次（验证 `_verify_food_spoil.js` 新增合并次序断言）。
- 新增 `server/_verify/_verify_herd_lifecycle.js`（18 条断言：默认数/春生冬死/应激抑制/猎杀减员/灭绝阈值/重启持久化）；共 **15 个 `_verify` 全绿**；真实 `.data/world/players/` 保持 9 不变。

### v0.4.7 · 2026-09-19 · 兽道与饮水规律（世界真实路径 + 侦察确认 + 转弯处加成）

把规范阶段 0「兽道与饮水规律」做成**真实存在、且真的改变陷阱成败**的玩法——它是「象群反冲锋」（v0.4.6 姿态阶梯）之后，围猎侦察链的最后一块。

- **兽道成为世界真实路径**（`fauna.js`）：为每群猛犸按 `mapId` 确定性推算固定兽道 = 夜宿地 → 最近水源（北境泉/白山温泉），含 1~2 个确定性转弯点。按真实钟点驱动每日行程——**夜里在夜宿地歇脚，黎明沿兽道去水源，白天在水边饮水游荡，黄昏沿兽道回巢**（`applyCircuit`/`legPoints`/`advanceCircuit`）。救援、生态迁徙仍优先于兽道日程，互不打架。
- **`勘察兽道` 指令**（`world.js`，双档）：须在兽道痕迹 300m 内察看；每次观测记一个样本（同天同点不刷）。**跨至少两个昼夜、累计 ≥6 次**才确认——把真实转弯点点写进该角色**私有**经验地图（`player.beastTrail`：`confirmed/bends/trail/herdId`），scout 看坐标与走向、member 只给"拐弯在哪儿"的结论。确认前只能说"还看不全全貌"。
- **陷阱卡转弯处 → 落坑概率提升**（`fauna.checkPitCollisions` + `construction.finishBuilding`）：挖坑者已确认兽道、且坑位落在记录的转弯点 → `onTrailBend`（direct 0.85→0.92，glancing 0.3→0.6）；仅落在兽道上 → `onTrail`（0.88/0.4）。**知识门控**：没确认兽道的人，坑即便物理上在转弯处也不享受加成（加成只认 `onTrailBend` 标记，不认几何）。
- **生态贴合**：转弯处巨兽收不住脚、最易失足落坑——正是规范"陷阱必须卡在必经兽道转弯处"的玩法化依据；兽道真实行走也意味着陷阱只有挖在兽道上才真会被踩中（非确认者凭运气乱挖很难踩中）。
- 新增 `server/_verify/_verify_beast_trail.js`（13 条断言：兽道存在/确定性/黎明走向水源/转弯处加成/擦边加成/知识门控/匹配）；共 **14 个 `_verify` 全绿**；真实 `.data/world/players/` 保持 9 不变。
- 设计依据见新增 `docs/02-玩法设计/兽道与饮水规律.md`。

### v0.4.6 · 2026-09-20 · 象群对人的姿态阶梯（佯攻 / 真冲）+ 应对象群

先立"象群怎么看你"这个底座——它是「象群反冲锋」与「兽道与饮水规律」的**公共前提**。
设计依据见新增 `docs/02-玩法设计/象群对人的反应-情绪阶梯.md`（含 15 条可回溯的行为学事实），
行为学条目经联网核实（SANParks / Kruger 官方象行为页、Poole 等人的象类行为研究）。

- **姿态阶梯（态度层，与行为层 `mode` 正交）**：`unaware 未觉 → noticing 察觉 → assessing 打量 → warning 警告（佯攻）→ charging 真冲`，
  外加 `retreating 避让`。升级需"人在近处滞留"够久，生态情绪越高升得越快；人离开后每 3 分钟降一级（**会习惯化**）。
- **单人不会被真冲**（核心更正）：象的首选策略是**避让而非冲突**。一个人 + 下风 + 不动，最多停在 `noticing`/`assessing`，久了退回未觉。
- **风向决定被发现距离**（嗅觉主导，视力只数十米）：下风 20px（≈100m）/ 侧风 34px / 上风 48px（≈240m）；
  人数叠加（每多一人 ×1.85，上限 `sound` 量级）——**人越多越早被发现**，也越容易触发 `retreating` 而非真冲。
- **真冲只由六条可读红线触发，不做随机数**：① 靠近幼象（≈60m 身位，非目击距离）② 挡住去路（含去水源）③ 无视佯攻继续进逼
  ④ 刚被滚石/呐喊刺激过而人还在近处 ⑤ 坑边有亲属被困 ⑥ 生态已进入反抗/逃逸。每次真冲都带得出由头（`chargeWhy`）。
- **佯攻与真攻的信号相反**（按真实行为学写进双档文案）：佯攻＝**张耳 + 吼叫 + 冲到跟前停住**；真攻＝**沉默 + 耳贴脑后 + 鼻内卷**。
- **应对象群**：新指令 `退开 / 站住 / 快跑`，后果依民族志——**转身逃跑＝屈服信号，会招来穷追**（伤害最高、象群转入真冲）；
  站定大吼宣告不怕可逼退佯攻（65%/35% 两可）；侧身缓退最稳（85% 无伤）。这是把"被追就跑"的玩家本能变成**有依据的错选项**。
- **侦察即可读姿态**：`潜行` 与 `瞭望` 会附带象群姿态观测与**风向提示**（"你在上风，气味正被送过去"/"你在下风，它闻不到你"），
  scout 看得细、member 只给直白判断。`感知风向` 由此从氛围文案变成真机制输入。
- 新增 `server/_verify/_verify_herd_posture.js`（18 条断言）；共 13 个 `_verify` 全绿；真实 `.data/world/players/` 保持 9 不变。
- 修 bug 三处（均由验证脚本暴露）：① `noticeRange` 错取"所有人里最大的察觉距离"导致单人判断失效，改为**逐人**判定（`noticeRangeFor`）；
  ② 风向点积符号在多处相反，统一为"人相对象群的方向 · 风的去向"；③ `describePosture` 传姿态字符串时会写坏兽群状态。

### v0.4.5 · 2026-09-20 · 围猎协作可见性 + 分工轮换

承接 v0.4.4 的核查结论——围猎主链路（驱赶 / 落坑 / 围困 / 刺杀）早已在跑，真正缺的是「别人在干什么看不见」。本次补上：

- **分工（自报活计）**：新指令 `分工 滚石组 / 警戒组 / 刺击组 / 休息 / 退出`（别名 `领活`），落在 `player.huntRole` 并持久化。分工是**当众宣布的社会信息**（不是私有探索知识），全族可查。
  - 效果克制，均不暴露数值：滚石组放石强度 1.0 → 1.15；警戒组在 `查看陷坑` 时额外察觉 50px 内的象群并报方位；刺击组补矛成色等效抬一档（粗→良→精）；歇着的人每 5 分钟攒回一点力气（`world.tickHuntRest()`，由 `index.js` 的 5 秒循环调用 + 内部节流）。
- **协作可见性**：
  - `队伍`（别名 `分工情况` / `看队伍`）：列出**在场族人与其分工**，按滚石组 → 警戒组 → 刺击组 → 歇着排序，末尾给现场人数与不在场人数。
  - **呐喊改为全族广播**（`worldNotice.type:'shout'`）：给大致方位（「东边有人在赶兽群」），**不带名字、不带强度数字**，遵守无数值化。此前仅滚石与落坑有广播，呐喊只有自己看得见。
  - `roster` 增加 `huntRole` 字段，分工变更时触发一次 `world:roster` 广播（供前端后续展示）。
- **一处更正**：v0.4.4 条目里「呐喊与落坑只对发起者可见」——**落坑其实早就在广播**（`index.js` 收 `pitEvents` 后 `io.emit('world:notice')`），记错了；本次只补了呐喊。
- 新增 `server/_verify/_verify_hunt_roles.js`（12 条断言：分工四组 + 退出 + 报错 + 空查询 + 队伍可见 + 呐喊广播含方位且无数字 + 休息攒力气与节流）。
- 验证：12 个 `_verify` 全绿；`world.js` / `index.js` `node --check` 通过；真实 `.data/world/players/` 跑完全套保持 9 不变。

### v0.4.4 · 2026-09-20 · 清理技术债：食物连坐 / 兽群离线惊逃 / 验证数据隔离

- **修复食物腐坏「连坐」**：`addFoodToBag` 原先把新采食物并入同种类已有条目、沿用旧 `storedAt`，导致刚采的鲜果并入已馊批次后**被误判发馊**。改为仅当同种类**且仍新鲜**时才合并计数；已馊批次保持独立、新采另起一批，各自保留新鲜度。
  - `world.js` 新增 `addFoodToBag` 导出；`_verify_food_spoil.js` 补 3 条断言（新采另起一批 / 新批判定新鲜 / 旧批仍判馊）。
- **修复兽群被离线坐标惊逃**：`index.js` 原把 `[...world.state.players.values()]`（含离线托管角色）传给 `fauna.tick`，离线角色的落点坐标会**凭空吓跑鹿群**。改为只传在线角色（`p.online`），并在 `fauna.tick` 内跳过 `online===false` 的坐标；缺省 `online` 字段仍按在场处理（向后兼容）。
  - 新增 `_verify_fauna.js`：离线不惊逃 / 在线惊逃 / 缺省字段按在场，3 条断言。
- **落地 `MUD_DATA_DIR` 验证隔离（AGENTS.md §3.3 历史债务）**：新增 `server/_dataRoot.js` 统一解析数据根（默认 `server/.data`，可用 `MUD_DATA_DIR` 覆盖）；7 处模块路径常量（world / fauna / ecology / identities / traps / chronicle / index）改走 `dataRoot()`，**默认行为完全不变**。
  - `server/_verify/` 全部 11 个脚本改为运行前指向临时沙箱、退出即删，**不再污染真实 `.data`**（此前部分脚本直接 `rmSync` 真实 `.data`、或新建测试角色不回收）。实测跑完全套，真实 `.data/world/players/` 文件数保持 9 不变。
- **文档滞后更正（核查发现，非新功能）**：README 原写"完整多人围猎（驱赶/围困）仍属 v2，仅预留接口"——**与实际代码不符**。核查确认：呐喊驱赶（含多人叠加强度）、投放滚石驱赶、`fauna.triggerStampede` 惊逃与逼退、`checkPitCollisions` 落坑判定、`tickTrapped` 围困三阶段与象群救援、`spearKillCmd` 刺杀收尾**均已落地**。本次把状态表拆为 5 条实况行，并在 §十二 把真正缺的三块（协作可见性 / 分工轮换 / 象群反冲锋）单列为 v2。（其中「落坑只对发起者可见」一句记错——落坑早就在广播，见 v0.4.5 更正。）
- 验证：11 个 `_verify` 全绿；13 个改动文件 `node --check` 通过。

### v0.4.3 · 2026-09-19 · 日志下载改为 HTML 弹窗（纯 txt 直下，不打包 zip）

- **日志下载 UX 改造（弃用微信/邮件推送，改为前端弹窗）**：按用户要求——很多手机用户无法打开 zip，**不做微信/邮件推送**，改为客户端顶部「下载记录」按钮弹出对话框。
  - `client/index.html`：玩家栏原两处裸 `<a download>` 链接替换为单一「下载记录」按钮 + 复用登录遮罩样式的弹窗（`#log-overlay` / `.log-modal`）。
  - `client/app.js`：新增 `logBtn/logOverlay/logClose/logOnline/logOffline` 引用与 `openLogModal/closeLogModal`；点遮罩 / 关闭 / Esc 均可关窗；下载后延迟 300ms 自动关窗。
  - `client/style.css`：`.log-modal` 限宽 400px（max 92vw），`.dl-link` 沿用 `--color-accent` 绿按钮，「无需解压」文案明示。
- **后端无需改动**：`/api/logs/:pid/:channel.txt` 早已返回纯文本（`Content-Disposition: attachment` + `text/plain; charset=utf-8`），全项目**无任何 zip 依赖 / 逻辑**，手机可直接打开。
- 同步把 README「待开发」「v2 待排期」中的「邮件微信推送日志」移除（已被 HTML 弹窗取代）。
- 验证：`node --check client/app.js` 通过；新增 5 个元素 id 在 HTML / JS 两端一致。

### v0.4.2 · 2026-09-19 · 食物腐败计时 + 石矛制作（文档与机制补全）

- **背包食物腐败计时（新增机制）**：`life.js` 新增 `FOOD_SPOIL_MS` 与 `isFoodSpoiled(kind, storedAt, now)`。背包食物按"类别 + 收储时长"判定腐坏——野果约 10h 易烂、烤鱼约 6h 最易腐、兽肉/小兽约 24h 耐放；`storedAt` 由 `addFoodToBag` 在收储时打戳。
  - `world.js` 的 `viewInventory` 双档标注"发馊"（scout 列"×N（发馊）"，member 给"已经发馊变味，别吃"提示）；`eatFromBag` 新增腐坏分支——吃下腐坏物**致病 + 扣健康**，且不补饥，并让 `any` 优先挑未腐坏的吃。`twistRope` 取皮筋不受腐坏影响（用 hide 而非吃）。
  - 原始人无计时设备 → 腐坏只按"东西坏没坏"推进叙事，不暴露数值；暖区更快的细微差异暂未逐件建模。
- **石矛制作（核查后确认代码早已落地，本次仅补文档）**：`CRAFTS.stone_spear` 配置、`制作石矛/打石矛/打制石矛` 指令、`spearObs/spearPlain` 成色双档描述、战斗引用（`2814` 行）此前均已实现——属 README"待开发"登记滞后，非缺失功能。本次从"待开发 / v2 待排期"移除，并补入状态表与背包小节。
- **新增验证 `server/_verify/_verify_food_spoil.js` 与 `_verify_stone_spear.js`**：前者假时钟复现"收储超时→发馊、进食致病、行囊标注"；后者走通 `制作石矛` 全链路（需石斧 + 燧石/木柄/皮绳 → 托管 4.5h → 完工入背包）。FOOD SPOIL / STONE SPEAR VERIFY: ALL OK ✅。
- 同步把 README「待开发」「v2 待排期」中的"食物腐败计时 / 石矛制作"移除（均已落地）。

### v0.4.1 · 2026-09-19 · 施工与打制进度跨重启持久化（钉死时间语义）

- **施工 / 打制进度跨重启持久化（补全）**：`player.building`（陷坑/落石/滚石）与 `player.craft`（石斧/石矛）本就在 `savePlayer` 落盘、并随每分钟 `flushOnlinePlayers` 全量存档；本次补上**载入时的停机冻结**——`world.js` 新增 `freezeWorkDuringOffline()`，在 `enterWorld`（存档兜底回归）与 `loadAllPlayers`（启动加载）两条路径，把 `stageStartedAt` / `startedAt` 顺延"离线时长"。效果：真实停机期间进度冻结，回归后从离开处续作——**既不白送、也不丢失**（此前因 `stageStartedAt` 是绝对墙钟，重启后 `elapsed` 会把停机时长算进去，等于坑自己挖完/石斧自己打完）。
- **新增验证 `server/_verify/_verify_persistence.js`**：假时钟复现"已施工 25min + 停机 10min"重启场景，断言① building/craft 落盘存活 ② 起始时间戳顺延停机时长 ③ 续作精确停在 stage2（不被停机白送一整道工序）。PERSISTENCE VERIFY: ALL OK ✅。
- 同步把 README「待开发」中的"施工与打制进度跨重启持久化"移除（已落地）。

### v0.4.0 · 2026-09-16 ~ 09-19 · 侦查 / 跟踪 / 背包石斧 / 陷阱施工 / 死亡与身份 / 教程

> 本阶段由另一 AI 主体开发（09-16~18），09-19 做收口：补文档、修启动崩溃、`.data` 卫生整治、首个多日检查点提交。

- **侦查系统（6 指令·双档）**：踏勘 / 观察兽迹 / 探查水源[方向] / 感知风向 / 潜行 / 瞭望 全部接 `world.js` 路由；`member` 给直接结论，`scout` 只给原始观测（坐标/蹄印/土层/风向/遮蔽半径），结论自判。统一体力门槛 `fatigue>85` 拒绝。
- **长期象群跟踪**（`tracking.js`）：1:1 真实时间四阶段（约 4.2h），启动校验饱腹、空腹强制中断；完成把夜栖地写进该角色私有地图。
- **日志系统**：拆为 online（在线操作）/ offline（离线托管）两份当日 txt；`/api/logs/:玩家/:online|offline.txt` 可下载。
- **世界地图与资源生态**：河床卵石滩（不扣存量）、山体燧石矿脉（缓慢再生）、程序化补点（连续河 25 段、沿河卵石/鱼汛、缓坡黏地、象群水洼/草甸、矮灌/野果）；scout 勘探面板可提取 500m 内原始信息。
- **背包与武器**：最小背包 `player.inventory`；打制石斧（2 卵石 + 3 燧石，约 3 真实小时托管，32% 崩刃，粗/良/精三档）。
- **陷阱与施工状态机**（`construction.js` / `construction_deadfall.js` / `traps.js` / `trap_trigger.js`）：手动选址备料 + `托管 建陷阱` 续作（禁止一键建造）；猛犸陷坑（含塌壁失败分支）、落石陷阱（含误触发分支）；坑作为**世界共享物理事实**落盘 `traps.json`，**离线 owner 的坑照常被象群踩中**；含 wounded/captured 捕获态。
- **一人一活身份层**（`identities.js`）：localStorage token 认领身份、`livingCharacterId` 一时一活；活着不能新建，死后可重建且**不继承旧 marks**；`identity:claim` / `identity:cleared` 事件。
- **非即时濒死窗口 + 逝者名录**（`death.js`）：`health` 见底不立死，按真实时间恶化（失血/感染/饥渴同走一道窗口），窗口内可救、耗尽才长眠；碑文永久可查。**离线保命托管仍不致死，窗口只对在线被 neglect 的人收**。
- **新手教程**（`tutorial.js`）。
- **🐛 修复启动崩溃**：`world.js` 的 `ensureSeedPlayer()` 引用了作用域外的 `saved`（`tutorial: saved.tutorial`），**在 `.data` 为空的全新启动路径上必崩** `ReferenceError`（此前被"总有存档"掩盖）。改为 `tutorial: null`。
- **🧹 数据卫生**：清理 `server/.data/`（137 个文件 / 126 个测试角色存档 + 陈旧 `rooms`/`hunt-logs`）；`_playthrough.js` 与产物归入 `tools/`；`_tmp_construction_test.js` / `_tmp_trap_trigger_test.js` 提升为 `server/_verify/_verify_construction.js` / `_verify_trap_trigger.js`；`.gitignore` 补 `.trae-html-share-packages/`、`.workbuddy/`、`_tmp_*`。
- **📄 新增协作约束 `AGENTS.md`**：全部 AI 必读——铁律、目录约定、**临时文件与数据卫生**（测试脚本必须自清 + 模板）、验证脚本规范、收工自检清单。
- **验证**：`server/_verify/` 共 7 个脚本（life / world / scout / construction / trap_trigger / trap_visibility / death_identity）全部通过。

### v0.3.1 · 2026-09-16 · 生命刷新节律 + 食物规则 + 死代码清理

- **刷新节律改为「1 小时周期 + 操作即时刷新」**：生存状态默认每 1 小时（`LIFE_CYCLE_MS`）推进一次（原始人无有效计时设备）；玩家一旦有相关操作（进食/饮水/移动/搜索/捕鱼），立即追加一次即时刷新（`life.refresh()`），把状态对齐到"现在"。服务端周期推进改用**补算语义**（`now - lastTick`），与动作刷新共用时间轴、不重复计时。`index.js` 的生命 tick 由每分钟拆出为**每小时**独立定时器。
- **新增数据驱动食物规则表 `FOODS`**：浆果（可食/多汁解渴/偶发有毒）、毒果（扣健康+致病）、鸟蛋（蛋白质 → 高饱腹惯性 2.4，更耐饿）、鱼/雪兔/肥獾/兽肉（蛋白质/肉类 → 高饱腹）、泉水。新增 `satiety`（饱腹惯性）字段，高蛋白食物让饥饿衰减更慢、随后缓慢回落。
- `harvest`/`drink`/`fishAt`/`searchBush`/`caretakerEat`/`caretakerDrink` 全部改走 `applyFood`；即时移动、托管赶路亦触发 `refresh()`。饮水由"瞬满"改为按食物表 +50。
- **死代码物理删除**：`server/game.js`、`server/hunt.js`、`server/persist.js`（早期房间架构残留）已删除；确认 `world.js`/`chronicle.js`/`ecology.js` 仍正常加载。
- 验证扩充：`_verify/life.js` 26 项断言（新增 1 小时周期 / 浆果解渴 / 鸟蛋耐饿 / 毒果扣血 / 即时刷新）；`_verify/world.js` 增"饮水链路"集成断言。

### v0.3.0 · 2026-09-16 · 生老病死 + 洞穴生命锚点

- **24 小时仿真生命体系（生老病死全模型）落地**：`life.js` 升级为 v2，新增年龄（1:1 真实时间，青年/壮年/老年/寿终，80 年上限）、睡眠、健康、病痛、死亡终态字段；`tickLife` 推进全生命周期，死亡由 `health<=0` 或 `ageMs>=MAX_LIFE_MS` 触发，遗骸由 `observe` 呈现。
- **托管保命 / neglect 致死**：离线角色走 `hosted` 保命兜底（饥渴≥50、睡眠健康回满，绝不致死）；仅在线且被 neglect 的角色会真死，契合"正常不死、长期弃养或寿终才亡"基线。
- **洞穴即生命锚点 + 地图/规则解耦**：`map.json` 洞穴元素仅声明环境客观参数 `shelter / no_wind / constant_temp / has_hearth` → `state.shelter.env`；`world.tickLife` 读 `env` 与 `inShelter` 决定庇护规则。**地图不写角色生命逻辑**。
- **种子「燧」定为 28 岁壮年探索者**（`seed.js` 的 `startAgeYears`），新角色随机起始年龄（青年 15% / 壮年 70% / 老年 15%）。
- **服务端/客户端打通**：`world.js` 新增 `tickLife(dtMs)` 每 60 秒对全体角色推进并收集新死亡；`index.js` 广播 `life:death`；前端 `life-status` 面板新增阶段/睡眠/健康，`app.js` 监听死亡并禁用指令。
- **可复现验证**：`server/_verify/life.js`（单元，14 项全绿）、`server/_verify/world.js`（集成冒烟，洞穴 env / 起始年龄 / 托管保命 / 死亡跳过全过）。

### v0.2.0 · 2026-09-16 · 共享世界重构版（本 README 重写）

- **架构重定向**：确认本作为古早文字 MUD，**单一共享世界、无房间**；房间概念为早期误解。
- `world.js` 成为全局世界主脑（地图 / 资源 / 玩家 / 文字指令 / 托管任务 / 经验地图 / 洞狼）。
- 新增 `caretaker.js`（离线角色托管）、`fauna.js`（共享兽群）、`ecology.js`（生态情绪）、`explore.js`（文字探索底层）、`seed.js`（固定角色「燧」）。
- 通信改为纯文字 Socket 指令；HTTP 仅留 `/health` / `/api/chronicle` / `/api/chronicle/:id` / `/api/ecology` / `/api/seed` / `/chronicle`。
- 持久化迁移至 `.data/world/`（角色 / 资源 / 兽群 / 生态），跨会话恢复。
- **修复 bug**：`world.js` 即时移动误将 `5*60*1000`（毫秒）当作疲劳量传入 `addFatigue`，导致每次移动疲劳瞬间拉满 100；改为按疲劳量 `+3.0`（约 0.6/分钟，与 caretaker 一致）。
- `package.json` 版本统一为 `0.2.0`。
- `game.js` / `hunt.js` / `persist.js` 标记为废弃（房间架构残留）。

### v0.1 – v0.6 · 房间架构时代（已归档，不作为当前开发依据）

早期曾以"多人独立房间 + Canvas 实时位置 + 围猎对局状态机"为路线（v0.1 初始化 → v0.6 离线简报 + 邮箱系统），相关实现位于已废弃的 `game.js` / `hunt.js` / `persist.js`。该路线因对 MUD 形态的理解偏差被抛弃，代码保留仅作追溯。

---

