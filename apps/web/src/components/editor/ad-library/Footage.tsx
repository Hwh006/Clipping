import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Tags, TagFields } from "./media-tags";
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

type EditOpening = (s: Segment, next: string[]) => void;
const openingLabels = ["动作开场", "结果开场", "部件细节开场"];

function OpeningTags({
	segment,
	save,
	busy,
}: {
	segment: Segment;
	save: EditOpening;
	busy: boolean;
}) {
	const [draft, setDraft] = useState(segment.openingTags);
	return (
		<details>
			<summary className="cursor-pointer text-xs text-muted-foreground">
				调整开场用途
			</summary>
			<small>
				模型建议 · {segment.modelOpeningTags.join("、") || "无"}
				{segment.openingMode === "manual" ? " · 已由运营设置" : ""}
			</small>
			<fieldset disabled={busy}>
				<div className="my-1 flex flex-wrap gap-2">
					{openingLabels.map((label) => (
						<label key={label}>
							<input
								type="checkbox"
								checked={draft.includes(label)}
								onChange={(e) =>
									setDraft((values) =>
										e.target.checked
											? [...values, label]
											: values.filter((v) => v !== label),
									)
								}
							/>
							{label}
						</label>
					))}
					<Button
						size="sm"
						variant="outline"
						onClick={() => save(segment, draft)}
					>
						保存开场用途
					</Button>
				</div>
			</fieldset>
		</details>
	);
}

export function ClipRows({
	products,
	segments,
	assets,
	view,
	editOpening,
	busy = false,
}: {
	products: Product[];
	editOpening?: EditOpening;
	busy?: boolean;
	segments: Segment[];
	assets: Asset[];
	view: ViewMedia;
}) {
	const editor = useEditor();
	const [importing, setImporting] = useState(false);
	async function addClip(s: Segment, a: Asset) {
		const projectId = editor.project.getActiveOrNull()?.metadata.id;
		const product = products.find(
			(p) =>
				p.status === "active" && p.skus.some((sku) => sku.skuId === s.skuId),
		);
		if (!projectId || !product || importing) return;
		setImporting(true);
		try {
			const item = await importAdClip(
				editor,
				projectId,
				{
					id: s.segmentId,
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
				{ segment: true },
			);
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
							<p className="font-medium">{s.description || "可用片段"}</p>
							<small className="text-muted-foreground">
								{assets.length > 1 && original && original.filename + " · "}
								{s.sourceInSec.toFixed(2)}–{s.sourceOutSec.toFixed(2)} 秒
							</small>
						</div>
						<dl className="my-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2">
							<TagFields
								tags={s.tags.filter((tag) => !tag.startsWith("开场用途/"))}
								fallback="片段标签"
							/>
							<div>
								<dt className="mb-1 text-muted-foreground">开场用途</dt>
								<dd>
									<Tags tags={s.openingTags} />
								</dd>
							</div>
						</dl>
						<div className="my-1 flex flex-wrap gap-2">
							<Button
								size="sm"
								variant="outline"
								onClick={() =>
									view(s.previewRef, "video", s.description || "片段预览")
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
									onClick={() => void addClip(s, original)}
								>
									加入剪辑素材
								</Button>
							)}
							{original && (
								<Button
									size="sm"
									variant="outline"
									onClick={() =>
										view(
											original.mediaRef,
											"video",
											original.filename,
											s.sourceInSec,
											s.sourceOutSec,
										)
									}
								>
									定位原片
								</Button>
							)}
						</div>
						{editOpening && (
							<OpeningTags
								key={s.openingRevision}
								segment={s}
								save={editOpening}
								busy={busy}
							/>
						)}
					</li>
				);
			})}
		</ul>
	);
}
