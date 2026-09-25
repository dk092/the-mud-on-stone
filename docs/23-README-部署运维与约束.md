# README 拆分 · 部署运维与边界约束（原 README §七~§十一）

> **本文档由 `README.md` 拆分而来（2026-09-25）**，内容与拆分前一致，仅结构调整。
> **给 AI 的阅读须知（防止遗漏）**：
> - 涉及**部署/启动/上线/运维/环境变量/AI 内容配置**时必读本文档；
> - 覆盖：**边界与约束**（§七，不可越界的设计约束）、**技术栈**（§八）、**本地启动**（§九，含环境变量一览）、**Docker 部署**（§十，含上线前必须确认的三件事）、**AI 内容生成配置**（§十一）；
> - ⚠️ 上线前**必须**核对 §十 的"三件事"（数据卷 / 单实例锁 / 后台令牌），否则丢数据 / 分裂世界 / 后台裸奔；
> - 对应代码：`Dockerfile` / `server/index.js` / `server/config.js` / `server/lock.js` / `server/store.js`。

---

## 七、边界与约束

- **单一共享世界**：所有玩家同处一片荒原，**无房间概念**（房间是早期误解，相关代码已废弃）。
- **不做账号登录、不做数据库、不接 MediaPipe、不做复杂战斗逻辑**（范围已锁定）。
- **托管按策略处置，不再是恒定保命（v0.5.1 改写第 6 条铁律）**：`config.hosting.policy` 三档——**`sustain`（默认）** 离线照常消耗、族人自动就近取用粮仓 / 冻窖，**粮尽即真死**；`protect`（旧基线，绝不致死，测试服 / 新手期）；`harsh`（与在线同权）。**不许在业务代码里写死托管行为**。在线被 neglect 同样会死（饥渴 / 暴露 / 病痛 / 寿终，v0.3.0 落地的生老病死全模型）。
- **跨会话持久化**：角色、资源、兽群、生态、编年史均落盘 `.data/`，重启恢复。
- **算力约束**：单进程 Node.js，全服并发约 1000–3000 玩家，单世界建议 ≤ 数十名活跃族人。
- 闲置角色由 caretaker 托管（不删档）；消息类仅前端会话级，不持久化。

---

## 八、技术栈

- **后端**：Node.js + Express + Socket.IO（内存为主，世界状态持久化到 `.data/`）
- **前端**：原生 HTML / CSS / JavaScript（文字终端 + 地图 Canvas 叠层，无前端框架）；`client/device.js` 做 phone / tablet / desktop 三档识别与布局分流（桌面双栏常驻侧栏，手机单栏 + 底部 tab + 抽屉）
- **通信**：Socket.IO 文字指令 + HTTP REST（只读查询 / 史册 / 生态）
- **地图**：Tiled 兼容 JSON（`server/map.json`），所有玩家共用同一片荒原；含 `regions` / `elements` / `landmarks` / `fauna` 四图层（元素层 64 个对象，含 7 岩洞 + 采集点 / 资源点；另有 6 地标、5 兽群、4 区域）
- **AI 内容生成**：可配置 OpenAI 兼容 LLM（中英双语文史，无 key 时模板降级）+ 文生图四格岩画（失败 SVG 占位降级）

---

## 九、本地启动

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

通过环境变量 `PORT` 指定（腾讯云 Cloud Run / TKE 注入时自动适配）：

```bash
PORT=8080 node server/index.js
# 监听 http://0.0.0.0:8080
```

### 环境变量一览

| 变量 | 作用 | 缺省 |
|---|---|---|
| `PORT` | 监听端口 | `3000` |
| `MUD_DATA_DIR` | **数据根目录**（角色档案 / 粮仓 / 兽群 / 编年史 / 逝者名录都在这） | `server/.data` |
| `MUD_ADMIN_TOKEN` | 运营后台令牌（**生产必设**） | 未设 ⇒ 见 §六之二 |
| `MUD_ADMIN_DISABLE` | 设 `1` ⇒ 整个后台不挂载 | 未设 |
| `MUD_ALLOW_MULTI` | 设 `1` ⇒ 跳过单实例锁（**仅供验证/排障，生产别开**） | 未设 |

