# CHECKLIST · 验证清单（V0.3 资产级索引与选段改造）

> **用法**：每批开工前看「开始前」，做完逐条打勾。**有一条不过就不进下一批。**
> **上游**：`开发计划-四批次.md`、`TASK-开发任务清单.md`、`工作文档-资产级索引与选段改造.md`
> **与 `checklist.md` 的关系**：`checklist.md` 是 V0.3 主体（T30–T39）的验收登记，本文件只覆盖本次修订部分（资产级索引、白名单、模型选段、写回命令、文案分行）。两者都要过，不互相替代。
>
> **环境常量**（后文用简写）
> ```bash
> export ADB="/Users/heng/Library/Application Support/OpenCut/AdLibrary/ad.sqlite"
> export SAMPLE="81c94827-1bce-4c5b-b66e-fe9c68f2639a"   # IMG_1886.MP4
> export REPO="/Users/heng/Documents/ChatGPT/Mew-code/OpenFilm-Ads"
> export CUT="/Users/heng/Documents/ChatGPT/Mew-code/OpenCut-classic"
> ```
> 测试工具：服务端 `node --test`（Node 22）、Rust/TS 侧 `bun test`（1.4.3）。

---

## 0. 通用检查（每个任务收尾都跑）

> **与 `checklist.md`（C31.1–C39.4）的对应关系**：那份是 V0.3 主体的逐条验收，本文件只验本次修订。**本文件全过 ≠ 主体全过**，两套都要跑。对应关系如下：
>
> | 本文件章节 | 对应既有验收 | 关系 |
> | --- | --- | --- |
> | 1. 批次 A | C31.1、C32.1、C32.2 | 索引产物结构变了（标签上移、片段去标签），**原条目需按新契约重写**，本文件是重写后的版本 |
> | 2. 批次 B | C34.1~C34.3、C35.1~C35.2 | 判定机制从确定性打分改为模型判断；**C34.1 的「与冻结的 V0.2 标签结果对照」口径作废**，改为与人工标注对照 |
> | 3. 批次 C | 无对应 | C37.x 只覆盖人工保存 `chosenRange`；skill 写回是新增能力 |
> | 4. 批次 D | C34.1 的逐镜部分 | 新增「行=镜」语义与重跑对齐，既有验收未覆盖 |
> | 5. 交付前总检 | C31~C39 全部 | 这里只核对问题清单闭环，不替代主体验收 |

- [ ] **语法**：`node --check "$REPO/packages/openfilm/studio/server/ad/media.mjs"`（改哪个文件检查哪个），无输出即通过
- [ ] **未引入新依赖**：`git diff package.json` 为空。本轮所有改动只用 Node 内置模块与既有依赖
- [ ] **没有 `console.log` 残留**：`git diff -U0 | grep -n "^+.*console\.log"` 无输出（调试用 `console.warn` 且带 `[ad]` 前缀）
- [ ] **改动文件清单对齐 TASK**：`git status --short` 列出的文件，能在 TASK 文档里找到对应任务号；有未登记文件说明改漏了或改多了
- [ ] **纯函数有新测试**：涉及 `filterTagDimensions` / `detectLayout` / LCS / 四条校验的任务，对应测试文件已新增用例

---

## 1. 批次 A · 写侧

### 1.1 开始前

- [x] **备份数据库**（热备份，连 WAL 一起）
  ```bash
  sqlite3 "$ADB" ".backup '/Users/heng/Documents/ChatGPT/Mew-code/.workbuddy/backups/ad-before-A-$(date +%Y%m%d-%H%M%S).sqlite'"
  ```
  期望：生成的备份文件 > 1 MB，`sqlite3 <备份> "select count(*) from ad_clip_index"` 返回 6
- [x] **确认起点数据**未变
  ```bash
  sqlite3 "$ADB" "select (select count(*) from ad_clip_index),(select count(*) from ad_segment),(select count(*) from ad_run)"
  ```
  期望：`6|0|1`
- [x] **确认两表尚不存在**
  ```bash
  sqlite3 "$ADB" "select name from sqlite_master where type='table' and name in ('ad_asset_index','ad_asset_opening_override')"
  ```
  期望：空。
  > **不能用 `like 'ad_asset%'`** —— 会匹配到 `ad_asset` 本身，误判成「表已存在」。
- [x] **测试设施就位**：`node --test "$REPO/packages/openfilm/studio/server/ad/media-rules.test.mjs"` 能跑起来（文件不存在时会报缺文件，属正常，TA-09 会创建）

### 1.2 建表（TA-01 / TA-02）

- [ ] 两张表存在且列齐全
  ```bash
  sqlite3 "$ADB" "select name from sqlite_master where type='table' and name in ('ad_asset_index','ad_asset_opening_override')"
  ```
  期望：两行
- [ ] `ad_asset_index` 主键是 `runId`
  ```bash
  sqlite3 "$ADB" "select sql from sqlite_master where name='ad_asset_index'" | grep -c "PRIMARY KEY(runId)"
  ```
  期望：`1`
- [ ] `ad_asset_opening_override` 主键是四元组
  ```bash
  sqlite3 "$ADB" "select sql from sqlite_master where name='ad_asset_opening_override'" | grep -c "PRIMARY KEY(assetId, runId, fromSec, toSec)"
  ```
  期望：`1`
- [ ] **旧表未被改动**
  ```bash
  sqlite3 "$ADB" "select sql from sqlite_master where name='ad_opening_override'" | grep -c "segmentId TEXT PRIMARY KEY"
  ```
  期望：`1`（换键是新建表，不是改旧表）

