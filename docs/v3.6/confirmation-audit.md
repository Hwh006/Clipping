# OpenCut V3.6 未决事项核对记录

核对日期：2026-12-06。范围为 PRD 第 6 节所列的产品决定、意图与槽位来源、现有工具及恢复代码。结论来自本轮用户答复、已读取文档与静态源码；没有运行 V3.6，也没有进行真实模型或导出验收。

## 1. 本轮已确认的产品决定

| 问题 | 用户决定 | PRD 承接 |
| --- | --- | --- |
| 项目记忆管理方式 | V3.6 仅通过聊天查看、修改和删除项目记忆，不增加独立管理界面。 | 第 3.5、6.1 节；删除使要求不再生效并保留历史。 |
| V3.6 槽位依据 | 以 V3.2/V3.3 明确列出的槽位为准。 | 第 3.5 节；不把 V0.2 中未被 V3.2/V3.3 明确确认的其他字段加入本版槽位。 |
| Agent 运行记录 | V3.6 仅在聊天中按项目和任务展示运行记录，不增加独立 Agent 面板。 | 第 3.6、6.1 节；聊天内可显示项目、任务、状态、结果和待答。 |

## 2. 意图与槽位来源

- [OpenCut V3.2 意图体系](https://chatgpt.com/space/page_11e7a41d82c08191b086c2a10f843eb2)：本轮读取了该页面的四类九项意图及描述。视频生成的已确认槽位包括采用文案、目标项目、商品规格和素材限制，具体意图有各自的对象和判断条件。
- [V3.3 PRD](../v3.3/prd.md)：第 1 节将上述 V3.2 页面列为已通过的四类九项意图依据；第 3.1、3.4 节进一步明确任务、稿件及修订、商品与 SKU、素材范围、筛选条件及各意图承接。第 3.1 节明确独立文案任务可以在未指定项目时先在会话中完成，后续制作再绑定目标项目。
- [V0.2 意图体系 Spec](https://chatgpt.com/space/page_910641ec30e081919fb229f689b9505d)：包含当时的项目、商品、SKU、画面侧重、广告主旨或主推卖点、可选时长等详细表，且规定当时的新项目名称、分镜和导出等处理。它是历史来源，不与 V3.2/V3.3 的后续规则自动等同；本轮用户已选定后者作为本版槽位依据，不能把历史表的所有字段或必填规则直接加入 V3.6。
- 已核对版本差异：V3.2 页面关于未指定项目名称的做法，与 V3.3 PRD 第 3.1.2 节的默认名称规则不同；本版沿用 V3.3 规则。V3.3 的导出指引也与本轮用户要求的主 Agent 承接导出不同；V3.6 以本轮已确认要求为目标，需要调整接线。

用户提供的时长、画面等要求仍按用户原话和具体适用范围作为任务信息或约束处理；这不意味着将其擅自新增为必须收集的槽位。上述四项是 V3.2 页面明确称作视频生成已确认槽位的内容，并非要求所有意图无条件收齐四项。

## 3. 现有能力与 V3.6 接入差距

| 能力 | 本轮静态核对的现状 | V3.6 需要处理 |
| --- | --- | --- |
| 项目与稿件信息 | [`context_get`、`project_locate`、`manuscript_get`、`manuscript_record`](../../apps/web/src/lib/ad-runtime/pi/project-tools.ts)已声明；稿件登记在[工程 Agent](../../apps/web/src/components/editor/ad-workbench/project-agent.ts)核对用户原文与来源。 | 复用实际记录并核对两类 Agent 的项目/任务范围和读写权限。 |
| 商品、规格与素材 | [`production-tools.ts`](../../apps/web/src/lib/ad-runtime/pi/production-tools.ts)有 `product_list`、`product_lookup`；[制作上下文](../../apps/web/src/components/editor/ad-workbench/production-context.ts)按 SKU 关联素材；工程 Agent 声明 `asset_list`、`asset_get`。 | 对照主 Agent 的信息登记和剪辑 Agent 的自主读取接入，按实际工具 Schema 与来源校验，不新造业务槽位。 |
| 创建、修改和删除项目；素材删除 | [`task_handoff`](../../apps/web/src/lib/ad-runtime/pi/project-tools.ts)包含 `create_project` 等业务动作；[资源承接](../../apps/web/src/components/editor/ad-workbench/resource-intent.ts)处理项目更名、删除和素材删除。 | 复用现有业务承接和确认规则，核对主 Agent 模型可见入口及跨项目回执。 |
| 素材上传 | [素材面板](../../apps/web/src/components/editor/panels/assets/views/assets.tsx)已有文件选择与上传 API；本次查看的工程 Agent 工具声明中未见上传工具。 | 设计用户文件如何交给主 Agent 可用的上传能力，保留已有素材分类和上传结果回执；静态检索不能证明全部可能入口不存在。 |
| 导出 | [`export_start` 注册](../../rust/ad-script/tool-registry.ts)限定 `entries: ["button"]`；[现有工作台](../../apps/web/src/components/editor/ad-workbench/index.tsx)对聊天导出诉求提供预检与按钮操作指引。 | 用户已确认由主 Agent 承接导出，需新增或调整模型可调用入口，沿用确认快照、权限、渲染及实际产物回执；不能把当前按钮注册视为已支持 Agent 导出。 |
| 任务交接 | `task_handoff` 已覆盖新制作、换稿、续接、待答、文案和部分业务能力，工程 Agent 将其交给工作台承接；它不是已验证的通用 Worker 调度器。 | 保持原业务语义，设计 Worker 派发、结果、问题和运行时消息的协调适配，确定复用还是新增模型可见工具。 |
| Session 与恢复 | [Pi Session](../../apps/web/src/lib/ad-runtime/pi/session.ts)使用 `SessionManager.inMemory()`；[恢复层](../../apps/web/src/components/editor/ad-workbench/pi-recovery.ts)与[执行轮次](../../rust/ad-script/pi-recovery.ts)持久化项目/制作范围的轮次，区分 active、paused、finished 并拒绝过期身份。 | 复用可用的轮次保护与业务记录；增加多 Agent 消息和身份关联。原 Session 的持久恢复未证实，不能声称刷新后会自动恢复。 |

## 4. 技术基线及尚需验证

[协调与恢复设计基线](coordination-design.md)及 PRD 第 6.3 节细化了工作项与任务分离、兼容既有 `task_handoff`、优先续原 Agent、原 Session 无法恢复时以新 Session 接手原任务、旧回执保护及关闭后续接等目标方案。这些是目标方案和技术设计方向，不代表代码已经完成。

以下仍需在 Spec 和实现阶段落实与验证：具体数据字段及状态映射、主子 Agent 工具白名单、消息持久化与投递、工具取消能力、跨聊天恢复、上传与导出权限接线、并发和超时设置，以及真实项目素材下的端到端验收。不能在未开发或未测试时将其标记为已经实现。
