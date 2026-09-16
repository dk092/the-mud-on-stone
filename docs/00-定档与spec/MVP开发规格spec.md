# MVP 开发规格（直接交给 Trae Builder）

> ⚠️ **已过期（2026-09-16 标注）**：本文描述的是早期"**多人独立房间 + Canvas 实时位置**"路线的 MVP，该路线经确认为对古早 MUD 形态的**理解错误**，已废弃。
> 当前实际架构为**单一共享世界**（`world.js` + `caretaker.js` + `fauna.js` / `ecology.js` / `explore.js`），其对应的 `server/game.js`（房间管理）、`hunt.js`、`persist.js` **已于 v0.3.1 物理删除**。
> **现行依据**：`README.md`（v0.3.1）与 `00-定档与spec/进度检查-2026-09-16.md`；本文仅作历史追溯保留。

> 项目名：The Mud on Stone｜石上泥痕
> 类型：史前绝境生存 · 文字多人在线表演 MUD
> 技术栈：Node + Express + Socket.IO
> 定名 / Slogan / 合规文案以 `../00-定档与spec/项目定档.md` 为准，不在此重复。

## 1 项目概述

### 1.1 技术栈

- 后端：Node.js + Express + Socket.IO，内存存储游戏状态（MVP 不使用数据库）
- 前端：原生 HTML / CSS / JavaScript + Canvas，无前端框架
- 监听：`0.0.0.0:3000`，端口走 `PORT` 环境变量
- 通信：Socket.IO 实时双向通信

### 1.2 目录结构（强制）

```
TheMudOnStone/
├── server/
│   ├── index.js        # 服务入口，express + socket.io
│   ├── game.js         # 游戏状态、房间管理逻辑
│   └── package.json    # 依赖：express, socket.io
├── client/
│   ├── index.html      # 网页首页
│   ├── style.css
│   └── app.js          # socket 连接、canvas 绘制、页面交互
└── README.md           # 启动说明
```

## 2 MVP 开发范围（本期只做这些，不额外扩展）

### 2.1 后端

1. Express 托管 client 静态网页。
2. Socket.IO 服务，监听连接 / 断开。
3. 房间基础管理：创建、加入、玩家列表。
4. 内存保存房间状态，每房间独立。
5. 连接、进房时控制台打印日志。
6. 接收外部 JSON 指令（预留接口，后续接本机 MediaPipe 动作脚本）。

### 2.2 前端 `client/index.html`

1. 页面标题：`The Mud on Stone｜石上泥痕`。
2. 顶部展示双语 Slogan + 世界观合规小字。
3. 连接状态灯：灰=未连接，绿=已连接。
4. Canvas 画布，预留荒原地图绘制。
5. 文字消息面板：展示系统事件。
6. 岩画 / 荒原低饱和风格。

### 2.3 非本期范围（禁止开发）

- 不做账号登录
- 不做数据库持久化
- 不实现 MediaPipe 摄像头识别（识别脚本放在本机 Windows，不属于本 Web 项目）
- 不做复杂战斗逻辑，只搭基础房间框架

## 3 代码规范

1. 所有 JS 加中文注释。
2. 监听必须写 `0.0.0.0`，不能写 `127.0.0.1`。
3. 不引入额外第三方库。
4. 启动命令：`node server/index.js`。
5. 安装依赖：`npm install express socket.io`。

## 4 验收清单

- [ ] `npm install` 成功无报错
- [ ] `node server/index.js` 启动成功，监听 0.0.0.0:3000
- [ ] 预览页标题、双语 Slogan、合规文案正确展示
- [ ] Socket 连接成功，状态灯变绿
- [ ] 可创建 / 加入房间，玩家列表实时更新
- [ ] 玩家进出，服务端控制台打日志
- [ ] Canvas 正常渲染，预留地图区
- [ ] 多浏览器可进同房互见玩家

## 5 交付要求

按目录结构生成全部文件；代码带中文注释；完成依赖安装并启动；提供可访问预览链接。
