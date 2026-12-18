import { EditorCore } from "@/core";
import { downloadBuffer, getExportFileExtension, getExportMimeType, type ExportOptions, type ExportResult } from "@/export";
import { DEFAULT_EXPORT_OPTIONS } from "@/export/defaults";
import { issueEditorConfirmation, runEditorTool } from "@/lib/ad-runtime/host";
import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { captureAdExport, releaseAdExport } from "@/lib/ad-timeline/export";
import { beginAdExport, confirmAdExport, finishAdExport, getAdExportJob } from "@/lib/ad-timeline/export-store";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { verifyRenderedVideo } from "@/lib/ad-timeline/verify-export";
import { processMediaAssets } from "@/media/processing";
import { isProjectObjectRef, matchesProjectRef } from "../../../../../../rust/ad-script/project-facts";
import { api } from "../ad-library/client";
import type { Asset, UploadCategory } from "../ad-library/types";
import { readSemanticVersion } from "./semantic-ledger";

export async function exportProjectFromChat({ editor, projectId, taskId, runId, request, ref, format, signal, transfer }: {
	editor: EditorCore; projectId: string; taskId?: string; runId: string; request: string; ref: unknown; format?: unknown; signal: AbortSignal;
	transfer?: { expectedRevision?: string; save: (buffer: ArrayBuffer) => Promise<void> };
}): Promise<PiWorkbenchReply> {
	const requestedVersion = request.match(/[VvＶｖ]\s*(\d+)/u)?.[1];
	const reference = isProjectObjectRef(ref) && !ref.segmentId && ref.projectId === projectId ? ref : undefined;
	if (transfer && requestedVersion && reference?.version !== Number(requestedVersion))
		return { status: "waiting", value: "指定的版号与导出引用不符。" };
	if (ref && !reference || requestedVersion && !reference && !taskId)
		return { status: "waiting", value: "请先定位用户要求导出的完整保存版本。" };
	const saved = reference ? await readSemanticVersion({ projectId, taskId: reference.taskId, number: reference.version }) :
		requestedVersion && taskId ? await readSemanticVersion({ projectId, taskId, number: Number(requestedVersion) }) : undefined;
	if (reference && (!saved || !matchesProjectRef(saved, reference)))
		return { status: "expired", value: "所选版本已变化，请重新定位。" };
	if (requestedVersion && !saved)
		return { status: "no-match", value: "未找到指定保存版本。" };
	return EditorCore.withProject(editor, projectId, async target => {
		const scene = saved?.snapshot.scene ?? target.scenes.getActiveSceneOrNull();
		if (!scene) return { status: "unresolved", value: "目标项目没有可导出的场景。" };
		const scope: [string, string] = [projectId, scene.id];
		const snapshot = captureAdExport({ editor: target, source: saved?.snapshot });
		if (!snapshot) return { status: "waiting", value: "此场景还没有可核实的广告成片。" };
		const options: ExportOptions = { ...DEFAULT_EXPORT_OPTIONS, format: format === "webm" ? "webm" : "mp4", fps: snapshot.settings.fps };
		const operationId = runId + "/export/" + scene.id + "/" + snapshot.revision;
		try {
			if (transfer && !reference && transfer.expectedRevision !== snapshot.revision)
				return { status: "expired", value: "当前工作轨已变化，请重新读取导出目标。" };
			const expected = await getAdExportJob(scope);
			if (expected?.operationId === operationId && expected.state === "rendered")
				return { status: "completed", value: { state: "rendered", revision: snapshot.revision, filename: snapshot.filename + "." + options.format } };
			if (expected?.state === "rendering" || target.project.getExportState().isExporting)
				return { status: "waiting", value: "这个场景已在渲染，需等实际结果。" };
			const identity = { name: "export_start" as const, entry: transfer ? "mcp" as const : "chat" as const, runId, projectId,
				input: { projectId, sceneId: scene.id, snapshotId: scene.id + "/" + snapshot.revision, settings: options } };
			const started = await runEditorTool({
				...identity, callId: crypto.randomUUID(), operationId,
				confirmation: issueEditorConfirmation({ ...identity, source: { kind: transfer ? "mcp-export" : "project-turn", id: runId, text: request } }),
				validateTarget: async () => {
					signal.throwIfAborted();
					const actual = target.scenes.getActiveSceneOrNull();
					if (!saved && (!actual || actual.id !== scene.id || timelineRevision(actual.tracks) !== snapshot.revision))
						return { result: "conflict" as const, value: null };
				},
				execute: async () => ({ result: "success", value: await confirmAdExport({
					scope, snapshot, options, expectedId: expected?.id ?? null, operationId,
				}) }),
			});
			if (started.status !== "completed" || !started.value)
				return { status: "waiting", value: started.message || "导出快照未确认。" };
			const attempt = await beginAdExport({ scope, jobId: started.value.id });
			const cancel = () => target.project.cancelExport();
			let desktopFile: ExportResult["desktopFile"];
			signal.addEventListener("abort", cancel, { once: true });
			try {
				signal.throwIfAborted();
				const result = await target.project.export({
					snapshot: attempt.snapshot, options,
					// MCP consumes a buffer and does not present a save dialog.
					desktopFilename: transfer ? undefined : snapshot.filename,
				});
				desktopFile = result.desktopFile;
				if (result.cancelled || signal.aborted) {
					await finishAdExport({ job: attempt.job, state: "cancelled", detail: "导出已取消。" });
					return { status: "cancelled", value: "导出已取消。" };
				}
				if (result.success && desktopFile) {
					const confirmed = await finishAdExport({ job: attempt.job, state: "rendered" });
					if (!confirmed) throw new Error("导出任务已被更新，未保存本次视频。");
					signal.throwIfAborted();
					const { filename, bytes } = desktopFile;
					await desktopFile.save();
					desktopFile = undefined;
					return { status: "completed", value: {
						state: "rendered", filename, sceneId: scene.id, revision: snapshot.revision, bytes,
					} };
				}
				if (!result.success || !result.buffer) throw new Error(result.error || "未生成视频文件。");
				const mime = getExportMimeType({ format: options.format });
				await verifyRenderedVideo({ buffer: result.buffer, mime });
				signal.throwIfAborted();
				if (transfer) await transfer.save(result.buffer);
				signal.throwIfAborted();
				const confirmed = await finishAdExport({ job: attempt.job, state: "rendered" });
				if (!confirmed) throw new Error("导出任务已被更新，未提交本次下载。");
				const filename = snapshot.filename + getExportFileExtension({ format: options.format });
				if (transfer) return { status: "completed", value: {
					state: "rendered", filename, sceneId: scene.id, revision: snapshot.revision, bytes: result.buffer.byteLength,
				} };
				downloadBuffer({ buffer: result.buffer, filename, mimeType: mime });
				return { status: "completed", value: { state: "rendered", filename, revision: snapshot.revision, downloadRequested: true } };
			} catch (error) {
				await finishAdExport({ job: attempt.job, state: signal.aborted ? "cancelled" : "failed",
					detail: error instanceof Error ? error.message : "导出失败。" });
				throw error;
			} finally {
				await desktopFile?.discard();
				signal.removeEventListener("abort", cancel);
				releaseAdExport(attempt.snapshot);
				target.project.clearExportState();
			}
		} finally {
			releaseAdExport(snapshot);
		}
	});
}

