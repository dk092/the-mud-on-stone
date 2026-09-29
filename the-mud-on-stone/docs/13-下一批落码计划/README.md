# 下一批落码计划 · docs/13

> **版本**：2026-09-24 · 继 `docs/12`（G1–G3 全部完成）之后的第三批落码计划
> **来源**：本轮"检查新提交文档 → 依据文档制定代码计划"。新提交/依据文档中的**明确待落码标注**：
> - `docs/03-场景与托管/从侦查到过冬-代码审计.md` §五：P0（出肉量级校准 / 公共储藏点+冬季防腐）+ P1（冻窖 / 尸体实体）——**最小可玩组合 = P0 全部 + P1 冻窖**，打通"一次围猎过一冬"；
> - `docs/09-世界地图军事级地形/README.md` §二：**四个军事级图层**（elevationLayer / riverLayer / vegetationLayer / habitatLayer）"未来落码按此建"；
> - `docs/00-服务器史诗/每日任务板-2026-09-22.md`：S5–S6 狩猎侧托管补齐（**未开工**）。
> **纪律**：沿用前两批——**改规则先改文档再改代码**；每功能一提交、每功能带 `_verify/`；铁律 1（不弹数字）适用于所有玩家可见文案；世界态数据进 flush/快照，只增不改兼容；方案 A 彻底无归属。

---

## 一、功能映射表

