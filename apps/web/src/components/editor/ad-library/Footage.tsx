import { useState } from "react";
import { Button } from "@/components/ui/button";
import { TagFields } from "./media-tags";
import { useEditor } from "@/editor/use-editor";
import { checkProject, importAdClip } from "@/lib/ad-timeline/media";
import { buildElementFromMedia } from "@/timeline/element-utils";
import { mediaTimeFromSeconds, roundMediaTime } from "@/wasm";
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
		const sceneId = editor.scenes.getActiveSceneOrNull()?.id;
		const startTime = editor.playback.getCurrentTime();
		const product = products.find(
			(p) =>
				p.status === "active" && p.skus.some((sku) => sku.skuId === s.skuId),
		);
		if (!projectId || !sceneId || !product || importing) return;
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
			const from =
				verified.outputKind === "clip_index"
					? (verified.inspectedIn ?? verified.sourceInSec)
					: verified.sourceInSec;
			const to =
				verified.outputKind === "clip_index"
					? (verified.inspectedOut ?? verified.sourceOutSec)
					: verified.sourceOutSec;
			const item = await importAdClip({
				editor,
				projectId,
				clip: {
					id: verified.segmentId,
					sourceAssetId: verified.sourceAssetId,
					skuId: verified.skuId,
					productId: product.productId,
					label: verified.description,
					tags: verified.tags,
					sourceUrl: api.mediaUrl(verified.sourceRef),
					previewUrl: verified.previewRef
						? api.mediaUrl(verified.previewRef)
						: "",
					outputKind: verified.outputKind,
					sourceName: a.filename,
					sourceIn: from,
					sourceOut: to,
				},
				segment: verified.outputKind !== "clip_index",
			});
			checkProject({ editor, projectId });
			if (editor.scenes.getActiveSceneOrNull()?.id !== sceneId)
				throw new Error("时间线已切换，请在原场景重新添加。");
			const sourceSeconds = item.duration ?? 0;
			const duration = Math.min(
				sourceSeconds - (verified.outputKind === "clip_index" ? from : 0),
				to - from,
			);
			if (duration <= 0) throw new Error("无法读取片段时长。");
			const sourceDuration = mediaTimeFromSeconds({ seconds: sourceSeconds });
			const element = buildElementFromMedia({
				mediaId: item.id,
				mediaType: "video",
				name: item.name,
				duration: sourceDuration,
				startTime,
			});
			if (element.type !== "video") throw new Error("无法创建视频片段。");
			const clipDuration = mediaTimeFromSeconds({ seconds: duration });
			const trimStart = mediaTimeFromSeconds({
				seconds: verified.outputKind === "clip_index" ? from : 0,
			});
			const inserted = editor.timeline.insertElement({
				element: {
					...element,
					duration: clipDuration,
					trimStart,
					trimEnd: roundMediaTime({
						time: sourceDuration - trimStart - clipDuration,
					}),
				},
				placement: { mode: "auto" },
			});
			if (inserted)
				toast.success("片段已添加到时间线", { description: item.name });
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
										path: s.previewRef || s.sourceRef,
										kind: "video",
										title: s.description || "片段预览",
										...(s.outputKind === "clip_index"
											? { from: s.sourceInSec, to: s.sourceOutSec }
											: {}),
									})
								}
							>
								{s.outputKind === "clip_index" ? "预览原片区间" : "播放短片"}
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
									添加片段到时间线
								</Button>
							)}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
