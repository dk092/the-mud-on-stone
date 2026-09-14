# The Mud on Stone｜石上泥痕

> 史前绝境生存·文字多人在线表演MUD

**中文 Slogan**：凛冬荒原，无食无衣。一个原始人，向你求助。
**英文 Slogan**：Winter wastes all warmth and food. A primitive soul begs for survival.

## 世界观合规文案

本作品为旧石器时代晚期虚构生存表演内容，场景设定于蒙古至吉林远古冻土荒原。猛犸象为已灭绝史前古生物，所有生存剧情均为艺术虚构演绎，仅还原远古人类绝境求生的族群生存逻辑，绝不鼓励、复刻现实野生动物捕猎行为。

---

## 当前进度概览

| 维度 | 状态 | 说明 |
|---|---|---|
| 项目阶段 | v0.6 开发中 | 围猎 + 编年史 + 生存托管 + 离线简报已落地 |
| 核心玩法 | ✅ 围猎远征 | 侦查→设伏→惊扰→收官四阶段闭环 |
| 内容生成 | ✅ 编年史 + 四格岩画 | LLM 可配置 / 模板与 SVG 双重降级 |
| 生存系统 | ✅ v1 托管 | 饥饿/口渴/疲劳/体温 1:1 流逝，轻度 debuff |
| 离线简报 | ✅ 育婴日志 | 上线推送离线生存记录，v1 模板 / v2 AI |
| 持久化 | ✅ 房间 + 编年史 | `.data/` JSON 归档，重启恢复 |
| 地图 | ✅ 全局共用 | Tiled JSON，3 地理分区 20 元素 |
| 生态 AI | ⏳ 未开始 | 象群全生命周期 / 文明进化（v2） |
| 角色生命周期 | ⏳ v1 简化 | 跨会话持久化 / 永久死亡（v2） |

---

## 开发日志（Changelog）

> 按版本倒序，记录每轮迭代的交付内容、关键文件与验证结论。

### v0.6 · 2026-09-14 · `68c22ad`

**离线生存简报（育婴日志）+ 邮箱系统**

- `life.js` 新增 `lifeLog` 事件记录：进食 / 饮水 / 疲劳告警 / 极差状态跨入自动记录，上限 50 条滚动
- `life.js` 新增 `generateBriefing()` **状态机接口**（v1 模板 / v2 真实 AI，接口签名不变）：
  - 状态机：`pending → generating → ready / failed`
  - v1 返回 `status:'ready', source:'template'`（规则模板生成）；v2 可替换为异步 LLM，`source:'llm'`
  - 简报内容：离线时长 + 状态变化对比（饱腹/润泽/疲劳）+ 育婴日志时间线 + 当前建议
- `game.js`：`room.offlineLifeStates` 按 `playerName` 保留离线 life 状态；`leaveRoom` 存档、`joinRoom` 恢复并 `tickLife` 补算离线真实消耗、生成回归简报；`createRoom` 生成新成员简报
- `persist.js`：持久化 `offlineLifeStates`，重启不丢
- `index.js`：玩家加入时推送 `life:briefing` 事件到该玩家"邮箱"，简报摘要写入房间消息历史作为全员可见存档
- 前端：监听 `life:briefing`，消息面板顶部插入育婴日志卡片（标题 / 离线时长 / 摘要 / 时间线 / 建议）
- 设计哲学：像带婴儿一样——玩家上线时被告知角色在离线期间的进食、饮水、疲劳变化，无需玩家主动管理生存

### v0.5 · 2026-09-14 · `f7ef1da`

**玩家生存状态托管系统（v1 轻度 debuff，不致死）**

