# src · 渲染层源码分区

> 只放**渲染代码**。目录职责与依赖方向见 `../README.md` §五 / §六。
> 每个子目录落地时补一个 `index.js` 作为对外唯一入口（`docs/27` §2.2 目录索引）。

| 目录 | 职责 | 允许依赖 |
|---|---|---|
| `core/` | 渲染器、单位换算（唯一位于 `units.js`）、双尺度镜头、时钟、材质 | 无（最底层） |
| `bridge/` | 只读状态 → 渲染快照 → 差异计算 | `core/` |
| `scenes/` | 场景单元：`scene-NN-<slug>/{scene.js, layout.js, README.md}` | `core/`、`entities/` |
| `entities/` | 实体工厂：程序化几何、人形/野兽、器物模型与状态外观 | `core/` |
| `ui/` | DOM 浮层：HUD 图标、称呼标签层 | 快照对象（只读） |

⛔ 反向依赖禁止：场景不许被 `bridge/` 引用；`ui/` 不许直接改 Three.js 对象；`core/` 不许 import 业务模块。
⛔ 单位换算只许写在一个地方：`core/units.js`。别处出现 `* 5`（px→m）即视为缺陷。
