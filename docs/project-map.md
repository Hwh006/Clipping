# OpenCut Classic 广告剪辑工作台架构与项目地图

核对日期为 2026-11-24。主体是 `OpenCut-classic` 的 `codex/classic-v0.3` 分支，基线为 `f7e0d470fe947dc0379530c245821abe2448de98`。素材引擎位于同级 `OpenFilm-Ads`，分支为 `codex/ad-material-v0.3`，基线为 `1445117a095fc70d2fc170d12f528a9fbec86256`。分析和专项测试均使用两仓当时的工作树，包含已有未提交改动。文档围绕实际入口和关键链路展开。[Classic 仓库说明](../README.md) · [V0.3 Spec](v0.3/spec.md) · [素材引擎入口](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs)

## 1. 项目是什么

这是基于 OpenCut Classic 网页编辑器迭代的本地广告剪辑工作台。用户可以在同一个编辑页里管理商品和规格、登记素材、通过对话起草和修改分镜、选择原片区间、生成可编辑的初剪，再用原生时间线调整和导出。AI 推荐以结构化的策划结果、素材证据和源时间码进入编辑器。最终剪辑落在 OpenCut 原生场景、轨道和时间线元素上，因此可以继续分割、裁剪、调序和播放。[编辑页](../apps/web/src/app/editor/%5Bproject_id%5D/page.tsx) · [广告工作台](../apps/web/src/components/editor/ad-workbench/index.tsx) · [广告时间线](../apps/web/src/lib/ad-timeline/index.ts)

系统有三个主要运行位置。浏览器管理编辑交互、项目和导出，Next.js 的本地 Node.js 路由接收工作台请求，素材模块在这个本地进程中加载 `OpenFilm-Ads` 的库代码。`OpenFilm-Ads` 在这里承担商品、索引、抽帧和选段服务，通常只需启动 Classic 的 Web 应用。`OpenCut-classic/apps/desktop` 当前源码仅打开一个 GPUI 窗口。[本地启动脚本](../start-local.command) · [素材库适配器](../script/ad-library/local-library.mjs) · [桌面入口](../apps/desktop/src/main.rs)

```mermaid
flowchart LR
  U[浏览器编辑页与广告工作台] --> C[EditorCore 场景和命令]
  C --> P[IndexedDB 和 OPFS]
  C --> W[WASM 合成与浏览器编码]
  U --> R[Next.js 本地 Node.js 路由]
  R --> M[分镜和对话模型通道]
  R --> L[Classic 素材库适配器]
  L --> O[OpenFilm-Ads 素材引擎]
  O --> D[SQLite 与受管文件]
  O --> V[FFmpeg 抽帧和素材模型]
```

## 2. 目录与模块职责

`apps/web/src/` 下按功能组织了多组业务目录。改动前可以先沿下表找到责任模块，再从当前页面或路由追到具体调用者。仓库的架构规则把通用逻辑向 `rust/` 迁移。当前工程仍有相当多的 TypeScript 编辑逻辑，`rust/ad-script/` 本身也是 TypeScript。[项目架构规则](../AGENTS.md) · [Cargo 工作区](../Cargo.toml)

