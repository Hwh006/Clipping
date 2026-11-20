"use client";

import { previewCaptionUrl } from "@/lib/ad-script/preview-caption";
import { useState } from "react";
import { Check, Film } from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import type { AdTimelineSegment } from "@/lib/ad-timeline";
import type { AdClip, AdShot } from "@/lib/ad-script";

export const seconds = (value: number) => Number(value.toFixed(2)).toString();

export function Candidates({
	shot,
	number,
	clips,
	readOnly,
	segments,
	initialSegment,
	onClose,
	onSave,
}: {
	shot: AdShot;
	number: number;
	clips: Record<string, AdClip>;
	readOnly?: boolean;
	segments?: AdTimelineSegment[];
	initialSegment?: string;
	onClose: () => void;
	onSave: (choice: {
		ids: string[] | null;
		segmentId?: string;
	}) => Promise<void>;
}) {
	const candidates = shot.candidateIds.flatMap((id) =>
		clips[id] ? [clips[id]] : [],
	);
	const [selection, setSelection] = useState(shot.selectedIds);
	const allIds = candidates.map((candidate) => candidate.id);
	const selected = new Set(selection ?? allIds);
	const [view, setView] = useState(candidates[0]?.id ?? "");
	const [playOnSelect, setPlayOnSelect] = useState(false);
	const [errorUrl, setErrorUrl] = useState("");
	const [saving, setSaving] = useState(false);
	const [segmentId, setSegmentId] = useState(
		segments?.some((segment) => segment.elementId === initialSegment)
			? (initialSegment ?? "")
			: "",
	);
	const clip = clips[view];
	const url = clip?.previewUrl;
	function preview(id: string) {
		setPlayOnSelect(true);
		setView(id);
		setErrorUrl("");
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !saving) onClose();
			}}
		>
			<DialogContent className="ad-ui ad-inspector ad-candidates">
				<div className="ad-heading">
					<DialogTitle>第 {number} 镜的视频候选</DialogTitle>
					<DialogDescription>{shot.visual}</DialogDescription>
				</div>
				<div className="ad-candidate-body">
					<div className="ad-player">
						{clip ? (
							<>
								<video
									aria-label={`候选预览：${clip.sourceName}`}
									controls
									playsInline
									autoPlay={playOnSelect}
									preload="auto"
									src={url}
									onError={() => setErrorUrl(url)}
								>
									<track
										kind="captions"
										srcLang="zh"
										label="素材说明"
										src={previewCaptionUrl({
											text: clip.label || clip.sourceName,
											end: clip.duration,
										})}
									/>
								</video>
								{errorUrl === url && (
									<p role="alert" className="ad-note">
										短片无法播放。
									</p>
								)}
								<div className="ad-player-caption">
									<span>{clip.sourceName}</span>
								</div>
							</>
						) : (
							<p className="ad-muted">
								{shot.gap || "当前没有符合条件的片段。"}
							</p>
						)}
					</div>
					<div className="ad-candidate-list">
						{candidates.map((c) => (
							<div key={c.id} data-active={c.id === view}>
								<input
									aria-label={"选用 " + c.label}
									type="checkbox"
									disabled={readOnly || saving}
									checked={selected.has(c.id)}
									onChange={(event) => {
										const checked = event.currentTarget.checked;
										const next = new Set(selected);
										if (checked) next.add(c.id);
										else next.delete(c.id);
										setSelection(allIds.filter((id) => next.has(id)));
										preview(c.id);
									}}
								/>
								<button
									type="button"
									aria-pressed={c.id === view}
									onClick={() => preview(c.id)}
								>
									<Film size={14} />
									<span>
										{c.label}
										<small>{c.tags.join(" · ")}</small>
									</span>
								</button>
							</div>
						))}
					</div>
				</div>
				{!readOnly && (
					<div className="ad-footer justify-end">
						{segments && segments.length > 1 && (
							<label>
								应用到
								<select
									value={segmentId}
									disabled={saving}
									onChange={(event) => setSegmentId(event.target.value)}
								>
									<option value="">整镜</option>
									{segments.map((segment, index) => (
										<option key={segment.elementId} value={segment.elementId}>
											第 {index + 1} 段 · {seconds(segment.start)}–
											{seconds(segment.start + segment.duration)}s
										</option>
									))}
								</select>
							</label>
						)}
						<button
							className="ad-action"
							disabled={saving}
							onClick={async () => {
								setSaving(true);
								try {
									await onSave({
										ids: selection,
										segmentId: segmentId || undefined,
									});
								} finally {
									setSaving(false);
								}
							}}
						>
							<Check size={14} />
							保存选择
						</button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