| 编号 | 功能 | 依据文档 | 落点 | 优先级 | 验收标准 |
|---|---|---|---|---|---|
| H1 | **出肉量级校准**：`estimateMeat` 固定 12 份 → 按体重/热量折算，给"份"定义重量 | `docs/03` §五 P0（断链 1）；`过冬指南`（一头象远超 5 人一冬约 270 万 kcal） | `server/faunaSpear.js` | P0 | 猛犸出肉数千份级、鹿数百份级；"一份"有明确克重/热量口径；玩家可见文案无数字（只给"够吃一个冬天"级叙事）；旧取肉行为兼容 |
| H2 | **尸体实体 + 取肉**：杀死/老死/落坑困死留下 `carcass`，可反复取肉、会变质、会招食腐兽 | `docs/03` §五 P1（断链 2）+ §四（捡食机制） | `server/fauna.js`（生命周期）+ `server/traps.js`（落坑）+ 新 `server/carcass.js` | P0 | carcass 是世界坐标实体（无归属，方案 A）；变质计时接季节/温度（冬季近乎不腐）；hyena/wolf 会循 carcass 靠近（食腐事件）；反复取肉后耗尽消失 |
| H3 | **公共储藏点 + 冬季低温防腐**：岩洞大容量储粮；腐坏计时接季节/温度 | `docs/03` §五 P0（断链 2/3） | `server/world.js`（shelters 加 storage 容量）+ `server/carcass.js`（腐坏共用） | P0 | 洞壁/火塘壁增强工事（G1）可挂储粮；储粮腐坏速率随季节/温度变化；冬季近乎不腐；"安全过冬"与狩猎储备建立因果 |
| H4 | **冻窖 / 风干熏制工序**：把"储藏"做成可施工工序（复用 construction.js 状态机） | `docs/03` §五 P1；`docs/06`（smoke_trench/smoke_hut/cache_pit 卡已有） | `server/construction.js` + `server/detailCards.js` | P1 | 熏房（smoke_hut）可风干储肉（延长保质）；冬季挖冻窖（cache_pit 施工化）储肉近零腐坏；施工走现有状态机（材料+时长+失败分支） |
| H5 | **军事级图层（docs/09 四个图层）**：elevationLayer 数值海拔（带内调制）+ riverLayer + vegetationLayer + habitatLayer + coordHint 接线 | `docs/09/README.md` §二/§三；`docs/09/01` §三；`docs/09/02` §三 | **已完成**：新 `server/layers.js`（无环真值层）+ `siteRules.slopeAt→layers.slopeOf`（解环）+ `world.js` scoutWater 坡度真值化（去 detRand）+ 调试工具 `tools/map_inspect.js` | P1 | **已完成**：9 建设值锚点核对 ±12m；坡度场（带内宏观+地貌锚点+微地形）陡坎带/山麓 ≥15°（boulder 可设）；`_verify_h5_layers.js` 26 项；全套 89 verify 零失败；冒烟金样 marks=11 不变 |
| H6 | **拾荒捡食 + 季节化体温/代谢**：自然死亡猛犸尸体入口（5 人小队真实主玩法）；冬天更冷、更耗、肉更耐放 | `docs/03` §五 P2（断链 3/四） | `server/fauna.js`（自然死亡留 carcass）+ `server/life.js`（季节代谢） | P2 | 绝群/老死个体留 carcass（H2 已建，此步开放自然死亡入口）；冬季体温/代谢更耗（保暖需求真实化）；不影响 H1–H5 验收 |
| H7 | **狩猎侧托管补齐（S5/S6）**：`repair:trap` 托管成链 / `haul:stone_ball` 新建 / `butcher:allocate` 比例数值化 | `docs/00-服务器史诗/每日任务板-2026-09-22.md` §S5–S6 | `server/commands/repair.js` / `haul.js` / `butcher.js`（若在） | P2 | 托管动作成链可执行；butcher 分配与 H1 出肉口径一致；与 H2 carcass 取肉打通 |
| H8 | **落石/石矛物理对应（积分计算）**：滚石坡面能量积分（v²=2as → 动能/动量 → 惊扰强度由物理量决定）+ 石矛抛体弹道（解析 + 数值积分 → 射程/命中/伤害/穿透）；掷矛新指令 | 用户本轮任务（H5 坡度真值层为上游输入） | 新 `server/physics.js`（纯函数无环）+ `construction.releaseBoulder` + `worldCraftQuery` 惊扰强度 + 新 `world.throwSpearCmd` + `commands/hunt.js` 掷矛注册 | P1 | 能量守恒复算（E=mgh≈½mv²）；解析解 ≈ 数值积分（±2%）；惊扰强度 0.3–1.2 由动能映射；投掷穿透率（鹿可放倒/猛犸只添伤）；铁律 1 文案零裸数 |
| H9 | **物理机制完善 + 教学提纲**：声学球面扩散（惊扰 1/r² 衰减）、滚石撞击伤害（动能分摊）、掷矛带风（世界风向）+ 飞行时间叙事、物理/微积分教学提纲文档 | 用户本轮任务（在 H5/H8 基础上） | `server/physics.js`（soundAttenuation/personHitDamage/flightTimeWord/风场）+ `fauna.triggerStampede`（物理衰减）+ `construction.releaseBoulder`（撞击伤害）+ `world.throwSpearCmd`（带风+飞行时间）+ 新文档《物理与微积分机制提纲-教学参考》 | P1 | 声学单调衰减且远场 ≈ 1/d²；撞击扣血+叙事无数字；顺风射程>无风；全套 90 verify 零失败 |
| H10 | **离散度查表系统（管理工具）**：物理/状态机计算按离散参数网格预计算成查表——玩家指令参数落表内（近似值）→ 直接查表给预估值（免实时积分，不占 CPU）；表外（新系统/新工具/超范围）→ 实时算一次并补进缓存，后续同格点直接命中；附完整管理工具（表统计/命中率/表外 miss 审计） | 用户本轮任务（“把基础的数值和状态机对应在离散度上，做完整管理系统的管理工具”） | 新 `server/lut.js`（register/build/lookup/report/missDetail/save/load/init）+ 新 `server/lutTables.js`（4 表注册：boulder_roll/spear_throw/scare_atten/terrain_slope）+ 接线 `construction.releaseBoulder`/`world.throwSpearCmd`/`fauna.triggerStampede` + 新 `tools/lut_inspect.js` 管理工具 | P1 | 查表命中=同格点实时计算（一致性）；离散化误差 <2%（ke）；表外参数 live 一次 + extras 二次命中；命中/未命中统计 + miss 明细落盘；全套 91 verify 零失败；金样 marks=11 不变 |
| W1 | **知识中心（工作室）后端只读接口**：登录后额外知识界面的数据聚合 + REST 路由——公开参考书（physics 物理教学提纲 / species 族群图鉴 / materials 材料图鉴 / landmarks 地标 / tutorial 已授技能）+ 玩家私有（skills 私有技能库 F7 / discovery 探索进度），token 门禁仿 notebookGate（peekIdentity 无副作用） | 用户本轮指令（“先做接口，放任务计划到 README”） | **已完成**：新 `server/workshop.js`（数据聚合层，无副作用）+ `server/index.js` 注册 `/api/workshop/*` 四路由 + 新 `server/_verify/_verify_workshop_api.js` | — | **已完成**：110 项验证（结构/物种清单/材料去重/米坐标换算/私有数据透传/栖息带边界）；digit_leak 零裸数通过 |
| W2 | **知识中心前端页面（工作室 workshop.html）**：独立页面，登录后从游戏主页进入（类 chronicle.html）；5 模块展示/查询（物理教学提纲 / 族群图鉴 / 地图地标 / 私有技能库 / 研究报告记事——族群图鉴与地图地标**拆分两块**，用户已拍板）；只读 REST 拉 W1 接口；视觉=**现代赛博朋克 × 古代石器文化融合**（用户已拍板） | 用户已拍板：①独立页面 ②先加模块、未来再加 ③先展示/查询、后期再考虑新研究 ④族群/地图拆分 ⑤赛博朋克×石器融合风 ⑥**等 M1/M2 完成后一起做** | `client/workshop.html` + `client/workshop.js` + `server/index.js` 静态挂载（`app.get('/workshop')`） | P1 | 双开可用（见 §十一）；各模块各自拉通 W1 接口并叙事化渲染（铁律 1 文案零裸数）；token 私有模块鉴权错误提示；与游戏页并存互不顶替 |
| W3 | **工作室发起研究（后期）**：在工作室里发起新知识/新技能研究（自然语言→私有配方，接 F7 `researchCmd`） | 用户已拍板：后期再考虑 | 复用 W1 私有模块 + `world.researchCmd` | 后期 | 研究中止于展示/查询（W2），研究入口不先做 |

