import type { EditorCore } from "@/core";
import { runEditorTool, type StoredOperation, type ToolOutcome } from "@/lib/ad-runtime/host";
import { projectOperations } from "@/lib/ad-runtime/storage";
import { storageService } from "@/services/storage/service";
import type { Intent, WaitingSlot } from "../../../../../../rust/ad-script/conversation";
import { requestText } from "../../../../../../rust/ad-script/chat";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { deleteMediaCopies, mediaUsageSignature, readMediaUsage } from "../ad-library/delete-copies";
import { queryMaterials } from "./material-query";

type ResourceAction = NonNullable<WaitingSlot["resource"]>;
type Answer = { text: string; businessState?: "waiting" | "blocked" | "failed" | "succeeded" | "skipped";
	deletedProjectIds?: string[]; waitingSlot?: WaitingSlot; clips?: { label: string; url: string; kind?: "image" }[] };
const cancelled: Answer = { text: "已取消这次操作。", businessState: "skipped" };
const confirmChoices = [{ id: "confirm", label: "确认删除" }, { id: "cancel", label: "取消删除" }];
const quoted = /[「“『"]([^」”』"]+)[」”』"]/gu;
function requestedAssetNames(query: string, assets: Pick<Asset, "filename" | "assetId">[]) {
	const names = new Set<string>();
	const remaining = query.replace(quoted, (_, value: string) => { names.add(value); return "、"; });
	const known = new Set(assets.flatMap(a => [a.filename, a.assetId]));
	const clean = (part: string) => part.trim().replace(/^(?:(?:请|麻烦|帮我|把|将|删除|移除|删掉|批量|当前项目(?:中|里)?的?|素材(?:库中)?的?|原片|文件)\s*)+/u, "")
		.replace(/(?:删掉|删除|移除)?[。！!？?]*$/u, "").trim();
	for (const part of remaining.split(/[、，,；;\n]+/u)) {
		const target = clean(part);
		if (known.has(target)) { names.add(target); continue; }
		for (const term of target.split(/(?:以及|还有|和|与|及|\s+and\s+)/iu)) {
			const name = clean(term);
			if (known.has(name) || /\.(?:mp4|mov|m4v|mkv|webm|avi|png|jpe?g|webp)$/iu.test(name)) names.add(name);
		}
	}
	return [...names];
}

export async function handleResourceIntent({ intent, editor, projectId, runId, messageId, source, slot, reply, signal, projectIds }: {
	intent: Intent; editor: EditorCore; projectId: string; runId: string; messageId: string; source: string;
	projectIds?: string[]; slot?: WaitingSlot; reply?: string; signal: AbortSignal;
}): Promise<Answer | undefined> {
	if (intent !== "project_rename" && intent !== "project_delete" && intent !== "asset_delete" && intent !== "asset_query") return;
	const pending = slot?.resource;
	if (pending && (pending.projectId !== projectId || pending.name !== intent))
		return { text: "原来待确认的对象与本次请求不符，请重新指定。", businessState: "blocked" };
	if (pending && reply === "cancel") return cancelled;
	const original = pending ? slot!.request : source;
	const readProject = async () => (await storageService.loadProject({ id: projectId }))?.project;
	const project = await readProject();
	if (!project) return { text: "无法读到目标项目，请重新选择。", businessState: "blocked" };
	const list = async () => (await api.command<{ assets: Asset[] }>({ projectId, name: "asset_list", signal })).assets;
	if (intent === "asset_query")
		return queryMaterials({ source: original, projectId, runId, messageId, signal, assets: await list() });
	const wait = (text: string, resource: ResourceAction, choices?: WaitingSlot["choices"]): Answer => ({
		text, waitingSlot: { field: "resource", request: original, choices, resource }, businessState: "waiting",
	});
	const words = requestText(original);
	if (/不要|先别|别删|不删|暂不|预览|只看|如何|怎么|假如|是否|如果/u.test(words) ||
		!(intent === "project_rename" ? /改名|重命名|改成|改为|名称.*改/u : /删除|删掉|移除/u).test(words))
		return { text: "需要明确说明要对哪个对象执行这项操作。", businessState: "waiting" };
	const write = async (input: Record<string, unknown>, execute: () => Promise<void>,
		readBack: () => Promise<ToolOutcome<string> | undefined>, validate: () => Promise<boolean>, ownerId = projectId): Promise<Answer> => {
		const receipt = await runEditorTool({
			name: intent, entry: "chat", projectId: ownerId, input: { ...input, projectId: ownerId },
			runId, traceId: messageId, callId: messageId + "/" + intent, operationId: runId + "/" + intent + "/" + String(input.assetId ?? ownerId),
			validateTarget: async () => {
				signal.throwIfAborted();
				if (!await validate()) return { result: "conflict" as const, value: "操作范围已变化，请重新核对。" };
			},
			execute: async () => { try { await execute(); } catch (cause) { const observed = await readBack(); if (observed) return observed; throw cause; } const verified = await readBack();
				if (!verified) throw new Error("已发出操作，正在核对是否写入。");
				return verified; },
			reconcile: readBack,
		});
		return { text: receipt.value ?? receipt.message ?? "操作结果待核对。",
			businessState: receipt.status === "unknown" || receipt.businessResult === "partial" ? "waiting" :
				receipt.status === "completed" && receipt.businessResult === "success" ? "succeeded" : "failed" };
	};
	if (intent === "project_rename") {
		const newName = (pending && !slot?.choices?.length ? reply : original.match(/(?:改名为?|改成|改为|重命名为?|名称(?:改成|改为))\s*[：:]?\s*(.+)$/u)?.[1])
			?.trim().replace(/[。！!]+$/u, "").trim().replace(/^[「“『"]|[」”』"]$/gu, "").trim();
		if (!newName || newName.length > 80) return wait("这个项目要改成什么名称？", { name: intent, projectId });
		if (newName === project.metadata.name) return { text: "项目已经名为「" + newName + "」。", businessState: "succeeded" };
		const baseline = project.metadata.updatedAt.toISOString();
		return write({ name: newName, baseline }, () => editor.project.renameProject({ id: projectId, name: newName, expectedUpdatedAt: baseline }),
			async () => (await readProject())?.metadata.name === newName ? { result: "success", value: "已将项目从「" + project.metadata.name + "」改名为「" + newName + "」。" } : undefined,
			async () => (await readProject())?.metadata.updatedAt.toISOString() === baseline);
	}
	if (intent === "project_delete") {
		const ids = [...new Set(pending?.ids ?? projectIds ?? [projectId])];
		const inspect = async (id: string) => {
			const [saved, media] = await Promise.all([storageService.loadProject({ id }), storageService.listMediaMetadata(id)]);
			return { id, name: saved?.project.metadata.name, revision: saved?.project.metadata.updatedAt.toISOString(),
				scenes: saved?.project.scenes.length, media: media.map((a) => a.id).sort() };
		};
		const scope = await Promise.all(ids.map(inspect));
		const baseline = JSON.stringify(scope);
		if (reply !== "confirm" || pending?.baseline !== baseline)
			return wait("以下项目及其中的场景与媒体副本将被删除：\n" + scope.map((p) => p.name ?
				p.name + " · " + p.scenes + " 个场景，" + p.media.length + " 份媒体副本" : p.id + " · 已不可访问").join("\n") +
				"\n确认删除？", { name: intent, projectId, ids, baseline }, confirmChoices);
		const activeProjectId = editor.project.getActiveOrNull()?.metadata.id;
		// Closing the active editor aborts the chat, so finish the other confirmed targets first.
		const deletionOrder = [...scope].sort((a, b) => Number(a.id === activeProjectId) - Number(b.id === activeProjectId));
		const rows = new Map<string, string>();
		const deletedProjectIds: string[] = [];
		for (const p of deletionOrder) {
			signal.throwIfAborted();
			if (!p.revision) { rows.set(p.id, p.id + " · 未找到该项目。"); continue; }
			const result = await write({ baseline: JSON.stringify(p), projectIds: [p.id], confirmationMessageId: messageId },
				() => editor.project.deleteProjects({ ids: [p.id], expectedUpdatedAt: p.revision }),
				async () => { const actual = await inspect(p.id);
					if (actual.revision) return;
					return actual.media.length ? { result: "partial", value: "已移除项目，仍有 " + actual.media.length + " 份媒体待清理。" } :
						{ result: "success", value: "项目及其媒体副本均已删除。" }; },
				async () => JSON.stringify(await inspect(p.id)) === JSON.stringify(p), p.id);
			rows.set(p.id, p.name + " · " + result.text);
			if (result.businessState === "succeeded") deletedProjectIds.push(p.id);
		}
		return { deletedProjectIds, text: scope.map(({ id }) => rows.get(id)).join("\n"),
			businessState: deletedProjectIds.length === ids.length ? "succeeded" : deletedProjectIds.length ? "waiting" : "blocked" };
	}
	const assets = await list();
	const previous = (await projectOperations<StoredOperation<string>>(projectId)).filter(row =>
		row.receipt.name === "asset_delete" && row.receipt.runId === runId && typeof row.input?.assetId === "string");
	const priorAssets = previous.flatMap(({ input }) => typeof input?.filename === "string" && typeof input.assetId === "string" ?
		[{ filename: input.filename, assetId: input.assetId }] : []);
	const objects = [...assets, ...priorAssets.filter(p => !assets.some(a => a.assetId === p.assetId))];
	const sourceNames = requestedAssetNames(original, objects);
	const selected = new Set(pending?.ids ?? (pending?.id ? [pending.id] : []));
	if (pending && reply && reply !== "confirm" && slot?.choices?.some(choice => choice.id === reply)) selected.add(reply);
	const choose = (label: string, options: Pick<Asset, "assetId" | "filename">[]) =>
		wait(label, { name: intent, projectId, ids: [...selected] }, [
			...options.map(a => ({ id: a.assetId, label: a.filename + " · " + a.assetId })),
			{ id: "cancel", label: "取消删除" },
		]);
	if (!pending?.baseline) {
		for (const name of sourceNames) {
			const matches = objects.filter(a => a.filename === name || a.assetId === name);
			if (!matches.length) return { text: "未找到素材「" + name + "」。请核对本次删除范围。", businessState: "blocked" };
			if (matches.length === 1) selected.add(matches[0].assetId);
			else if (!matches.some(a => selected.has(a.assetId))) return choose("有多份素材名为「" + name + "」，请选择具体原片。", matches);
		}
	}
	if (!selected.size) return assets.length ? choose("请按名称选择要删除的原片。", assets) :
		{ text: "目标项目没有可删除的素材。", businessState: "blocked" };
	const plans = [];
	const rows: Answer[] = [];
	const copyScope = (id: string, mediaRef: string) => ({
		editor, projectId, localIds: [], catalogIds: [id], sourceUrls: [api.mediaUrl(mediaRef)],
	});
	const readRemoval = async (id: string, filename: string, mediaRef: string): Promise<ToolOutcome<string> | undefined> => {
		const state = await api.command<{assetId: string; exists: boolean; cleanupPending: boolean}>({
			projectId, name: "asset_usage_get", input: { assetId: id }, signal,
		});
		if (state.assetId !== id || state.exists !== false) return;
		if (state.cleanupPending !== false) return { result: "partial", value: filename + " · 索引已移除，素材库文件仍待清理。" };
		const left = await readMediaUsage(copyScope(id, mediaRef));
		return left.length ? { result: "partial", value: filename + " · 索引已移除，" + left.length + " 个项目的副本仍待核对。" } :
			{ result: "success", value: "已删除素材「" + filename + "」的索引和工作台副本。" };
	};
	for (const id of [...selected].sort()) {
		const prior = previous.find(row => row.input?.assetId === id);
		const a = assets.find(item => item.assetId === id);
		if (prior) {
			let outcome: ToolOutcome<string> | undefined;
			if (prior.receipt.businessResult === "success")
				outcome = { result: "success", value: prior.receipt.value ?? "已核对原删除回执。" };
			else if (typeof prior.input?.filename === "string" && typeof prior.input.mediaRef === "string")
				outcome = await readRemoval(id, prior.input.filename, prior.input.mediaRef);
			rows.push({ text: outcome?.value || prior.receipt.message || "原删除操作结果仍待核对。",
				businessState: outcome?.result === "success" ? "succeeded" : "waiting" });
			continue;
		}
		if (!a) { rows.push({ text: id + " · 目标已不存在。", businessState: "blocked" }); continue; }
		const asset = await api.command<Asset>({ projectId, name: "asset_get", input: { assetId: id }, signal });
		if (asset.assetId !== id) throw new Error("素材详情与请求对象不符。");
		if (["running", "queued", "cancel_requested"].includes(asset.status)) {
			rows.push({ text: asset.filename + " 正在解析，待解析结束后可重试。", businessState: "waiting" }); continue;
		}
		const scope = copyScope(id, asset.mediaRef);
		const receipt = await runEditorTool({
			name: "asset_usage_get", entry: "chat", projectId, runId, traceId: messageId, callId: crypto.randomUUID(), input: { projectId, assetId: id },
			execute: async () => {
				const usage = await readMediaUsage(scope);
				return { result: "success", value: { usageKey: mediaUsageSignature(usage), references: usage.filter(r => r.removed.length)
					.map(r => ({ project: r.project.metadata.name, count: r.removed.length })) } };
			},
		});
		if (!receipt.value) { rows.push({ text: asset.filename + " · " + (receipt.message || "未查齐素材引用。"), businessState: "blocked" }); continue; }
		const { usageKey, references } = receipt.value;
		const baseline = JSON.stringify([id, asset.bindingRevision, asset.publishedRunId, usageKey]);
		plans.push({ asset, scope, usageKey, references, baseline });
	}
	const baseline = JSON.stringify(plans.map(p => p.baseline));
	const affected = plans.filter(p => p.references.length);
	if (plans.length && (affected.length || pending?.baseline) && (reply !== "confirm" || pending?.baseline !== baseline)) {
		const details = plans.map(p => p.asset.filename + " · " + (p.references.map(r => r.project + " " + r.count + " 个时间轴片段").join("、") || "无轨道引用"));
		return wait([...rows.map(r => r.text), ...details, "确认删除上述可删除素材、其工作台副本及列出的片段？"].join("\n"),
			{ name: intent, projectId, baseline, ids: [...selected] }, confirmChoices);
	}
	for (const { asset, scope, usageKey, references, baseline: assetBaseline } of plans) {
		signal.throwIfAborted();
		const id = asset.assetId;
		const result = await write({ assetId: id, assetIds: [id], filename: asset.filename, mediaRef: asset.mediaRef, baseline: assetBaseline, confirmationMessageId: references.length ? messageId : undefined },
			async () => { await deleteMediaCopies({ ...scope, approvedUsage: usageKey }); },
			async () => {
				const observed = await readRemoval(id, asset.filename, asset.mediaRef);
				if (observed?.result === "success" && references.length)
					observed.value += references.map(r => r.project + " 已移除 " + r.count + " 个片段。").join(" ");
				return observed;
			}, async () => {
				const current = (await list()).find(a => a.assetId === id);
				return current?.bindingRevision === asset.bindingRevision && current?.publishedRunId === asset.publishedRunId &&
					!!current && !["running", "queued", "cancel_requested"].includes(current.status) &&
					mediaUsageSignature(await readMediaUsage(scope)) === usageKey;
			});
		rows.push(result);
	}
	return { text: rows.map(r => r.text).join("\n"), businessState: rows.every(r => r.businessState === "succeeded") ? "succeeded" :
		rows.some(r => r.businessState === "waiting" || r.businessState === "succeeded") ? "waiting" : "blocked" };
}
