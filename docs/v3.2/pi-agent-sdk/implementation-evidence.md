# Pi SDK 迁移开发与验收记录

## PI-T01 · SDK 和模型接线

2026-11-26，OpenCut 基线 `19ca4c60`，素材库 `a26a0a6f`，Node `24.14.0`、Bun `1.4.3`、Pi `1.1.0`。SDK 及依赖的 Pi 子包锁到同版本。单独固定主包时会解析到不兼容的新版子包，Node 加载 Codemode 导出失败。隔离 Next Turbopack 路由成功加载 SDK 并返回版本与 runtime 入口。

| 验证方式 | 结果 | 证据 |
| --- | --- | --- |
| Pi SDK 固定 SSE 与宿主回执 | 6 项通过。HTTP 实际声明依次为 `[read_scope]`、`[read_followup]`、`[read_followup]`。早发的后阶段工具和内置工具被拒。采用稿中的斜线文本照传。预算、等待、取消、超时和会话释放已注入。 | [固定 SSE 测试](../../../apps/web/src/lib/ad-runtime/pi/session.test.mjs) |
| DeepSeek 固定请求 | 3 项通过。校验路由、工具回执、图像、错误和取消。 | [适配测试](../../../apps/web/src/lib/ad-runtime/pi/model-provider.test.ts) |
| 真实 DeepSeek Flash | 实际模型回合正常。首请求声明唯一探针工具，第二请求用相同调用 ID 携带宿主返回的一张合成 PNG。两次 HTTP 200。模型输出合法 JSON 并识别蓝色及回执标记。 | [现场探针](../../../apps/web/src/lib/ad-runtime/pi/model-live-probe.ts) |
| Codex CLI 0.147.0 | 现有工作台模型适配可读取同类合成图并按 schema 返回。当前 CLI 形态没有已经验证的 Pi 工具流适配，选择该通道时返回原语义执行器作为回退，沿用原模型。 | [模型通道](../../../apps/web/src/lib/ad-runtime/pi/model-provider.ts) |

PI-C01 的 Node 固定接线通过。PI-C12 仍需用工作台 N4 的真实原片证据验证图片回传，也需在工作台验证 Codex 回退。这里的合成图仅覆盖实际模型协议。
