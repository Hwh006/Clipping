# Pi SDK 迁移开发与验收记录

## PI-T01 · SDK 和模型接线

2026-11-26，OpenCut 基线 `19ca4c60`，素材库 `a26a0a6f`，Node `24.14.0`、Bun `1.4.3`、Pi `1.1.0`。SDK 及依赖的 Pi 子包锁到同版本。单独固定主包时会解析到不兼容的新版子包，Node 加载 Codemode 导出失败。隔离 Next Turbopack 路由成功加载 SDK 并返回版本与 runtime 入口。

| 验证方式 | 结果 | 证据 |
| --- | --- | --- |
| Pi SDK 固定 SSE 与宿主回执 | 6 项通过。HTTP 实际声明依次为 `[read_scope]`、`[read_followup]`、`[read_followup]`。早发的后阶段工具和内置工具被拒。采用稿中的斜线文本照传。预算、等待、取消、超时和会话释放已注入。 | [固定 SSE 测试](../../../apps/web/src/lib/ad-runtime/pi/session.test.mjs) |
| DeepSeek 固定请求 | 3 项通过。校验路由、工具回执、图像、错误和取消。 | [适配测试](../../../apps/web/src/lib/ad-runtime/pi/model-provider.test.ts) |
| 真实 DeepSeek Flash | 实际模型回合正常。首请求声明唯一探针工具，第二请求用相同调用 ID 携带宿主返回的一张合成 PNG。两次 HTTP 200。模型输出合法 JSON 并识别蓝色及回执标记。 | [现场探针](../../../apps/web/src/lib/ad-runtime/pi/model-live-probe.ts) |
| Codex CLI 0.147.0 | 现有工作台模型适配可读取同类合成图并按 schema 返回。当前 CLI 形态没有已经验证的 Pi 工具流适配，选择该通道时返回原语义执行器作为回退，沿用原模型。 | [模型通道](../../../apps/web/src/lib/ad-runtime/pi/model-provider.ts) |

PI-C01 的 Node 固定接线通过。PI-C12 仍需用工作台 N4 的真实原片证据验证图片回传，也需在工作台验证 Codex 回退。这里的合成图仅覆盖实际模型协议。

## PI-T02 · 制作任务归属

工作台把新工程的发起项目和目标项目分开。只在读取匹配的创建成功回执后绑定目标；既有工程创建操作用同一操作 ID 对账。采用稿从项目与对话扩展到制作任务维度。旧稿只有可判明归属时复用。待答、视频任务 ID 和调整所见版本按任务读取。N1 回执区分当前发布、旧发布可用、新解析失败和未发布。

`bun test rust/ad-script/production.test.ts` 3 项通过，含失败及重放创建回执、同项目双任务、旧稿歧义、N1 状态。合并前本地领域及宿主 126 项通过。浏览器创建失联、双任务重开和现行多项目顺序由 PI-C02、PI-C03、PI-C14 复查。

## PI-T03 · 版本与来源回读

打开 V2 时指定读取 V1，返回 V1 保存的原片、源时码、成片时码和修订。实时轨道、最新保存版和指定保存版用各自选择器。历史原片不可用时保留可读元数据。旧 `sceneId` 输入不变。Pi 只读入口经本地 Node 连接工作台宿主，模型参数不能改变本轮绑定的工程。

`bun test --preload ./script/opencut-wasm-test-preload.mjs apps/web/src/components/editor/ad-workbench/timeline-read.test.ts rust/ad-script/semantic-edit-request.test.ts rust/ad-script/turn-loop.test.ts` 13 项通过。PI-C04 的浏览器查询与前后工程读回仍待单独验收。

## PI-T04 · 采用稿与查片 Skill

| 阶段 | SDK 或工作台入口 | 实际宿主与规则 |
| --- | --- | --- |
| 任务核对 | `production_get_context`、`timeline_get` | 已绑定项目、商品、规格、N1 发布状态和已保存版本回读。N1 处理仍由素材 Workflow 执行。 |
| 采用稿 | `adopt_manuscript`、仅拟稿入口 | `prepareSemanticManuscript`，采用用户原稿直接校验，拟写和优化加载 V3.2 N2 `ad-copy`。 |
| 语义分析 | `analyze_manuscript` | `analyzeAdoptedManuscript`，校验同规格和采用稿修订后加载 V3.2 N3 `storyboard`。 |
| 素材证据 | `clip_search`、`get_frames`、`resolve` | `selectSemanticSegment` 阶段内实际调用。素材宿主持有索引、原片范围、真实帧时码、补抽、区间去重及检查点。N4 `clip-selection` 正文和引用计算指纹，字幕核对同一指纹。 |
| 编排与带授权写入 | `assemble_timeline`、`timeline_generate` | 沿用语义字幕、连续画面、时长、保存前核对和版本账本。工作台接线与回执见 PI-T05。 |

分阶段稿件、意图和 N4 测试 10 项通过。N4 固定 SDK 测试捕获实际工具声明与图片，验证补帧前置、虚构证据拒绝、同一原片区间跨段去重及续接。原素材宿主选段回归 20 项通过。真实工作台与实拍仍按 PI-C05、PI-C06、PI-C15 和 PI-C16 验收。

## PI-T05 · 从采用稿到版本与待处理续接

工作台在 Pi 每次请求匹配工具后，才执行采用稿、N3、N4、编排和生成步骤。宿主保存实际采用稿、选段、N4 证据及编排检查点。版本卡使用原生时间线保存回执。无有效原话授权时显示针对当前方案的生成确认。全部缺片、读帧或索引未完成、硬时长冲突、缺配音对齐分别保存等待原因。用户可对原任务继续制作或明确确认取消其当前硬时长约束。

字幕、连续画面、时长、授权和原文分离的固定回归 10 项通过。PI-C06–PI-C08 的完整固定工作台写入、重开确认及故障注入由后续验收继续。

## PI-T06 · 自然语言提案与实际确认

模型先读取同任务的最新保存版，必要时再读指定历史版本。收到保存回执才开放提案工具。宿主核对原话、实际版本及修订，复用已有语义调整入口定位片段和预览候选。需要用户确认时，现有预览与确认事件绑定项目、任务、范围、修订和操作。确认后在写入锁内复核保存版和实时轨道。仅看方案不会生成可执行许可。

领域和相邻回归通过。真实 `deepseek-flash` 通过 SDK 消费固定的两段时间线回执，随后为「把剪蟹那段换成一条新的操作特写」提出绑定 V2 修订的预览，原话画面要求完整保留。该探针未使用浏览器或实际原片，也未写入。PI-C08、PI-C09 继续用工作台核对预览、现行工程变更与最终读回。

## PI-T07 · 执行轮次与恢复

制作任务分别持有取消信号和状态。浏览器原生写锁内复核当前制作轮次、取消和工程。接管前后沿用原操作标识，浏览器将轮次与检查点及版本事务关联，Node 接管后拒收原连接回执。工作台可单独停止一个任务。

`bun script/evals/pi-recovery.mjs` 在隔离 Chrome 内使用真实 IndexedDB 与 Web Locks。重复受理被拒，两个项目和同项目独立任务可领用轮次。锁外排队后接管、切项目、暂停分别被拦截。迟到回执不能更新新轮次，重开后仍可恢复原运行。原生时间线与版本查询专项通过 10 项。完整工作台的多项目顺序和端到端恢复仍由 PI-C10、PI-C14 跟踪。
