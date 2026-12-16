import type { EditorCore } from "@/core";
import { applyMusicVolume, readMusicClips } from "@/lib/ad-timeline/music-volume";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { publishSemanticScene, readSemanticTimeline } from "@/lib/ad-timeline/semantic";
import { projectTimelineWriteLock } from "@/lib/ad-timeline/write-lock";
import { storageService } from "@/services/storage/service";
import { VOLUME_DB_MAX, VOLUME_DB_MIN } from "@/timeline/audio-constants";
import type { SceneTracks, TScene } from "@/timeline/types";
import { musicVolumeChanges, verifyMusicChanges, type MusicChange } from "../../../../../../rust/ad-script/music-volume";
import { advance, confirmWrite, resumeWorkflow } from "../../../../../../rust/ad-script/rolling-workflow";
import { requireWriteRetry } from "../../../../../../rust/ad-script/rolling-adjustment";
import { startAdjustment, persistAdjustment } from "./rolling-revision";
import { publishSemanticVersion, readLatestSemanticVersion, type SavedSemanticVersion, type SemanticRun } from "./semantic-ledger";

function pictures(tracks: SceneTracks) {
	return [tracks.main, ...tracks.overlay].flatMap(track =>
		track.type === "video" ? [{ trackId: track.id, hidden: track.hidden, elements: track.elements }] : []);
}

