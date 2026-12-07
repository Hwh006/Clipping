# OpenCut Classic V0.3 开发任务

## T40 全局 AI 服务与 DeepSeek 密钥

依据 [详细设计第 7 节](./详细设计.md#dd-ai-provider)。对话栏与编辑器全局设置共享服务选择。新增本机设置 API、DeepSeek 密钥保存与验证、服务状态显示。图片和视频类型仍由素材面板设置。

对话、分镜、素材处理和两阶段选段读取同一份配置。已受理的聊天轮次和素材任务固定当时的服务与模型，后续新请求读取切换后的值。复用现有模型协议、素材任务快照和浏览器时间线。对显式选择的服务关闭跨服务兜底。

验收时核对两种服务的实际路由、密钥仅在服务端保存、切换期间已受理任务的服务一致性，以及缺凭据、配置过期和验证失败。参见 [验收项](./checklist.md#ai-provider-verification)。

2026-11-23 · 已进入开发。需求以 [Spec](./spec.md) 为准，设计入口见 [Plan](./plan.md) 和 [详细设计](./详细设计.md)。运行证据见 [验收登记](./checklist.md#implementation-evidence)。

- T30。Classic 的既有界面、删除联动、V0.2 文档和 Skill 保存在 `1d25831`，素材引擎的既有改动保存在 `246b8cf`。V0.3 从这两份本地提交开始。Classic 的 V0.3 设计提交为 `39c7c12`，本轮配套的素材引擎提交为 `a095542`。自动化验收使用独立素材库。
- T31–T34。已接入描述索引协议、规则版本、原子发布、按资产分组和受管取帧。测试覆盖空发布、问题段、事务失败后保留上一版，以及编辑项目排除。类别的真实描述质量和部分故障组合仍待验收。
- T35–T37。已接入候选原片时间轴、选段保存、源区间生成和旧片段回读。Chrome 验证了新路径的选段与导出。历史回读和索引重建已用临时数据库验证，旧草稿的浏览器回归仍待执行。
- T38–T39。构建、静态检查、专项回归与隔离 Chrome 主链已执行。实拍样本的 V0.2／V0.3 检索双跑、长片存储预算和剩余验收场景待验证。

```text
T30 契约与基线 → T31 解析协议与 Skill → T32 索引与帧发布
T32 → T33 检索与建议区间、T34 受管取帧
T33 + T34 → T35 候选时间轴及保存 → T36 原片生成及导出
T37 历史兼容从 T30 开始，贯穿 T32–T36
T31 + T33 → T38 检索质量双跑
T31–T38 → T39 集成验收
```

<a id="t30"></a>

## T30 固化两仓基线与跨层契约

- 位置。核对 [共享素材引擎](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs)、[Classic 适配器](../../script/ad-library/local-library.mjs)、[广告业务类型](../../rust/ad-script/types.ts)、[分镜存储](../../apps/web/src/components/editor/ad-workbench/task-store.ts) 与 [导出快照](../../apps/web/src/lib/ad-timeline/export-store.ts)。
- 产物。记录实际双仓提交、当前未提交的相关工作去向、fixture 与已有 V0.2 对照证据。冻结索引、帧清单、候选分组、已选区间与历史路径的接口；按 [评审项](./plan.md#q1) 明确仍待确认的分支。对媒体删除联动的已有关联变更复核，保证索引和帧访问使用同一可见性边界。
- 完成判据。新旧样本的 JSON 输入输出和原片身份都有可供测试使用的最小夹具，兼容路由可按发布类型判别。本地不迁移正式素材数据做实验。
- 验证。C31.1、C40.1、C41.1。

<a id="t31"></a>

## T31 升级解析协议与视频预处理 Skill

- 依赖 T30。接入点为 OpenFilm-Ads 的 [luna-schema.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/luna-schema.mjs)、[media-analysis.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs)、[media-rules.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-rules.mjs)，以及 Classic 的 [skills/registry.mjs](../../skills/registry.mjs)、[SKILL.md](../../script/ad-library/video-preprocessing/README.md)、[rules.json](../../script/ad-library/video-preprocessing/rules.json)、[derivation.md](../../script/ad-library/video-preprocessing/references/derivation.md) 和 [cases.md](../../skills/video-preprocessing/references/cases.md)。
- 产物。新增 V0.3 `segments[]` 模型 Schema 和校验，覆盖区间顺序、全片、证据、状态与原因；**段级不产出 `category`/`tags`**（分类取上传入口单值，标签只在资产级出一份），标签按 10 维白名单过滤、词表外整条丢弃并记 `TAG_DRIFT`。确认旧作业冻结的输出版本的读取方式。更新默认规则、派生模板、案例和版本指纹，将动作证据、重复判断与主体清晰度转给描述与标签。处理图片输入的既有全图合同。
- 完成判据。受控 Codex 与 API 两条模式同一 Schema。长动作、反复展示、遮挡、商品离场和无可用内容有可检查产物。V0.3 运行的规则不再输出最终选段决策。
- 验证。扩充 [共享素材测试](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad-media.test.mjs) 和 [Skill 注册回归](../../skills/registry.test.mjs)，覆盖 C31.1、C31.2、C32.1、C32.2、C33.1、C41.2。

<a id="t32"></a>

## T32 发布逻辑索引与受管帧

- 依赖 T31。位置为 OpenFilm-Ads 的 [media.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) 和 [media-analysis.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs)，Classic 的 [素材适配器](../../script/ad-library/local-library.mjs)、[媒体类型](../../apps/web/src/components/editor/ad-library/types.ts) 与 [素材详情](../../apps/web/src/components/editor/ad-library/media-detail.tsx)。
- 产物。幂等 schema 升级、`ad_asset_index`（资产级总描述与总标签，一条原片一行）、`ad_clip_index` 映射（段级只写时码、描述、`usability`/`reason`；`category`/`tags` 兼容列写 `''` 与 `'[]'`）、`ad_asset_opening_override`（开场覆盖改以「资产 + 区间」为键，旧表只读回落）、按发布版本分目录的帧清单、原片详情的可用性状态与原因。状态发布复用已有作业、lease、绑定版本及发布指针。保存失败、取消、换绑和异常退出后清理未发布的工作目录。重建入口继续使用受影响数量与人工确认，并保留已发布的旧索引。
- 完成判据。使用临时库查 SQLite 行、帧清单、受管文件和已有原片指纹。内存故障注入分别覆盖抽帧失败、移入目录后事务失败、确认前/后索引变化和并发重试。新作业中 clip cutter 调用数与 `ad_segment` 写入数都为零。
- 验证。扩充共享素材测试和 [媒体浏览器测试](../../script/ad-media-v02-browser.mjs) 的新索引场景。按 C31.1–C31.4、C32.1、C32.2、C33.1–C33.3 执行。

<a id="t33"></a>

## T33 资产分组检索、建议区间及逐镜接线

- 依赖 T32。位置为 [共享引擎检索](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs)、[media-rules.mjs](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-rules.mjs)、[Classic 适配器](../../script/ad-library/local-library.mjs)、[search.ts](../../rust/ad-script/search.ts)、[model.ts](../../rust/ad-script/model.ts)、[projection.ts](../../apps/web/src/components/editor/ad-workbench/projection.ts)、[AdWorkbench](../../apps/web/src/components/editor/ad-workbench/index.tsx) 与 [素材独立检索](../../apps/web/src/components/editor/ad-library/Search.tsx)。
- 产物。**两段式模型选段**：第一段按资产卡（总描述、总标签、上传类别、时长）选原片，返回不超过 5 条 `assetId` 及理由，模型不可用时按标签维度重合度公式兜底；第二段按选中资产的全部 `usable` 片段选区间并给理由。确定性词与标签打分降级为兜底排序与解释，**不再参与候选有无判定**——原「确定性词和标签打分」作主判定的实现已废弃，见 [开发计划 §0.2](./开发计划-四批次.md)。生成按资产聚合的建议区间，记录区间依据、代表帧时间、查询身份和 coverage。模型起草提供逻辑段可见证据，逐镜选择校验连续可用区。既有 trial、候选、素材独立搜索或局部换片通过统一读接口接入。
- 完成判据。多段同一资产、标签归一、纯描述命中、错 SKU、项目排除、受控逆序、查询期间换版本以及模型越界均有断言。无命中与查询失败各自保留回执。
- 验证。扩充 [storyboard.test.ts](../../rust/ad-script/storyboard.test.ts)、[工作台浏览器检查](../../script/ad-workbench-smoke.mjs) 与 N05 对照夹具。C34.1–C34.3、C35.1–C35.2、C38.2。

<a id="t34"></a>

## T34 实现取帧工具和帧条读取

- 依赖 T32，可与 T33 并行。位置为 [工具注册表](../../rust/ad-script/tool-registry.ts)、[工具宿主](../../apps/web/src/lib/ad-runtime/host.ts)、[素材 API 适配](../../script/ad-library/local-library.mjs)、[前端客户端](../../apps/web/src/components/editor/ad-library/client.ts)、[素材引擎](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs)。
- 产物。`get_frames` 注册并接入工作台和候选真实调用。保存单次查询使用的发布版本。返回请求和实际时码以及受管引用，供代表帧和全片时间轴背景使用。异常包括时码无效、越权、找不到帧、超上限和中途变版。末帧边界和批量上限按 Q2 审定。
- 完成判据。用同一帧文件比较两种消费场景的实际引用。无越权访问，无额外裁片。工具日志能分清开始、成功、缺失与错误。
- 验证。沿用 [宿主验收](../../script/ad-runtime/host-acceptance.mjs) 的调用模式，扩充 C36.1–C36.4。

<a id="t35"></a>

## T35 候选时间轴、原片预览和选段持久化

- 依赖 T33、T34。先走查 [交互稿](./详细设计.md#dd-f10)。位置为 [shot-inspector.tsx](../../apps/web/src/components/editor/ad-workbench/shot-inspector.tsx)、[task-store.ts](../../apps/web/src/components/editor/ad-workbench/task-store.ts)、[广告工作台](../../apps/web/src/components/editor/ad-workbench/index.tsx) 与覆盖候选的样式模块。
- 产物。整条原片帧条、资产列表、同资产多区间、代表帧、入出点手柄和受范围限制的原片播放。前端按资产及查询隔离晚到结果，服务端/宿主接线按分镜基线保存 `chosenRange`。兼容 `selectedIds === null` 的初次默认全选。
- 完成判据。Chrome 能从真实入口完成切换、拖动、播放、保存、刷新验证和异常分支。双标签页旧版本保存被拒绝。晚到帧不会串到另一资产。新索引发布后显示新查询版本，已确认原片区间继续沿用。Q3 未确认前只跑其余确定项。
- 验证。扩充工作台和 [生成就绪性浏览器场景](../../script/ad-generation-readiness-smoke.mjs)。C37.1–C37.4、C38.1–C38.2。

<a id="t36"></a>

## T36 从已选源区间生成并一次导出

- 依赖 T35。位置为 [media.ts](../../apps/web/src/lib/ad-timeline/media.ts)、[compose.ts](../../apps/web/src/lib/ad-timeline/compose.ts)、[receipt.ts](../../apps/web/src/lib/ad-timeline/receipt.ts)、[导出快照](../../apps/web/src/lib/ad-timeline/export-store.ts) 和 [导出入口](../../apps/web/src/components/editor/export-button.tsx)。
- 产物。新候选路径只引用原片，保存源区间和实际回执。初剪、换片、部分就绪、版本冲突与原生导出复用既有工具权限和快照。新素材解码失败走缺片反馈，旧代理兼容留给 T37。时长不同的用户选择按 Q4 执行。
- 完成判据。一次实际生成将已选入出点落到原片偏移为 0 的时间线，通过素材 ID、秒数和轨道数据查证。实际导出与确认快照相符，同一确认的重复提交不造成重复成片。
- 验证。扩充 [生产烟测](../../script/ad-production-smoke.mjs) 与 [已有端到端脚本](../../script/ad-v02-end-to-end.mjs) 的新索引路径。按 C39.1–C39.4 验证视频、时间线、编码、秒数和中间视频产物数量。

<a id="t37"></a>

## T37 旧段与历史工程兼容

- 依赖 T30，随 T32–T36 接线，等 D03 评审确认对应交付。位置为同批共享索引、Classic 的适配器、分镜存储、媒体导入和详情读取。
- 产物。隔离历史段 ID、原片、预览和源时码的老读路径，并为新发布明确标记数据类型。补足清理及删除途径对老工程使用中的媒体引用保护。历史数据保留原始 ID 与文件。
- 完成判据。混合素材库中新旧项目分别可用。打开历史已采用片段能查、播、生成及回看原片时码。给同一资产发布新索引后仍能回读已有旧引用。新查询空结果不回退旧段，新写入不触及历史段。
- 验证。临时副本增录新索引前后比较旧表、旧文件与工程可播放性。C40.1–C40.3。

<a id="t38"></a>

## T38 检索质量双跑

- 依赖 T31、T33。复用 [已有断言](../../script/ad-media-v02-boundaries.test.mjs) 的原片边界核对方式。将每类 2–3 条原片、多份文案、逐镜标签、预期结果及来源时码写入新验收样本。对照运行固定的 V0.2 标签基线。
- 产物。每镜期望、候选、类型、判断证据、命中与错误分布。保留原始分子分母和具体失败案例，统计索引体积、解析次数与改文案后的重用情况。
- 完成判据。对照口径一致、可重复，人工能用原片检验结论。命中低于基线时先修派生规则再双跑。首发的额外质量阈值以实际样本评审为准。
- 验证。C34.1、C42.1–C42.3。

<a id="t39"></a>

## T39 联调、工程检查和端到端验收

- 依赖各实现任务。先在隔离数据库/临时素材目录运行共享引擎测试与迁移，Classic 根目录运行 `bun test rust/ad-script`、`node --test skills/registry.test.mjs`、`bun run lint:web` 和 `bun run build:web`。用受影响的浏览器测试复核新旧链路。真实模型走现有配置及授权入口，模拟证据与真实结果单独登记。
- 导出证据包括 `ffprobe` 的视频/音频编码、宽高、时长，及 `ffmpeg -v error -i <成片> -f null -` 的完整解码结果。按素材根目录、作业目录和数据库记录确认没有各镜的临时视频，单独统计帧图。
- 产物。测试执行记录包括两仓版本、配置、输入、关键回执、失败分支及输出摘要。未执行的场景保持待验。C39、C40、C41、C42 及之前未覆盖条目均有对应结果。
