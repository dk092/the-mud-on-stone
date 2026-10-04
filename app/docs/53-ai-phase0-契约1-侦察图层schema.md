# AI Phase0 契约 1：侦察图层 Schema

> 状态：**v0.1 已实现**（Phase 1，2026-10-04；实现 `server/scout-view.js`，验证器 `_verify/_verify_scout_schema.js` 20 断言，全量 176 PASS / 0 FAIL）
> 归属：AI 附加模块 · Phase 0/1
> 原则（拍板 ⑨ + 本项目铁律）：
> 1. **只读**：AI 只能消费侦察图层，不能经它写世界；
> 2. **三层隔离**：对外公开（AI/玩家前端共用）/ 玩家前端（人读）/ 内核私有（永不外发）——**不暴露原始代码与底层变量**，只暴露"观察结果层"（复用侦察兵观察指令结果层的既有设计）；
> 3. **版本兼容**：加字段 = 次版本；删/改既有主字段 = 主版本，客户端与 AI 必须显式声明接受的版本区间；
> 4. **离散化**：坐标/数量/距离全部落档位词，不吐高精度浮点（省 token、防外挂探测）。

## 一、Schema（AI 单次侦察返回，JSON）

```json
{
  "schema": "scout.v0.1",
  "ts": 1728000000000,
  "world": {
    "stage": "stone_age",
    "tick": 12489,
    "season": "autumn",
    "dayPhase": "morning|noon|dusk|night",
    "weather": "clear|rain|snow|fog"
  },
  "self": {
    "zone": "zone_forest_01",
    "healthBand": "high|medium|low|critical",
    "staminaBand": "high|medium|low|exhausted",
    "warmthBand": "safe|chilly|cold|freezing",
    "hungerBand": "full|normal|hungry|starving",
    "inventory": [{"kind": "stone", "count": 3}],
    "task": null,
    "skills": ["gather", "basic_hunt"]
  },
  "group": {
    "memberCount": 4,
    "mood": "stable",
    "storageSummary": [{"kind": "raw_meat", "count": 2}]
  },
  "nearby": [
    {
      "kind": "mammoth_herd",
      "zone": "zone_forest_01",
      "distanceBand": "near|medium|far",
      "countBand": "few|some|many",
      "threat": "safe|alert|rescuing|fleeing"
    }
  ],
  "observations": ["泥地上有宽大的圆蹄印，朝东南去了。"]
}
```

## 二、三层字段隔离（禁止越界）

| 层 | 内容 | 去向 |
|---|---|---|
| **公开层**（上表全部） | 世界/自身/族群/近旁/观察句 | AI 与玩家前端可共用（前端另有渲染结构） |
| **玩家前端** | 叙事文本、双档（member/scout 口径）、详情卡 | 只进客户端渲染，不进 AI 上下文 |
| **内核私有** | 坐标精确值、数值型 life（hunger=83.2 这类）、permits、神经元权重、behavior-log 原文 | **永不外发**；AI 只能拿档位词 |

## 三、字段最小集（拍板 ⑨：6~8 字段起步）

首版只开放：`world.stage/tick/season`、`self.zone/healthBand/staminaBand/warmthBand/hungerBand/inventory/task/skills`、`group.memberCount`、`nearby[]`。**近旁实体 `nearby` 是 v0.1 的扩展点**——先只给 `kind/distanceBand/threat`，后续按 AI 决策需要加 `countBand` 与方向提示。

## 四、版本规则

- 主版本（v0→v1）：删字段/改语义/改档位定义 → AI 端必须升级，服务端保留旧版响应直至迁移窗口结束；
- 次版本（v0.1→v0.2）：加可选字段 → 旧 AI 忽略未知字段（约定：**未知字段一律忽略，不报错**）；
- AI 请求须带 `acceptSchema: "scout.v0.x"`，服务端返回 `schema` 字段；版本不匹配时回 `schema_mismatch` 并附当前版本号。

## 五、与观察指令结果层的关系

侦察图层**就是**现有"侦察兵观察指令结果层"的对外投影：同一份世界状态，玩家拿叙事（member/scout 双档），AI 拿结构化档位（本 schema）。两者同源同刻，**不允许口径打架**（同 QQ-8 铁律 3）。