### 1.3 标签白名单（TA-07 ~ TA-10）

- [ ] **自造维度按新规则归并后保留 7 条、丢 2 条**
  用例输入：`['商品/磁吸收纳板','收纳/挂壁','颜色/白色','部件/刀套','展示/三把剪刀','动作/贴回','对象/剪刀','结果/齐挂','场所/厨房']`
  期望：`kept` = 7 条（`展示对象` 3 条：商品/展示/对象；`操作阶段` 2 条：收纳/动作；`结果展示` 1 条：结果；`场所` 1 条），`dropped` = 2 条（`颜色/白色`、`部件/刀套`）
  > 若 `展示/…` 或 `对象/…` 进了 `dropped`，说明 **TA-08 归并没生效或顺序错了**（必须 `canonicalTag` 在前、`filterTagDimensions` 在后）
- [ ] **真实基线：24 个历史标签的保留率**
  用本文件末尾「真实标签全集」那 24 条跑一遍。
  **期望：保留 18 / 丢弃 6（25%），不触发 `TAG_DRIFT`。**
  历史参照：按初版「9 维 + 4 条归并」只保留 7 / 丢 17（71%），因此才改成 10 维 + 7 条归并。若实测仍是 7/17，说明归并表没改全（漏了 `结果`/`动作`/`收纳` 三条中的任意一条）
  ```bash
  # 从库里取真实 24 条资产标签
  sqlite3 "$ADB" "select json_extract(result,'$.tags') from ad_run where status='completed'"
  ```
- [ ] **7 条同义归并全部生效**
  `方位/正面`→`拍摄方位/正面`、`展示/剪刀`→`展示对象/剪刀`、`对象/剪刀`→`展示对象/剪刀`、`商品/剪刀`→`展示对象/剪刀`、`结果/齐挂`→`结果展示/齐挂`、`动作/贴回`→`操作阶段/贴回`、`收纳/挂壁`→`操作阶段/挂壁`
- [ ] **`状态` 维度是第 10 维**
  `状态/中间空位` 必须 `kept`。若被丢，说明白名单漏了「状态」
- [ ] **合法维度原样保留**：`景别/中景`、`俯仰/平视`、`开场用途/结果开场`、`操作阶段/收纳剪刀`、`内容类别/…` 全部 `kept`
- [ ] **`TAG_DRIFT` 阈值**：构造 10 条标签、丢 6 条 → 有 warning；丢 5 条 → 无 warning
- [ ] **打点含被丢维度去重列表**：warning 内容能看到 `颜色` `部件` 等维度名，不是只报个数量
- [ ] 跑通 `node --test "$REPO/packages/openfilm/studio/server/ad/media-rules.test.mjs"`，全部 pass
- [ ] *（建议）* 把 `studio/server/ad/*.test.mjs` 加进 `packages/openfilm/package.json` 的 `test` 脚本，否则这批测试在 `pnpm test` 里跑不到

### 1.4 契约精简（TA-03 ~ TA-06）

- [ ] `luna-schema.mjs` 里搜不到 3 个已删字段
  ```bash
  grep -c "contentTypes" "$REPO/packages/openfilm/studio/server/ad/luna-schema.mjs"
  ```
  期望：`0`
- [ ] 片段 schema 只剩 5 个字段：`fromSec` / `toSec` / `description` / `usability` / `reason`
- [ ] **`usability` 与 `reason` 未被误删**（这是硬需求，删了遮挡段会进候选）
  ```bash
  grep -c "usability" "$REPO/packages/openfilm/studio/server/ad/luna-schema.mjs"
  ```
  期望：≥1
- [ ] 提示词里不再要求模型输出分类
  ```bash
  grep -n "分类\|category" "$REPO/packages/openfilm/studio/server/ad/media-analysis.mjs" | head
  ```
  期望：没有「为每段标注分类」类指令；若仍提到，必须是「不要输出分类」的否定句
- [ ] 校验函数覆盖新增的三条：区间不重叠、时码不越界、`unusable` 必有 `reason`
- [ ] 构造 3 个反例各跑一次：重叠区间、`toSec > duration`、`unusable` 无 `reason` → 三个都抛 `INVALID_ANALYSIS`
- [ ] 构造 1 个正例：合法 5 段 → 通过，不抛错

### 1.5 解析产物断言（TA-11 ~ TA-14、TA-22）

> 前置：触发 `$SAMPLE` 重新解析（界面操作或等价命令）。跑之前确认 1.1 的备份存在。

- [ ] **资产索引恰好 1 行**
  ```bash
  sqlite3 "$ADB" "select count(*) from ad_asset_index where assetId='$SAMPLE'"
  ```
  期望：`1`
- [ ] **`contentType` 是单值且等于上传分类**
  ```bash
  sqlite3 "$ADB" "select contentType from ad_asset_index where assetId='$SAMPLE'"
  ```
  期望：`操作演示`
- [ ] **`summary` 非空且 ≥20 字**
  ```bash
  sqlite3 "$ADB" "select length(summary), summary from ad_asset_index where assetId='$SAMPLE'"
  ```
  期望：长度 ≥20，内容能看出「三把剪刀 / 磁吸 / 取放」