- 新增 `server/life.js`：饥饿 / 口渴 / 疲劳 / 体温四项生存状态，1:1 真实时间流逝（服务器托管，玩家不操作也持续消耗）
- 状态不暴露数值，`describeLife()` 只返回分段文案（饱腹 / 微饿 / 饥饿难忍 等），像带婴儿一样让玩家自行判断
- 轻度 debuff：`isStartleFumble()` 状态差时惊扰兽群有概率失手（不推进兽群状态，可重试，只影响效率不致败）
- 行为接入：泉水交互饮水、浆果采集进食、狩猎成功全队分食鲜肉补充饱腹；移动 / 交互 / 惊扰累积疲劳
- 前端 Canvas 上方新增"族人状态"HUD，状态不佳时橙色高亮
- v1 克制边界：不致死、不跨会话持久化（玩家离开房间后状态不保留）
- 验证：7 后端文件 `node --check` 全过；冒烟测试确认满状态失手率 0%、极差状态约 30%；序列化不含数值字段

### v0.4 · 2026-09-14 · `e528b76`

**围猎对局 + 自动复盘编年史 + AI 四格岩画**

- 新增 `server/hunt.js`：围猎状态机 `idle→scouting→preparing→confronting→finale→ended`，成功四项强校验（足迹≥2 / 陷阱 armed≥1 / 伪装≥1 / 兽群 split），3 次惊扰 `calm→alert→panic→split`，`buildReplay()` 输出四阶段结构化复盘
- 新增 `server/ai.js`：OpenAI 兼容 LLM 生成中英双语编年史记（env：`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`），无 key 或失败走嵌入真实数据的编年体模板；四格岩画 prompt + trae 文生图，失败逐格 SVG 占位
- 新增 `server/chronicle.js`：成功对局异步流水线（pending 入库 → 文本 → 逐格图片 → 逐格广播 `chronicle:update`），远征编号自增，失败对局仅写日志，重启恢复
- 新增 `client/chronicle.html`：`/chronicle` 世界史册页，3 篇前传 + 动态条目，四格竖排，生成中脉动占位
- Socket：`hunt:start` / `hunt:startle` / `hunt:abort` / `chronicle:update`；HTTP：`/api/hunt/*`、`/api/chronicle/*`
- 修复：`mapState` TDZ 初始化顺序错误、惊扰状态映射错位（calm 未计入转换）

### v0.3 · 2026-09-14 · `d97cc8a`

**全局地图架构 + 房间状态持久化**

- 新增 `server/map.json`：Tiled 兼容格式，50×31 tiles（800×496），3 地理分区（北境 / 中部 / 南境），20 个固定场景元素
- `game.js` 重构：`loadMap()` 启动时加载地图，`cloneMapElements()` 房间创建时拷贝元素初始状态，足迹等动态元素不入 map
- 新增 `server/persist.js`：房间状态 JSON 持久化到 `.data/rooms/<roomId>.json`，debounce 500ms 写盘，SIGINT/SIGTERM 优雅落盘，启动时 `restoreAll()` 恢复
- 导出 `getRoom` / `setRoom` / `deleteRoom` / `getMapMeta` 供 persist 与 index 调用

### v0.2 · 2026-09-14 · `6016c01`

**荒原场景元素 + bot interact 动作**

- 场景元素三类：`terrain`（岩石 / 灌木 / 泉眼，侦查返回描述）、`resource`（浆果 / 枯木 / 燧石，采集库存 -1）、`trap`（陷阱坑，`idle→armed→triggered` 状态流转）
- `interactElement()`：距离校验 ≤40px，真人 / bot 共用，库存归 0 后元素从场景移除
- `/api/bot/action` 新增 `interact` 动作，bot 可与场景元素交互并广播交互文本

### v0.1 · 2026-09-14 · `96c2489`

**项目初始化 MVP**

- 技术栈定案：Node.js + Express + Socket.IO（后端），原生 HTML/CSS/JS + Canvas（前端）
- 房间系统：`room:create` / `room:join` / `room:leave`，6 位 roomId，内存 Map 存储
- 实时通信：Socket.IO 双向，`room:state` 全量快照，`actor:move` 增量位置
- AI bot 接口：`/api/bot/join` / `/api/bot/leave` / `/api/bot/action`（speak / move）
- 外部指令通道：`POST /api/command`
- Canvas 绘制：玩家位置点（绿色高亮 + 名字标签），AI 前缀 `[AI]`
- Dockerfile + `.dockerignore` + `.gitignore`
- 端口适配：`process.env.PORT || 3000`，监听 `0.0.0.0`