| 位置 | 负责什么 | 首读入口 |
| --- | --- | --- |
| `apps/web/src/app/` | Next.js App Router，包含项目列表、按 `projectId` 打开的编辑页、官网页面和服务端 API | [项目列表](../apps/web/src/app/projects/page.tsx) · [编辑页](../apps/web/src/app/editor/%5Bproject_id%5D/page.tsx) |
| `apps/web/src/components/editor/` | 编辑器布局、素材与属性面板、导出操作。广告工作台和素材库界面分别在 `ad-workbench/` 和 `ad-library/` | [素材面板](../apps/web/src/components/editor/panels/assets/index.tsx) · [工作台](../apps/web/src/components/editor/ad-workbench/index.tsx) · [导出按钮](../apps/web/src/components/editor/export-button.tsx) |
| `apps/web/src/core/`、`actions/`、`commands/` | `EditorCore` 组装项目、场景、媒体、时间线、播放、选择、保存等 Manager。动作把按钮和快捷键接到命令，命令承担执行、撤销和重做 | [EditorCore](../apps/web/src/core/index.ts) · [动作入口](../apps/web/src/actions/use-editor-actions.ts) · [命令管理器](../apps/web/src/core/managers/commands.ts) |
| `apps/web/src/timeline/`、`preview/`、`media/`、`animation/` | 轨道和元素类型、布局与拖拽、预览交互、媒体探测、关键帧和参数计算 | [时间线类型](../apps/web/src/timeline/types.ts) · [轨道放置](../apps/web/src/timeline/placement/resolve.ts) · [动画入口](../apps/web/src/animation/index.ts) |
| `apps/web/src/services/renderer/`、`wasm/`、`export/` | 把场景变成可合成的节点和帧描述，在浏览器渲染和编码。`wasm/` 对接 `opencut-wasm` | [场景构建](../apps/web/src/services/renderer/scene-builder.ts) · [WASM 合成器](../apps/web/src/services/renderer/compositor/wasm-compositor.ts) · [编码器](../apps/web/src/services/renderer/scene-exporter.ts) |
| `apps/web/src/services/storage/` | 项目序列化、浏览器文件与元数据、保存和工程迁移 | [存储服务](../apps/web/src/services/storage/service.ts) · [迁移索引](../apps/web/src/services/storage/migrations/index.ts) · [迁移规则](../apps/web/src/services/storage/migrations/AGENTS.md) |
| `apps/web/src/lib/ad-runtime/`、`lib/ad-script/`、`lib/ad-timeline/`、`rust/ad-script/` | 对话宿主与模型接线、文案和分镜规则、镜头查片、原生初剪、导出确认与恢复 | [对话规划器](../apps/web/src/lib/ad-runtime/planner.ts) · [分镜领域类型](../rust/ad-script/types.ts) · [时间线合成](../apps/web/src/lib/ad-timeline/index.ts) |
| `script/ad-library/`、`skills/` | 素材 API 的本地适配、初始化、查询回执与写回。Skill 注册表和广告文案、分镜、视频预处理规则也在此仓 | [素材服务适配](../script/ad-library/local-library.mjs) · [分镜选段写回](../script/ad-library/shot-selections.mjs) · [Skill 注册](../skills/registry.mjs) |
| `rust/crates/`、`rust/wasm/`、`apps/desktop/` | Rust 的时间、GPU、合成、特效、蒙版和桥接模块，通过 WASM 供 Web 使用。GPUI 桌面端有独立入口 | [Rust 模块](../rust/README.md) · [WASM 入口](../rust/wasm/src/wasm.rs) · [桌面说明](../apps/desktop/README.md) |
| `OpenFilm-Ads/packages/openfilm/studio/server/ad/` | 外部工作树中的运行依赖。管理商品与规格、解析任务、SQLite 素材索引、选原片和选源区间 | [商品存储](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs) · [解析器](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs) · [两阶段选段](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-model.mjs) |
| `docs/`、`script/`、`verification/` | 产品规格、开发计划、验收记录、专项测试和历史样片证据 | [V0.3 Spec](v0.3/spec.md) · [V0.3 验收记录](v0.3/checklist.md) · [V0.2 验收记录](v0.2/test-results.md) |

## 3. 原生编辑器如何运行

