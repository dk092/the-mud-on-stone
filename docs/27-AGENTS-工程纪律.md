# AGENTS 拆分 · 工程纪律（原 AGENTS.md §1.5 / §2 / §2.1 / §3 / §3.5 / §4）

> **本文档由 `AGENTS.md` 拆分而来（2026-09-25）**，内容与拆分前一致，仅结构调整。
> **给 AI 的阅读须知（防止遗漏）**：
> - 本文是**工程 / 代码施工纪律**：写代码、切大文件、落盘、加定时器、写验证器之前**必读**；
> - 覆盖：**§1.5 神经元施工纪律**（改 `neuron/` 或 `schemes.js` 前必读）、**§2 目录约定**、**§2.1 大文件分割纪律**（超 1500 行 / 80 KB 必须切）、**§3 临时文件与数据卫生**（含 §3.4 落盘纪律、§3.5 运行架构纪律：调度 / 审计 / 快照）、**§4 验证脚本规范**；
> - 设计层铁律见 `docs/26-AGENTS-设计铁律与判据.md`；提交流程见 `docs/28-AGENTS-协作流程.md`；收工自检清单在 `AGENTS.md` 末尾。

---

## 1.5 神经元施工纪律（改 `neuron/` 或 `schemes.js` 前必读）

> 为什么写在 AGENTS.md：神经元引擎的数值行为**不直观**，凭直觉配权重几乎必错。
> 展开（公式推导 + 实测数字 + 14 个 neuron 全表 + 历史退化记录）见 `docs/03-神经中间件/神经元引擎已知的动力学退化-2026-09-22.md`。
> **2026-09-22 晚间（v0.7.5）引擎换成率模型（A 方案）＋门控**，以下纪律已按新语义重写——旧版"单驱动原则"是旧引擎的补丁，已废。

1. **先分清"驱动力"与"前提条件"**（这是新引擎最重要的一条）：
   - `weights` = **驱动力**（越大越想）。率模型的 tanh 饱和天然抑制"任一项非零就触发"，所以允许配多个正权重；
     但必须能回答两个问题：**主项单独满标度时该触发吗**？**所有项一起满标度时会越级吗**？
   - `gates` = **前提条件（许可）**：`{ dendriteKey: 最小门限 }`，任一门未开 ⇒ 目标电位回静息、**不可能** firing。
     凡是"没有 X 就不该起这个念头"的（不渴不找水 / 没兽群不设陷阱 / 无肉不加工 / 附近没芽不想种），
     一律写成 `gates`，**不要**用正权重表达——线性相加会把"许可"变成"需求"
     （反例：`water_seeker` 只喂 `HOSTED=100` 曾把膜电位推到 74、让"不渴的被托管者"去喝水）。
   - 要表达"程度"，改 **dendrite 的归一化输出**，不要靠叠权重。
2. **率模型三条公式**（`E_inf = 100·tanh(drive / driveScale)`；`driveScale` 缺省 = 正权重之和 × 35）：
   - 目标电位有界于 (−100, 100)；`decay` 是**时间常数** `τ = 1/decay`（不再是"损失率"）。短步长只走一小段，别再用 10s 断言饱和。
   - **等效门槛**：`firing ⟺ drive ≥ atanh(threshold/100) × driveScale`
     （`fire_guard` ≈ 25.8；旧式是 `threshold × decay = 0.325`，几乎"有驱动就触发"）。
   - **`strength` 已归一化**：`(E − θ) / (100 − θ) × 100` ⇒ 分档恢复可达（旧式上限 `110 − θ` 已废除）。
     新增分级 axon 前，确认最高档在"正权全满"时够得着（跑 `_verify_neuron_core.js` [9]）。
3. **"需求度"符号**：`HUNGER / THIRST / SLEEP / HEALTH` 这类"越低越需要"的量，
   dendrite 输出的是**需求度**（= 100 − 满足度/健康度），配**正**权重。
   "满足度 + 负权"是错的：负权只能抑制、**不能驱动**（N1 与 SLEEP/HEALTH 都栽在这）。
4. **时间与频率**：`minIntervalMs` 只是"多久 step 一次"，被跳过的 tick 时间由 `pendingDtSec` 攒着补回（N3b 已修）；
   休眠期（信号与膜电位都 < 10）**有意丢弃时间**。动这两处前先跑 `_verify_neuron_integration.js` §6。