- [ ] **标签 100% 落在 10 个白名单维度内**
  ```bash
  sqlite3 "$ADB" "select distinct substr(j.value,1,instr(j.value,'/')-1) from ad_asset_index a, json_each(a.tags) j where a.assetId='$SAMPLE'"
  ```
  期望：输出行全部 ∈ `展示对象 操作阶段 结果展示 景别 拍摄方位 俯仰 开场用途 场所 内容类别 状态`。**出现任何其他维度即不通过**
- [ ] **标签数量合理**（不是被白名单杀光）
  期望：≥ 8 条且覆盖 ≥3 个维度。若只剩 1–2 条，说明白名单过严或提示词没引导模型用词表维度 —— 回到 TA-05 改提示词，**不要放宽白名单**
- [ ] **片段表两列是空串不是 NULL**
  ```bash
  sqlite3 "$ADB" "select count(*) from ad_clip_index where assetId='$SAMPLE' and (category is null or tags is null)"
  ```
  期望：`0`
  ```bash
  sqlite3 "$ADB" "select count(*) from ad_clip_index where assetId='$SAMPLE' and (category<>'' or tags<>'[]')"
  ```
  期望：`0`
- [ ] **仍未切片**
  ```bash
  sqlite3 "$ADB" "select count(*) from ad_segment s join ad_run r on r.runId=s.runId where r.assetId='$SAMPLE'"
  ```
  期望：`0`
- [ ] **区间不重叠**
  ```bash
  sqlite3 "$ADB" "select a.ordinal,a.toSec,b.fromSec from ad_clip_index a join ad_clip_index b on a.runId=b.runId and b.ordinal=a.ordinal+1 where a.toSec > b.fromSec"
  ```
  期望：0 行
- [ ] **时码不越界**
  ```bash
  sqlite3 "$ADB" "select count(*) from ad_clip_index where assetId='$SAMPLE' and (fromSec<0 or toSec>6.7)"
  ```
  期望：`0`（样本时长 6.615s，用 6.7 留容差）
- [ ] **片段描述不为空、`usability` 合法**
  ```bash
  sqlite3 "$ADB" "select ordinal,usability,length(description) from ad_clip_index where assetId='$SAMPLE' order by ordinal"
  ```
  期望：每行 `length ≥ 15`；`usability ∈ {usable,degraded,unusable}`；`unusable` 的行 `reason` 非空
- [ ] **记录本次指标**（写进本文件末尾的「实测记录」）：分段数、耗时、标签条数、被丢维度、`INVALID_ANALYSIS` 重试次数

### 1.6 前端连带（TA-18 ~ TA-20）

- [ ] **详情页分类正常显示单值**
  打开素材详情 → 看到「操作演示」，不是空白、不是 `[object Object]`、不是 `undefined`
- [ ] **无分类素材显示「未分类」**
  临时把某条的 `uploadCategory` 置空（或找一条空值素材）→ 显示「未分类」，不是空白区块
- [ ] **目录筛选按单值可用**
  素材目录按「操作演示」筛选 → 能筛到 `$SAMPLE`；按「产品展示」筛选 → 筛不到它
- [ ] **筛选不静默失效**
  浏览器控制台无 `undefined` 相关报错；筛选项列表里只有两个分类值，不是长串自由文本
- [ ] **服务端与前端同批上线**
  `git log --oneline -5` 能看到 TA-14 与 TA-18 在同一次提交或相邻提交。**只上服务端不上前端会拿到 `undefined`**
- [ ] 类型检查通过：`cd "$REPO" && pnpm --filter openfilm typecheck`（若 pnpm 不可用，跳过并记录）

### 1.7 开场覆盖换键（TA-15 ~ TA-17）

- [ ] **写入新表**：对某段区间调开场覆盖接口 → `select * from ad_asset_opening_override` 有 1 行，`fromSec/toSec/revision/tags` 正确
- [ ] **读回一致**：再查该资产的开场标签，返回的是刚写的值
- [ ] **`REVISION_CONFLICT` 生效**：用过期 `expectedRevision` 再写一次 → 返回 409，表中 `revision` 未变
- [ ] **旧表回落**：手工往 `ad_opening_override` 插一条历史记录（配一个存在的 `segmentId`，若无则跳过此项并记录），读侧能读到
- [ ] **版本号会变**：写一次覆盖 → `openingVersion()` 返回值增大
- [ ] **检索缓存失效**：覆盖写入后再检索，不返回旧缓存结果

### 1.8 历史回填（TA-21，可选）

> 本轮只有 1 条素材、且它已按新契约重解析，**回填可以跳过**。若跳，在 1.9 里注明「A-7 未执行」。以下仅在全量素材恢复后执行。

- [ ] **先预览不写库**：`SELECT` 出待回填行数与内容，人工核对 3~5 条
  ```bash
  sqlite3 "$ADB" "select r.assetId, length(json_extract(r.result,'$.description')) as dlen, json_array_length(json_extract(r.result,'$.tags')) as tcount from ad_run r where r.status='completed' and json_extract(r.result,'$.description') is not null limit 10"
  ```
- [ ] **只回填 completed 且有 description/tags 的行**，`status` 其他值一律跳过
- [ ] **`contentType` 不从模型回填**：取 `ad_asset.uploadCategory`，空值按 `uploadedCategory()` 兜底
- [ ] **回填的标签同样过白名单**：回填后跑 1.5 的维度断言，出现词表外维度即失败
- [ ] **回填后 `publishedRunId` 不变**：回填只补索引表，不动发布指针
- [ ] **可回退**：回填前已备份，回退方式是 `DELETE FROM ad_asset_index WHERE createdAt=<本次时间戳>`