1. 项目列表通过 `ProjectManager` 加载浏览器里的项目元数据。新建会写入默认项目，编辑页从 URL 读取 `projectId`，由 `EditorProvider` 装载工程；`ProjectManager.loadProject` 恢复场景与项目素材。右侧工作台与编辑器收到同一个项目 ID。[项目列表](../apps/web/src/app/projects/page.tsx) · [EditorProvider](../apps/web/src/components/providers/editor-provider.tsx) · [项目管理器](../apps/web/src/core/managers/project-manager.ts)
2. 以「在播放头分割」为例，编辑动作从当前选择或播放位置确定目标，把元素和切点交给 `TimelineManager.splitElements`。时间线命令由 `CommandManager` 执行并加入历史，撤销和重做从这里进入。`SaveManager` 监听编辑变化、排队保存，切换项目或关闭编辑器时需要防止待保存内容串到其他工程。[编辑动作](../apps/web/src/actions/use-editor-actions.ts) · [时间线管理器](../apps/web/src/core/managers/timeline-manager.ts) · [命令管理器](../apps/web/src/core/managers/commands.ts) · [保存管理器](../apps/web/src/core/managers/save-manager.ts)
3. 播放根据活动场景和播放位置解析可见元素。`buildScene` 把轨道转换为视频、图片、文字等渲染节点，WASM 合成层处理 GPU 图像合成。导出从项目管理器进入 `RendererManager.exportProject`，由 `SceneExporter` 逐帧渲染并使用 Mediabunny 封装 MP4 或 WebM。预览和导出都依赖实际媒体引用与浏览器媒体能力。[场景构建](../apps/web/src/services/renderer/scene-builder.ts) · [渲染管理器](../apps/web/src/core/managers/renderer-manager.ts) · [导出编码](../apps/web/src/services/renderer/scene-exporter.ts)

时间线使用 `SceneTracks` 的 `overlay`、`main`、`audio` 三部分。素材索引和分镜候选用原片秒数表示取段，编辑器用 `MediaTime` 的整数计时表示元素位置和裁剪，每秒为 120,000 个计时单位。比如采用原片 `8.5–10.5s` 的区间作为首镜时，源区间起点仍是 `8.5s`，初剪上的起点则是 `0s`。如果首镜实际占用 2 秒，下一镜从成片 `2s` 开始。排查时同时看原片时码与成片位置。[轨道类型](../apps/web/src/timeline/types.ts) · [时间计算](../rust/crates/time/src/media_time.rs) · [广告镜头合成](../apps/web/src/lib/ad-timeline/compose.ts)

## 4. 广告链路一 · 商品、素材和索引发布

1. 商品档案维护商品与 SKU。用户上传时选择素材类型和规格，经 `ad-library/client.ts` 调用 `/api/ad-library/…`。本地服务接收视频或图片，登记受管原件。上传类型写在源素材上，解析产出可见画面描述和证据标签。缺失的历史上传类型保留为未知。[素材客户端](../apps/web/src/components/editor/ad-library/client.ts) · [素材 API](../apps/web/src/app/api/ad-library/%5B...path%5D/route.ts) · [服务适配](../script/ad-library/local-library.mjs) · [解析规则](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs)
2. `process_footage` 把素材交给 `OpenFilm-Ads` 的 `createMediaService`。入队后保存任务上下文，包含解析模型配置、绑定信息和规则快照。运行时校验原片并用 FFmpeg 抽帧，模型返回原片描述、标签和带时码的段落。宿主校验时间范围与输出结构，按业务规则处理标签。页面可以查询或取消任务。[媒体服务与任务租约](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) · [N1 工作流规则](../script/ad-library/video-preprocessing/README.md)
3. V0.3 用 `clip_index` 模式。发布数据包括 `ad_asset_index` 的资产摘要与标签、`ad_clip_index` 的源区间与可用性、`ad_frame` 的取帧时码与文件引用。服务核对最新任务、SKU 绑定修订和任务租约，再更新 `publishedRunId`。原片和帧保存在受管目录，V0.2 的 `ad_segment` 与物理预览文件仍可供历史项目读取。[发布与索引表](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) · [V0.3 索引接口测试](../script/ad-v03-index.test.mjs)
4. 详情页和查片入口读取已发布结果。`get_frames` 以申请的源时码检索已存帧，并返回真实帧时码及受管预览地址。播放索引素材时，预览引用原片 URL 和源区间。相同素材库服务多个浏览器项目，`opencut_project_asset_exclusion` 单独记录某个项目排除的素材。[素材详情](../apps/web/src/components/editor/ad-library/media-detail.tsx) · [路由与项目过滤](../script/ad-library/local-library.mjs) · [帧读取](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs)

