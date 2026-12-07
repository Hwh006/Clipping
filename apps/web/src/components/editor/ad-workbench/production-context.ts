import { api } from "../ad-library/client";
import type { Asset } from "../ad-library/types";
import { storageService } from "@/services/storage/service";
import { productionMaterialAvailability } from "../../../../../../rust/ad-script/production";
import { fetchCatalog } from "./projection";
import { readChatContext } from "./chat-store";
import { readSemanticManuscript } from "./semantic-ledger";

export async function readProductionContext({
	projectId,
	conversationId,
	productionId,
	taskId,
	waitingField,
	skuId,
	signal,
}: {
	projectId: string;
	conversationId: string;
	productionId?: string;
	taskId?: string;
	waitingField?: string;
	skuId?: string;
	signal: AbortSignal;
}) {
	signal.throwIfAborted();
	const stored = await storageService.loadProject({ id: projectId });
	if (!stored) throw new Error("目标项目不可访问。");
	const [catalog, { assets }, manuscript, chatContext] = await Promise.all([
		fetchCatalog({ projectId, signal }),
		api.command<{ assets: Asset[] }>({ projectId, name: "asset_list", signal }),
		productionId ? readSemanticManuscript({ projectId, chatId: conversationId, productionId }) : undefined,
		readChatContext({ projectId, chatId: conversationId, productionId, taskId }),
	]);
	signal.throwIfAborted();
	return {
		projectId,
		projectName: stored.project.metadata.name,
		conversationId,
		productionId,
		taskId,
		waitingField,
		hasManuscript: Boolean(manuscript || chatContext?.manuscriptRefs.length),
		chatContext,
		products: catalog.products.filter(({ status }) => !status || status === "active").map(({ id, name, skus }) => ({
			id, name, skus: skus.map(({ id, name }) => ({ id, name })),
		})),
		materials: assets.filter((asset) => !skuId || asset.boundSkuId === skuId).map((asset) => ({
			assetId: asset.assetId,
			filename: asset.filename,
			availability: productionMaterialAvailability(asset),
			status: asset.status,
			error: asset.error,
			skuId: asset.boundSkuId,
			publishedRunId: asset.publishedRunId,
		})),
	};
}
