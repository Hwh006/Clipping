import type { EditorCore } from "@/core";
import { resolveScope } from "../../../../../../rust/ad-script/search";
import {
	asksCopyOptimization,
	retainedLines,
} from "../../../../../../rust/ad-script/copy";
import { readDurationConstraint } from "../../../../../../rust/ad-script/duration-constraint";
import { semanticCutRequest, semanticDraftIntent } from "../../../../../../rust/ad-script/semantic-request";
import { resolveProductionManuscript, semanticTaskIdentity } from "../../../../../../rust/ad-script/production";
import { suppliedCopyReply } from "../../../../../../rust/ad-script/production-request";
import type { AdCatalog } from "../../../../../../rust/ad-script/types";
import type { PendingAdBrief } from "../../../../../../rust/ad-script/chat";
import type { WaitingSlot } from "../../../../../../rust/ad-script/conversation";
import type { ChatTurn } from "./chat-sidebar";
import { executeSemanticRun, isSemanticCreationEnabled, semanticCall } from "./semantic-run";
import { semanticCreationClosed } from "../../../../../../rust/ad-script/semantic-availability";
import type { SemanticCopy } from "../../../../../../rust/ad-script/semantic-cut";
import {
	readSemanticManuscript,
	reserveSemanticRun,
	saveSemanticManuscript,
	type CopySource,
} from "./semantic-ledger";