## 5. 广告链路二 · 对话、分镜、选段、初剪和导出

### 从对话到工作稿

- `chat-sidebar.tsx` 管理当前项目的会话、追问与排队。明确的新建和切换项目请求有本地意图分支，新建调用原生 `ProjectManager.createNewProject`。策划模型收到的五个工具声明为 `project_get_context`、`product_list`、`product_lookup`、`storyboard_get`、`timeline_get`，这五项均为读取。修改与生成由编辑器宿主执行，素材服务的 `find_clips` 等业务命令走自己的调用路径。[聊天入口](../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) · [意图识别](../rust/ad-script/conversation.ts) · [策划工具声明](../rust/ad-script/planner-tools.ts)
- 模型助手由 `planner.ts` 请求 `/api/ad-runtime/turn`。模型返回 `tool_calls`、`need_input` 或 `final`。宿主执行声明过的工具、记录回执并把结果带到后续轮次。`/api/ad-script` 接收分镜起草、调整、文案等请求，`rust/ad-script/` 承担结构校验、文案和分镜规则。模型与媒体服务分别有配置入口，工作台策划模型经 `model-server.ts` 使用本机 Codex CLI 或已配置的 OpenAI 兼容端点，素材解析和选段读取素材库的解析配置。[规划循环](../apps/web/src/lib/ad-runtime/planner.ts) · [对话 API](../apps/web/src/app/api/ad-runtime/turn/route.ts) · [分镜 API](../apps/web/src/app/api/ad-script/route.ts) · [模型通道](../apps/web/src/lib/ad-runtime/model-server.ts)
- 分行文案可以形成一行一镜。宿主保持镜序和镜头 ID，由模型补充画面内容。已有脚本修改一行时，相关镜头可以保留之前的选段并标记待复核。工作稿用 `AdTask.id`、`projectId`、`revision` 标识，关联镜头、查询失败、初始版、生成场景及回执，保存时检测修订冲突。[文案规则](../rust/ad-script/copy.ts) · [分镜规则](../rust/ad-script/draft.ts) · [工作稿存储](../apps/web/src/components/editor/ad-workbench/task-store.ts)

### 从镜头要求到可采用的原片区间

1. `projection.ts` 按目标 SKU 和分镜条件查片，传递正文、镜头位置、画面、口播、字幕、时长及标签要求。素材引擎先按资产摘要和标签筛出最多 12 张资产卡。模型第一阶段从卡片中选最多 5 条原片，返回 `assetId` 和理由。第二阶段只从入选原片的可用区间中返回 `rangeId`、`fromSec`、`toSec` 和理由，或返回空列表及缺少的画面。区间过长时可以提出合法子区间。[逐镜检索](../apps/web/src/components/editor/ad-workbench/projection.ts) · [选段输入与校验](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-rules.mjs) · [模型输出结构](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-model.mjs)
2. 引擎核对选中区间是否来自输入、时码是否越界、时长是否有效及发布是否已更新。非法结果可以带原因纠正重试，服务无法给出有效推荐时进入 `unavailable`。明确缺画面与模型不可用有各自结果，页面可展示候选而无需把降级结果当作已通过的选段。[引擎查询与回退](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) · [候选投影](../apps/web/src/components/editor/ad-workbench/projection.ts)
3. `applyShotSelection` 在写回时再核对 `projectId`、`shotId`、`queryId`、条件修订、SKU 和索引发布版本。`opencut_shot_query` 保存查询快照和回执，可重放已完成的查询回执；新查询接管之后，旧调用的写回会被拦截。用户可以从分镜弹窗预览原片、查看候选帧和调整入出点。工作稿记录的源区间用于后续生成。[选段写回](../script/ad-library/shot-selections.mjs) · [候选详情](../apps/web/src/components/editor/ad-workbench/shot-inspector.tsx) · [分镜数据契约](../rust/ad-script/types.ts)

