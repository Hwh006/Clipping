# 工作台意图输出规范

本规范只约束选读结束后交付的意图识别结果。结果是一个符合本轮 Schema 的 JSON 对象。每层都要提供该类型声明的全部字段，不添加 `intents`、工具参数、`projectId`、置信度、分析过程、执行结果或 Markdown 包裹。可空值使用 JSON 的 `null`，空列表使用 `[]`。长度按 UTF-16 代码单元计算。

## 顶层恰好六项

| 字段 | 要求 |
| --- | --- |
| `status` | `recognized` 至少有一项任务。`needs_clarification` 保留可确定的任务和关系，完全不确定时任务、顺序、关系可为空数组 |
| `tasks` | 按原话逐项输出下述任务结构。多条视频分别保留，不按意图名合并 |
| `execution_order` | 包含所有本轮任务 ID 各一次，包括条件任务和待选择候选。遵循显式关系，其余按原话顺序 |
| `relations` | 只含已确认的关系对象，成员只引用本轮任务 ID。有向关系不能自指，无关系时填 `[]` |
| `response_constraints` | 字符串数组，仅保留回复形式要求，如“简短回答”。无要求填 `[]` |
| `clarification_question` | `recognized` 时为 `null`。`needs_clarification` 时为一个具体的非空问题，最长 300 |

## 每项任务恰好六项

1. `query_task_id` 使用本轮唯一的 `q1`、`q2` 等短 ID。仅字母、数字、下划线、连字符，以字母或数字开头，最多 80。禁止原型属性名。
2. `intent` 限十类合法枚举。
3. `user_request` 逐字引用 `original_query` 中非空、连续的原话片段，尽量含项目和动作。不能拼接不相邻文字、用改写替代原话或从稿件内部抽出业务命令。
4. `rewritten_request` 用非空文字写清本项及共享条件，最多 22,000。保留适用的文案、范围和否定，不填其他任务的目标。
5. `execution_constraints` 是本项执行限制的字符串数组，如“仅预览”“保留配音”“确认后才应用”。无约束填 `[]`。
6. `continuation` 仅在 `script_generate` 续接已核实制作时可非空，其余填 `null`。对象必须有 `taskId, operationId, action, targetId, manuscriptRef, terms`。前两项为真实 ID，后两个引用可空，ID 最长 256。`action` 只用 `resume/add_search_clue/adopt_draft`，`terms` 为字符串数组，每项最多 100。

## 关系与交付前核对

每条关系必须有 `type`。`ordered` 附 `from,to`，`depends_on` 附 `from,to,condition,use_result`，`parallel` 附 `tasks`，`conditional` 附 `from,to,condition`，`fallback_branch` 附 `from,to,condition,decision_required`，`exclusive` 附 `tasks,selected,mode`。只填对应关系声明的字段，允许为空的字段也不可省略。约束条目、条件、非空产物字段均为非空字符串，每项最多 2,000。

原文确实难以区分意图、原任务归属不清或执行要求矛盾时提问。缺执行参数、尚待核实条件、仅比较未选定方案均不自动触发意图澄清。输出前核对引用均存在、任务无遗漏、候选未被擅自选中、限制未从某项移到整轮。
