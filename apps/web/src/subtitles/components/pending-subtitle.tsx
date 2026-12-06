import { useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAssetsPanelStore } from "@/components/editor/panels/assets/assets-panel-store";
import type { EditorCore } from "@/core";
import { useEditor } from "@/editor/use-editor";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { buildSemanticSubtitle } from "@/lib/ad-timeline/semantic-elements";
import { projectTimelineWriteLock } from "@/lib/ad-timeline/write-lock";
import { storageService } from "@/services/storage/service";
import { buildEmptyTrack } from "@/timeline/placement";
import type { TextTrack, TScene } from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { mediaTimeFromSeconds, roundMediaTime, TICKS_PER_SECOND } from "@/wasm";

export interface PendingSubtitle {
	projectId: string;
	sceneId: string;
	segmentId: string;
	range: { start: number; end: number };
	text: string;
	anchorSec: number;
}

const useDraft = create<{ item?: PendingSubtitle }>()(() => ({}));

function captionTracks(scene: TScene) {
	return scene.tracks.overlay.filter((track): track is TextTrack => track.type === "text");
}

export function existingPendingSubtitle(scene: TScene, item: PendingSubtitle) {
	for (const track of captionTracks(scene)) {
		const element = track.elements.find(({ ad }) => ad?.role === "subtitle" && ad.rowId === item.segmentId &&
			ad.copyRange?.start === item.range.start && ad.copyRange?.end === item.range.end);
		if (element) return { element, trackId: track.id };
	}
}

export async function locatePendingSubtitle(editor: EditorCore, item: PendingSubtitle) {
	const scene = editor.scenes.getScenes().find(({ id }) => id === item.sceneId);
	if (editor.project.getActiveOrNull()?.metadata.id !== item.projectId || !scene)
		throw new Error("该版本对应的时间线已不可访问。");
	if (editor.scenes.getActiveSceneOrNull()?.id !== scene.id) await editor.scenes.switchToScene({ sceneId: scene.id });
	const existing = existingPendingSubtitle(scene, item);
	const before = captionTracks(scene).flatMap(({ elements }) => elements.flatMap((element) => {
		const range = element.ad?.role === "subtitle" ? element.ad.copyRange : undefined;
		return range && range.end <= item.range.start ? [{ element, end: range.end }] : [];
	}));
	const previous = before.sort((a, b) => b.end - a.end)[0]?.element;
	const anchor = existing?.element.startTime ?? (previous
		? roundMediaTime({ time: previous.startTime + previous.duration }) : mediaTimeFromSeconds({ seconds: item.anchorSec }));
	editor.playback.pause();
	editor.playback.seek({ time: anchor });
	if (existing) editor.selection.setSelectedElements({ elements: [{ trackId: existing.trackId, elementId: existing.element.id }] });
	useDraft.setState({ item });
	useAssetsPanelStore.getState().setActiveTab("captions");
}