### 从确认分镜到原生剪辑版本

1. 在工作台确认生成时，编辑器宿主绑定目标工程、分镜修订、操作和场景标识。`generateAdTimeline` 校验镜头与素材就绪情况，通过 `importAdClip` 读取可解码的素材并存入当前项目，按镜头顺序和采用时长构建原生主轨及文字等元素。`clip_index` 走原片与源时码，历史素材仍可能使用代理预览回退。[确认与生成入口](../apps/web/src/components/editor/ad-workbench/index.tsx) · [宿主与恢复](../apps/web/src/lib/ad-runtime/host.ts) · [媒体导入](../apps/web/src/lib/ad-timeline/media.ts) · [合成与保存](../apps/web/src/lib/ad-timeline/index.ts)
2. 初剪保存为独立场景。生成回执由实际场景轨道推导，供分镜界面显示当前成片时间和所用源区间。后续原生时间线编辑继续作用于该场景。已存在的分镜和已生成场景通过标识及修订核对，防止按旧视图覆盖更新的时间线。[回执与时间线修订](../apps/web/src/lib/ad-timeline/receipt.ts) · [改序命令](../apps/web/src/lib/ad-timeline/reorder.ts) · [生成与局部替换](../apps/web/src/lib/ad-timeline/index.ts)
3. 导出入口检查镜头查询失败和引用素材完整性，保存确认版的轨道、设置和文件，调用原生渲染编码。确认版输入和导出作业分别持久化，重新打开后可选择重试当时的版本或重新确认当前版。广告界面会验证编码结果再完成相应流程。[导出入口](../apps/web/src/components/editor/export-button.tsx) · [导出校验与快照](../apps/web/src/lib/ad-timeline/export.ts) · [导出持久化](../apps/web/src/lib/ad-timeline/export-store.ts)

## 6. 数据放在哪里

| 数据 | 当前存储 | 排查时用哪些标识 |
| --- | --- | --- |
| 浏览器项目、场景和轨道 | IndexedDB 的 `video-editor-projects`，项目迁移当前到 V31 | `projectId`、`sceneId`、工程 `updatedAt`。[存储](../apps/web/src/services/storage/service.ts) · [迁移入口](../apps/web/src/services/storage/migrations/index.ts) |
| 项目素材副本 | IndexedDB `video-editor-media-<projectId>` 存元数据，浏览器原点私有文件系统 OPFS 的 `media-files-<projectId>` 存字节 | `mediaId`、`adLibraryAssetId`、`adSource`。[存储适配器](../apps/web/src/services/storage/service.ts) · [项目导入](../apps/web/src/lib/ad-timeline/media.ts) |
| 聊天、工作稿和运行回执 | `opencut-ad-conversations`、`opencut-ad-storyboards`、`opencut-ad-runtime` 三个 IndexedDB 数据库 | `projectId`、会话、任务和镜头 ID、`revision`、`operationId`。[会话](../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) · [工作稿](../apps/web/src/components/editor/ad-workbench/task-store.ts) · [运行记录](../apps/web/src/lib/ad-runtime/storage.ts) |
| 确认导出输入及作业 | IndexedDB `opencut-confirmed-ad-exports`，含 `jobs` 和 `inputs` | `projectId`、`sceneId`、时间线修订和导出作业。[导出存储](../apps/web/src/lib/ad-timeline/export-store.ts) |
| 共享商品、素材、任务、帧和选段回执 | 本地素材库 SQLite `ad.sqlite`。受管媒体在素材库的 `media/assets/ad-library/` 下，原片与帧分别在 `originals/` 和 `frames/`，旧物理片段在 `segments/` | `assetId`、`boundSkuId`、`bindingRevision`、`runId`、`publishedRunId`、`queryId`。[商品目录](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs) · [素材库位置](../script/ad-library/local-library.mjs) · [选段回执](../script/ad-library/shot-selections.mjs) |
| 站点账户与反馈 | Web 的 Drizzle/PostgreSQL 定义了用户、会话和反馈等表，浏览器编辑工程使用自身存储路径 | 用户、会话和反馈记录。[站点数据库 schema](../apps/web/src/db/schema.ts) · [项目存储](../apps/web/src/services/storage/service.ts) |

