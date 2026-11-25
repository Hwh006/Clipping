# V3.1 实施记录

2026-11-25。两个仓库从各自干净的本地开发分支开始。Codex 实拍复测后，业务验收通过 81/83 项，工程门槛通过 7/7 项，非功能核对通过 4/5 项。AC79 按用户要求移除。新增通过 AC71、AC72、AC75、AC76；剪鸡起效和中线相关的 AC73、AC74 保留未通过。[逐项验收清单](../checklist.md#acceptance-matrix)

## 开始前的工作区

| 仓库 | 开发前发现的修改 | 本地基线 |
| --- | --- | --- |
| OpenCut-classic | 66 个文件，涵盖 V3.1 需求文档和 N2–N4 设计、V0.3 任务记录、AI 设置、模型路由、工作台、Skill 和测试。保留原有新增、删除及两个不规则文件名。 | 从 `f7e0d47` 创建 `codex/v3.1-development` 并保存为 `84ac2a4` |
| OpenFilm-Ads | 9 个文件，涵盖 DeepSeek 接入、Codex 适配、素材解析、选段规则和测试。 | 从 `1445117` 创建同名分支并保存为 `a98cb0f` |

两个工作区随后分别执行 `git status --porcelain --untracked-files=all`，输出均为空。以下工作基于这两个提交。OpenFilm-Ads 的开发提交为 `ed0db22`，实拍复测的补抽与评分适配修复为 `3b0bc4c`，Codex Sol 视觉配置为 `a26a0a6`。浏览器、数据库及工程使用本机隔离副本，工作台在端口 3111 运行。

## 任务与证据

| 任务 | 实际改动和观察 | 检查入口 |
| --- | --- | --- |
| T01 | 修复素材库加载，V0.3 推荐沿用冻结的旧提示，V3.1 查片加载新的选段规则。直接导入与旧版索引集成测试通过。 | [规则注册](../../../skills/registry.mjs)、[索引集成](../../../script/ad-v03-index.test.mjs) |
| T02、T03 | 保存原稿、任务、工程和待答项。同一聊天可另起视频并回到旧任务。刷新后只补侧重，三行原稿逐字读回。 | [对话验收](./runtime.md) |
| T04 | 按镜头 ID 保存条件覆盖、继承、比较和追加。只改第 1、3 镜后第 2 镜保留，修改默认值时只更新继承镜。 | [作用范围与对比](./runtime.md) |
| T05 | 模型操作持久化配置引用，跨进程可用原配置恢复。缺凭据时从服务选择打开设置，浏览器实测验证失败及取消后仍使用原服务。 | [跨进程验证](./runtime.md)、[设置页实测](./T06-settings.json) |
| T06 | 项目名和导出按钮均为 32 像素高、同字号，导出按钮纯蓝。已操作重命名、导出面板、更多菜单和设置。 | [计算样式](./T06-settings.json)、[顶栏截图](./T06-header.png) |
| T07–T09 | 上传类别驱动两套处理规则，冻结入队上下文，校验证据、区间及产品件数，索引和段数据一起发布。以实拍原片打开两类详情并定位播放。旧库的 28 个资产、421 个短片及 165 条解析记录两次重开指纹一致。 | [N1 规则与详情](./n1/README.md)、[旧库比对](./n1/migration.json) |
| T10、T11 | 文案输出与缺证据结果互斥。分镜阶段核对锁定行、字幕、时长、八个字段与可用标签，原稿模式保留原字和换行。 | [分镜与选段验收](./n2-n4.md)、[两阶段模型回包](./n2-n3-provider.json)、[行契约测试](../../../rust/ad-script/shot-conditions.test.ts) |
| T12–T14 | 逐镜查已发布素材，按真实时间戳取帧。保存一段同源连续区间，验证原片身份与发布时间，允许越过相邻逻辑段。重复帧、证据不足、索引失效及工具失败有各自的判定。 | [实拍原片读帧](./n4-frame-contract.json)、[选段回执](./n4-local-receipt.json)、[浏览器播放](./n4-browser.json) |
| T15 | 表格显示单一选段，可调整入出点或取消，保存后按原值播放。编辑表可删除中间镜，其余镜头保留 ID。旧索引仍可预览，失效的保存请求有拒因。 | [出点及断档验收](./n4-browser.json)、[删除中间镜](./T18-T20-history.json) |
| T16 | 用已保存源区间排布实际时间线，硬性总长超限时等待取舍。授权裁切包含镜号、范围和省略阶段，再校验剩余画面条件。 | [硬总长与授权裁切](./T16-duration.json)、[实拍轨道和源区间](./T24/browser.json) |
| T17 | 将确认绑定当次用户消息或按钮、工程、修订与范围。跨工程、扩大影响和模型代替用户确认的写入被拒，写入计数为 0。 | [权限和工程回执检查](../../../script/ad-editor-native-checks.mjs)、[回归记录](./engineering.json) |
| T18 | 每次保存草稿保留修订。生成成功后在同一存储事务分配任务内版本号、保存工程快照和卡片引用。两任务各有 V1，从历史 V1 编辑可生成 V3。浏览器故意延迟任务 B 的 V1 读取，再打开任务 A 的 V2；先前的读取完成后，新打开的 V2 仍显示正确的镜头。 | [跨任务归属](./T18-T20-history.json)、[生成及回看](./T18-T22-browser.json) |
| T19 | 时间线可调整速度、镜头缩放及画布像素宽高。单独恢复速度保留缩放。调整和还原画布分别写入工程；多场景共用画布时需明确项目范围。 | [原生属性和恢复](./T18-T22-browser.json) |
| T20 | 历史段和当前目标分别查找，遇到重名只追问有歧义的一侧。按完整旧版恢复可生成新的版本，原快照可回查。修改已发布稿的有效条件会派生未发布草稿；从草稿恢复旧版时，验证原生场景归属，同时恢复历史条件与硬总长。旧素材缺失时保留来源和字幕并显示播放错误。 | [来源与目标核对](./T18-T20-history.json)、[整版恢复](./T24/browser.json) |
| T21 | 持久化逐镜进度、主动停止和实际工具操作。按操作身份读回工作稿及工程效果，核对后补回执与版本卡。各种中断情形按已实际执行的层级登记。 | [检查点、停止和恢复](./runtime.md) |
| T22 | 使用所选版本的原生轨道、素材及工程设置渲染。实测下载旧 V1、编码失败、取消和两窗口并发编辑；重复导出的原版帧指纹相同，重新确认后的帧不同。 | [历史导出](./T18-T22-browser.json)、[原生渲染检查](./engineering.json) |
| T23 | 先用自行生成的画面和虚构商品跑通双供应商路由及原配置恢复。随后按授权，用 Codex 对照指定实拍样本。素材解析及取帧选段使用 `gpt-5.6-luna`，独立评分和 AC78 文案、分镜使用 `gpt-5.6-sol`。保留模型原回包、人工时码及复测失败项。 | [N1 同样本评测](./n1/README.md)、[N2–N4 实拍与选段](./n2-n4.md)、[两家服务切换与恢复](./ai-operation-recovery.json) |
| T24 | 从空库上传两条指定原片、绑定、解析、聊天补答、逐镜预览、调边界、初剪、局部编辑、历史和恢复，再走原生导出；该流程使用固定模型回包和真实工程、原片、浏览器与编码器。 | [逐镜原片与操作说明](./T24/README.md)、[实际操作和回读](./T24/browser.json)、[导出 MP4](./T24/export.mp4) |

Codex 复测期间修正四处会影响结果的行为。分镜保留用户原句时还原标点，避免重复追加要求。选段说明按当前能力允许同源连续跨段，模型的取帧步骤由宿主执行，非法决策在原预算内可纠正。单次补抽窗口没有实帧时返回空引用，同批其他帧仍可使用。已通过 Classic 的 27 项 Node 和 79 项 Bun 回归、Web 类型检查和 ESLint 零错误，以及 OpenFilm 的 31 项媒体引擎测试。[跨镜要求实测](./n4-codex/ac78-upstream.json) · [模型取帧和区间复测](./n2-n4.md)

后续实拍使用 Codex `gpt-5.6-sol` 的显式视觉配置。N1 v9 按独立操作归并起效与同一结果，N4 按源时码排列画面并使用原证据 ID，入点前的对照帧保留于原因。数据与阶段结果见[本轮逐项复测](./codex-followup/README.md)。

## 验证环境与复现

Classic 使用 Node 24.14.0、Bun 1.4.3、Chrome。OpenFilm 使用仓库提供的 FFmpeg 和 FFprobe。浏览器自动化中的固定模型回包及模拟素材接口各自标在场景记录中。两条实际原片的模型绑定与读取发生在本地。真实服务的独立调用使用专门生成的测试材料。[各层执行结果](./engineering.json)

在 Classic 根目录运行领域与接线测试；OpenFilm 引擎测试需把其随仓二进制加入 PATH。

```sh
node --input-type=module -e 'await import("./script/ad-library/local-library.mjs")'
node --test skills/registry.test.mjs script/ad-runtime/ai-settings.test.mjs script/ad-library/shot-selections.test.mjs script/ad-library/verified-selection.test.mjs script/evals/n1/assertion.test.mjs script/ad-v03-index.test.mjs
bun test rust/ad-script apps/web/src/lib/ad-runtime/model-server.test.ts
bun run lint:web
bun run build:web
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-workbench-smoke.mjs
OPENCUT_AD_ORIGIN=http://127.0.0.1:3111 node script/ad-generation-readiness-smoke.mjs export export-preflight export-cancel export-failure denied-generation
```

```sh
cd ../OpenFilm-Ads
PATH="$PWD/packages/openfilm/.dev/tools/bin:$PATH" node --test packages/openfilm/studio/server/ad-media.test.mjs packages/openfilm/studio/server/ad/media-rules.test.mjs packages/openfilm/studio/server/ad/selection-rules.test.mjs
```