### 1.9 批次 A 通过标准

- [ ] 1.1 ~ 1.7 全部打勾
- [ ] **你（人工）验收**：分段边界合理、描述准确、标签覆盖卖点。**这一步没过不许进批次 B**
- [ ] 验收意见记录在本文件末尾

---

## 2. 批次 B · 读侧

### 2.1 开始前

- [ ] 批次 A 已通过并验收
- [ ] 备份数据库（同 1.1 命令，文件名改 `ad-before-B`）
- [ ] 明确「模型调用注入点」已就位：两段式构造与校验是纯函数，**不依赖真实模型也能跑测试**

### 2.2 硬过滤拆除（TB-01 ~ TB-03）

- [ ] **合取分支默认关闭**：构造「磁吸刀套」查询，旧逻辑返回 0 候选，新逻辑不再因缺「套」字而 0 候选
- [ ] **开关可回退**：打开应急开关 → 行为回到旧合取；关闭 → 回到新逻辑。两种状态都跑一遍
- [ ] **`candidateGap()` 三态文案**
  - 无 `ad_asset_index` 的资产 → `index_missing`，提示「待解析」
  - 有索引但模型未选 → `not_selected`，提示「未完成选段」
  - 模型明确 `missing` → `no_content`，提示「缺少某画面」
- [ ] **`legacy` 不再走 `no_content`**
  用一条 `outputKind=legacy` 的旧 run（备份里有）→ 返回 `index_missing`，**不是**「缺少素材」
- [ ] **证据源已换**：删除某条片段的 `tags`（本来就是 `[]`）后，`evidence()` 仍能取到资产标签
  ```bash
  # 资产标签非空时，evidence 输出应包含标签叶子
  sqlite3 "$ADB" "select tags from ad_asset_index where assetId='$SAMPLE'"
  ```

### 2.3 打分降级（TB-04 / TB-05）

- [ ] `matchShotTags` / `groundShotTags` 不再读 `clip.tags`（代码里 `grep` 无 `clip.tags` 读取）
- [ ] `scoreTags()` 只出现在第一段兜底与回执字段里，**不出现在任何「过滤」判断中**
- [ ] 零命中的资产**不被丢弃**：构造一个 `tagRequirements` 与所有资产都不沾边的镜头 → 兜底排序仍返回 5 条（不是 0 条）

### 2.4 两段式输入（TB-06 ~ TB-08）

- [ ] **资产卡字段齐全**：`assetId` / `summary` / `tags` / `contentType` / `durationSec` 五项都有值
- [ ] **上限 5 条**：构造 8 条资产、模型返回 8 条 → 最终只取前 5 条，顺序与模型返回一致
- [ ] **兜底上限 5 条**：模型不可用 → 按维度命中数排序取前 5，回执 `fallback: true`
- [ ] **超 40 条预截断**：构造 45 条资产 → 先公式截到 40 再交模型（用 mock 断言入参条数为 40）
- [ ] **`rangeId` 格式**：`<runId>:<ordinal>`，能反查回 `ad_clip_index` 的唯一行
- [ ] **第二段入参含文案全文**：mock 里断言 `copy` 字段是完整 19 行，不是当前行
- [ ] **第二段入参含 `shot`/`total`**：如 `7` / `19`

### 2.5 输出校验（TB-09 ~ TB-11）

- [ ] **合法返回通过**：5 条合法 `selected` → 全部接受
- [ ] **越界 `rangeId` 被拒**：返回一个不在入参清单里的 id → 整体判非法，**不静默丢弃那一条继续**
- [ ] **子区间越界被拒**：`fromSec/toSec` 超出该片段时码 → 非法
- [ ] **子区间超镜头时长被拒**：镜头 `durationSec=3.2`，子区间 4.5s → 非法
- [ ] **`unusable` 被拒作为候选**：模型返回 `usability=unusable` 的段 → 非法（不是降级接受）
- [ ] **只认 `usable`**：`degraded` 段与 `unusable` 段都不出现在候选里
  > 2026-11-23 19:40 已定：模糊/遮挡/轻微失焦（`degraded`）不进候选，与 spec F08 末、checklist C32.1 一致。代价是「挂回」这类动作的中间过程拿不到，只能报「缺过渡画面」
- [ ] **只有 `degraded` 段可用的资产**：`candidateGap()` 报 `no_content`（缺可用画面），**不报「缺少素材」**（那是索引缺失的文案）
- [ ] **`assetMatches[]` 有内容**：每条含 `assetId` + 一句理由；兜底时含命中维度与分数并标 `fallback:true`
- [ ] **`decision` 是模型原文**：可读、非空
- [ ] **`unavailable` 路径**：停掉模型通道 → 回执 `outcome: "unavailable"`，候选清单保留，**不返回空数组、不报「缺少素材」**
- [ ] **关键用例通过**：文案行「它还配了一个磁吸刀套，剪完直接收进去」→ 能返回「贴回段」与「齐挂段」候选（旧逻辑此处必 0 候选）

### 2.6 批次 B 通过标准

- [ ] 2.1 ~ 2.5 全过
- [ ] **你（人工）验收**：选段是否贴切、`missing` 文案是否说得清缺什么
- [ ] 同输入连跑 3 次，记录结果稳定性（不要求完全一致，但要能解释差异）

---

## 3. 批次 C · 写回

### 3.1 开始前

