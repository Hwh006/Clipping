# 对话、条件、服务配置与恢复验收

验证环境为隔离的 Chromium 配置与 localhost:3111 验收工程。浏览器对话采用本地规则与固定商品目录。写入的是 Chrome IndexedDB。服务配置测试使用临时配置目录，故障、供应商和视觉回包由测试注入。

| 对应验收 | 执行入口与实测结果 | 结论 |
| --- | --- | --- |
| G02 | [浏览器数据兼容回归](../../../script/ad-generation-readiness-smoke.mjs)的 v31-compat。从空 Chrome 配置创建工程、旧工作稿和当前 V1，再读当前格式两次。每次可打开同一张 V1，2 镜草稿与工程场景逐字段一致。另按旧字段导入独立会话 v1 与工作稿 v1 的 IndexedDB 副本，仅有旧消息、已有初剪和原生工程。迁移后分镜仍打开到 2 镜，聊天工程绑定、草稿修订 3 及场景 40059074-45ed-4321-b7d8-84d1ec198203 两次重开逐字段一致，历史 Vx 卡始终 0。副本按旧结构构造；实际旧素材库两次迁移的 28 资产、421 短片、165 解析记录与索引指纹见[旧库结果](n1/migration.json)，空库到成片见[T24 实录](T24/README.md)。 | 会话、工作稿、场景、版本卡的现格式和旧格式均完成两次重开；素材指纹由 N1 结果交叉核对。 |
| AC05、AC06、AC10、AC46 | [对话回归](../../../rust/ad-script/conversation.test.ts)及[实际聊天输入框](../../../script/ad-conversation-acceptance.mjs)的 `v31-tasks`。首任务提交带「文案是」的三行稿，另一条新建请求不带文案标记。新工程计数增加 1。刷新后选择首任务，只发「使用演示」，采用稿为「黑色手柄剪开整鸡\n冲洗即可\n挂回原位」。另一任务保存「仔细看手柄\n洗完挂起来」且仍等待规格。 | 已达到所列层级。 |
| AC11、AC37、AC38、AC63、AC64 | [条件测试](../../../rust/ad-script/conditions.test.ts)与同一浏览器脚本。三镜中只改 1、3 镜，2 镜对象不变。再改全片默认值，只有 2 镜继承。确定性测试追加「看清刀刃」后保留原「可看清动作」。对比时既有黑柄款保留，选 B 后三镜均转白柄。浏览器保存的三个 ID 自始至终一致。 | 已达到所列层级。 |
| AC07、AC08 | [正文边界和目录歧义](../../../script/ad-conversation-acceptance.mjs)的 v31-boundaries。请求内未点名商品，正文提到验收夹子，实际候选为 shears、tongs。选验收剪刀、黑柄款后采用稿完整保留「验收夹子也能帮忙」。另一工程已定白柄、使用演示，输入模糊单行「要拍清手柄」只待 copy，回复「全部采用」后按原行保存。 | 已达到模拟加浏览器层级。 |
| AC09 | 独立广告工程 f4972061-e0f2-4418-9ca5-d2c34c431d11 正等待规格。在聊天中新建第三条广告，工程 ca303231-3409-48e6-8dd3-8b54886ed6e4 保存自己的文案与待答。选回独立广告，回复「白柄款」，实际分镜保存 white 与原两行稿，回执工程仍为 f4972061-e0f2-4418-9ca5-d2c34c431d11。 | 已达到浏览器层级。 |
| AC65 | 清除全片默认规格后，三个镜头失去有效值，生成入口与确认写入均读取同一等待判定，返回「第 1、2、3 镜的规格待补充」。普通「白色」回复只填回原范围并解除等待；查询时间线未被当作补答。见条件测试。 | 已达到确定性层级。 |
| AC21 | [互斥判定](../../../rust/ad-script/tag-conflict.ts)覆盖颜色与显式否定。浏览器给第 1 镜黑柄字幕追加白柄标签，回复指向「第 1 镜」及「规格/白色手柄」，保存冲突原因并清除本镜旧区间。 | 修正为黑柄后，只有 1 次镜头请求，镜头 ID 为 1c9bf7a3-d239-4dc4-bef4-2b8e0fa61f1b，另外两镜保存对象完全一致。已达到浏览器层级。 |
| AC22 | [分镜弹窗截图](T15-tag-conflict.png)。将已有黑色手柄标签的字幕改为白色手柄并保存，镜头 7c06383e-eb54-4f5e-a05f-ea1844d66a61 显示异常标签，零次查片。修正字幕后草稿修订从 4 到 5，仅该镜发一次请求，第二镜保存对象一致。 | 已达到浏览器层级。 |
| AC24 | [时长与条件测试](../../../rust/ad-script/conditions.test.ts)中 5.5 秒触发 5 秒硬上限，5 秒可以通过。原片 2–6 秒裁为 3–5 秒需明确镜号、时码、省略阶段；拒绝否定授权与越界。[取帧复核](../../../script/ad-library/verified-selection.test.mjs)使用注入帧与模型分别验证拒绝及采用、区间边界与六个采样点。 | [原生轨道验收](T16-duration.json)中总长 6.25 秒超过 5.25 秒硬上限，确认前写入数为零；原片 1–4 秒经复核保留 2–4 秒，记录省略准备阶段，下一镜从 2 秒接续，总长 5.25 秒。已达到模拟加浏览器层级。 |
| AC50 | [原生工程故障注入](../../../script/ad-editor-native-checks.mjs)的 recover-written 在项目场景已保存、版本事务开始时中止浏览器 IDB 写入。完整重新打开编辑器后，原操作 timeline_generate/3f450ad5-3842-4862-bd0f-b1ab17e26ef6 对应的场景 37f4066a-ca38-4169-a35c-cf3fe391181c 保持一份，草稿修订 1 → 3，V1 卡片只有一张。recover-fresh、recover-reserved 分别在保留目标场景前、原生写入前中止，重开后各执行一次；recover-stale 故意更改已写场景，重开返回 conflict，并保留后来编辑。 | 四个场景均通过。AC50 已达到模拟加浏览器层级。 |
| AC47、AC48 | [真实工作台断点](../../../script/ad-conversation-acceptance.mjs)的 v31-draft-resume 与 v31-draft-stop。给三行稿，一镜查片已完成时拦住另外两镜并刷新。自动恢复的原镜 cdc0b67b-e7dd-4aa6-98b0-c0c214c2c191 没有重查，另外两镜各查一次并完成原任务 72b80328-8658-4a23-862d-a20ee78af21d。另一会话实际点击「停止回复」，刷新直到出现恢复按钮仍有零次新增镜头请求；明确点击后另两镜各查一次，任务 2e41f3d2-ce81-4e76-a321-f6a996e4b7b9 成功。 | 均达到模拟加浏览器层级。 |
| T04、T16、T18、T20、T21 交叉回归 | [真实工作台条件分支回归](../../../script/ad-runtime/condition-fork.mjs)先发布标准款、10 秒上限的 V1。比较白柄款保留 V1 的原生回执，采用后改为未发布稿，父版本为 1，工程轨道不变。改上限为 20 秒后请求恢复 V1，V2 的商品、规格、条件、硬上限恢复到 V1。再从 V1 派生稿，最新版本已是 V2，裁切原片到 2–4 秒后父号仍为 1，旧卡原片起点仍为 1 秒。最后把硬上限改成 18 秒，阻断整版恢复的第一次预留写入，刷新后原操作 timeline_restore/4430b3ab-1062-408c-8d6e-d4208999991d 完成 V3，仍是原任务、父版本 1、标准款、10 秒上限和原区间；三次发布只有三张卡。 | 持久化快照、原生场景及模拟故障经浏览器验证。 |
| G07 | 输入已失效的 recover-stale 留住外部编辑并返回 conflict。待确认的制作任务刷新后没有分镜和时间线写入。v31-capacity 中，模拟原生选段工具向第 2、3 镜返回视觉模型容量耗尽，聊天列出两个镜号及原因，一镜回包保存在原检查点。重开后两镜分别显示原因及重试按钮，零次新选段，工程场景保持原样。v31-draft-resume、recover-written 验证仍有效的授权可继续、未知写入沿原操作核实。容量场景任务为 f4fb5610-50e2-42d4-a66a-7452857e6b9a。 | 四种状态与有效检查点已在模拟加浏览器覆盖。 |
| AC51 | 在已发布 V1 的工程发「恢复到上次叫停的调整之前」，确认本任务没有叫停的工程操作，回复给出当前修订 3。前后完整场景与草稿对象相同。见 recover-adjust-stop 的前置断言。 | 已达到浏览器层级。 |
| AC49、AC67 | [真实工程停止与恢复](../../../script/ad-runtime/native-recovery.mjs)。V1 修订 3，第一镜速率 1。写入前触发停止，重新打开后请求恢复，仍是修订 3、一版、速率 1，零次属性调整，原消息为已停止。另在轨道已存、草稿回写失败的瞬间停止，重新打开后核实速率 2、同一 V1、修订 4，再要求恢复转回速率 1。原操作分别为 timeline_adjust/9565f611-9c5e-42bd-bad9-1174ad212ee5、timeline_adjust/80eb1f0e-f563-49fa-85ab-5c79dff47284。 | 均达到模拟加浏览器层级。 |
| T21 原生读回 | 同一脚本在调整写入前/后、整版恢复写入前/后分别中断，再进入工程。两次属性调整均只产生单条调整记录、速率 2，V1 保留。两次整版恢复均复用各自原 timeline_restore 操作、V1 历史快照，发布一张 V2，草稿修订 3 → 5。 | 四个场景通过。 |
| T21 工程回滚再次中断 | recover-restore-partial-stop 将部分已写的整版恢复操作回滚到原工程场景，两个历史版本仍可查。recover-restore-rollback 在移除恢复出的新场景之后、工作稿退回之前再次令写入失败。重开后依原 timeline_rollback 标记补完工作稿，返回原场景，保留 2 个版本且场景总数复原。 | 两次真实编辑器故障注入均通过。 |
| T02 持久化 | [恢复测试](../../../script/ad-runtime/checkpoint-acceptance.mjs)迁移真实 Chrome IndexedDB v2 → v4。并发保存两镜并刷新，A 读回 shot1、shot2 和原稿，B 读回自己的空进度；旧事件保留。模拟宿主在原操作无回执状态下重开，调整 adj、恢复 restore1 各执行一次，手动停止的 hold 执行零次。操作状态分别为 completed、completed、unknown，暂停查询指向 hold。 | 已验证浏览器持久化及宿主原身份路由。模拟回调与单独的原生工程故障注入分别检查。 |
| AC52、AC53、AC68 | [服务配置回归](../../../script/ad-runtime/ai-settings.test.mjs)的两项测试通过。更新密钥、重启 Node 进程后，原操作签发的新票据取回旧凭据；新操作读取新配置。无效凭据保留原配置，对外状态使用脱敏信息。 | 通过模拟的跨进程恢复；[设置页验收](T06-settings.json)记录缺凭据时打开设置、验证失败取消后保留原服务；AC54、AC68 的浏览器结果可与配置测试交叉核对。真实模型另行登记。 |

复现命令在 Classic 根目录运行。

```sh
bun test rust/ad-script/conditions.test.ts rust/ad-script/conversation.test.ts rust/ad-script/runtime-labels.test.ts rust/ad-script/turn-loop.test.ts
node --test script/ad-runtime/ai-settings.test.mjs script/ad-library/verified-selection.test.mjs
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-runtime/checkpoint-acceptance.mjs
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-conversation-acceptance.mjs v31-boundaries
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-conversation-acceptance.mjs v31-capacity
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-conversation-acceptance.mjs v31-dialog
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-conversation-acceptance.mjs v31-tasks
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-conversation-acceptance.mjs v31-draft-resume
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-conversation-acceptance.mjs v31-draft-stop
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-generation-readiness-smoke.mjs v31-condition-fork
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-generation-readiness-smoke.mjs v31-compat
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-generation-readiness-smoke.mjs recover-written recover-fresh recover-reserved recover-stale
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-generation-readiness-smoke.mjs recover-adjust-before recover-adjust-after recover-restore-before recover-restore-after recover-adjust-stop recover-adjust-partial-stop recover-restore-partial-stop recover-restore-rollback
```
