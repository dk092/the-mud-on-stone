# README 拆分 · 接口契约（原 README §五 / §六 / §六之三 / §六之二）

> **本文档由 `README.md` 拆分而来（2026-09-25）**，内容与拆分前一致，仅结构调整。
> **给 AI 的阅读须知（防止遗漏）**：
> - 涉及**客户端↔服务端通信**的改动（新增指令/事件/HTTP 路由/快捷键/后台），必须先读本文档；
> - 覆盖：**Socket.IO 事件契约**（§五）、**HTTP 接口**（§六）、**快捷键与手柄**（§六之三，`client/keys.js`）、**运营后台 `/admin`**（§六之二，鉴权 fail-closed）；
> - 前端契约防线 `server/_verify/_verify_contract.js` 要求：客户端监听的事件必须在 §五 登记、`《帮助》`声明的指令必须真接线——**改接口前对照本文档登记表**；
> - 对应代码：`server/index.js`（socket 入口）/ `server/admin.js` / `client/app.js` / `client/keys.js` / `client/admin.html`。

---

## 五、Socket.IO 事件契约

### 客户端 → 服务端

| 事件 | Payload | 行为 |
|---|---|---|
| `player:enter` | `{ playerId?, name, role, token? }` | 建立角色 / 重连顶替 / 离线托管回归（playerId 由客户端 localStorage 持久化；`token` 用于玩家层记事簿识别身份，缺省时服务端反查） |
| `player:command` | `{ text }` | 文字指令（观察 / 移动托管 / 采集 / 饮水 / 捕鱼 / 搜索 / 记录 / 说 / 停止 / 帮助 / 托付族里 / 报告 / 请教）。**记事簿指令在此处被提前拦截**，不进世界层；「报告」也在世界层最前面分流，**早于离线门禁**（歇下之后还要能翻自己的交代）；「请教 …」由 `commands/elder.js` 在硬编码分支**之前**接管（与 `说 xxx` 同理：带自由文本的指令必须早于末尾那段很宽的方向解析） |
| `notebook:cmd` | `{ token?, text }` | 玩家层记事簿（`记事簿` / `记 <一行>` / `划掉 <序号>` / `擦掉`）。走独立通道，因为**角色还没进世界时也要能用** |
| `studio:open` | `{ token? }` -> ack `{ ok, knowledge, report, research }` | 玩家层「工作室」只读知识橱窗（登录后弹层，与「你的薄子」并列）。**门禁与记事簿同一把尺子**：仅角色离线托管时可开，在线回 `error`。纯只读，不写存档、不产生世界影响。`knowledge` = 物种/地形带/技能/物理四类静态卡片；`report` = 上一次「托付族里」交代卡；`research` = 私门手艺与试错火候 |
| ~~`studio:open`~~（已废弃） | — | **2026-09-25 核对**：`server/studio.js` 已被 `server/workshop.js` + 独立页 `client/workshop.html` 吸收，index.js 不再注册该事件；知识中心现走 REST `/api/workshop/*`（docs/13 W1/W2 已落地） |
| `player:confirm` | `{ choice }` | 托管途中发现的决断：继续 / 采集 / 饮水 / 记录 / 停止 |
| `report:read` | `{ which }` | **登录门禁（v0.7.20）**：玩家读完一份报告（`session`｜`briefing`），服务端按序推进；读完最后一份的那一刻才真正睁眼（补发 `player:you` / `world:report` / `roster`） |
| `player:cancel` | `{}` | 取消正在进行的托管行动 |
| `player:chooseRole` | `{ role }` | 选定 / 转换分工（引导收尾或打「转职」后发送，`role` ∈ scout/crafter/spearer/leader/member） |
| 断开 | — | 角色保留在世界中，转交 caretaker 离线托管 |

### 服务端 → 客户端

