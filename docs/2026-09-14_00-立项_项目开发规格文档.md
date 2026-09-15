# The Mud on Stone｜石上泥痕 \- 项目开发规格文档

# \[spec\.md\]\(spec\.md\)（直接复制给 Trae，Builder 读取这份 Markdown 开发服务端 \+ Web 前端）

> 项目名：The Mud on Stone｜石上泥痕
> 类型：史前绝境生存・文字多人在线表演 MUD，\[Node\+Express\+Socket\.IO\]\(Node\+Express\+Socket\.IO\)
> 
> 

```markdown
# The Mud on Stone｜石上泥痕 - 项目开发规格文档
## 1 项目概述
### 1.1 项目信息
- 项目英文名：The Mud on Stone
- 项目中文名：石上泥痕
- 品类：史前绝境生存 · 文字多人在线表演MUD
- Slogan（双语固定）
中文：凛冬荒原，无食无衣。一个原始人，向你求助。
英文：Winter wastes all warmth and food. A primitive soul begs for survival.

### 1.2 世界观合规文案（页面固定展示）
本作品为旧石器时代晚期虚构生存表演内容，场景设定于蒙古至吉林远古冻土荒原。猛犸象为已灭绝史前古生物，所有生存剧情均为艺术虚构演绎，仅还原远古人类绝境求生的族群生存逻辑，绝不鼓励、复刻现实野生动物捕猎行为。

### 1.3 技术栈
- 后端：Node.js + Express + Socket.IO，内存存储游戏状态（MVP阶段不使用数据库）
- 前端：原生HTML / CSS / JavaScript + Canvas，无前端框架
- 监听地址：`0.0.0.0:3000`，适配Trae云端预览访问
- 通信：Socket.IO实时双向通信，用于玩家房间、游戏事件推送

### 1.4 目录结构（强制）
```

TheMudOnStone/
├── server/
│   ├── index\.js        \# 服务入口，express \+ \[socket\.io\]\(socket\.io\)
│   ├── game\.js         \# 游戏状态、房间管理逻辑
│   └── package\.json    \# 依赖：express, \[socket\.io\]\(socket\.io\)
├── client/
│   ├── index\.html      \# 网页首页
│   ├── style\.css
│   └── app\.js          \# socket 前端连接、canvas 绘制、页面交互
└── \[README\.md\]\(README\.md\)           \# 项目启动说明

```Plain Text
## 2 MVP开发范围（本期只做下面功能，不额外扩展）
### 2.1 后端 server
1. Express托管client静态网页。
2. Socket.IO服务，监听客户端连接/断开。
3. 房间基础管理：创建房间、玩家加入房间、记录玩家列表。
4. 内存保存房间状态，每个房间独立。
5. 客户端连接、进入房间时，控制台打印日志。
6. 接收外部JSON指令（预留接口，后续本地MediaPipe动作脚本推送指令）。

### 2.2 前端 client/index.html
1. 页面标题：`The Mud on Stone｜石上泥痕`
2. 页面顶部展示双语Slogan，世界观合规小字。
3. 连接状态指示器：灰色=未连接；绿色=已连接。
4. Canvas画布，预留绘制荒原地图，当前空白。
5. 房间操作区：创建房间、输入房间号加入房间。
6. 玩家列表区域：显示当前房间内所有玩家。
7. 文字消息面板，展示系统事件文本。
8. 页面样式简洁，岩画/荒原低饱和风格。

### 2.3 非本期范围（禁止开发）
- 不做账号登录
- 不做数据库持久化
- 不实现MediaPipe摄像头识别（识别脚本放在本机Windows，不属于本Web项目）
- 不做复杂游戏战斗逻辑，只搭建基础房间框架

## 3 代码规范
1. 所有JS代码增加中文注释。
2. 服务监听必须写 `0.0.0.0`，不能写 `127.0.0.1`，满足Trae预览。
3. 代码风格简洁，不要引入额外第三方库。
4. 启动命令：`node server/index.js`
5. 自动安装依赖：`npm install express socket.io`

## 4 验收清单（全部满足才算完成）
- [ ] 执行npm install成功，无报错
- [ ] node server/index.js 启动成功，监听0.0.0.0:3000
- [ ] 打开预览网页，页面标题、双语Slogan、合规文案正确展示
- [ ] 页面Socket连接成功，状态灯变为绿色
- [ ] 可以创建房间、加入房间，房间内玩家列表实时更新
- [ ] 新增/断开玩家，服务器控制台输出日志
- [ ] Canvas画布正常渲染，预留地图绘制空间
- [ ] 多浏览器打开预览链接，可以进入同一个房间，互相看到玩家

## 5 交付要求
按照上面目录结构生成全部文件；代码附带中文注释；完成依赖安装并启动服务；提供可访问预览链接。
```

## 使用方法

1. 把上面整段 Markdown 全部复制。

2. 打开 Trae，新建项目，进入**Builder 模式**。

3. 粘贴进去，直接执行。Trae 会读取这份 \[spec\.md\]\(spec\.md\)，自动创建目录、生成前后端代码、安装依赖、启动服务。

> 如果你想，我还可以单独输出一份 `README.md` 一并放入项目根目录。
> 确认：直接把这段完整内容丢进 Trae Builder 开始构建吗？
> 
> 

> （注：部分内容可能由 AI 生成）
