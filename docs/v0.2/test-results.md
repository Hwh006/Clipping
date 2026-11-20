# OpenCut Classic V0.2 任务验收实测

2026-11-21（上海时间），产品基线为 `codex/classic-v0.2` 的 `f6eb01c37ea10b106ecc47024ac7086a7ac9b46d`。本轮新增 Q06 验收脚本，并加强了生成回执与实际已保存场景修订的对照。Web 实测使用本机 3101 开发服务、隔离的 Chrome 浏览器存储及本地对话引擎。环境为 Node v24.14.0、Bun 1.4.3、TypeScript 5.9.3、Chrome 157。除明确标出目录的命令外，从 Classic 仓库根执行。

整版尚未通过。两个分镜与保存测试文件、生成场景和工作台回归已通过其现有断言。Q06 按正反两个顺序分别点名项目，都只更新当前项目 A，把另一项目的指令也写进了 A 的字幕。Web 全量类型检查、lint、生产构建均失败。任务及检查项逐项对照见 [Task](./task.md) 和 [Checklist](./checklist.md)。

<a id="e01"></a>

## E01 分镜规则和保存行为 · 通过

在 `apps/web` 执行以下命令。

```sh
bun test ../../rust/ad-script/storyboard.test.ts src/core/managers/__tests__/save-manager.test.ts
```

19 例通过，0 例失败，124 个断言，退出码 0。16 例覆盖 SKU 限制、候选和动作取段、已有脚本顺序、指定镜头改稿、路由、只读预览及模型输出字段约束。3 例覆盖关闭项目后取消延迟保存、切项目避免写到另一工程、等待正在进行的保存再落最新编辑。模型输出由测试构造，跨项目保存保护采用管理器测试。实际的同一条聊天消息驱动两个项目执行由 E04 浏览器测试覆盖。[分镜测试](../../rust/ad-script/storyboard.test.ts) · [保存测试](../../apps/web/src/core/managers/__tests__/save-manager.test.ts)

<a id="e02"></a>

## E02 生成、聊天只读与陈旧确认 · 通过

运行 `node script/ad-generation-readiness-smoke.mjs`。四个场景均在隔离上下文创建项目。分镜、候选返回受控，放入轨道的视频引用可解码的仓内 MP4。四个场景均通过，退出码 0。结果通过浏览器数据库读回。button 和 chat 均将回执 revision 与 projects 库中同场景 adCutRevision 保存的修订逐字比较，一致。[生成测试](../../script/ad-generation-readiness-smoke.mjs) · [视频样本](../../verification/ad-workbench/kitchen-scissors.mp4)

| 场景 | 预期与实测 |
| --- | --- |
| all-empty | 所有镜头均无可用候选，显示缺口，分镜仍可查看。保存稿、场景集合和活动场景保持基线。通过。 |
| button | 点击生成后，回执和轨道采用原片 1.25–2.75 秒，后续缺口留空 3.25 秒并注明待解析。通过。 |
| chat | 对唯一已展示的草稿发送「按当前这版生成」，落库一个初剪，与按钮场景一样保留源区间和缺口。通过。 |
| stale-chat | 测试先将已展示草稿的持久化修订更新至 2，再按旧聊天展示发起生成。收到版本变化提示，新版工作稿、场景集合和活动场景保持基线。通过。 |

button 同时回归否定重做后的查看、先看改稿方案、聊天导出及资格问询，比较消息前后完整工作稿、场景、活动场景及导出作业。该上下文还发送两种点名 A/B 的消息，实际只建了一个未被点名的工程，两句均未写入该工程。对应 C01.1、C01.3、C04.4、C10.1、C10.2、C11.1 和 C11.5。测试数据已带分镜，真实起草和素材发布另验。

<a id="e03"></a>

## E03 原有工作台主链回归 · 通过

运行 `node script/ad-workbench-smoke.mjs`，退出码 0，页面异常数组为空。使用厨房剪刀样本，在隔离工程里走聊天、编辑、候选、生成和重新进入；第二个 SKU 和一次查询失败由测试注入。实际检查包括澄清后建稿、默认全选与切换视频、故障重试、手工清空后刷新恢复、全空保留稿件、改序与初版历史、分会话保留各自脚本、改稿后重新生成、换 SKU 限制标签和候选、视频属性 Tab 及显示已勾选数。工作台边界读数另见 E06。这里的「分会话」使用不同聊天，同一聊天依次改两个项目见 E04。[原回归脚本](../../script/ad-workbench-smoke.mjs)