| 事件 | Payload | 说明 |
|---|---|---|
| `player:you` | `{ id, name, role, x, y, life, marks, shelter }` | 当前角色信息（id 由客户端存 localStorage；`life` = `describeLife` 的档位词，无数值） |
| `world:report` | `{ tactical[], survival[], life, marks, shelter }` | 可视范围报告 + 生存状态 + 经验地图。**载荷是扁平的**，不是 `{report:{...}}` 嵌套：`tactical` = 观察事实（合并成一段"你环顾四周"）、`survival` = 生存经验（"隐约觉得"的语气），前端分两段渲染 |
| `world:roster` | `[{ id, name, role, x, y, online, caretakerMode, huntRole }]` | 全局名册（含离线托管角色） |
| `world:notice` | `{ type, text, ts }` | 天色翻转 / 荒原变迁 / 落坑 / 道听途说等提醒 |
| `world:chat` | `{ from, text, ts }` | 世界频道聊天（口耳相传的唯一渠道） |
| `world:message` | `{ text }` | 系统/叙事消息 |
| `world:event` | `{ discovery }` | 途中发现 / 洞狼事件（需抉择，`discovery.choices` 为选项） |
| `world:log` | `{ logs }` | 托管日志增量 |
| `world:arrived` | `{ distanceWord }` | 托管赶路抵达（**只给相对方位词**，不给米数——铁律 1） |
| `world:help` | `{ text, menu }` | 指令清单：`menu` 为 `[{ group, commands:[{ keys, desc }] }]` 结构化折叠菜单，`text` 为纯文本兜底 |
| `world:task_started` / `world:task_ended` | `{ task }` / `{}` | 托管任务起止（`task` = `{ direction, purpose, durationMs, distanceMeters, startedAt, status }`） |
| `world:scout` | `{ title, lines }` | 侦查 / 工序面板（追踪者收原始观测，族人收结论） |
| `world:fires` | `[{ id, type, x, y, isLit, burnLeftSec, wood }]` | 篝火/火塘/熏房的**全局火点同步**（`type`：`fire`｜`trench`｜`house`）。客户端只渲染 `isLit=true` 的火点（可视范围光圈）。P0 分诊补登记 |
| `world:detail` | `{ key, title, body[], materials[], steps[], hint? }` | F1 状态机详情卡（docs/06）：「查看详情 <主题>」触发；只讲过程/材料/来源，不弹数值（铁律 1） |
| `life:death` | `{ name, text }` | 在线角色长眠广播（终端置灰并锁住输入）。⛔ **不带 `cause`**：只发本人 socket 的现场观测句（死了白死 · 报告 §11.2 通道 2） |
| `identity:cleared` | `{ epitaph, deceased, restricted, notice }` | 自己的活角色死亡：打出碑文，回到「睁眼」创建遮罩。`deceased` 是**白名单**（`name / role / lostAt / diedAt`）：⛔ 无死因、无死亡坐标 |
| `notebook:update` | `{ action, ok, lines, message?, error?, needConfirm?, legend? }` | 玩家层记事簿的读写结果。`lines` = `[{ no, text }]`（`no` 是显示序号）。**仅当"角色不在场上"时才有内容**；角色在线时回 `error` 说明原因 |
| `tutorial:update` | `{ finished, currentStep, rewardText, completedSteps, totalSteps, allSteps }` | 新手引导进度卡（v0.7.17：十步、双轨驱动；卡片与气泡统一署「族中长者」）。**v0.7.20 起可"整段重走"**：打「请教 引导」也会推这个事件，但 `currentStep` 归零、`completedSteps` 清空（`rewardText` 为 `null`）—— 与"又走了一步"的形状**刻意不同**，前端靠 `completedSteps` 是否清空区分两件事 |
| `tutorial:neuron_hint` | `{ stepId, hintText, … }` | 神经元辅助触发的轻量气泡，10 秒后自动淡出 |
| `role:prompt` | `{ current }` | 新手引导收尾（或玩家打「转职」）时弹出分工选择遮罩，`current` = 当前分工 |
| `report:gate` | `{ step, index, total, session?, briefing? }` | **登录门禁（v0.7.20）**：按顺序下发待读报告（上一趟的交代 → 生存日志）。带未读报告的回归不发 `world:report`，改发这个；读完最后一份（`report:read` 的 `done`）才广播上线 |
| `life:briefing` | `{ status, source, title, offlineDuration, timeline, summary, suggestion, notebookHint?, reportHint? }` | 回归简报（育婴日志）。`notebookHint` 只是"你走之前留下过一段话"这一句**存在性提醒**，**不含薄子内容**（那份文本机器永不读取）；`reportHint` 是"走之前交代过、敲「报告」能翻回来"的入口提示 |
| `session:report` | `{ mode, at, title, lines[], note }` | **这一趟 · 交代**（v0.7.20）。`mode='left'` = 打「托付族里」主动歇下后盖屏的卡片；`mode='review'` = 打「报告」回看同一张卡片（落在终端里）。`lines` 为空时看 `note`（"还没歇下过"）。内容由 `server/report.js` 拼装，**角色层**数据（不是玩家层记事簿） |
| `chronicle:update` | `{ id, expeditionNo, zh, en, comic, ... }` | 史记 / 四格漫画逐格进度 |
| `name:proposed` | `{ fromId, fromAvatar, fromGender, name, observation }` | 称呼系统：有人观察后给你提议称呼（带一句速写 `observation`），本人认领 / 否认 |
| `name:claimed` | `{ targetId, name }` | 称呼被认领：是本人即认领成功，是别人则"他应了这个称呼" |
| `name:denied` | `{ targetId, name }` | 称呼被本人否认：等下一个称呼 |
| `name:consensus` | `{ targetId, name }` | 同区域过半数提议同一称呼 → 事实生效（不等本人点头） |

