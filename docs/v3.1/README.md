# OpenCut Classic V3.1 主文档

V3.1 的五份主文档按「需求 → 行为规格 → 实施方案 → 开发任务 → 验收证据」组织。当前基线为 PRD 评审稿 7 和 Agent Spec 评审稿 8。V3.1 已在 Classic 和 OpenFilm-Ads 接入工作台，两条实拍原片已完成本地剪辑和导出。指定实拍的真实模型对照使用 Codex，测试结果和目前仍未通过的条目见[验收结果](./checklist.md#结果登记)。两仓代码、回归和逐项证据见[实施记录](./evidence/implementation.md)。

| 顺序 | 文档 | 查阅时能确认什么 |
| --- | --- | --- |
| 1 | [PRD · 产品需求](./prd.md) | 用户在 V3.1 能完成哪些操作、本期边界和业务验收目标。按 PR01–PR08 查阅。 |
| 2 | [Spec · Agent 行为规格](./spec.md) | N1 Workflow、N2–N4 Skill 如何交接，以及对话、工具、状态与版本如何处理。含 F01–F11、N01–N05 和 83 项业务验收。编号沿用 AC01–AC84，AC79 已移除。 |
| 3 | [Plan · 开发方案](./plan.md) | 当前两仓实现能复用什么、接入缺口在哪、跨模块如何实施。按 A–E 阶段查阅。 |
| 4 | [Task · 开发任务](./task.md) | 24 项任务各自要改哪里、先依赖什么、怎样验证和留证。按 T01–T24 查阅。 |
| 5 | [Checklist · 验收清单](./checklist.md) | 每项验收的前置条件、操作、观察点及证据要求。按 AC 编号执行并登记实际结果。 |

## 常用入口

- 评审需求与 Agent 行为时，先看 [PRD 功能需求](./prd.md#pr01)，再对照 [N1–N4 阶段交接](./spec.md#skills-workflow)与 [Spec 验收场景](./spec.md#acceptance)。
- 安排开发时，先看 [Plan 开发路线](./plan.md)，再按 [Task T01](./task.md#t01)及后续任务的依赖推进。顶栏任务 [T06](./task.md#t06)可独立安排。
- 执行验收时，从 [Checklist 验收矩阵](./checklist.md#acceptance-matrix)定位 AC，再按所列任务回查改动和依赖。模拟、真实模型、人工实拍与端到端结果分别登记。

例如，评审「跨同一原片的相邻逻辑段保留完整动作」时，可依次查阅 [PR03](./prd.md#pr03)、[F04](./spec.md#f04)、[Plan 选段阶段](./plan.md#p-n4)、[T13](./task.md#t13)与 [T14](./task.md#t14)，最后按 [Checklist](./checklist.md#acceptance-matrix)中的 AC16、AC23、AC80 核对跨段、实际时长和结果帧。
