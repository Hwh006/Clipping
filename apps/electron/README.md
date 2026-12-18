# Clipping 0.4.1 桌面测试版

桌面端与 Web 版共用 Next.js 编辑器、时间线和 AI 工作台。安装包内置 Node.js、FFmpeg 和 FFprobe。手动剪辑不要求配置模型。使用 Codex 需要在本机安装和登录 Codex CLI。在线配音、识别和模型调用仍需配置相应服务。

## 同时编辑多个项目

在「全部项目」新建或打开工程。顶部标签栏的加号回到项目列表，编辑器内项目名旁的加号直接新建工程。点击当前工程名可改名。每个工程只打开一个标签，两个同名工程会显示序号。切换会暂停原工程的预览，保留页面和编辑状态。标签上会提示 AI 处理和导出状态。

- 左右拖动标签排序，中键或 × 关闭，右键可关闭其他、右侧或全部标签。
- Windows 用 Ctrl，Mac 用 ⌘。配合 T 打开项目列表，W 关闭当前项目，Shift+T 恢复刚关闭的项目，1 到 8 按位置选择，9 选择最后一个。Ctrl+Tab 或 Ctrl+Shift+Tab 循环切换。
- 关闭前会等待保存。遇到其他标签或后台任务已修改磁盘数据，应用会拒绝覆盖。选择放弃更改会丢失该标签尚未写入的内容。
- 正常退出会记住标签顺序和当前工程。重启后按需加载其他标签。进行中的 AI 和导出任务不会随标签恢复。

右侧文件夹按钮打开工程目录。每个项目在自己的文件夹下保存 `project.json` 和 `Media/`。素材库另存于 `Workspace/AdLibrary`，对话、任务和偏好还依赖应用的 Chromium 配置。仅复制项目文件夹不能迁移完整工作台。备份时先退出应用，再复制整个应用数据目录，注意保护其中的 AI 服务设置。

| 平台 | 正式版默认应用数据目录 | 安装包 |
| --- | --- | --- |
| Windows x64 | `%APPDATA%\Clipping` | NSIS 安装程序 |
| Apple Silicon macOS | `~/Library/Application Support/Clipping` | DMG 和 ZIP |

开发版使用独立的 `Clipping Dev` 目录。项目不会从原浏览器自动复制过来。Web 版的启动和存储方式见[主说明](../../README.md)。

## 导出

桌面版手动导出和对话触发的 MP4 导出会打开系统保存框。Rust 辅助程序按实际画幅和帧率试编码，Mac 尝试 VideoToolbox，Windows 按顺序尝试 NVENC、QSV、AMF、Media Foundation，均不可用时选用 libx264。画面由共用渲染器生成，逐帧交给 FFmpeg，音频仍先在内存中混合。导出完成后会抽查解码再替换目标文件。中途设备出错需要重新导出。WebM、MCP 的缓冲区导出和普通 Web 版保留已有流程。

## 开发与构建

在目标平台上准备 Node.js 22.22+（含 npm）、Bun 1.2.18 和 Rust stable。Mac 使用原生 ARM64 终端与 Xcode 命令行工具，Windows 使用 x64 Rust 及其链接工具。首次构建需要联网下载已固定版本的工具。开始前在仓库根目录执行以下命令。

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

开发命令会构建本地服务并启动桌面窗口。只改窗口代码时，已有构建可用 `node apps/electron/build.mjs start --prepared` 快速启动。桌面版和 Web 版构建都使用 `apps/web/.next`，请依次构建。安装包生成命令为 `bun run build:desktop`，产物在 `apps/electron/release/`。

本地服务只绑定回环地址，正式版使用 39841，开发版使用 39842。每次启动通过进程间通道协商密钥，以保持对话存储来源稳定。端口冲突时需释放相应端口后重试。应用会拒绝未授权的浏览器请求。

## 验证与分发

```sh
node apps/electron/build.mjs prepare
cargo test --locked -p clipping-encoder
bun run test:desktop
node apps/electron/scripts/verify.mjs
node apps/electron/test/workbench.mjs
node apps/electron/build.mjs package --prepared
```