---

## 二、阶段序与提交规划

阶段序：**H1 → H2 → H3 →（H4∥H5 并行）→ H6 → H7**；每阶段一提交、每功能带 `_verify/`。

| 阶段 | 功能 | 提交策略 | 验证 |
|---|---|---|---|
| K（P0） | H1 出肉量级校准 | 一提交；只动 `faunaSpear.js` estimateMeat + 口径文档 | 新增 `_verify_h1_meat_scale.js` |
| L（P0） | H2 尸体实体 + 取肉 | 一提交；新增 `server/carcass.js` + fauna 生命周期留尸 + traps 落坑留尸 | 新增 `_verify_h2_carcass.js` |
| M（P0） | H3 公共储藏 + 冬季防腐 | 一提交；shelters 储粮 + 腐坏计时（与 carcass 共用季节/温度） | 新增 `_verify_h3_storage.js` |
| N（P1） | H4 冻窖 / 熏制工序 | 一提交；construction.js 新工序 + detailCards 卡 | 新增 `_verify_h4_preserve.js` |
| O（P1） | H5 军事级图层 | 一提交；新 `server/layers.js` + siteRules/worldScout 接线 | 新增 `_verify_h5_layers.js` |
| P（P2） | H6 拾荒 + 季节代谢 | 一提交 | 新增 `_verify_h6_scavenge.js` |
| Q（P2） | H7 托管补齐 | 一提交 | 并入托管冒烟 |
| R（P1） | H8 落石/石矛物理（本轮） | 一提交；新 `server/physics.js` + releaseBoulder/worldCraftQuery 接线 + 掷矛指令 | 新增 `_verify_h8_physics.js`（45 项） |
| S（P1） | H9 物理机制完善（本轮） | 一提交；physics 扩展（声学/撞击/风）+ fauna/construction/world 接线 + 教学提纲文档 | `_verify_h8_physics.js` 扩至 63 项 |
| T（P1） | H10 离散度查表系统（本轮） | 一提交；新 `server/lut.js` + `lutTables.js`（4 表）+ 三处接线（releaseBoulder/throwSpearCmd/triggerStampede）+ 管理工具 `tools/lut_inspect.js` | 新增 `_verify_h10_lut.js`（28 项） |
| U | W1 知识中心后端接口（本轮） | 一提交；新 `server/workshop.js` + index.js REST 路由 + `_verify_workshop_api.js` | 新增 `_verify_workshop_api.js`（110 项） |
| V（P1） | W2 知识中心前端页面 | 一提交；新 `client/workshop.html` + workshop.js + 静态挂载 + 4 模块渲染 | 新增 `_verify_workshop_ui.js`（双开可用/叙事化/鉴权） |
| W（后期） | W3 工作室发起研究 | 复用 F7 `researchCmd` | 并入 F7 验证 |

