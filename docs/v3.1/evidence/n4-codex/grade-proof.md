# AC79 · 304 牌号证据补充验证

已用 Codex `gpt-5.6-luna` 从素材入库跑到 N4 查片。两张供应商的公开实物照片分别做成 3 秒静止短片，用于通过现有视频采样和区间回执。产品规格取自对应的供应商公开资料。项目原厨房剪刀商品档案列出的是 420J2。

| 样本 | 镜头条件 | 实际取帧及结论 |
| --- | --- | --- |
| AS ONE 的 LLG 9204232 剪刀，资料列 SUS304 | 清楚展示刀身、刀尖、铰接处 | 读取 0、1.5、2.875 秒。画面可核对银色金属刀身、一尖一钝和中间的铰接螺钉，采用 0–3 秒。[商品资料](https://www.axel-gl.com/en/asone/d/4-4775-02/) |
| 同一把剪刀、同一张照片 | 必须读清剪刀本体的 SUS304 字样 | 读取 0、1、2.5 秒，只有外观可见。结局为待补，具体缺项为可读标识。[商品照片](https://aimg.as-1.co.jp/c/4/4775/02/04477502s_EC.jpg) |
| ASOH HP 系列六角堵头，资料列 SUS304 | 必须读清产品本体上的 304 牌号 | 采用 0–3 秒，回执引用六角头端面可读的 `304 PF` 刻印。金属外观和商品规格以外，另有照片中可读文字作为画面依据。[规格](https://www.asoh.co.jp/products/newnewproduct/hp.html) · [商品照片](https://www.asoh.co.jp/products/assets_c/2023/05/IMG_3708-thumb-500xauto-1205.jpg) |

外观首轮返回空理由，第二轮将取帧误当作 Codex 内置工具。补足宿主取帧指令并在现有纠正次数内反馈后，真实复跑采用了正确区间。前两轮阻断均保留。[请求、索引、选段回执和照片指纹](./grade-proof.json)

AC79 要求有可读标识的 304 刀身实拍。正向刻印的公开补充样本是六角堵头，刀身正例仍缺。

## 复现

从上表的公开来源分别保存 `scissors.jpg` 和 `marked.jpg`，与记录内的 `sourceSha256` 核对。从 Classic 根目录执行，配置沿用本机已登录的 Codex。

```sh
node --env-file=apps/web/.env.local script/evals/n4-grade-proof.mjs /path/to/official-photos /path/to/result.json
```