浏览器的协议、域名和端口决定 IndexedDB 和 OPFS 的访问范围。换访问地址、浏览器或配置时，共享素材可能仍可查，当前浏览器里的项目和历史记录则需要回到原来的访问环境。共享原件与浏览器项目副本是两份数据。删除路径会检查哪些工程的时间线引用了该素材，按工作台确认结果清理受管文件与浏览器项目引用。[共享素材删除](../apps/web/src/components/editor/ad-library/delete-copies.ts) · [服务端删除与清理](../script/ad-library/local-library.mjs)

## 7. 启动、验证与改代码入口

- 广告工作台本地脚本 `start-local.command` 会探测 `http://127.0.0.1:3101/projects`，已有服务时打开页面，未运行时启动 `next dev`。工作台历史说明另记载过用 `next start` 运行生产构建的方式。诊断「页面仍是旧逻辑」时，先确认当前监听进程的启动方式与源码目录。[本地脚本](../start-local.command) · [工作台说明](广告剪辑工作台.md) · [Web 脚本](../apps/web/package.json)
- `OPENCUT_AD_TOOLKIT` 定位素材引擎仓库，`OPENCUT_AD_HOME` 定位本机素材库，`OPENCUT_AD_FIXTURE` 指定初始化样本。缺省时，代码寻找相邻的 `OpenFilm-Ads`，并把素材库放在 `~/Library/Application Support/OpenCut/AdLibrary`。素材路由要求本地访问，初始化依赖 Node.js、`node:sqlite` 与本机文件。抽帧依赖 FFmpeg，第三方模型调用还取决于所选通道与凭证。[本地素材库入口](../script/ad-library/local-library.mjs) · [环境示例](../apps/web/.env.example) · [素材目录初始化](../script/ad-library/seed.mjs)
- Web 清单同时提供 OpenNext/Cloudflare 部署脚本。广告路由使用本地文件、SQLite 和模型子进程。这些依赖需要单独验证部署环境的支持。仓库 CI 配置了跨平台构建，测试步骤仍为占位输出，本地有独立的模型、素材、浏览器和导出专项脚本。[Web 部署脚本](../apps/web/package.json) · [CI 配置](../.github/workflows/bun-ci.yml) · [浏览器生产检查](../script/ad-production-smoke.mjs)

| 改动目标 | 推荐切入点 | 一起核对 |
| --- | --- | --- |
| 更改时间线菜单、快捷键、分割或撤销 | [动作实现](../apps/web/src/actions/use-editor-actions.ts) → [时间线管理](../apps/web/src/core/managers/timeline-manager.ts) → [命令管理](../apps/web/src/core/managers/commands.ts) | 选择态、撤销或重做、保存及重开 |
| 调整聊天意图、追问或一行一镜 | [聊天界面](../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx) → [意图](../rust/ad-script/conversation.ts) → [文案](../rust/ad-script/copy.ts) | 项目切换、分镜 ID、保留已选区间、修订冲突 |
| 更改素材标签或解析结果 | [N1 工作流规则](../script/ad-library/video-preprocessing/README.md) → [解析契约](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/luna-schema.mjs) → [发布](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media.mjs) | 标签归属、发布版本、旧索引和空结果 |
| 更改模型选原片或选源区间 | [选段模型](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-model.mjs) → [选段校验](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-rules.mjs) → [Classic 写回](../script/ad-library/shot-selections.mjs) | `rangeId`、源入出点、过期查询、降级结果和用户调整 |
| 更改生成、替换、改序或导出 | [时间线生成](../apps/web/src/lib/ad-timeline/index.ts) → [轨道和回执](../apps/web/src/lib/ad-timeline/receipt.ts) → [导出确认](../apps/web/src/components/editor/export-button.tsx) | 编辑后的时间线、媒体引用、快照回放及浏览器解码 |

