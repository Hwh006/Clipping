"use client";

import { previewCaptionUrl } from "@/lib/ad-script/preview-caption";
import { useEffect, useRef, useState } from "react";
import { Check, Film } from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import type { AdTimelineSegment } from "@/lib/ad-timeline";
import type { AdClip, AdShot } from "@/lib/ad-script";
import type { ChosenRange } from "../../../../../../rust/ad-script/types";
import { runEditorTool } from "@/lib/ad-runtime/host";
import { api } from "../ad-library/client";
import type { FrameResult } from "../ad-library/types";

export const seconds = (value: number) => Number(value.toFixed(2)).toString();

function SourceTimeline({
	clip,
	projectId,
	runId,
	otherRanges,
	bounds,
	readOnly,
	onChange,
}: {
	clip: AdClip;
	projectId: string;
	runId?: string;
	otherRanges: AdClip[];
	bounds: { sourceIn: number; sourceOut: number };
	readOnly: boolean;
	onChange: (bounds: { sourceIn: number; sourceOut: number }) => void;
}) {
	const player = useRef<HTMLVideoElement>(null);
	const [frames, setFrames] = useState<FrameResult["frames"]>([]);
	const [notice, setNotice] = useState("");
	const [mediaError, setMediaError] = useState(false);
	const duration = clip.sourceDuration ?? clip.sourceOut;
	const { sourceAssetId, publishRevision, representativeAtSec } = clip;
	useEffect(() => {
		if (!sourceAssetId || !publishRevision || !(duration > 0)) return;
		let active = true;
		const times = Array.from({ length: 12 }, (_, i) => (duration * i) / 12);
		if (representativeAtSec !== undefined) times.push(representativeAtSec);
		const input = {
			assetId: sourceAssetId,
			publishedRunId: publishRevision,
			times,
		};
		void runEditorTool({
			name: "get_frames",
			entry: "button",
			projectId,
			input: { ...input, projectId },
			runId: runId ?? crypto.randomUUID(),
			callId: crypto.randomUUID(),
			execute: async () => {
				const value = await api.command<FrameResult>({
					projectId,
					name: "get_frames",
					input,
				});
				const count = value.frames.filter((frame) => frame.frameRef).length;
				return {
					value,
					result:
						count === 0
							? "empty"
							: count === times.length
								? "success"
								: "partial",
				};
			},
		}).then((receipt) => {
			if (!active) return;
			setFrames(receipt.value?.frames ?? []);
			if (receipt.status === "failed" || receipt.businessResult !== "success")
				setNotice(receipt.message || "部分原片帧不可用，仍可通过播放器查看。");
		});
		return () => {
			active = false;
		};
	}, [
		duration,
		projectId,
		publishRevision,
		representativeAtSec,
		runId,
		sourceAssetId,
	]);
	const pct = (time: number) => (100 * time) / duration + "%";
	const seek = (time: number) => {
		if (!player.current?.readyState) return;
		player.current.pause();
		player.current.currentTime = time;
	};
	const update = ({
		edge,
		value,
	}: {
		edge: "sourceIn" | "sourceOut";
		value: number;
	}) => {
		const next = { ...bounds, [edge]: value };
		if (
			next.sourceIn >= next.sourceOut ||
			next.sourceIn < clip.sourceIn ||
			next.sourceOut > clip.sourceOut
		)
			return;
		onChange(next);
		seek(value);
	};
	const still = frames.at(12);
	return (
		<>
			<video
				ref={player}
				src={clip.sourceUrl}
				aria-label={`原片预览：${clip.sourceName}`}
				controls
				playsInline
				preload="metadata"
				onLoadedMetadata={(event) => {
					setMediaError(false);
					event.currentTarget.currentTime = bounds.sourceIn;
				}}
				onPlay={(event) => {
					if (
						event.currentTarget.currentTime < bounds.sourceIn ||
						event.currentTarget.currentTime >= bounds.sourceOut
					)
						event.currentTarget.currentTime = bounds.sourceIn;
				}}
				onTimeUpdate={(event) => {
					if (
						!event.currentTarget.paused &&
						event.currentTarget.currentTime >= bounds.sourceOut
					)
						seek(bounds.sourceOut);
				}}
				onError={() => setMediaError(true)}
			>
				<track
					kind="captions"
					srcLang="zh"
					label="素材说明"
					src={previewCaptionUrl({
						text: clip.label,
						end: duration,
					})}
				/>
			</video>
			<div className="ad-source-range">
				<div className="ad-source-filmstrip" aria-label="原片时间轴">
					{frames.slice(0, 12).map((frame) => (
						<button
							type="button"
							key={frame.requestedAtSec}
							aria-label={`定位到 ${seconds(frame.frameAtSec)} 秒`}
							onClick={() => seek(frame.frameAtSec)}
							style={
								frame.frameRef
									? { backgroundImage: `url("${frame.frameRef}")` }
									: undefined
							}
						/>
					))}
					{otherRanges.map((range) => (
						<span
							key={range.id}
							className="ad-source-neighbor"
							style={{
								left: pct(range.sourceIn),
								width: pct(range.sourceOut - range.sourceIn),
							}}
						/>
					))}
					<div
						className="ad-source-selection"
						style={{
							left: pct(bounds.sourceIn),
							width: pct(bounds.sourceOut - bounds.sourceIn),
						}}
					/>
					{representativeAtSec !== undefined && (
						<span
							title={`代表帧 ${seconds(representativeAtSec)} 秒`}
							className="ad-source-marker"
							style={{ left: pct(representativeAtSec) }}
						/>
					)}
				</div>
				<div className="ad-source-limits">
					<span>0 秒</span>
					{still?.frameRef && (
						<button type="button" onClick={() => seek(still.frameAtSec)}>
							代表帧 {seconds(still.frameAtSec)} 秒
						</button>
					)}
					<span>{seconds(duration)} 秒</span>
				</div>
				{(["sourceIn", "sourceOut"] as const).map((edge) => (
					<label className="ad-source-handle" key={edge}>
						<span>
							{edge === "sourceIn" ? "入点" : "出点"} {seconds(bounds[edge])} 秒
						</span>
						<input
							type="range"
							step={0.01}
							min={clip.sourceIn}
							max={clip.sourceOut}
							value={bounds[edge]}
							aria-label={edge === "sourceIn" ? "入点" : "出点"}
							disabled={readOnly}
							onChange={(event) =>
								update({ edge, value: event.currentTarget.valueAsNumber })
							}
						/>
					</label>
				))}
				{mediaError && <p role="alert" className="ad-note">原片无法播放。</p>}
				{notice && (
					<p role="status" className="ad-note">
						{notice}
					</p>
				)}
			</div>
		</>
	);
}