### Socket.IO 内建连接事件（客户端同样监听）

| 事件 | 时机 | 客户端行为 |
|---|---|---|
| `connect` | 连接建立（含断线重连成功） | 状态灯转绿、解锁输入；带 localStorage 里的 playerId 自动回归 |
| `connect_error` | 握手失败（**每次失败都触发**，含重连尝试失败） | 状态灯转"接通失败"，把真实原因直接摆出来，不让创建页"假死"：`xhr poll error` ⇒ 代理没把 `/socket.io/` 长轮询转进来；`websocket error` ⇒ 代理不支持升级。尚未进世界时追加排查提示（确认代理转发子路径，或注入 `window.MUD_SERVER_URL`） |
| `disconnect` | 连接断开（服务端**不删**角色，转 caretaker 离线托管） | 状态灯转"已断开"、锁住输入 |
| `reconnect_failed` | 重连次数耗尽 | 显示「重新连接」按钮，交给玩家手动点 |

> ⚠️ 这张表由 `server/_verify/_verify_contract.js` 兜底：客户端 `socket.on('X')` 的**每一个**事件都必须在此登记，
> 否则验证直接 FAIL。（v0.7.14 前端审计的两个 P0，根因就是载荷形状没人说得清。）

---

## 六、HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查，返回 `{ ok, players, online, offline, herds, ts }` |
| GET | `/chronicle` | 世界史册页面（`chronicle.html`） |
| GET | `/chronicle-assets/<id>/panel-N.ext` | AI 生成漫画静态资源（Express 静态托管） |
| GET | `/api/chronicle` | 编年史列表（时序倒序，含漫画状态） |
| GET | `/api/chronicle/:id` | 单篇详情 |
| GET | `/api/ecology` | 全球象群情绪 / 狩猎压力快照（前端每分钟轮询刷新顶部"象群：××"） |
| GET | `/api/map-meta` | 地图元数据：世界尺寸、`regions` / `shelters`（7 洞）/ `landmarks`，前端启动时一次拉全 |
| GET | `/api/logs/:pid/:channel.txt` | 当日日志下载，`channel` = `online`（亲手记录）/ `offline`（托管记录）；纯文本直下，手机可直接打开 |
| GET | `/admin` | 运营后台页面（`client/admin.html`，八个视图；见 §六之二） |
| GET | `/api/admin/:view` | 后台只读快照：`overview` / `players` / `ecology` / `ecologyPanel` / `stock` / `culture` / `neuron`（D3 注册目录/单元级生命周期）/ `correction`（D2 按文明单元的对齐/偏离校正报告）/ `chronicles` / `audit` / `config` / `identityTest` / `snapshots` / `cmdAudit` |
| POST | `/api/admin/op` | 后台写操作（`{ op, … }`）：`broadcast` / `policy` / `stage` / `autoAdvance` / `kick`。需 `x-admin-token` |
| GET | `/api/seed` | 固定测试角色「燧」的 playerId 与名称 |