- [ ] 批次 B 的契约已冻结（字段名不再改）
- [ ] 备份数据库（文件名 `ad-before-C`）
- [ ] 准备一个可用的 `shotId` 与对应的 `queryId` / 两个 revision

### 3.2 正常写入（TC-01 / TC-02 / TC-05）

- [ ] **合法入参被接受**：返回 `accepted: true`，`selectedIds` 与入参顺序一致
- [ ] **三处字段正确**
  ```bash
  # 用实际 shot 存储位置查询，确认：
  # selectedIds = 有序全集
  # candidateIds = 合法合集
  # selection = {source:'skill', queryId, criteriaRevision, publishRevision, decidedAt}
  ```
- [ ] **`chosenRange` 未被写入**（关键）
  ```bash
  # 查询该 shot 的 chosenRange 字段
  # 期望：null / undefined，不是任何区间
  ```
- [ ] **界面表现**：默认填入第一个候选，**候选列表仍然可见**，不是空的
- [ ] **`rejectedReasons` 为空数组**：全部合法时是 `[]`，不是 `null`

### 3.3 三个边界

- [ ] **过期拒收 · `criteriaRevision` 不一致** → `STALE_SELECTION`，库中 `selectedIds` 未变
- [ ] **过期拒收 · `publishRevision` 不一致** → `STALE_SELECTION`，未写库
- [ ] **幂等 · 同 `queryId` 提交两次** → 第二次返回与第一次相同，候选**不叠加**（数量不变）
- [ ] **幂等 · 不同 `queryId` 提交两次** → 两次都生效，第二次覆盖第一次（这是「改了文案重跑」的正常路径）
- [ ] **拒收原因可读**：故意传一条越界 `rangeId` → `rejectedReasons` 指明是「越界」不是泛泛的「非法」
- [ ] **降级不误报**：无 `queryId`（agent 不在场）时，前端提示「未完成选段」，**不提示「缺少素材」**

### 3.4 批次 C 通过标准

- [ ] 3.1 ~ 3.3 全过
- [ ] 单测覆盖：合法 / 越界 / 超长 / 过期 / 重复 五种输入
- [ ] 手工回归：选完段后刷新页面，选择结果仍在

---

## 4. 批次 D · 编排

### 4.1 开始前

- [ ] 批次 A / B / C 全过
- [ ] 准备 19 行文案（每行一个镜头），确认行数与内容
- [ ] 备份数据库（文件名 `ad-before-D`）

### 4.2 分行识别（TD-01 / TD-02）

- [ ] **19 行文案判为 `lines`**：`detectLayout()` 返回 `'lines'`
- [ ] **散文判为 `prose`**：一段 300 字连续文字 → `'prose'`
- [ ] **边界用例**
  - 2 行 → `prose`（行数不足 3）
  - 3 行但空行占 2 行 → `prose`（非空率 33%）
  - 3 行且每行 45 字 → `prose`（超 30 字上限）
  - 3 行短句无空行 → `lines`
- [ ] **显式传入优先**：传 `layout:'prose'` 时，即使命中 lines 规则也按 prose 走

### 4.3 一比一映射（TD-03 / TD-04）

- [ ] **19 行 → 19 镜**，无 `Math.min` 截断
- [ ] **逐行对应**：第 N 镜的 `voiceover` 严格等于第 N 行（去首尾空白后）
- [ ] **时长按字数/5**：10 字的行 → 2.0s
- [ ] **`prose` 模式零回归**：拿一段旧散文走 prose 路径，产出与改造前**逐字段一致**（改造前先存一份快照对比）
- [ ] **空行被跳过**：19 行里有 2 个空行 → 17 镜（不是 19 镜带 2 个空镜头）

### 4.4 LCS 对齐（TD-05 ~ TD-08）

- [ ] **中间删一行**：删第 10 行 → 只剩 18 镜，**第 11~19 镜的 `shotId` 与选段全部不变**
  > 这是最关键的一条。若后面 9 镜全部 `stale`，说明退回了逐位比对
- [ ] **改一行文字**：第 7 行改一个字 → 只有第 7 镜 `stale=true`，其余不变
- [ ] **头部插入一行**：新增第 1 行 → 只新增 1 镜（`visual` 空），原 19 镜 `shotId` 不变
- [ ] **尾部加两行**：只新增 2 镜，原镜头不动
- [ ] **整段替换**：19 行全换 → 19 镜全部 `stale` 或新建（不能错位复用）
- [ ] **`normalize` 不过度归一**：「收纳完成」vs「收纳 完成」（多空格）→ 视为同一行；「收纳完成」vs「收纳完毕」→ 视为不同行
- [ ] **`stale` 语义正确**：`stale` 镜头的 `selectedIds` 仍在库里，但**不自动填到时间线**；界面有「文案已变更，选段待确认」提示
- [ ] **重新选段后清 `stale`**：对 stale 镜重跑选段 → `stale` 变 false

### 4.5 端到端（19 行）

- [ ] 19 行文案完整跑通：分行 → 19 镜 → 每镜 `visual`/`tagRequirements` → 检索 → 选段 → 写回
- [ ] **19 镜都有选段结果**（本项目只有 1 条素材，允许部分镜 `missing`，但 `missing` 必须说明缺什么画面）
- [ ] **默认填入生效**：每镜时间线默认是 `selected[0]`
- [ ] **候选可替换**：点开某镜能看到其余候选并切换
- [ ] **改文案重跑**：改第 7 行 → 只重跑第 7 镜的选段，其余镜头不重跑
- [ ] 全流程无报错，浏览器控制台干净

