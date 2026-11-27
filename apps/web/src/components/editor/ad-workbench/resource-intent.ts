import type { EditorCore } from "@/core";
import { runEditorTool, type ToolOutcome } from "@/lib/ad-runtime/host";
import { storageService } from "@/services/storage/service";
import type { Intent, WaitingSlot } from "../../../../../../rust/ad-script/conversation";
import { rankedByIntent } from "../../../../../../rust/ad-script/search";
import { requestText } from "../../../../../../rust/ad-script/chat";
import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { deleteMediaCopies, mediaUsageSignature, readMediaUsage } from "../ad-library/delete-copies";
import { fetchCatalog } from "./projection";

type ResourceAction = NonNullable<WaitingSlot["resource"]>;
type Answer = { text: string; businessState?: "waiting" | "blocked" | "failed" | "succeeded" | "skipped";
	waitingSlot?: WaitingSlot; clips?: { label: string; url: string }[] };
const cancelled: Answer = { text: "已取消这次操作。", businessState: "skipped" };
const confirmChoices = [{ id: "confirm", label: "确认删除" }, { id: "cancel", label: "取消删除" }];
const quoted = /[「“『"]([^」”』"]+)[」”』"]/u;

export async function handleResourceIntent({ intent, editor, projectId, runId, messageId, source, slot, reply, signal }: {
	intent: Intent; editor: EditorCore; projectId: string; runId: string; messageId: string; source: string;
	slot?: WaitingSlot; reply?: string; signal: AbortSignal;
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
	if (intent === "asset_query") {
		const assets = await list();
		const direct = assets.filter((asset) => original.includes(asset.filename) || original.includes(asset.assetId));
		const listAll = /清单|列表|状态|多少|列出|所有|全部|有哪些素材|有(?:什么|哪些)原片|(?:素材|原片)有哪些/u.test(original) || direct.length > 0;
		const catalog = await fetchCatalog({ projectId, signal });
		const namedSkus = catalog.products.flatMap((product) => {
			const skus = product.skus.filter((sku) => original.includes(sku.name));
			return skus.length ? skus : original.includes(product.name) ? product.skus : [];
		});
		const scoped = (direct.length ? direct : assets).filter((asset) => !namedSkus.length || namedSkus.some(({ id }) => id === asset.boundSkuId));
		if (listAll || !scoped.length) return { text: scoped.length ? scoped.map((a) =>
			a.filename + " · " + a.status + (a.publishedRunId ? "（有已发布索引）" : "（未发布）")).join("\n") : "该项目在本次查询范围内没有原片。",
			businessState: "succeeded" };
		const sourceIds = new Set(scoped.map((a) => a.assetId));
		const term = original.replace(/(?:查找|查询|找一下|找出|帮我|请问|查一下|查看|看看|的画面|的素材|的原片)/gu, " ");
		const found = rankedByIntent(term, catalog.clips.filter((c) => c.sourceAssetId && sourceIds.has(c.sourceAssetId) && c.publishRevision)).filter((row) => row.score > 0);
		const unpublished = scoped.filter((a) => !a.publishedRunId).length;
		return { text: (found.length ? found.slice(0, 24).map(({ clip, matches }) =>
			clip.sourceName + " " + clip.sourceIn + "–" + clip.sourceOut + " 秒 · " + clip.label + "（索引命中：" + matches.join("、") + "）").join("\n") : "已发布索引中没有匹配画面。") +
			(unpublished ? "\n另有 " + unpublished + " 条原片尚无可用索引。" : ""),
			clips: found.slice(0, 24).map(({ clip }) => ({ label: clip.sourceName, url: clip.sourceUrl + "#t=" + clip.sourceIn + "," + clip.sourceOut })),
			businessState: found.length || !unpublished ? "succeeded" : "waiting" };
	}
	const wait = (text: string, resource: ResourceAction, choices?: WaitingSlot["choices"]): Answer => ({
		text, waitingSlot: { field: "resource", request: original, choices, resource }, businessState: "waiting",
	});
	const words = requestText(original);
	if (/不要|先别|别删|不删|暂不|预览|只看|如何|怎么|假如|是否|如果/u.test(words) ||
		!(intent === "project_rename" ? /改名|重命名|改成|改为|名称.*改/u : /删除|删掉|移除/u).test(words))
		return { text: "需要明确说明要对哪个对象执行这项操作。", businessState: "waiting" };
	const write = async (input: Record<string, unknown>, execute: () => Promise<void>,
		readBack: () => Promise<ToolOutcome<string> | undefined>, validate: () => Promise<boolean>): Promise<Answer> => {
		const receipt = await runEditorTool({
			name: intent, entry: "chat", projectId, input: { ...input, projectId },
			runId, traceId: messageId, callId: messageId + "/" + intent, operationId: runId + "/" + intent + "/" + messageId,
			validateTarget: async () => {
				signal.throwIfAborted();
				if (!await validate()) return { result: "conflict" as const, value: "操作范围已变化，请重新核对。" };
			},
			execute: async () => { await execute(); const verified = await readBack();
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
			?.trim().replace(/^[「“『"]|[」”』"。！!]$/gu, "").trim();
		if (!newName || newName.length > 80) return wait("这个项目要改成什么名称？", { name: intent, projectId });
		if (newName === project.metadata.name) return { text: "项目已经名为「" + newName + "」。", businessState: "succeeded" };
		const baseline = project.metadata.updatedAt.toISOString();
		return write({ name: newName, baseline }, () => editor.project.renameProject({ id: projectId, name: newName, expectedUpdatedAt: baseline }),
			async () => (await readProject())?.metadata.name === newName ? { result: "success", value: "已将项目改名为「" + newName + "」。" } : undefined,
			async () => (await readProject())?.metadata.updatedAt.toISOString() === baseline);
	}
	if (intent === "project_delete") {
		const media = await storageService.listMediaMetadata(projectId);
		const revision = project.metadata.updatedAt.toISOString();
		const readScope = async () => JSON.stringify([(await readProject())?.metadata.updatedAt.toISOString(),
			(await storageService.listMediaMetadata(projectId)).map((a) => a.id).sort()]);
		const baseline = JSON.stringify([revision, media.map((a) => a.id).sort()]);
		if (reply !== "confirm" || pending?.baseline !== baseline)
			return wait("删除项目「" + project.metadata.name + "」将移除 " + project.scenes.length + " 个场景及项目中的 " + media.length +
				" 份媒体副本。确认删除？", { name: intent, projectId, baseline }, confirmChoices);
		return write({ baseline }, () => editor.project.deleteProjects({ ids: [projectId], expectedUpdatedAt: revision }),
			async () => { const [saved, copies] = await Promise.all([readProject(), storageService.listMediaMetadata(projectId)]);
				if (saved) return;
				return copies.length ? { result: "partial", value: "项目已移除，仍有 " + copies.length + " 份项目媒体待清理。" } :
					{ result: "success", value: "已核对项目及其媒体副本均已删除。" }; }, async () => await readScope() === baseline);
	}
	const assets = await list();
	const requested = original.match(quoted)?.[1];
	const matched = assets.filter((asset) => requested ? requested === asset.assetId || requested === asset.filename :
		original.includes(asset.filename) || original.includes(asset.assetId));
	const selectedId = pending?.id ?? (pending && !pending.baseline ? reply : undefined);
	const asset = selectedId ? assets.find((entry) => entry.assetId === selectedId) : matched.length === 1 ? matched[0] : undefined;
	if (!asset) {
		const options = matched.length ? matched : assets;
		if (!options.length) return { text: "目标项目中没有可删除的素材。", businessState: "blocked" };
		return wait("请按名称选择要删除的原片。", { name: intent, projectId },
			[...options.map(({ assetId, filename }) => ({ id: assetId, label: filename + " · " + assetId })), { id: "cancel", label: "取消删除" }]);
	}
	if (["running", "queued", "cancel_requested"].includes(asset.status)) return { text: asset.filename + " 正在解析，请在解析结束后重试。", businessState: "waiting" };
	const scope = { editor, projectId, localIds: [], catalogIds: [asset.assetId], sourceUrls: [api.mediaUrl(asset.mediaRef)] };
	const usage = await readMediaUsage(scope);
	const usageKey = mediaUsageSignature(usage);
	const baseline = JSON.stringify([asset.assetId, asset.bindingRevision, asset.publishedRunId, usageKey]);
	const references = usage.filter((row) => row.removed.length);
	if (references.length && (reply !== "confirm" || pending?.baseline !== baseline))
		return wait("素材「" + asset.filename + "」在以下项目被引用：\n" + references.map((row) =>
			row.project.metadata.name + " · " + row.removed.length + " 个时间轴片段").join("\n") +
			"\n确认删除这些片段及 OpenCut 保存的副本？", { name: intent, projectId, baseline, id: asset.assetId }, confirmChoices);
	const check = async () => {
		const current = (await list()).find((a) => a.assetId === asset.assetId);
		return current?.bindingRevision === asset.bindingRevision && current.publishedRunId === asset.publishedRunId &&
			!["running", "queued", "cancel_requested"].includes(current.status) &&
			mediaUsageSignature(await readMediaUsage(scope)) === usageKey;
	};
	return write({ assetId: asset.assetId, baseline }, async () => { await deleteMediaCopies({ ...scope, approvedUsage: usageKey }); },
		async () => {
			const exists = (await list()).some((a) => a.assetId === asset.assetId);
			if (exists) return;
			const rest = await readMediaUsage(scope);
			return rest.length ? { result: "partial", value: "素材索引已删除，仍有 " + rest.length + " 个项目的副本待核对。" } :
				{ result: "success", value: "已删除素材「" + asset.filename + "」的索引、工作台副本和已确认的轨道引用。" };
		}, check);
}