> 当前**没有** `/api/command`、`/api/bot/*`、`/api/hunt/*`、`/api/rooms`、`/api/map` 等早期房间架构接口（已废弃，见文末）。

---

## 六之三、快捷键与手柄（`client/keys.js`，v0.7.15）

> 起因：新成员简报里那句「靠近浆果丛**按 E** 可采集」——那是房间架构时代照抄通用按键生存游戏的残留，
> 本作从来是纯文字指令，压根没有"按 E"这回事（详见 §十三 v0.7.15）。
> 由此引出一条**通用原则**：**服务端文案只说指令名，不许出现具体按键**——键位玩家可改，写死就变成错误引导。
> 键位由客户端渲染到按钮角标上；"靠近浆果丛可以采集"这种引导改由**上下文高亮**表达（脚下有浆果时，"采集"按钮亮起并显示它当前的键）。

**约束**
1. **一个按键只能关联一个功能**：改键时若该键已被占用，自动从原主人那一槽收回（并提示谁被收走了）。
2. **一个功能最多两个键**：主键 + 副键（模仿场景游戏的 Primary / Secondary）。
3. **三个键区互不打架**：主键盘（26 字母等）、小键盘（`Numpad0-9`）、手柄（按钮 / 十字键 / 双摇杆）。
4. 键位一律用 `KeyboardEvent.code`（**物理键位**）⇒ 主键盘 `E` 与小键盘 `1` 天然不冲突，换键盘布局也不错位。

**默认键位**（可在面板里全改）

| 区 | 默认 |
|---|---|
| 主键盘 | `WASD`=北/西/南/东行半时；`Q` 观察、`E` 采集、`R` 饮水、`F` 捕鱼、`C` 搜索、`G` 记录、`H` 生命状态、`X` 停止、`T` 说…、`/ ` 帮助；`M` 地图、`P` 定位到我、`N` 全图、`Esc` 关闭、`Enter` 回到输入框、`F1` 键位设置 |
| 小键盘 | `小0` 观察、`小1` 采集、`小2` 饮水（演示"一个功能两个键"） |
| 手柄 | 十字键=四方向赶路；`B` 关闭、`开始` 键位设置、`返回` 地图（其余留空给玩家自己配） |

**只在有实体键盘时露出**：PC 默认开；手机 / 平板靠"在输入框之外收到 ≥2 个物理键码"翻成"有键盘"（软键盘不会产生这种事件），玩家也能在面板里手动强制开启。

**手柄**走 Standard Gamepad Mapping，Xbox 与通用 USB 一致：`A/B/X/Y`、`LB/RB/LT/RT`、十字键（↑↓←→）、双摇杆四向、`开始/返回`。轮询 + 按下沿触发，摇杆推到底算一次。

⛔ 输入时（焦点在输入框 / 输入法合成中）不触发快捷键；带 `Ctrl/Cmd/Alt` 的组合一律让给浏览器。

---

## 六之二、运营后台 `/admin`（v0.7.14；鉴权 v0.7.18 改 fail-closed）

> 网络通行的 MUD 运营需求大致是这几块：**实时监控 / 玩家管理 / 公告广播 / 世界与内容管理 / 统计 / 日志与审计 / 配置热改 / 权限**。
> 本作按自己的玩法把这些**重新裁了一遍**——不做商城、不做邮件、不做道具发放（那会破坏"能力只能面对面传授"这条红线）。