export async function handleSemanticChat({
	turn,
	projectId,
	catalog,
	current,
	engine,
	editor,
	status,
	generate = false,
}: {
	generate?: boolean;
	turn: Pick<
		ChatTurn,
		| "chatId"
		| "draftId"
		| "productionId"
		| "projectProductions"
		| "message"
		| "messageId"
		| "pendingBrief"
		| "selectedSlot"
		| "signal"
		| "targetProjectId"
		| "images"
	>;
	projectId: string;
	catalog: AdCatalog;
	current?: { productId: string; skuId: string };
	engine: "local" | "codex";
	editor: EditorCore;
	status: (message: string) => void;
}) {
	const {
		message,
		messageId,
		chatId,
		draftId,
		productionId,
		selectedSlot,
		signal,
		targetProjectId,
		images,
	} = turn;
	const parsed = semanticCutRequest(message);
	const startsWithCopy = generate && parsed.copy !== undefined;
	const drafting = semanticDraftIntent(parsed.instruction);
	const pending = turn.pendingBrief?.semanticCut && !startsWithCopy
		? turn.pendingBrief
		: undefined;
	if (turn.pendingBrief && !pending && !generate) return;
	if (
		!pending &&
		!generate &&
		!drafting &&
		!(parsed.copy !== undefined && !parsed.instruction.trim())
	)
		return;
	const projectKey = { projectId: targetProjectId, chatId, productionId };
	const scoped = await readSemanticManuscript(projectKey);
	const compatibility = resolveProductionManuscript({
		productionId,
		records: turn.projectProductions ?? [],
		saved: scoped,
		legacy: productionId && !scoped
			? await readSemanticManuscript({ projectId: targetProjectId, chatId })
			: undefined,
	});
	const ownRecord = turn.projectProductions?.find((item) => item.id === productionId);
	const saved = compatibility.manuscript ?? (ownRecord?.copy ? {
		text: ownRecord.copy, source: "user" as const, retain: retainedLines(parsed.instruction),
	} : undefined);
	const instruction = pending?.query ?? parsed.instruction;
	const delegated = semanticDraftIntent(instruction) ?? drafting;
	const draftOnly = delegated === "draft-only" &&
		(!pending?.awaitingCopy || semanticDraftIntent(pending.query) === "draft-only");
	const supplied =
		parsed.copy ??
		(pending?.awaitingCopy ? suppliedCopyReply(message) : undefined);
	const original = supplied ?? pending?.copy ?? saved?.text;
	const retained = retainedLines(instruction);
	const manuscript =
		supplied !== undefined
			? { text: supplied, source: "user" as const, retain: retained }
			: saved;
	if (!pending && !generate && !delegated) {
		if (!manuscript?.text.trim() || manuscript.text.length > 20000)
			throw new Error("请输入有效的采用稿。");
		await saveSemanticManuscript({ ...projectKey, manuscript });
		return { text: "采用稿已保存。可以说「用这段文案生成视频」开始制作。" };
	}
	if (!draftOnly && !(await isSemanticCreationEnabled(signal)))
		return { text: semanticCreationClosed };
	if (engine === "local")
		return {
			text: "文案直剪需要可运行的模型，请为本次任务选择 AI 服务后重试。",
		};
	if (images?.length)
		return {
			text: "此入口使用采用稿和已发布的素材。请按文案明确画面要求后再生成。",
		};
	const wantsNewCopy = delegated && !asksCopyOptimization(instruction) &&
		(supplied === undefined && !pending?.copy);
	const request: CopySource | undefined =
		asksCopyOptimization(instruction) && original
			? {
					mode: "optimize",
					original,
					retain: retained,
					goal: instruction,
					request: instruction,
				}
			: original?.trim() && !wantsNewCopy
				? {
						mode: "adopt",
						copy:
							manuscript?.text === original
								? manuscript
								: { text: original, source: "user", retain: retained },
					}
				: delegated && !asksCopyOptimization(instruction)
					? {
							mode: "compose",
							original: "",
							retain: retained,
							goal: instruction,
							request: instruction,
						}
					: undefined;
	const waiting = (fields: Partial<PendingAdBrief>): PendingAdBrief => ({
		semanticCut: true,
		query: instruction,
		copy: original,
		productId: pending?.productId,
		skuId: pending?.skuId,
		...fields,
	});
	if (!request)
		return {
			text: compatibility.ambiguous
				? "旧采用稿无法确认归属。请重新提供本次任务的原文，或委托拟写。"
				: "请提供准备采用的原文，或说明需要我拟写口播。",
			pendingBrief: waiting({ awaitingCopy: true }),
			waitingSlot: {
				field: "copy",
				request: instruction,
			} satisfies WaitingSlot,
		};
	const productId =
		selectedSlot?.field === "product"
			? selectedSlot.id
			: (pending?.productId ?? current?.productId);
	const skuId =
		selectedSlot?.field === "sku"
			? selectedSlot.id
			: selectedSlot?.field === "product"
				? undefined
				: (pending?.skuId ?? current?.skuId);
	const query =
		selectedSlot &&
		(selectedSlot.field === "sku" || selectedSlot.field === "product")
			? ""
			: instruction +
				(request.mode === "adopt" ? "\n" + request.copy.text : "");
	const scope = resolveScope({ query, catalog, productId, skuId });
	if (!scope.product || !scope.sku) {
		const field = scope.product ? "sku" : "product";
		const choices = (
			scope.product
				? (scope.skuCandidates ?? scope.product.skus)
				: catalog.products.filter(
						(entry) => !entry.status || entry.status === "active",
					)
		).map(({ id, name }) => ({ id, label: name }));
		return {
			text: scope.message ?? "请选择本次制作的商品与规格。",
			pendingBrief: waiting({
				productId: scope.product?.id,
				awaitingCopy: false,
			}),
			waitingSlot: {
				field,
				request: instruction,
				choices,
			} satisfies WaitingSlot,
			choices,
		};
	}
	if (draftOnly) {
		status("正在按商品资料拟写文案…");
		const { copy } = await semanticCall<{ copy: SemanticCopy }>({
			input: {
				action: "manuscript", projectId: targetProjectId, productId: scope.product.id,
				skuId: scope.sku.id, copyRevision: 1, criteriaRevision: 1, request,
			}, signal,
		});
		await saveSemanticManuscript({ ...projectKey, manuscript: copy });
		return { text: copy.text };
	}
	if (request.mode === "adopt")
		await saveSemanticManuscript({ ...projectKey, manuscript: request.copy });
	const run = await reserveSemanticRun({
		...projectKey,
		taskId: semanticTaskIdentity(productionId ?? draftId, scope.sku.id),
		operationId: messageId,
		sceneId: crypto.randomUUID(),
		productId: scope.product.id,
		skuId: scope.sku.id,
		instruction,
		originalMessage: message,
		request,
		durationConstraint: readDurationConstraint(instruction),
	});
	if (projectId !== targetProjectId)
		return {
			semanticQueued: true,
			semanticTaskId: run.taskId,
			text: "已确认制作任务，将在目标项目继续生成。",
		};
	return { ...(await executeSemanticRun({ run, editor, signal, status })), semanticTaskId: run.taskId };
}
