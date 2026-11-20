# V0.2 工具、运行与模型评测

Chrome 使用独立用户数据目录；宿主与模型的合成用例未写入日常工程。模型适配器通过 Codex CLI 0.147.0 的结构化输出调用候选模型 gpt-5.6-sol。工作台的真实模型问答、故障注入与首发样本各有独立记录。

| 检查 | 执行与证据 |
| --- | --- |
| C18.1 | 本地工作台 GET 读取实际声明，检查名称、版本、权限、输入输出 Schema、宿主、资源范围、锁、修订、确认、取消与作业字段。开放项目、商品、分镜及实际时间线的五个读取工具。模型经同一路由请求了 `project_get_context`，导出、作业和编辑写入由各自入口及宿主处理。 [工具声明](evidence/runtime/registry.json) · [实际调用](evidence/runtime/chat-events.json) |
| C18.2–C18.4 | 两种入口各自注入缺字段、错误类型、外项目、外稿 ID。确认与具体项目、运行、稿 ID 和修订不匹配时无写入。以后用真实用户来源生成有效令牌，两次并发重交均返回首次效果，改参数遇到冲突。查询四种业务结果与执行状态分别断言。丢回执时为 unknown，业务结果为空。正常按钮和聊天的原生剪辑生成另外用 G 验证。 [真实浏览器宿主试验](evidence/runtime/host.json) · [实际编辑器](editor-verification.md) |
| C18.5、C19.6 | 宿主试验注入已写入但未回执，跨页面重新加载后按同一操作 ID 获取原效果，写入次数为 1、B 零写入。真实工程、队列和稿件的联合测试见 C26.6。 [宿主记录](evidence/runtime/host.json) · [项目队列](conversation-verification.md) |
| C19.1 | 真实模型在项目名查询发起工具调用并返回实际项目名称；未知规格、歧义镜头、无目标临时规格分别触发 need_input。测试工具结果关联原 callId。宿主调度通过后来返回的 final 结束。 [实际聊天](evidence/runtime/chat-events.json) · [样本清单](../../script/ad-runtime/intent-cases.json) |
| C19.2–C19.4 | `bun test rust/ad-script/turn-loop.test.ts` 测试流交错、半截/无效参数、修复、各种预算及停止。流断时只有 c1 参数完整，c2 未进入宿主；单并发在第一项结果保存后停止，第二项未发起，第一项回执仍在运行记录。费用运行前按配置为每轮预留固定费用额度，开发测试按单位数执行，首发模型费率及额度需上线配置。真实界面另在首次工具回执持久化后截住下一轮，点击停止，记录原 callId 的既有结果、已停止终态和零新调用。 [停止记录](evidence/runtime/chat-stop.json) |
| C19.5 | 在正常工作台发送查询，取得模型开始/完成、工具开始/结束和终态事件。重复投递同一个 seq，模拟恢复上线后画面未重复。刷新后读取原 projectId 与 runId 下相同顺序的七条可见记录。单独宿主试验也核对跨项目及从 seq=1 补发。 [界面回放](evidence/runtime/chat-events.json) |
| C21.1 | PRD 和已确认规则给出预期，13 条合成测试输入带逐例预期和来源。最后一次相关复测起草 4/4、调整 3/3、兜底 6/6，应追问 3/3，误追问 0。冷启动、第一次评测和改动后复测的输入来自同一清单。 |
| C21.2 | 五次有效宿主读取中位 2.9ms、P95 20.5ms，丢失有效结构的故障恢复 1/1，误跑工具 0，工程未发生写入。先前首测中出现导出指引多查项目和时间线，以及未绑定 SKU 被当作整稿改写，修正规则后保留三条原始样本于 first-pass。错项目写入、无授权写入和重复副作用分别为 0；写入判据来自宿主拒绝、真实场景双入口和 A/B 恢复试验。 [统计](evidence/runtime/scores.json) · [原始导出用例](evidence/runtime/first-pass/export-guide.json) |

用 `node script/ad-runtime/host-acceptance.mjs` 检查浏览器持久化，用 `node script/ad-runtime/chat-events.mjs` 跑实际聊天入口。用 `node script/ad-runtime/evaluate.mjs` 跑全套模型样本，运行前可在命令后指定需要复测的样本 ID，`node script/ad-runtime/score.mjs` 读取实测证据汇总。
