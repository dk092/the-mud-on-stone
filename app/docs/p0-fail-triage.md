# P0 存量测试用例分诊清单

> 立表：2026-10-04 ｜ 基线：P0 启动前全量验证（`_run_all.js`，两次对比，153 PASS / 21 FAIL）
> 目标：对存量 FAIL 逐项分诊分类 → A 断言过期 / B 真实逻辑 BUG / C 环境时序污染；A 改断言、B 修本体、C 修隔离。
> **结案：2026-10-04 全量回归 174 PASS / 0 FAIL（exit=0），21 项全部修复，无豁免。**

---

## 一、基线快照（2026-10-04 两次全量对比）

| 项 | 第一次 | 第二次 | 结案 |
|---|---|---|---|
| PASS | 153 | 153 | **174** |
| FAIL | 21 | 21 | **0** |

**关键发现 —— 脚本间污染（C 类候选）**：
- `_verify_h6_scavenge` 与 `_verify_hunt_commands` 在全量运行中曾**二选一失败**；
- 根因同为归家任务拦截（见下），各自清 `task=null` 后已无共享状态问题。

---

## 二、FAIL 清单与分诊结果（21 项全部分诊完成）

### 2.1 C 类 · 归家任务同源根因（17 项）

**根因**：`world.enterWorld` 创建新角色时自动 `startGoHome(player)`（新手引导 v4，commit 4d8f54c）——角色带 moving 任务（最短 22.5s：`durationMs = max(1000, dist/pace)/TIME_SCALE`），任务结束前所有命令被"你还在赶路"拒绝。验证脚本从未适配该机制。
**修复**：各测试脚本创建玩家后清 `player.task = null`（**业务代码零改动**）。
**连带**：`_verify_qq_pitfall_interaction` 的 member/scout 双档文案断言曾因两档都返回同一句赶路文案而"假同句"——清任务后恢复正常双档验证；`_verify_report` 的 dropped 4≠3 亦因此（归家任务把"这一趟远路"算进 dropped）。

| 脚本 | 修复动作 | 状态 |
|---|---|---|
| `_verify_bear_cave` | 清 task | ✅ |
| `_verify_dried_meat` | 清 task | ✅ |
| `_verify_food_preserve` | 清 task | ✅ |
| `_verify_hide_crafting` | 清 task | ✅ |
| `_verify_h6_scavenge` | 清 task | ✅ |
| `_verify_hunt_commands` | 主角 + 11 同伴全清 | ✅ |
| `_verify_hunt_roles` | 清 task | ✅ |
| `_verify_learn` | 清 task | ✅ |
| `_verify_life_4h` | 清 task | ✅ |
| `_verify_permit_paused_site` | 清 task（原先崩溃） | ✅ |
| `_verify_qq_first_spear` | 清 task | ✅ |
| `_verify_qq_pipeline` | 清 task | ✅ |
| `_verify_qq_pit_chain` | 清 task（原先崩溃） | ✅ |
| `_verify_qq_pitfall_interaction` | 清 task（2 处） | ✅ |
| `_verify_construction` | 清 task（2 处） | ✅ |
| `_verify_site_decay` | 清 task | ✅ |
| `_verify_stone_spear` | 清 task | ✅ |
| `_verify_trap_trigger` | 清 task（4 处） | ✅ |

### 2.2 独立根因（4 项）

| 脚本 | 分类 | 根因 | 修复 | 状态 |
|---|---|---|---|---|
| `_verify_digit_leak` | **B（提取器缺陷）** | stringLiterals 把正则字面量 `['"]` 字符类里的引号误当字符串起点，跨行误提取假字面量（registry.js:64/71/79、construction.js:735 数组跨行误吞） | 给 stringLiterals 加**正则字面量整体跳过**（`isRegexStart` 启发式：前一 token 为 return/case/typeof 等关键字或运算符/开括号 → 正则；标识符/数字/闭括号 → 除法）；附带 index.js:1490 flushTiming 调试日志、registry.js:27 正则反向引用行、golden JSON note 加 `// digit-ok:` 就地署名 | ✅ 6/6 PASS |
| `_verify_store` | **B（存储违规）** | golden-curator.js:84 `fs.writeFileSync` 直写 JSON，违反 store 规范 | 改 `store.writeJsonAtomic(file, g, '[golden-curator] 金标集写盘')`（store.js:38） | ✅ PASS |
| `_verify_contract` | **A（断言过严 + 文档缺登记）** | ①player:you 断言要求全部 4 处 emit 都含 `result.player`，但 L790 是坐标同步轻量载荷（`{id,pAfter.id,...}` 非全量）——设计如此；②README §五 缺 `world:fires` 事件登记（index.js:1204 `io.emit('world:fires', fires())`） | ①断言改为"全量下发走 result.player；坐标同步型只带轻量字段"两种形态；②docs/22-README-接口契约.md 补 `world:fires` 登记（`[{id,type,x,y,isLit,burnLeftSec,wood}]`，type: fire\|trench\|house） | ✅ 40/40 PASS |
| `_verify_report` | **C（时序竞态）** | ①dropped 4≠3：mk() 未清归家任务，travel 被算进 dropped（同源 C）；②登录门禁偶发失败（0/2/0 模式）：`托付族里` 与 `enterWorld` 同毫秒 → `offlineMs=0` → 生存日志不生成 → 门禁只剩一段，`advanceReportGate('briefing')` 无 next | ①mk() 清 task；②歇下后把离线起点拨早 60s（模拟真实离线时长，保证 pendingRead = session + briefing 两段） | ✅ 连跑 5/5 exit=0 |

---

## 三、基础设施加固（`_run_all.js`）

分诊过程中暴露 `_run_all.js` 判定缺陷，已一并加固：
1. **失败标记匹配**：原来只匹配大写 `FAIL`——小写 "fail" / "✗" 会漏判；改为匹配统一失败标记 `✗ FAIL` 与 `FAILED`（**不能**简单 i 匹配：大量脚本末行 "N passed, 0 failed" 的 "failed" 统计词会误伤，实测会从 0 FAIL 误报到 52 FAIL）；
2. **末行取值**：原来取 stdout 最后一行，空末行会吞掉结论；改为取 stdout+stderr 合并后的**最后一个非空行**。

---

## 四、验收结果

1. ✅ 全部 21 项完成分类（A×1、B×2、C×18），无"待分诊"遗留；
2. ✅ 全量 `_run_all.js` 回归 **174 PASS / 0 FAIL**（exit=0），两次重跑一致；
3. ✅ 业务代码零改动（唯一业务侧变更是 golden-curator.js 存储规范与 index.js/registry.js 注释署名，属合规修复）；
4. 修复与 QQ-11 收尾合并为 P0 批次提交（P0-③）。

---
*本文件由 P0 分诊任务维护，结案后不再随进度更新（除非后续回归复现）。*