> H1 是 H2 的前置（取肉先有量级）；H2/H3 共用腐坏计时模块（季节/温度），建议同一提交周期内相邻落地。

---

## 三、H1 详细口径（出肉量级校准）

### 3.1 现状与缺口（已核实代码）

- `server/faunaSpear.js` `estimateMeat(victim, target)` 目前固定约 12 份量级——与"一头象养 5 人一冬"的现实热量不匹配（断链 1）。

### 3.2 修复口径

1. 每物种体重/出肉基准表（对齐 `docs/02-时代规则` 与真实动物学数据）：
   - 猛犸（成体 6t 级）→ 出肉数千份；披毛犀 → 千份级；大角鹿/野牛 → 数百份级；鹿/马/驴/羚 → 百余份级；
2. "份"定义：一份 ≈ 固定克重肉（如约 500g），换算口径写进 `docs/03` 复核附录（供热能推导：一份 ≈ 千余 kcal 级，5 人一冬需约 270 万 kcal → 一头猛犸数人冬季富余）；
3. **玩家可见文案无数字**：取肉/储藏只给"够吃整个冬天""够吃大半个月"级叙事（铁律 1）；
4. 旧行为兼容：现有陷阱取肉/围猎调用点签名不变，只改内部折算。

### 3.3 验证（`_verify_h1_meat_scale.js`）

- 猛犸份数 > 鹿份数 > 羚羊份数（量级递减）；
- 单头猛犸总热量 ≥ 5 人一冬需求（按口径复算）；
- 玩家可见文案无阿拉伯数字；
- 调用点回归（陷阱取肉 / attemptSpear 不破）。

---

## 四、H2 详细口径（尸体实体 + 取肉）

### 4.1 缺口（已核实）

- 无 carcass 概念：兽群老死/绝群/落坑困死不留尸体（断链 2 的一部分）。

### 4.2 修复口径

1. 新 `server/carcass.js`：`carcass` 实体 `{ id, species, x, y, meatUnits, decayedAt, createdAt, source('hunt'|'natural'|'trap') }`——**世界坐标、无归属（方案 A）**；
2. 留尸来源：
   - 陷阱落坑困死（`traps.js` 落坑判定）→ 留 carcass（H1 取肉量级）；
   - 生命周期老死/绝群（`fauna.js` `onHerdLoss` / 自然死亡）→ 留 carcass（H6 开放入口）；
3. 取肉指令：`取肉` / `割肉`（近旁 carcass）→ 反复取，肉量递减，耗尽消失；
4. 变质：腐坏计时接季节/温度（冬季近乎不腐，夏季快腐）——与 H3 共用同一腐坏模块；
5. 食腐事件：hyena/wolf 兽群会朝 carcass 移动/停留（`fauna.js` 兽道目标扩展）；
6. 玩家可见文案无数字（只给"肉还新鲜""开始发臭"叙事）。

### 4.3 验证（`_verify_h2_carcass.js`）

- 落坑困死 → carcass 生成于世界坐标；
- 取肉多次递减 → 耗尽消失；
- 冬季腐坏慢/夏季快（注入时间断言）；
- 食腐兽靠近（hyena 目标指向 carcass）；
- 无归属（他人可取肉）。

---

## 五、H3 详细口径（公共储藏 + 冬季防腐）

### 5.1 缺口（已核实）

- `server/commands/*` 无储藏/存粮指令；shelters 无储粮容量；腐坏未接季节/温度。

### 5.2 修复口径

1. shelters（含 G1 增强工事）挂 `storage`：容量 + 当前储量（肉/干粮两类）；
2. 指令 `存粮` / `取粮` / `查看储藏`（近旁岩洞，G1 增强层可提容量档）；
3. 腐坏计时：储粮/ carcass 统一走"季节 × 温度"衰减（冬季近乎不腐，夏季快）——模块化供 H2 复用；
4. 因果闭环：狩猎储备量决定"过冬安心度"（断链 3 的机制补完），文案给"这个冬天够吃了"叙事（无数字）。

### 5.3 验证（`_verify_h3_storage.js`）

- 存粮入洞 → 储量增加；取粮 → 减少；
- 冬季注入 → 腐坏极慢；夏季 → 快；
- 增强工事（G1 plaster）容量档更高；
- 文案无数字。

---

## 六、H4 详细口径（冻窖 / 熏制工序）

