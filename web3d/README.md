# web3d｜渲染层（Three.js 可视化）

> 本目录是《The Mud on Stone｜石上泥痕》的**纯渲染层**：把服务端已经算好的世界状态
> 画成三维画面，**不产生任何玩法判定、不写存档、不与玩家抢真相源**。
>
> 文字 MUD 永远是主玩法，三维只是「换个方式看同一件事」。

---

## 一、这个目录是什么／不是什么

| 是 | 不是 |
|---|---|
| 浏览器端的渲染与呈现（Three.js + DOM 浮层） | 游戏逻辑、战斗、AI、生存结算 |
| 服务端状态的**只读消费者** | 第二个真相源（不许本地推演饥饿、血量、兽群位置） |
| 与文字终端并存的「可选视图」 | 文字终端的替代品（终端永远可用、永远可关掉三维） |
| 程序化几何优先、资源体积可控 | 大模型资产库（不往仓库塞几百 MB 的 GLTF） |

**一句话判据**：如果某件事三维层自己「算」出了一个服务端没给的结果，那它就是错的。

### 三十秒看到它

```powershell
cd E:\code\TheMUDOnStone\web3d
node tools\units-selftest.js     # 先验换算口径：应为 PASS 23/23
node tools\serve-preview.js      # 起静态服务（零依赖）
# 浏览器打开 http://127.0.0.1:8099/preview/
```

预览页只吃假数据（`preview/scene.js` 里的 `CAVE` 常量），**故意不接服务端**：
它存在的唯一理由是让人能用肉眼判断「尺度对不对、光对不对」，而不是判断「数据对不对」。

---

## 二、遵守的既有约束（先读再动手）

本目录不新立规矩，直接继承仓库主文档的硬约束：

1. `AGENTS.md` / `docs/26-AGENTS-设计铁律与判据.md`：**铁律 1 不报数字**——HUD 里不出现
   米数、血量数值、剩余小时；只给处境词与图标。
2. `docs/27-AGENTS-工程纪律.md` §2.1：**单文件 ≤ 1500 行 / 80 KB**；超线就按域切分。
3. `docs/27` §2.2 / §2.3：**分文件 + 目录索引**（每个目录一个 `index.js` 入口），
   禁止靠「大家记得有那个文件」。
4. `docs/22-README-接口契约.md` §五：**客户端监听的每个 Socket 事件都必须登记**；
   新增事件/路由要先改契约文档，再改 `server/_verify/_verify_contract.js` 的期望。
5. `docs/26` §1.8「布景不是角色」：三维里出现的 NPC／野兽若只是**表现**，
   不许进 `state.players`，不许生成存档——渲染层的「布景体」同理，只在 Three.js 场景树里活。
6. 本目录**不 require 任何 `server/` 模块**（那是 Node 侧）。只吃 JSON 与事件。

> 设计文档的正本仍在 `docs/`；`web3d/docs/` 只放**渲染专属**的场景与接口设计，
> 玩法层决策一律回到 `docs/` 讨论后落档。

---

## 三、坐标与尺度（最容易做错的一节）

服务端世界坐标口径（来自 `server/explore.js` / `map.json`）：

| 量 | 定义 |
|---|---|
| 世界尺寸 | 2400 × 1488 **px**（`map.json` 的 `pixelwidth/pixelheight`，150 × 93 tile，tile 16px） |
| 比例尺 | **1 px = 5 m**（`explore.PX_PER_METER = 5`） |
| 换算 | 米 = px × 5；世界约 12000 m × 7440 m |
| 洞窟 | 用 px 矩形描述（如主洞 130 × 150 px ⇒ 名义 650 × 750 m） |

**双尺度模型（必须遵守）**：三维层同时存在两套镜头，切换时只换场景根节点，UI 不换。

| 尺度 | 单位 | 用途 | 说明 |
|---|---|---|---|
| **World 尺度**（宏观） | 1 世界单位 = 1 px（必要时可再乘缩放） | 远眺地形带、地标、兽群、洞窟轮廓、玩家赶路 | 直接吃 `/api/map-meta` 与 `player:you` 的 px 坐标，**不做米制换算** |
| **Site 尺度**（微观） | 1 世界单位 = 1 m | 洞内（家）、洞口、火塘、器物、近身动作 | 洞窟矩形**不按 1px=5m 放大**，只用来定「家在世界的哪一处」，内部按真实居所尺寸重建 |

