# V0.2 工作台编辑验收

以下结果对应本次开发后的执行。浏览器规则验收使用独立的 Chrome 配置、真实 IndexedDB 和浏览器互斥锁。素材返回按场景控制。实拍、模型、真实导出贯通另见对应行。

| 检查 | 执行与结果 |
| --- | --- |
| C06.1–C06.3 | 规则测试 `bun test rust/ad-script/copy.test.ts rust/ad-script/storyboard.test.ts` 中原句逐字保留、明确优化去重、未给文案判定与按主题拟写均通过；聊天入口三路连跑另验。 |
| C06.4 | 同命令实际传入恰好 20 个汉字，得到 4 秒计划，真实选段函数选取 4 秒；另一镜保留动作依据，目标时长与计划合计的差值符合预期。19 个测试、131 个断言通过。 |
| C07.3 | `node script/ad-editor-state-smoke.mjs` 并发写同项目同稿修订 1，一个提交到修订 2，另一个返回当前修订 2；读回内容与先成功的提交一致。 |
| C07.4 | 同命令以同一个操作 ID 重放首次保存，实际 ID 为提交时已分配的稳定稿 ID，修订从 0 到 1，重放返回同一稿同一修订与时间戳，库内只有一条稿。另有 UI 从已保存稿重新挂接的验收。 |
| C08.1–C08.2 | 同命令两镜逆序返回，失败镜保留自己的 queryId、条件版本和错误，另一镜两个候选均保留；只重试失败镜。让同镜旧请求晚于新条件的成功响应结束，旧请求被判过期，新查询修订为 2。 |
| C08.3–C08.4 | 同命令控制真查询适配器的 HTTP 返回，得到独立 hit/empty/pending/failed，保留就绪和待处理原片 ID；默认全选两个，手动缩至一个并读回，实际选段仅取允许集。显示及按钮另外通过工作台脚本验收。 |
| C10.1–C10.2、C11.1 | `node script/ad-generation-readiness-smoke.mjs` 实际运行中 all-empty、button、chat 三个场景通过。已就绪镜采用原片 1.25–2.75 秒，待补镜保留 3.25 秒；全空拒绝生成。两种真实入口通过同一宿主后得到与持久化场景完全一致的修订。 |
| C11.4、C11.6、C11.7 | `node script/ad-editor-state-smoke.mjs` 实际宿主拒绝模型伪确认、跨项目、跨允许范围和无确认的完整调用，计数为零，A 稿版本不变，B 无新增稿件。随后用正确的真实来源令牌执行一次，回执含原消息 ID。该测试使用计数写适配器，浏览器实际场景写入另见初剪测试。 |
| C11.5 | `node script/ad-generation-readiness-smoke.mjs stale-chat` 真实用户发起生成时显示版本已经更新；完整较新工作稿与实际场景均未被覆盖。 |
| C12.1、C12.2 单字幕预览分支 | `node script/ad-generation-readiness-smoke.mjs subtitle` 对第二镜先预览，前后完整持久化工作稿一致。随后明确替换为「用后冲洗」，真实字幕元素 ID 保持一致、读回文字与新稿一致，回执修订变化，图片轨和初始确认版保持一致。合并改序的复合分支另验。 |
| C20.1、C20.2 | `node script/ad-generation-readiness-smoke.mjs export` 通过。按钮确认前 jobs 无记录，确认后仅一个作业关联项目、实际快照及 operationId。快照字幕 X 的修订为 `faf97f27`，另一标签页立即保存字幕 Y，修订为 `79c3cd77`。三个下载文件经 FFmpeg 独立解码比较 3.75 秒：首次 X 与重开后重导 X 的 RGB 帧 SHA-256 同为 `ffa562e2b2ddd15e695f61804472913d1aa7f344d98cb4dc61059d65469f04d5`，新确认 Y 为 `ed47a57b3463602c8cc37f66e5f312ed6dcd9a2e627d02aabd44bded3529224d`。重新打开的工程保存 Y。 |
| C06.1、C06.2、C06.3、C07.1 | `node script/ad-generation-readiness-smoke.mjs draft-user draft-optimize draft-supplied draft-compose draft-script` 的五个场景分别实跑，本地文案引擎、隔离素材响应；实际工作台、事件和 IndexedDB。原文、要求优化、补问后给原文、补问后仍无文案及现有两镜脚本，均从对话产出可打开的脚本卡。五稿均为实际修订 1。每一稿的运行事件依次为同 SKU 试查、起草、各镜查询和自动保存；采用文字与各镜口播拼合后逐字相同。重复卖点只在明确优化时合并。原文与优化稿 ID 分别为 `a7573673-7252-4d9c-a501-b2833a4203c5`、`f39a09fa-b0cd-41a4-b534-300fca5652a5`。 |
| C07.2 | 同上 `draft-script` 将有序两镜保存在稿 `c6598d9e-9fd3-4bba-bfcc-cee84e33bcc5`。字幕顺序完整，首镜候选为真实查询返回的 `published-clip`，第二镜无候选，逐镜 queryId 不同。字段及模型不得填采用项另见分镜规则单测。 |
| C10.3、C10.4 | `node script/ad-generation-readiness-smoke.mjs all-excluded query-error` 实跑。启动时加载持久化的全排除允许集，点击生成后保留原稿与原场景；另一稿单镜检索超时，明确提示第 2 镜查询失败并阻止生成，点击重试后第一镜的所有字段未变，第二镜清除故障后才生成真实可读场景。实际 UI 手动取消勾选并刷新见原工作台回归。 |
| C06.1–C06.3 文案 Skill 调用次数 | 在已加入文案起止事件的版本重跑上述五个 `draft-*` 场景，直接采用原稿、补问得到原稿、已有逐镜脚本均为 0 次；明确优化、补问后按主旨拟写各 1 次。逐字比对采用稿与最后逐镜口播，通过。 |
| C09.2、C09.3 | `node script/ad-generation-readiness-smoke.mjs split`。在原生轨道选中第二镜，定位 4 秒后按 S 实际分割，右段元素 `8eb0c0de-4d3f-42fb-9743-083190c08468`。聊天「第二镜后半段换成剪肉，先给我看看」给出原片、可播替换候选、目标 4–4.75 秒和邻镜范围。确认前持久工作稿及实际轨道逐字段一致；按钮确认后只有右段变为新元素 `fd0e00c1-9810-488b-820b-0da4a72e2fe8`，取候选原片 0.4–1.15 秒，左段、第一镜、初始确认稿均未变。 |
| C12.3、C12.4 连续修改分支 | `node script/ad-generation-readiness-smoke.mjs manual`。手动将真视频加入原生第一镜缺口，回执沿用原镜 ID；在时轴末尾再次插入，得到独立 manual 镜头 ID。前后两轮字幕修改跨过这些原生编辑，重开工程后回执和初始确认版一致。分割/调整的元素与时码见 split 场景。 |
| C20.3 | `node script/ad-generation-readiness-smoke.mjs export-cancel export-failure`。真实渲染开始后点击取消，持久作业终态 cancelled 且无下载；向视频解码环节注入损坏的输出字节，持久作业终态 failed 且无下载。export 场景的真实下载才记为 rendered，并由独立解码器读取。 |
| C26.5、C07.5 | `node script/ad-v02-end-to-end.mjs` 在同一隔离工程 `d8633210-944a-4ee6-aaee-70b083d0f727` 的持久 Chrome 与实际媒体库运行。从上传 IMG_5707.MP4、绑定 SKU、正式 Luna 作业 `44dc0d92-2648-4f57-ae67-708e349528a3` 发布，到 Codex 起草、两轮改稿形成修订 1→2→3；弹窗确认生成后初始稿保留第 3 版文字。仅改第二镜字幕后，场景修订从 `3dbe4de2` 变为 `64ae28b2`，两镜实际源区间和视频元素均保持不变。导出作业 `8d22c332-5d39-472e-96b7-0e49408e8d1a` 冻结最终修订，FFmpeg 解码完整视频无报错，得到 1080×1920 H.264/AAC、3.088254 秒、2,344,876 字节。[实测成片](./evidence/editor-e2e/厨房剪刀%20d8633210-成片-64ae28b2.mp4) · [逐步回执与 SHA-256](./evidence/editor-e2e/result.json)。此轮绑定过程曾因本地目录刷新延迟额外登记了一条同名未绑定原片，用于成片的已发布源 ID 为 `6a36dedf-a17d-418a-a1eb-f9a795a78389`；后续修复和独立回归见媒体验收。 |
| C18.5、C19.6 有效分支、C26.6 | `OPENCUT_AD_HOME=<同一隔离素材库> node script/ad-v02-recovery.mjs`。沿用 C26.5 的正式素材、浏览器工作稿和同一聊天，在 A 发真实查片，截留实际返回的 2 段，切 B 后将其交付给 A。返回 A 请求生成，注入「原生工程已保存，分镜回写事务中断」，检测到运行状态 unknown、稿修订 7、新场景已持久化。进入 B 时 B 的场景/草稿维持基线，重开 A 后自动核对并只补一次回写。最终分镜修订 8，场景集合只从 2 增加至 3，恢复前后完整集合一致。实际聊天的运行记录可展开阅读「已核对原初剪，场景修订 c39df976」。[两项目、查询、运行、操作、场景修订记录](./evidence/editor-e2e/recovery.json)。 |
| C11.3 | `node script/ad-generation-readiness-smoke.mjs ambiguous-cut` 在一个真实工程放入不同 ID、不同修订的两份可审稿。聊天返回两张实际分镜选择。点击第 2 版只绑定本次选择，工作台展示可打开的分镜卡，打开后仍需要点击「生成」。选前与选后两个稿及实际场景均未被生成替换。 |
| C20.4 | `node script/ad-generation-readiness-smoke.mjs export-preflight` 检查真实导出弹窗显示可审片的待补镜并能进入确认。向同一持久化场景的缺口元素注入检索超时再重开，确认入口显示包含实际镜号的查询失败，未建立新作业，也无下载。 |
| C09.1 | `node script/ad-generation-readiness-smoke.mjs targeted-draft`。在同一份两镜工作稿依次修改第二镜。单改字幕使修订 1→2，查询数为 0；改画面为「剪肉」后修订为 3，取得 meat-clip。此后分别修改标签、时长、临时 SKU，每次只有一次请求且 shotId 均为 pending。真实请求依次包含「动作/剪肉」、联合条件「动作/剪肉、细节/刀刃」、2 秒、白柄 SKU。每一步第一镜逐字段相同；整个过程未新增原生场景。素材查询响应采用隔离样本。 |
| C11.2 | `node script/ad-generation-readiness-smoke.mjs chat button`。两个隔离工程各只有一条 timeline_generate 的持久记录，均通过同一宿主。聊天签发源 user-message/1bc9678b-c41b-4f16-a1a4-9a3099563fa9 是已保存的「按当前这版生成」，聊天 runId 与回执一致；按钮签发源 button/2b01c756-2610-4ff6-91f9-7dbdba4089f0。两条 operationId 均由对应事件 ID 构成，项目、稿 ID、原始稿修订 1、逐镜允许片段集合和保留场景 ID 逐项一致。最终场景修订分别为 84f86057、f289db76，与原生工程库一致。 |
| C11.4、C11.6、C11.7 | `node script/ad-generation-readiness-smoke.mjs denied-generation`。先从按钮在真实项目 b952755f-afb9-4e50-b7ea-725809e70c17 生成场景，再从原生项目栏创建 7ca3af71-f782-4dd4-b545-6083ba81a9e1。分别尝试跨项目复用、修改原允许集合、模型自称获得同意、参数完整却没有确认。模型身份无法签出令牌，四次回执均为 waiting_confirmation，写入回调计数为零。两个项目完整场景集合及修订均与各自基线相同，A 初剪修订 8853c78f。 |
| C19.6 | `node script/ad-generation-readiness-smoke.mjs recover-before recover-reserved recover-stale`。故障分别发生在确认已记下而尚未预留稿、稿已预留而原生工程保存中断。重开后沿用原确认的 sceneId 和 operationId，均只新建一个场景，数量 1→2，分镜 1→3，原操作终态 success。对应原生场景为 a0243b1e-23af-4236-bc9a-4c6384f5b9c1 和 e6529aab-0c38-4df9-a6d0-6d700c4bb986。第三次中断发生在场景已存、分镜回写前，离开编辑器后改动该场景再重开，原操作返回 conflict 并带当前修订，保留人工改动，场景数 2→2、工作稿保留修订 2。三个情形均只有原始一条生成操作。 |
| C09.4、C12.2 | `node script/ad-generation-readiness-smoke.mjs reorder`。三镜工程先发「把第二镜字幕改成『一并修改』，再把第二镜移到第一镜」。打开组合方案后，原生场景修订及完整工作稿仍为基线。另一个标签页在真实时间线拖动第三镜，将修订 ecb3545f 改为 8df6c074；旧卡提示脚本已更新，持久稿与手动编辑后一致。重新打开工程，以最新修订预览并按一次确认，原生镜序变为 picture、opening、trailing，目标元素文字为「一并修改」，修订 326432db。最初确认的分镜快照仍完整。仅预览字幕分支见 subtitle。 |
| C12.4 宿主保存失败 | 在 `6e959fd` 的生产产物运行 `node script/ad-generation-readiness-smoke.mjs manual`，退出 0。实际完成两轮字幕保存和中途两次原生插片后，向第三次原生工程写入注入 `QuotaExceededError`。界面报告保存失败，失败前后的整份工作稿和实际项目场景逐字段相同，初始确认版仍可核对。 |