---

## 技术栈

- **后端**：Node.js + Express + Socket.IO（内存为主，房间与编年史持久化到 .data/ 目录）
- **前端**：原生 HTML / CSS / JavaScript + Canvas（无前端框架）
- **通信**：Socket.IO 实时双向通信 + HTTP REST 接口（外部指令 / AI bot / 围猎对局 / 编年史）
- **地图**：Tiled 兼容 JSON 格式（server/map.json），所有房间共用同一片荒原
- **AI**：可配置 OpenAI 兼容 LLM（中英双语文史记，无 key 时模板降级）+ 文生图四格岩画（失败 SVG 占位降级）

## 目录结构

```
TheMudOnStone/
├── server/
│   ├── index.js        # 服务入口：Express + Socket.IO + HTTP 路由 + 优雅关闭
│   ├── game.js         # 房间状态、玩家管理、bot 容器、地图加载
│   ├── hunt.js         # 围猎对局状态机 + 结构化事件日志 + 四阶段复盘
│   ├── ai.js           # LLM 史记（可配置/模板降级）+ 文生图下载/SVG 占位
│   ├── chronicle.js    # 复盘→史记→四格漫画异步流水线 + 编年史归档
│   ├── life.js         # 玩家生存状态托管（饥饿/口渴/疲劳/体温，1:1 流逝）
│   ├── persist.js      # 房间状态持久化（.data/rooms/<roomId>.json）
│   ├── map.json        # 全局地图文件（Tiled 兼容，所有房间共用）
│   └── package.json    # 依赖声明
├── client/
│   ├── index.html      # 首页：房间 + 围猎对局
│   ├── chronicle.html  # 世界史册页（/chronicle）：前传编年史 + 动态史记 + 四格漫画
│   ├── style.css       # 岩画/荒原低饱和风格
│   └── app.js          # socket、UI、Canvas（地图/兽群/足迹/角色）
├── Dockerfile          # 容器化部署
├── .dockerignore
├── .gitignore
└── README.md
```

---

## 本地启动

```bash
# 1. 安装依赖
cd server
npm install

# 2. 启动服务（默认监听 0.0.0.0:3000）
npm start
# 或
node index.js

# 3. 浏览器访问
# http://localhost:3000
```

### 自定义端口

通过环境变量 `PORT` 指定端口（腾讯云 Cloud Run / TKE 注入时自动适配）：

```bash
PORT=8080 node server/index.js
# 监听 http://0.0.0.0:8080
```

---

## Docker 部署

```bash
# 构建镜像
docker build -t the-mud-on-stone .

# 启动容器
docker run -d --name the-mud -p 3000:3000 the-mud-on-stone

# 自定义端口（云平台注入 PORT 时）
docker run -d -e PORT=8080 -p 8080:8080 the-mud-on-stone
```

容器健康检查端点：`GET /health` 返回 `{ok:true, uptime, rooms}`。

---

## 腾讯云部署指南

### 路径一：Cloud Run（推荐，容器化）

1. 将本仓库推送到 GitHub（含 Dockerfile）。
2. 进入腾讯云控制台 → 云函数 / Cloud Run → 新建服务。
3. 部署来源选择「代码仓库」→ 关联 GitHub → 选择本仓库。
4. 构建方式：使用仓库根目录的 `Dockerfile`。
5. 端口配置：监听端口填 `3000`；如需自定义，可在环境变量中设置 `PORT`。
6. 公网访问：开启「公网访问」开关，腾讯云会分配访问域名。
7. 分发给测试者：访问 `https://<分配域名>` 即可多人进入同一房间。

### 路径二：CVM / 轻量应用服务器（npm 直跑）

1. 在腾讯云控制台创建 CVM 或轻量应用服务器（推荐 Ubuntu 22.04）。
2. 安装 Node.js 22：
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs
   ```
3. 克隆仓库：
   ```bash
   git clone https://github.com/<your-username>/TheMUDonStone.git
   cd TheMUDonStone/server
   npm install
   ```
4. 用 PM2 守护进程启动：
   ```bash
   sudo npm install -g pm2
   PORT=3000 pm2 start index.js --name the-mud-on-stone
   pm2 save
   pm2 startup
   ```
5. 配置安全组：开放 3000 端口（或自定义 PORT 对应端口）。
6. 访问：`http://<CVM 公网IP>:3000`。

