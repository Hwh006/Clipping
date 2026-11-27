# OpenCut Classic · Pi Coding Agent SDK 迁移 Plan

[PRD](prd.md) · [当前能力基线](capability-baseline.md) · [Spec](spec.md) · [Task](task.md) · [Checklist](checklist.md)

## 1. 目标接线

以 OpenFilm 的 SDK 嵌入方式为参考。OpenFilm 使用 `createAgentSession()`，用 Resource Loader 限定 Skill，经事件订阅把运行结果交给桌面界面。OpenCut 的运行设计使用同一 SDK，工作台与 Node 之间沿用 Web 入口，浏览器宿主继续执行工程操作。[OpenFilm 依赖与启动](https://github.com/openfilm/openfilm/blob/b353d10e756b6d37eff27384175ba117e9921adf/apps/desktop/package.json#L17-L26) · [OpenFilm 会话接入](https://github.com/openfilm/openfilm/blob/b353d10e756b6d37eff27384175ba117e9921adf/apps/desktop/src/pi-agent.mjs#L117-L177)

```text
OpenCut 对话入口 → 独立意图识别 → 声明本轮任务绑定与待答项
                                   ↓
                            Node 中的 Pi 会话
                    核对制作条件 → 取得可用采用稿
                                   ↓
                     N3 分析 → N4 按段查片、取帧、核对
                                   ↓
                   制作 Agent 请求编排 → 请求写入
                                   ↕
            浏览器工程宿主与素材服务 → 校验 → 执行 → 留存回执
                                   ↓
                      OpenCut 工作台显示状态与版本
```

查证循环和编排、写入的触发条件见 [Spec §2.4 N4 查证与制作循环](spec.md#n4-production-loop)。段内由 N4 根据实帧和错误回执选下一步。制作 Agent 消费宿主确认的段级结果，按实际前置回执推进。宿主保留权限、索引、项目、时长和持久化校验。

- Node 侧使用 `createAgentSession`、业务工具全集、受控 Resource Loader、项目指定的模型配置和 `SessionManager.inMemory`。通过公开的 `session.prompt`、`session.subscribe`、`session.abort`、`session.dispose` 接入对话和取消。第一轮与阶段变化后用 `session.setActiveToolsByName()` 切换当前子集，原话使用 `expandPromptTemplates: false` 送入。隔离探针已验证该公开接口可在同一 SDK 会话内改变下一次模型请求的工具声明。实际 OpenCut 阶段前置条件和格式由 PI-T01 再验证。[SDK 工具切换](https://github.com/earendil-works/pi/blob/abe508e1b89912adde45528136c3221eb69acdd7/packages/coding-agent/src/core/agent-session.ts#L1512-L1547) · [原话进入 SDK 的处理](https://github.com/earendil-works/pi/blob/abe508e1b89912adde45528136c3221eb69acdd7/packages/coding-agent/src/core/agent-session.ts#L1968-L2025)
- 新增 Node 与浏览器的命令与事件桥，复用现有 Web 宿主。[Spec §1.2](spec.md#12-工作台与-node-的执行回执) 定义 `request → accepted → receipt`、持久化接受边界、运行序号与断线重连。浏览器从本地记录核对任务和待执行命令，权限与写入仍经现有宿主。页面关闭或挂载项目改变时，暂停依赖该浏览器的写入，待绑定的工程宿主可用再续跑。
- 在 `rust/ad-script` 放置平台无关的阶段、任务状态、版本读取和工具回执契约。SDK、模型、事件流和浏览器适配留在对应宿主层。优先抽出 `semantic-run` 与语义调整里已有的检查和执行代码供 Pi 与现有 OpenCut 文案直剪执行器调用，避免两份剪辑业务规则。
- Pi 会话用受控的 SDK 扩展或 `customTools` 注册工具。Resource Loader 关闭自动发现的外部扩展、Prompt 模板和默认模型配置，显式供给工程批准的资源。保持内置文件、Shell 等通用工具和动态发现入口不可用，宿主白名单始终按本轮阶段再校验。现有 SDK 中 MCP 和 Codemode 有额外可达路径，只设置界面工具列表不足以形成授权边界。
- OpenCut 的 Skill 注册表继续提供 V3.2 正文。SDK 会话通过可查目录和受控读取能力按阶段激活。Pi 默认 Skill 路径提示通常依赖模型能够读取文件，OpenCut 初版以受控 Skill 适配器提供正文和版本，避免开放任意文件读取。[SDK 配置选项](https://github.com/earendil-works/pi/blob/abe508e1b89912adde45528136c3221eb69acdd7/packages/coding-agent/src/core/sdk.ts#L48-L105) · [SDK 完全控制示例](https://github.com/earendil-works/pi/blob/abe508e1b89912adde45528136c3221eb69acdd7/packages/coding-agent/examples/sdk/12-full-control.ts)

## 2. 六项现状核对

以下是 OpenCut `19ca4c6` 的源码核对。已有测试覆盖范围见 [Checklist](checklist.md)。迁移目标统一写在 [Spec](spec.md)。

| 需求 | 已确认的现状及可复用入口 | 迁移交付 |
| --- | --- | --- |
| PI-PR01 | 工作台先匹配明确意图，未命中才走独立模型。直剪宿主自行读目录、核对槽位和执行新建项目，素材状态只读工具另有入口。[意图路由](../../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx#L840) · [直剪入口](../../../apps/web/src/components/editor/ad-workbench/index.tsx#L1874) · [N1 状态](../../../apps/web/src/lib/ad-runtime/planner.ts#L132) | 把意图、任务绑定与只读事实接到 SDK。模型根据实际需要读取 N1、目标项目、规格和版本。保留真实创建回执后绑定新项目的机制。 |
| PI-PR02 | 现有语义稿件准备在同一调用中先取得采用稿并执行 N3。目标接线需能分别核对采用稿就绪与生成阶段。素材服务每段加载 N4，工作台核对各段与编排使用的 N4 版本。Skill 注册默认流程为旧 v3.1，当前 V3.2 需显式指定。[N2/N3](../../../apps/web/src/lib/ad-runtime/semantic-copy-preparation.ts#L139) · [N4](../../../script/ad-library/local-library.mjs#L435) · [注册表](../../../skills/registry.mjs#L44) | SDK 负责选择启用，宿主按 V3.2 白名单加载并记录。固定 N4 版本和引用内容后复用，重启核对实际可用版本。 |
| PI-PR03 | 通用规划入口的 `semantic-cut-v1` 返回 409。实际直剪在独立执行入口按固定外层顺序查片和编排。N4 已有模型分步回执和真实证据校验。生成与修改已有宿主校验及写入。[通用 API](../../../apps/web/src/app/api/ad-runtime/turn/route.ts#L94) · [直剪](../../../apps/web/src/components/editor/ad-workbench/semantic-run.ts#L247) · [证据执行](../../../rust/ad-script/semantic-selection.mjs#L193) | 让 SDK 根据前置回执选择下一阶段和段内查证动作。将现有素材检索、原片读帧、证据检查以及字幕编排与写入拆接成可观察工具边界。补抽仍走素材宿主的内部授权，防止原始参数越界。 |
| PI-PR04 | 全部确定缺片返回文字并结束该轮。索引或读帧阻断保留证据，硬性时长冲突经编排校验抛错。通用出错和成功状态无法表达这两项可接续的业务等待。[缺片分支](../../../apps/web/src/components/editor/ad-workbench/semantic-run.ts#L309) · [时长冲突](../../../rust/ad-script/semantic-timeline.ts#L311) · [回合落盘](../../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx#L1284) | 新增结构化等待状态、恢复条件和受影响范围。保留选择证据并按有效性续接。只在合规编排形成后发布待补或成功版本。 |
| PI-PR05 | 通用 `timeline_get` 只读 `sceneId` 下的场景轨道。语义查询与修改直接通过版本记录读取原文、画面及来源，已有结构可以复用。[只读规划工具](../../../apps/web/src/lib/ad-runtime/planner.ts#L119) · [版本投影](../../../apps/web/src/components/editor/ad-workbench/semantic-ledger.ts#L304) | 扩展版本读取的工具输入与实际回执，保持旧场景形态。统一来源查询和调整前回读。 |
| PI-PR06 | 逆向写入已有换片、补片、改文案、历史引用和恢复。语义层用固定句式解析动作，授权也检查原始用户消息。基线探针确认「把剪蟹那段换成一条新的操作特写」现有规则无法解析，常用的「把剪蟹那段换掉」可以。[自然语言解析](../../../rust/ad-script/semantic-edit-request.ts#L181) · [授权规则](../../../rust/ad-script/tool-registry.ts#L308) · [修改执行](../../../apps/web/src/components/editor/ad-workbench/semantic-revision-run.ts#L415) | SDK 计划实际目标与动作。宿主回读并核对范围、版本和授权。明确范围后沿用已有写入工具，当前授权形态不支持时通过绑定提案的真实用户确认承接。 |

## 3. 迁移顺序和回退

先按 BASE 编号记录现行入口、读写对象、模式或版本、兼容路径及对照样本。将需 Pi 决策的能力接入 SDK。商品素材的管理、N1 发布、手工编辑和按钮导出经 OpenCut 原入口回归。历史记录与当前直剪使用各自的工作流绑定，纳入同批对照。PI-T00 生成基线及阻断记录，PI-T08 在开启 Pi 默认入口前复测。[基线规则](capability-baseline.md#1-基线使用规则) · [基线准备任务](task.md#pi-t00--冻结迁移能力与兼容样本)

1. 先在固定依赖上验证最细的 SDK 回合与现有模型适配，再接只读的指定版本来源查询。同步定义任务身份和回执桥。此阶段保留现有 V3.2 生成入口。
2. 接 task/operation 隔离与动态 Skill、工具选择。制作条件和采用稿就绪后进入循环，依次启用 N3、N4 与编排后的语义写入。初版继续复用原片校验、同源去重、原稿保留、字幕和时间线数据结构。先完成单段写入并核对真实版本，再扩到多段生成及业务等待。
3. 接只读之外的逆向调整与恢复。分别验收旧项目发起新建、同一项目多个制作任务、同时写同一资源、暂停及重开、失败后根据证据重试。
4. 对照当前文案直剪链路开展固定回包、真实工作台、真实模型和实拍四层验收。用历史数据样本另外核对已保存工程和来源可读。迁移开发保持独立 Pi 新任务入口开关。冻结既有任务实际执行器及契约版本，切换异常先核对原回执，避免把可能已写入的同一任务自动交给另一个执行器重复执行。
5. 关闭 Pi 新入口时，新制作可由 OpenCut 原有文案直剪执行器承接。已登记的文案直剪任务保留实际执行器身份，先核对保存版本与未决写入，再按原执行器续接。若语义执行器也不可用，报告阻断并保留可续接状态。核对普通提交、补答、重开自动恢复和模型通道故障，避免通用规划入口的旧默认流程被用来生成。Pi 回退使用独立开关，保留现有 `OPENCUT_AD_SEMANTIC_NEW_TASKS` 的含义。[现有开关](../../../apps/web/src/app/api/ad-runtime/semantic/route.ts#L28) · [通用规划入口](../../../apps/web/src/app/api/ad-runtime/turn/route.ts#L39) · [旧自动恢复入口](../../../apps/web/src/components/editor/ad-workbench/index.tsx#L3076)

## 4. 需在原型阶段验证的技术问题

| 问题 | 现有证据和收敛方式 |
| --- | --- |
| 固定 SDK 版本与打包 | 先以 OpenFilm 的 SDK 1.1.0 作为可比较基准。原型使用 Node ≥22.19.0，验证 OpenCut Next/Bun 打包、运行、取消与释放。记录锁文件、实测版本和公开接口。SDK 升级另经同一套兼容测试。[1.1.0 依赖要求](https://github.com/earendil-works/pi/blob/abe508e1b89912adde45528136c3221eb69acdd7/packages/coding-agent/package.json) |
| 模型输入、工具结果和取消 | OpenCut 现有入口分别使用 DeepSeek 兼容 API 与 Codex CLI 的结构化单轮输出。SDK 走 `ModelRuntime` 的消息及工具事件协议，CLI JSON 不能直接当作 SDK 流。先用可发工具调用的固定流验证，再分别实测真实 DeepSeek 与 Codex CLI 的文本、多轮工具回执、结构化输出、N4 图片输入、流式失败和取消。对 Codex 可验证受控的 SDK provider 适配，保留现有独立意图与当前 V3.2 文案直剪入口。通道未通过时记录未通过项，由当前文案直剪执行器承接可运行的请求，禁止静默更换模型。[现有模型通道](../../../apps/web/src/lib/ad-runtime/model-server.ts#L57) · [SDK 自定义流契约](https://github.com/earendil-works/pi/blob/abe508e1b89912adde45528136c3221eb69acdd7/packages/coding-agent/src/core/extensions/types.ts#L1902-L1926) |
| 同项目多任务与旧数据 | 当前侧栏发送和恢复共用控制器，采用稿还可按项目加对话读取。新增按制作任务区分的采用稿、待答、版本、取消信号和回执。旧稿只有归属唯一或用户明确选定时复用。对同项目两个任务使用不同文案的场景必须有回归。[发送入口](../../../apps/web/src/components/editor/ad-workbench/chat-sidebar.tsx#L794) · [旧采用稿键](../../../apps/web/src/components/editor/ad-workbench/semantic-ledger.ts#L178) |
| 中断和授权 | 稳定操作 ID、阶段锁和执行凭证必须在 OpenCut 自己的信任边界内核对。当前语义写入保守地锁到项目资源。允许跨任务并行前先验证同资源竞争和陈旧修订。SDK 事件可显示进度，业务完成要读回写入和发布回执。[宿主执行](../../../apps/web/src/lib/ad-runtime/host.ts#L178) · [语义写入资源选择](../../../rust/ad-script/tool-registry.ts#L247) |
| 运行预算与停机 | 普通对话沿用实际配置的模型轮数、调用量、并行、耗时与开销限制。迁移保留 N4 的段级轮次和抽帧预算，记录整任务及阶段预算。固定 SDK 提供方请求和宿主执行两道计数，自动重试计入预算。验证超额后稳定退出并从检查点续接。[对话循环限制](../../../rust/ad-script/turn-loop.ts#L117) · [N4 段内预算](../../../rust/ad-script/semantic-selection.mjs#L209) |
| 真实性与耗时 | 当前整稿实拍已有回执重放结果。换 SDK 后要记录工具轮次、各阶段耗时与真实根因，然后核对从新请求到视频版本的实际质量。缺片、硬性时长、原片重复和无配音连续覆盖仍按现行工程规则处理。[现有实拍证据](../checklist.md#第四批实际执行) |

原型允许先接通一个经验证的模型通道。默认启用 Pi 前，仍须满足本次验收覆盖及当前所承诺的模型能力。任何降级和上线范围变更都要作为显式产品决定记录。
