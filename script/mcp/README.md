# OpenCut MCP Server

让本机 Agent 通过 stdio 接入 OpenCut。支持连入正在编辑的工程，也可以由 MCP 进程启动独立的 Chrome 工作区。两种方式都使用现有的 Web 工作台、工程存储、剪辑 Agent 和渲染器。

## 在 WorkBuddy 使用当前工程

在仓库根目录执行一次 `node script/mcp/setup-workbuddy.mjs`，生成本机的 [WorkBuddy 项目级配置](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide) `.workbuddy/mcp.json`。它记录本仓库的绝对路径，默认工作台地址为 `http://127.0.0.1:3101`，可将其他本机地址作为参数传入。脚本不会覆盖已有文件，也不会改动全局设置或信任列表。

在 WorkBuddy 中打开这个仓库。若客户端提示信任，请先核对服务入口。工作台和 MCP 服务就绪后，直接要求 WorkBuddy「通过 OpenCut 读取当前工程和时间线，先不要修改」。客户端启动服务后会自动连接，后续无需重复录入。关闭服务可在 WorkBuddy 的连接器管理中操作。

## 接入正在编辑的工程

1. 按[仓库快速开始](../../README.md#快速开始)准备 Node.js 22.22 或更高版本、Bun、Chrome 和依赖。已安装旧依赖的工作区先在仓库根目录运行 `bun install --frozen-lockfile`。在 `apps/web` 运行 `bun run dev --hostname 127.0.0.1 --port 3101`，保持 Web 服务运行。
2. 在 Chrome 访问 [项目列表](http://127.0.0.1:3101/projects)，打开要编辑的工程。需要 AI 制作时先按[配置 AI 服务](../../README.md#配置-ai-服务)设置对话模型、配音和识别服务。原片探测和抽帧需要 `ffmpeg` 和 `ffprobe`。
3. 把[示例配置](mcp.example.json)合并到支持 `mcpServers` 的客户端。将入口改为本机绝对路径。客户端负责启动进程，其他 stdio 客户端也可以直接使用相同的命令和参数。

```json
{
  "mcpServers": {
    "opencut": {
      "command": "node",
      "args": [
        "F:/opencutclassic/script/mcp/server.mjs",
        "--mode",
        "editor",
        "--origin",
        "http://127.0.0.1:3101"
      ]
    }
  }
}
```

4. 客户端启动 `editor` 服务后，可见的工作台页面会自动连接，页面刷新和服务重启后也会重新发现。两者可以按任意顺序启动。无需在对话框里点按钮或输入配对码。外部 Agent 先调用 `connection_info({})` 核对 `connected`、`projectId` 和 `chatId`。项目列表页尚无选中的工程时，先让 Agent 调用 `project_list` 和 `project_open`。未连接时按 `hint` 检查页面和地址。
5. 只启用可信客户端。连接后它能读取和操作该浏览器工作区内的工程，包括切换工程和使用已配置的 AI 服务。要停止接入，在客户端停用 OpenCut MCP 或结束对应服务进程。页面刷新或断开时不会重放之前的写操作，先查询任务和实际写入结果。

`--origin` 必须与浏览器访问地址完全一致，仅允许本机 HTTP 的 `127.0.0.1` 或 `localhost`，不带路径和末尾斜杠。主机名或端口不同会使用不同的浏览器存储。每个服务进程同时连接一个工作台。打开多个窗口时，先让目标页面可见，确认连接的工程后再写入。切换前台窗口不会抢占已有连接。

Web 服务和 MCP 服务需要用同一本机用户运行。默认通过 `~/.opencut/mcp` 下按访问地址隔离的目录发现服务，自定义 `OPENCUT_MCP_HOME` 时两者必须指向相同的用户私有目录。浏览器通过同源请求领取有效期 2 秒的一次性连接凭据。服务端长期密钥不会发送给浏览器或 Agent。托管 Chrome 仍只连接启动它的服务。

## 后台运行和人工接管

| `--mode` | 运行方式 | 工程所在位置 |
| --- | --- | --- |
| `editor`（默认） | 自动连接已打开的本机工作台 | 用户当前的浏览器配置 |
| `headless` | 首次调用工具时自动启动后台 Chrome | 专用持久化配置 |
| `window` | 自动打开可见的 Chrome，可直接检查和修改工程 | 与相同 `--profile` 的后台模式共享 |

将配置中的 `editor` 改为 `headless` 即可无人值守运行。托管模式默认使用 `--channel chrome` 和 `--profile ~/.opencut/mcp-chrome`。可以追加 `"--profile", "F:/OpenCut/agent-profile"`，使用独立目录。第一次可用 `window` 完成 AI 设置并打开工程，再关闭客户端，换为 `headless`。同一目录同时只供一个 Chrome 实例使用。浏览器工程与日常 Chrome 分开，服务端素材库仍取决于 Web 服务使用的 `OPENCUT_AD_HOME`。

客户端退出时托管 Chrome 一起关闭。长任务请保持客户端和 Web 服务运行。重启后使用同一配置目录和访问地址，重新打开工程、查询回执，再决定是否继续。

## 让 Agent 完成一次剪辑

1. 查 `connection_info` 和 `project_list`。新工程用 `project_create({"name":"试剪"})` 创建，再用 `project_open({"projectId":"P"})` 打开。切换前先处理未发送的草稿、进行中的任务和文件传输。
2. 调用 `project_get_context({"projectId":"P"})` 核对当前 `chatId` 和 `revision`。用 `timeline_get({"projectId":"P","selector":"live"})` 读取工作轨和音轨。
3. 调用 `agent_request`。下例的 P、C、R 分别替换为实际工程 ID、对话 ID 和时间线修订。建议由调用方为每条新消息生成 UUID，便于超时后去重。基于当前时间线修改时带上 `expectedRevision`，提交前工作台会检查修订。

```json
{
  "projectId": "P",
  "chatId": "C",
  "requestId": "bc158dfb-338f-4f44-82f2-2abe97e262b5",
  "expectedRevision": "R",
  "request": "第二段换成剪西兰花的近景，保留字幕和配音定位，保存为新版本。"
}
```

4. `accepted` 表示消息已保存。以同一组 ID 调用 `task_status`，检查每一步的实际结果。

```json
{
  "projectId": "P",
  "chatId": "C",
  "requestId": "bc158dfb-338f-4f44-82f2-2abe97e262b5"
}
```

5. `running` 时继续查询，`waiting` 时从 `steps` 或 `context_get` 读取问题，在同一对话用新的请求 ID 补充。需要暂停整个对话时调用 `worker_control`，携带 `projectId`、`chatId` 和 `action: "pause_all"`。继续或调整单项任务仍通过 `agent_request`。
6. `replied` 只表示已回复。即使返回 `completed`，也应根据 `steps[].delivery`、`project_locate` 和 `timeline_get` 核对实际制成的版本。连接中断时先查原请求，重试同一条消息须复用原 UUID 和原文。换用新 UUID 会产生新消息。

外部委托在工作台标记为「外部 Agent · MCP」。制作、改稿、换镜、字幕、配音定位、版本恢复等沿用主 Agent 的委派、子 Agent 的执行和主 Agent 的回执处理。外部调用方不能指定内部角色，`task_handoff`、`project_edit`、`submit_proposal`、`reflect_current` 等内部工具仅供原有角色使用。

## 本机文件导入与导出

默认关闭通过 MCP 直接读取素材路径和写出成片的功能。按需在客户端的 `args` 数组末尾追加以下参数。输入目录需已存在，输出目录可由服务创建。

```json
[
  "--input-dir", "F:/opencutclassic/verification/ad-workbench",
  "--output-dir", "F:/OpenCut/exports"
]
```

- `connection_info` 中的 `canImport`、`canExport` 表示已配置相应目录。导入用 `asset_upload({"projectId":"P","paths":["kitchen-scissors.mp4"]})`，每次 1–50 个目录内的媒体文件，可附加 `skuId` 和 `category`（操作演示或产品展示）。检查每个文件的 `receipt.value.receipts`。绑定和解析用 `asset_get` 返回的最新 `bindingRevision`，解析任务使用 `jobRef` 查询。
- 按用户明确的导出要求调用 `export_start({"projectId":"P","request":"请导出当前成片","expectedRevision":"R","format":"mp4"})`。先重新读工作轨取得 R。导出保存版时将 `expectedRevision` 换成 `project_locate` 返回的保存版 `ref`，包含 `projectId`、`taskId`、`version`、`sceneId`、`revision`。支持 MP4 和 WebM。
- 两个入口都返回 `transferId`。调用 `transfer_get({"projectId":"P","transferId":"T"})` 查询，导出完成后以 `output.path` 和 `output.bytes` 为准。修订过期时重新核对版本。用 `transfer_cancel` 请求停止，已导入的文件会保留。
- 一个进程同时执行一个文件任务，最近 100 条文件任务记录保留到进程退出。文件通过本机一次性地址传输，导出通过原有渲染校验和文件字节核对后才生成最终文件名。

## 35 个 MCP 工具

具体参数和必填项可通过 MCP 的 `tools/list` 读取。客户端应先检查 `isError`，再读取 `structuredContent` 和业务回执。抽帧图片位于 `content` 的图片项中。

| 用途 | 工具 |
| --- | --- |
| 连接与工程 | `connection_info`、`project_list`、`project_create`、`project_open`、`project_get_context` |
| 委托、进度与暂停 | `agent_request`、`task_status`、`worker_control`、`worker_executions` |
| 上下文与稿件 | `context_get`、`project_slots_get`、`project_memory_list`、`manuscript_get` |
| 分镜、版本与时间线 | `storyboard_get`、`project_locate`、`project_read`、`project_compare`、`timeline_get`、`timeline_edit_list` |
| 商品和原片 | `product_list`、`product_lookup`、`asset_list`、`asset_get`、`asset_usage_get`、`asset_bind`、`asset_process` |
| 片段和解析 | `clip_search`、`clip_inspect`、`get_frames`、`job_get`、`job_cancel` |
| 文件传输 | `asset_upload`、`export_start`、`transfer_get`、`transfer_cancel` |

## 验证

Web 服务就绪后，从仓库根目录运行以下两项检查。脚本使用临时 Chrome 配置，建议 Web 服务也使用独立的测试素材目录。

```bash
node script/mcp/smoke.mjs http://127.0.0.1:3101
node script/mcp/paired-smoke.mjs http://localhost:3101
```

第一项验证 stdio、工具权限、工程切换和跨进程重开。第二项需要独立的测试源，请确保没有日常工作台使用同一个地址。它模拟模型及素材库响应，验证两种启动顺序、服务重启、页面刷新、草稿保护、请求去重、剪辑委派与回报、暂停、导入和浏览器实际渲染 MP4。两项均无需调用付费模型。