5. **验证要打在生成端**：`pickFor` 这类映射表用**人造 strength** 直测，永远测不到"输入是怎么来的"——
   N3a 就是这样藏了一整版。改 neuron 必跑 `_verify_neuron_core.js` 的 [9][10][11][12]。
6. **测 graph 时每轮要重填信号**：`NeuronGraph.tick` 每轮末尾清空信号缓存，
   故此必须像生产（`world.js`）那样**每 tick 重建信号**；且步长用生产频率（如 600s），别用 1s 小循环期待饱和。

---

## 2. 目录约定（东西放哪儿）



| 内容 | 位置 | 说明 |
|---|---|---|
| 服务端逻辑模块 | `server/*.js` | 单一职责，**避免循环依赖**；`world.js` 是主脑 |
| 可复现验证脚本 | `server/_verify/_verify_<主题>.js` | 断言式；见第 4 节 |
| 试玩 / 演示脚本 | `tools/` | 如 `tools/playthrough.js`，其输出（对话框）也放这里 |
| 设计文档 | `docs/<编号-分类>/<名>-<日期>.md` | 新设计走 `docs/`，别只写进代码注释 |
| 运行时数据 | `server/.data/` | **绝不手改、绝不提交**，由代码再生（见第 3 节） |
| 项目记忆 | `.workbuddy/memory/YYYY-MM-DD.md` | 追加式；重大决策/踩坑写这里 |

### 2.1 大文件分割纪律（2026-09-24 起 · **超线就必须切，不许继续堆**）

- **单文件上限：1500 行 / 80 KB。** 2026-09-24 切分后的现状（本次共 12 刀）：
  | 文件 | 切分前 | 现在 | 分片 |
  |---|---|---|---|
  | `world.js` | 7524 行 · 412 KB | **5450 行 · 293 KB** | `worldMedical` / `worldScout` / `worldHostingTick` / `worldHide` / `worldFireTravois` / `worldOps` / `worldCraftQuery` / `worldTick` / `worldConflict` |
  | `fauna.js` | 2498 行 · 109 KB | **2124 行 · 95 KB** | `faunaTrapped` / `faunaPosture` / `faunaSpear` |

  ⚠️ **两个都还在超线**——剩下的部分全是内耦合的（见下面"止损线"），靠切分到不了 1500。
  `construction.js`(1349) / `life.js`(1261) / `index.js`(834) 接近上限，加功能前先看一眼。
- **一次只切一个域**，切完**立刻**跑全套 `_verify` 确认 0 FAIL，再切下一个
  （⚠️ 全套约 4 分钟且前台会超时 ⇒ 后台跑：`for f in _verify/_verify_*.js; do node "$f"; done`）。
- **`world.js` 的对外 `module.exports` 形状一个字段都不能变**——`_verify` 是直接打在导出面上的；
  切出去的模块由 `world.js` 装配并**原样再导出**（先切内部、最后再考虑动导出面）。
- **先切依赖最少的**（会话报告 / 医疗 / 维修），把互相引用最多的（狩猎簇 5484–6429，约 945 行）留到最后。
- 切前先确认目标域**没有**已存在的同名模块（`commands/` 下已有 17 个、`report.js` / `carcass.js` / `smoke.js` /
  `transport.js` 都可能与之重叠）——**别切出第二个真相源**。
