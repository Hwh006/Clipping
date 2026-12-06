import { Clapperboard } from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { describeSemanticVersion, type SavedSemanticVersion } from "./semantic-ledger";
import { seconds } from "./shot-inspector";

export function VideoVersionDialog({ version, onClose }: {
	version?: SavedSemanticVersion;
	onClose: () => void;
}) {
	const segments = version ? describeSemanticVersion(version) : [];
	return (
		<Dialog open={Boolean(version)} onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="ad-ui ad-video-version-dialog max-h-[calc(100dvh-2rem)] max-w-[56rem] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden transition-none">
				<DialogHeader className="flex-row items-start gap-3 space-y-0 px-5 py-4 pr-16 sm:px-7 sm:py-5 sm:pr-16">
					<span aria-hidden="true" className="ad-heading-icon shrink-0">
						<Clapperboard className="size-[18px]" />
					</span>
					<div className="min-w-0 space-y-1.5">
						<DialogTitle className="text-xl leading-tight">视频 V{version?.number} · 文案与画面来源</DialogTitle>
						<DialogDescription className="text-xs leading-relaxed text-foreground/70">
							播放和编辑请使用时间线。
						</DialogDescription>
					</div>
				</DialogHeader>
				<div role="region" aria-label="分段记录" tabIndex={0} className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4 outline-offset-[-2px] focus-visible:outline-1 focus-visible:outline-ring sm:px-7 sm:py-5">
					<ol className="divide-y divide-border">
						{segments.map((segment) => (
							<li key={segment.id} className="grid gap-4 py-4 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-6">
								<section>
									<h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-foreground/70">
										文案
										<span className="rounded bg-accent px-1.5 py-0.5 font-mono tabular-nums text-foreground">
											{seconds(segment.timeline.startSec)}–{seconds(segment.timeline.endSec)} 秒
										</span>
									</h3>
									<p className="mt-2.5 text-base leading-relaxed wrap-anywhere whitespace-pre-wrap">{segment.text}</p>
								</section>
								<section className="min-w-0 space-y-2">
									<h3 className="text-xs font-medium text-foreground/70">画面来源</h3>
									{segment.pictures.length > 0 && (
										<ul className="space-y-2">
											{segment.pictures.map((picture) => (
												<li key={picture.elementId} className="space-y-2 rounded-md border bg-accent/40 px-3 py-2.5 wrap-anywhere">
													<h4 className="text-sm font-medium">{picture.sourceName}</h4>
													<dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground/75">
														<div className="flex gap-1.5"><dt>原片</dt><dd className="font-mono tabular-nums">{seconds(picture.sourceIn)}–{seconds(picture.sourceOut)} 秒</dd></div>
														<div className="flex gap-1.5"><dt>成片</dt><dd className="font-mono tabular-nums">{seconds(picture.timeline.startSec)}–{seconds(picture.timeline.endSec)} 秒</dd></div>
													</dl>
													{picture.description && <p className="text-sm">{picture.description}</p>}
													{picture.reason && <p className="text-xs leading-relaxed text-foreground/75">选用依据　{picture.reason}</p>}
												</li>
											))}
										</ul>
									)}
									{segment.gaps.map((gap) => (
									<p key={gap.targetId} className="rounded-md border bg-caution/10 px-3 py-2 text-sm wrap-anywhere dark:border-caution/40">
											<span className="mr-2 font-medium">待补</span>{[gap.description, gap.detail].filter(Boolean).join("。")}
										</p>
									))}
									{!segment.pictures.length && !segment.gaps.length && <p className="text-sm text-foreground/70">此段没有已保存的画面。</p>}
								</section>
							</li>
						))}
					</ol>
					{!segments.length && <p className="py-4 text-sm text-foreground/70">此版本没有可显示的分段记录。</p>}
				</div>
			</DialogContent>
		</Dialog>
	);
}