设置 `FFMPEG_PATH` 和 `CLIPPING_ENCODER_PATH` 指向 `.stage/resources/runtime/` 中对应的绝对路径可启用原生编码集成测试。工作台测试使用临时配置，创建三个项目、导入测试片、检查标签交互、重启后导出并验证画面和音频。可将打包后的可执行文件绝对路径作为参数传给 `workbench.mjs`，测试时需退出同一版本的客户端。

## 更新与发布

从 0.4.1 起，安装版启动 15 秒后自动检查一次 [GitHub Releases](https://github.com/Hwh006/Clipping/releases)，之后每 6 小时再查一次。点击标签栏右侧的「检查更新」可立即查询，悬停可查看当前版本。检查只读取公开正式版，无需登录 GitHub 或配置更新服务器。离线时可继续工作，联网后点击「重试更新」。开发模式和 Web 版不运行桌面更新器。

- 0.4.0 用户需要手动升级一次。没有正式签名的 Windows 版和使用临时签名的 Mac 版会在标签栏显示「发现新版」。点击后前往对应版本的 GitHub 页面，Windows x64 选 EXE，Apple Silicon 选 DMG。请先保存项目并退出应用，再安装。保留原有应用数据目录。
- 已配置正式签名的版本允许确认后在后台下载。下载完成后点击「重启更新」并确认才会安装。重启前会等待所有已打开的项目保存并记录标签顺序。任一项目仍在导出、执行 AI 任务或保存失败都会取消重启。正常退出不会触发安装。

### 维护者发版

1. 更新根目录、`apps/web` 和 `apps/electron` 的 `package.json` 版本号，运行 `bun install` 同步 `bun.lock`，提交并推送代码。日常 Web 部署不会触发桌面更新。
2. 在 GitHub Actions 手动运行 [Clipping Desktop](../../.github/workflows/desktop.yml) 可验证 Windows x64 和 macOS ARM64 测试包。手动运行只生成工作流产物，不读取签名密钥或发布版本。
3. 确认可以公开发布后，在要发布的提交上创建并推送等于版本号的 `vX.Y.Z` 标签。例如版本为 0.4.1 时运行 `git tag v0.4.1` 和 `git push origin v0.4.1`。在 `Hwh006/Clipping` 仓库中，这会自动构建两个平台，验证安装包和更新清单，将文件上传至同一个草稿并核对 GitHub 记录的 SHA-256，验证通过后公开发布。请勿提前创建同名 Release。上传中断时保留草稿，排查并处理草稿后再重试。
4. 确认正式 Release 中有 Windows EXE 和 `latest.yml`、Mac DMG、ZIP 和 `latest-mac.yml`、构建生成的分块文件及两份 SHA-256 清单。保留旧版文件以支持差分更新。在旧版客户端中手动检查，验证新的版本号和对应的下载入口。

工作流发布使用 GitHub 自带的 `GITHUB_TOKEN`，客户端不需要令牌。按平台在 GitHub Actions 的仓库 Secrets 中配置签名，每个平台的配置可整体留空，部分填写会阻止发布。

| 平台 | 签名设置 |
| --- | --- |
| Windows | `WIN_CSC_LINK`（Base64 编码的 PFX）、`WIN_CSC_KEY_PASSWORD`、`WIN_PUBLISHER_NAME`（与签名证书的 CN 或主体名称一致） |
| Apple Silicon | `CSC_LINK`（Base64 编码的 Developer ID Application P12）、`CSC_KEY_PASSWORD`、`APPLE_TEAM_ID`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` |

正式签名启用后应保持发布者身份稳定。发布前请核对第三方许可与源码分发材料。运行时目录包含 Node、FFmpeg 和 FFprobe 发行来源及许可证。

实现参考 OpenFilm v0.5.7 的[多项目标签](https://github.com/openfilm/openfilm/blob/v0.5.7/apps/desktop/src/tabs.mjs)、[打包流程](https://github.com/openfilm/openfilm/blob/v0.5.7/apps/desktop/scripts/release.mjs)与[编码器选择](https://github.com/openfilm/openfilm/blob/v0.5.7/packages/openfilm/src/encoders.mjs)。Clipping 使用自己的工程结构和渲染器，原有素材引擎的许可随包保留。