### 4.6 批次 D 通过标准

- [ ] 4.1 ~ 4.5 全过
- [ ] **你（人工）验收**：19 镜的画面选择是否整体成立
- [ ] **Classic 侧测试全 pass**（含新增的 lines / LCS 用例）
  ```bash
  cd "$CUT" && bun test rust/ad-script/copy.test.ts
  ```

### 4.7 模型通道补充（2026-11-23，DeepSeek 多模态）

- [x] 能力核对：`deepseek-flash`（V4.1 Flash）`input_modalities: ["text","image"]`；`deepseek-chat`、`deepseek-reasoner` 已是它的别名；`deepseek-v4-pro` 只读文字
- [x] 素材解析改走图片：抽帧按 `image_url` 随 user 消息发出，顺序对应 `frameTimesSec`
- [x] 结构化输出统一 `thinking:{type:"disabled"}` + `max_tokens:8192`（V4 默认先思考，会吃掉 JSON 预算）
- [x] 实测 4.5 秒原片 9 帧：单条解析约 5 秒，`publishedModelId=deepseek-flash`，分段 0→4.5 秒连续覆盖，描述落到刀套颜色与钳口结构
- [x] 选段回归：同通道 `find_clips` 5.1 秒返回 `matched`
- [x] 纯文本模型（`deepseek-v4-pro`）在抽帧前拒绝，报 `MEDIA_UNSUPPORTED` 并给出可操作提示

---

## 5. 交付前总检

- [ ] **问题清单逐条闭环**（P-01 ~ P-13）
  | 问题 | 闭环判据 |
  | --- | --- |
  | P-01 | `ad_asset_index` 存在且有数据 |
  | P-02 | 片段级无 `tags`/`category` 写入 |
  | P-03~P-06 | 属 5.1，本轮不闭环（暂缓） |
  | P-07 | `refreshShot` 无合取过滤 |
  | P-08 | `legacy` 报「待解析」 |
  | P-09 | 19 行 → 19 镜，无堆叠 |
  | P-10 | `applyShotSelection` 可写回 |
  | P-11 | 标签 100% 在白名单 |
  | P-12 | 片段无 `category` |
  | P-13 | 开场按「资产+区间」存取 |
- [ ] **文档同步复核**（编码前已完成首次修订 2026-11-23 19:55，交付前再核一遍）
  - 对照 `开发计划-四批次.md` §0.3 的 18 处修订逐条确认仍成立：`prd.md`（D05、目标 1/2、流程 1/3、风险表）、`spec.md`（文首修订说明 + F08 输出/标签/发布物 + F09 检索对象 + AC31/AC32/AC34）、`详细设计.md`（索引发布/逻辑段/§2-4/§3-2）、`checklist.md` C34.1、`task.md` T31/T32/T33、`plan.md` P08/P09
  - 判据：全目录搜 `contentTypes`、段级 `category`、「合并排序」「确定性打分是主判定」，除修订说明外不应再出现
  - `checklist.md` C32.1 **保持原样**（「排除 degraded」本来就与本轮结论一致，不要顺手改成允许）
- [ ] **文档同步**：工作文档 §8 决策记录与实际实现无偏差（有偏差就改文档，不要留两套说法）
- [ ] **备份完整**：`ad-before-A/B/C/D` 四个备份都在，且能打开
- [ ] **素材状态**：`$SAMPLE` 可用，其他 26 条仍待恢复（不在本轮范围）
- [ ] **回退演练**：`git revert` 最近一批 → 应用能正常启动、旧数据能读；再 revert 回来
- [ ] **已知未做项写清**：DeepSeek 接入、全量素材恢复、跨资产检索验证、候选数量策略

---

<a id="batch-results"></a>

## 6. 实测记录（跑一次填一次）

