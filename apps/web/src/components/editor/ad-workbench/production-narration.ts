import type { EditorCore } from "@/core";
import { loadAiSettings } from "@/lib/ad-runtime/ai-settings-client";
import { attachGeneratedAudio, persistGeneratedAudio, synthesizeGeneratedAudio, type NarrationVoiceList } from "@/lib/ad-runtime/generated-audio";
import { storageService } from "@/services/storage/service";
import type { MediaAsset } from "@/media/types";
import { TICKS_PER_SECOND } from "@/wasm";
import { alignNarrationCaptions } from "../../../../../../rust/ad-script/audio/alignment";
import { buildProductionAudioAlignment } from "../../../../../../rust/ad-script/audio/production";
import type { SemanticCaptionPlan } from "../../../../../../rust/ad-script/semantic-timeline";
import type { SemanticRun } from "./semantic-ledger";
import { semanticCall } from "./semantic-io";

type Prepared = NonNullable<SemanticRun["prepared"]>;
type State = NonNullable<SemanticRun["generatedNarration"]>;
type AlignmentInput = Parameters<typeof alignNarrationCaptions>[0];

function attachProjectNarration(editor: EditorCore, projectId: string, asset: MediaAsset) {
	if (editor.project.getActiveOrNull()?.metadata.id !== projectId) {
		if (asset.url && !editor.media.getAssets().some(item => item.url === asset.url)) URL.revokeObjectURL(asset.url);
		throw new Error("配音已保存到发起项目。打开该项目后可继续时间线写入。");
	}
	attachGeneratedAudio(editor, asset);
}

export async function productionVoices(signal: AbortSignal) {
	const [response, settings] = await Promise.all([
		fetch("/api/ad-script/audio/voices", { cache: "no-store", signal }),
		loadAiSettings(),
	]);
	if (!response.ok) throw new Error("无法读取百炼音色及服务状态。");
	const listing: NarrationVoiceList = await response.json();
	return { ...listing, defaultVoice: settings.defaultVoice };
}

export async function storedProductionNarration({ editor, run, state }: { editor: EditorCore; run: SemanticRun; state: State }) {
	const id = state.assetId ?? `narration-${state.requestId}`;
	const asset = editor.media.getAssets().find(row => row.id === id) ?? await storageService.loadMediaAsset({ projectId: run.projectId, id });
	if (!asset) return;
	if (!asset.generatedNarration || asset.generatedNarration.requestId !== state.requestId ||
		asset.generatedNarration.text !== run.manuscript?.copy.text || asset.generatedNarration.voice !== state.voice || !asset.duration)
		throw new Error("已保存配音与当前采用稿、音色或操作不一致。");
	attachProjectNarration(editor, run.projectId, asset);
	return asset;
}

export async function synthesizeProductionNarration({ editor, run, state, signal }: { editor: EditorCore; run: SemanticRun; state: State; signal: AbortSignal }) {
	const recovered = await storedProductionNarration({ editor, run, state });
	if (recovered) return recovered;
	const request = { text: run.manuscript!.copy.text, voice: state.voice!, requestId: state.requestId };
	const blob = await synthesizeGeneratedAudio({ ...request, signal });
	signal.throwIfAborted();
	const asset = await persistGeneratedAudio({ ...request, projectId: run.projectId, blob });
	attachProjectNarration(editor, run.projectId, asset);
	return asset;
}

export async function recognizeNarration({ wav, signal }: { wav: Blob; signal: AbortSignal }) {
	const response = await fetch("/api/ad-script/audio/recognize", {
		method: "POST", body: wav, headers: { "Content-Type": "audio/wav" }, signal,
	});
	const value = await response.json();
	if (!response.ok) throw new Error(value.error ?? "百炼语音识别未完成。");
	if (!Array.isArray(value.words)) throw new Error("语音识别缺少字级时码。");
	const words: AlignmentInput["words"] = value.words;
	if (words.some(word => typeof word?.text !== "string" || !Number.isFinite(word.startSec) || !Number.isFinite(word.endSec)))
		throw new Error("语音识别返回了无效的字级时码。");
	return words;
}

export async function prepareNarrationAlignment({ run, prepared, wav, durationSec, signal, report }: {
	run: SemanticRun; prepared: Prepared; wav: Blob; durationSec: number; signal: AbortSignal; report: (detail: string) => void;
}) {
	const { captions, skillFingerprint } = await semanticCall<{ captions: SemanticCaptionPlan[]; skillFingerprint: string }>({ signal, input: {
		action: "narration_captions", projectId: run.projectId, taskId: run.taskId,
		revision: prepared.copy.revision, copy: prepared.copy, segments: prepared.segments,
	} });
	const base = { text: prepared.copy.text, ranges: captions.flatMap(row => row.ranges), durationSec };
	const fallback = () => alignNarrationCaptions({ ...base, words: [] });
	let placements = fallback();
	let alignmentIssue: string | undefined;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const words = await recognizeNarration({ wav, signal });
			placements = alignNarrationCaptions({ ...base, words, priorAligned: placements });
			alignmentIssue = placements.some(card => card.timing !== "aligned") ? "部分字幕未取得可靠口播时码。" : undefined;
			if (!alignmentIssue) break;
		} catch (error) {
			signal.throwIfAborted();
			alignmentIssue = error instanceof Error ? error.message : "语音识别未完成。";
		}
		if (!attempt) report(`${alignmentIssue} 正在自动重新对齐。`);
	}
	return { captions, skillFingerprint, alignmentIssue,
		...buildProductionAudioAlignment({ captions, segments: prepared.segments, placements, durationSec,
			minimumSeconds: 1 / TICKS_PER_SECOND }) };
}
