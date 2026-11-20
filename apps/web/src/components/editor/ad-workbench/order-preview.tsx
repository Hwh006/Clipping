import { previewCaptionUrl } from "@/lib/ad-script/preview-caption";
import { useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import type { AdTask } from "./task-store";
import { seconds } from "./shot-inspector";

export function OrderPreview({
	task,
	onClose,
	onApply,
}: {
	task: AdTask;
	onClose: () => void;
	onApply: () => Promise<void>;
}) {
	const [busy, setBusy] = useState(false);
	const receipt = task.receipt!;
	const old = receipt.shots;
	let start = old[0]?.start ?? 0;
	return (
		<Dialog
			open
			onOpenChange={(v) => {
				if (!v && !busy) onClose();
			}}
		>
			<DialogContent className="ad-ui ad-inspector">
				{task.pendingCaption && (
					<p>
						同时将第{" "}
						{old.findIndex((row) => row.id === task.pendingCaption!.rowId) + 1}{" "}
						镜字幕改为「{task.pendingCaption.text}」。
					</p>
				)}
				<div className="ad-heading">
					<DialogTitle>预览镜头顺序</DialogTitle>
					<DialogDescription>
						时间线版本 {receipt.revision} · 确认后按下列顺序播放。
					</DialogDescription>
				</div>
				<div className="ad-editor-form">
					{task.pendingOrder?.map((id, i) => {
						const original = old.findIndex((shot) => shot.id === id);
						const actual = old[original];
						if (!actual) return null;
						const proposed = start;
						const slot = old[i],
							following = old[i + 1];
						start +=
							actual.duration +
							(following ? following.start - slot.start - slot.duration : 0);
						return (
							<div className="ad-order-row" key={id}>
								<code>
									{seconds(proposed)}–{seconds(proposed + actual.duration)}s
								</code>
								<span>
									{task.shots.find((s) => s.id === id)?.visual}
									<small>
										原第 {original + 1} 镜 · {seconds(actual.start)}s →{" "}
										{seconds(proposed)}s
									</small>
								</span>
								{actual.segments[0]?.sourceUrl && (
									<video
										controls
										preload="metadata"
										src={
											actual.segments[0].sourceUrl +
											"#t=" +
											actual.segments[0].sourceIn +
											"," +
											actual.segments[0].sourceOut
										}
									>
										<track
											kind="captions"
											srcLang="zh"
											label="素材说明"
											src={previewCaptionUrl({
												text:
													task.shots.find((shot) => shot.id === id)?.visual ||
													actual.segments[0].sourceName,
												start: actual.segments[0].sourceIn,
												end: actual.segments[0].sourceOut,
											})}
										/>
									</video>
								)}
							</div>
						);
					})}
				</div>
				<div className="ad-footer">
					<span>{task.pendingCaption ? "确认后同时保存镜序和上述字幕。" : "确认后保存镜序。"}</span>
					<button
						className="ad-action"
						disabled={busy}
						onClick={async () => {
							setBusy(true);
							try {
								await onApply();
							} finally {
								setBusy(false);
							}
						}}
					>
						确认调整顺序
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