export async function adjustMusicVolume({
	run, editor, baseline, signal, status, answer, restart, attempt, reverse, retryWrite,
}: {
	run: SemanticRun; editor: EditorCore; baseline: SavedSemanticVersion; signal: AbortSignal;
	status: (message: string) => void; answer?: string; restart?: boolean; attempt?: number; reverse?: MusicChange[]; retryWrite?: boolean;
}) {
	const { operationId, taskId, projectId, sceneId, edit } = run;
	if (!edit || !run.workflow || edit.projectStep || (edit.request.kind !== "music_volume" && !reverse))
		throw new Error("未找到有明确授权的背景音乐调整。");
	const request = edit.request;
	const clips = (scene: TScene) => readMusicClips({
		tracks: scene.tracks, assets: editor.media.getAssets(), narrationId: run.narrationSource?.elementId,
		selected: editor.selection.getSelectedElements(),
	});
	const project = async () => {
		const saved = (await storageService.loadProject({ id: projectId }))?.project;
		if (!saved || editor.project.getActiveOrNull()?.metadata.id !== projectId) throw new Error("当前工程不可用。");
		return saved;
	};
	const liveSource = () => {
		const scene = editor.scenes.getActiveSceneOrNull();
		if (scene?.id !== baseline.sceneId || scene.tracks.main.adSemanticGeneration?.operationId !== baseline.operationId ||
			timelineRevision({ ...scene.tracks, audio: baseline.snapshot.scene.tracks.audio }) !== baseline.revision)
			throw new Error("请先打开目标视频的最新版本并核对时间线。");
		return scene;
	};
	if (request.kind === "music_volume" && !request.scope) {
		try {
			const scene = liveSource();
			const changes = musicVolumeChanges(clips(scene), request.factor, { min: VOLUME_DB_MIN, max: VOLUME_DB_MAX });
			request.scope = { revision: timelineRevision(scene.tracks), changes };
		} catch (error) {
			// Keep a blocked checkpoint even if the BGM track must be supplied before planning.
			const { copy } = baseline.arrangement;
			run.rolling = resumeWorkflow(run.rolling, {
				projectId, taskId, runId: operationId, sceneId, mode: "adjust", targets: [baseline.sceneId],
				manuscript: copy.text, copyRevision: copy.revision, attempt: attempt ?? 1,
			}, answer, restart);
			throw error;
		}
	}
	const changes = request.kind === "music_volume" ? request.scope!.changes : reverse!;
	const revision = request.kind === "music_volume" ? request.scope!.revision : baseline.revision;
	status("正在核对背景音乐轨和调整范围…");
	// The user may have supplied a separate audio track after the video was saved.
	const cp = reverse && run.rolling ? run.rolling :
		await startAdjustment({ run, baseline: { ...baseline, revision }, signal, answer, restart, attempt });
	delete run.workbenchWait;
	const arrangement = run.arrangement ??= { ...baseline.arrangement, revision: baseline.arrangement.revision + 1 };
	const summary = changes.map(c => "「" + c.name + "」" + c.before.db.toFixed(2) + " dB → " + c.after.db.toFixed(2) + " dB").join("、");
	edit.summary = "背景音乐 " + summary + "。";
	const settle = async (scene: TScene) => {
		const pending = cp.core.pending;
		const patch = cp.core.proposal?.patch;
		if (!pending || pending.operationId !== operationId || scene.id !== sceneId ||
			!patch || typeof patch !== "object" || !("expectedRevision" in patch) ||
			timelineRevision(scene.tracks) !== patch.expectedRevision)
			throw new Error("目标场景与音量调整的写入意图不一致，请核对时间线。");
		verifyMusicChanges(clips(scene), changes, "after");
		const actual = readSemanticTimeline({ scene, arrangement, operationId, assets: editor.media.getAssets() });
		const card = await publishSemanticVersion({ run: { ...run, arrangement }, revision: actual.revision,
			segmentElements: actual.segmentElements, snapshot: { scene, settings: actual.generation.settings } });
		confirmWrite(cp, actual.revision);
		return { text: "已保存视频 V" + card.number + "。" + edit.summary, semanticCard: card };
	};
	return navigator.locks.request(projectTimelineWriteLock(projectId), { signal }, async () => {
		if (editor.save.getIsDirty()) await editor.save.flush();
		const saved = await project();
		const written = saved.scenes.find(s => s.id === sceneId);
		if (written) return settle(written);
		if (editor.scenes.getScenes().some(s => s.id === sceneId)) throw new Error("音量写入结果仍待核实，未重放。");
		const latest = await readLatestSemanticVersion({ projectId, taskId });
		const original = saved.scenes.find(s => s.id === baseline.sceneId);
		const source = liveSource();
		if (latest?.number !== baseline.number || !original || timelineRevision(original.tracks) !== revision ||
			timelineRevision(source.tracks) !== revision)
			throw new Error("调整前的实际音轨或版本已改变，请重新定位。");
		signal.throwIfAborted();
		if (cp.core.pending)
			advance(cp, { type: "receipt", operationId, fingerprint: cp.core.pending.fingerprint, result: "absent" });
		requireWriteRetry(cp.core, retryWrite);
		verifyMusicChanges(clips(source), changes, "before");
		const tracks = applyMusicVolume({ tracks: source.tracks, changes });
		const patch = { sourceSceneId: source.id, changes, expectedRevision: timelineRevision(tracks) };
		if (cp.core.phase === "executing") {
			advance(cp, { type: "submit", baseline: revision, patch,
				beforePictures: pictures(source.tracks), afterPictures: pictures(tracks) });
			await persistAdjustment(run);
		}
		if (request.preview) return {
			text: "V" + baseline.number + " 的调整方案\n" + edit.summary + (edit.reviewOnly ? "" : "\n发送「确认执行方案」可保存新版本。"),
			semanticTaskId: taskId,
			...(!edit.reviewOnly && { semanticProposal: operationId }),
		};
		if (cp.core.reflect?.result !== "skipped") throw new Error("音量调整意外改变了画面，请重新核对。");
		advance(cp, { type: "write", actor: "main", operationId, patch, baseline: revision, fingerprint: cp.core.proposal!.fingerprint });
		await persistAdjustment(run);
		signal.throwIfAborted();
		if (timelineRevision(liveSource().tracks) !== revision) throw new Error("写入前音轨已变化。");
		status("正在保存并读回背景音乐音量…");
		await publishSemanticScene({ editor, operationId, arrangement,
			scene: { ...source, id: sceneId, isMain: false, tracks, createdAt: new Date(), updatedAt: new Date() },
			nativeEdit: source.tracks.main.adSemanticGeneration?.nativeEdit,
			settings: structuredClone(editor.project.getActive().settings) });
		const scene = (await project()).scenes.find(s => s.id === sceneId);
		if (!scene) throw new Error("音轨保存结果待核实。");
		return settle(scene);
	});
}
