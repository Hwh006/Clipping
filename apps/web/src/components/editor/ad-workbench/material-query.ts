import { api } from "../ad-library/client";
import { statusText, type Asset } from "../ad-library/types";
import { runEditorTool } from "@/lib/ad-runtime/host";
import { fetchCatalog } from "./projection";

type VisualReceipt = {
	projectId: string; skuId: string; status: "selected" | "missing" | "blocked"; reason: string;
	assetId?: string; publishedRunId?: string; sourceName?: string; sourceUrl?: string;
	sourceIn?: number; sourceOut?: number; evidence?: { frameRef: string; frameAtSec: number }[];
};

export async function queryMaterials({ projectId, source, runId, messageId, signal, assets }: {
	projectId: string; source: string; runId: string; messageId: string; signal: AbortSignal; assets: Asset[];
}) {
	const catalog = await fetchCatalog({ projectId, signal });
	const namedSkus = catalog.products.flatMap(product => {
		const skus = product.skus.filter(sku => source.includes(sku.name));
		return skus.length ? skus : source.includes(product.name) ? product.skus : [];
	});
	const quotedFiles = [...source.matchAll(/[「“『"]([^」”』"]+)[」”』"]/gu)].map(m => m[1]).filter(name =>
		/\.(?:mp4|mov|m4v|mkv|webm|avi|png|jpe?g|webp)$/iu.test(name));
	const absent = quotedFiles.filter(name => !assets.some(a => a.filename === name));
	if (absent.length) return { text: "本次范围内未找到指定原片：" + absent.join("、"), businessState: "blocked" as const };
	const direct = assets.filter(asset => quotedFiles.length ? quotedFiles.includes(asset.filename) :
		source.includes(asset.filename) || source.includes(asset.assetId));
	if (!direct.length && /\.(?:mp4|mov|m4v|mkv|webm|avi|png|jpe?g|webp)\b/iu.test(source))
		return { text: "本次范围内未找到指定原片，请核对文件名。", businessState: "blocked" as const };
	const scoped = (direct.length ? direct : assets).filter(asset => !namedSkus.length || namedSkus.some(s => s.id === asset.boundSkuId));
	const requestsEvidence = /实帧|实拍|画面|能否看|能不能看|能看清|能证明|有没有拍|哪个片段|哪段|起止|时码/u.test(source);
	const listsOnly = !requestsEvidence && (/清单|列表|状态|多少|列出|所有|全部|有哪些素材|有(?:什么|哪些)原片|(?:素材|原片)有哪些/u.test(source) || direct.length > 0);
	if (!scoped.length) return { text: "该项目在本次查询范围内没有原片。", businessState: "succeeded" as const };
	if (listsOnly) {
		const detail = direct.length ? await Promise.all(scoped.map(asset => api.command<Asset>({
			projectId, name: "asset_get", input: { assetId: asset.assetId }, signal,
		}))) : scoped;
		return { text: detail.map(a => a.filename + " · " + statusText(a) + (a.publishedRunId ? "（有已发布索引）" : "（未发布）")).join("\n"), businessState: "succeeded" as const };
	}
	const groups = Map.groupBy(scoped.filter(a => a.boundSkuId && a.publishedRunId), a => a.boundSkuId!);
	const unpublished = scoped.filter(a => !a.boundSkuId || !a.publishedRunId).length;
	const lines: string[] = [];
	const clips: { label: string; url: string; kind?: "image" }[] = [];
	let blocked = false;
	for (const [skuId, candidates] of groups) {
		signal.throwIfAborted();
		const perSource = /全部|所有|每(?:个|份|条|段)|分别/u.test(source);
		for (const batch of perSource ? candidates.map(a => [a]) : [candidates]) {
			const assetIds = batch.map(a => a.assetId);
			const input = { projectId, skuId, targetSkuId: skuId, visual: source, assetIds, verifyVisual: true };
			const result = await runEditorTool<VisualReceipt>({
				name: "clip_search", entry: "chat", projectId, runId, traceId: messageId, callId: crypto.randomUUID(), input,
				execute: async () => {
					const value = await api.command<VisualReceipt>({ projectId, name: "clip_search", signal, input });
					signal.throwIfAborted();
					if (value.projectId !== projectId || value.skuId !== skuId) throw new Error("检索范围已变化，请重新查询。");
					if (value.status === "selected" && (!batch.some(a => a.assetId === value.assetId && a.publishedRunId === value.publishedRunId) ||
						!value.sourceUrl || !value.evidence?.length || !Number.isFinite(value.sourceIn) || !Number.isFinite(value.sourceOut)))
						throw new Error("未能核对本次原片区间及实帧。");
					return { value, result: value.status === "selected" ? "success" : value.status === "missing" ? "empty" : "partial" };
				},
			});
			const value = result.value;
			if (value?.status !== "selected") {
				lines.push(value?.reason || result.message || "本次查证未能完成。");
				blocked ||= value?.status !== "missing";
				continue;
			}
			const name = batch.find(a => a.assetId === value.assetId)!.filename;
			const span = name + " " + value.sourceIn + "–" + value.sourceOut + " 秒";
			lines.push(span + " · " + value.reason + "（实帧 " + value.evidence!.map(f => f.frameAtSec + " 秒").join("、") + "）");
			clips.push({ label: span, url: value.sourceUrl + "#t=" + value.sourceIn + "," + value.sourceOut });
			for (const frame of value.evidence!)
				clips.push({ label: name + " 实帧 " + frame.frameAtSec + " 秒", url: frame.frameRef, kind: "image" });
		}
	}
	if (unpublished) lines.push("本次范围内有 " + unpublished + " 条原片尚无可用索引。");
	return { text: lines.join("\n"), clips, businessState: blocked || (!clips.length && unpublished) ? "waiting" as const : "succeeded" as const };
}