---

## Socket.IO 事件契约

### 客户端 → 服务端

| 事件 | Payload | 行为 |
|---|---|---|
| `room:create` | `{playerName}` | 创建房间，返回 6 位 roomId |
| `room:join` | `{roomId, playerName}` | 加入房间 |
| `room:leave` | `{}` | 离开房间 |
| `chat:message` | `{text}` | 房内广播聊天消息 |
| `player:move` | `{dx, dy}` 或 `{x, y}` | 玩家在 Canvas 上移动（WASD/方向键触发） |
| `player:interact` | `{elementId}` | 与场景元素交互（E 键触发；terrain 侦查、resource 采集、trap 布设/触发） |

### 服务端 → 客户端

| 事件 | Payload | 说明 |
|---|---|---|
| `room:state` | `{roomId, creatorId, actors[], elements[], messages[], createdAt}` | 全量快照（actors 含 x/y 坐标 + elements 含库存/状态） |
| `player:joined` | `{player:{id, name, kind}}` | 增量通知 |
| `player:left` | `{playerId, kind}` | 增量通知 |
| `system:message` | `{id, type, from, fromKind, text, ts}` | 系统消息 / 聊天 |
| `command:inject` | `{action, payload}` | 外部指令广播 |
| `actor:move` | `{actorId, kind, name?, x, y, ts}` | actor 位置移动（真人或 bot） |

`actors[]` 中每项带 `kind` 字段：`'human'`（真人）或 `'bot'`（AI 控制），并含 `x`/`y` 坐标。

`elements[]` 中每项为场景元素：`{id, type, subtype, name, desc, x, y, ...}`。
- `type='terrain'`（地形，侦查返回描述）
- `type='resource'`（资源点，含 `stock`/`maxStock`，采集后 -1，归 0 后从场景移除）
- `type='trap'`（陷阱，含 `state`：`'idle'` | `'armed'` | `'triggered'`）

---

## HTTP 接口文档

### `GET /health`

健康检查。

**响应**：
```json
{ "ok": true, "uptime": 1234, "rooms": 3 }
```

### `GET /api/map`

返回全局地图元数据（所有房间共用同一片荒原）。

**响应**：
```json
{
  "ok": true,
  "map": {
    "loaded": true,
    "meta": {
      "worldName": "蒙古至吉林远古冻土荒原",
      "worldSloganZh": "凛冬荒原，无食无衣。一个原始人，向你求助。",
      "worldSloganEn": "Winter wastes all warmth and food...",
      "pixelWidth": 800,
      "pixelHeight": 496,
      "backgroundcolor": "#2B2622"
    },
    "regions": [
      { "id": 101, "name": "北境·蒙古冻土高原", "x": 0, "y": 0,   "width": 800, "height": 160, "color": "#1F1B17" },
      { "id": 102, "name": "中部·荒原过渡带",   "x": 0, "y": 160, "width": 800, "height": 160, "color": "#2B2622" },
      { "id": 103, "name": "南境·白山黑水",     "x": 0, "y": 320, "width": 800, "height": 176, "color": "#3A2F23" }
    ],
    "elementCount": 20
  }
}
```

### `GET /api/rooms`

列出所有房间（调试用，MVP 暂留）。

### `POST /api/command`

外部 JSON 指令通道（预留 MediaPipe 真人动作 / 系统消息 / 调试）。

**请求**：
```json
{
  "roomId": "ABC123",
  "action": "system:message",
  "payload": { "text": "外部指令测试" }
}
```

**响应**：
- `200 {ok:true, delivered:N}` —— N 为房内真人数量
- `404 {ok:false, error:"room_not_found"}`
- `400 {ok:false, error:"invalid_params"}`