| 日期 | 批次 | 分段数 | 耗时 | 标签数 | 被丢维度 | 重试次数 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-11-23（改造前基线） | — | 6 | ~150s | 24 | 0（无白名单） | 1 | 旧契约，11 个维度 |
| 2026-11-23 | A · 历史解析回放 | 6 | 2.006s（含状态轮询） | 18/24 | 颜色、部件 | 0（作业未重试） | 在复制库对真实原片重新抽帧，复用历史模型结果验证新写入。15 张帧图，0 个物理裁片。 |
| | A · 真实模型重跑 | | | | | | 待执行及人工验收 |
| 2026-11-23 | B · 实拍描述回放及固定选段回包 | 5 段送入选段，2 段被选 | — | — | — | 0（固定回包） | 镜 7/19 带全文。选中挂回 `4.501667–5.508333s` 和齐挂 `5.508333–6.615011s`，排除 `3.526667–4.501667s` 模糊段。同输入三次结果一致。 |
| 2026-11-23 | C · 写回与刷新验证 | — | — | — | — | — | 复用 TB-09，按镜头与查询编号保存回执。校验过期、越界、超长和重复请求。刷新后建议与版本存在，人工确认区间只在人工操作后生成。 |
| 2026-11-23 | D · 分行与对齐（代码级） | 19 | — | — | — | 0 | `detectLayout` / `planCopy` lines / `alignShots` 全部通过 51 项 `bun test`。19 行 → 19 镜，改一行只该镜 `stale`，删除/插入/整段替换均不错位。改行时画面原为口播兜底的跟着新行重算，模型或人工写的画面保持不动。 |
| 2026-11-23 | D · 模型通道 | 1 | — | — | 4.9 秒 | 0 | 本机 codex CLI 直连 `chatgpt.com` 超时（模型缓存缺字段 + `rmcp` 连接被拒）；注入 `OPENCUT_AD_SCRIPT_PROXY` 后经 127.0.0.1:7890 正常返回 `{"ok":true}`。`modelProvider` 默认 codex，`chat` 通任意 OpenAI 兼容端点，配置不全直接报错不静默降级；4 项 `model-server.test.ts` 通过。 |
| 2026-11-23 | D · DeepSeek 通道实测 | 19 | — | — | 10.5 秒 | 0 | `PROVIDER=chat` + `api.deepseek.com/v1` + `deepseek-chat`。19 行文案建 19 镜骨架后补画面，`materializeModel` 一次校验通过、未触发修正重试；画面具体且不重复口播。同通道最小请求 0.9 秒。`planCopy` 得 19 镜 27.6 秒（目标 19 秒，差距来自文案总字数本身超出 19 秒容量，非分配错误）。纯文本模型传参考图前直接报错，不发无用请求；视觉放行规则与 `OPENCUT_AD_SCRIPT_VISION` 共 6 项测试通过。 |
| 2026-11-23 | D · 资产索引缺失定位与补齐 | 27 | — | — | 4 分钟 | 0 | 真因：写 `ad_asset_index` 的代码是 `577ae76`（19:49）才加入的，而执行解析的 next-server 于 15:37 启动且从未重启；`local-library.mjs` 用 `import(pathToFileURL(...))` 无 cache-busting，ESM 缓存使该进程仍在跑旧模块，故 26 次解析（19:56–20:25）只写片段与帧、未写资产索引。另有两套判据：`browseClips` 走 `inventory:true` 跳过校验（素材管理显示正常），`find_clips` 走 `inventory:false` 依赖该表（判为 legacy 并整片排除）。处理：备份 `ad.sqlite` 后按写端同一函数（`canonicalTag` + `filterTagDimensions` + `uploadedCategory`，`durationSec` 取 `ad_asset.metadata`，与写端 `view.durationSec` 同源）回填 27 行，缺失归零；重启 dev 后 `find_clips` 返回 `outcome=matched`、26 原片 / 84 区间，目录不再出现「尚未发布资产级描述索引」。注：带 `terms` 的选段会走模型二阶段，单镜耗时约 4 分钟，为后续优化点。 |
| 2026-11-23 | D · 19 镜真实素材端到端 | 19 | — | — | 15.4 秒 | 19 | 真实素材（`rwMQx06U0vif`，28 个原片 / 84 段）跑完整链路：19 行 → DeepSeek 补画面 15.4 秒（能复述「粉色/紫色/白色手柄」「白色收纳板」等真实特征）→ 检索。当时 `ad_frame` 927、`ad_clip_index` 102、`ad_run` 27 均在，但 `ad_asset_index`（资产级描述索引）为 **0 条**；`find_clips` 走 `assetIndexFor()` 只查该表，故返回 `outcome=incomplete`。设 `OPENCUT_AD_LEGACY_INDEX_MATCHING=1` 后改走 `browseClips`，84 段全部进 `matches`（`score` 恒为 0、不做语义筛选），三镜拿到完全相同的 26 个候选。**此处初判「需重新发布资产级索引」有误**，真因见上一行。 |
| 2026-11-23 | D · 原片预筛修正（TB-07） | 27 | — | — | <1 秒 | 0 | 复核实测：旧公式 `dimensions()` 只取标签维度名（`操作阶段`），丢掉 `/` 后的值，27 个原片里「展示对象 26/27、操作阶段 25/27、结果展示 15/27」，一镜三需求下 **15 个并列满分**；且 `modelAssetLimit=40` > 27，截断逻辑根本没执行，27 张卡全进 prompt（16.9 KB）。改为三级计分（完整标签 3 分 / 同维度 1 分 / 描述命中词 2 分、封顶 3 条）、上限降到 12。真实数据复验：「剪断蔬菜」镜头 `61efaa62` 8 分领先第二名 4 分，区分度成立。`selection-rules.test.mjs` 7 项通过（含新增「完整标签优于同维度、描述命中计分」1 项）。 |
| 2026-11-23 | E · DeepSeek 选段端到端 | 1 | — | — | 4.9–6.5 秒 | 0 | `ad_profile` 切到 `{providerRef:"deepseek", modelId:"deepseek-chat"}`，`credentialAvailable:true`。`find_clips` 走完整两段：27 原片 → 预筛 12 张卡 → DeepSeek 选原片（1.3 秒，理由能点名「白色收纳板上三把彩色厨房剪、手部取下紫色剪后重新挂回」）→ 该原片 5 段 → 选片段（1.7 秒）→ `validateSelection` 通过。连跑 4 次 3 次 `matched`，单次 4.9–6.5 秒（**此前同链路约 4 分钟**）。失败 1 次为模型把相邻段时间串位，已加 `rejection` 回执字段 + 一次基于拒绝原因的重问；改前成功率约 1/3，改后约 3/4。**限制**：`deepseek-chat` 无视觉能力，`analyzeWithChat` 遇 `frames.length > 0` 直接报 `MEDIA_UNSUPPORTED`，故解析素材仍须视觉模型。 |