> 为什么必须分开：按 1px=5m 直译，主洞就是 650 米宽的巨厅——没有「家」的尺度感；
> 按 1 单位=1m 去画整个荒原，世界会变成 12000 个单位、精度与浮点都不划算。
> 所以**宏观用地图尺、微观用生活尺**，两套镜头之间靠「进洞 / 出洞」事件切换。

坐标映射约定：
- 服务端 px 坐标 → World 尺度：`x_world = px.x`、`z_world = px.y`（y 轴朝南，Three.js 里落在 −Z）
- 服务端 px 坐标 → 米（只用于文案与 Site 布局）：`m = px * 5`
- 八方位（东/南/西/北/东南…，`explore.DIRECTIONS`）→ 三维朝向：东 +X、北 −Z、上 −Y

---

## 四、数据源（只读，按可用性分先后）

### 4.1 现在就有的（Stage 1 直接可用）

| 源 | 内容 | 用途 |
|---|---|---|
| `GET /api/map-meta` | `world{width,height}`、`regions[]`、`shelters[]`（含 `isPrimary / halfBuilt / noWind / hasHearth / desc / fragment`）、`landmarks[]` | 搭世界骨架：四个地形带、7 处洞、6 个地标 |
| `server/map.json`（静态，可复制为只读快照） | `elements`（39 资源点 / 18 地形 / 8 陷阱）、`fauna`（15 处兽群出生点） | 资源点、岩石、灌木、兽群初始位（**只读，不写回**） |
| Socket `player:you` | `id, name, role, x, y, life, marks, shelter` | 自己的模型位置、所在洞、生命档位词 |
| Socket `world:roster` | 全体族人 `x, y, online, caretakerMode, huntRole` | 同场景其他人/离线托管者（洞内表现「有人蜷在火塘边」） |
| Socket `world:notice` / `world:event` / `world:log` / `world:arrived` | 天色翻转、途中发现、托管日志 | 触发渲染态变化（入夜、事件暂停、抵达） |
| 本机钟点（与服同源：18:00 入夜 / 06:00 天亮） | 昼夜 | 光照、可视范围收窄 |

### 4.2 需要新增的只读接口（第二期，须先改契约文档）

洞内「家」的细节（火塘是不是着着、粮仓还有几份、冻窖里挂着什么、熏沟有没有烟）
在 `server/smoke.js` / `larder.js` / `carcass.js` 的状态里，**目前没有对外的只读出口**。
建议新增一个不写状态的路由（举例，落地前先在 `docs/22` 登记）：

```
GET /api/render/shelter/:id   →  { ok, id, hearth{ lit, hasFire, warmRadiusM }, larder{ ... }, smoke{ ... }, carcasses[ ... ] }
```

⛔ 三条红线：只读、不触发任何 tick、不把「玩家看不到的运营数值」下发。
若拿不到这些状态，洞内场景就只渲染**静态骨架 + 火塘的有/无两态**，不许自己编。

### 4.3 本地依赖（不进仓库的服务端）

两个本地文件/工具，与数据源无关，但决定「能不能打开看」：

| 项 | 说明 |
|---|---|
| `vendor/three/three.{module,core}.min.js` | Three r0.180.0 的**两个**分片（MIT，未压缩约 719 KB）。⚠️ r0.180 起 `three.module.min.js` 内部会 import `./three.core.min.js`，**少一个就 404、整页黑屏**——两个必须一起放进 `vendor/three/` |
| `tools/serve-preview.js` | 零依赖静态服务器（默认 `127.0.0.1:8099`）。浏览器不允许 `file://` 下 import ES 模块，所以预览必须走 http。只读本地文件，0 依赖、不带缓存、有目录穿越防线 |

---

## 五、目录结构（文件放哪儿）