- 蓝图与行号见 `docs/00-定档与spec/新架构适配评估与开发思路-2026-09-24.md` §五（行号会漂，切完同步更新）。
- ★ **止损线：`world.js` 降到 ~5000 行就收手**（2026-09-24 定）。继续切的边际收益递减，
  而**注入清单带来的新增耦合在上升**——为了降行数而制造更隐蔽的耦合不划算。
  **现状（2026-09-24 收手时）**：`world.js` 5450 行、`fauna.js` 2124 行。
  剩下的候选已全是有真实内部调用者的（围猎分工 / 战利品分配 / 拖架联动 / 象群生命周期 / 外来迁徙 /
  姿态内部机制…），再切要么得先解开内耦合、要么只能搬 20~40 行的单例 ⇒ **本轮到此为止**。
  ⛔ **枢纽原语不搬**：`observe`(×119) / `savePlayer`(×96) / `inCave`(×36) / `addFoodToBag`(×16) /
  `leaveWorld`(×15) / `spoilOpts`·`startCraft`(×13) / `isVeteranScout`(×12) / `storeAt`(×12) /
  `hostingPolicyFor`(×11) —— 它们是 world.js 的标准库，搬走等于全文件改名。
  ⛔ **单例（20~40 行的）零耦合函数不搬**：那会得到 15+ 个小模块和 15 份注入清单，
  **找东西比一个分节清晰的大文件更难**。只搬"整节干净 + 3 个函数以上"的簇。
  量化与完整论证见 `docs/00-定档与spec/world.js 剩余切分-难点方案与成本评估-2026-09-24.md`。
- ✅ **注入清单守卫已落地**：`server/_verify/_verify_injection_guard.js`。
  它自动发现分片并对每个分片断言三件事：① 不 `require` 主文件（防成环）；
  ② `deps` 解构清单里的每个名字在主文件里确有**顶层声明**（含 `const { a, b } = require(...)` 这种多行解构）；
  ③ 主文件的调用点**真的传了**这些名字。
  **新增主文件只改文件里的 `PAIRS` 表一处**（现为 `world.js` / `fauna.js`），断言逻辑不用动。
  ⚠️ 写这类静态守卫必须**先剥注释再匹配语法**，并且**反向验证过**（临时塞一个假依赖进去，确认它真的会红）
  ——没验证过的守卫＝假绿灯，比没有更糟。

- ★ **两个"陷阱级"判断，切之前必看**：
  1. **"零耦合"要验第二遍**：函数全文出现 2 次（定义 + 1 处引用）≠ 干净——
     那 1 处引用可能是**真实内部调用者**，也可能是**导出表**。
     判据是 `该引用行号 >= module.exports 行号`，不是出现次数。（本轮靠这条拦下了 `hostAllocate` /
     `stopAllocate` / `tickAllocate` / `parseTenths` / `checkHerdPitCollisions` 一批"看着干净其实有主子"的函数。）
  2. **注入一个"值"之前先确认它不会被重新赋值**：`const arr = []`（只 push）注入引用安全；
     `let x` 后面被 `x = ...` 重新赋值 ⇒ 注入的是快照，改了不同步（fauna 的 `trapped` 就是靠这条确认的）。
- ★ **热路径切出去时要连"为什么这么写"一起搬**：`tickDecay` 里成片的 `try/catch` 是故意的
  （支线炸了不拖垮整个 tick），已写进 `worldTick.js` 文件头；后人别为了整洁把它们合并掉。

---

## 3. 临时文件与数据卫生（**本文件最重要的部分**）

历史教训：曾有三天的工作把 `server/.data/` 堆到 **137 个文件（126 个测试角色）**，每次启动全量加载；根目录散落 `_playthrough.js`、`_tmp_*.js`。**下面每条都是硬约束。**

### 3.1 临时文件
- **禁止**把 `_tmp_*`、`temp_*`、`*_test.js`、`*.bak`、试玩脚本**留在 `server/` 根或项目根**。
- 自测脚本一律放 `server/_verify/`，命名 `_verify_*.js`；**用完即归位**，不得散落。
- 中间产物（日志、截图、导出、`.txt` 对话框）要么放 `tools/` 并加说明，要么**别提交**。

### 3.2 运行时数据（`.data`）
- `server/.data/` 是**可再生**的运行时数据（角色存档、资源、兽群、陷阱、身份、日志、编年史）。**不要提交，不要手工编辑。**
- 需要"干净世界"时，**整体删除 `server/.data/` 即可**，代码会在启动时重建。
- **测试/试玩脚本不得污染真实 `.data`**：跑完后 `.data/world/players/` 必须回到运行前状态。

### 3.3 测试脚本必须自清（模板，直接抄）

**推荐做法（v0.4.4 起已落地）**：数据目录支持 `MUD_DATA_DIR` 环境变量。验证脚本在 `require` **之前**把数据根指向临时沙箱，则所有模块（world / fauna / ecology / identities / traps / chronicle / index）的读写全部落在沙箱里，与真实 `.data` **零接触**，进程退出即删。