### 6.1 现状

- `construction.js` 已有状态机 + `detailCards` 已有 smoke_trench/smoke_hut/cache_pit 卡；cache_pit 在 map.json 有 8 处 `pit`——但**储藏/熏制施工功能未实现**（只有卡与位置）。

### 6.2 修复口径

1. 新工序复用 construction 状态机：
   - **熏房存肉**（smoke_hut 旁）：风干熏制 → 储肉保质期延长（中等）；
   - **冻窖**（冬季近岩洞/雪地挖坑，cache_pit 施工化）：冻储 → 近零腐坏（冬季专属）；
2. 材料 + 时长 + 失败分支（对齐现有 smoke 工序表，`docs/08` 拆解状态机）；
3. detailCards 补"熏肉/冻窖"卡（含材料来源，前端详情复用 F1 world:detail）；
4. 玩家文案无数字。

### 6.3 验证（`_verify_h4_preserve.js`）

- 熏制/冻窖施工走状态机（idle→prep→work→done）；
- 熏肉保质期 > 生肉；冻窖冬季 > 夏季；
- 卡可查、文案无数字。

---

## 七、H5 详细口径（军事级图层）

### 7.1 现状（已核实）

- 只有 `server/siteRules.js`（F2：选址坡度已接真实地形高程）；**elevationLayer/riverLayer/vegetationLayer/habitatLayer 均不存在**；踏勘坐标/方位文案（coordHint）未统一从图层取。

### 7.2 修复口径（按 `docs/09` 建设值）

1. 新 `server/layers.js`（世界态只读真值层，数据进 flush/快照）：
   - `elev(x,y)`：带基准 + 本地要素调制（对齐 `docs/09/01` §一：北境 1500m ±、中北 1250m −150/+80、中南 950m、南境 600m +200/−100；丘/岩/洞/河谷锚点调制）；
   - `slopeOf(x,y)`：与 siteRules/worldScout 同源（F2 已接，收敛为 layers 单点，杜绝两套公式漂移）；
   - `riverLayer`：主河/古河谷线（对齐 docs/09/02：流向、浅滩渡口、泉锚点）；
   - `vegetationLayer`：分区植被表 + 时代校验标记（docs/09/03 合规护栏）；
   - `habitatLayer`：每物种适栖区 = docs/10 生成卡 box 的只读投影；
2. `siteRules.judge()` 与 `worldScout.scoutSurvey` 的坡度/近水/近林措辞改为读 layers 真值；
3. `coordHint` 从 river/vegetation/habitat 层取定位文案（"这道坡朝东南、坡底正对一片芦苇洼"级，`docs/07` P0-3 双档定位）；
4. 玩家可见文案无数字铁律照常（scout 双档读数属铁律 3 例外：给读数、结论自拼——沿用现有双档规则）。

### 7.3 验证（`_verify_h5_layers.js`）

- `elev(x,y)` 与 docs/09/01 §一 建设值抽样一致（北境猎营洞≈1500m、白骨河谷洞≈1200m、南境主洞≈800m）；
- `slopeOf` 与现有 siteRules 坡度同源（同一坐标两次调用结果一致）；
- 踏勘文案的"坡向/近水/近林"与图层真值一致（构造断言）；
- coordHint 含方位词 + 地形词；
- 旧选址行为不回归（boulder/deadfall/大坑判定全绿）。

---

## 八、H6 / H7 详细口径（P2）

### 8.1 H6 拾荒捡食 + 季节化代谢

- 自然死亡入口：生命周期绝群/老死个体 → 留 carcass（复用 H2），5 人小队可"捡食"（docs/03 §四 真实主玩法）；
- 季节化体温/代谢：冬季更冷更耗（`server/life.js`），保暖需求真实化——肉耐放（H3 已接季节）与消耗上升形成"过冬必须储备"闭环。

### 8.2 H7 托管补齐（S5/S6）

- `repair:trap` 托管成链（多阶段托管执行）；
- `haul:stone_ball` 新建（滚石搬运托管）；
- `butcher:allocate` 比例数值化（与 H1 出肉口径一致）；
- 与 H2 取肉打通（托管取肉/分配）。

---

## 九、回归与收尾

- H1–H7 每个提交后跑**全套 verify**（当前基线：88 个文件零失败、冒烟金样 marks=11）；
- 新增 `_verify_h*.js` 均进 `server/_verify/`；数字铁律验证 `_verify_digit_leak.js` 每批必跑；
- 全部完成后更新本文件状态行（✅ 已完成）并推送 `neuron-dev`。