> ⚠️ **单实例锁**：启动时会在 `MUD_DATA_DIR` 写 `instance.lock`。若同一数据目录已有活着的进程，本进程**拒绝启动并 exit 1**（世界态是进程内存单例，两个进程 = 两片互相覆盖的荒原）。`kill -9` 留下的陈旧锁会被自动接管。
> ⚠️ **验证脚本也要带 `MUD_DATA_DIR`**（指向临时沙箱），否则会写到真实存档上——这是本项目的老纪律，见 AGENTS.md §3.3。

---

## 十、Docker 部署

```bash
# 构建镜像
docker build -t the-mud-on-stone .

# 启动容器（⚠️ 必须把持久目录挂到 /app/server/.data，否则重新部署即丢数据）
docker run -d --name the-mud -p 3000:3000 \
  -v /srv/mud-data:/app/server/.data \
  -e MUD_ADMIN_TOKEN=<强随机串> \
  the-mud-on-stone

# 自定义端口（云平台注入 PORT 时）
docker run -d -e PORT=8080 -p 8080:8080 -v /srv/mud-data:/app/server/.data the-mud-on-stone
```

容器健康检查端点：`GET /health` 返回 `{ ok, players, online, offline, herds, ts }`。

### ⛔ 上线前必须确认的三件事（否则会丢数据 / 分裂世界 / 后台裸奔）

1. **数据落在持久存储上**。整片荒原都在 `/app/server/.data`（镜像已 `VOLUME` 声明，`MUD_DATA_DIR` 也指向它）。把宿主/云盘目录挂到该路径；云平台（Cloud Run / TKE）需挂持久卷（CFS / PVC）。**不挂 = 每次重新部署都重置世界。**
2. **实例数上限锁死为 1**（关闭自动扩缩）。世界态是进程内存单例，起两个实例就是两片各跑各的荒原——`server/lock.js` 会在第二个进程启动时**拒绝并退出**，但别指望它替你点云平台的控制台。
3. **设 `MUD_ADMIN_TOKEN`**（强随机）。未设时后台会退化为"一次性令牌"模式（fail-closed，令牌打进启动日志）；生产上日志可能外发，所以要显式配置。

> 细则与验收动作见仓库根 `上线检查报告-2026-09-23.md`。

### 数据备份（建议）

`.data` 是全部世界状态且无法从代码再生。定时快照即可（不必上数据库）：

```bash
cp -r /srv/mud-data /srv/mud-backup/$(date +%F)/    # 保留 ≥ 7 天
```

另外每份存档的写入都走 `server/store.js` 的原子替换：写入中途被杀**不会**留下半截文件；万一读到坏档，会被另存为 `<file>.<时间戳>.corrupt` 并打日志（不再静默归零）。

### 腾讯云部署（Cloud Run 推荐，容器化）

1. 将本仓库推送到 GitHub（含 Dockerfile）。
2. 腾讯云控制台 → 云函数 / Cloud Run → 新建服务。
3. 部署来源选「代码仓库」→ 关联 GitHub → 选择本仓库。
4. 构建方式：使用仓库根目录的 `Dockerfile`。
5. 端口配置填 `3000`；如需自定义，在环境变量设 `PORT`。
6. 开启「公网访问」，访问 `https://<分配域名>` 即可多人进入同一片荒原。

---

## 十一、AI 内容生成配置

通过环境变量配置（均可选；不配置时史记走编年体模板、漫画走 SVG 岩画占位）：

| 变量 | 说明 | 示例 |
|---|---|---|
| `LLM_BASE_URL` | OpenAI 兼容服务地址 | `https://ark.cn-beijing.volces.com/api/v3` |
| `LLM_API_KEY` | API 密钥 | `xxxxxxxx` |
| `LLM_MODEL` | 模型名 | `doubao-seed-1-6-250615` |
| `IMAGE_API_URL` | 文生图接口，含 `{prompt}`/`{image_size}` 占位 | 默认 trae text_to_image |

LLM 要求输出严格 JSON `{zh, en}`；调用失败自动降级为基于真实复盘数据的模板生成（嵌入参与者、足迹/陷阱/惊扰次数、时长，非套话）。

---