在 `_verify_*.js` **最顶部（任何 `require('../world')` 之前）**插入：

```js
'use strict';
// —— 隔离：MUD_DATA_DIR 指向临时沙箱（必须在 require 之前设定），与真实 .data 完全隔离 ——
const fs = require('fs');
const os = require('os');
const path = require('path');
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-verify-'));
process.env.MUD_DATA_DIR = SANDBOX;
process.on('exit', () => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {} });
```

> 关键约束：各模块在**加载期**就解析数据根（`server/_dataRoot.js` 的 `dataRoot()`，默认 `server/.data`），所以 `MUD_DATA_DIR` **必须在 require 之前设定**，晚设无效。
> 若脚本内已有 `const fs/path = require(...)`，改用 `_vdFs` / `_vdPath` 之类前缀，避免 `const` 重复声明。
> **冒烟起服务同样必须带 `MUD_DATA_DIR`**（`_dataRoot.js` 在 require 期就读它）——否则一个冒烟脚本就可能改写真实世界。
> `server/_verify/` 下全部脚本已按此改造；跑完真实 `.data/world/players/` 应回到原状（用文件数核对）。

### 3.4 落盘纪律（v0.7.18 起，**与 §3.2/3.3 同级硬约束**）

- **任何写 JSON 存档都必须走 `server/store.js`**（`persist.writeJsonAtomic` / `persist.readJson`），**禁止** `fs.writeFileSync(目标, JSON.stringify(...))` 直写。
  - 原因：直写在中途被杀（SIGKILL / OOM）会**截断存档**；读取侧若静默 `return null`，角色会**无声消失**——这是最难排查的线上事故。
  - `writeJsonAtomic` = 写 `<file>.tmp` → `fsync` → `rename` 覆盖（`fsync` **必须**早于 `rename`）；读取失败**不静默**，另存 `<file>.<ts>.corrupt`。
  - ⚠️ 引入时**统一用别名 `persist`**：`store` 已是多个模块内的局部标识符（`world.js` / `larder.js` / `defense.js`），**同名局部变量遮蔽 require 进来的模块**在本项目有"verify 全绿但生产静默死"的前科。
  - 防线：`_verify_store.js`（含全仓禁止直写 JSON 的源码扫描；确需例外用 `// store-exempt` 就地署名）。
- **新增持久化模块（导出 `save()`）必须同步加进 `index.js` 的 `flushAllState()` 清单**。防线 `_verify_shutdown.js` 会**自动发现所有导出 `save` 的模块**并断言其在清单内——不加就红。
- **禁止起第二个实例**：世界态是进程内存单例，两个进程共用一份 `.data` = 两片平行荒原并互相覆盖（违铁律 2/4）。启动时 `server/lock.js` 会写 `instance.lock`，持有者活着就**拒绝启动**（逃生口 `MUD_ALLOW_MULTI`，仅限本机调试且须自带 `MUD_DATA_DIR` 沙箱）。防线 `_verify_lock.js`。
- **生产后台鉴权 fail-closed**：`server/admin.js` 的回环判据取自 **socket 真实对端地址**（`req.socket.remoteAddress`），**不得**改回 `req.ip`（可被 `X-Forwarded-For` 伪造）。防线 `_verify_admin_auth.js`。

### 3.5 运行架构纪律（Phase 1 · 调度 / 审计 / 快照；2026-09-23 起）

- **周期定时器一律走 `server/tickDispatcher.js`**，⛔ 业务模块里不许再出现 `setInterval`。
  命名用 `<周期>:<职责>`（现三个：`5s:tasks+caretaker` / `1h:life` / `60s:world+flush`）。
  允许例外：`setImmediate` **不是**周期定时器（`chronicle.js` 的异步流水线、`audit.js` 的缓冲 flush 属此类）。
  理由：散落的 `setInterval` 在优雅关闭时会被漏清 ⇒ Node 进程挂起退不出去。
- **关闭顺序不可颠倒**：`gracefulShutdown` = `tickDispatcher.stopAll()` → `flushAllState()` → `lock.release()` → `exit`。
  ⚠️ **先停 tick 再 flush**（否则 flush 途中又进新 tick 改状态）。`fatal()`（uncaughtException）路径同样要 `stopAll()`。
