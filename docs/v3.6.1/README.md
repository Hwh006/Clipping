# OpenCut Classic V3.6.1 音频生成与原声

开发分支 `codex/v3.6.1-audio`，起点为 V3.6 的 `6b0e7ff1`。需求以[音频生成与原声 PRD](../v3.6/音频生成与原声_PRD.md)为准，原调研和样例见[音频技术核查记录](../v3.6/音频技术核查记录.md)。

## 开发与配置

先在仓库根目录运行 `bun install --frozen-lockfile`。独立工作区首次启动时按 `apps/web/.env.example` 配置 Web 环境，然后从 `apps/web` 运行 `bun run dev --hostname 127.0.0.1 --port 3136`。在编辑器的「设置 → AI 服务」配置百炼 API Key 和对应地域。运行环境已有 `DASHSCOPE_API_KEY` 时可以复用，界面保存的 Key 优先。使用其他端口会切换浏览器本地项目库，需在同一浏览器来源打开旧工程才能验证兼容。

## 关键实现与验收

- 音色取官方实时合成目录的 48 项，卡片通过官方音频地址在线播放预设。音色增删、描述或试听地址变化时，以官方实时目录为依据更新 `rust/ad-script/audio/voices.ts`。生成采用 `qwen3-tts-flash-realtime`，将同一会话的 PCM 音频块按序封装成 WAV，工程保存本地文件和来源。 [千问实时音色目录](https://help.aliyun.com/zh/model-studio/qwen-tts-voice-list) · [实时接口](https://help.aliyun.com/zh/model-studio/interactive-process-of-qwen-tts-realtime-synthesis)
- 字幕时间采用 `qwen3-asr-flash-filetrans`。识别使用百炼临时私有文件存储，地址按服务侧生命周期到期，工程继续使用本地 WAV。无法可靠映射的字幕保留确认稿及文本范围，按相邻可靠时码给可用间隔分配临时时间。没有有效间隔时保留为待处理项。 [文件识别接口](https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference) · [百炼临时存储](https://help.aliyun.com/zh/model-studio/get-temporary-file-url/)
- 运行时根据识别结果和文本匹配检测异常。PRD 的 0.2 秒标准以独立人工标注逐卡验收，还需记录哪些超差能被自动识别。已有技术记录的非实时配音样本不计入本版本的实时端到端验收。
- 既有时间线中的视频保持原有声音行为。新加入的视频按音轨检测结果生成独立原声。编辑或替换画面、生成配音、重开项目和导出时，检查独立原声、配音和背景音乐各自可读取和编辑。

## 本轮回归

- Web 类型检查通过。加载仓库的 WASM 测试适配后，全量测试 643 项通过，5 个失败用例在 V3.6 基线均可复现。
- Chrome 使用固定配音回包验证手动生成、原项目和播放头归属、重开播放及导出。用真实带音轨和无音轨视频验证原声识别、独立上轨、撤销、重开及导出。使用已保存字幕范围验证待补字幕的定位、编辑、重叠拦截及重开。
- Agent 固定回包流程见 `script/evals/v361-production-audio.mjs`。覆盖首次配音失败后一次重试、字幕重对齐保留可靠时间、按已编辑字幕另存视频、保存旧版，以及新版本保留背景音乐和独立原声。V3.6 固定回包协同回归通过。
- 当前 Agent 配音入口随视频制作或按字幕重制任务运行。聊天中的独立只配音入口尚未接入。原画面区间无法覆盖新口播且用户未授权换片时，保留原版并报告时长缺口。真实百炼生成、字级识别和人工标注的逐卡 0.2 秒精度仍待验收。
