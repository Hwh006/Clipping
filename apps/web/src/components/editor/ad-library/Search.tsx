import { useRef, useState } from "react";
import { ClipRows, SkuOptions } from "./Footage";
import type {
	Asset,
	Command,
	Product,
	QueryResult,
	Run,
	ViewMedia,
} from "./types";

export function Search({
	assets,
	products,
	command,
	run,
	busy,
	view,
	projectId,
}: {
	projectId?: string;
	assets: Asset[];
	products: Product[];
	command: Command;
	run: Run;
	busy: boolean;
	view: ViewMedia;
}) {
	const [sku, selectSku] = useState("");
	const [defaultStatus, setDefault] = useState("");
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState("");
	const [tags, setTags] = useState("");
	const [queriedAssets, setQueriedAssets] = useState("");
	const eligibleAssets = assets
		.filter((a) => a.boundSkuId === sku)
		.map((a) =>
			[
				a.assetId,
				a.bindingRevision,
				a.publishedRunId,
				a.latestRunId,
				a.status,
				a.segments.map((s) => s.openingRevision).join("/"),
				a.indexSegments?.map((s) => s.openingRevision).join("/"),
			].join(":"),
		)
		.join(",");
	const [result, setResult] = useState<QueryResult | null>(null);
	const revision = useRef(0);
	function reset() {
		revision.current++;
		setResult(null);
	}
	const product = products.find(
		(p) => p.status === "active" && p.skus.some((s) => s.skuId === sku),
	);
	return (
		<article className="ad-detail">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					reset();
					const current = revision.current;
					run(async () => {
						const response = await command<QueryResult>("find_clips", {
							targetSkuId: sku,
							criteria: {
								category,
								description: query.trim(),
								tags: tags
									.split(/[、，,]+/)
									.map((t) => t.trim())
									.filter(Boolean),
							},
							queryId: crypto.randomUUID(),
						});
						if (revision.current === current) {
							setQueriedAssets(eligibleAssets);
							setResult(response);
						}
					});
				}}
			>
				<h3>按规格找片</h3>
				<div className="ad-fields">
					<label>
						商品规格
						<select
							required
							value={sku}
							onChange={(e) => {
								reset();
								selectSku(e.target.value);
							}}
						>
							<option value="">选择商品及规格</option>
							<SkuOptions products={products} />
						</select>
					</label>
					<label>
						原视频上传类型
						<select
							value={category}
							onChange={(e) => {
								reset();
								setCategory(e.target.value);
							}}
						>
							<option value="">全部类别</option>
							<option>操作演示</option>
							<option>产品展示</option>
						</select>
					</label>
					<label>
						画面要求
						<input
							placeholder="例如：剪鱼"
							value={query}
							onChange={(e) => {
								reset();
								setQuery(e.target.value);
							}}
						/>
					</label>
					<label>
						标签（选填）
						<input
							placeholder="例如：刀口、操作演示"
							value={tags}
							onChange={(e) => {
								reset();
								setTags(e.target.value);
							}}
						/>
					</label>
				</div>
				<div className="ad-actions">
					<button disabled={busy || !product} className="ad-primary">
						查找片段
					</button>
					<button
						type="button"
						disabled={busy || !product || !projectId}
						onClick={() =>
							product &&
							run(async () => {
								await command("setDefaultSku", {
									productId: product.productId,
									skuId: sku,
								});
								setDefault(sku);
							})
						}
					>
						{defaultStatus === sku && sku
							? "已设为项目默认规格"
							: "设为项目默认规格"}
					</button>
				</div>
			</form>
			{result &&
				result.queryStatus === "succeeded" &&
				queriedAssets === eligibleAssets &&
				product && (
					<section>
						<h3>
							{result.outcome === "unavailable"
								? "未完成选段"
								: result.matches.length
									? "匹配片段 · " + result.matches.length
									: result.outcome === "incomplete"
										? "原片待解析或缺少索引"
										: "已查素材中没有匹配片段"}
						</h3>
						{result.outcome === "unavailable" && (
							<p>模型暂未完成选段，可手动查看候选原片。</p>
						)}
						{result.outcome === "empty" && result.decision?.missing && (
							<p>{result.decision.missing}</p>
						)}
						{!!result.assetMatches?.length && (
							<ul>
								{result.assetMatches.map((match) => (
									<li key={match.assetId}>
										{assets.find((asset) => asset.assetId === match.assetId)
											?.filename ?? match.assetId}
										{match.reason && " · " + match.reason}
									</li>
								))}
							</ul>
						)}
						<p>
							已查 {result.coverage.searchedAssetIds.length} 条原片
							{result.unprocessedAssetIds.length > 0 &&
								"，还有 " + result.unprocessedAssetIds.length + " 条尚未就绪"}
							。
						</p>
						{result.unprocessedAssetIds.length > 0 && (
							<small>
								{result.unprocessedAssetIds
									.map(
										(id) =>
											assets.find((a) => a.assetId === id)?.filename ?? id,
									)
									.join("、")}
							</small>
						)}
						<ClipRows
							products={products}
							assets={assets}
							segments={result.matches.map((segment) => {
								const reason = result.selected?.find(
									(item) => item.rangeId === segment.segmentId,
								)?.reason;
								return reason
									? {
											...segment,
											description: segment.description + " · " + reason,
										}
									: segment;
							})}
							view={view}
						/>
					</section>
				)}
			{result && queriedAssets !== eligibleAssets && (
				<p>此规格的素材已更新，请重新查找。</p>
			)}
			{result?.queryStatus === "failed" && (
				<p role="alert">{result.reason || "查询失败，请重试。"}</p>
			)}
		</article>
	);
}
