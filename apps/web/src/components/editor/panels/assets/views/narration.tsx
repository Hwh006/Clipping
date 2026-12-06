"use client";

import { Check, Pause, Play, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { EditorCore } from "@/core";
import { useEditor } from "@/editor/use-editor";
import { openAiSettings, saveAiSettings, useAiSettings } from "@/lib/ad-runtime/ai-settings-client";
import {
	persistGeneratedAudio,
	placeManualNarration,
	synthesizeGeneratedAudio,
	type NarrationVoice,
	type NarrationVoiceList,
} from "@/lib/ad-runtime/generated-audio";
import { cn } from "@/utils/ui";
import type { MediaTime } from "@/wasm";
import { PanelView } from "./base-panel";

interface NarrationJob {
	projectId: string;
	projectName: string;
	sceneId: string;
	startTime: MediaTime;
	text: string;
	voice: string;
	settingsRevision?: string;
	requestId: string;
	controller: AbortController;
	state: "generating" | "saving" | "failed";
	blob?: Blob;
	error?: string;
}

const useNarrationJobs = create<Record<string, NarrationJob | undefined>>()(() => ({}));
const useUnavailableVoices = create<{ revision?: string; reasons: Record<string, string> }>()(() => ({ reasons: {} }));

function setJob(projectId: string, job?: NarrationJob) {
	useNarrationJobs.setState(({ [projectId]: _current, ...others }) =>
		job ? { ...others, [projectId]: job } : others, true);
}

async function generateNarration(editor: EditorCore, job: NarrationJob) {
	const running = useNarrationJobs.getState()[job.projectId];
	if (running && running.state !== "failed") return;
	setJob(job.projectId, job);
	const { projectId, projectName, requestId, text, voice, controller } = job;
	try {
		job.blob ??= await synthesizeGeneratedAudio({ text, voice, requestId, signal: controller.signal });
		controller.signal.throwIfAborted();
		setJob(projectId, { ...job, state: "saving" });
		const asset = await persistGeneratedAudio({ projectId, voice, text, blob: job.blob, requestId });
		try {
			await placeManualNarration({ ...job, visible: editor, asset });
		} finally {
			if (asset.url && !editor.media.getAssets().some(({ url }) => url === asset.url)) URL.revokeObjectURL(asset.url);
		}
		setJob(projectId);
		toast.success(`配音已添加到「${projectName}」的时间线`);
	} catch (cause) {
		if (controller.signal.aborted) {
			setJob(projectId);
			toast.info("已取消生成配音");
			return;
		}
		const error = cause instanceof Error ? cause.message : "配音处理失败。";
		if (cause instanceof Error && "code" in cause && cause.code === "VOICE_UNAVAILABLE") {
			useUnavailableVoices.setState((state) => ({
				revision: job.settingsRevision,
				reasons: { ...(state.revision === job.settingsRevision ? state.reasons : {}), [voice]: error },
			}));
		}
		setJob(projectId, { ...job, state: "failed", error });
		toast.error(`「${projectName}」配音未完成`, { description: error });
	}
}

export function NarrationView({ projectId }: { projectId: string }) {
	const editor = useEditor();
	const settings = useAiSettings((state) => state.settings);
	const currentJob = useNarrationJobs((state) => state[projectId]);
	const unavailable = useUnavailableVoices((state) => state.revision === settings?.revision ? state.reasons : undefined);
	const [catalog, setCatalog] = useState<NarrationVoiceList>();
	const [catalogError, setCatalogError] = useState("");
	const [reload, setReload] = useState(0);
	const [selectedId, setSelectedId] = useState<string>();
	const [text, setText] = useState("");
	const [previewError, setPreviewError] = useState("");
	const [playing, setPlaying] = useState<string>();
	const [savingDefault, setSavingDefault] = useState(false);
	const preview = useRef<HTMLAudioElement | null>(null);
	const selected = catalog?.voices.find(({ id }) => id === selectedId);
	const selectedUnavailable = selected && (selected.unavailableReason || unavailable?.[selected.id]);
	const busy = currentJob?.state === "generating" || currentJob?.state === "saving";

	useEffect(() => {
		const controller = new AbortController();
		setCatalog(undefined);
		setCatalogError("");
		void (async () => {
			try {
				const response = await fetch("/api/ad-script/audio/voices", { signal: controller.signal, cache: "no-store" });
				const result = await response.json();
				if (!response.ok || !Array.isArray(result.voices))
					throw new Error(result.error || "无法读取百炼实时音色。");
				if (!controller.signal.aborted) setCatalog(result);
			} catch (error) {
				if (!controller.signal.aborted)
					setCatalogError(error instanceof Error ? error.message : "无法读取百炼实时音色。");
			}
		})();
		return () => controller.abort();
	}, [reload, settings?.dashscopeRegion, settings?.dashscopeSource]);

	useEffect(() => () => {
		preview.current?.pause();
		preview.current = null;
	}, []);

	function previewVoice(voice: NarrationVoice) {
		preview.current?.pause();
		preview.current = null;
		setPreviewError("");
		if (voice.id === playing || !voice.previewUrl) {
			setPlaying(undefined);
			return;
		}
		const audio = new Audio(voice.previewUrl);
		preview.current = audio;
		setPlaying(voice.id);
		function finish(failed: boolean) {
			if (preview.current !== audio) return;
			setPlaying(undefined);
			preview.current = null;
			if (failed) setPreviewError(`无法播放「${voice.name}」的官方试听，请检查网络后重试。`);
		}
		audio.addEventListener("ended", () => finish(false), { once: true });
		audio.addEventListener("error", () => finish(true), { once: true });
		void audio.play().catch(() => finish(true));
	}

	async function toggleDefault(voice: NarrationVoice) {
		setSavingDefault(true);
		try {
			await saveAiSettings({ defaultVoice: settings?.defaultVoice === voice.id ? null : voice.id });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "无法保存默认音色。");
		} finally {
			setSavingDefault(false);
		}
	}

	function submit() {
		const project = editor.project.getActiveOrNull();
		const scene = editor.scenes.getActiveSceneOrNull();
		if (project?.metadata.id !== projectId || !scene || !selected || !text.trim() || !catalog?.configured || selectedUnavailable) return;
		void generateNarration(editor, {
			projectId, projectName: project.metadata.name, sceneId: scene.id, startTime: editor.playback.getCurrentTime(),
			text, voice: selected.id, settingsRevision: settings?.revision, requestId: crypto.randomUUID(), controller: new AbortController(), state: "generating",
		});
	}

	return (
		<PanelView title="配音" actions={<Button size="sm" variant="ghost" onClick={() => openAiSettings()}>百炼设置</Button>}>
			<div className="grid gap-3 px-1 pb-3 pt-1">
				{catalogError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
					<span>{catalogError}</span><Button size="sm" variant="outline" onClick={() => setReload((count) => count + 1)}>重新加载</Button>
				</div>}
				{!catalog && !catalogError && <p role="status" className="text-sm text-muted-foreground">正在读取实时音色…</p>}
				{catalog && !catalog.configured && <p className="text-sm text-muted-foreground">{catalog.unavailableReason || "添加百炼 API Key 后即可生成配音。"}</p>}
				{selected && <form className="grid gap-2 rounded-md border bg-muted/20 p-3" onSubmit={(event) => { event.preventDefault(); submit(); }}>
					<label htmlFor="narration-copy" className="text-sm font-medium">配音文案 · {selected.name}</label>
					<Textarea id="narration-copy" className="min-h-20 resize-y" placeholder="输入要朗读的中文文案" value={text} onChange={(event) => setText(event.target.value)} />
					{selectedUnavailable && <p className="text-xs text-muted-foreground">{selectedUnavailable}</p>}
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="text-xs text-muted-foreground">放在点击生成时的播放头位置</p>
						<Button type="submit" size="sm" disabled={busy || !catalog?.configured || !text.trim() || Boolean(selectedUnavailable)}>生成并上轨</Button>
					</div>
				</form>}
				{busy && <div className="flex items-center gap-2 text-sm" role="status">
					{currentJob.state === "saving" ? "正在保存并核对上轨…" : "正在生成配音…"}
					{currentJob.state === "generating" && <Button variant="outline" size="sm" onClick={() => currentJob.controller.abort()}>取消生成</Button>}
				</div>}
				{currentJob?.state === "failed" && <div className="grid gap-2 rounded-md border p-2 text-sm">
					<p role="alert" className="text-destructive">{currentJob.error}</p>
					<div className="flex gap-2">
						<Button size="sm" variant="outline" disabled={!currentJob.blob && Boolean(unavailable?.[currentJob.voice])} onClick={() => void generateNarration(editor, { ...currentJob, settingsRevision: settings?.revision, state: "generating", controller: new AbortController() })}>
							{currentJob.blob ? "重试保存并上轨" : "重试上次生成"}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setJob(projectId)}>关闭</Button>
					</div>
				</div>}
				{previewError && <p role="alert" className="text-xs text-destructive">{previewError}</p>}
				{catalog?.voices.length === 0 && <p className="text-sm text-muted-foreground">当前没有可读取的实时音色。</p>}
				<div className="grid gap-2" aria-label="百炼实时音色">
					{catalog?.voices.map((voice) => {
						const isDefault = settings?.defaultVoice === voice.id;
						const unavailableReason = voice.unavailableReason || unavailable?.[voice.id];
						return (
							<div key={voice.id} className={cn("group relative flex items-start gap-2 rounded-md border px-2 py-1.5 hover:bg-accent/40", selectedId === voice.id && "border-primary/70 bg-accent/40")}>
								<button type="button" aria-pressed={selectedId === voice.id} className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-primary" onClick={() => setSelectedId(voice.id)}>
									<span className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm font-medium">
										{voice.name}{isDefault && <span className="inline-flex items-center gap-1 text-xs text-primary"><Check size={12} />默认</span>}
									</span>
									<span className="block break-words text-xs text-muted-foreground">{[voice.id, voice.language].filter(Boolean).join(" · ")}</span>
									<span className="block break-words text-xs text-muted-foreground">{voice.description}</span>
									{unavailableReason && <span className="block text-xs text-muted-foreground">{unavailableReason}</span>}
								</button>
								<div className="flex shrink-0 items-center gap-0.5">
									<Button size="icon" variant="ghost" title={voice.previewUrl ? `试听 ${voice.name}` : "此音色当前没有预设试听"} aria-label={`${playing === voice.id ? "停止试听" : "试听"} ${voice.name}`} disabled={!voice.previewUrl} onClick={() => previewVoice(voice)}>
										{playing === voice.id ? <Pause /> : <Play />}
									</Button>
									<Button size="icon" variant="ghost" className="opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100" title={isDefault ? "取消默认音色" : "设为默认音色"} aria-label={isDefault ? `取消默认音色 ${voice.name}` : `设为默认音色 ${voice.name}`} disabled={savingDefault || !settings || (!isDefault && Boolean(unavailableReason))} onClick={() => void toggleDefault(voice)}>
										{isDefault ? <X /> : <Plus />}
									</Button>
								</div>
							</div>
						);
					})}
				</div>
			</div>
		</PanelView>
	);
}