## 8. 架构判断与本次核验

当前最有复用价值的是广告初剪直接生成原生轨道和元素。工作台接入了编辑器原有的播放、编辑和导出能力。素材索引保留源时码，工作稿、候选、实际场景与最终导出之间可以按素材 ID、区间、修订和回执逐层追查。[初剪生成](../apps/web/src/lib/ad-timeline/index.ts) · [初剪回执](../apps/web/src/lib/ad-timeline/receipt.ts)

主要复杂度在跨仓和跨存储的写入。一条链路涉及模型给出的候选、SQLite 的已发布索引、分镜修订和浏览器里的媒体文件。只改任一层的字段命名或时码语义，可能影响旧项目、查询回放或重试。最敏感的场景是素材重新发布期间查片、切换项目期间保存、已生成初剪后的局部替换、删除共享原件后重试已确认导出。[选段回执](../script/ad-library/shot-selections.mjs) · [项目保存](../apps/web/src/core/managers/save-manager.ts) · [导出持久化](../apps/web/src/lib/ad-timeline/export-store.ts)

本次运行 106 项专项测试，全部通过。范围如下。

- Classic 的文案、分镜、对话意图、模型接口与 Skill 61 项。[分镜测试](../rust/ad-script/storyboard.test.ts) · [文案测试](../rust/ad-script/copy.test.ts) · [意图测试](../rust/ad-script/conversation.test.ts) · [模型接口测试](../apps/web/src/lib/ad-runtime/model-server.test.ts) · [Skill 测试](../skills/registry.test.mjs)
- Classic 的素材索引、取帧及选段回执 6 项，包括可用区间、过期查询和写回重放。[索引接口测试](../script/ad-v03-index.test.mjs) · [选段回执测试](../script/ad-library/shot-selections.test.mjs)
- Classic 的保存、时间线更新、轨道放置及 V30→V31 迁移 23 项，Bun 测试加载现有 WASM 测试预置。[保存测试](../apps/web/src/core/managers/__tests__/save-manager.test.ts) · [时间线测试](../apps/web/src/timeline/__tests__/update-pipeline.test.ts) · [轨道放置测试](../apps/web/src/timeline/placement/__tests__/resolve.test.ts) · [迁移测试](../apps/web/src/services/storage/migrations/__tests__/v30-to-v31.test.ts) · [WASM 预置](../script/opencut-wasm-test-preload.mjs)
- `OpenFilm-Ads` 的两阶段选段和 Provider 16 项。[选段测试](../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-rules.test.mjs) · [Provider 测试](../../OpenFilm-Ads/packages/openfilm/studio/server/providers/index.test.mjs)

本次验证覆盖以上源码路径和专项测试。真实模型、完整浏览器导出和生产部署仍需按当前环境单独验证。仓库的 V0.3 Checklist 记录了此前用合成视频和模拟模型做的浏览器导出，以及 FFmpeg 解码结果。Classic 工作树已有的 `.env.example` 增量行被 `git diff --check` 报告为行尾空白。[V0.3 历史验收登记](v0.3/checklist.md#implementation-evidence) · [环境示例](../apps/web/.env.example)