**action 枚举**：`'system:message'` / `'broadcast'`（其余 `'set_state'` / `'player:update'` 留 TODO）

### `POST /api/bot/join`

AI bot 加入房间。

**请求**：
```json
{
  "roomId": "ABC123",
  "name": "老猎人",
  "role": "scout"
}
```

**响应**：
- `200 {ok:true, botId:"bot_xxxx", bot:{...}}`
- `404 room_not_found`
- `400 bot_limit_exceeded`（单房上限 10）

### `POST /api/bot/leave`

**请求**：`{roomId, botId}` → `200 {ok:true}` 或 `404`

### `POST /api/bot/action`

AI bot 发起动作。

**请求**：
```json
{
  "roomId": "ABC123",
  "botId": "bot_xxxx",
  "action": "speak",
  "payload": { "text": "风向变了，往南走" }
}
```

**action 枚举**：
- `speak`：说话，payload.text → 转译为房内聊天广播
- `move`：移动，payload 支持 `{x, y}`（绝对坐标）或 `{dx, dy}`（相对偏移）；服务端边界裁剪到 0..800/0..500，广播 `actor:move` 让房内 Canvas 实时移动 bot 位置点
- `interact`：与场景元素交互，payload.elementId 必填；调 `interactElement` 处理（terrain 侦查、resource 采集、trap 状态流转）；广播 `system:message`（交互文本） + `room:state`（元素状态同步）

**响应**：`200 {ok:true, delivered:N, x?, y?, result?}` 或 `400 unknown_action`

### 鉴权（占位）

所有 `/api/*` 接口解析 `Authorization: Bearer <token>` 头，MVP 阶段不校验，仅日志留痕。未来对接 AI agent 注册表与 token 校验。

---

## MVP 验收清单

- [x] `npm install` 成功无报错
- [x] `node server/index.js` 启动监听 `0.0.0.0:3000`
- [x] 页面标题、双语 Slogan、合规文案正确展示
- [x] Socket 连接成功，状态灯变绿
- [x] 可创建/加入房间，房内玩家列表实时更新
- [x] 新增/断开玩家服务器控制台输出日志
- [x] Canvas 正常渲染，预留地图绘制空间
- [x] 多浏览器同房互通，互相看到玩家
- [x] `/api/command` 外部指令通道可用
- [x] `/api/bot/*` AI bot 加入/退出/动作三接口可用
- [x] 玩家键盘 WASD / 方向键可在 Canvas 上实时移动位置点
- [x] AI bot 通过 `/api/bot/action move` 可在 Canvas 上实时移动位置点
- [x] 房间创建时从全局地图拷贝 20 个场景元素（地形/资源点/陷阱）
- [x] 玩家 E 键可与最近元素交互（侦查/采集/布设/触发）
- [x] AI bot 通过 `/api/bot/action interact` 可与场景元素交互
- [x] 围猎对局四阶段闭环：侦查足迹 → 设伏伪装 → 惊扰分割 → 成功/失败结算
- [x] 仅成功对局生成中英双语编年史记 + 四格岩画；失败仅写日志
- [x] 史记/漫画生成全程异步，逐格推送 `chronicle:update`，不阻塞结算
- [x] `/chronicle` 世界史册页展示前传编年史 + 动态史记 + 竖排四格漫画（含生成中占位、移动端适配）
- [x] LLM 无 key 时模板降级、文生图失败时 SVG 占位，全链路可用
- [x] 玩家生存状态托管：饥饿/口渴/疲劳/体温 1:1 真实时间流逝，服务器后台 tick
- [x] 生存状态不暴露数值，仅返回分段描述文案（饱腹/微饿/饥饿难忍 等）
- [x] 饥饿/口渴/疲劳/低温轻度影响惊扰成功率（失手可重试，不致死不致败）
- [x] 泉水交互饮水、浆果采集进食、狩猎成功全队补充饱腹
- [x] 前端 HUD 展示族人状态，状态不佳时高亮提示
- [x] 玩家上线时推送离线生存简报（育婴日志风格，含离线时长 + 状态变化 + 时间线 + 建议）
- [x] `generateBriefing()` 状态机接口：v1 模板 / v2 真实 AI，接口签名不变
- [x] `offlineLifeStates` 按 playerName 持久化，重启后回归仍可补算离线消耗
- [x] 简报写入房间消息历史作为邮箱存档
- [x] Docker 镜像可构建并启动
- [x] 端口环境变量 `PORT` 生效

