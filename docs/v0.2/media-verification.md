# V0.2 素材预处理、查片与加入剪辑验收

实测使用临时 SQLite 库、项目隔离策略、FFmpeg/FFprobe 和 Chrome。识别来源有两种。厨房剪刀实拍由本机已登录的 Codex 调用 `gpt-5.6-luna`，仅提交选定样片的 JPEG 抽帧。故障、乱序和固定分类由测试输入控制，以便精确重复。浏览器回归把已记录的实拍模型响应交给真正的发布服务裁片，再从素材详情、查找与项目存储读回。

## 逐项结果

| 检查 | 实测结果与证据 |
| --- | --- |
| C13.1 | Chrome 两次选择「更多媒体操作 → 上传操作演示／上传产品展示」，选择「稍后绑定」。数据库记录各自类别，两个原片的 SKU、最新作业均为空。故意延迟素材列表刷新后，浏览器从已写入的本地原片 ID 读取并绑定，单次上传只产生一条原片，类别保留。 [强制延迟后的绑定回执](evidence/media/binding-race.json) 真实浏览器工程 108ac007 显式绑定 IMG_5707，正式 Luna 作业首次完成，发布与作业 ID 相同，绑定修订为 1。 [正式作业与冻结规则](evidence/media/live-publication.json) |
| C13.2 | 同时登记两条同类别原片，取回两个不同 assetId、jobRef 和自己的片段记录，规则表只有一行。单独改变 SKU、类别、SKU 描述和模型配置后取得不同规则键。 |
| C13.3 | 规则保存商品与 SKU、功能和卖点观察重点、分段要求、标签要求、选取与截取条件。API 替身在实际模型请求 JSON 中检查规则与抽帧；本机 Codex 以相同上下文的提示与 JPEG 识别厨房剪刀。查片读回该发布的选取条件，加入剪辑使用 clip_inspect 复核仍可用的片段和源区间。 |
| C14.1 | 合成 5.3 秒原片发出 0、0.5、…、5 与 5.2 秒真实末帧，同一请求含图片与全部源时码；1/600 秒时基的不等间隔视频按原始显示时间归格。实拍序列逐帧复核见「采样与实拍」。 |
| C14.2 | 从 IMG_1880.MOV 原片 4.75 秒处截得 7.266667 秒的跨界样本。剪具约在样本 1.80 秒首次接触花梗，连续两次剪落花朵，最后一朵 6.80 秒落定。新规则下 Luna 返回单个 2.00–7.233333 秒操作段，包含两次可见结果，跨过 4 秒处。实际发布预览中也能分别解码出两次分离和落碗。 [新版详情播放](evidence/media/boundaries/verified-play.png) · [已发布短片取帧](evidence/media/boundaries/published-results.jpg) · [短片与 FFprobe 回执](evidence/media/boundaries/published-cut.json) · [真实模型输出](evidence/media/boundaries/verified-action.json) · [动作开始](evidence/media/boundaries/entry.jpg) · [第一次落碗](evidence/media/boundaries/result1.jpg) · [第二次落碗](evidence/media/boundaries/result2.jpg) |
| C14.3 | 产品资料提供「承重 100 公斤」，修订规则处理的跨界与遮挡样本均未将承重写成画面证据。3 秒遮挡样本的 0–1 秒为问题区间，整片无可采用候选。IMG_5707 的独立陈列样本在 2.8–3.451678 秒手部遮挡，发布候选避开该段。 [遮挡原画面](evidence/media/obscured-frames.jpg) · [新版模型输出](evidence/media/boundaries/verified-obscuration.json) · [陈列样本](evidence/media/display.json) |
| C14.4 | 负起点、反序、越界出点与第二个预览文件不可解码四种故障均单独注入，每次发布检查失败后仍读取旧版。85.971667 秒原片的 173 张 JPEG 已由真实 gpt-5.6-luna 在单次请求内处理完成。用户确认每端容差 1 秒、必须保留可见结果并排除遮挡。新版短样本起点偏差 0.20 秒，终点偏差 0.433333 秒，两次落碗都在可用范围内。遮挡样本的所有问题区间均无候选。 [长片容量](evidence/media/long.json) · [独立标定](evidence/media/boundaries/reference.json) · [自动对照](../../script/ad-media-v02-boundaries.test.mjs) |
| C15.1 | 第一段已生成而第二段等待时，查片只返回旧发布；第二段文件损坏后再次查询仍只有旧发布。原片详情失败图标可查看错误，重新解析键发送新的请求 ID。Chrome 中实际点击失败图标读回错误、再点击重试，取得与失败作业不同的新 jobRef，SQLite 中旧发布继续存在。 [失败与重试](evidence/media/retry.png) |
| C15.2 | 第一次发布有片段，再次成功发布零片段。重开素材服务读取新的 publishedRunId，查询结果为 empty，候选为空。详情状态文案为「已处理，无可用片段」。 |
| C15.3 | 分别控制改绑和同 SKU 的任务逆序完成，最后返回的旧回调不能覆盖最新发布。改绑后 A 的候选和覆盖随即退出。 |
| C15.4 | 持续模拟 504 临时超时，在第一次失败后关停并重开 worker。最终历史记录保留 6 条尝试及起止时间；另一次前两次失败、第三次成功，只有一条发布片段。 |
| C15.5 | 首次处理使用未配置的模型，以及已发布素材的原片内容被破坏，两种情形均停在失败，分别返回 PROFILE_INVALID 和 MEDIA_UNREADABLE，尝试次数均为 1。 |
| C15.6 | 绑定返回 queued、jobRef 和 published=false；已运行作业收到取消后，立即回执 cancel_requested；允许迟到回调返回，随后查询为 cancelled，未产生新候选。 |
| C16.1 | IMG_5707 在操作演示类别登记，模型识别出四把剪刀的静态展示。搜索「产品展示」能找到实际陈列的片段。另一 SKU 或排除此原片的项目查询不到该原片，其覆盖统计也排除了原片。 |
| C16.2 | 旧／新叫法分别查询「拍摄景别/近景」「景别/近景」「拍摄俯仰/平视」「俯仰/平视」得到相同片段 ID 集；每维只存一种，同片新的「颜色/青绿色」被保留。旧发布读回同样归并。 |
| C16.3 | 更新 SKU 描述后新视频使用新规则。受影响清单对原片去重，检查确认前作业数量和旧发布，新片和其他 SKU 不在清单。确认后只为清单生成作业。Chrome 在商品管理的规格列表点开受影响入口。确认前两条原片的旧作业仍在，确认后才发起重解析。 [确认前画面](evidence/media/affected.png) |
| C16.4 | 检查 clipId、assetId、skuId、画面类别、源入出点、标签、描述、预览及发布版本。clip_inspect 对有效子区间返回校验范围与发布证据，对越界、错 SKU 及项目排除分别拒绝。 |
| C17.1 | Chrome 的「素材详情 → 可用片段」及「查找片段 → 匹配片段」打开同一段。两处均有画面标签和可解码短片，逐处检查播放时间前进。原片预览独立于片段，片段详情无开场用途选择和定位原片操作。 [素材详情](evidence/media/detail-entry.png) · [查找结果](evidence/media/search-entry.png) · [详情播放](evidence/media/detail-play.png) · [查找播放](evidence/media/search-play.png) |
| C17.2 | 点击「加入剪辑素材」后刷新原工程，从项目 IndexedDB 读取 clipId、SKU、原片 ID、源入出点和媒体引用；逐字段与所选实际片段一致。已保存的 key 指向经过浏览器解码的预览文件。 [播放及导入回执](evidence/media/browser.json) |

