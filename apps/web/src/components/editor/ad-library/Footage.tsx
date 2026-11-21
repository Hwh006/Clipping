import { useState } from "react";
import { Button } from "@/components/ui/button";
import { TagFields } from "./media-tags";
import { useEditor } from "@/editor/use-editor";
import { importAdClip } from "@/lib/ad-timeline/media";
import { api } from "./client";
import { toast } from "sonner";

import {
	type Asset,
	type Product,
	type Segment,
	type ViewMedia,
} from "./types";

export function SkuOptions({ products }: { products: Product[] }) {
	return (
		<>
			{products
				.filter((p) => p.status === "active")
				.map((p) => (
					<optgroup key={p.productId} label={p.name}>
						{p.skus.map((s) => (
							<option key={s.skuId} value={s.skuId}>
								{p.name} · {s.name}
							</option>
						))}
					</optgroup>
				))}
		</>
	);
}

export function ClipRows({
	products,
	segments,
	assets,
	view,
	busy = false,
}: {
	products: Product[];
	busy?: boolean;
	segments: Segment[];
	assets: Asset[];
	view: ViewMedia;
}) {
	const editor = useEditor();
	const [importing, setImporting] = useState(false);
	async function addClip({ s, a }: { s: Segment; a: Asset }) {
		const projectId = editor.project.getActiveOrNull()?.metadata.id;
		const product = products.find(
			(p) =>
				p.status === "active" && p.skus.some((sku) => sku.skuId === s.skuId),
		);
		if (!projectId || !product || importing) return;
		setImporting(true);
		try {
			const verified = await api.command<Segment>({
				projectId,
				name: "clip_inspect",
				input: {
					skuId: s.skuId,
					clipId: s.segmentId,
					sourceIn: s.sourceInSec,
					sourceOut: s.sourceOutSec,
				},
			});
			const item = await importAdClip({ editor, projectId, clip: {
					id: s.segmentId,
					sourceAssetId: verified.sourceAssetId,
					skuId: s.skuId,
					productId: product.productId,
					label: s.description,
					tags: s.tags,
					sourceUrl: api.mediaUrl(s.sourceRef),
					previewUrl: api.mediaUrl(s.previewRef),
					sourceName: a.filename,
					sourceIn: s.sourceInSec,
					sourceOut: s.sourceOutSec,
				},
				segment: true,
			});
			toast.success("已加入剪辑素材", { description: item.name });
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		} finally {
			setImporting(false);
		}
	}
	return (
		<ul className="mt-1 grid gap-2">
			{segments.map((s) => {
				const original = assets.find((a) => a.assetId === s.sourceAssetId);
				return (
					<li
						key={s.segmentId}
						className="min-w-0 rounded-md border p-2 text-xs"
					>
						<div>
							<p className="font-medium">
								{assets.length > 1 && original && original.filename + " · "}
								{s.sourceInSec.toFixed(2)}–{s.sourceOutSec.toFixed(2)} 秒
								{s.category && " · " + s.category}
							</p>
							{s.description && <p className="mt-1">{s.description}</p>}
						</div>
						{s.tags.length ? (
							<dl className="my-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2">
								<TagFields tags={s.tags} fallback="片段标签" />
							</dl>
						) : (
							<p className="my-2 text-muted-foreground">暂无片段标签</p>
						)}
						<div className="my-1 flex flex-wrap gap-2">
							<Button
								size="sm"
								variant="outline"
								onClick={() =>
									view({
										path: s.previewRef,
										kind: "video",
										title: s.description || "片段预览",
									})
								}
							>
								播放短片
							</Button>
							{original && (
								<Button
									size="sm"
									variant="outline"
									disabled={
										importing ||
										busy ||
										!products.some(
											(p) =>
												p.status === "active" &&
												p.skus.some((sku) => sku.skuId === s.skuId),
										)
									}
									onClick={() => void addClip({ s, a: original })}
								>
									加入剪辑素材
								</Button>
							)}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
