# OpenCut Agent 能力索引

意图识别后，从以下入口查找与当前请求相关的 Skill 和工具。

## Skill 在哪里

从 [Skill 注册表](../../../skills/registry.mjs#L45) 查看已登记的能力和说明。按登记名称查找 [Skill 正文及引用规则的加载入口](../../../skills/registry.mjs#L69)。

| 登记名称 | 能力 | 正文位置 |
| --- | --- | --- |
| `ad-copy` | 口播文案拟写或优化 | [SKILL.md](../../../skills/ad-copy/SKILL.md) |
| `storyboard` | 文案分段与画面需求分析 | [SKILL.md](../../../skills/storyboard/SKILL.md) |
| `clip-selection` | 查片、选段与初剪 | [SKILL.md](../../../skills/clip-selection/SKILL.md) |

素材入库由工作台触发 N1 工作流。解析服务按上传类型加载并冻结[视频预处理规则](../../../script/ad-library/video-preprocessing/README.md)。

## 工具在哪里

在宿主随本次请求提供的工具声明中查看可调用工具。Codex 通道通过 `active_tools` 提供工具名、用途和参数结构。使用工具时查看其调用边界和参数要求。

工程入口可查 [业务工具注册表](../../../rust/ad-script/tool-registry.ts#L129)、[工作台工具声明](../../../apps/web/src/app/api/ad-runtime/pi/route.ts#L164)和[段内查片工具声明](../../../apps/web/src/lib/ad-runtime/pi/segment.ts#L56)。