## 采样与实拍

四分之一秒预览与原片每 0.1 秒的局部画面用于独立核验。短样本中 1.8 秒剪具首次接触，短暂松开、重新对位后继续操作。4.30 秒第一块花簇分离，4.50 秒已在碗内，约 5.00 秒停定。6.50 秒另一块花簇分离，6.70 秒已在碗中，6.80 秒停定。前后是同一持续剪切任务；刀刃调整和第一块花簇的弹动没有产生新的独立落碗结果。[原片局部图一](evidence/media/boundaries/entry.jpg) · [原片局部图二](evidence/media/boundaries/result1.jpg) · [原片局部图三](evidence/media/boundaries/result2.jpg)

旧规则曾给持续剪切加一条重叠的静态展示。试行「每个结果分别截取」又把 4.8–5.9 秒错报为第二次落碗。这两个输出原样留存。修订后的规则按商品、对象、用途和动作是否持续确定区间，区分结果发生与同一结果的移动、回弹或停留；移动到徒手动作或商品离场时另判断。真实模型将剪切合并为一条动作区间，未再把使用中的剪具作为静态展示。[早期重叠候选](evidence/media/crossing.json) · [试行时多报的结果](evidence/media/boundaries/early-repeated-action.json) · [修订后结果](evidence/media/boundaries/verified-action.json)

长片检查验证这一条 85.971667 秒实拍的单次传输和返回。长片的初次输出把 55 秒后端碗及食材画面归为产品展示，该错误留在原始响应。该记录用于容量验收；目前 ±1 秒边界与结果可见性的逐帧实测范围为上述标定短样本。其他片长和其他拍摄题材的模型质量需分别评测。

正式模型输入在运输层始终是一串 JPEG 加对应时码。长片及末尾不足一格的独立核验工具另由 FFprobe 获得原片各帧的显示时间，按时间格计算源帧编号，再独立按编号解码。检查模型采样与独立解码的 JPEG 内容逐字节一致，记录各帧的 SHA-256。 [采样清单](evidence/media/frames.json)

## 复跑

从并列放置两个仓库的工作区执行，Node 需支持 node:sqlite，浏览器脚本使用本机 Chrome。源目录是实拍夹具「剪辑项目/assets」。浏览器回归将所有素材请求导向临时库的真实接口。

```sh
PATH="$PWD/OpenFilm-Ads/packages/openfilm/.dev/tools/bin:$PATH" node --test OpenFilm-Ads/packages/openfilm/studio/server/ad-media.test.mjs
node --test OpenCut-classic/script/ad-media-v02-boundaries.test.mjs
OPENCUT_V02_SOURCE_DIR="$source_dir" node OpenCut-classic/script/ad-media-v02-browser.mjs
OPENCUT_V02_FRAME_REPORT="$report_path" node OpenCut-classic/script/ad-media-v02-frames.mjs "$source_dir/使用/IMG_1880.MOV" "$source_dir/展示/IMG_5707.MP4" "$crossing_sample"
```

跨界样本按原片 4.75 秒开始、持续 7.25 秒、宽 480、高等比、H.264 重新编码。浏览器脚本包含相同的剪取命令。遮挡样本使用原片开头 3 秒。复跑浏览器使用随仓库保存的实拍模型响应，后续任何模型质量重评应另记新的模型结果。全流程浏览器如需以真实模型从首次上传到发布，可使用 [setupLiveMediaProject](../../script/ad-media-live-setup.mjs)，传入新页面、隔离服务和 SQLite 路径；它校验指定 IMG_5707.MP4 的文件指纹，从界面登记后单独绑定并等待实际作业终态。