export async function uploadProjectFiles({ editor, projectId, files, skuId, category, signal }: {
	editor: EditorCore; projectId: string; files: File[]; skuId?: string; category?: UploadCategory; signal: AbortSignal;
}): Promise<PiWorkbenchReply> {
	if (!files.length) return { status: "waiting", value: "请在聊天中附上本次要上传的文件。" };
	return EditorCore.withProject(editor, projectId, async target => {
		const receipts: { filename: string; localId?: string; assetId?: string; status?: string; error?: string }[] = [];
		for (const file of files) {
			signal.throwIfAborted();
			const row: (typeof receipts)[number] = { filename: file.name };
			try {
				const [asset] = await processMediaAssets({ files: [file] });
				signal.throwIfAborted();
				if (!asset) throw new Error("无法读取此素材。");
				const local = await target.media.addMediaAsset({ projectId, asset });
				if (!local) throw new Error("素材未保存到项目。");
				row.localId = local.id;
				if (local.type !== "audio") {
					const sent = await api.upload<Asset>({ file, options: { skuId, uploadCategory: category }, signal });
					row.assetId = sent.assetId;
					const actual = await api.command<Asset>({ projectId, name: "asset_get", input: { assetId: sent.assetId }, signal });
					if (actual.assetId !== sent.assetId) throw new Error("登记素材尚未读回。");
					const sourceUrl = api.mediaUrl(actual.mediaRef);
					await target.media.linkAdLibraryAsset({ projectId, mediaId: local.id, adLibraryAssetId: actual.assetId,
						adSource: actual.boundSkuId ? { sourceAssetId: actual.assetId, skuId: actual.boundSkuId,
							sourceName: actual.filename, sourceUrl, key: sourceUrl, offset: 0, tags: actual.tags } : undefined });
					row.status = actual.status;
				} else row.status = "saved";
			} catch (error) {
				row.error = signal.aborted ? "已请求停止，请核对已登记的素材。" : error instanceof Error ? error.message : "素材结果待核对。";
			}
			receipts.push(row);
			if (signal.aborted) break;
		}
		window.dispatchEvent(new Event("opencut-ad-library-change"));
		return { status: receipts.length === files.length && receipts.every(row => !row.error) ? "completed" : "waiting",
			value: { projectId, receipts, requested: files.length } };
	});
}