export function Candidates({
	projectId,
	shot,
	number,
	clips,
	readOnly,
	segments,
	initialSegment,
	onClose,
	onSave,
}: {
	projectId: string;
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
		chosenRange?: ChosenRange;
	}) => Promise<void>;
}) {
	const candidates = shot.candidateIds.flatMap((id) =>
		clips[id] ? [clips[id]] : [],
	);
	const [selection, setSelection] = useState(shot.selectedIds);
	const allIds = candidates.map((candidate) => candidate.id);
	const selected = new Set(selection ?? allIds);
	const [view, setView] = useState(
		shot.chosenRange?.clipId ?? candidates[0]?.id ?? "",
	);
	const [edited, setEdited] = useState(
		shot.chosenRange
			? { id: shot.chosenRange.clipId, bounds: shot.chosenRange }
			: undefined,
	);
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
	const indexed = clip?.outputKind === "clip_index";
	const suggestions = new Map(
		shot.candidateRanges?.map((range) => [range.rangeId, range]),
	);
	const suggested = suggestions.get(view);
	const bounds =
		edited?.id === view
			? edited.bounds
			: suggested
				? { sourceIn: suggested.fromSec, sourceOut: suggested.toSec }
				: clip && {
						sourceIn: clip.sourceIn,
						sourceOut:
							clip.category === "产品展示"
								? Math.min(clip.sourceOut, clip.sourceIn + shot.duration)
								: clip.sourceOut,
					};
	const isAllowed =
		selected.has(view) ||
		(shot.chosenRange?.clipId === view &&
			(!allIds.includes(view) || selection === shot.selectedIds));
	const chosenRange =
		bounds &&
		indexed &&
		clip.sourceAssetId &&
		clip.sourceFingerprint &&
		clip.publishRevision &&
		isAllowed
			? {
					...bounds,
					assetId: clip.sourceAssetId,
					skuId: clip.skuId,
					clipId: clip.id,
					sourceFingerprint: clip.sourceFingerprint,
					publishedRunId: clip.publishRevision,
				}
			: undefined;
	const single = shot.selection?.protocol === "v3.1";
	const assets = [
		...new Set(candidates.map((candidate) => candidate.sourceAssetId)),
	];
	const visibleCandidates = indexed
		? candidates.filter(
				(candidate) => candidate.sourceAssetId === clip.sourceAssetId,
			)
		: candidates;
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
					<DialogTitle>第 {number} 镜{single ? "的已选片段" : "的视频候选"}</DialogTitle>
					<DialogDescription>{shot.visual}</DialogDescription>
					{shot.search?.selectionOutcome === "not_selected" && shot.gap && (
						<p className="ad-note">{shot.gap}</p>
					)}
				</div>
				<div className="ad-candidate-body">
					<div className="ad-player">
						{clip && indexed && bounds ? (
							<SourceTimeline
								key={clip.id}
								clip={single ? { ...clip, sourceIn: 0, sourceOut: clip.sourceDuration ?? clip.sourceOut } :
									suggested
										? {
												...clip,
												representativeAtSec: suggested.representativeAtSec,
											}
										: clip
								}
								bounds={bounds}
								projectId={projectId}
								runId={shot.search?.runId}
								otherRanges={visibleCandidates.filter(
									(candidate) => candidate.id !== clip.id,
								)}
								readOnly={Boolean(
									readOnly || saving || !allIds.includes(clip.id),
								)}
								onChange={(range) => {
									if (
										!clip.sourceAssetId ||
										!clip.sourceFingerprint ||
										!clip.publishRevision
									)
										return;
									setEdited({
										id: clip.id,
										bounds: {
											...range,
											assetId: clip.sourceAssetId,
											skuId: clip.skuId,
											clipId: clip.id,
											sourceFingerprint: clip.sourceFingerprint,
											publishedRunId: clip.publishRevision,
										},
									});
								}}
							/>
						) : clip ? (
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
					{single ? <p className="ad-note">{clip?.sourceName} · {suggested?.reason || shot.gap}</p> : <div className="ad-candidate-list">
						{assets.length > 1 &&
							candidates.some(
								(candidate) => candidate.outputKind === "clip_index",
							) && (
								<label className="ad-source-assets">
									原片
									<select
										value={clip?.sourceAssetId ?? ""}
										onChange={(event) => {
											const next = candidates.find(
												(candidate) =>
													candidate.sourceAssetId === event.target.value,
											);
											if (next) preview(next.id);
										}}
									>
										{assets.map((assetId) => (
											<option key={assetId} value={assetId}>
												{
													candidates.find(
														(candidate) => candidate.sourceAssetId === assetId,
													)?.sourceName
												}
											</option>
										))}
									</select>
								</label>
							)}
						{visibleCandidates.map((c) => {
							const range = suggestions.get(c.id);
							return (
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
											{c.outputKind === "clip_index" && (
												<small>
													{seconds(range?.fromSec ?? c.sourceIn)}–
													{seconds(range?.toSec ?? c.sourceOut)} 秒
												</small>
											)}
											<small>{c.tags.join(" · ")}</small>
											{range?.reason && <small>{range.reason}</small>}
										</span>
									</button>
								</div>
							);
						})}
					</div>}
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
							disabled={
								saving ||
								(shot.search?.selectionOutcome === "not_selected" &&
									!chosenRange)
							}
							onClick={async () => {
								setSaving(true);
								try {
									await onSave({
										ids: selection,
										segmentId: segmentId || undefined,
										chosenRange,
									});
								} finally {
									setSaving(false);
								}
							}}
						>
							<Check size={14} />
							{indexed ? "保存选段" : "保存选择"}
						</button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