---

## 十、状态跟踪

| 功能 | 状态 |
|---|---|
| H1 出肉量级校准 | ✅ 已完成：`carcass.EDIBLE_PORTIONS` 按物种体重折算（猛犸7200/披毛犀2800/原牛420/鹿140/马驴羚110–130，1份≈0.375kg），`faunaSpear.estimateMeat` 同源；猛犸总热量≈513万kcal≥5人一冬270万；`_verify_h1_meat_scale.js` 17 项 |
| H2 尸体实体 + 取肉 | ✅ 已完成：`carcass.js` 尸体实体世界坐标无归属，补 `source(hunt/trap/natural)` 字段并在落坑刺杀/围猎/自然死亡三处接线；反复取肉递减耗尽、冬慢夏快、冻透作废；`_verify_h2_carcass.js` 15 项 |
| H3 公共储藏 + 冬季防腐 | ✅ 已完成：`larder.js` 洞内堆放点/冻窖存取（先进先出），腐坏接季节×温度；G1 plaster 洞壁抹浆提容量档（mud600/straw900/lime1200，只升不降）；`_verify_h3_storage.js` 14 项 |
| H4 冻窖 / 熏制工序 | ✅ 已完成：`construction.js` 冻窖/熏沟/熏房多工序状态机（已存在）+ `larder.registerCache` 冻窖冬存夏腐；肉干保质60天≫生肉1天；`_verify_h4_preserve.js` 18 项 |
| H5 军事级图层 | ✅ 已完成：layers.js 四图层 + siteRules/worldScout 接线 + map_inspect 调试工具，26 项验证 |
| H6 拾荒 + 季节代谢 | ✅ 已完成：新增「捡食」指令（仅 natural carcass，当场生啃+小概率闹肚子）；自然死亡出肉×0.6（NATURAL_YIELD_MUL）；季节化代谢（冬饥饿×1.3/夏×0.9/春秋×1.0，冬口渴×0.8，与 shelterMul 叠加）；`_verify_h6_scavenge.js` 15 项。参数为推荐默认值待用户确认 |
| H7 托管补齐 | ✅ 已完成：repair:trap/haul:stone_ball/butcher:allocate 三件托管主体自 v0.7.11(be29b6d) 已落地；本次修分肉成数铁律1裸数（"3成"→"三成"）+ 新增跨项 `_verify_h7_trustee.js` 38 项（含与 H1 EDIBLE_PORTIONS 口径对齐） |
| H8 落石/石矛物理 | ✅ 已完成：`physics.js` 抛体积分+滚石能量积分；releaseBoulder 物理化（惊扰强度由动能决定）；掷矛指令（射程/命中/穿透）；45 项验证；全套 90 verify 零失败 |
| H9 物理机制完善 | ✅ 已完成：声学球面扩散（惊扰 1/r² 衰减）、滚石撞击伤害、掷矛带风+飞行时间；教学提纲文档《物理与微积分机制提纲-教学参考》 |
| H10 离散度查表系统 | ✅ 已完成：`lut.js`（register/build/lookup/补表/统计/持久化）+ `lutTables.js`（4 表）+ 三处接线（滚石/掷矛/惊扰）+ 管理工具 `tools/lut_inspect.js`；顺带修正 H8 比例尺换算 bug（米=px×5，原误用除法导致射程判定差 25 倍） |
| W1 知识中心后端接口 | ✅ 已完成：`workshop.js` 数据聚合（physics/species/materials/landmarks/tutorial + skills/discovery token 门禁）+ `/api/workshop/*` REST 路由 + 110 项验证；提交 `e445957` |
| W2 知识中心前端页面 | ✅ 已完成：`client/workshop.html` 独立页（物理教学/族群图鉴/地图地标/材料工具/私有手艺/研究台/报告记事 七 tab）+ 游戏页 `index.html`「知识中心·独立页」入口（新标签打开，旧弹层保留）+ 内容完整性核对（十类物理、十一物种、六地标、材料来源聚合全渲染；铁律 1 数字转汉字；材料 key 中文化）；新增 `_verify_workshop_ui.js` 九十九项验证 |
| W3 工作室发起研究 | ✅ 已完成：研究台选主题/扣料/计时/领取报告，落盘 `workshop-research.json`；报告记事独立 tab 回看；`_verify_workshop_research.js` 五十三项验证。P3 收尾：线上默认钳制 `durationMs` 不短于主题默认时长（堵 verify 留的 1s 口子），`RESEARCH_ALLOW_SHORT=1` 测试环境放开到 [1s,10min] |