```
web3d/
├── README.md                  ← 本文件：总纲 + 目录规划 + 尺度 + 数据源
├── docs/                      ← 渲染专属设计（每场景一篇，编号递增）
│   └── 01-原始人的家-场景规划.md
├── src/
│   ├── core/                  ← 与业务无关的地基
│   │   ├── index.js           ← 目录索引（对外唯一入口）
│   │   ├── renderer.js        ← WebGLRenderer / 尺寸 / 像素比 / 色彩空间
│   │   ├── units.js           ← px↔m↔world 单位换算（全项目只在这里换算）
│   │   ├── camera-rig.js      ← 双尺度镜头：worldCam / siteCam 及切换
│   │   ├── clock.js           ← 昼夜与真实时间（与服务端同一钟点口径）
│   │   └── materials.js       ← 岩画／低饱和风格材质库（统一调色）
│   ├── bridge/                ← 状态桥：只读接入，单向数据流
│   │   ├── index.js
│   │   ├── socket-source.js   ← 订阅已有 Socket 事件，转成渲染快照
│   │   ├── map-meta-source.js ← 拉 /api/map-meta，缓存为世界骨架
│   │   └── snapshot-diff.js   ← 快照 → 增删改场景对象的差异计算
│   ├── scenes/                ← 场景单元（每场景一个目录 + index.js）
│   │   └── scene-01-cave-home/  ← 「原始人的家」（洞内庇护所）
│   ├── entities/              ← 可复用的实体工厂（模型 + 状态映射）
│   │   ├── index.js
│   │   ├── primitive-*.js     ← 程序化几何体（石、木、火、水）
│   │   ├── being-*.js         ← 人物 / 野兽低模
│   │   └── prop-*.js          ← 器物：火塘、粮堆、熏架、兽皮、石砧
│   ├── ui/                    ← DOM 浮层（不吃 Three.js 画 UI）
│   │   ├── index.js
│   │   ├── hud-icons.js       ← 食/水/累/火/作业 图标（只改透明度与饱满度）
│   │   └── label-layer.js     ← 实体悬浮称呼标签（接命名系统的称呼，不显示真名）
│   └── main.js                ← 装配入口：core + bridge + 当前场景 + ui
├── assets/                    ← 程序化优先；只有非它不可的模型/音效才进
│   ├── models/                ← 低模 GLTF（单个 ≤ 2 MB，总量设上限）
│   └── audio/                 ← 环境音与事件音（≤ 200 KB/条，优先压缩）
├── preview/                   ← 不接服务端的离线预览页（假数据，只验尺度/光/气质）
│   ├── index.html             ← 页面骨架 + 现场错误捕获层（任何 JS 报错直接打屏，省得开 devtools）
│   └── scene.js               ← 洞景骨架（M0 已落地）：地面/岩壁/洞口/岩画/火塘/睡铺/粮架/石器区/人形标尺
├── vendor/                    ← 第三方运行时（只放必需的两个分片）
│   └── three/
│       ├── three.module.min.js
│       └── three.core.min.js  ← ⚠️ 两者必须同时存在，缺一个整页黑屏
└── tools/                     ← 只读小工具（不参与运行时）
    ├── units-selftest.js       ← 换算自测：node tools/units-selftest.js
    ├── select-home-site.js     ← 选址评分：node tools/select-home-site.js --top 8 --at "584,824"
    └── serve-preview.js        ← 零依赖静态服务器：node tools/serve-preview.js [端口]
```

**命名与组织规范**（与 `docs/27` §2 一致）：

| 规则 | 说明 |
|---|---|
| 文件与目录名 | 小写 kebab-case；场景目录必须 `scene-NN-<slug>` |
| 每个目录一个 `index.js` | 对外只从索引进，禁止 `import ../../src/core/renderer.js` 这类深穿 |
| 场景自带 `scene.js` + `layout.js` + `README.md` | `scene.js` 装配、`layout.js` 摆位数据（可读的 JSON 风格对象）、`README` 写该场景的边界与验收 |
| 单位换算 | **只允许 `core/units.js` 做 px/m 换算**；别处出现 `* 5` 就是缺陷 |
| 代码体量 | 单文件 ≤ 1500 行 / 80 KB；`scene.js` 超 600 行就要拆 `systems/` |
| 引用 | 一个模块只依赖 `core/` 与同场景内文件；`bridge/` 不许被场景反向依赖 |
| 资源 | 新增 GLTF/音效必须登记到 `assets/MANIFEST.md`（名字、体积、来源、授权） |

---

## 六、模块边界（谁能调谁）