- **指令审计入口唯一**：审计只挂在 `index.js` 里那一次 `world.command()` 上。
  新增任何"玩家指令"入口（HTTP / 后台 / 脚本）⇒ 必须同步决定它进不进审计。
  ⛔ **记事簿不进审计**（玩家层，机器不读其文本）；系统内部 tick / neuron firing 也不进
  （那是"世界自己在动"，不是玩家发的指令）。
- ★ **审计 vs 快照：已定案 A（2026-09-24 · 用户选定）——快照排除 `audit.log`**。
  冲突：审计是 **append-only、永不回退**；而快照若把 `audit.log` 一起拷走，`rollbackTo()` 会把审计历史**倒退抹掉**
  （"崩了能追溯因果"是审计唯一的立身之本），且 12 份快照各存一份只增不减的 log ⇒ 磁盘线性膨胀。
  落地三条**缺一不可**（`snapshot.js` 的 `EXCLUDE_FROM_SNAPSHOT`）：
  ① `copyDirSync` 跳过 ⇒ 快照里没有它；② `computeHash` 用**同一张排除表** ⇒ 哈希里也没有（防"拷贝改了、哈希没改"的分裂）；
  ③ ⚠️ `rollbackTo` **必须把当前 `audit.log` 原样带回**新 `world/`——**少了这条会变成"回滚后审计直接消失"，比回退更糟**。
  ⛔ 别加回来；要改先读 `docs/00-定档与spec/新架构适配评估与开发思路-2026-09-24.md` P1。
- **回滚是运维操作、后果由玩家承担**：⛔ 禁止玩家触发；回滚 ⇒ 必须重启 ⇒ 等于一次全体离线补算
  ⇒ **只在低活跃时段回滚**，且回滚前全服广播预告、回滚后说明"世界回到了 X 时刻"。
- **`snapshot.save` 是刻意留的空存根**（`() => {}`）——快照由 `index.js` 定期触发，**不该**由 `flushAllState` 触发。
  ⛔ 别"顺手补全"它：那会让每 10 分钟 flush 都生成一份完整快照（磁盘灾难）。
- **别写死模块数量**：`flushAllState` 的步骤数随新增模块变化（现 **18** 步）。
  日志/注释要写就读 `steps.length`，⛔ 不要写"17 模块全绿"这种会漂的常量
  （运维会照着它判断"全绿"，而它其实是个过期数字——本项目反复栽的"说了没做"）。
- ★ **P4 · 定期 flush 成本随人数线性增长：先测，别猜。** 百人 = 100 次 `savePlayer` × 6 轮/小时
  = 600 次含 fsync 的原子写/小时。
  ⚠️ **真正的杀伤点不是磁盘忙，是它同步跑在 60s tick 里**（`index.js:715`）——
  一轮卡 5 秒 ⇒ 全体在线玩家指令延迟 5 秒 + 心跳可能超时。
  **判据（已定死）**：p95 < 200ms 不动；200ms~1s 观察；**p95 > 1s 或 max > 3s 必须改**。
  **优化顺序**：① 脏标记（首选，零风险）→ ② 错峰/分片（代价：崩了丢 N−1 轮进度，
  与"降低丢档"冲突，须权衡）→ ③ 批量合并写（改存档格式 + 老档迁移，重决策）→ ④ 挪出事件循环。
  ⛔ **必须在目标部署的持久卷上测**，本地 NVMe 的数字不成立（会得出"不用改"的错误结论）；
  压测数据必须"像真的"（inventory/marks/craftState/记事簿都要有内容），否则＝假绿。
  完整计划与实测表格见 `docs/00-定档与spec/P4-定期flush成本-实测与优化计划-2026-09-24.md`。

---

## 4. 验证脚本规范

- 断言失败：打印 `FAIL` 并 `process.exitCode = 1`；全部通过：打印 `RESULT: ALL OK`（或等价）。
- 覆盖**关键不变量 + 边界**，不要只跑 happy path。
- **改了逻辑就必须补/跑对应 `_verify`**；新增功能应自带一个 `_verify_<功能>.js`。
- 单元测试用**直喂大 `dtMs` 快进**，不要为了好测去改玩法层的 1:1 默认。

---

