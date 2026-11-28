# OpenCut V3.3 工作台验收

验收对象为 [V3.3 PRD](prd.md)。固定模型回包用于精确复放故障和选择分支，实际宿主写入通过浏览器与 IndexedDB 回读。厨房剪刀整稿使用已配置的 Codex 服务独立验收。

## 可复现的固定输入检查

| 验收范围 | 运行结果 | 核对到的事实 |
| --- | --- | --- |
| AC33-01、02、03 | Pi 模型适配及段内回合共 11 项通过 | 切到第二个目标必须先检索。19 个命中后注入不合法回包，续跑仍可读取原查询。44 个命中后可选择取帧、重查或耗尽预算后恢复。 |
| AC33-02、03、10、13 的 SDK 回合 | 本机固定 HTTP 流式服务 7 项通过 | 实际 Pi SDK 声明当轮工具；失败回执不能开放后续阶段；超时、停止和重试共享预算；中断前已完成的宿主回执可以继续使用。 |
| AC33-01、03、04、07、15 的选段规则 | Node 选段引擎 16 项通过 | 查证绑定当前目标与发布身份，目标级换词回执可复核。源时码、出点参考帧、原片冲突和部分缺片分别校验。提交的素材 ID 有拼写错误时回传所引用实帧对应的有效身份，待重新提交后才采用。 |
| AC33-08、12 的原片读取 | 素材读取器 2 项通过 | 通过同一项目 URL 分块传输大原片，核对每批字节范围、总长和取消信号；源长度改变时拒绝拼接。 |
| AC33-04、14、16 的保存与工具资格 | 编排与旧任务恢复共 9 项通过 | 出点参考帧随版本保存；必需目标缺失时保留已核实画面；1 至 2 倍时长边界包含两端。新任务不提供已注销别名，旧任务复核原操作和检查点。 |
| AC33-05、06、07、13 的输入与状态规则 | 意图识别、分派、稿件范围及制作工作轨共 19 项通过 | 保留用户原话，按真实创建回执绑定依赖项目；不同合法读取顺序可用；用户跳过和改稿受当前范围约束。 |
| AC33-09、15 的调整规则 | 调整意图、Pi 调整绑定、画面与文案编辑共 21 项通过 | 局部改稿保留范围外文字和证据；撤销换片可保留后续改字幕，重叠且不可分离时报告冲突。 |

从仓库根目录执行以下命令。

```sh
bun test --preload ./script/opencut-wasm-test-preload.mjs apps/web/src/lib/ad-runtime/pi/segment.test.ts apps/web/src/lib/ad-runtime/pi/model-provider.test.ts
node --test script/ad-library/semantic-selection.test.mjs
bun test apps/web/src/media/read-media-file.test.ts
node --test apps/web/src/lib/ad-runtime/pi/session.node-test.mjs
bun test rust/ad-script/semantic-cut.test.ts rust/ad-script/pi-recovery.test.ts
bun test rust/ad-script/production-track.test.ts rust/ad-script/intent-recognition.test.ts rust/ad-script/multi-intent-dispatch.test.ts rust/ad-script/manuscript-range.test.ts
bun test rust/ad-script/semantic-copy-edit.test.ts rust/ad-script/semantic-edit-request.test.ts rust/ad-script/semantic-picture-edit.test.ts rust/ad-script/pi-edit.test.ts
```

## Chrome 工作台与真实本地存储