```
main.js
  ├─ core/*            （无业务依赖，纯地基）
  ├─ bridge/*          （只读状态 → 渲染快照；不 import 任何 scene）
  ├─ scenes/scene-NN   （消费快照，产场景树；只 import core + entities）
  └─ ui/*              （读同一份快照渲染 DOM；不直接改 Three 对象）
```

- **单向数据流**：`服务端事件 → bridge 快照 → 场景/system 更新 → 画面`。
  场景**永不**回写快照；玩家操作一律走**原有文字指令**（或经 `socket-source` 发出**已登记**的指令），
  三维层不许新增自己的写操作。
- **差异化视觉的数据源**：每个洞的视角、岩壁纹理、光源氛围（见
  `docs/03-场景与托管/岩洞庇护区场景规范.md` §2.2）应由**洞 id 派生的确定性随机**生成，
  同一 id 每次进洞必须看到同一套——不许用 `Math.random()` 现场摇。

---

## 七、里程碑（每步都能独立验收）

| 阶段 | 交付 | 验收标准 |
|---|---|---|
| M0 地基 | `core/units.js` + `core/index.js` + `preview/`（洞景骨架）+ `tools/{units-selftest,serve-preview}.js` | ✅ 已达成：`node tools/units-selftest.js` → `PASS 23/23`；`npm run preview` 后能看到一间 16×19 m 的洞厅，火塘石圈（约 1.9 m）与人形标尺（1.70 m）比例正确，入夜后仅火塘与洞口有亮 |
| M1 世界骨架 | `bridge/map-meta-source.js` + 地形带/洞/地标程序化生成 | 全景镜头下四个地形带、7 洞、6 地标位置与 `/api/map-meta` 逐一吻合 |
| M2 活人 | `bridge/socket-source.js` + `player:you` / `world:roster` | 自己与同族人的位置变化能在 1 次事件内反映，不轮询 |
| M3 第一个家 | `scene-01-cave-home`（见 `docs/01-原始人的家-场景规划.md`） | 进洞切 Site 尺度、出洞回 World 尺度；洞内零刷新、HUD 只给档位词 |
| M4 昼夜与火 | `core/clock.js` + 火塘两态 | 18:00 后主光衰减、仅火塘与洞口有亮；火塘着/灭与 `hasHearth` 及只读接口一致 |
| M5 融合进主站 | `client/` 挂一个可选入口（默认文字模式） | 三维可一键关闭；关掉后行为与现在**完全一致**（回归跑全套 `_verify`） |

> 顺序不可倒：先有「看得准」，再有「看得美」。M3 之前不做任何粒子与动画打磨。

---

## 八、明确不做（先写死，省得以后反复争）

1. 不做自由移动的 FPS 式操控——移动仍由文字指令与托管驱动（这与「石器时代 MUD」的叙事一致）。
2. 不做物理引擎（Cannon/Rapier）去模拟真实抛物与攀爬；投矛弹道仍以服务端结果为准。
3. 不做「三维里点一下就拿走资源」的绕行入口——点击只能**生成一条已登记的文字指令**。
4. 不做多人实时同步的位置插值花活；`world:roster` 是低频名册，不是帧同步。
5. 不在三维里显示任何服务端没承诺的数值（含坐标、距离、血量、剩余时间）。
6. 不把文字终端改成 WebGL 内绘制——DOM 文本保可选中、可复制、可无障碍。

---

## 九、已定与默认（作者随时可改，改了请同步这里）

1. **「原始人的家」= 一处全新的家**，不是现成 7 洞之一。选址已定在 `(584, 824) px`
   ≈ `(2920, 4120) m`（中南地形带，距泉 251 m），并已落进 `server/map.json`：
   `id 1008「中南石坳洞（半成品）」`，40 × 50 px，`half_built=true`（须施工才成家）。
   判据、评分、备选取舍与落表核对见 `docs/01-原始人的家-场景规划.md` §二；
   复跑：`node tools/select-home-site.js --top 8 --at "584,824"`。
   该址的短板是柴约 1630 m——取「水与食物是每日刚需、柴可用拖架批量囤」的取舍。
2. **三维入口默认关**（纯文字为主，三维是可选背景层），M5 挂入口时再定最终默认值。
3. **离线托管者照画**，但画成蜷在火塘边的**静止暗影**，与在线者姿态、光强明显不同。
4. **洞内堆放的份数不画**：粮堆只给「空/半/满」三档轮廓，不给任何数字。
