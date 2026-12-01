# OpenCut V3.5 工作台验收

测试对照 [V3.5 PRD](prd.md) 和 [OpenCut V3.5 Agent 对话与工具评测用例](https://chatgpt.com/space/page_5e91097a74c481918a4c95974024f271)。开发基线为 V3.4.1 的 `3aa4e3fc`，功能和复测修订在分支 `codex/v3.5-project-agent`。

## 执行环境与判定

测试在本机 Next.js 工作台、独立素材服务数据库和隔离 Chrome profile 中进行，使用用例确认的原稿和 8 条已发布实拍。起跑数据包含已有稿件、已编排的保存版、必要的历史查片记录或待答检查点。每次新查片均由 OpenCut 的 N4 和素材服务完成。测试端通过普通聊天输入框发送用户原话，接收 Pi 的回复，再读回工作台的版本、轨道或任务状态。手动拖轨和指定的故障注入单独标记。模型走本机 Codex 的 `gpt-5.6-sol`，浏览器为 Chrome 158，Pi Coding Agent SDK 为锁文件中的 `1.1.0`。

同一用例按具体分支判定。写入需要能回读保存版本、受影响对象和范围。查询、预览及冲突需要能核对实际状态。遇到模型已回复而轨道或待办与预期不符的情况，按工程结果记。证据中的耗时包含本机等待。本轮统计的 token 来自外层 Pi 模型调用，N4 内部推理属于独立调用。

## 实测读取量

以下为本机各一次完整会话回合。浏览器耗时从发送到最终答复。工具字节数取 Pi 会话的回执计数，token 列包含缓存输入、未缓存输入及输出的跨轮合计。预览耗时包括等待真实 N4。样本可用于定位开销，尚不足以确定延迟上限。

| 工作台请求 | 工具调用 | 回执字节 | 浏览器耗时 | Pi 记录 token |
| --- | ---: | ---: | ---: | ---: |
| OC-03 定位弹簧助力段 | 1 | 740 | 15.8 秒 | 38,136 |
| OC-03 沿已定位段解释实际选片 | 2 | 2,811 | 25.0 秒 | 59,868 |
| OC-02 对照手改工作轨与 V1 的同一秒 | 6 | 3,786 | 51.5 秒 | 143,165 |
| OC-07 定位并实帧查证新特写，返回预览 | 3 | 3,314 | 107.0 秒 | 80,628 |

在工作台另问“只读当前查片规则。它怎样核对素材里的动作是否真正完成？请给出使用的规则及其版本。”，Pi 依次使用 `project_constrain`、`rule_list`、`rule_read`。最后一步通过 SDK 原生 `read` 返回登记的 `selection-search` 规则；答复引用该资源的版本指纹，查询前后成片和轨道相同。[定位和追问回执](evidence/oc02-04.json) · [预览、故障分支和原生读取回执](evidence/oc07.json)

## 复现入口

从仓库根目录运行下列命令，第二个参数指向本轮的证据文件。OC-05 使用 `OC-05A` 和 `OC-05B` 分别重放两个起跑状态。

```sh
node script/evals/v35-workbench.mjs OC-02 /tmp/opencut-oc02.ndjson
```

| 环境变量 | 取值 |
| --- | --- |
| `OPENCUT_AD_ORIGIN` | 正在运行的隔离版 OpenCut 服务所在的本机 HTTP origin |
| `OPENCUT_FIXTURE_ORIGIN` | 基线浏览器数据及 OPFS 所属的原始 origin，测试代理保留此归属，将工作台请求送至测试服务 |
| `OPENCUT_FIXTURE_PROJECT` | 隔离 profile 中带有成片、会话与采用稿记录的起跑工程 ID |
| `OPENCUT_FIXTURE_PROFILE` | 供复制使用的 Chrome 基线目录 |
| `OPENCUT_LIBRARY_DB` | 包含上述 8 条视频、发布索引与历史查证的素材 SQLite 副本，原片位于该副本的 media 目录 |
| `OPENCUT_PLAYWRIGHT_MODULE` | 可选，指向本机安装的 playwright-core |

素材权限、历史查证和实际工程都属于起跑数据。只有源码的 checkout 还需提供相应测试数据，并配置本机模型与 Chrome。入口会为普通重放复制独立 profile。在 OC-07 使用 `OPENCUT_V35_FAULTS=1` 追加候选干扰文字和超时变体，使用 `OPENCUT_V35_RULES=1` 加跑工作台现行规则读取。其余变体的具体输入、状态与回执见对应证据。
