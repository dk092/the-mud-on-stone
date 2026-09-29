# 资料生产（docs/17-资料生产/）

> 本目录为《TheMUDOnStone》纯资料产出，服务命名系统、观察生成器与知识库古文字模块。
> 全部文件为数据/文档，不包含代码，不影响正在开发的神经元/知识库/命名系统运行时。
> 生产时间：2026-09-25，分支 neuron-dev。

---

## 目录文件

| 文件 | 规模 | 对接模块 |
|---|---|---|
| `短名词源扩充.json` | location 30 词 / feature 50 词 / identity 24 词 | `server/nameSemantics.js` 扩展词表 |
| `观察描述模板库.json` | 126 条模板 | 观察生成器（神经元 D 族 / naming 观察描述） |
| `古文字词条库.json` | 27 字完整词条（九组字段） | 知识库 P1 古文字（chars）模块 |
| `古文字词条库.md` | 27 字可读版（373 行） | 同上，人工阅读/校对用 |

---

## ① 短名词源扩充.json — B1

### 用途
为 `server/nameSemantics.js` 的结构化拆词提供运行时扩展词源。命名系统将玩家认领的称呼拆为 `{location, feature, identity}` 三槽位，基础词表（LOCATION_WORDS 18 词 / FEATURE_WORDS 37 词 / IDENTITY_WORDS 11 词）覆盖有限，本文件扩充后可显著提升拆词置信度与推荐称呼的多样性。

### 格式
```json
{
  "meta": { "purpose": "...", "base_words_excluded": true, "namefilter_conflict_checked": true, "pattern_mapping_note": "..." },
  "location": [ { "word": "崖", "source": "docs/14 模式七；《说文·山部》", "note": "高岸", "pattern_ref": "模式七" } ],
  "feature":  [ ... ],
  "identity": [ ... ]
}
```
每词四字段：`word`（1~2 字石器口语词）、`source`（史实出处，典籍名/民族志条目）、`note`（释义与适用性）、`pattern_ref`（对应 docs/14 第三编模式编号）。

### 对接接口
- **方式一（推荐）**：在 `nameSemantics.js` 启动时读取本 JSON，将 `location/feature/identity` 数组的 `word` 字段分别推入 `EXTRA_LOCATION` / `EXTRA_FEATURE` / `EXTRA_IDENTITY`。
- **方式二**：将本 JSON 转为 `loadEtymologyFromDoc` 可解析的行格式（`方位:崖,渊,泽...` / `特征:黑,白,秃...` / `身份:公,伯,叔...`），写入 docs 后调用现有接口。
- 拆词逻辑 `parseName()` 无需改动，自动合并基础词表与扩展数组。

### 质量保证
- 与基础词表零重复（已校验）。
- 与 `server/nameFilter.js` 的 INSULT_WORDS / ANACHRONISM_WORDS 零冲突（含单字出戏词"枪""炮""税"子串匹配，已校验）。
- 词源全部回溯到 `docs/14-中国命名史查询依据.md` 第三编 13 类短名模式（模式二至模式十二均有覆盖）。
- 13 类模式→三槽位映射：方位类→location；身体/性格/事迹/自然/动物/愿望→feature；者/人/手/师/长等身份后缀→identity。

---

## ② 观察描述模板库.json — C1

### 用途
为观察生成器（神经元 D 族"你看到的他"、`naming.js` 的 `describeTargetBrief` / `recommendNames` 文案、`nameSemantics.enrichObservation` 补句）提供石器时代风格的语料模板。根据目标玩家的三槽位语义、分工头像、状态，选取匹配模板生成观察描述。

### 格式
```json
{
  "meta": { "purpose": "...", "total_templates": 126, "tone_levels": ["平实","戒备","亲近","敬畏"], "slot_combos_covered": [...], "vocabulary_note": "..." },
  "templates": [
    {
      "id": "obs-001",
      "slots": { "location": "溪", "feature": "", "identity": "" },
      "slot_combo": "location-only",
      "tone": "平实",
      "dimension": "所处场景",
      "template": "在{location}边见到一个族人",
      "example_filled": "在溪边见到一个族人",
      "note": "..."
    }
  ]
}
```
每条模板七字段：`id`（连续编号）、`slots`（适用槽位值，空字符串表示不限）、`slot_combo`（七类组合之一）、`tone`（四语气之一）、`dimension`（六维度之一）、`template`（可带 `{location}/{feature}/{identity}` 占位符）、`example_filled`（填入示例）、`note`。

### 覆盖统计
| 维度 | 数量 | 语气 | 数量 | 槽位组合 | 数量 |
|---|---|---|---|---|---|
| 所处场景 | 18 | 平实 | 37 | location-only | 9 |
| 身体特征 | 18 | 亲近 | 33 | feature-only | 36 |
| 行为动作 | 24 | 戒备 | 27 | identity-only | 19 |
| 携带物装备 | 18 | 敬畏 | 29 | location+feature | 19 |
| 状态 | 18 | | | feature+identity | 18 |
| 职业分工 | 30 | | | location+identity | 13 |
| | | | | location+feature+identity | 12 |

- 六类职业分工（持矛/采果/磨石/守火/望风/负重）每个 ≥10 条。
- 三种状态（受伤 7 / 疲惫 5 / 饥饿 6）均有覆盖。