---

## 十一、知识中心（工作室）详细口径

### 11.1 双开结论（已确认架构）

- **能开两个 web**：PC 浏览器同浏览器开两个标签页（localStorage 共享身份令牌）。
- **分工**：游戏页保持唯一"角色控制"连接——`enterWorld` 顶替逻辑确认（同角色同时只能有一个活跃控制连接，防止一个角色两个窗口同时发指令）；工作室页走**只读 REST**（不建 Socket.IO、不 enterWorld、不顶替）→ 一边游戏一边查知识/记录成立，且跨浏览器也行（REST 无状态）。
- 玩家记事/学习入口：工作室页用同一身份令牌调 token 门禁接口（`peekIdentity` 无副作用，仿 notebookGate）。

### 11.2 W1 接口（已完成 ✅）

- 公开参考书（无 token）：`/api/workshop/public/physics|species|materials|landmarks|tutorial`
- 玩家私有（token 门禁）：`/api/workshop/skills`、`/api/workshop/discovery`
- 模块清单：`/api/workshop/meta`
- 数据源：physics=docs/13 教学提纲 10 类结构化；species=fauna 生成卡（栖息带/水源/密度/危险/猎法/掉落/承载量）；materials=detailCards 详情卡 + 材料通用获取来源聚合去重；landmarks=map.json（1px=5m 米坐标换算）；tutorial=skills.SKILLS；skills=F7 privateSkills；discovery=player.marks。
- 铁律：教学资料字段 method/application/know 用汉字数字零裸数；formula 纯符号字段（数字作为公式符号而非游戏体感数值）；叙事化由前端渲染层负责。

### 11.3 W2 前端页面（✅ 已完成：独立页 `client/workshop.html` 七 tab + 游戏页独立页入口 + `_verify_workshop_ui.js` 99 项；本节为设计口径留存）

1. `client/workshop.html`：独立页，登录后从游戏主页 `index.html` 顶部加"工作室 · Workshop"入口（类 chronicle-link）；
2. 5 模块（先加、未来再加）：物理教学提纲（W1 physics）、族群图鉴（species）、地图地标（landmarks + discovery）、私有技能库（skills）、研究报告/记事（chronicle 摘要 + 玩家记事）——**族群图鉴与地图地标拆两块**；
3. **视觉 = 现代赛博朋克 × 古代石器文化融合**（用户已拍板）：暗色石质基调 + 赛博霓虹点缀——岩石纹理/兽骨纹/岩画线条为骨，霓虹发光字/全息面板/扫描线为魂；火塘琥珀光与电青发光共存；标题岩刻质感+霓虹描边，正文清晰无衬线；
4. 渲染：fetch W1 接口 → 叙事化展示（铁律 1：数字转汉字/量感词，公式字段用等宽样式展示给想学数学的玩家）；
5. 鉴权：skills/discovery 无 token 或坏 token → 提示"身份令牌缺失/不认识"，引导回游戏页认领；
6. 验证：`_verify_workshop_ui.js`——各模块数据可拉、叙事化零裸数、双开不顶替（只读 REST 无 Socket 连接）。

> **执行建议**：先做 K–M（P0 最小可玩组合 = H1+H2+H3），再做 N/O（P1），P2 排后。若只投入一轮，H1–H3 打通"围猎→取肉→储粮→过冬"闭环收益最大。

---

## 十二、历法·文明联合批次（docs/13 追加 · 2026-09-25）

> **来源**：本轮落地文档——`docs/02-时代规则/历法-核心准则-双轨观测与自然分工.md`、`docs/02-时代规则/历法-原始人类观测分工推演-2026-09-25.md`、`docs/00-服务器史诗/文明落地方案-双游戏文明进度联合-2026-09-25.md`、`docs/00-服务器史诗/核心思维-作者主权与推理合规准则-2026-09-25.md`。
> **定位**：主游戏历法子系统的落码批次（上游侧），与姊妹篇 chunqiu 通过 `civilization-legacy.json` 只读档案联合。**优先级 P-A/P-B 为数据层（最先落），P-C~P-F 为玩法/联动层。**
> **纪律**：沿用全批次——改规则先改文档再改代码；每功能一提交、每功能带 `_verify/`；铁律 1（不弹数字）；数值须经模型验算（准则七）；civilization-legacy.json 只读导出口不反写。