## 玩家操作说明

进入房间后：
- **WASD / 方向键**：移动自己在荒原上的位置点（绿色高亮，带名字标签）
- **E 键**：与最近的场景元素交互（距离 ≤ 40 像素）
  - `terrain`（岩石/灌木丛/泉眼）：侦查，返回描述
  - `resource`（浆果/枯木/燧石）：采集，库存 -1，归 0 后元素从场景消失
  - `trap`（陷阱坑）：第一次布设（idle→armed），第二次触发（armed→triggered）
- **F 键 /「惊扰兽群」按钮**：对峙阶段在象群 90 步内惊扰（`hunt:startle`）
- **聊天输入框**：发消息（Enter 发送）
- **房内成员列表**：实时刷新（含分工角色；AI 成员前缀 `[AI]`）
- **Canvas**：成员位置点 + 场景元素 + 猛犸象群 + 足迹实时同步
- **族人状态 HUD**：Canvas 上方显示托管系统给出的生存感受（饱腹 / 润泽 / 疲惫 / 体温），无数值，像照顾婴儿一样自行判断

### 生存状态托管（服务器后台运行，不致死）

角色的饥饿、口渴、疲劳、体温由服务器 1:1 真实时间托管，玩家无需主动操作吃饭睡觉：

| 状态 | 流逝方式 | 恢复方式 | 极差影响 |
|---|---|---|---|
| 饱腹度 | 随时间下降 | 采集浆果、狩猎成功分食鲜肉 | 惊扰兽群易失手 |
| 润泽度 | 随时间下降 | 靠近泉眼按 E 饮水 | 惊扰兽群易失手 |
| 疲劳度 | 移动 / 交互 / 惊扰累积 | 休息时自动恢复 | 惊扰兽群易失手 |
| 体温感受 | 随所在区域变化（北境冷 / 南境暖） | 移动到温暖区域 | 低温时疲劳累积加快 |

> v1 设计原则：所有托管状态只产生轻度 debuff（惊扰失手），**不致死、不造成重大伤害**，玩家可重试。状态不显示数值，只给感受描述。

### 离线生存简报（育婴日志 / 邮箱系统）

玩家离开房间后重新加入（同名），服务器会：

1. 恢复该玩家的 life 状态
2. 按离线时长补算真实消耗（`tickLife`）
3. 生成**育婴式简报**推送给玩家"邮箱"：
   - 标题：「角色名」的生存日志 · 回归简报
   - 离线时长（如 "2 小时 15 分钟"）
   - 摘要：饱腹度 / 润泽度 / 疲劳的前后变化对比
   - 时间线：离线期间的进食、饮水、告警等事件记录
   - 建议：基于当前最差状态给出行动建议

全新玩家加入则收到"新成员入族"简报。

- **v1**：简报由规则模板生成（`source:'template'`）
- **v2**：替换为真实 AI 托管生成（`source:'llm'`），`generateBriefing()` 接口签名不变
- 简报同时写入房间消息历史，作为全员可见的邮箱存档

### 围猎远征流程（成功才写入编年史）

1. **分工**：创建/加入房间时选择角色——追踪者 scout / 工匠 crafter / 矛手 spearer / 首领 leader / 族人 member
2. **开始远征**：点「开始远征」（或 `POST /api/hunt/start`）。象群（5 头）出现于北境，荒原生成 3 处猛犸足迹
3. **侦查寻迹**（scouting）：靠近椭圆足迹按 E，辨明 2 处 → 自动进入筹备
4. **设伏伪装**（preparing）：靠近陷阱坑按 E 布设 1 处；靠近灌木丛按 E 伪装 1 次 → 自动进入对峙
5. **惊扰对峙**（confronting）：走到象群 90 步内按 F，共 3 次。兽群 平静→警觉→慌乱→被分割，自动收官结算
6. **成功结算**：触发陷阱、生成中英双语编年史记与 AI 四格岩画，可在 `/chronicle` 世界史册查看
7. **撤离**：「撤离」按钮按失败结算——仅写对局日志，**不生成史记、不生成漫画**