async function savePendingSubtitle(editor: EditorCore, item: PendingSubtitle, text: string, durationSec: number) {
	const startTime = editor.playback.getCurrentTime();
	return navigator.locks.request(projectTimelineWriteLock(item.projectId), async () => {
		if (editor.save.getIsDirty()) await editor.save.flush();
		const saved = (await storageService.loadProject({ id: item.projectId }))?.project;
		const scene = editor.scenes.getActiveSceneOrNull();
		if (editor.project.getActiveOrNull()?.metadata.id !== item.projectId || scene?.id !== item.sceneId || !saved)
			throw new Error("请在这条字幕对应的场景中添加。");
		const live = editor.scenes.getScenes();
		if (saved.scenes.length !== live.length || saved.scenes.some((previous) => {
			const current = live.find(({ id }) => id === previous.id);
			return !current || timelineRevision(current.tracks) !== timelineRevision(previous.tracks);
		})) throw new Error("时间线已更新，请查看最新工程后再添加字幕。");
		const existing = existingPendingSubtitle(scene, item);
		if (existing) return existing;
		const duration = mediaTimeFromSeconds({ seconds: durationSec });
		const endTime = startTime + duration;
		if (!text.trim() || !Number.isFinite(durationSec) || duration <= 0 || endTime > editor.timeline.getTotalDuration())
			throw new Error("请输入字幕和有效时长，结束位置须在当前时间线内。");
		const subtitleTracks = captionTracks(scene);
		if (subtitleTracks.some((track) => track.elements.some((element) =>
			(/^广告字幕$|^字幕(?:\s|$)/u.test(track.name) || element.ad?.role === "subtitle" ||
				element.subtitleTimingSource === "imported" || /^Caption \d+$/.test(element.name)) &&
			startTime < element.startTime + element.duration && element.startTime < endTime,
		))) throw new Error("所选时段已有字幕，请移动播放头或缩短字幕时长。");
		const element = buildSemanticSubtitle({
			card: { range: item.range, timeline: { startSec: startTime / TICKS_PER_SECOND, endSec: endTime / TICKS_PER_SECOND } },
			content: text.trim(), rowId: item.segmentId, canvas: editor.scenes.getActiveSettings().canvasSize,
		});
		const currentTrack = subtitleTracks.find((track) => track.name === "广告字幕" && !track.hidden);
		const track = currentTrack ?? buildEmptyTrack({ id: generateUUID(), type: "text", name: "广告字幕" });
		const updated = { ...track, elements: [...track.elements, element] };
		const tracks = { ...scene.tracks, overlay: currentTrack
			? scene.tracks.overlay.map((entry) => entry.id === track.id ? updated : entry)
			: [...scene.tracks.overlay, updated] };
		editor.timeline.updateTracks(tracks);
		try {
			await editor.project.saveCurrentProject({ throwOnError: true, expectedUpdatedAt: saved.metadata.updatedAt.toISOString() });
		} catch (error) {
			if (editor.scenes.getActiveSceneOrNull()?.tracks === tracks) editor.timeline.updateTracks(scene.tracks);
			throw error;
		}
		const checked = (await storageService.loadProject({ id: item.projectId }))?.project.scenes.find(({ id }) => id === item.sceneId);
		const applied = checked && existingPendingSubtitle(checked, item);
		if (applied?.element.id !== element.id) throw new Error("没有读回新字幕，请重新打开视频核对。");
		return applied;
	});
}

export function PendingSubtitleEditor() {
	const item = useDraft((state) => state.item);
	const active = useEditor((editor) => item && editor.project.getActiveOrNull()?.metadata.id === item.projectId &&
		editor.scenes.getActiveSceneOrNull()?.id === item.sceneId);
	return active && item ? <PendingSubtitleForm key={`${item.sceneId}:${item.range.start}:${item.range.end}`} item={item} /> : null;
}

function PendingSubtitleForm({ item }: { item: PendingSubtitle }) {
	const editor = useEditor();
	const playhead = useEditor((current) => current.playback.getCurrentTime());
	const existing = useEditor((current) => {
		const scene = current.scenes.getActiveSceneOrNull();
		return scene ? existingPendingSubtitle(scene, item)?.element.id : undefined;
	});
	const [text, setText] = useState(item.text);
	const [duration, setDuration] = useState("1");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	return (
		<form className="mx-1 mb-3 grid gap-2 rounded-md border p-3" onSubmit={async (event) => {
			event.preventDefault();
			if (saving || existing) return;
			setSaving(true);
			setError("");
			try {
				const result = await savePendingSubtitle(editor, item, text, Number(duration));
				if (editor.scenes.getActiveSceneOrNull()?.id === item.sceneId)
					editor.selection.setSelectedElements({ elements: [{ trackId: result.trackId, elementId: result.element.id }] });
				toast.success("字幕已保存到当前时间线");
			} catch (error) {
				setError(error instanceof Error ? error.message : "无法保存字幕。");
			} finally {
				setSaving(false);
			}
		}}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-sm font-medium">{existing ? "字幕已补录" : "补录待处理字幕"}</p>
				<Button size="sm" variant="ghost" onClick={() => useDraft.setState({ item: undefined })}>关闭</Button>
			</div>
			{existing ? <Button size="sm" variant="outline" onClick={() => void locatePendingSubtitle(editor, item)}>选中时间线字幕</Button> : <>
				<label className="text-xs" htmlFor="pending-subtitle-text">字幕文字</label>
				<Textarea id="pending-subtitle-text" value={text} onChange={(event) => setText(event.target.value)} />
				<p className="text-xs text-muted-foreground">移动播放头选择起点，当前位置 {(playhead / TICKS_PER_SECOND).toFixed(2)} 秒。</p>
				<label className="text-xs" htmlFor="pending-subtitle-duration">字幕时长（秒）</label>
				<Input id="pending-subtitle-duration" type="number" min="0.01" step="0.01" value={duration} onChange={(event) => setDuration(event.target.value)} />
				{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
				<Button type="submit" size="sm" disabled={saving || !text.trim() || !(Number(duration) > 0)}>{saving ? "正在保存…" : "添加到播放头"}</Button>
			</>}
		</form>
	);
}