**安全（v0.7.18 起）**：环境变量 `MUD_ADMIN_TOKEN` 为令牌，所有写操作进 `.data/admin-audit.log`。

| 监听地址 | 配了 `MUD_ADMIN_TOKEN` | 未配 |
|---|---|---|
| **回环**（`127.0.0.1` / `localhost` / `::1`） | 必须带令牌 | 免令牌（端口本就没对外开，安全） |
| **非回环**（生产恒为 `0.0.0.0`） | 必须带令牌 | **自动生成一次性令牌并打进启动日志** ⇒ 拿不到就进不去（fail-closed） |

- **回环判据只看 socket 的真实对端**（`req.socket.remoteAddress`），`req.ip` 一律不参与鉴权——它会受 `trust proxy` / `X-Forwarded-For` 影响，而那是**客户端可伪造**的。
- 为什么未配令牌时不直接禁用：`HOST` 恒为 `0.0.0.0`（容器外访问需要），直接禁用会把本机开发一起锁死；自动生成既堵死匿名访问又保留零配置可用性。
- ⛔ 生产请设 `MUD_ADMIN_TOKEN`：一次性令牌会打进日志，而云平台日志可能外发。
- 总开关：`MUD_ADMIN_DISABLE` —— 整个后台不挂载（`/admin` 与 `/api/admin/*` 都不存在）。

| 视图 | 内容 | 为什么是本作特有 |
|---|---|---|
| 概览 | 运行时间 / 内存 / 托管策略 / 兽群 / 在线离线 / 情绪 / 文明阶段 / 过冬家底 | 「过冬家底」是本作核心：仓储份数、燃着的火、未分割尸体、冻窖数 |
| 族人 | 名字 / 分工 / 在线 / 坐标 / **玩家所见档位词** / 运营数值 / 手上活计 / 会·熟工序数 | 双档并排：左栏是玩家看到的（铁律 1），右栏是运营判断用的数值 |
| 生态 · 兽群 | 情绪、狩猎压力、**灭绝归因（人为% / 气候%）**、草地存留、各群规模 | 归因是编年史素材——玩家永远看不到百分比，只会读到叙事 |
| 过冬家底 | 粮仓 / 冻窖存量、火塘余烬、熏沟熏房、尸体（是否冻透作废）、陷阱 | 直接回答"这个冬天活不活得下去" |
| 文明 · 技艺 | 当前阶段、进阶判据、**技能传播表**（谁会 / 谁熟） | 技能只能面对面传授 ⇒ 这张表就是部落真实的科技树，人死了就带走 |
| 校正（D2） | **按文明单元**的对齐/偏离校正账本（`/api/admin/correction`）：每单元 total/aligned/deviation、按动作·证据档·偏离方向分组、最近偏离清单、已登记知识项数 | L4 闭环出口——"这一族人在哪些事上对齐/背离教科书"，供范式包微调与运营决策；★只读、**不在线改神经元权重**；裸共识率仅运营可见 |
| 编年史 | 史记列表 + 正文摘要 + 来源（AI / 模板） | 供运营审核与线下活动取材 |
| 运营操作 | **全服公告**、托管策略三档、**时代门禁翻档**、自动翻档开关 | 翻档是本作最重的运营动作（铁律 8 §8.4：判据全是生态压力，翻档由人类下指令） |
| 审计 | 最近 60 条写操作 | 网络通行需求；本作所有高危动作都可追溯 |

⛔ **后台刻意不做的**：授予技能 / 发放物资 / 跨角色状态修改。理由见 AGENTS.md §3.8——知识只能同坐标 + 同时在线 + 亲手实操传授，"隔屏转手"会让整套托管与工序机制失去意义。

⚠️ `policy` 与 `autoAdvance` 是**运行时**生效，重启后回到 `config.js` 的书面值——避免运营误操作被写死进平衡配置。

---

