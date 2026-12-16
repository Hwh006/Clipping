import { ChevronDown, Film } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { useEditor } from "@/editor/use-editor";
import { existingPendingSubtitle, locatePendingSubtitle, type PendingSubtitle } from "@/subtitles/components/pending-subtitle";
import { describeSemanticVersion, readSemanticVersionRun, type SavedSemanticVersion } from "./semantic-ledger";
import { seconds } from "./shot-inspector";

export function VideoVersionDialog({ version, onClose }: {
	version?: SavedSemanticVersion;
	onClose: () => void;
}) {
	const segments = version ? describeSemanticVersion(version, { pictureRequirements: true }) : [];
	return (
		<Dialog open={Boolean(version)} onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="ad-ui ad-video-version-dialog max-h-[calc(100dvh-2rem)] max-w-[64rem] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden transition-none dark:bg-[#1c1e1e] dark:[--border:#393b3b]">
				<DialogHeader className="px-5 py-4 pr-16 sm:px-7 sm:py-5 sm:pr-16">
					<DialogTitle className="text-xl leading-tight">视频 V{version?.number} · 文案与画面来源</DialogTitle>
					<DialogDescription className="text-sm leading-relaxed text-foreground/70">
						核对每段文案及其在时间线中实际使用的素材。
					</DialogDescription>
				</DialogHeader>
				<div role="region" aria-label="分段记录" tabIndex={0} className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4 outline-offset-[-2px] focus-visible:outline-1 focus-visible:outline-ring sm:px-7 sm:py-5">
					{version && <VersionPendingSubtitles key={version.operationId} version={version} onClose={onClose} />}
					<ol className="space-y-4">
						{segments.map((segment, index) => (
							<li key={segment.id} className="overflow-hidden rounded-xl border bg-card dark:bg-[#202222]">
								<header className="space-y-2 bg-accent/60 px-4 py-3.5 sm:px-5 sm:py-4 dark:bg-[#272929]">
									<h3 className="flex items-center justify-between gap-3 text-sm font-medium text-foreground/75">
										<span>第 {index + 1} 段</span>
										<span className="font-semibold whitespace-nowrap tabular-nums text-foreground">
											{seconds(segment.timeline.startSec)}–{seconds(segment.timeline.endSec)} 秒
										</span>
									</h3>
									<p className="text-base leading-relaxed font-semibold wrap-anywhere whitespace-pre-wrap">{segment.text}</p>
								</header>
								{segment.pictures.length > 0 && (
									<ul className="divide-y divide-border border-t">
										{segment.pictures.map((picture) => (
											<li key={picture.elementId} className="space-y-2.5 px-4 py-3.5 wrap-anywhere sm:px-5 sm:py-4">
												<h4 className="flex items-start gap-2 text-base font-semibold">
													<Film aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-foreground/65" />
													<span className="min-w-0">{picture.sourceName}</span>
												</h4>
												<dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
													<div className="flex gap-2"><dt className="text-foreground/70">原片</dt><dd className="font-semibold tabular-nums">{seconds(picture.sourceIn)}–{seconds(picture.sourceOut)} 秒</dd></div>
													<div className="flex gap-2"><dt className="text-foreground/70">成片</dt><dd className="font-semibold tabular-nums">{seconds(picture.timeline.startSec)}–{seconds(picture.timeline.endSec)} 秒</dd></div>
												</dl>
												{picture.requirements && picture.requirements.length > 0 && (
													<dl className="space-y-1 text-sm leading-relaxed">
														<dt className="font-medium text-foreground/75">N3 选片要求</dt>
														{picture.requirements.map(({ id, description }) => (
															<dd key={id} className="whitespace-pre-wrap text-foreground/80">{description}</dd>
														))}
													</dl>
												)}
												{picture.reason && (
													<details className="group">
														<summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-semibold hover:bg-accent/70 focus-visible:outline-2 focus-visible:outline-ring dark:bg-[#2c2f2e] dark:hover:bg-[#353838] [&::-webkit-details-marker]:hidden">
															<ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
															选片依据
														</summary>
														<p className="px-3 pt-2.5 text-sm leading-relaxed whitespace-pre-wrap text-foreground/80">{picture.reason}</p>
													</details>
												)}
											</li>
										))}
									</ul>
								)}
								{segment.gaps.length > 0 && (
									<ul className="space-y-2 border-t px-4 py-3 sm:px-5">
										{segment.gaps.map((gap) => (
											<li key={gap.targetId} className="rounded-md border bg-caution/10 px-3 py-2 text-sm wrap-anywhere dark:border-caution/40">
												<span className="mr-2 font-medium">待补</span>{[gap.description, gap.detail].filter(Boolean).join("。")}
											</li>
										))}
									</ul>
								)}
								{!segment.pictures.length && !segment.gaps.length && (
										<p className="border-t px-4 py-3 text-sm text-foreground/70 sm:px-5">此段没有已保存的画面。</p>
								)}
							</li>
						))}
					</ol>
					{!segments.length && <p className="py-4 text-sm text-foreground/70">此版本没有可显示的分段记录。</p>}
				</div>
			</DialogContent>
		</Dialog>
	);
}

function VersionPendingSubtitles({ version, onClose }: { version: SavedSemanticVersion; onClose: () => void }) {
	const editor = useEditor();
	const [unplaced, setUnplaced] = useState<PendingSubtitle[]>([]);
	const { arrangement, sceneId } = version;
	const { segments, copy, projectId } = arrangement;
	const scene = useEditor((current) => current.scenes.getScenes().find(({ id }) => id === sceneId));
	useEffect(() => {
		let current = true;
		void readSemanticVersionRun(version).then((run) => {
			const state = run?.generatedNarration;
			if (!current || state?.copyRevision !== copy.revision || !state.unplacedSegments?.length) return;
			const missing = new Set(state.unplacedSegments);
			setUnplaced((state.captions ?? []).flatMap(({ segmentId, ranges }) => missing.has(segmentId)
				? ranges.map((range) => ({
					projectId, sceneId, segmentId, range,
					text: copy.text.slice(range.start, range.end),
					anchorSec: segments.find((segment) => segment.range.start >= range.end)?.timeline.startSec ?? segments.at(-1)?.timeline.endSec ?? 0,
				})) : []));
		}).catch(() => {});
		return () => { current = false; };
	}, [version, copy, projectId, sceneId, segments]);
	const ordered = new Map<number, PendingSubtitle>();
	for (const item of unplaced) ordered.set(item.range.start, item);
	for (const segment of segments) {
		for (const range of segment.pendingSubtitles ?? []) ordered.set(range.start, {
			projectId, sceneId, segmentId: segment.id, range,
			text: copy.text.slice(range.start, range.end), anchorSec: segment.timeline.startSec,
		});
	}
	const items = [...ordered.values()].sort((a, b) => a.range.start - b.range.start);
	if (!items.length) return null;
	return (
		<section aria-labelledby="pending-video-subtitles" className="mb-4 space-y-2 rounded-lg border border-caution/40 bg-caution/10 p-3">
			<h3 id="pending-video-subtitles" className="text-sm font-medium">字幕补录记录</h3>
			<ul className="divide-y divide-border">
				{items.map((item) => <li key={item.range.start} className="flex flex-wrap items-center gap-2 py-2">
					<p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">{item.text}</p>
					<span className="text-xs text-muted-foreground">{scene && existingPendingSubtitle(scene, item) ? "已补录" : "待补录"}</span>
					<Button size="sm" variant="outline" onClick={() => {
						void locatePendingSubtitle(editor, item).then(onClose).catch((error: unknown) => {
							toast.error(error instanceof Error ? error.message : "无法定位这条字幕。");
						});
					}}>定位并编辑</Button>
				</li>)}
			</ul>
		</section>
	);
}
