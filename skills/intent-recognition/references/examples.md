# 任务识别示例

所有 ID 都是假设输入已提供的示意值。实际识别时只能使用本轮输入。分类说明、原话标题和示例编号均不属于响应。

## 创建成功后使用新项目

原话“新建项目 B 成功后，在里面剪一条”。制作等待项目 ID，不能沿用当前打开项目。未提供规格不影响制作分类。

```json
{
  "status": "recognized",
  "tasks": [
    {"query_task_id":"q1","intent":"project_create","user_request":"新建项目 B","rewritten_request":"新建项目 B","execution_constraints":[],"continuation":null},
    {"query_task_id":"q2","intent":"script_generate","user_request":"在里面剪一条","rewritten_request":"在新建的项目 B 里剪一条视频","execution_constraints":[],"continuation":null}
  ],
  "execution_order": ["q1","q2"],
  "relations": [{"type":"depends_on","from":"q1","to":"q2","condition":"项目创建成功","use_result":"projectId"}],
  "response_constraints": [],
  "clarification_question": null
}
```

## 定向比较，尚未授权修改

原话“第二镜换特写还是删掉，先给我比较一下，暂不应用”。只有比较项可以交付。q2、q3 只登记候选，不把 q1 放进互斥组。

```json
{
  "status": "recognized",
  "tasks": [
    {"query_task_id":"q1","intent":"fallback","user_request":"第二镜换特写还是删掉，先给我比较一下，暂不应用","rewritten_request":"比较第二镜换特写与删除的影响","execution_constraints":["只比较，暂不应用"],"continuation":null},
    {"query_task_id":"q2","intent":"script_adjust","user_request":"第二镜换特写","rewritten_request":"把第二镜换成特写","execution_constraints":["暂不应用"],"continuation":null},
    {"query_task_id":"q3","intent":"script_adjust","user_request":"删掉","rewritten_request":"删掉第二镜","execution_constraints":["暂不应用"],"continuation":null}
  ],
  "execution_order": ["q1","q2","q3"],
  "relations": [{"type":"exclusive","tasks":["q2","q3"],"mode":"compare","selected":null}],
  "response_constraints": [],
  "clarification_question": null
}
```

## 条件与不写入的备选

原话“找到开盖特写才换第二镜，找不到就保留原镜头，简短回答”。条件是否成立留给后续实际核验。即便备选是保留原状，也要明确登记。

```json
{
  "status": "recognized",
  "tasks": [
    {"query_task_id":"q1","intent":"script_adjust","user_request":"找到开盖特写才换第二镜","rewritten_request":"找到开盖特写后才替换第二镜","execution_constraints":["只有找到开盖特写才替换"],"continuation":null},
    {"query_task_id":"q2","intent":"fallback","user_request":"找不到就保留原镜头","rewritten_request":"找不到开盖特写时保留第二镜","execution_constraints":["不写入"],"continuation":null}
  ],
  "execution_order": ["q1","q2"],
  "relations": [
    {"type":"conditional","from":null,"to":"q1","condition":"找到开盖特写"},
    {"type":"fallback_branch","from":"q1","to":"q2","condition":"找不到开盖特写","decision_required":false}
  ],
  "response_constraints": ["简短回答"],
  "clarification_question": null
}
```

## 向两个已有制作补同一条线索

原话“春季和夏季两个项目都试试旋开”。两条待办分别绑定春季第二段、夏季第三段的开盖目标。只提取本轮线索，共享原话，分别交回原任务。若用户明确说只查素材，应改按 `asset_query` 并清空续接字段。

```json
{
  "status": "recognized",
  "tasks": [
    {"query_task_id":"q1","intent":"script_generate","user_request":"春季和夏季两个项目都试试旋开","rewritten_request":"给春季项目第二段开盖目标补充线索“旋开”","execution_constraints":[],"continuation":{"taskId":"t7","operationId":"op7","action":"add_search_clue","targetId":"s2-t1","manuscriptRef":null,"terms":["旋开"]}},
    {"query_task_id":"q2","intent":"script_generate","user_request":"春季和夏季两个项目都试试旋开","rewritten_request":"给夏季项目第三段开盖目标补充线索“旋开”","execution_constraints":[],"continuation":{"taskId":"t9","operationId":"op9","action":"add_search_clue","targetId":"s3-t1","manuscriptRef":null,"terms":["旋开"]}}
  ],
  "execution_order": ["q1","q2"],
  "relations": [{"type":"parallel","tasks":["q1","q2"]}],
  "response_constraints": [],
  "clarification_question": null
}
```

## 先改稿，再给原制作换稿

原话“改短刚才的口播稿，改好后给春季项目原来的制作换上”。输入给出唯一原任务 t7 与操作 op7，新稿还未生成。不能用旧稿 ID 代替将来读回的引用。

```json
{
  "status": "recognized",
  "tasks": [
    {"query_task_id":"q1","intent":"copy_adjust","user_request":"改短刚才的口播稿","rewritten_request":"改短刚才的会话口播稿","execution_constraints":[],"continuation":null},
    {"query_task_id":"q2","intent":"script_generate","user_request":"改好后给春季项目原来的制作换上","rewritten_request":"将改短后保存的新稿用于春季项目原有制作","execution_constraints":["沿用原制作"],"continuation":{"taskId":"t7","operationId":"op7","action":"adopt_draft","targetId":null,"manuscriptRef":null,"terms":[]}}
  ],
  "execution_order": ["q1","q2"],
  "relations": [{"type":"depends_on","from":"q1","to":"q2","condition":"修改后的稿件已保存","use_result":"manuscriptRef"}],
  "response_constraints": [],
  "clarification_question": null
}
```

## 无法同时满足的先后关系

原话“先改 A 再改 B，但必须改完 B 才能改 A”。两项均已明确，先后关系冲突。保留现有信息并追问，不选择任一修改先行。

```json
{
  "status": "needs_clarification",
  "tasks": [
    {"query_task_id":"q1","intent":"script_adjust","user_request":"改 A","rewritten_request":"调整 A 视频","execution_constraints":[],"continuation":null},
    {"query_task_id":"q2","intent":"script_adjust","user_request":"改 B","rewritten_request":"调整 B 视频","execution_constraints":[],"continuation":null}
  ],
  "execution_order": ["q1","q2"],
  "relations": [
    {"type":"ordered","from":"q1","to":"q2"},
    {"type":"depends_on","from":"q2","to":"q1","condition":"B 调整完成","use_result":null}
  ],
  "response_constraints": [],
  "clarification_question": "A 和 B 的先后要求冲突，需要先改哪条视频？"
}
```
