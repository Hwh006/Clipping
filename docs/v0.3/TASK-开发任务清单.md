# TASK · 开发任务清单（V0.3 资产级索引与选段改造）

> **上游**：`工作文档-资产级索引与选段改造.md`（为什么这么做）、`开发计划-四批次.md`（分批与顺序）
> **下游**：`CHECKLIST-验证清单.md`（每个任务怎么算做完）
> **与 `task.md`（T30–T39）的关系**：本清单是**修订补充**，不是另起一套。T32/T33/T35 已完成的部分仍有效，被覆盖的只有 T33 的「确定性词硬过滤」策略与 T31 的片段级打标契约，详见 `开发计划-四批次.md` §0。
> **状态**：用户确认 A 的回放结果后已进入 B。A/B/C 的代码与本地验证已完成，D 的代码与单元测试已完成（TD-01~TD-08），真实模型补画面与 19 镜端到端待人工验收。B 的真实模型选段质量仍待验收。证据见 [实测记录](./CHECKLIST-验证清单.md#batch-results)。
> **路径约定**：`server/` = `OpenFilm-Ads/packages/openfilm/studio/server/`；`web/` = `OpenFilm-Ads/apps/web/`；`rust/` = `OpenCut-classic/rust/`

---

## 阅读方式

- **依赖** 列里写 `—` 表示可立即开工。
- **可独立提交** 表示这个任务做完可以直接 commit，不需要等同伴。
- 任务粒度按「一次改动、一个可描述的验证」切分，不按文件切分。
- 批次 A 有 3 组必须同批提交（A-2 / A-4 / A-6），单独提交会处于「契约删了字段但写入还没改」的坏状态，已在依赖里标出。

---

## 批次 A · 写侧（22 项）

### A-1 建表

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-01** | 新增 `ad_asset_index` 建表语句 | `server/ad/media.mjs` · `schema` 常量内，`ad_clip_index` 建表之后 | 按工作文档 §5.2 的 DDL 原样加入。`PRIMARY KEY(runId)`，`contentType TEXT NOT NULL` 单值。加 `CREATE INDEX IF NOT EXISTS ad_asset_index_by_asset ON ad_asset_index(assetId)` 便于按资产查最新索引 | — |
| **TA-02** | 新增 `ad_asset_opening_override` 建表语句 | 同上，紧跟 TA-01 | 按 §5.3.2 的 DDL：`PRIMARY KEY(assetId, runId, fromSec, toSec)`。**旧表 `ad_opening_override` 一字不动** | — |

### A-2 契约精简

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-03** | 删顶层 `contentTypes` | `server/ad/luna-schema.mjs:27-40` | 从 `indexAnalysisSchema` 移除 `contentTypes: list(text)`。文件内如有其他引用点一并清理 | — |
| **TA-04** | 删片段级 `category` / `tags` | 同文件 | `segments` 数组元素只保留 `fromSec` / `toSec` / `description` / `usability` / `reason`。**不删 `usability` 和 `reason`** —— 遮挡段不进候选是硬需求 | — |
| **TA-05** | 提示词同步精简 | `server/ad/media-analysis.mjs:32,66` | 删掉「为每段标注分类」「为每段打标签」的指令。改为明确：分类由上传时选择，你不要输出；标签只输出全片一份 | TA-03, TA-04 |
| **TA-06** | 校验函数同步 | `server/ad/media-analysis.mjs` · `validateIndexAnalysis` | 不再校验已删字段；**新增**校验：`segments` 区间不重叠、`0 ≤ fromSec < toSec ≤ durationSec`、`usability=unusable` 必有 `reason` | TA-03, TA-04 |

### A-3 标签白名单

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-07** | 定义允许维度常量 | `server/ad/media-rules.mjs` | `export const ALLOWED_TAG_DIMENSIONS = new Set(['展示对象','操作阶段','结果展示','景别','拍摄方位','俯仰','开场用途','场所','内容类别','状态'])` —— **10 维**（含 19:25 修正新增的「状态」）。从既有 `categories`（:30-32 附近）派生或并列声明，**单一来源**，不要复制两份 | — |
| **TA-08** | 补同义归并 | `server/ad/media-rules.mjs:15-29` · `canonicalTag` | **7 条**：`方位→拍摄方位`、`展示→展示对象`、`对象→展示对象`、`商品→展示对象`、`结果→结果展示`、`动作→操作阶段`、`收纳→操作阶段`。后 3 条是 19:25 修正补的，不补会丢 71% 的标签。加在现有归并表里，不要新开一层 | — |
| **TA-09** | 新增维度过滤函数 + 测试 | `server/ad/media-rules.mjs`；新建 `server/ad/media-rules.test.mjs` | `export function filterTagDimensions(tags)`：输入 `['维度/值', …]`，输出 `{ kept, dropped }`。**必须在 `canonicalTag()` 之后调用**（否则 `方位/正面` 会先被丢、来不及归并）。维度不在白名单内的整条丢弃。测试用 CHECKLIST 附录的 24 条真实标签 + 9 条自造用例做夹具 | TA-07, TA-08 |
| **TA-10** | `TAG_DRIFT` 打点 | `server/ad/media-rules.mjs` + 写入侧日志 | 单条解析 `dropped.length / total > 0.5` 时输出 warning，含被丢的维度去重列表。**只打点不阻断** | TA-09 |

### A-4 写入

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-11** | 写 `ad_asset_index` | `server/ad/media.mjs:576` 附近索引写入事务 | 位置：`ad_clip_index` 落库之后、`UPDATE ad_asset SET publishedRunId` **之前**（同一事务）。`tags` 用 `filterTagDimensions()` 过滤后 `JSON.stringify`；`contentType` 取 `uploadedCategory(asset.uploadCategory)`；`summary` 取模型顶层 `description`；`durationSec` 取 asset metadata | TA-01, TA-09 |
| **TA-12** | 片段表改写空值 | `server/ad/media.mjs` · `ad_clip_index` INSERT | `category` 写 `''`、`tags` 写 `'[]'`。**不是 `NULL`** —— 两列都是 `TEXT NOT NULL`，写 NULL 抛约束错误 | TA-04 |
| **TA-13** | 新增资产索引读取 | `server/ad/media.mjs` | `export function assetIndexFor(assetId, runId)`：按 runId 精确取一行，无则返回 `null`。供批次 B 装配资产卡 | TA-01 |
| **TA-14** | `assetView` 改单值 | `server/ad/media.mjs:327` | `contentTypes: result.contentTypes` → `contentType: uploadedCategory(asset.uploadCategory)`。字段名从复数改单数，前端同步见 TA-18 | TA-03 |

### A-5 开场换键

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-15** | `rowsFor` 换 JOIN | `server/ad/media.mjs:228` | 先查 `ad_asset_opening_override`（按 `assetId + runId + 区间` 匹配片段），无命中再回落 `ad_opening_override`（按 `segmentId`）。**两段查询，不要用 OR JOIN 混写** | TA-02 |
| **TA-16** | `setOpeningTags` 换键 | `server/ad/media.mjs:271-294` | 入参改为「资产 + 区间」；`REVISION_CONFLICT` 校验改查新表同键的 `revision`；写入 `ON CONFLICT(assetId,runId,fromSec,toSec) DO UPDATE` | TA-02, TA-15 |
| **TA-17** | `openingVersion()` 聚合换范围 | `server/ad/media.mjs:771` | 版本号改为聚合本项目全部资产的区间覆盖记录（新旧两表都算），语义仍是「任一 revision 变化则检索缓存失效」 | TA-02 |

### A-6 前端连带

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-18** | 类型改单值 | `web/.../ad-library/types.ts:75` | `contentTypes: string[]` → `contentType?: string` | TA-14 |
| **TA-19** | 详情页改单值展示 | `web/.../ad-library/media-detail.tsx:159` | `<Tags tags={asset.contentTypes} />` → 单值展示（无值时显示「未分类」，不要渲染空白 `Tags`） | TA-18 |
| **TA-20** | 目录筛选改单值 | `web/.../panels/assets/views/assets.tsx:435` | 筛选条件由数组拼接改为单值比较；注意空值兜底与 `media-rules.mjs:72` 的 `uploadedCategory` 保持一致，否则会出现「筛不到」 | TA-18 |

### A-7 回填（可选，本批末尾）

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-21** | 历史资产索引回填 | 一次性脚本（不改产品代码） | 从 `ad_run.result` 迁移 `description→summary`、`tags` 过白名单；仅限 `status='completed'` 且有这两项的行。`contentType` **不从模型回填**，取 `ad_asset.uploadCategory`。先 `SELECT` 预览再 `INSERT`，产物落备份目录 | TA-01, TA-09, TA-11 |

### A-8 验证

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TA-22** | 重跑单条解析并断言 | 运行时 | 对 `assetId=81c94827…` 触发重新解析，跑 CHECKLIST-A 的 5 条 SQL 断言。记录：分段数、耗时、标签数与被丢维度 | 全部 A |

---

## 批次 B · 读侧（11 项）

> **推进提示**：B-3 / B-4 的两段式构造与校验先写成**纯函数**（结构化进、结构化出），可脱离模型单测。模型调用做成 `selectByModel(payload)` 注入点，5.1 到位后只换实现。

### B-1 拆硬过滤

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TB-01** | 停用合取分支 | `rust/ad-script/search.ts:358-437` · `refreshShot()` | 删除 `:401-405` 的 `parts.every()` 合取过滤。`refreshShot` 退化为「候选装配器」：只整理候选、去重、排序，**不过滤**。合取分支保留为默认关闭的开关（应急回退用） | 批次 A |
| **TB-02** | `candidateGap()` 三态 | `rust/ad-script/search.ts:438-450` | 输出改为三种：`index_missing`（无 `ad_asset_index` 或无 `clip_index`）/ `not_selected`（有索引但模型未选）/ `no_content`（模型明确 `missing`）。**`legacy` 归入 `index_missing`**，不再走 `no_content` | TB-01 |
| **TB-03** | 证据源换资产标签 | `rust/ad-script/search.ts:28-38` · `evidence()` | 标签叶子从「片段 tags」改读「资产 tags」。描述仍取片段 `description` | 批次 A |

### B-2 打分降级

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TB-04** | `matchShotTags` / `groundShotTags` 换源 | `rust/ad-script/search.ts` | 改为读资产级 tags；不再依赖 `clip.tags`（该字段已恒为空数组） | TB-03 |
| **TB-05** | `scoreTags()` 限定用途 | 同文件 | 只用于第一段兜底排序与回执可解释性。**不参与「有没有候选」的判定**，函数注释写明 | TB-04 |

### B-3 两段式输入

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TB-06** | 资产卡装配 | `server/ad/media.mjs` · `search()` | 取同 SKU 全部已发布资产的索引行，装配成 `{assetId, summary, tags, contentType, durationSec}`。**上限 5 条交给模型后的截断在这里做**（模型返回 >5 时截前 5，按模型给的顺序） | TA-13 |
| **TB-07** | 兜底排序公式 | 同文件 | **2026-11-23 23:0x 修正**：原公式只比「维度名」，实测 27 个原片里 15 个并列满分，等于不筛。现按三级计分——完整标签命中 `操作阶段/收纳归位` 记 3 分；仅同维度（`操作阶段/剪断`）记 1 分；资产 summary 命中 `criteria.terms` 的词每条记 2 分（封顶 3 条）。预截断上限由 40 降到 **12**。仍**不做条件过滤**（零分不丢弃），回执标 `fallback: true` | TB-06 |
| **TB-08** | 第二段输入构造 | 装配在 `server/ad/media.mjs`；纯构造与校验逻辑放新文件 `server/ad/selection-rules.mjs` | 入参：文案全文、`shot`/`total`、`voiceover`/`subtitle`/`visual`/`durationSec`/`tagRequirements`、选中资产的全部片段（`rangeId`/`fromSec`/`toSec`/`description`/`usability`）。`rangeId` 格式 `<runId>:<ordinal>` | TB-06 |

### B-4 输出校验

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TB-09** | 四条合法性校验 | 新文件 `server/ad/selection-rules.mjs`（纯函数，可单测） | ① `rangeId` 在入参清单内 ② 子区间落在该片段时码内 ③ 子区间长度 ≤ 镜头时长 ④ 发布版本未变。另加准入：**`usability === 'usable'` 才通过，`degraded` 与 `unusable` 一律拒**（2026-11-23 19:40 已定，与 spec F08 末、checklist C32.1 一致）。**任一不满足即整体非法，不静默修正** | TB-08 |
| **TB-10** | 回执新增字段 | `find_clips` 返回结构 | 加 `assetMatches[]`（`assetId` + 一句理由；兜底时改为命中维度与分数 + `fallback:true`）和 `decision`（模型选择原文）。供排查「为什么没选中某条」 | TB-06 |
| **TB-11** | `unavailable` 路径 | 同文件 | 模型不可用时回执 `outcome: "unavailable"`，保留第一段候选清单。**绝不退回字面过滤**，也不返回空 `candidates` 让前端误报「缺少素材」 | TB-01, TB-07 |

---

## 批次 C · 写回（6 项）

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TC-01** | 注册命令 | `server/` · `command/*` 路由 | 新增 `applyShotSelection`，走现有 command 路由，沿用现有鉴权与 projectId 校验 | — |
| **TC-02** | 入参校验 | 同文件 | 必填：`projectId`/`shotId`/`queryId`/`criteriaRevision`/`publishRevision`/`selected[]`/`assetMatches[]`/`fallback`。`selected[]` 每项复用 TB-09 的四条校验，**校验逻辑不复制** | TB-09, TC-01 |
| **TC-03** | 过期拒收 | 同文件 | 当前 `criteriaRevision` 或 `publishRevision` 与入参不一致 → 返回 `STALE_SELECTION`，**不写库**。原片重发布后指向旧 run 的 `rangeId` 一并失效 | TC-02 |
| **TC-04** | 幂等 | 同文件 | 同一 `queryId` 重复提交只生效一次，候选不叠加。实现方式：写 `selection` 前查 `queryId` 是否已存在，存在则原样返回上次结果 | TC-02 |
| **TC-05** | 写回字段 | 同文件 | 写 `selectedIds`（有序全集）、`candidateIds`（合法合集）、`selection={source:'skill',queryId,criteriaRevision,publishRevision,decidedAt}`。**绝不写 `chosenRange`** —— 写了会让 `index.tsx:124` 的 `chosenRange ? [] : …` 清空候选列表 | TC-02 |
| **TC-06** | 拒收原因回传 | 同文件 | 出参 `{accepted, selectedIds, rejectedReasons[]}`。`rejectedReasons` 逐条说明哪条因何被拒（越界/超长/过期/不可用），供 skill 自纠一次 | TC-02 |

---

## 批次 D · 编排（8 项）

### D-1 分行识别

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TD-01** | `adoptedCopy` 加 `layout` | 前端类型 + 服务端契约 | `layout?: 'lines' \| 'prose'`，可选。未传时自动判断 | — |
| **TD-02** | 自动判断函数 | 纯函数（放 `copy.ts` 邻近） | `detectLayout(text)`：行数 ≥3、非空行占比 ≥80%、每行平均字数 ≤30、行内无「。」结尾的连续段落特征 → `'lines'`；否则 `'prose'`。**阈值常量集中声明**，不要散落字面量 | TD-01 |

### D-2 一比一映射

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TD-03** | `planCopy()` lines 分支 | `rust/ad-script/copy.ts:100-106` | lines 模式：行数即镜数，`voiceover=该行`、`duration=字数/5`。**删除 `Math.min(i, len-1)` 的溢出堆叠**。`prose` 分支一字不动 | TD-02 |
| **TD-04** | 镜头骨架生成 | 服务端 / skill 侧 | 每行生成一镜：`shotId`、`index`、`voiceover`、`duration`。`visual` / `tagRequirements` 留空，由 storyboard skill 补 | TD-03 |

### D-3 重跑对齐

| ID | 任务 | 位置 | 改动要点 | 依赖 |
| --- | --- | --- | --- | --- |
| **TD-05** | `normalize()` | 纯函数 | 去首尾空白、全角半角折叠、连续空白归一。**不做同义改写** —— 改一个字必须算新行，否则选段会串到别的镜头 | TD-03 |
| **TD-06** | LCS 对齐实现 | 纯函数 | 求旧镜头 `voiceover` 与新行的最长公共子序列。三路输出：双方匹配 → 复用（`shotId`/`visual`/`tagRequirements`/`selectedIds`/`candidateIds` 全保留）；只旧 → 丢弃；只新 → 新建。**不要逐位比对** | TD-05 |
| **TD-07** | 「改这一行」判定 + `stale` | 同文件 | LCS 判成「删一镜 + 加一镜」且删除镜与新增行 index 相邻、行数相同时，视为改行：保留 `shotId`、更新 `voiceover`、置 `stale=true`。`stale` 只影响「是否自动套用到时间线」，不影响数据保留 | TD-06 |
| **TD-08** | `stale` 镜头的落地约束 | 前端时间线 | `stale=true` 的镜头：`selectedIds` 保留但不自动填入；界面上标出「文案已变更，选段待确认」；重新选段后清除 `stale` | TD-07 |

---

## 已实施 · DeepSeek 接入（8 项，2026-11-23 23:0x 完成）

> 原为「暂缓」，触发条件是拿到 model ID 与 key。2026-11-23 用户提供 key，八项全部落地。
> **关键结论：DeepSeek 的对话模型读不了画面，只能做选段，不能解析素材。** 解析仍需视觉模型（OpenAI Luna 系列）。

| ID | 任务 | 落点 | 实际做法 |
| --- | --- | --- | --- |
| **TE-01** | 新增 deepseek provider | `server/providers/deepseek.mjs`（新文件） | verbs 仅 `translate`；`chat/completions` + `response_format: json_object` |
| **TE-02** | 凭据槽 | `server/keys.mjs` | 走既有机制：`env = DEEPSEEK_API_KEY`，无需改 keys.mjs |
| **TE-03** | 模型表按 provider 分组 | `server/ad/media-analysis.mjs` | `lunaModels` / `deepseekModels` + `modelsByProvider` |
| **TE-04** | 放宽 provider 校验 | `checkLunaProfile()` | 由 `modelsByProvider[providerRef]` 判定，不再硬编码 `openai` |
| **TE-05** | `analyzeWithApi` 参数化 | `media-analysis.mjs` | **没有参数化同一个函数**：新增 `analyzeWithChat()`。两者协议不同（`/v1/responses` + `json_schema` vs `/v1/chat/completions` + `json_object`），合写会比分开更难读 |
| **TE-06** | deepseek 强制走 api | `lunaConnection()` | `provider.id === 'deepseek'` 时忽略 `OPENFILM_AD_LUNA_TRANSPORT`（codex 是 OpenAI 登录态，与它无关） |
| **TE-07** | transport 由 profile 决定 | `lunaConnection()` · `shownProfile()` | 同上；`shownProfile` 的 `credentialAvailable` 也按 provider 查 |
| **TE-08** | 前端下拉按 provider 分组 | `types.ts` + `profile-form.tsx` | `modelChoices` 带 `optgroup`；`Profile.modelId` 放开为 `string` |

**额外修的两处（不在原 8 项内）**：
- `analyzeWithChat` 遇 `frames.length > 0` 直接报 `MEDIA_UNSUPPORTED`，不静默丢帧后瞎猜。
- 第二段 `validateSelection` 失败时保留 `rejection`（code / reason / rejectedReasons）写入回执，并据此**自动重问一次**（同 `analyzeFrames` 的 attempt 机制）。

---

## 任务统计

| 批次 | 任务数 | 必须同批提交的组 | 说明 |
| --- | --- | --- | --- |
| A | 22 | A-2（TA-03~06）、A-4（TA-11~14）、A-6（TA-18~20） | 其余可单独提交 |
| B | 11 | TB-01~03（拆硬过滤三件套） | TB-04~11 有先后依赖，但可分别提交 |
| C | 6 | 全部 | 命令契约一体，拆开会出现半套校验 |
| D | 8 | TD-03~04、TD-06~08 | TD-01~02 可先独立提交 |
| **合计** | **47** | — | — |
| 暂缓 E | 8 | — | 需 model ID 与 key，另立批次 |

> 只给任务数与同批约束，不给「可独立提交数」——那需要逐条判断，写死一个总数早晚与实际不符。

---

## 已定项 · 标签白名单修正（原「待定项 D-1」，2026-11-23 19:25 已拍板）

> 保留这一段是因为它有证据价值：**不修正的话，白名单会杀掉 71% 的真实标签**。以后再有人想「从严收紧白名单」，先看这里。

**实测（2026-11-23 19:20，本项目真实 24 个资产标签）**：按初版「9 维白名单 + 4 条归并」过滤：

| 结果 | 数量 | 详情 |
| --- | --- | --- |
| 保留 | **7** | 场所 1、景别 1、商品→展示对象 1、展示→展示对象 3、方位→拍摄方位 1、对象→展示对象 1 |
| 丢弃 | **17（71%）** | `结果` 4、`收纳` 4、`颜色` 3、`部件` 3、`动作` 3 |

三个被丢的维度恰恰最有用：**`结果`（结果展示）、`动作` / `收纳`（操作阶段）** 合计 11 条，是「这一镜在做什么」的核心信息。丢掉后第二段选段只剩「景别/中近景」这类无区分度标签，且 71% 必然触发 `TAG_DRIFT`（阈值 50%），每次解析都报警，警告本身失去意义。

**已采纳方案：10 维 + 7 条归并**

| 项 | 内容 |
| --- | --- |
| 白名单 | 原 9 维 + **`状态`**（第 10 维） |
| 归并 | 原 4 条 + **`结果→结果展示`、`动作→操作阶段`、`收纳→操作阶段`** |
| 结果 | 保留 18/24（**75%**），丢的只剩 `颜色`(3) / `部件`(3) 纯视觉描述 |
| `TAG_DRIFT` | 25% < 50% 阈值，不再误报 |

**为什么加「状态」维度**：工作文档 §4.4 的基准资产标签示例里用了 `状态/中间空位`，原 9 维没有它，是示例本身不合规。补上后静置画面（「中间位置空置」）有正式表达位，提示词会引导模型使用；**历史数据的 `收纳/中间位置空置` 仍按归并落到「操作阶段」，不回改**。

**为什么不选另两个方案**：只补归并不加维度（方案①）数据结果相同，但「状态」始终无处安放，等于把矛盾留给下一次；改成纯映射表（方案③）会放弃严格性，后续维度漂移又将失控。
