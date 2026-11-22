# OpenCut Classic V0.2 开发任务与任务级测试

适用版本为 V0.2 开发稿，初次审计的产品提交为 `f6eb01c`，T04 开发提交为 `361cbe9`。这里的 T 是开发任务；每个 T 下的 C 是可单独失败的验收用例；E 是在指定环境中得到的执行证据。交付一个任务需核对该任务的全部适用 C。若只测过正常分支、依赖使用替身或缺少真实服务验证，应记录对应范围；正式发布还须通过 T26。

[需求与原文出处](./spec.md) · [实施 Plan](./plan.md) · [逐项验收 Checklist](./checklist.md) · [实际测试记录](./test-results.md)

V0.2 原有 109 条检查、26 个任务已完成。Skill 系统增补按 T27 单独登记。 [逐条状态](./checklist.md) · [工程及正式端到端](./test-results.md#e12)

## 开发者如何复验一个任务

以 T04 为例，PRD 的 F02 要求一场对话可操作多个项目，用户在 Q06 明确了点名顺序。Plan P02 给出队列与运行身份。准备两份可区分的稿件，从聊天提交一次写入两个项目的请求，记录两次持久化结果及顺序，并核对各自的运行身份。只观察「两个项目都没被改错」无法证明两项操作已执行。[T04 验收场景](./checklist.md#t04) · [开发后正向与恢复测试 E10](./test-results.md#e10)

下列命令在 Classic 仓库根目录运行，M 在相邻共享引擎目录运行。U、G、W 为已有回归，Q 为本次补的多项目正向探针。浏览器脚本需要本机 Chrome、Playwright 依赖和 3101 开发服务；W 还需原有实拍基准素材。G 使用隔离素材响应和可解码 MP4。每项测试的实际环境及退出码见执行记录。

| 代号 | 命令或入口 | 用途 |
| --- | --- | --- |
| U | `cd apps/web && bun test ../../rust/ad-script/storyboard.test.ts src/core/managers/__tests__/save-manager.test.ts` | 本地商品/分镜/路由规则、保存与切项目。 |
| G | `node script/ad-generation-readiness-smoke.mjs` | 隔离项目的真实原生时间线、聊天无写入边界、两入口、陈旧确认。 |
| W | `node script/ad-workbench-smoke.mjs` | 实拍目录、本地规则、工作台 UI、查片、改稿与生成回归。 |
| Q | `node script/ad-multiproject-acceptance.mjs` | 默认分别改 A、B 的字幕。参数 `b-a` 反转点名顺序，`shared` 测相同字幕，`resume` 测中断恢复，`ambiguous` 测同名选择。 |
| M | `cd ../OpenFilm-Ads && PATH="$PWD/packages/openfilm/.dev/tools/bin:$PATH" node --test packages/openfilm/studio/server/ad-media.test.mjs` | 共享引擎现有合同；需检查跳过项。旧分窗用例通过不能验收新版整片算法。 |
| TS / L / B | `cd apps/web && ./node_modules/.bin/tsc --noEmit --incremental false`；分别从仓库根运行 `bun run lint:web`、`bun run build:web` | 类型、静态风格与生产构建分别判定；具体失败或环境限制见执行记录。 |

既有代码落点按目录简写。[分镜与意图](../../rust/ad-script/) · [聊天与工作稿存储](../../apps/web/src/components/editor/ad-workbench/) · [原生时间线](../../apps/web/src/lib/ad-timeline/) · [素材库工作台](../../apps/web/src/components/editor/ad-library/) · [Classic 素材适配器](../../script/ad-library/local-library.mjs) · [共享素材引擎](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/) · [回归脚本](../../script/)。

## 依赖与执行顺序

可先独立开发 T02 的识别合同、T03 的存储、T18 的宿主合同、T13–T15 的素材发布以及 UI。对已存在项目，T04 依赖 T03、T18 和该次改动使用的业务工具。只有请求需创建新项目时，才增加 T05。T06–T12 先用可复现的已发布片段验证，最终接入 T13–T16 的实际输出。T19 的调度、T21 的评测和 T26 的整版验收按消费关系推进。现有各入口可先回归，不能代替这些新增能力的验收。

## 对话与项目

<a id="t01"></a>

### T01 聊天只读边界

依据为 [F01](./spec.md#f01)／PRD 三、六，AC01、AC16；意图 Spec 独立查看与导出问询。[P01 实施设计](./plan.md#p01) · [T01 独立检查项](./checklist.md#t01)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可独立验收。 |
| 当前代码与测试位置 | [chat.ts](../../rust/ad-script/chat.ts) · [index.tsx](../../apps/web/src/components/editor/ad-workbench/index.tsx) |
| 输入、改动与交付 | 聊天发送入口和 rust/ad-script/chat.ts 共用对原消息的判断。用户原话、示例和引用文字分别处理；导出问询交给现有预检读取真实场景。 |
| 任务完成判据 | 保存两镜初剪，依次发送「不要重做，第二镜先看看」「导出当前版」「能导出吗」。核对回复、草稿修订、实际场景、导出作业和弹窗。用例外输入「第二镜换成剪肉，先给我看看」交 T09。 |
| 验证入口 | U + G，核对已确认的只读动作；完整输入集见本组检查。 |
| 当前证据 | 5/5 项已通过。 [本轮验收](./conversation-verification.md) · [分项检查](./checklist.md#t01) |

<a id="t02"></a>

### T02 识别三类意图并补齐执行槽位

依据为 [F01](./spec.md#f01)／PRD 三，AC02；意图 Spec 的生成、调整和兜底槽位。[P01 实施设计](./plan.md#p01) · [T02 独立检查项](./checklist.md#t02)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可先以受控模型结果验证，真实续接联调依赖 T03。 |
| 当前代码与测试位置 | [chat.ts](../../rust/ad-script/chat.ts) · [types.ts](../../rust/ad-script/types.ts) · [route.ts](../../apps/web/src/app/api/ad-script/route.ts) |
| 输入、改动与交付 | 在 rust/ad-script/chat.ts、types.ts 和模型 API 定义 intent、route、target、constraints、missingFields。生成核对商品、SKU、侧重与主旨，调整区分原目标和替换文字，兜底查片取得真实候选。 |
| 任务完成判据 | 输入同名项目、两个可选 SKU、「第二镜处理一下」和无分镜请求，分别只补缺项。测试「重写整稿」与「重做第二镜」路由不同，并记录是否误调工具。 |
| 验证入口 | U、W 可复验已覆盖的分支；同名项目及真实模型需按清单从侧栏操作。 |
| 当前证据 | 6/6 项已通过。 [本轮验收](./conversation-verification.md) · [分项检查](./checklist.md#t02) |

<a id="t03"></a>

### T03 同一会话切项目、续接追问和迁移旧会话

依据为 [F02](./spec.md#f02)／PRD 四，AC02、AC03、N01、N02；意图 Spec 的会话恢复。[P02 实施设计](./plan.md#p02) · [T03 独立检查项](./checklist.md#t03)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可先独立创建旧版浏览器库。 |
| 当前代码与测试位置 | [chat-sidebar.tsx](../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) · [task-store.ts](../../apps/web/src/components/editor/ad-workbench/task-store.ts) |
| 输入、改动与交付 | 在 chat-sidebar.tsx 的会话库和 task-store.ts 的工作稿存储之间建立 conversationId + projectId 绑定，恢复 activeStoryboardId、activeSceneId、pendingRunId，历史 ID 原样保留。 |
| 任务完成判据 | 旧 A 会话升级后连接 B，分别发起追问，刷新切回 A，用「用黑柄款」回答。比较两个项目的待办、脚本、候选和消息归属；延迟返回的 A 查询只能写 A。 |
| 验证入口 | 用两个浏览器页和旧库副本执行本组迁移/恢复场景；W 只覆盖单项目对话。 |
| 当前证据 | 5/5 项已通过。 [本轮验收](./conversation-verification.md) · [分项检查](./checklist.md#t03) |

<a id="t04"></a>

### T04 按点名顺序执行多项目任务

依据为 [F02](./spec.md#f02)／PRD 四、八，Q06 本次用户决定；AC03、N01、N02。[P02 实施设计](./plan.md#p02) · [T04 独立检查项](./checklist.md#t04)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 两个实际已存在的项目、T03 会话绑定、T18 工具权限及相应的单项目写入。创建新项目的分支另依赖 T05。 |
| 当前代码与测试位置 | [chat-sidebar.tsx](../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) · [task-store.ts](../../apps/web/src/components/editor/ad-workbench/task-store.ts) · [ad-multiproject-acceptance.mjs](../../script/ad-multiproject-acceptance.mjs) |
| 输入、改动与交付 | 在会话提交和运行调度之间新增持久化队列。保留 messageId、用户原文顺序、每项独立 runId 与 projectId，后续写入和回执按任务归属提交。 |
| 任务完成判据 | 准备 A、B 两个实际项目和各自基线，从同一聊天点名先 A 后 B。读取两个运行、两次实际结果和时间顺序，核实同消息重放不重复提交。再换 B、A 顺序，结果随用户顺序改变。 |
| 验证入口 | 运行 Q 的五种参数检验持久化、执行身份、回执归属、中断恢复和同名候选，另运行 G 的 button 场景验证点名不存在的项目时没有误写。 |
| 当前证据 | 6/6 项已通过。 [本轮验收](./conversation-verification.md) · [分项检查](./checklist.md#t04) |

<a id="t05"></a>

### T05 识别另一条广告后创建项目并绑定任务

依据为 [F01](./spec.md#f01)、[F02](./spec.md#f02)／PRD 三、四，意图 Spec 新任务与原任务；工具 Spec 项目创建；AC02、AC03。[P02 实施设计](./plan.md#p02) · [T05 独立检查项](./checklist.md#t05)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T02、T03、T18。 |
| 当前代码与测试位置 | [index.tsx](../../apps/web/src/components/editor/ad-workbench/index.tsx) · [project-manager.ts](../../apps/web/src/core/managers/project-manager.ts) |
| 输入、改动与交付 | 将 project-manager.ts 的创建能力接入受控工具，在真实 ID 成功返回后绑定新任务；沿用原广告时读取并更新原工作稿。正式工具名称在注册时确定。 |
| 任务完成判据 | 在已有草稿的 A 中分别请求继续旧广告和另做一条广告。后者补项目名称后只创建一次。模拟创建失败，核对 A 仍可恢复；按钮创建能力另外见 T23。 |
| 验证入口 | 用真实项目列表记录创建前后 ID，模拟一次宿主保存失败；W 只覆盖按钮。 |
| 当前证据 | 3/3 项已通过。 [本轮验收](./conversation-verification.md) · [分项检查](./checklist.md#t05) |

## 文案、分镜和初剪

<a id="t06"></a>

### T06 选择采用文案并按需要优化或拟写

依据为 [F03](./spec.md#f03)／PRD 三、四，AC19；Skill Spec 文案生成与优化、约 5 字/秒样例。[P03 实施设计](./plan.md#p03) · [T06 独立检查项](./checklist.md#t06)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T02 输出主旨、SKU 与文案要求。 |
| 当前代码与测试位置 | [route.ts](../../apps/web/src/app/api/ad-script/route.ts) · [model.ts](../../rust/ad-script/model.ts) · [draft.ts](../../rust/ad-script/draft.ts) |
| 输入、改动与交付 | 起草调用方将用户文案、明确优化标记、保留句、目标时长与已问过文案的状态传入文案分支。已有原稿直传，优化与拟写调用相应 Skill，产物作为 T07 的输入。 |
| 任务完成判据 | 用同一段含 20 个中文字的文案分别要求直用和优化且保留原句。第三次只给主旨，补问后仍未提供文案。记录追问次数、是否调文案 Skill、实际采用文字与传给分镜的输入。 |
| 验证入口 | 按 C06 组分别记录采用文案与调用轨迹；U 的已有脚本断言只作前置回归。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t06) |

<a id="t07"></a>

### T07 用证据起草分镜并保存实际工作稿

依据为 [F03](./spec.md#f03)／PRD 二、四，AC04、AC14、AC19；脚本生成 Skill 的 draft。[P03 实施设计](./plan.md#p03) · [T07 独立检查项](./checklist.md#t07)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T06、T08、T18；需有同 SKU 已发布片段。 |
| 当前代码与测试位置 | [index.tsx](../../apps/web/src/components/editor/ad-workbench/index.tsx) · [draft.ts](../../rust/ad-script/draft.ts) · [task-store.ts](../../apps/web/src/components/editor/ad-workbench/task-store.ts) |
| 输入、改动与交付 | 在 ad-workbench/index.tsx、rust/ad-script/model.ts、draft.ts 与 task-store.ts 接起草前试查、生成有序分镜、逐镜查片、保存。保留用户镜序、证据出处、条件和实际修订，后续同任务更新同一工作稿。 |
| 任务完成判据 | 分别输入文案、需求、已有两镜脚本。录下四阶段调用顺序，用一镜有素材、另一镜没有的实库核对候选与缺口、草稿 ID 与重开后的修订。用采用文案核对计划时长和截取参数。 |
| 验证入口 | W + U 作可用基线。按本组从真实模型入口观察每阶段回执与持久化数据。 |
| 当前证据 | 5/5 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t07) |

<a id="t08"></a>

### T08 逐镜查片、逆序回包与失败重试

依据为 [F03](./spec.md#f03)、[F05](./spec.md#f05)／PRD 五，AC04、AC05；工具 Spec 的 clip_search、clip_inspect。[P03 实施设计](./plan.md#p03) · [T08 独立检查项](./checklist.md#t08)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T03 的关联键及 T18。独立测试可用已有发布片段。 |
| 当前代码与测试位置 | [projection.ts](../../apps/web/src/components/editor/ad-workbench/projection.ts) · [search.ts](../../rust/ad-script/search.ts) · [local-library.mjs](../../script/ad-library/local-library.mjs) |
| 输入、改动与交付 | 在 projection.ts 的搜索和 local-library.mjs 的素材适配层按项目、SKU 限定结果，随每次请求保留 shotId、queryId 和条件修订。重新检索仅覆盖受影响镜头，保留人工缩小的候选范围。 |
| 任务完成判据 | 拦截两镜响应令第二镜先返回，修改第一镜条件后放回旧结果，再注入单镜失败。核对旧结果未覆盖，只有失败镜发起重试；无匹配、待解析和调用失败分别显示。 |
| 验证入口 | W 可注入单镜查询失败，U 检验 SKU/范围；用可控响应补逆序与过期条件。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t08) |

<a id="t09"></a>

### T09 定点改稿、分割片段定位与方案确认

依据为 [F04](./spec.md#f04)／PRD 三、四，AC06、AC07、AC14、AC15；脚本 Skill 的 amend。[P04 实施设计](./plan.md#p04) · [T09 独立检查项](./checklist.md#t09)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T03、T07、T08；实际换片依赖 T11 的确认机制。 |
| 当前代码与测试位置 | [storyboard-edit.tsx](../../apps/web/src/components/editor/ad-workbench/storyboard-edit.tsx) · [order-preview.tsx](../../apps/web/src/components/editor/ad-workbench/order-preview.tsx) · [index.ts](../../apps/web/src/lib/ad-timeline/index.ts) |
| 输入、改动与交付 | 复用 storyboard-edit.tsx、order-preview.tsx 和原生时间线。按选中目标读最新场景，将修改定位到 shotId 或 elementId。提出字段差异，需要预览时给对比方案；涉及邻镜时带前后位置和受影响范围。 |
| 任务完成判据 | 分割第二镜后要求「后半段换成剪肉，先给我看看」。比较提案前后草稿及两条原生片段，未确认零写入；先人工移动邻镜，再点旧提案，需返回冲突，重新确认最新版才写。 |
| 验证入口 | G、W 复验无写入方案和改序，按本组在两个标签页实测确认冲突。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t09) |

<a id="t10"></a>

### T10 按真实候选就绪情况生成初剪

依据为 [F04](./spec.md#f04)／PRD 四、八，AC26；工具 Spec 的 timeline_generate 就绪规则。[P04 实施设计](./plan.md#p04) · [T10 独立检查项](./checklist.md#t10)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 输入为已审阅分镜和本次有效候选，查询故障分支依赖 T08。 |
| 当前代码与测试位置 | [generation.ts](../../rust/ad-script/generation.ts) · [index.ts](../../apps/web/src/lib/ad-timeline/index.ts) · [ad-generation-readiness-smoke.mjs](../../script/ad-generation-readiness-smoke.mjs) |
| 输入、改动与交付 | 由 generation.ts、projection.ts、ad-timeline/index.ts 校验同 SKU、允许候选和有效时码；至少一镜可用时生成已就绪镜头，其余待解析镜头按计划时长留空。全空时结束并保留草稿。 |
| 任务完成判据 | 运行 G，比较 all-empty 与 button/chat。读取持久化草稿、当前场景和原生轨道；核对源区间 1.25–2.75 秒、待解析缺口 3.25 秒、缺口原因，无可用时场景列表和修订无变化。 |
| 验证入口 | G、W；用 G 的真实编辑器轨道和已保存稿作主断言。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t10) |

<a id="t11"></a>

### T11 按钮和真实聊天确认绑定同一版，冲突后重新确认

依据为 [F04](./spec.md#f04)、[F06](./spec.md#f06)／PRD 四、六，AC07、AC09、AC14、AC17、AC18、N01、N02。[P04 实施设计](./plan.md#p04) · [T11 独立检查项](./checklist.md#t11)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T10、T18 与 T03 的归属信息。 |
| 当前代码与测试位置 | [index.tsx](../../apps/web/src/components/editor/ad-workbench/index.tsx) · [index.ts](../../apps/web/src/lib/ad-timeline/index.ts) · [task-store.ts](../../apps/web/src/components/editor/ad-workbench/task-store.ts) |
| 输入、改动与交付 | 分镜弹窗和真实用户消息共用生成入口。确认记录绑定源消息或按钮事件、项目、分镜 ID、修订和允许范围；宿主在实际写入时重新核验，未知时复用原操作身份。 |
| 任务完成判据 | 对同一基线分别走两个入口，在另一窗口更新分镜后提交陈旧确认，再构造仅有模型转述、仅有工具调用的输入。对比真实回执与原生场景数量。 |
| 验证入口 | G 的 chat/stale-chat 与 W 的弹窗；负例还需在统一宿主入口注入。 |
| 当前证据 | 7/7 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t11) |

<a id="t12"></a>

### T12 更新初剪字幕、换片改序与人工编辑回写

依据为 [F04](./spec.md#f04)／PRD 四，AC06、AC14、AC15、AC27、N02。[P04 实施设计](./plan.md#p04) · [T12 独立检查项](./checklist.md#t12)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T09、T11、T18。 |
| 当前代码与测试位置 | [storyboard-edit.tsx](../../apps/web/src/components/editor/ad-workbench/storyboard-edit.tsx) · [receipt.ts](../../apps/web/src/lib/ad-timeline/receipt.ts) · [save-manager.ts](../../apps/web/src/core/managers/save-manager.ts) |
| 输入、改动与交付 | 在 ad-timeline/receipt.ts、index.ts 和工作台投影回写实际字幕 ID/文字、片段、时码及镜序。单镜、明确原目标和替换文字、仅文字且无预览约束时直接保存；手动补位保留镜 ID，普通插入新建镜。 |
| 任务完成判据 | 在实际初剪中发「把第二镜字幕改成『用后冲洗』」。核对无需再确认、保存后的真实字幕及分镜一致、邻镜和源区间未变；手动补位、普通插入及保存失败分开试。 |
| 验证入口 | 从编辑器聊天和时间线分别触发，刷新后比较字幕元素、分镜稿和中断回执。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t12) |

## 素材预处理与消费

<a id="t13"></a>

### T13 类别导入、绑定和规则共用

依据为 [F05](./spec.md#f05)／PRD 五，AC08、AC21、AC22；Workflow 阶段 1–2。[P05 实施设计](./plan.md#p05) · [T13 独立检查项](./checklist.md#t13)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可独立，需商品资料、两个 SKU、两种上传类别。 |
| 当前代码与测试位置 | [Footage.tsx](../../apps/web/src/components/editor/ad-library/Footage.tsx) · [catalog.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs) · [media.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) |
| 输入、改动与交付 | 从素材界面和 local-library.mjs 到共享 ad/catalog.mjs、media.mjs 区分上传类别、绑定修订、商品资料与配置版本。预处理 Skill 输出分段、打标和后续剪辑规则，同键复用，每条原片单独建立作业。 |
| 任务完成判据 | 同商品/SKU/类别/资料/配置下上传两条，读取一个规则版本与两个原片作业。改变一项后核对规则版本；未绑定先留库，完成绑定再受理。 |
| 验证入口 | 隔离临时素材库，走两种实际导入分类；比对规则和作业记录。 |
| 当前证据 | 3/3 项已通过。 [本轮验收](./media-verification.md) · [分项检查](./checklist.md#t13) |

<a id="t14"></a>

### T14 0.5 秒全片有序采样与可见证据

依据为 [F05](./spec.md#f05)／PRD 五，AC08、AC23；预处理 Skill 与 Workflow 阶段 3。[P05 实施设计](./plan.md#p05) · [T14 独立检查项](./checklist.md#t14)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T13 规则、带源时码实拍样本和人工标注。 |
| 当前代码与测试位置 | [media-analysis.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs) · [luna-schema.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/luna-schema.mjs) |
| 输入、改动与交付 | 改共享 ad/media-analysis.mjs 和识别输出合同。覆盖原片完整时间轴，每 0.5 秒一帧并保留时码；连续动作可跨旧切点，输出实际类别、有效及问题区间、描述与候选标签。 |
| 任务完成判据 | 用起点小于 4 秒、结果晚于 4 秒的动作，记录所有取样时码，核对一次连续动作的返回边界并播放复核；资料提到但画面不可见的功能不得写成已观察证据。 |
| 验证入口 | 取样日志、模型输入帧时码、人工标注和实拍预览须来自同一条原片。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./media-verification.md) · [分项检查](./checklist.md#t14) |

<a id="t15"></a>

### T15 整片发布、撤回旧候选和可恢复作业

依据为 [F05](./spec.md#f05)、[F06](./spec.md#f06)／PRD 五、六，AC11、AC20、AC24、AC25、N02。[P05 实施设计](./plan.md#p05) · [T15 独立检查项](./checklist.md#t15)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T13、T14；发布/重试可先注入受控识别结果。 |
| 当前代码与测试位置 | [media.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) · [catalog.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs) · [use-media-library.ts](../../apps/web/src/components/editor/ad-library/use-media-library.ts) |
| 输入、改动与交付 | 在共享 ad/media.mjs 的作业与发布事务记录尝试次数、故障类型及绑定修订，Classic 展示真实状态。绑定变更后旧任务不得覆盖，成功的空集替换旧片段，部分失败保留同 SKU 有效旧版。 |
| 任务完成判据 | 分别注入部分成功、全空、超时、损坏及配置错，观察候选发布指针、失败按钮和实际执行次数。短暂故障首次外最多 5 次；重启后次数连续，终态不再自动发起。 |
| 验证入口 | 运行 M 作旧服务基线，按清单补可控故障/重启并与真实库中发布指针对账。 |
| 当前证据 | 6/6 项已通过。 [本轮验收](./media-verification.md) · [分项检查](./checklist.md#t15) |

<a id="t16"></a>

### T16 按实际类别查片、历史标签兼容与资料更新

依据为 [F05](./spec.md#f05)／PRD 五，AC08、AC20、AC21、AC22。[P05 实施设计](./plan.md#p05) · [T16 独立检查项](./checklist.md#t16)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T13–T15 与 T08 的查询合同。 |
| 当前代码与测试位置 | [catalog.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs) · [local-library.mjs](../../script/ad-library/local-library.mjs) · [Search.tsx](../../apps/web/src/components/editor/ad-library/Search.tsx) |
| 输入、改动与交付 | 在共享查询、资料更新索引及素材库界面统一标签维度、同义值和发布类别。更新资料后只提示受影响旧原片数量，用户确认才重跑；同绑定旧发布可用至成功替换。 |
| 任务完成判据 | 同一 SKU 的演示视频含产品特写，并含旧维度『拍摄景别』。查产品展示/景别近景，核实命中、去重、来源和项目过滤；改资料、新上传、确认重跑分三次核对作业数与版本。 |
| 验证入口 | 按本组建立新旧标签及排除原片样本，分别从 UI 与 clip_search 消费者取结果。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./media-verification.md) · [分项检查](./checklist.md#t16) |

<a id="t17"></a>

### T17 片段详情、播放及导入保留源区间

依据为 [F05](./spec.md#f05)／PRD 五，工具 Spec [F05](./spec.md#f05) 片段详情；Workflow 已发布结果。[P05 实施设计](./plan.md#p05) · [T17 独立检查项](./checklist.md#t17)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可用已发布片段独立执行。 |
| 当前代码与测试位置 | [media-detail.tsx](../../apps/web/src/components/editor/ad-library/media-detail.tsx) · [Footage.tsx](../../apps/web/src/components/editor/ad-library/Footage.tsx) · [media.ts](../../apps/web/src/lib/ad-timeline/media.ts) |
| 输入、改动与交付 | 在 Footage.tsx、media-detail.tsx、ad-timeline/media.ts 让用户播放短片、导入剪辑。移除开场用途选择与原片定位入口，保留底层来源 ID、SKU、源入出点和可播放引用。 |
| 任务完成判据 | 打开已发布短片详情，确认两个旧入口消失；播放到画面前进，导入后读回媒体关联与使用区间。用已知源起点且能解码的 MP4，不以出现播放按钮作为成功。 |
| 验证入口 | 真实 MP4 在片段详情和媒体库各操作一次；检查播放、媒体引用和源区间。 |
| 当前证据 | 2/2 项已通过。 [本轮验收](./media-verification.md) · [分项检查](./checklist.md#t17) |

## 工具、运行与导出

<a id="t18"></a>

### T18 工具注册、宿主校验、权限与回执

依据为 [F06](./spec.md#f06)／PRD 六，AC09、AC10、AC17、AC18、N01、N02。[P06 实施设计](./plan.md#p06) · [T18 独立检查项](./checklist.md#t18)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可先独立完成合同，跨入口集成依赖 T03 及相应宿主。 |
| 当前代码与测试位置 | [route.ts](../../apps/web/src/app/api/ad-script/route.ts) · [index.tsx](../../apps/web/src/components/editor/ad-workbench/index.tsx) · [local-library.mjs](../../script/ad-library/local-library.mjs) |
| 输入、改动与交付 | 连接模型 API、素材适配器、工作稿事务、原生编辑器和导出宿主。维护入口、副作用、Schema、锁、确认、版本与作业能力；输出执行状态和可空的业务结果。 |
| 任务完成判据 | 用同一合法及非法输入分别经过按钮和聊天，断言两端校验一致、坏参数零效果。调同一 operationId 两次返回同一已知回执，换对象、跨项目或更改基线必须拒绝旧授权。 |
| 验证入口 | 从 UI、聊天和系统工作流送同一受控参数，核对宿主调用与写入次数。 |
| 当前证据 | 5/5 项已通过。 [本轮验收](./runtime-verification.md) · [分项检查](./checklist.md#t18) |

<a id="t19"></a>

### T19 工具循环、预算、取消、流事件与断线恢复

依据为 [F06](./spec.md#f06)／PRD 六，AC10、AC11、AC13、N02、N03。[P06 实施设计](./plan.md#p06) · [T19 独立检查项](./checklist.md#t19)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T03、T18，有真实宿主的集成还依赖 T11、T15、T20。 |
| 当前代码与测试位置 | [route.ts](../../apps/web/src/app/api/ad-script/route.ts) · [chat-sidebar.tsx](../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) · [task-store.ts](../../apps/web/src/components/editor/ad-workbench/task-store.ts) |
| 输入、改动与交付 | 在模型适配、运行存储和 UI 事件消费者接 tool_calls/need_input/final。按 runId、callId、operationId、jobRef 核对效果，以 seq 重放。对未收齐参数、超额度、取消、未知回执各有停止或等待出口。 |
| 任务完成判据 | 交错发送两段未完整参数，确认零调用；注入停止、达到测试用额度、保存后丢回执及重复事件，核对派发数量、最后 seq、恢复对象与资源。用测试额度触发边界，首发值待评审。 |
| 验证入口 | 使用带可控中断的模型响应和宿主，观察真实派发和重连事件；再测真实模型协议。 |
| 当前证据 | 6/6 项已通过。 [本轮验收](./runtime-verification.md) · [分项检查](./checklist.md#t19) |

<a id="t20"></a>

### T20 从工作台确认导出快照并核对成片

依据为 [F06](./spec.md#f06)／PRD 四、六，AC11、AC12、AC16、N02。[P06 实施设计](./plan.md#p06) · [T20 独立检查项](./checklist.md#t20)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T10 可提供已保存初剪；统一作业依赖 T18。 |
| 当前代码与测试位置 | [export.ts](../../apps/web/src/lib/ad-timeline/export.ts) · [export-store.ts](../../apps/web/src/lib/ad-timeline/export-store.ts) · [editor-header.tsx](../../apps/web/src/components/editor/editor-header.tsx) |
| 输入、改动与交付 | 将导出按钮、export.ts、export-store.ts 与作业查询串起。先冻结媒体和场景修订，后确认启动。并发编辑、取消、失败和文件可下载分别记录。 |
| 任务完成判据 | 聊天说『帮我导出』应零作业；按钮确认 v1 快照后编辑 v2。下载并解码成片核对 v1，当前编辑仍为 v2。分别在作业受理、取消和失败时核查 UI 以及可读文件。 |
| 验证入口 | G 只验证聊天侧零导出；实际下载需从工作台完成，解码比较确认版。 |
| 当前证据 | 4/4 项已通过。 [本轮验收](./editor-verification.md) · [分项检查](./checklist.md#t20) |

<a id="t21"></a>

### T21 代表性样本的效果及性能回归

依据为 [F01](./spec.md#f01)、[F06](./spec.md#f06)／PRD 八，N01、N03、N04；PRD 代表性样本回归。[P06 实施设计](./plan.md#p06) · [T21 独立检查项](./checklist.md#t21)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | T02、T04、T07、T12、T18、T19。 |
| 当前代码与测试位置 | [script](../../script) · [storyboard.test.ts](../../rust/ad-script/storyboard.test.ts) |
| 输入、改动与交付 | 记录带标准答案的三类请求、应澄清项、授权和预期调用。由运行事件及实际写回计算命中率、应澄清样本命中率、误调数量、有效调用耗时与恢复率。 |
| 任务完成判据 | 固定样本及模型/配置版本运行真实模型。逐条记录期望和实际、分子分母、耗时、故障恢复；核查错项目写入、未经授权写入、重复副作用均为零。报告未定发布阈值。 |
| 验证入口 | 准备带人工标准答案的样本逐项执行，按运行日志核对分母、失败样本与副作用。 |
| 当前证据 | 2/2 项已通过。 [本轮验收](./runtime-verification.md) · [分项检查](./checklist.md#t21) |

## 工作台和版本交付

<a id="t22"></a>

### T22 右侧独立聊天列

依据为 [UI01](./spec.md#ui01)／PRD 七、八，[UI01](./spec.md#ui01) 拖动时间线；布局集成。[P07 实施设计](./plan.md#p07) · [T22 独立检查项](./checklist.md#t22)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可独立验收。 |
| 当前代码与测试位置 | [page.tsx](../../apps/web/src/app/editor/%5Bproject_id%5D/page.tsx) · [chat-sidebar.tsx](../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) |
| 输入、改动与交付 | 在 editor/[project_id]/page.tsx 的左右布局中把时间线留在剪辑区，聊天保留独立输入区和记录区。 |
| 任务完成判据 | 真实窗口拖动时间线，比较右栏前后矩形、输入框与消息可用性；同时确认左侧时间线确实改变高度。 |
| 验证入口 | W + 实际矩形比较，测试拖动前后输入与消息是否可用。 |
| 当前证据 | 2/2 项已通过。 [本轮验收](./ui-verification.md) · [分项检查](./checklist.md#t22) |

<a id="t23"></a>

### T23 44px 项目栏、改名和新建

依据为 [UI02](./spec.md#ui02)／PRD 七、八，[UI02](./spec.md#ui02) 名称和创建入口。[P08 实施设计](./plan.md#p08) · [T23 独立检查项](./checklist.md#t23)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可独立验收；仅复用编辑器项目管理器。 |
| 当前代码与测试位置 | [editor-header.tsx](../../apps/web/src/components/editor/editor-header.tsx) · [project-manager.ts](../../apps/web/src/core/managers/project-manager.ts) |
| 输入、改动与交付 | 在 editor-header.tsx、project-manager.ts 和按键处理路径承接新建、保存或取消改名，创建成功后进入新 ID。 |
| 任务完成判据 | 依次测试 Enter、失焦、Esc、空名，测量项目栏 44px；从 A 建 B 再建 C，重开 A 比对持久化名称。区分 UI 的新建与 T05 的聊天工具创建。 |
| 验证入口 | W + 浏览器操作，刷新比对项目元数据。 |
| 当前证据 | 3/3 项已通过。 [本轮验收](./ui-verification.md) · [分项检查](./checklist.md#t23) |

<a id="t24"></a>

### T24 多功能面板二级 Tab 与素材适用控件

依据为 [UI03](./spec.md#ui03)／PRD 七、八，[UI03](./spec.md#ui03) 属性与多功能弹窗。[P09 实施设计](./plan.md#p09) · [T24 独立检查项](./checklist.md#t24)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 可独立验收。 |
| 当前代码与测试位置 | [index.tsx](../../apps/web/src/components/editor/panels/properties/index.tsx) · [registry.tsx](../../apps/web/src/components/editor/panels/properties/registry.tsx) |
| 输入、改动与交付 | 在 properties/index.tsx 以 registry.tsx 的能力分组显示视频属性、特效、蒙版。复查其余承载多个独立功能的面板或弹窗，复用相同分组交互。 |
| 任务完成判据 | 导入带音频与静音视频及带文字的元素，按组切换并编辑适用值，读回属性。测试空选、多选和其他多功能面板，记录可切换范围。 |
| 验证入口 | W 测视频 Tab，从真实时间线再测文本、音频和多功能弹窗。 |
| 当前证据 | 3/3 项已通过。 [本轮验收](./ui-verification.md) · [分项检查](./checklist.md#t24) |

<a id="t25"></a>

### T25 相邻模块黑色 1px 边界

依据为 [UI04](./spec.md#ui04)／PRD 七、八，[UI04](./spec.md#ui04) 连续工作区及分隔线。[P10 实施设计](./plan.md#p10) · [T25 独立检查项](./checklist.md#t25)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 随 T22–T24 的工作台结构联测。 |
| 当前代码与测试位置 | [page.tsx](../../apps/web/src/app/editor/%5Bproject_id%5D/page.tsx) · [globals.css](../../apps/web/src/app/globals.css) |
| 输入、改动与交付 | 在编辑器布局与 globals.css 统一可见边界，保留拖动操作的命中范围。 |
| 任务完成判据 | 测量上下、左右各相邻区域的 CSS 像素宽度和颜色，并实际拖动。比较项目栏、剪辑区、属性与聊天列的可见边界。 |
| 验证入口 | 浏览器开发者工具读取 computedStyle 和几何尺寸，同时实际拖动。 |
| 当前证据 | 2/2 项已通过。 [本轮验收](./ui-verification.md) · [分项检查](./checklist.md#t25) |

<a id="t26"></a>

### T26 完整用户流程和工程交付

依据为 [F01](./spec.md#f01)–[F06](./spec.md#f06)、[UI01](./spec.md#ui01)–[UI04](./spec.md#ui04)／PRD 八，AC01–AC27、N01–N04、Q06 及 UI 验收。[P06 实施设计](./plan.md#p06) · [T26 独立检查项](./checklist.md#t26)

| 任务字段 | 内容 |
| --- | --- |
| 前置条件 | 整版依赖 T01–T25，各独立回归可先执行。 |
| 当前代码与测试位置 | [package.json](../../package.json) · [package.json](../../apps/web/package.json) · [script](../../script) |
| 输入、改动与交付 | 从真实编辑器串联可绑定素材、已发布片段、同会话两个项目、文案/起草/改稿/初剪以及工作台导出。按同一提交记录单测、类型检查、全仓 lint、生产构建和外部依赖版本。 |
| 任务完成判据 | 实拍素材进入工作台直至可解码的下载文件，注入跨项目切换和旧版确认，各环节对照版本/区间/作用域。工程命令分别记录退出码；输出缺失、只跑本地规则或任一必需检查未通过均不得整版签收。 |
| 验证入口 | U、G、W、Q、TS、L、B，以及本组真实媒体和模型的全流程。 |
| 当前证据 | 6/6 项已通过。 [本轮验收](./test-results.md#e12) · [分项检查](./checklist.md#t26) |

<a id="t27"></a>

### T27 Skill 登记、业务接入与回归

依据为 [F07](./spec.md#f07)、AC28–AC30 及 F03–F05 的原验收；[P11 实施设计](./plan.md#p11) · [T27 独立检查项](./checklist.md#t27)。

| 步骤 | 文件、改动与完成判据 |
| --- | --- |
| T27.1 包和目录 | 在仓库 `skills/` 交付三个 `SKILL.md`。用 [registry.mjs](../../skills/registry.mjs) 登记并读取目录，按允许名称激活并返回版本和正文；预处理资源使用声明版本加内容指纹定位。用 [registry.test.mjs](../../skills/registry.test.mjs) 检查缺失、坏包及越界名称。 |
| T27.2 文案和脚本 | 在 [分镜 API](../../apps/web/src/app/api/ad-script/route.ts) 接入：[服务端加载入口](../../apps/web/src/lib/ad-runtime/skills-server.ts) 提供目录和激活，既有工作台编排负责文案分流。按原文时仅走脚本 Skill，优化及确认无文案各走文案再脚本。起草和改稿请求可检查仅有匹配的 SOP，已有输出校验和项目、SKU、目标修订合同继续生效。 |
| T27.3 视频预处理 | 从 [Classic 素材适配层](../../script/ad-library/local-library.mjs) 向共享素材引擎的 [media.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) 和 [media-rules.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-rules.mjs) 注入预处理 Skill。已绑 SKU 的实际解析入口取得预处理 Skill，规则含分段、打标与后续剪辑。规则复用、资料与配置变化、大视频的逐原片分析及原发布合同按 P05 验证。 |
| T27.4 回归与留证 | 从 Classic 根目录运行 `node --test skills/registry.test.mjs`、`bun test rust/ad-script` 和 [Skill 接入回归](../../script/ad-runtime/skill-routing-smoke.mjs)。从共享引擎按 M 运行素材测试。按 C27.1–C27.6 检查运行入口的模型请求和素材作业，并执行 Web 类型检查。详见 [E14 验收记录](./test-results.md#e14)。 |