> 成功条件为服务端强校验（足迹≥2 + 陷阱≥1 + 伪装≥1 + 兽群 split），无法手动伪造成功。

## AI 内容生成配置

通过环境变量配置（均可选；不配置时史记走编年体模板、漫画走 SVG 岩画占位）：

| 变量 | 说明 | 示例 |
|---|---|---|
| `LLM_BASE_URL` | OpenAI 兼容服务地址 | `https://ark.cn-beijing.volces.com/api/v3` |
| `LLM_API_KEY` | API 密钥 | `xxxxxxxx` |
| `LLM_MODEL` | 模型名 | `doubao-seed-1-6-250615` |
| `IMAGE_API_URL` | 文生图接口，含 `{prompt}`/`{image_size}` 占位 | 默认 trae text_to_image |

LLM 要求输出严格 JSON `{zh, en}`；调用失败自动降级为基于真实复盘数据的模板生成（嵌入参与者、足迹/陷阱/惊扰次数、时长，非套话）。

---

## 围猎对局与编年史接口

### Socket 事件（C → S）

| 事件 | payload | 说明 |
|---|---|---|
| `room:create` / `room:join` | `{playerName, role?}` | role：scout/crafter/spearer/leader/member |
| `hunt:start` | `{}` | 开始远征（象群 + 3 足迹入场，进入 scouting） |
| `hunt:startle` | `{}` | 惊扰兽群（服务端校验 90 步距离；3 次后 split 自动结算） |
| `hunt:abort` | `{}` | 撤离，失败结算（仅日志，不生成史记/漫画） |

### Socket 事件（S → C 新增）

| 事件 | payload | 说明 |
|---|---|---|
| `room:state` | 含 `hunt` 快照 | 阶段/足迹/陷阱/伪装/惊扰进度/兽群坐标与状态 |
| `chronicle:update` | `{id, expeditionNo, zh, en, comic, ...}` | 史记文本与四格漫画逐格生成进度推送 |
| `life:briefing` | `{status, source, title, offlineDuration, timeline, summary, suggestion}` | 玩家上线时推送离线生存简报（育婴日志） |

### HTTP 接口（外部 AI / bot / 调试）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/hunt/start` | `{roomId}` 开始远征 |
| POST | `/api/hunt/startle` | `{roomId, actorId}` bot/真人惊扰兽群 |
| POST | `/api/hunt/settle` | `{roomId, result:'success'\|'failed', reason?}` 手动结算 |
| GET | `/api/chronicle` | 编年史列表（时序倒序，含漫画状态） |
| GET | `/api/chronicle/:id` | 单篇详情 |
| GET | `/chronicle` | 世界史册页面 |
| GET | `/chronicle-assets/<id>/panel-N.ext` | AI 生成漫画静态资源 |

bot 完整参与围猎：`/api/bot/join`（带 role）→ `/api/bot/action move` 靠近足迹/陷阱/兽群 → `/api/bot/action interact` 侦查/设伏/伪装 → `/api/hunt/startle` 惊扰。

### 内容流水线（成功对局，异步不阻塞结算）

```
settle success
  → hunt.buildReplay()        四阶段结构化复盘（eventLog：phase/scout/trap/camouflage/startle/herd/settle）
  → chronicle 条目 pending 入库（远征编号自增，.data/chronicles/meta.json）
  → ai.generateChronicle()    LLM（OpenAI 兼容）双语史记，失败降级模板
  → ai.buildComicPanels()     固定四格：侦查寻迹/地形设伏/惊扰对峙/收官存续
  → ai.fetchPanelImage() ×4   trae 文生图，失败逐格 SVG 岩画占位
  → 逐格广播 chronicle:update，全部落盘
```

归档目录（均被 .gitignore / .dockerignore 排除）：

