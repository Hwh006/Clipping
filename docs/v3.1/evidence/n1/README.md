# N1 素材解析、详情和评测证据

2026-11-25。开发前的本地基线为 Classic `84ac2a4`、OpenFilm `a98cb0f`。本页记录 T07–T09 和 T23 的 N1 部分。

## 已执行

| 检查 | 样本与观察 |
| --- | --- |
| 源帧复核 | 实际生产采样器输出源帧时间戳。剪鸡样本在 4.003333 秒刀尖接近后退出，至 8.005 秒能辨认切口，12.508333–15.01 秒鸡身翻开。参见[起效对照](./cooking-onset.jpg)和[完整动作](./cooking-action.jpg)。 |
| 收纳动作与陈列 | 2.52 秒中位空出，4.031667 秒紫色剪刀返回，5.508333 秒手离开，至 6.583333 秒保持三把并列。参见[取放与陈列源帧](./storage.jpg)。 |
| 保留样本 | 包装盒内一把黄色剪刀，2.501667 秒已能同时辨认绿色和黄色剪刀，4.503333 秒三把并列。参见[数量对照](./display-count.jpg)。 |
| 素材引擎 | `ad-media.test.mjs` 和 `media-rules.test.mjs` 使用仓库 FFmpeg、FFprobe 与隔离库。见 [SQLite 发布回执与计数](./publication.json)。覆盖失败发布的事务回滚、绑定变更、旧发布保留、重试沿用同一快照、空结果和历史预览。专测另核对 V3.1 对额外证据字段、非法区间、错序和件数的拒绝。 |
| Classic 索引接线 | `ad-v03-index.test.mjs` 通过实际 API 入口执行上传、绑定、索引发布、查询、写回和取帧，使用固定模型回包。检查数据库段记录与详情读回各自为未知和单件。 |
| AC01　详情及原片 | 隔离 Chrome 打开[操作演示](./demo.png)与[产品展示](./display.png)。以固定解析回包配真实原片，剪鸡样本逐项核对视频类型、商品、规格、全片描述、六项维度和段落时码。[剪鸡](./demo-player.png)从 8.005 秒播放，[盒装陈列](./display-player.png)从 2.501667 秒播放。实际字段、冻结规则、原片指纹和解码尺寸见[运行记录](./browser.json)与[录屏](./detail-review.webm)。 |
| AC02　两种共同视角和独立标签 | 剪鸡原片 8.005 秒可见盘和鸡身正面以及上表面，采用「正面俯拍」；收纳板 4.031667 秒可见正面、右侧面和顶面，采用「右前方俯拍」。包装样本只向详情提供「正面」「俯拍」两个独立标签，界面分别显示。三次解析均使用人工依据源帧固定的模型回包，测试覆盖同帧组合与独立证据的展示。[剪鸡源帧](./cooking-action.jpg) · [收纳源帧](./storage.jpg) · [收纳视角详情](./storage-demo.png) · [独立角度详情](./display.png) |
| AC03　同片按上传类型解析 | `IMG_1886.MP4` 源指纹为 `d266a8430a33f6a8675a8b8d3c262ba3531bc3beaab01e9bf192946338c43032`。中段取下紫剪后挂回，5.508333 秒起手离开、三把并列。T09 以「操作演示」上传并呈现「取放」，T24 从空库以「产品展示」上传同片，呈现「摆拍」。两次均来自实际索引发布，使用对应类别冻结的规则和固定模型回包。[操作类来源与字段](./browser.json) · [操作类详情](./storage-demo.png) · [展示类受理与源区间](../T24/browser.json) · [展示类详情](../T24/storage-display.png) |
| AC04　旧库无类型 | 从历史备份 SQLite 的一致性副本读取 `IMG_1886.MP4`，原行上传类型为 NULL、旧发布指针仍指向 `1569efb9-4e22-476c-96bc-e2b944cac55f`。详情显示「未分类」并保留旧标签，Chrome 从原片实际解码、播放。[旧记录、字段及播放时码](./historical.json) · [详情](./historical.png) · [播放录屏](./historical-replay.webm) |
| Promptfoo 适配 | Promptfoo 0.126.0 对 baseline 和 current 两份配置均执行 `validate config`。两份评测 schema 与运行时代码逐字段相同。确定性校准和双版本请求的 4 项测试通过，覆盖完整动作、混入准备、拆分结果、额外证据字段、Markdown 围栏、把部件计为多件和未知数量。 |

[评测输入与四组用例](../../../../script/evals/n1/samples.json)记录源指纹、时长、时码和产品判据。商品档案来自备份库已发布的受理快照，其中 SKU 名为「导入测试批次（规格待核对）」。候选模型只收到商品快照、冻结规则、原片帧和源时码。观察判据只传给断言和独立评分模型。

[历史库迁移比对](./migration.json)读取历史备份的 SQLite 一致性副本。28 份资产、421 个旧片段和 165 个解析记录在连续两次打开时，原始身份、已发布指针、区间和受理快照的指纹一致；新展示数量字段只创建一次。

## 真实模型执行状态

AC52 的 N1 双供应商路由已实际运行。在隔离配置中分别选择 Codex 与 DeepSeek，经 Classic 的上传、绑定和解析任务向两家模型提交同一段程序生成的 2 秒色卡。两次使用各自绑定时的服务及配置修订，均首次成功发布。Codex 使用 `gpt-5.6-luna`，DeepSeek 使用 `deepseek-flash`；实际源帧均为 0、0.5、1、1.5、1.875 秒，两者发布的产品展示段均为单件。[模型、配置修订、真实索引与发布回执](./synthetic-providers.json)

T23 已用三条指定实拍素材完成 Codex 同样本对照和独立评分。v6 基线和生产 v7 各通过 2/4，两条展示类用例通过，两条操作类均未能准确给出完整动作区间。实验 v8 通过 1/4，加图内源时码通过 0/4，该轮沿用 v7。之后的 v9 实拍复测见[后续记录](../codex-followup/README.md)。详见[逐原片时码、四轮完整回包和评分](./codex-ab/README.md)。本次授权仅覆盖 Codex。

## 复现

从 Classic 仓库根目录运行。将三条带原文件名的独立原片副本放在 `N1_MEDIA_DIR`，样本指纹与目录中的 `samples.json` 对齐。`PATH` 需要可运行 FFmpeg 和 FFprobe。浏览器验证需要另一个隔离开发服务，`OPENCUT_AD_ORIGIN` 指向该服务。

```sh
node --test script/evals/n1/assertion.test.mjs
node --test skills/registry.test.mjs script/ad-v03-index.test.mjs
node script/evals/n1/browser.mjs
N1_HISTORICAL_ROOT=/path/to/ad-library-backup node script/evals/n1/browser.mjs
node --env-file=apps/web/.env.local script/evals/n1/synthetic-providers.mjs
N1_VARIANT=baseline promptfoo validate config -c script/evals/n1/promptfooconfig.mjs
N1_VARIANT=current promptfoo validate config -c script/evals/n1/promptfooconfig.mjs
```

双跑使用同一组原片、商品快照、被测模型和独立评分模型。两轮分别设置 `N1_VARIANT=baseline` 与 `N1_VARIANT=current`。被测模型由 `N1_MODEL` 指定，默认 Codex `gpt-5.6-luna`。独立评分模型由 `N1_GRADER` 指定，默认 Codex `gpt-5.6-sol`。执行命令为 `promptfoo eval -c script/evals/n1/promptfooconfig.mjs -o <本轮独立结果.json> --no-cache --no-share`。每个回包记录源指纹、实际帧集指纹、时码和规则 ID。