### 对接接口
- 观察生成器按目标玩家的 `naming.semanticSlots.slots`（三槽位）+ `avatar`（六分工）+ `life` 状态（wounded/fatigue/hunger）筛选 `templates` 数组，匹配 `slot_combo` 与 `dimension`，按 `tone`（由观察者与目标关系决定）随机选取，替换 `{location}/{feature}/{identity}` 占位符后输出。
- 可直接替代/增强 `naming.js` 中 `describeTargetBrief` 的硬编码文案，以及 `nameSemantics.enrichObservation` 的补句逻辑。

### 质量保证
- 126 条 ≥ 要求 100 条。
- 现代词黑名单（手机/电脑/金属器/轮车/笔墨纸砚/枪炮等 50+ 词）零命中。
- 模板文本无裸阿拉伯数字。
- 词汇取自基础词表 + 游戏内已用动词（磨石/刻/拓片/望风/守火/持矛/采果/负重/追猎/烧陶/结网）。

---

## ③ 古文字词条库.json + .md — A1

### 用途
为知识库 P1 古文字（chars）模块提供首批词条数据。`docs/16-知识管理系统优化方案.md` 第 2.3 节已有名/水/网三个完整示例，本库从第 2.6 节首批选字清单中排除该三字，生产 27 字，合并后首批共 30 字（落在 24~32 字区间）。

### 选字分布（27 字，不含名/水/网）
| 组别 | 数量 | 选字 |
|---|---|---|
| 人体 | 7 | 人、口、手、目、耳、止、子 |
| 自然 | 8 | 火、木、石、山、日、月、雨、川 |
| 生计 | 6 | 田、弓、矢、井、舟、刀 |
| 观念 | 6 | 文、字、家、宗、示、祭 |

### 格式（严格遵循 docs/16 §2.2 九组字段）
每词条含 A~I 九组字段：
- **A 基础标识**：`id`（kb-char-拼音）、`zi`、`pinyin`、`bushou_shuowen`、`bihua`、`liushu`、`liushu_detail`
- **B 字源演变链** `evolution`：数组，每段 `{stage, era, glyph_desc, glyph_ref?, evidence_level, note?}`，stage 取甲骨文/金文/大篆/小篆/隶书，有据则写、无据省略
- **C 本义引申**：`shuowen_quote`（《说文》原文）、`shuowen_juan`（卷次·部）、`duanzhui_note?`（段注，缺省标【待核】）、`benyi`、`yinshen_chain`
- **D 周秦文献用例** `yongli`：数组 `{wenxian, ju, yi}`
- **E 游戏内叙事** `lore`：`stone_age_story`（关联刻符/结绳/岩画）、`mechanic_link`（数组）
- **F 四要素证据** `evidence`：`anli`/`yuanli`/`shishi`/`laiyuan`（数组）/`evidence_grade`（直证/有据/推演）
- **G 关联** `relations`：`tong_bushou`/`yanshen_lian`/`related_kb`
- **H 来源分级** `citation_tier`：`direct_quote_ok`/`need_verify`
- **I 元数据** `meta`：`unlock_era`/`research_cost`/`tags`

### 对接接口
- 知识库 `chars` 模块（`GET /api/workshop/chars` 系列接口）可直接加载 `entries` 数组，按 `id` 建索引。
- 与命名系统衔接：玩家起名时若选字命中 `zi`，侧栏显示 `lore.stone_age_story`（"黑夜自呼"式本义故事）。
- 前端字源时间轴组件读取 `evolution` 数组，未到阶段灰显为"传说中的字形，长老语焉不详"。
- 六书筛选按钮按 `liushu` 过滤；部首索引按 `bushou_shuowen` 分组。

### 质量保证
- 27 字四组齐全（人体≥6 / 自然≥6 / 生计≥5 / 观念≥5）。
- 每词条九组字段齐全，`shuowen_quote` 均为《说文》原文并注卷次·部。
- 四要素证据（案例/原理/史实/来源）每条齐全。
- `stone_age_story` 全部关联刻符/结绳/岩画/石壁刻痕，贯彻"玩家只刻简笔象形、小篆为长老追述后世字形"原则。
- 玩家文案（lore/本义/用例/引申链）零裸阿拉伯数字；数字仅出现在系统枚举 `unlock_era`、条目 id、文档节次引用（§2.2）等豁免位置。
- MD 可读版与 JSON 内容一致，四组齐全，27 个词条。

---

## 资料来源与证据规范

三份资料共同遵循 `docs/14-中国命名史查询依据.md` 确立的四要素纪律（案例/原理/史实/来源）与证据三档（直证/有据/推演）：
- **直证**：出土文字实物或典籍原文直接对应。
- **有据**：后世字书、注疏、字汇可据。
- **推演**：民族志类比、合理推测——在 lore 中注明"传说/长老追述"，不伪称考古实证。
- 分歧处标注【作者推演·与考古存异】，作者主权优先。

## 后续可扩展项

- B1：可继续从 docs/14 第一编/第二编提取更多民族志名例，扩充至每类 50 词上限。
- C1：可按玩家关系（同族/异族/敌对）细分 tone，增加模板至 200+ 条。
- A1：可补入首批清单剩余字（齿、女、大、夕、风、土、衣、食、丝、符、契、刻、画、族、舞等）凑满 32 字上限；或按统一知识模型外壳（`entryId/payload`）再包一层以对接 `workshop.js` 现有接口。