<a id="e04"></a>

## E04 Q06 点名两个真实项目的正向验收 · 失败

通过编辑器新建且命名 A、B 两个不同项目，分别通过聊天起草并保存有两镜的工作稿，第一镜为「剪辣椒」，第二镜为「旧字幕」，两稿基线修订均为 1。回到 A 原聊天，一次发送两个项目的改动。测试隔离了素材目录，对话使用产品本地引擎，执行结果从两个项目自己的 IndexedDB 草稿读回，并记录提交成功的草稿写入事件。每条命令都重建独立基线。[新增验收脚本](../../script/ad-multiproject-acceptance.mjs) · [T04 场景](./checklist.md#t04)

```sh
node script/ad-multiproject-acceptance.mjs a-b
node script/ad-multiproject-acceptance.mjs b-a
node script/ad-multiproject-acceptance.mjs shared
```

要求 C04.1、C04.2 分别按 A→B、B→A 执行。A 的第二镜应为「用后冲洗」，B 应为「擦干收好」。原第一镜、分镜及项目标识保持正确，各自修订增加，持久化顺序随点名改变。C04.6 用 shared 验证把两个项目第二镜都改成「清洗」。

| 输入 | 聊天回执 | 项目 A 第二镜 | 项目 B 第二镜 | 实际提交 |
| --- | --- | --- | --- | --- |
| a-b，先 A 再 B | 「改稿已保存，涉及第 2 镜」 | 修订 1→2，「用后冲洗，再把 B 项目的第二镜字幕改成擦干收好」 | 修订 1，「旧字幕」 | 仅 A 一次，失败，退出 1 |
| b-a，先 B 再 A | 「改稿已保存，涉及第 2 镜」 | 修订 1→2，「擦干收好，再把 A 项目的第二镜字幕改成用后冲洗」 | 修订 1，「旧字幕」 | 仅 A 一次，失败，退出 1 |
| shared，一项相同改动给 A 和 B | 「当前开发版尚未接入多项目顺序执行，本条请求未写入。」 | 修订 1，「旧字幕」 | 修订 1，「旧字幕」 | 零次，失败，退出 1 |

每种输入的两份工作稿均被读回，第一镜仍为「剪辣椒」。脚本记录原始已提交事件，判断生效顺序时按目标项目和分镜、修订增长及期望字幕过滤。正反两次皆不能得到两个正确结果。产品目前可观察到的是分镜记录与实际提交；运行库的两个独立 runId、等待/恢复及按顺序启动需要单独的运行记录。C04.1、C04.2、C04.6 已有反例，C04.3 的重放恢复及 C04.5 的同名歧义未执行。


<a id="e05"></a>

## E05 Web 全量类型检查 · 失败

在 `apps/web` 执行 `./node_modules/.bin/tsc --noEmit --incremental false`。C26.1 要求零诊断并成功退出。实测退出码 2，12 条诊断如下，路径相对 `apps/web/src/`。

| 文件和行 | 诊断 |
| --- | --- |
| actions/keybindings/persistence.ts 2、4 | TS2724，两模块分别未导出 isShortcutKey、isActionWithOptionalArgs。 |
| actions/keybindings/persistence.ts 67、116 | TS2345，string 不能作为 ShortcutKey。 |
| services/storage/migrations/runner.ts 43、98 | TS2554，函数需要 1 个参数，实际给出 3、2 个。 |
| services/storage/migrations/v1-to-v2.ts 126、135、162 | TS2554，函数需要 1 个参数，实际给出 3 个。 |
| stickers/providers/index.ts 22 | TS2554，函数需要 1 个参数，实际给出 2 个。 |
| timeline/__tests__/update-pipeline.test.ts 69、timeline/placement/__tests__/resolve.test.ts 646 | TS2769，number 与 MediaTime 不兼容，含无法构造有效 PlacementResult 的情形。 |

首批记录记载旧快照 `1a277b7` 与开发基线输出一致，当时比对的新增诊断为 0。本轮重新运行当前基线，没有重新跑旧快照的编译器对比。[首批静态检查记录](./开发与验收.md)

<a id="e06"></a>

## E06 首批人工实测 · 历史证据

首批记录可用 `git show f6eb01c:docs/v0.2/开发与验收.md` 定位。其截图保留 1440×940 工作台；项目栏高 44px，右栏顶部 y=44，拖高时间线 80px 后右栏位置、高度保持原值，四处主要分隔线黑色 1px。Enter 与失焦保存名字，Esc 和空值恢复，连续新建后重开原项目仍见保存名。导入静音视频后可切三个属性 Tab，音频组按适用性隐藏。本轮 E03 自动化重新测量右栏几何，结合历史截图覆盖 C22.1。[首批记录](./开发与验收.md) · [当时的工作台截图](/Users/heng/.codex/visualizations/2026/11/20/01a1f9db-9a76-7a00-9e7a-8a429f7fcf57/classic-v02-workbench.png)

另有首批片段实测，播放实际视频、导入后从媒体存储读回 SKU、片段 ID、源引用和源时码。本轮没有完整重跑片段详情的全部操作、保存失败回退、所有素材类型和全部分隔条，因此 T17、T22–T25 仍有未验条件。[首批素材实测](./开发与验收.md)

<a id="e07"></a>

## E07 Web 全量 lint · 失败

在 Classic 仓库根执行 `bun run lint:web`，退出码 1。C26.3 要求退出码 0。实际报告 218 项，其中 188 个错误、30 个警告。本轮未逐项比较旧版 lint 输出，无法给出本期新增和遗留数。

<a id="e08"></a>

## E08 Web 生产构建与启动 · 构建失败，启动未执行

在 `f6eb01c` 的隔离副本从根执行 `NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 bun run build:web`。首轮因沙箱无法获取 Google Inter 字体退出 1；允许网络取字体后重跑，11.7 秒完成代码编译，接着在 TypeScript 检查退出 1。首个失败位于 `apps/web/src/actions/keybindings/persistence.ts:2:10`，模块未导出 isShortcutKey，与 E05 对应。C26.2 还要求启动构建产物访问项目列表和编辑器；构建未成功，该项未执行。E02–E04 使用的是开发服务。

<a id="e09"></a>

## E09 共享素材引擎的既有回归 · 通过

相邻 OpenFilm-Ads 仓库基线为 `439e09c`。从 Classic 仓库根执行以下命令，给本次进程设置 FFmpeg 与 ffprobe 的目录。测试运行时允许测试端点监听本机回环。

```sh
cd ../OpenFilm-Ads
PATH="$PWD/packages/openfilm/.dev/tools/bin:$PATH" node --test packages/openfilm/studio/server/ad-media.test.mjs
```

最终 10 例通过、0 失败、0 跳过，退出码 0。样本视频真实生成、解码，状态写入 SQLite。识别响应用测试端点或测试注入构造。覆盖旧分窗方式的绝对源时码及局部重试、SKU 重绑后的撤回、刷新失败保留旧结果、空集替换和停机后恢复。最初未加工具路径时只跑了 1 例并跳过 9 例，回环受限时 4 例遇到 EPERM；最终统计取两个条件均满足时的运行。T14、T15 可引用对应的既有行为。新版 0.5 秒全片识别、真实模型的可见证据、六次尝试边界和跨层 UI 仍需专门验收。[共享引擎测试](../../../OpenFilm-Ads/packages/openfilm/studio/server/ad-media.test.mjs)

## 整版完成条件

本次清单共 109 条。7 条已实测失败，分别为多项目 C04.1、C04.2、C04.6 以及工程验收 C26.1–C26.4。其余各项按独立业务断言判断。已有完整通过证据的 8 条为 C01.1、C01.3、C04.4、C10.1、C10.2、C11.1、C11.5、C22.1。其他行即使已有单个分支、代码或历史截图，仍按 [检查清单](./checklist.md) 里的独立断言验收。当前没有一项 T01–T26 的所有子项均有通过证据。真实模型和三项 Skill 的编排、跨项目运行及恢复、0.5 秒整片发布、初剪后字幕编辑，以及从导入贯通到可解码导出文件的 C26.5 / 异常恢复的 C26.6 尚未获得相应整条证据。