```
server/.data/
├── rooms/<roomId>.json          # 房间状态（含 hunt/eventLog）
├── chronicles/
│   ├── meta.json                # 远征编号自增
│   ├── <chr_id>.json            # 史记条目（中英正文 + 四格状态 + 复盘摘要）
│   └── images/<chr_id>/panel-1..4.<png|svg>
└── hunt-logs/<huntId>.json      # 失败对局简易日志
```

失败对局仅写 `hunt-logs`，不产生编年史条目；进程重启后史记与漫画自动恢复（生成中断的条目标记 `interrupted`）。

---

## 边界与约束

- **不做账号登录、不做数据库、不接 MediaPipe、不做复杂战斗逻辑**（MVP 范围已锁定）
- 内存为主存储：进程重启时通过 persist.js 从 `server/.data/rooms/<roomId>.json` 恢复 房间状态（bots/elements/messages）
- 地图元数据不持久化（`server/map.json` 是静态文件，所有房间共用）
- 闲置房间 30 分钟自动清理（仅清内存，不删持久化文件）
- 单房间 bot 上限 10，防止 AI agent 失控灌满
- 消息历史单房保留 100 条，滚动丢弃最早项
- **生存状态 v1 边界**：仅房间内有效，玩家离开房间后状态不保留（不做跨会话生命周期）；不致死、不永久消亡（v2 引入）
- **算力约束**：单进程 Node.js 内存架构，单房间建议 ≤12 人（匹配 MD3 小队 5-12 人），全服并发约 1000-3000 玩家

## 全局地图架构

### 设计原则
- **真实地理一致性**：所有房间共用同一片荒原地图（蒙古至吉林远古冻土带），玩家可累积地图记忆
- **Tiled 兼容 JSON**：`server/map.json` 可由 Tiled 地图编辑器导入/导出，支持 objectgroup / properties / 坐标系
- **静态地图 vs 房间状态**：地图文件不变，房间内元素状态独立演化

### 地理分区（按 y 轴分布）
| 分区 | y 范围 | 颜色 | 风格 |
|---|---|---|---|
| 北境·蒙古冻土高原 | 0-160 | 深岩灰 | 多岩石、泉眼稀少 |
| 中部·荒原过渡带 | 160-320 | 赭石暗 | 灌木、浆果、陷阱坑 |
| 南境·白山黑水 | 320-496 | 赭石棕 | 水源、燧石、深坑 |

### 修改地图
直接编辑 [server/map.json](file:///e:/code/TheMUDonStone/server/map.json)。重启服务即生效。也可用 Tiled 地图编辑器打开 `map.json` 修改后保存。

## 房间状态持久化

### 设计目标
进程重启后玩家可凭 roomId 重新加入，元素库存/陷阱状态/消息历史保留；地图元数据本身不持久化。

### 存储路径
`server/.data/rooms/<roomId>.json`（运行时目录，已被 .gitignore 与 .dockerignore 排除，不进版本库）

### 写入策略
- **debounce 500ms**：多次快速变更合并为一次写入
- **优雅关闭**：SIGINT/SIGTERM 时 `persist.flushAll()` 立即落盘所有内存中的 房间

### 持久化字段
| 字段 | 是否持久化 | 说明 |
|---|---|---|
| roomId / createdAt / lastActiveAt | 是 | 房间元数据 |
| creatorId | 是（仅记录） | socket.id 重启后失效 |
| bots | 是 | 外部 AI 控制实体，含 x/y 位置 |
| elements | 是 | 元素库存/陷阱状态演化 |
| messages | 是 | 聊天与系统消息历史（cap 100） |
| players | 否 | socket.id 会话级别，重启后所有人需重新加入 |

### 触发持久化的事件
所有 房间状态变更后调 `persist.saveDebounced(roomId)`：
- `room:create` / `room:join` / `room:leave` / `disconnect`
- `botJoin` / `botLeave` / `botAction`（speak/move/interact）
- `chat:message` / `player:interact`
- `player:move` 不持久化（真人不存盘）

> 部分内容可能由 AI 生成
