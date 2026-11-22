# OpenCut Classic V0.2 任务验收实测

2026-11-21（上海时间），产品基线为 `codex/classic-v0.2` 的 `f6eb01c37ea10b106ecc47024ac7086a7ac9b46d`。本轮新增 Q06 验收脚本，并加强了生成回执与实际已保存场景修订的对照。Web 实测使用本机 3101 开发服务、隔离的 Chrome 浏览器存储及本地对话引擎。环境为 Node v24.14.0、Bun 1.4.3、TypeScript 5.9.3、Chrome 157。除明确标出目录的命令外，从 Classic 仓库根执行。

E01–E11 保留初始基线、T04 的首次实现及当时的工程复验。当前版本的工程和端到端结果见 [E12](#e12)，每个任务的验收按 [Checklist](./checklist.md) 的原编号定位。

<a id="e01"></a>

## E01 分镜规则和保存行为 · 通过

在 `apps/web` 执行以下命令。

```sh
bun test ../../rust/ad-script/storyboard.test.ts src/core/managers/__tests__/save-manager.test.ts
```

19 例通过，0 例失败，124 个断言，退出码 0。16 例覆盖 SKU 限制、候选和动作取段、已有脚本顺序、指定镜头改稿、路由、只读预览及模型输出字段约束。3 例覆盖关闭项目后取消延迟保存、切项目避免写到另一工程、等待正在进行的保存再落最新编辑。模型输出由测试构造，跨项目保存保护采用管理器测试。实际的同一条聊天消息驱动两个项目执行由 E04 浏览器测试覆盖。[分镜测试](../../rust/ad-script/storyboard.test.ts) · [保存测试](../../apps/web/src/core/managers/__tests__/save-manager.test.ts)

<a id="e02"></a>

## E02 生成、聊天只读与陈旧确认 · 通过

运行 `node script/ad-generation-readiness-smoke.mjs`。四个场景均在隔离上下文创建项目。分镜、候选返回受控，放入轨道的视频引用可解码的仓内 MP4。四个场景均通过，退出码 0。结果通过浏览器数据库读回。button 和 chat 均将回执 revision 与 projects 库中同场景 adCutRevision 保存的修订逐字比较，一致。[生成测试](../../script/ad-generation-readiness-smoke.mjs) · [视频样本](../../verification/ad-workbench/kitchen-scissors.mp4)

| 场景 | 预期与实测 |
| --- | --- |
| all-empty | 所有镜头均无可用候选，显示缺口，分镜仍可查看。保存稿、场景集合和活动场景保持基线。通过。 |
| button | 点击生成后，回执和轨道采用原片 1.25–2.75 秒，后续缺口留空 3.25 秒并注明待解析。通过。 |
| chat | 对唯一已展示的草稿发送「按当前这版生成」，落库一个初剪，与按钮场景一样保留源区间和缺口。通过。 |
| stale-chat | 测试先将已展示草稿的持久化修订更新至 2，再按旧聊天展示发起生成。收到版本变化提示，新版工作稿、场景集合和活动场景保持基线。通过。 |

button 同时回归否定重做后的查看、先看改稿方案、聊天导出及资格问询，比较消息前后完整工作稿、场景、活动场景及导出作业。该上下文还发送两种点名 A/B 的消息，实际只建了一个未被点名的工程，两句均未写入该工程。对应 C01.1、C01.3、C04.4、C10.1、C10.2、C11.1 和 C11.5。测试数据已带分镜，真实起草和素材发布另验。

<a id="e03"></a>

## E03 原有工作台主链回归 · 通过

运行 `node script/ad-workbench-smoke.mjs`，退出码 0，页面异常数组为空。使用厨房剪刀样本，在隔离工程里走聊天、编辑、候选、生成和重新进入；第二个 SKU 和一次查询失败由测试注入。实际检查包括澄清后建稿、默认全选与切换视频、故障重试、手工清空后刷新恢复、全空保留稿件、改序与初版历史、分会话保留各自脚本、改稿后重新生成、换 SKU 限制标签和候选、视频属性 Tab 及显示已勾选数。工作台边界读数另见 E06。这里的「分会话」使用不同聊天，同一聊天依次改两个项目见 E04。[原回归脚本](../../script/ad-workbench-smoke.mjs)

<a id="e04"></a>

## E04 Q06 点名两个真实项目的正向验收 · 初始基线失败

通过编辑器新建且命名 A、B 两个不同项目，分别通过聊天起草并保存有两镜的工作稿，第一镜为「剪辣椒」，第二镜为「旧字幕」，两稿基线修订均为 1。回到 A 原聊天，一次发送两个项目的改动。测试隔离了素材目录，对话使用产品本地引擎，执行结果从两个项目自己的 IndexedDB 草稿读回，并记录提交成功的草稿写入事件。每条命令都重建独立基线。[新增验收脚本](../../script/ad-multiproject-acceptance.mjs) · [T04 场景](./checklist.md#t04)

```sh
node script/ad-multiproject-acceptance.mjs a-b
node script/ad-multiproject-acceptance.mjs b-a
node script/ad-multiproject-acceptance.mjs shared
```

要求 C04.1、C04.2 分别按 A→B、B→A 执行。A 的第二镜应为「用后冲洗」，B 应为「擦干收好」。原第一镜、分镜及项目标识保持正确，各自修订增加，持久化顺序随点名改变。C04.6 用 shared 验证把两个项目第二镜都改成「清洗」。

| 输入 | 聊天回执 | 项目 A 第二镜 | 项目 B 第二镜 | 实际提交 |
| --- | --- | --- | --- | --- |
| a-b，先 A 再 B | 「改稿已保存，涉及第 2 镜」 | 修订 1→2，「用后冲洗，再把 B 项目的第二镜字幕改成擦干收好」 | 修订 1，「旧字幕」 | 仅 A 一次，失败，退出 1 |
| b-a，先 B 再 A | 「改稿已保存，涉及第 2 镜」 | 修订 1→2，「擦干收好，再把 A 项目的第二镜字幕改成用后冲洗」 | 修订 1，「旧字幕」 | 仅 A 一次，失败，退出 1 |
| shared，一项相同改动给 A 和 B | 「当前开发版尚未接入多项目顺序执行，本条请求未写入。」 | 修订 1，「旧字幕」 | 修订 1，「旧字幕」 | 零次，失败，退出 1 |

每种输入的两份工作稿均被读回，第一镜仍为「剪辣椒」。脚本记录原始已提交事件，判断生效顺序时按目标项目和分镜、修订增长及期望字幕过滤。正反两次皆不能得到两个正确结果。产品目前可观察到的是分镜记录与实际提交；运行库的两个独立 runId、等待/恢复及按顺序启动需要单独的运行记录。C04.1、C04.2、C04.6 已有反例，C04.3 的重放恢复及 C04.5 的同名歧义未执行。


<a id="e05"></a>

## E05 Web 全量类型检查 · 初始基线失败

在 `apps/web` 执行 `./node_modules/.bin/tsc --noEmit --incremental false`。C26.1 要求零诊断并成功退出。实测退出码 2，12 条诊断如下，路径相对 `apps/web/src/`。

| 文件和行 | 诊断 |
| --- | --- |
| actions/keybindings/persistence.ts 2、4 | TS2724，两模块分别未导出 isShortcutKey、isActionWithOptionalArgs。 |
| actions/keybindings/persistence.ts 67、116 | TS2345，string 不能作为 ShortcutKey。 |
| services/storage/migrations/runner.ts 43、98 | TS2554，函数需要 1 个参数，实际给出 3、2 个。 |
| services/storage/migrations/v1-to-v2.ts 126、135、162 | TS2554，函数需要 1 个参数，实际给出 3 个。 |
| stickers/providers/index.ts 22 | TS2554，函数需要 1 个参数，实际给出 2 个。 |
| timeline/__tests__/update-pipeline.test.ts 69、timeline/placement/__tests__/resolve.test.ts 646 | TS2769，number 与 MediaTime 不兼容，含无法构造有效 PlacementResult 的情形。 |

首批记录记载旧快照 `1a277b7` 与开发基线输出一致，当时比对的新增诊断为 0。本轮重新运行当前基线，没有重新跑旧快照的编译器对比。[首批静态检查记录](./开发与验收.md)

<a id="e06"></a>

## E06 首批人工实测 · 历史证据

首批记录可用 `git show f6eb01c:docs/v0.2/开发与验收.md` 定位。其截图保留 1440×940 工作台；项目栏高 44px，右栏顶部 y=44，拖高时间线 80px 后右栏位置、高度保持原值，四处主要分隔线黑色 1px。Enter 与失焦保存名字，Esc 和空值恢复，连续新建后重开原项目仍见保存名。导入静音视频后可切三个属性 Tab，音频组按适用性隐藏。本轮 E03 自动化重新测量右栏几何，结合历史截图覆盖 C22.1。[首批记录](./开发与验收.md) · [当时的工作台截图](/Users/heng/.codex/visualizations/2026/11/20/01a1f9db-9a76-7a00-9e7a-8a429f7fcf57/classic-v02-workbench.png)

另有首批片段实测，播放实际视频、导入后从媒体存储读回 SKU、片段 ID、源引用和源时码。本轮没有完整重跑片段详情的全部操作、保存失败回退、所有素材类型和全部分隔条，因此 T17、T22–T25 仍有未验条件。[首批素材实测](./开发与验收.md)

<a id="e07"></a>

## E07 Web 全量 lint · 初始基线失败

在 Classic 仓库根执行 `bun run lint:web`，退出码 1。C26.3 要求退出码 0。实际报告 218 项，其中 188 个错误、30 个警告。本轮未逐项比较旧版 lint 输出，无法给出本期新增和遗留数。

<a id="e08"></a>

## E08 Web 生产构建与启动 · 初始基线构建失败

在 `f6eb01c` 的隔离副本从根执行 `NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 bun run build:web`。首轮因沙箱无法获取 Google Inter 字体退出 1；允许网络取字体后重跑，11.7 秒完成代码编译，接着在 TypeScript 检查退出 1。首个失败位于 `apps/web/src/actions/keybindings/persistence.ts:2:10`，模块未导出 isShortcutKey，与 E05 对应。C26.2 还要求启动构建产物访问项目列表和编辑器；构建未成功，该项未执行。E02–E04 使用的是开发服务。

<a id="e09"></a>

## E09 共享素材引擎的既有回归 · 通过

相邻 OpenFilm-Ads 仓库基线为 `439e09c`。从 Classic 仓库根执行以下命令，给本次进程设置 FFmpeg 与 ffprobe 的目录。测试运行时允许测试端点监听本机回环。

```sh
cd ../OpenFilm-Ads
PATH="$PWD/packages/openfilm/.dev/tools/bin:$PATH" node --test packages/openfilm/studio/server/ad-media.test.mjs
```

最终 10 例通过、0 失败、0 跳过，退出码 0。样本视频真实生成、解码，状态写入 SQLite。识别响应用测试端点或测试注入构造。覆盖旧分窗方式的绝对源时码及局部重试、SKU 重绑后的撤回、刷新失败保留旧结果、空集替换和停机后恢复。最初未加工具路径时只跑了 1 例并跳过 9 例，回环受限时 4 例遇到 EPERM；最终统计取两个条件均满足时的运行。T14、T15 可引用对应的既有行为。新版 0.5 秒全片识别、真实模型的可见证据、六次尝试边界和跨层 UI 仍需专门验收。[共享引擎测试](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad-media.test.mjs)

<a id="e10"></a>

## E10 多项目草稿字幕与恢复 · 通过

功能提交为 `361cbe9`，最终代码复验于 `fce1332`。在本机 3101 开发服务上，每个场景用独立 Chrome 存储，通过工作台创建工程、命名、起草两镜并保存。使用本地对话引擎和受控素材响应。每条命令单独运行，退出码均为 0。[浏览器验收脚本](../../script/ad-multiproject-acceptance.mjs) · [队列与事务](../../apps/web/src/components/editor/ad-workbench/project-queue.ts)

| 检查 | 执行 | 读回结果 |
| --- | --- | --- |
| C04.1 | `node script/ad-multiproject-acceptance.mjs a-b` | A 的第二镜仅为「用后冲洗」，B 的第二镜仅为「擦干收好」。原消息生成两个运行及操作 ID，依次提交 A、B。各自分镜从版本 1 到 2，首镜及 SKU 保持正确，聊天分别报告结果。 |
| C04.2 | 同脚本参数 `b-a` | 同样两份目标字幕，执行和提交顺序同时反转。重开项目的分镜与其各自回执相符。 |
| C04.3 | 同脚本参数 `resume` | 在 A 的事务完成、B 的写事务开始之前关闭页面。独立只读页看到 A 已提交、B 排队，修订分别为 2、1。回原对话点击「恢复项目任务」后，原消息 ID 和两个运行 ID 均保留，两份稿各只更新一次。 |
| C04.4 | `node script/ad-generation-readiness-smoke.mjs` 的 button 场景 | 第三个项目打开时，点名两个不存在的工程。发出生成和改字幕请求后，原工程的稿件、场景、活动场景和导出作业均与基线一致。 |
| C04.5 | Q 脚本参数 `ambiguous` | 两个同名 A 都显示真实项目 ID，选择前两份 A 和 B 的稿均未变。选择另一个 A 后，仅所选 A 和 B 各升到版本 2，当前打开的同名 A 保持版本 1。 |
| C04.6 | Q 脚本参数 `shared` | 同一个「清洗」写入两份目标稿，按 A、B 顺序分别提交。两项目均读回版本 2 和目标字幕。 |

上述检查覆盖有明确镜号的草稿字幕修改。已有初剪时，入口会提示需要对应项目的时间线能力。生成、换片及人工剪辑回写仍由相关 Task 验收。队列不会把已知失败后的下一项自动派发，人工跳过和取消后的推进政策仍待产品确定。

<a id="e11"></a>

## E11 本轮工程检查与回归

代码提交为 `fce1332`。以下相对工作目录以 Classic 仓库为起点。

| 检查 | 命令或场景 | 结果 |
| --- | --- | --- |
| C26.1 全量类型 | 在 `apps/web` 运行 `./node_modules/.bin/tsc --noEmit --incremental false` | 退出 0，无诊断。初始 E05 的 12 条诊断已消除。 |
| C26.2 生产构建与导入 | 仓库根运行 `bun run build:web`，然后运行 `node script/ad-production-smoke.mjs`，可传另一个已构建的 Classic 检出目录 | 在隔离副本完成正式构建。从构建产物启动独立本机服务，项目列表、重开编辑器、健康与素材目录 API 均返回 200。通过媒体面板导入真实 MP4，刷新同一工程后仍可读，浏览器页面异常为零。 |
| C26.3 全量 lint | 仓库根运行 `bun run lint:web` | 未通过。结果和基线比较见下文。 |
| C26.4 用户入口回归 | `apps/web` 内运行 `bun test ../../rust/ad-script/project-requests.test.ts ../../rust/ad-script/storyboard.test.ts src/core/managers/__tests__/save-manager.test.ts`。仓库根运行 G、W 和 E10 的五个 Q 场景 | 单测 25/25，163 个断言。G 的 4 个初剪场景、W 的工作台全流程及 Q 的 5 个浏览器场景各自退出 0。W 保存和重新生成了换 SKU 后的实际片段，页面异常为零。 |

在相同工具链下，旧提交 `4ae72af` 的 lint 为 188 个错误、30 个警告，最终提交为 186 个错误、30 个警告，均退出 1。按文件和严重级别对照，聊天工作台入口和分镜存储各少 1 个错误，其余文件数量相同。

工程层另运行快捷键、旧工程存储迁移、时间线计算和贴纸相关测试，在 `apps/web` 执行以下命令。23 个文件、126 个测试、323 个断言全部通过。预加载器使用项目的真实 WebAssembly 模块。[测试预加载器](../../script/opencut-wasm-test-preload.mjs) · [生产验收](../../script/ad-production-smoke.mjs)

```sh
bun test --preload ../../script/opencut-wasm-test-preload.mjs src/actions/keybindings/__tests__/persistence.test.ts src/services/storage/migrations/__tests__ src/timeline/__tests__/update-pipeline.test.ts src/timeline/placement/__tests__/resolve.test.ts src/stickers/__tests__
```

使用原生 Chrome 的独立旧版数据库额外注入了迁移中断和并发修改。中断后原始记录仍可读，重试成功，再次启动无重复迁移。另一窗口的改名和同版本的字段更新被保留，连续冲突会回报可恢复错误。以上检查覆盖工程层的本地状态。

## 整版完成条件

当前 109 条检查中，16 条已有完整通过证据，1 条明确失败，92 条尚待补全。T04 全部六项已通过。T26 仍有 C26.3 全量 lint 失败，C26.5 的真实模型导入至导出、C26.6 的跨模块异常恢复未通过完整实测。其余任务逐条按 [Checklist](./checklist.md) 判定。

<a id="e12"></a>

## E12 V0.2 本地验收

26 项任务和 109 条验收均通过。
工作台使用隔离 Chrome，服务与生产检查使用独立检出。实拍链使用用户授权的厨房剪刀抽帧，文本模型使用独立项目的文案和查片条件。独立回归中用于控制的 HTTP 响应和故障均在各报告中注明。Node 24.14.0、Bun 1.4.3、TypeScript 5.9.3、Next 16.1.3、Chrome 157。Classic 的发布候选源版本取 `6e959fd`，素材引擎取 OpenFilm-Ads `b3c3b26`。

| 检查 | 命令、结果及证据 |
| --- | --- |
| C26.1 类型 | `cd apps/web && ./node_modules/.bin/tsc --noEmit --incremental false`，退出 0，无类型诊断。 |
| C26.2 构建与启动 | `bun run build:web` 在独立检出构建。用 `node script/ad-production-smoke.mjs <已构建检出>` 从生产产物新建工程并打开编辑器，项目、健康检查及素材接口返回 200，导入 MP4 后刷新重开仍能读到媒体，无页面异常。 |
| C26.3 Lint | `bun run lint:web`。历史基线有 186 个错误，最终 0 个错误、28 个警告，退出 0。工作台业务及旧模块修正均保留原有 lint 规则。 |
| C26.4 单测及回归 | U 及本轮涉及的时间线、选择、贴纸和分镜 52 个测试、264 条断言通过。W 对文案澄清、候选、多镜查片故障重试、工作稿留存、改序、SKU、视频属性等断言通过，Chrome 无页面异常。G 使用受控目录验证两个入口的实际生成、版本冲突、回执及导出。另从生产产物复验两轮字幕、原生插片和持久化失败；Q 的 a-b、b-a、shared、ambiguous、resume、cancel、missing 七个场景均退出 0，通过真实数据库检查顺序、取消、失败、歧义及重开恢复。 [编辑回归](./editor-verification.md) · [多项目回归](./conversation-verification.md) |
| C26.5 正式端到端 | 同一工程上传并绑定厨房剪刀素材，真实 Luna 分析发布后，Codex 从企划生成分镜、进入两轮改稿至修订 3、确认初剪、只改第二镜字幕，再在工作台确认导出。下载 H.264 1080×1920/AAC，时长 3.088254 秒、2,344,876 字节，FFmpeg 完整解码通过。 [版本链及解码数据](./evidence/editor-e2e/result.json) · [验收成片](<./evidence/editor-e2e/厨房剪刀 d8633210-成片-64ae28b2.mp4>) |
| C26.6 异常端到端 | A 的实际查片回包延迟至切换 B 后，仍回到 A。随后丢弃已持久化场景的工作稿回执。重开自动核对原运行及场景，只补原工作稿回执。B 无写入，两项目基线及原生场景、工作稿和运行身份链均有记录。 [恢复运行记录](./evidence/editor-e2e/recovery.json) |

[最终工程执行摘要](./evidence/release/smoke.json)。其余任务对应 [对话与项目](./conversation-verification.md)、[剪辑与导出](./editor-verification.md)、[素材](./media-verification.md)、[工具及模型](./runtime-verification.md) 和 [工作台界面](./ui-verification.md)。真实模型推理与合成故障分别留证，发布配置中的费用和质量阈值在规格文档另有适用条件。

<a id="e13"></a>

## E13 实拍查片、片段详情和项目栏回归

- 用隔离 Chrome 在本地规则模式连接真实共享库，从聊天输入“帮我新建一个项目，然后制作一条关于剪刀锋利展示的15秒视频”，依次回复“新项目2”“使用演示”“没有文案”。新项目出现在原编辑器左上，草稿存入新项目。5 镜依次展示剪西兰花、辣椒、肉条、鱼身及鱼鳍，均有片段标签，最终候选数依次为 1、3、1、1、1。工作稿时长 12.8 秒，聊天报告与目标相差 2.2 秒。本次验证到草稿及候选。
- 本机该商品在共享库有 27 条绑定原片、184 个发布片段，截图中的原项目可见 26 条、179 段。唯一登记规格为“导入测试批次（规格待核对）”。无片段标签或描述记录剪纸。以模拟模型输出检查自行编造剪纸时的定点修复，以及用户明确指定剪纸时保留缺口。[分镜回归](../../rust/ad-script/storyboard.test.ts)
- 截图原片 IMG_5227.MP4 发布两段，界面显示 0.00–2.99 秒、2.99–5.97 秒。隔离浏览器用双片段测试库逐项对照源时码、本段标签与发布记录，并在详情和检索两个入口播放。[素材详情验证](../../script/ad-media-v02-browser.mjs)
- 项目栏的 project-tabs 与 create 场景验证命名、创建后绑定、标签切换、刷新和保存失败。分镜的 refresh-empty 与 query-error 场景验证旧稿重新查片和查询故障重试。[项目栏验证](../../script/ad-conversation-acceptance.mjs) · [旧稿验证](../../script/ad-generation-readiness-smoke.mjs)
- 完整工作台 Chrome 回归通过，包括改换商品规格后重新匹配标签与候选、人工选择留存、重新生成，以及同一对话更新原稿。浏览器未报告页面异常。[工作台回归](../../script/ad-workbench-smoke.mjs)

<a id="e14"></a>

## E14 Skill 系统接入

- 本机工作台 `GET /api/ad-runtime/turn` 返回三项名称和描述。包检查覆盖按名激活、目录元数据、未登记、路径形态名称和缺失或损坏的包，4 项通过。[包测试](../../skills/registry.test.mjs)
- 运行真实服务端处理函数，以本机模拟 Codex 记录请求正文。普通问答只装配简表。优化和拟写只加载文案正文，指定原句被遗漏时返回错误。直接提供采用稿只加载脚本正文。两镜一段有候选、一段无候选，定点改稿保留两个 ID 及第一镜全部字段。Classic 另有 34 项广告 Agent 单测和 2 项已录制实拍边界回归通过。Chrome 工作台原流程回归通过，未报告页面异常。[接入回归](../../script/ad-runtime/skill-routing-smoke.mjs) · [工作台回归](../../script/ad-workbench-smoke.mjs)
- 共享素材引擎的 16 项测试通过。合成素材和本机模拟识别覆盖规则注入、规则版本、重复受理、审核刷新、旧作业规则冻结和后续查片读取。规则无效时不创建作业。工作区本次未用远端模型重跑整条上传、解析、发布和成片流程。[共享引擎测试](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad-media.test.mjs)
- 变更涉及的 API 与依赖通过 TypeScript 检查，Web lint 为 0 错误、28 个历史警告。全量类型检查仍报告未修改文件缺少 `bun:test` 和 CSS 声明。C27.3–C27.6 的完整工作台场景仍待验，现有证据覆盖其中的服务端及浏览器局部。
