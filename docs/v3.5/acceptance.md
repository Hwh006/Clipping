# OpenCut V3.5 工作台验收

测试对照 [V3.5 PRD](prd.md) 和 [OpenCut V3.5 Agent 对话与工具评测用例](https://chatgpt.com/space/page_5e91097a74c481918a4c95974024f271)。开发基线为 V3.4.1 的 `3aa4e3fc`，功能和复测修订在分支 `codex/v3.5-project-agent`。

## 执行环境与判定

测试在本机 Next.js 工作台、独立素材服务数据库和隔离 Chrome profile 中进行，使用用例确认的原稿和 8 条已发布实拍。起跑数据包含已有稿件、已编排的保存版、必要的历史查片记录或待答检查点。每次新查片均由 OpenCut 的 N4 和素材服务完成。测试端通过普通聊天输入框发送用户原话，接收 Pi 的回复，再读回工作台的版本、轨道或任务状态。手动拖轨和指定的故障注入单独标记。模型走本机 Codex 的 `gpt-5.6-sol`，浏览器为 Chrome 158，Pi Coding Agent SDK 为锁文件中的 `1.1.0`。

同一用例按具体分支判定。写入需要能回读保存版本、受影响对象和范围。查询、预览及冲突需要能核对实际状态。遇到模型已回复而轨道或待办与预期不符的情况，按工程结果记。证据中的耗时包含本机等待。本轮统计的 token 来自外层 Pi 模型调用，N4 内部推理属于独立调用。

无项目会话也经网页入口 `/projects/chat` 验证。会话 `3dfcff6b-eff5-4d65-93c7-338d2017e32a` 的两轮请求均无项目和任务绑定。询问采用稿与成片版本的区别得到说明，接着问“当前工程的第二段写了什么？”时，工作台明确要求先打开或绑定工程。

## 用例与工程读回

| 用例 | 判据与实际结果 |
| --- | --- |
| OC-01 按段顺序调整 | 两段工程保存 V2，唯有第二个文案段换为剪鸡实拍。两种同义表达也命中同一范围。只有一段时保留 V1。另测先预览、后用新委托要求保存，第一轮零写入，第二轮只改指定段。[工作台回执](evidence/oc01-05-06-08.json) |
| OC-02 对照工作轨和保存版 | 手动改轨后，3 秒处当前画面源为 `IMG_5647.MP4`，V1 同时刻源为 `IMG_5073..MP4`。指定不存在的版本时，前端报告该版本缺失。[工作轨与 V1 读回](evidence/oc02-04.json) |
| OC-03 定位后追问依据 | 同一会话从段原句、实际时码读到当时采用的源区间与理由。删除历史依据及在素材说明中加入指令的两种测试均通过。额外的组合问法核对了本段与下一段所用原片。[原话、工具和轨道快照](evidence/oc02-04.json) |
| OC-04 多候选消歧 | 首轮列出第 2、3 段原文与时码。“靠近结尾”仅修改第 3 段。“中间那段”在四段中仍有两个合理候选，工作台继续询问，完整轨道保持一致。另在两轮间从 V2 切换到 V1，工作台标明原候选版本，并列出 V1 的两个候选，等待重新确认。[候选及切版回执](evidence/oc02-04.json) |
| OC-05 条件式调整 | 仅开头变化时保存 V3，只恢复开头。两段变化时列出差异并保留 V2。V1 开头依据缺失、历史原片不可用和两组未预设表达均已复测。另一条组合请求先改第二段字幕，再比较四段画面：字幕保存 V3，比较发现第 1、3 段均有变化，开头画面保留。[版本、实际差异与异常回执](evidence/oc01-05-06-08.json) |
| OC-06 整段换片及撤销 | 在同一对话依次定位、解释、换片和撤销。工作台保存 V2，再保存指向 V2 换片操作的撤销版 V3；V3 全轨与 V1 相同。故障注入丢失写入应答后，重投同一操作仍只有一个保存版。[四轮回执、操作关系和轨道](evidence/oc01-05-06-08.json) |
| OC-07 只看方案 | 工作台返回拟用原片、源时码与成片范围。正常、候选含干扰指令、素材服务超时三组结果中，轨道、版本和编辑记录均与请求前一致。[预览及异常回执](evidence/oc07.json) |
| OC-08 查片期间手改 | 分别在选片前后制造手动修订。工作台报告基线变化，保留用户修改，旧方案未产生保存版。另在第三段换片写入后丢弃应答，重新核对时只找到一个新版本。[冲突及修订回读](evidence/oc01-05-06-08.json) |
| OC-10 沿原任务恢复 | 首轮读出 T1 第三段原句、缺口和实际已查区间。第二轮使用原任务续跑。单窗口和两个窗口同时恢复都只触发一次第三段 N4，写入后读回修订分别为 `8b0750fd`、`455c6cfa`；前两段和 T2 保持原状态。检查点过期时给出当前修订，未启动新查片。[查询、三种恢复结果与工作轨读回](evidence/oc09-10.json) |

## 实测读取量

以下为本机各一次完整会话回合。浏览器耗时从发送到最终答复。工具字节数取 Pi 会话的回执计数，token 列包含缓存输入、未缓存输入及输出的跨轮合计。预览耗时包括等待真实 N4。样本可用于定位开销，尚不足以确定延迟上限。

| 工作台请求 | 工具调用 | 回执字节 | 浏览器耗时 | Pi 记录 token |
| --- | ---: | ---: | ---: | ---: |
| OC-03 定位弹簧助力段 | 1 | 740 | 15.8 秒 | 38,136 |
| OC-03 沿已定位段解释实际选片 | 2 | 2,811 | 25.0 秒 | 59,868 |
| OC-02 对照手改工作轨与 V1 的同一秒 | 6 | 3,786 | 51.5 秒 | 143,165 |
| OC-07 定位并实帧查证新特写，返回预览 | 3 | 3,314 | 107.0 秒 | 80,628 |
| 未预设组合问法，查弹簧原句及源区间，再核对下一段的素材文件名 | 7 | 6,757 | 60.5 秒 | 173,759 |

OC-04 的切版复测首轮用了 203.3 秒，发起 6 次工具调用，回执合计 6,564 字节。切版后继续确认用了 106.4 秒。按需读取减少了单次送回的工程数据量，重复模型调用仍可能让用户等待数分钟。[切版实测](evidence/oc02-04.json)

在工作台另问“只读当前查片规则。它怎样核对素材里的动作是否真正完成？请给出使用的规则及其版本。”，Pi 依次使用 `project_constrain`、`rule_list`、`rule_read`。最后一步通过 SDK 原生 `read` 返回登记的 `selection-search` 规则。答复引用该资源的版本指纹，查询前后成片和轨道相同。[定位和追问回执](evidence/oc02-04.json) · [预览、故障分支和原生读取回执](evidence/oc07.json)

## 开发提交与验证范围

| 开发节点 | 起始提交 | 责任范围 |
| --- | --- | --- |
| Task 01 | `0d09c683` | 按项目、任务、版本和段落查读事实，比较已保存画面。 |
| Task 02 | `47ced857` | 校验编辑前提，局部写入、保存读回、按操作撤销。 |
| Task 03 | `46f39bc3` | 工作台普通会话进入 Pi，制作与恢复接入任务流程，依赖等待实际交付。 |
| Task 04 | `727606b1` | 工程工具注册、可空会话范围和受控的 Pi 原生文本读取。 |
| Task 05 | `2ca5b32b` | 采用稿、N3 目标、N4 执行记录及实际入轨来源关联。 |
| Task 06 | `563c338a` | 完成交互回合并持久化已核对的候选，支持追问与重新打开工作台。 |

用 `git log --oneline 3aa4e3fc..HEAD` 可查看后续按任务或评测编号拆分的修复和证据。工程与模型实测见上表。纯函数和协议回归另行覆盖了工具分页、未知规则及越范围路径、条件证据类型、采用稿绑定、并发修订和撤销冲突。[规则分页测试](../../apps/web/src/lib/ad-runtime/pi/project-rules.test.ts) · [回合与交接测试](../../rust/ad-script/project-turn.test.ts) · [编辑与撤销测试](../../rust/ad-script/semantic-picture-edit.test.ts)

## 复现入口

从仓库根目录运行。需要本机可用的 Chrome、Bun、支持 `node:sqlite` 的 Node.js、项目依赖及素材服务。基线用到 8 条实拍、发布索引、帧和 N4 历史。普通工程用例从同一任务已经查证的两段起跑，一段采用 `IMG_5073..MP4`，另一段用 `IMG_3417.MP4` 的两块画面。可从已有测试素材库建立隔离副本。以下为 macOS 上的操作。

```sh
trial_workspace=$(mktemp -d)
source_library="$HOME/Library/Application Support/OpenCut/AdLibrary"
export OPENCUT_AD_HOME="$trial_workspace/library"
export OPENCUT_LIBRARY_DB="$OPENCUT_AD_HOME/ad.sqlite"
export OPENCUT_AD_ORIGIN=http://127.0.0.1:3195
export OPENCUT_FIXTURE_ORIGIN="$OPENCUT_AD_ORIGIN"
export OPENCUT_FIXTURE_PROFILE="$trial_workspace/baseline-chrome"

mkdir "$OPENCUT_AD_HOME"
sqlite3 -readonly "$source_library/ad.sqlite" ".backup '$OPENCUT_LIBRARY_DB'"
cp "$source_library/library.json" "$OPENCUT_AD_HOME/library.json"
cp -cpR "$source_library/media" "$OPENCUT_AD_HOME/media"
```

让独立工作台服务使用上面的 `OPENCUT_AD_HOME`，在隔离工作台设置中启用可用的模型线路。以下命令使用 3195 端口，在项目自己的终端后台运行。可通过 `$trial_workspace/workbench.log` 查看就绪状态和错误。

```sh
(cd apps/web && bun run dev --hostname 127.0.0.1 --port 3195) >"$trial_workspace/workbench.log" 2>&1 &
```

服务就绪后，初始化命令会新建专用的 Chrome profile，打开「创建第一个项目」，用编辑器的视频与字幕元素、实拍文件和已保存的查证回执建立四段 V1。刷新读回后，标准输出给出新项目 ID。已有目录会收到 `EEXIST`，可选一个新目录继续。每个用例会复制该基线，通过 OpenCut 普通对话重放，第二个参数指定本轮的证据文件。

```sh
OPENCUT_FIXTURE_PROJECT=$(bun --preload ./script/opencut-wasm-test-preload.mjs \
  script/evals/v35-workbench-seed.mjs "$OPENCUT_FIXTURE_PROFILE") &&
export OPENCUT_FIXTURE_PROJECT &&
node script/evals/v35-workbench.mjs OC-02 "$trial_workspace/oc02.ndjson"
```

| 环境变量 | 取值 |
| --- | --- |
| `OPENCUT_AD_HOME` | 测试服务读写的独立素材库目录，包含 `library.json`、`ad.sqlite` 和 `media/` |
| `OPENCUT_AD_ORIGIN` | 正在运行的隔离 OpenCut 工作台的本机 HTTP origin |
| `OPENCUT_FIXTURE_ORIGIN` | 保存该基线时对应的工作台 origin。测试代理保留浏览器存储归属并把请求送至测试服务 |
| `OPENCUT_FIXTURE_PROFILE` | 初始化时新建，此后供各用例复制的 Chrome profile 目录 |
| `OPENCUT_FIXTURE_PROJECT` | 初始化输出的项目 ID |
| `OPENCUT_LIBRARY_DB` | 与测试服务相同的 SQLite 副本 |
| `OPENCUT_PLAYWRIGHT_MODULE` | 可选，指向本机安装的 playwright-core |

从空目录实测生成了项目 `6bbfb370-b543-4821-a3b0-d2eccf295104`。工作台刷新后读回四段 V1、单条制作记录和对应发布记录。用它的副本重放 OC-03，会话 `79baa018-32ed-4ece-9074-d77b6994c8d0` 首轮定位到 0–3.33 秒的弹簧段，第二轮沿同一任务回读原片与选片证据。再次以已存在的 profile 路径初始化时，命令退出并保留原目录。

OC-05 使用 `OC-05A` 和 `OC-05B` 分别重放两种版本差异。OC-07 设置 `OPENCUT_V35_EXACT_SOURCE=1` 可重放指定原片名的只预览请求，检查目录身份、N4 全部检索与实帧，以及前后轨道和版本。也可用 `OPENCUT_V35_FAULTS=1` 加跑素材文字干扰和超时，`OPENCUT_V35_RULES=1` 加跑现行规则读取。其余分支的输入与回执见对应证据。

在精确文件名复测中，普通问法“在 IMG_5079..MP4 这条原片里”最初被 N4 缩成 `IMG_5079`。修正工程交接后，同一句话的初查和换词复查都命中了完整文件名，仅返回该原片。N4 读回 8 帧，核实三把剪刀完整展开的窗口为 1.505–4.498 秒，距用户要求的 4 秒还差约 1.007 秒。工作台返回了缺口，前后的 V1 修订均为 `d91438f7`，轨道摘要相同。另一次重放把举入、展开和稳定展示作为完整动作，返回 0–4.498 秒，并说明完全展开后只有约 3.09 秒。两次都从同一指定原片取帧。[实际检索词、帧时码与版本](evidence/oc07.json)

OC-09 和 OC-10 的上游参考工程还需要 `IMG_5079..MP4` 当前发布版本至少连续 4 秒的 N4 单画面查证。缺少该历史时，可以用基线 profile 的副本打开隔离工程，向 OpenCut 发送「只预览。给第 1 段找长度至少 4 秒的产品外观画面。我想用 IMG_5079..MP4 中双手把带刀套的三把厨房剪刀展开成扇形、展示不同配色的镜头。请实际看帧并告诉我可用原片区间。」等工作台返回符合时长的实际源区间，使用同一隔离素材库重放用例。复测时该镜头经 N4 核验为 0.498–4.498 秒。
