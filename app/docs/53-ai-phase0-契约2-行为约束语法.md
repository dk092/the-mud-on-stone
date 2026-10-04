# AI Phase0 契约 2：原始人行为约束语法

> 状态：**v0.1 已实现**（Phase 2，2026-10-04；实现 `server/constraint.js` + `server/actions.js`，验证器 `_verify/_verify_constraint.js` 20 断言，全量 177 PASS / 0 FAIL）
> 归属：AI 附加模块 · Phase 0/2
> 目标：给 LLM 一份**声明式、可被状态机校验**的行为边界——AI 托管替玩家操作时，
> **不能突破石器时代的能力上限**（反向约束：现代人思维 × 原始人操作界限）。

## 一、约束分两级

| 级 | 含义 | 违反后果 |
|---|---|---|
| **HARD（硬约束）** | 原始人**办不到**的事：无现代化工手段、无超时代知识、无神视角信息 | 服务端**拒绝**该动作（返回 `constraint_hard`），不改世界 |
| **SOFT（软约束）** | 原始人**可能**但不普遍/有代价的事：社会倾向、风险偏好 | 放行但**扣行为信用分**，连续违反触发"该玩家行为异常"标记（进观察报告） |

## 二、语法（每条约一条，JSON Lines）

```json
{"id":"H1","level":"HARD","domain":"material","rule":"不得制造或使用现代材料（金属/塑料/合成纤维/玻璃）","reason":"石器时代无对应工艺","deny":"constraint_hard"}
{"id":"H2","level":"HARD","domain":"physics","rule":"不得制造或使用机械/轮轴/滑轮等省力装置","reason":"原始人无此工具概念","deny":"constraint_hard"}
{"id":"H3","level":"HARD","domain":"knowledge","rule":"不得使用超越时代的天文/历法/冶炼/文字知识","reason":"知识边界由时代解锁控制","deny":"constraint_hard"}
{"id":"H4","level":"HARD","domain":"perception","rule":"不得使用当前角色未观察到的信息（无神视角）","reason":"信息只来自侦察图层","deny":"constraint_hard"}
{"id":"S1","level":"SOFT","domain":"social","rule":"不得无故抛弃同族（狩猎/迁徙中掉队可豁免）","reason":"社会性倾向","deny":"soft_warn"}
{"id":"S2","level":"SOFT","domain":"risk","rule":"不得在无石矛/无同伴时主动挑衅成年猛犸","reason":"生存理性倾向","deny":"soft_warn"}
```

## 三、与状态机/神经元的关系

- 每条约束映射到既有状态机（`docs/08` 拆解技能状态机 / 神经元）的**合法动作集**：
  AI 输出动作 → 服务端先过 `约束校验器` → 命中 HARD 直接拒，命中 SOFT 记信用分；
- 约束表**由游戏解锁进度动态裁剪**（如"养蚕→布衣"解锁后，H1 的布衣例外自动放行）；
- 校验器是纯函数（`(action, context) => {ok, deny?, reason?}`），可单测、可审计。

## 四、AI 与神经元状态机的通信接口

AI 侧不接触神经元权重，只通过**两件事**：
1. `action`（JSON 动作原语，如 `{"act":"move_to","zone":"zone_forest_01"}`）——来自侦察图层的目标；
2. `observation`（AI 提交的观察/推测，可选）——进"观察系统"训练管线（玩家命名系统同管线）。

服务端返回：`{"ok":true,"effect":"...","newScout":{...}}` 或 `{"ok":false,"deny":"constraint_hard","reason":"..."}`。

## 五、防越界（对齐本项目铁律）

- AI 拿不到：精确坐标、数值生命、permit 白名单、神经元权重、行为日志原文；
- AI 拿到的**唯一数据面**：侦察图层（契约 1）+ 自身动作返回值；
- 报表播报：普通玩家读人类语言播报，AI 读结构化数据流，**两套出口互不混用**（拍板：不暴露原始代码，只暴露数据）。