批次 A 热备份位于工作区 `.workbuddy/backups/ad-before-A-2026-11-23-194222.sqlite`，大小 1,765,376 字节，完整性检查通过。起点的逻辑段、物理段和作业数为 `6|0|1`。回放证据位于同目录的 `ad-batch-A-replay-2026-11-23.json`。

批次 A 配套引擎提交为 `577ae76`。引擎与标签规则合计 23 项、Classic 分镜与路由及 Skill 合计 42 项通过。引擎类型检查、Classic 生产构建通过。隔离 Chrome 验证分类筛选、单值详情、「未分类」兜底、问题段原因、取帧、原片选段和 H.264/AAC 导出。Web lint 为 0 错误、28 条已有警告。可选 TA-21 跳过。

用户确认 A 回放后继续开发 B。B 开工前热备份为 `.workbuddy/backups/ad-before-B-2026-11-23T12-27-21-450Z.sqlite`，完整性检查通过，存在 102 条逻辑段和 27 条作业记录，尚无资产级索引表。B 回放结果见 `.workbuddy/backups/ad-batch-B-replay-2026-11-23.json`，由隔离库和固定回包产生。

B 的引擎与规则测试 29 项，Classic 分镜、路由和 Skill 测试 44 项通过。引擎类型检查、Classic 生产构建和隔离 Chrome 通过。Chrome 从真实分镜入口触发两次文本选段请求，保存原片 `0.5–2.0s` 后直接导出 `1080×1920` H.264/AAC，完整解码通过，0 个中间裁片。选段使用本机模拟服务，实拍样本的真实模型判断及人工复核待验收。

C 开工前热备份为 `.workbuddy/backups/ad-before-C-2026-11-23T12-36-00-959Z.sqlite`，完整性检查通过。写回与路由专项 6 项通过，覆盖跨资产候选顺序、无回包、两个版本失效、非法区间与重复查询回执。生产 Chromium 验证选段建议持久化及刷新恢复，确认保存后实际时间线仍使用原片 `0.5–2.0s`。Web lint 为 0 错误、28 条已有警告。

**人工验收意见**：

| 批次 | 验收人 | 结论 | 备注 |
| --- | --- | --- | --- |
| A | 用户 | 确认回放结果并继续 | 本次确认以历史解析回放为依据。 |
| B | | | |
| C | | | |
| D | | | |

---

## 附录 · 真实标签全集（测试夹具）

来源：`ad_run.result.tags`，`ad_run` 仅 1 条 `completed`，`assetId=81c94827…`。作为白名单过滤的固定用例，改动前后都拿这套跑，避免用编造用例自证。

```json
[
  "场所/厨房台面", "商品/厨房剪钳", "收纳/竖直悬挂", "颜色/粉色紫色白色",
  "部件/金属钳口", "部件/环形手柄", "展示/三把剪钳", "颜色/粉紫白",
  "景别/中近景", "方位/正面", "动作/取下", "对象/紫色厨房剪钳",
  "部件/手柄", "结果/中间位置空出", "展示/两把剪钳", "收纳/中间位置空置",
  "颜色/粉色白色", "动作/移回", "结果/靠近中间挂位", "动作/挂回",
  "收纳/重新悬挂", "结果/三把剪钳归位", "收纳/并排悬挂", "结果/全部归位"
]
```

**维度分布（11 个，其中 8 个在词表外）**：

| 维度 | 条数 | 白名单内？ | 按 7 条归并的去向 |
| --- | --- | --- | --- |
| 场所 | 1 | ✅ | 保留 |
| 景别 | 1 | ✅ | 保留 |
| 商品 | 1 | ❌ | → 展示对象 |
| 展示 | 3 | ❌ | → 展示对象 |
| 方位 | 1 | ❌ | → 拍摄方位 |
| 对象 | 1 | ❌ | → 展示对象 |
| 结果 | 4 | ❌ | → 结果展示 |
| 收纳 | 4 | ❌ | → 操作阶段 |
| 动作 | 3 | ❌ | → 操作阶段 |
| 颜色 | 3 | ❌ | **丢弃**（纯视觉描述，可接受） |
| 部件 | 3 | ❌ | **丢弃**（纯视觉描述，可接受） |

**按 10 维 + 7 条归并的预期结果：保留 18 / 丢弃 6（25%）**

> 历史对照：初版「9 维 + 4 条归并」只保留 7 / 丢 17（71%），会误杀 `结果`/`收纳`/`动作` 共 11 条核心信息，且必然触发 `TAG_DRIFT`。这也是 19:25 修正维度表的直接原因。

**片段级标签**（6 段，同样要过白名单）：

```json
[
  ["展示/三把剪钳","收纳/竖直悬挂","颜色/粉紫白","景别/中近景","方位/正面"],
  ["动作/取下","对象/紫色厨房剪钳","部件/手柄","结果/中间位置空出","景别/中近景"],
  ["展示/两把剪钳","收纳/中间位置空置","颜色/粉色白色","景别/中近景"],
  ["动作/移回","对象/紫色厨房剪钳","结果/靠近中间挂位","景别/中近景"],
  ["动作/挂回","对象/紫色厨房剪钳","收纳/重新悬挂","结果/三把剪钳归位","景别/中近景"],
  ["展示/三把剪钳","收纳/并排悬挂","颜色/粉紫白","结果/全部归位","景别/中近景","方位/正面"]
]
```

> 改造后这些片段标签**不再写库**（`tags='[]'`），但保留在这里作为「模型输出长什么样」的参照，用于验证提示词改动是否真的改变了模型的输出习惯。