| 编号 | 功能 | 依据文档 | 落点 | 优先级 | 验收标准 |
|---|---|---|---|---|---|
| L1 | **历法模块数据层**：新 `server/calendar.js`，常数写死（365.2422 / 29.5306 / 10.875 / 19），双时钟（民用轨满月解绳 / 官方轨斗柄定季）推进 | `历法-核心准则` 准则一；`文明落地方案` §3.1 | 新 `server/calendar.js` + `server/config` 挂接 | P-A | 常数唯一来源；双时钟独立推进；漂移 10.875 天/年可观测；`_verify_l1_calendar.js` |
| L2 | **文明档案冻结移交（时代更迭·运营手动切换）**：`civilization.js` 在 stage 3（农耕）解锁后追加"历法诞生"判定；提供运营手动切换指令（`world:era_switch`），下达时冻结 `world/civilization-legacy.json`（era/serverId/calendar/observation/authority/playerLegacy），作为同一服务器春秋段（chunqiu 玩法）的启动基线 | `文明落地方案` §3.1/§3.2（v2：同服务器分段、1 对 1、运营触发） | `server/civilization.js` + 新持久化文件 | P-A | 历法诞生子阶段判定（复用 1:3 承载力生态压力）；legacy 结构符合 §3.1；运营下达时代更迭指令时自动冻结；玩家行为写入 playerLegacy；只读不反写；`_verify_l2_legacy.js` |
| L3 | **12/13 绳年判定**：19 年绳表落码（7 年 13 绳 + 12 年 12 绳），缓冲绳机制（闰月落耕种侧多挂 1 根无小结绳） | `历法-核心准则` 准则一/七；`历法-原始人类观测分工推演` §五 | `server/calendar.js`（ropeYear12/13 判定） | P-B | 19 年周期内 7/12 分布正确；缓冲绳逻辑符合"闰月落耕种侧"规则；漂移叙事事件（"今年冬长"）可触发；`_verify_l3_rope.js` |
| L4 | **早晚双观测玩法**：傍晚/凌晨双窗口观测流程（奖励相同、成本不同），守夜联动（防兽+观星同一批角色） | `历法-核心准则` 准则二/三；`历法-原始人类观测分工推演` §三 | `server/calendar.js`（观测窗口）+ 既有守夜/安防系统接线 | P-C | 双窗口奖励等价、成本差异（夜间耐寒/通宵）；守夜岗同时触发星象事件；`_verify_l4_observe.js` |
| L5 | **两类天赋人群**：日间记录者 / 夜间校验者，成长靠行为筛选（非技能点任命） | `历法-核心准则` 准则四；推演 §三 | `server/player.js`（天赋字段）+ 既有技能状态机 | P-C | 长期值守夜间→夜间天赋成长；两类职业互补；不可兼得全部特权；`_verify_l5_talent.js` |
| L6 | **知识分层界面**：公开层（解绳规则/节气口诀）与研究层（漂移机制/19 年绳表）分离；研究=打破垄断，逼近伏羲层级 | `历法-核心准则` 准则五；用户偏好"登录后知识界面"（工作室 W 系列承接） | 复用 W 系列 workshop 私有模块 + `world.researchCmd` 扩展 | P-D | 公开层无门槛；研究层需要研究行为积累；研究产出可逼近"伏羲层级"；`_verify_l6_knowledge.js` |
| L7 | **授时权叙事**：知识差=权力差，玩家可感知"农民感受冬长但诊断不了历错" | `历法-核心准则` 准则五/六 | 剧情/事件系统 | P-D | 叙事事件（冬长不解/伏羲独裁历法）上线；无裸数；`_verify_l7_authority.js` |

> **阶段序**：L1 → L2 → L3（数据层，P-A/P-B）→ L4/L5（并行，P-C）→ L6/L7（并行，P-D）。P-E（时代更迭移交）/P-F（运营联动：同服前段石器、文明跟上切春秋）见 chunqiu 侧 `00-定档与spec/文明落地方案-双游戏文明进度联合-2026-09-25.md`。
