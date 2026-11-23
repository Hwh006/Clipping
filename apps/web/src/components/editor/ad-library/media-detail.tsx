import { useRef, useState, type ReactNode } from "react";
import { X, Play, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TagFields, Tags } from "./media-tags";
import { ClipRows, SkuOptions } from "./Footage";
import {
	statusText,
	type Asset,
	type ViewMedia,
} from "./types";
import type { useMediaLibrary } from "./use-media-library";
import type { MediaAsset } from "@/media/types";

function Field({ title, children }: { title: string; children: ReactNode }) {
	return (
		<div className="min-w-0">
			<dt className="mb-1 text-xs text-muted-foreground">{title}</dt>
			<dd className="text-xs break-words">{children}</dd>
		</div>
	);
}

export function MediaDetail({
	asset,
	local,
	library,
	close,
	view,
	register,
	onConfig,
	addToProject,
}: {
	asset?: Asset;
	local?: MediaAsset;
	library: ReturnType<typeof useMediaLibrary>;
	close: () => void;
	view: ViewMedia;
	register: (input: { local: MediaAsset; skuId: string }) => Promise<void>;
	addToProject: (asset: Asset) => Promise<void>;
	onConfig: () => void;
}) {
	const { products, busy, command, run } = library;
	const [sku, setSku] = useState(asset?.boundSkuId ?? "");
	const owner = products.find((p) =>
		p.skus.some((s) => s.skuId === asset?.boundSkuId),
	);
	const bound = owner?.skus.find((s) => s.skuId === asset?.boundSkuId);
	const isPending = asset?.status === "running" || asset?.status === "queued";
	const failureRef = useRef<HTMLParagraphElement>(null);
	const clipsRef = useRef<HTMLElement>(null);
	const filename = local?.name ?? asset?.filename;
	const segments = asset?.segments ?? [];
	const indexSegments = asset?.indexSegments ?? [];
	const indexed = asset?.outputKind === "clip_index";
	const segmentCount = indexed ? indexSegments.length : segments.length;
	const canBind =
		!!sku &&
		sku !== asset?.boundSkuId &&
		products.some(
			(p) => p.status === "active" && p.skus.some((s) => s.skuId === sku),
		);
	const bind = () =>
		run(async () => {
			// The upload receipt is persisted before the asynchronous catalog list refresh finishes.
			const registered =
				asset ??
				(local?.adLibraryAssetId
					? await command<Asset>("getAsset", {
							assetId: local.adLibraryAssetId,
						})
					: undefined);
			if (registered) {
				if (registered.boundSkuId !== sku)
					await command("bindAsset", {
						assetId: registered.assetId,
						skuId: sku,
						expectedBindingRevision: registered.bindingRevision,
						requestId: crypto.randomUUID(),
					});
			} else if (local) {
				await register({ local, skuId: sku });
			}
		});
	return (
		<section
			aria-label="素材详情"
			className="@container h-full min-h-0 overflow-y-auto overscroll-contain bg-background px-3 pb-3 text-foreground"
		>
			<header className="sticky top-0 z-10 -mx-1 flex min-h-9 items-center gap-1 bg-background px-1">
				<h3
					className="min-w-0 flex-1 truncate text-xs font-medium"
					title={filename}
				>
					{filename}
				</h3>
				{asset && (
					<span className="shrink-0 text-[10px] text-muted-foreground">
						{statusText(asset)}
					</span>
				)}
				{asset?.status === "failed" && (
					<Button
						size="icon"
						variant="ghost"
						aria-label="查看解析失败原因"
						onClick={() =>
							failureRef.current?.scrollIntoView({ block: "center" })
						}
					>
						<CircleAlert className="size-4 text-destructive" />
					</Button>
				)}
				{segmentCount > 0 && (
					<Button
						size="text"
						variant="ghost"
						className="px-1 text-[10px] text-muted-foreground"
						onClick={() => clipsRef.current?.scrollIntoView({ block: "start" })}
					>
						{indexed ? "段落" : "片段"} {segmentCount}
					</Button>
				)}
				{asset && (
					<Button
						size="icon"
						variant="ghost"
						className="size-6 shrink-0"
						aria-label="预览原片"
						onClick={() =>
							view({
								path: asset.mediaRef,
								kind: asset.mediaKind,
								title: asset.filename,
							})
						}
					>
						<Play className="size-3.5" />
					</Button>
				)}
				<Button
					size="icon"
					variant="ghost"
					className="size-6 shrink-0"
					aria-label="关闭素材详情"
					onClick={close}
				>
					<X className="size-3.5" />
				</Button>
			</header>
			<dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-x-3 gap-y-3">
				{asset?.uploadCategory && (
					<Field title="上传类别">{asset.uploadCategory}</Field>
				)}
				<Field title="所属商品">{owner?.name ?? "待关联"}</Field>
				<Field title="商品规格">{bound?.name ?? "待选择"}</Field>
				{asset?.mediaKind === "image" && (
					<>
						<Field title="画面类型">
							<Tags tags={asset.contentTypes} />
						</Field>
						<TagFields tags={asset.tags} fallback="画面标签" />
					</>
				)}
			</dl>
			{asset?.mediaKind === "image" && asset.description && (
				<p className="mt-3 text-xs leading-relaxed text-muted-foreground">
					{asset.description}
				</p>
			)}
			{asset?.error && (
				<p
					role="alert"
					ref={failureRef}
					className="mt-2 text-xs text-destructive"
				>
					{asset.error}
				</p>
			)}
			{asset && indexed && (
				<section ref={clipsRef} className="mt-3 scroll-mt-10 space-y-2 border-t pt-2">
					<h4 className="text-xs font-medium">原片段落 {segmentCount}</h4>
					<p className="text-xs text-muted-foreground">{asset.description}</p>
					{indexSegments.map((segment) => (
						<div key={segment.segmentId} className="space-y-1 rounded border p-2 text-xs">
							<button type="button" className="text-left hover:underline"
								onClick={() => view({
									path: asset.mediaRef,
									kind: "video",
									title: asset.filename,
									from: segment.fromSec,
									to: segment.toSec,
								})}
							>
								{segment.fromSec.toFixed(2)}–{segment.toSec.toFixed(2)} 秒 · {segment.category}
							</button>
							<p>{segment.description}</p>
							<p className="text-muted-foreground">
								{{ usable: "可用", degraded: "证据不完整", unusable: "不可用" }[segment.usability]}
								{segment.reason && " · " + segment.reason}
							</p>
							<Tags tags={segment.tags} />
						</div>
					))}
				</section>
			)}
			{asset && asset.mediaKind === "video" && !indexed && (
				<section ref={clipsRef} className="mt-3 scroll-mt-10 border-t pt-2">
					<h4 className="text-xs font-medium">
						可用片段{" "}
						<span className="text-muted-foreground">{segments.length}</span>
					</h4>
					{segments.length ? (
						<ClipRows
							products={products}
							assets={[asset]}
							segments={segments}
							view={view}
							busy={busy}
						/>
					) : (
						<p className="mt-1 text-xs text-muted-foreground">
							{isPending ? "解析完成后显示可用片段" : "暂无可用片段"}
						</p>
					)}
				</section>
			)}
			<details
				open={!asset?.boundSkuId || asset.status === "failed"}
				className="mt-3 border-t pt-2 text-xs"
			>
				<summary className="cursor-pointer font-medium">商品归属与解析</summary>
				<div className="mt-2 flex flex-wrap items-end gap-2">
					<label className="grid min-w-0 flex-1 gap-1 text-muted-foreground">
						绑定规格
						<select
							className="h-8 min-w-0 rounded-md border bg-background px-2 text-foreground"
							value={sku}
							onChange={(e) => setSku(e.target.value)}
						>
							<option value="">选择商品规格</option>
							<SkuOptions products={products} />
						</select>
					</label>
					<Button
						size="sm"
						variant="outline"
						disabled={busy || !canBind}
						onClick={bind}
					>
						绑定并解析
					</Button>
				</div>
				<div className="mt-2 flex flex-wrap gap-1">
					{asset?.boundSkuId && (
						<Button
							size="sm"
							variant="ghost"
							disabled={busy || isPending || owner?.status !== "active"}
							onClick={() =>
								run(async () => {
									await command("process_footage", {
										assetId: asset.assetId,
										expectedBindingRevision: asset.bindingRevision,
										requestId: crypto.randomUUID(),
									});
								})
							}
						>
							重新解析
						</Button>
					)}
					{isPending && asset?.latestRunId && (
						<Button
							size="sm"
							variant="ghost"
							disabled={busy}
							onClick={() =>
								run(async () => {
									await command("job_cancel", { jobRef: asset.latestRunId });
								})
							}
						>
							取消解析
						</Button>
					)}
					<Button size="sm" variant="ghost" onClick={onConfig}>
						解析设置
					</Button>
					{asset && !local && (
						<Button
							size="sm"
							variant="ghost"
							disabled={busy}
							onClick={() => run(() => addToProject(asset))}
						>
							加入当前项目
						</Button>
					)}
				</div>
				{asset?.publishedModelId && (
					<p className="mt-1 text-muted-foreground">
						解析模型 · {asset.publishedModelId}
					</p>
				)}
				{asset?.issues.map((issue, i) => (
					<button
						key={i}
						className="mt-1 block text-left underline"
						onClick={() =>
							view({
								path: asset.mediaRef,
								kind: asset.mediaKind,
								title: asset.filename,
								from: issue.fromSec,
								to: issue.toSec,
							})
						}
					>
						{issue.fromSec.toFixed(2)}–{issue.toSec.toFixed(2)} 秒 ·{" "}
						{issue.reason}
					</button>
				))}
			</details>
		</section>
	);
}
