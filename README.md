# The Mud on Stone｜石上泥痕

> 史前绝境生存 · 文字多人在线表演 MUD

**中文 Slogan**：凛冬荒原，无食无衣。一个原始人，向你求助。
**English Slogan**：Winter wastes all warmth and food. A primitive soul begs for survival.

---

## 项目简介

这是一款**古早风格的文字 MUD（Multi-User Dungeon）**游戏，设定在旧石器时代晚期的远古冻土荒原（蒙古至吉林）。玩家以文字指令在共享荒原上求生，体验原始人面对严酷自然环境的生存挑战。

### 核心特色

- **共享世界**：单一全局世界，所有玩家同处一片荒原（2400×1488 像素，约 12×7.4 km）
- **真实生存系统**：饥饿、口渴、体温、年龄、睡眠、健康 1:1 真实时间流逝
- **托管系统**：支持在线托管与离线托管，离线角色由 caretaker 接管照看
- **动态生态**：猛犸象群迁徙、季节更替、资源荣枯
- **完整工艺链**：从采集原料到打制石斧、石矛、衣物、建造营地
- **社会系统**：命名系统、部落分工、知识库/工作室、编年史

---

## 技术架构

| 层级 | 技术 |
|------|------|
| 后端 | Node.js + Express + Socket.IO |
| 前端 | HTML/CSS/JavaScript（原生） |
| 存储 | JSON 文件持久化（`.data/` 目录） |
| 部署 | Docker |

---

## 快速启动

### 本地开发

```bash
# 克隆仓库
git clone <仓库地址>
cd the-mud-on-stone

# 安装依赖
cd server && npm install
cd ../client && npm install  # 如需构建工具

# 启动服务器（默认端口 3000）
cd ../server
node index.js
```

### Docker 部署

```bash
docker build -t mud-stone .
docker run -d -p 3000:3000 -v mud-data:/app/server/.data mud-stone
```

---

## 核心模块

| 模块 | 路径 | 功能说明 |
|------|------|----------|
| `server/world.js` | `server/` | 世界主逻辑、指令分发、玩家管理 |
| `server/fauna.js` | `server/` | 兽群生态、猛犸象行为、落坑判定 |
| `server/life.js` | `server/` | 角色生命系统、状态计算 |
| `server/caretaker.js` | `server/` | 离线托管、自动生存决策 |
| `server/neuron/` | `server/neuron/` | 神经元系统、AI 行为驱动 |
| `server/construction.js` | `server/` | 建造系统、陷阱施工 |
| `server/civilization.js` | `server/` | 文明阶段管理、时代演进 |
| `server/knowledge.js` | `server/` | 统一知识层、知识生命周期 |
| `server/workshop.js` | `server/` | 知识库/工作室、研究系统 |
| `server/naming.js` | `server/` | 命名系统、称呼与认领 |
| `server/chronicle.js` | `server/` | 编年史系统、四格漫画生成 |
| `client/app.js` | `client/` | 前端主逻辑、Socket 通信 |

---

## 游戏指令示例

```
# 基础移动
向东 走 1 小时
向西 走 托管

# 观察与探索
观察
踏勘
观察兽迹
探查水源
瞭望

# 采集与生存
找吃的
找水
采集
捕鱼

# 制造工艺
制作石片
制作石斧
制作石矛

# 狩猎
分工 滚石组
呐喊
投掷石块

# 社交
说 你好
请教 辨食
转职 矛手
```

完整指令集见 `docs/mud-commands.md`

---

## 配置文件

主要配置入口：`server/config.js`

关键配置项：
- `hosting.policy`：托管策略（`sustain` / `protect` / `harsh`）
- `partyFactor`：围猎人数曲线
- `eraUnlocked`：文明门禁解锁条件

---

## 目录结构

```
├── server/                 # 后端源码
│   ├── commands/          # 指令模块
│   ├── neuron/            # 神经元系统
│   ├── _verify/           # 验证测试
│   ├── index.js           # 入口
│   └── config.js          # 配置
├── client/                # 前端源码
│   ├── app.js             # 主程序
│   ├── style.css          # 样式
│   └── workshop.*         # 知识库界面
├── docs/                  # 开发文档
├── tools/                 # 工具脚本
├── Dockerfile             # Docker 配置
└── README.md              # 本文件
```

---

## 开发文档索引

| 文档 | 说明 |
|------|------|
| `docs/21-README-架构与核心机制.md` | 架构总览、核心机制 |
| `docs/22-README-接口契约.md` | Socket.IO、HTTP 接口 |
| `docs/23-README-部署运维与约束.md` | 部署、Docker、运维 |
| `docs/mud-commands.md` | 完整指令全集 |
| `docs/00-服务器史诗/` | 史诗路线图、线下运营 |
| `docs/30-网游合规checklist与时间线` | 版号/ICP/防沉迷 checklist 与参考时间线 |
| `docs/31-计费模型与容量规划` | 容量档位、点卡/月卡成本结构、盈亏平衡框架 |
| `docs/32-统一知识层-C1知识项模型与C2接口` | 知识项/载体/传播/灭失四阶段模型与读接口 |
| `docs/33-匿名神经元训练数据回流管道-F3` | 匿名回流四约束（单独授权/去标识化/默认关闭） |
| `docs/34-代差战斗模型数值表` | 文明代差五档与地形/季节/士气修正 |
| `docs/35-L4校正闭环与C1知识项接口-D2` | 玩家行为 L0–L4 聚合与校正闭环 |
| `docs/36-统一知识层-C2三大对象接入映射` | 象群/部落/战役三对象接知识层映射 |
| `docs/37-纪元推进与老服生命周期-D1D3待拍板方案` | 纪元推进参数化与老服轮回计划 |
| `docs/38-AI主任务与线索计划表-v2` | v2 任务派发依据（G/H/I 主线索） |

---

## 许可证

本项目仅供学习与研究使用。游戏内所有生存剧情均为艺术虚构演绎。

---

## 姊妹篇

**燕歌行·春秋**（chunqiu）：春秋燕国题材，共享同一套架构血统——单一共享世界、1:1 真实时间、离线托管、编年史。