| 用例 | 实际回读结果 | 复现入口 |
| --- | --- | --- |
| AC33-05、06、11 | 12 条工作台请求覆盖粘贴原稿、调整、重新打开、明确采用及按真实创建结果分派。保存稿 V2 引用为 `ee9e5ef7-3d5f-4b45-89f3-bfd8fa884a2b`。制作绑定新项目 `3571b902-9446-4cc4-a592-5ba9c750483b`，独立查询落在原项目 `92c09c72-de45-4095-a8ba-f1448b075389`。模拟创建失败时，三个任务依次记录失败、前置受阻、独立查询成功。另核对项目改名、取消删除及无引用素材删除。 | [意图工作台回放](../../script/evals/v33-intents-workbench.mjs) |
| AC33-09、10、15、16 的调整和旧任务恢复 | 项目 `6486aa2d-a58f-4f60-bc19-ec0f2ab4648d`，初版修订 `29f00243`。从旧制作记录恢复并保存 V1，预览后版号不变，直接换片和改字幕各有写入；撤销第一次换片保留后续字幕。重叠撤销停在冲突；首查及换词复查后仍无候选时保留原轨。实际共 6 个版本，旧确认被拒，丢失回执的写入通过原操作读回。 | [工作台入口](../../script/evals/pi-production-workbench.mjs) · [调整断言](../../script/evals/pi-workbench-adjustment.mjs) |
| AC33-11、16 的素材查询与批量删除 | 项目 `cda6356a-6e79-4ffd-8755-60c95a5b097f` 的只读查询展示可解码的 1.5 秒、3 秒帧，工程写入数为 0。跨项目引用从 1 处变为 2 处时原确认失效，再次确认才清理两处。两份素材被删除，一份解析中的素材跳过；磁盘清理待核验时返回部分完成。 | [素材验收](../../script/evals/v33-resource-workbench.mjs) |
| AC33-07、08、10、13、14 的工作轨与 D4 | 同一双段夹具以不同顺序读取商品与轨道。首次读取空轨得到修订 `empty`，显式传回此值后开始入轨。回执丢失后恢复到两段、单个 V1（`4abdcfbc`）；用户跳过只有部分覆盖的段后，采用稿保留原文，工作轨仅含后段及其字幕并从零开始（`a88b8685`）；单段改稿重查后两段均入轨（`d56a88ed`）。三个版本均从实际本地存储核对。 | [双段制作回放](../../script/evals/v33-production-workbench.mjs) |
| AC33-07、14 的受约束跳段与补片 | 首段同时涉及配音、保留字幕和硬时长，只有用户明确处理三项影响后才能跳过。首段通过完整文字补答，保存 V1 `d136f055`；末段通过按钮确认，保存 V1 `e9b0e323`。用户选择等待，后续补片后实际重新查询待补段并保存完整两段（`69ef52a1`），无跳过记录。发布修订或商品资料已变化时，旧补答失效，工作台仅重查第二段，第一段的写入回执保留。 | [受约束场景和发布变化回放](../../script/evals/v33-production-workbench.mjs) |

回放通过 `OPENCUT_AD_ORIGIN=http://127.0.0.1:3173 node script/evals/<对应脚本>.mjs` 执行。模型决策与候选媒体采用固定数据，项目、轨道、字幕、浏览器刷新和操作回执均经过实际编辑器。

## AC33-12 厨房剪刀整稿实拍

从空项目 `b19e9e32-d7e6-4937-b4f1-acbb9567f61c` 的聊天入口发送 PRD 的完整请求，沿用当前 Codex 配置和发布资料的隔离拷贝。N3 将原稿划为 8 段。首段入轨的起始修订未在空轨读取中返回，修复后模型读取并提交 `empty`，再通过工作台按钮确认生成。18 MB 原片在持久浏览器中整文件读取失败，按项目下的同一原片 URL 分段读取后入轨成功。

本次任务 `semantic-20c77a5d-7b7c-4748-beb2-0ad080e83306:88c9ac54-f0d3-4756-bb35-566d81a38916` 已取得 4 个独立写入回执。第 3 段从原查询和实帧恢复，修正了素材 ID 后选入处理鸡肉的画面。第 4 段选入自磨刃画面。第 5 段曾连续返回空动作。将未结束的 Codex 查证回合限定为必须选择一个开放工具后，从该段继续，实际执行 12 轮模型决策、11 次工具动作，完成初查和换词复查。

第 5 段原稿曾停在用户选择。实拍 `IMG_5753.MP4` 的 4.517–6.522 秒能看到剪刀挂回白色竖直表面并在松手后保持悬挂。该段缺少套入刀套、磁吸和冰箱侧面可辨认的证据，已核实约 2 秒，可用时长要求为 6.67–13.33 秒。用户选择将该段完整替换为「用完挂回去，收纳方便。」。已在原聊天提交并按改稿回执核对，该段以外的文字逐字相同。新稿首轮查证超时，工作台保留先前 4 段并恢复到新稿查证。当前保存版本 0 个，未导出成片，AC33-12 尚未通过。[工作台验收入口](../../script/evals/v33-real-workbench.mjs) · [精简回执与源时码](evidence/ac33-12.json)
