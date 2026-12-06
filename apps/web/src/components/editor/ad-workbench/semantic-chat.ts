import { readProjectSlots } from "./project-slot-store";
import { withWorkerExecution } from "./worker-executions";
import { verifiedDelivery } from "./project-delivery";
import type { EditorCore } from "@/core";
import { bindModelLog } from "@/lib/ad-runtime/ai-settings-client";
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
import { manuscriptDuration, manuscriptEditRange, manuscriptRevision, namesManuscript } from "../../../../../../rust/ad-script/manuscript-range";
import { adoptManuscript, conversationManuscript, manuscriptSource, readManuscript, resolveManuscriptReference, saveConversationManuscript, saveManuscript, type ManuscriptRecord } from "./manuscript-store";
import { countSubtitleCharacters, type SemanticCopy } from "../../../../../../rust/ad-script/semantic-cut";
import {
	readSemanticManuscript,
	reserveSemanticRun,
	saveSemanticManuscript,
	type CopySource,
} from "./semantic-ledger";

export async function handleSemanticChat({
	turn,
	catalog,
	current,
	engine,
	editor,
	status,
	generate = false, copyIntent,
}: {
	generate?: boolean;
	copyIntent?: "copy_generate" | "copy_adjust";
	turn: Pick<
		ChatTurn,
		| "chatId"
		| "draftId"
		| "productionId"
		| "projectProductions"
		| "message"
		| "messageId"
		| "sourceTurn"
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
	const grant = generate ? turn.pendingBrief?.projectGenerationGrant : undefined;
	const newDelegatedProduction = grant && !grant.continuationInstruction;
	const parsed = grant?.manuscriptText !== undefined
		? { instruction: grant.request, copy: grant.manuscriptText }
		: semanticCutRequest(message);
	const startsWithCopy = generate && parsed.copy !== undefined;
	const ownRecord = turn.projectProductions?.find((item) => item.id === productionId);
	const chosenReference = turn.pendingBrief?.adoptManuscript ?? (generate && parsed.copy === undefined ? ownRecord?.manuscriptSlot : undefined);
	const chosenSourceProjects = turn.pendingBrief?.adoptManuscriptProjectIds ?? [targetProjectId, ownRecord?.manuscriptSlot?.projectId].filter((id): id is string => Boolean(id));
	const drafting = grant?.manuscriptText || chosenReference ? undefined : copyIntent ? "draft-only" : semanticDraftIntent(parsed.instruction);
	const adoptionOnly = /^(?:请|确认|就)?(?:采用|选定|用)(?:这版|这段|这份|刚写的|(?:文案|稿件|口播稿)\s*[Vv]?\s*\d+)(?:稿件|文案|口播稿|稿)?[。！!]?$/u.test(parsed.instruction.trim());
	const pending = turn.pendingBrief?.semanticCut && (!startsWithCopy || grant?.continuationInstruction)
		? turn.pendingBrief
		: undefined;
	if (turn.pendingBrief && !pending && !generate) return;
	if (
		!pending &&
		!generate &&
		!drafting && !adoptionOnly &&
		!(parsed.copy !== undefined && !parsed.instruction.trim())
	)
		return;
	const projectKey = { projectId: targetProjectId, chatId, productionId };
	const requestedRevision = manuscriptRevision(pending?.query ?? parsed.instruction);
	const latestDraft = await readManuscript(projectKey);
	const linkedRef = chosenReference?.messageId ?? pending?.manuscriptRef;
	let chosenDraft: ManuscriptRecord | undefined;
	if (chosenReference) {
		chosenDraft = await resolveManuscriptReference({ chatId, projectIds: chosenSourceProjects, reference: chosenReference });
	} else if (linkedRef) {
		chosenDraft = await readManuscript(projectKey, `operation/${linkedRef}`) ?? await conversationManuscript(chatId, `operation/${linkedRef}`);
	} else if (parsed.copy === undefined && !newDelegatedProduction) {
		if (requestedRevision !== undefined)
			chosenDraft = await readManuscript(projectKey, requestedRevision) ?? await conversationManuscript(chatId, requestedRevision);
		else if (namesManuscript(parsed.instruction))
			chosenDraft = await conversationManuscript(chatId) ?? latestDraft;
		else if (copyIntent === "copy_adjust" || adoptionOnly) chosenDraft = latestDraft;
		else if (generate) chosenDraft = await readManuscript(projectKey, "adopted");
	}
	const requiredRevision = chosenReference?.revision ?? requestedRevision;
	if (linkedRef && (!chosenDraft || requiredRevision !== undefined && requiredRevision !== chosenDraft.revision))
		return { text: "无法在本项目和会话中核对前置稿件，请重新指定稿件。", businessState: "blocked" as const };
	if (linkedRef && generate && chosenDraft && !chosenReference) {
		const adopted = await readManuscript(chosenDraft, "adopted");
		if (selectedSlot?.field === "manuscriptAdopt" && selectedSlot.id === "cancel")
			return { text: "已保留稿件，本次制作已取消。", businessState: "skipped" as const };
		if (adopted?.messageId !== linkedRef &&
			!(selectedSlot?.field === "manuscriptAdopt" && selectedSlot.id === linkedRef)) {
			const choices = [{ id: linkedRef, label: "采用文案 V" + chosenDraft.revision + " 并制作" }, { id: "cancel", label: "暂不制作" }];
			return { text: "文案 V" + chosenDraft.revision + " 已保存。是否采用这版文案制作？",
				pendingBrief: pending, waitingSlot: { field: "manuscriptAdopt", request: pending!.query, choices } satisfies WaitingSlot, choices };
		}
		if (adopted?.messageId !== linkedRef) await adoptManuscript(chosenDraft, messageId);
	}
	if (parsed.copy === undefined && requestedRevision !== undefined && !chosenDraft)
		return { text: "这个项目的对话中没有文案 V" + requestedRevision + "。请指定已保存的文案版本。", businessState: "waiting" as const };
	if (adoptionOnly) {
		if (!chosenDraft) return { text: "请先提供或选择要采用的文案。", businessState: "waiting" as const };
		await adoptManuscript(chosenDraft, messageId);
		return { text: "已采用文案 V" + chosenDraft.revision + "。", manuscriptRef: chosenDraft.messageId, businessState: "succeeded" as const };
	}
	const scoped = await readSemanticManuscript(projectKey);
	const compatibility = resolveProductionManuscript({
		productionId,
		records: turn.projectProductions ?? [],
		saved: scoped,
		legacy: productionId && !scoped
			? await readSemanticManuscript({ projectId: targetProjectId, chatId })
			: undefined,
	});
	const upstream = pending?.upstreamDelivery && await verifiedDelivery(pending.upstreamDelivery);
	const legacyCopy = newDelegatedProduction ? undefined : compatibility.manuscript ?? (ownRecord?.copy ? {
		text: ownRecord.copy, source: "user" as const, retain: retainedLines(parsed.instruction),
	} : undefined);
	const saved = (chosenReference ? chosenDraft?.copy : undefined) ?? upstream?.arrangement.copy ?? chosenDraft?.copy ?? legacyCopy;
	const instruction = pending?.query ?? parsed.instruction;
	const delegated = grant?.manuscriptText || chosenReference ? undefined : drafting ?? semanticDraftIntent(instruction);
	const draftOnly = (delegated === "draft-only" || delegated === "draft-and-cut") &&
		(!pending?.awaitingCopy || semanticDraftIntent(pending.query) === "draft-only");
	const supplied = chosenReference ? undefined : parsed.copy ?? (pending?.awaitingCopy ? suppliedCopyReply(message) : undefined);
	const original = supplied ?? (chosenReference ? saved?.text : pending?.copy ?? saved?.text);
	const retained = retainedLines(instruction);
	const manuscript =
		supplied !== undefined
			? { text: supplied, source: "user" as const, retain: retained }
			: saved;
	if (!pending && !generate && !delegated) {
		if (!manuscript?.text.trim() || manuscript.text.length > 20000)
			throw new Error("请输入有效的采用稿。");
		const source = turn.sourceTurn?.text.includes(manuscript.text) ? turn.sourceTurn : { id: messageId, text: message };
		const stored = await saveConversationManuscript({
			chatId, sourceMessageId: source.id, rawText: source.text, text: manuscript.text,
		});
		return { text: "文案 V" + stored.revision + " 已保存。可以指定这份稿件继续制作。",
			manuscriptRef: stored.messageId, businessState: "succeeded" as const };
	}
	if (!draftOnly && !(await isSemanticCreationEnabled(signal)))
		return { text: semanticCreationClosed };
	if (engine === "local" && !draftOnly)
		return {
			text: "文案直剪需要可运行的模型，请为本次任务选择 AI 服务后重试。",
		};
	if (images?.length)
		return {
			text: "此入口使用采用稿和已发布的素材。请按文案明确画面要求后再生成。",
		};
	const optimizing = !grant?.manuscriptText && !chosenReference && (copyIntent === "copy_adjust" || asksCopyOptimization(instruction));
	const wantsNewCopy = delegated && !optimizing &&
		(supplied === undefined && !pending?.copy);
	const request: CopySource | undefined =
		optimizing && original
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
				: delegated && !optimizing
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
		manuscriptRef: linkedRef,
		adoptManuscript: chosenReference,
		adoptManuscriptProjectIds: chosenReference ? chosenSourceProjects : undefined,
		upstreamDelivery: pending?.upstreamDelivery,
		projectGenerationGrant: turn.pendingBrief?.projectGenerationGrant,
		memoryRefs: pending?.memoryRefs,
		productionSlots: pending?.productionSlots,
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
			: (pending?.productId ?? pending?.productionSlots?.productId ?? chosenDraft?.productId ?? current?.productId);
	const skuId =
		selectedSlot?.field === "sku"
			? selectedSlot.id
			: selectedSlot?.field === "product"
				? undefined
				: (pending?.skuId ?? pending?.productionSlots?.skuId ?? chosenDraft?.skuId ?? current?.skuId);
	const query =
		selectedSlot &&
		(selectedSlot.field === "sku" || selectedSlot.field === "product")
			? ""
			: instruction +
				(request.mode === "adopt" ? "\n" + request.copy.text : "");
	const projectSlots = await readProjectSlots(targetProjectId);
	const addressed = resolveScope({ query, catalog, productId, skuId, defaultSkuId: projectSlots?.skuId });
	const scope = addressed.product || !projectSlots?.productId ? addressed :
		resolveScope({ query, catalog, productId: projectSlots.productId, skuId, defaultSkuId: projectSlots.skuId });
	const topicOnly = draftOnly && !scope.product && !productId && !selectedSlot &&
		!/(?:商品|产品|这款|这件|这把|这台|卖点|带货|货号|规格|优惠|售价|品牌|型号)/u.test(instruction);
	if (!topicOnly && (!scope.product || !scope.sku)) {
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
	const scopedRequest = request;
	const savedCopy = draftOnly ? await readManuscript(projectKey, `operation/${messageId}`) : undefined;
	const editedDraft = optimizing && chosenDraft?.copy.text === original ? chosenDraft : undefined;
	const copyTaskId = savedCopy ? manuscriptSource(savedCopy).taskId : editedDraft ? manuscriptSource(editedDraft).taskId : "copy-" + messageId;
	if (draftOnly) return withWorkerExecution("copy", {
		projectId: targetProjectId || undefined, conversationId: chatId, runId: messageId,
		taskId: copyTaskId,
	}, signal, async (worker, signal) => {
		let request = scopedRequest;
		await worker.update({ state: "running" });
		const waitFor = async <T extends { text: string }>(result: T) => {
			await worker.progress({ id: "copy-outcome", agent: "worker", label: "文案处理", phase: "outcome", state: "waiting",
				businessState: "waiting-user", detail: result.text });
			return result;
		};
		const recordCopy = async (record: ManuscriptRecord) => {
			await worker.progress({ id: "copy-outcome", agent: "worker", label: "已保存文案 V" + record.revision, phase: "outcome",
				state: "completed", businessState: "succeeded", resultRef: record.messageId });
		};
		status("正在按商品资料处理会话文案…");
		if (savedCopy) {
			await recordCopy(savedCopy);
			return { text: "文案 V" + savedCopy.revision + "\n" + savedCopy.copy.text, manuscriptRef: savedCopy.messageId,
				semanticTaskId: copyTaskId, businessState: "succeeded" as const };
		}
		const revision = (latestDraft?.revision ?? 0) + 1;
		const targetSeconds = manuscriptDuration(instruction);
		let copy: ManuscriptRecord["copy"] | undefined = request.mode === "adopt" ? { ...request.copy, revision } : undefined;
		let range: { start: number; end: number } | undefined;
		if (request.mode === "optimize") {
			const previous = manuscript?.text === request.original ? manuscript :
				{ text: request.original, source: "user" as const, retain: request.retain, visualNeeds: undefined };
			let edit: ReturnType<typeof manuscriptEditRange>;
			try { edit = manuscriptEditRange(previous.text, instruction); }
			catch (error) { return waitFor({ text: error instanceof Error ? error.message : "请指定改稿范围。", waitingSlot: { field: "detail", request: instruction, modelField: "改稿范围" } satisfies WaitingSlot }); }
			range = edit.range;
			request = { ...request, retain: [...new Set([...previous.retain, ...request.retain])] };
			if (edit.replacement !== undefined) {
				const text = previous.text.slice(0, range.start) + edit.replacement + previous.text.slice(range.end);
				if (!text.trim() || text.length > 20000 || request.retain.some((line) => !text.includes(line)))
					return waitFor({ text: "这次替换与原稿长度或保留句冲突。请调整替换范围。", businessState: "waiting" as const });
				// Evidence without an unambiguous surviving quote is no longer a source for the revised copy.
				copy = { text, retain: request.retain, source: "optimize", revision, skuId: scope.sku?.id,
					visualNeeds: previous.visualNeeds?.flatMap(({ range: _oldRange, ...need }) =>
						text.includes(need.line) && text.indexOf(need.line) === text.lastIndexOf(need.line) ? [need] : []) };
			}
		}
		const primarySellingPoint = instruction.match(/(?:主推|重点(?:突出|讲|介绍)|核心卖点(?:是|为))\s*[：:]?\s*([^，,。；;\n]+)/u)?.[1];
		const keepSeconds = Math.ceil(countSubtitleCharacters(request.mode === "adopt" ? "" : request.retain.join("")) / 6);
		if (targetSeconds && keepSeconds > targetSeconds)
			return waitFor({ text: "必须保留的文字预计已需 " + keepSeconds + " 秒，超过目标 " + targetSeconds + " 秒。请调整保留句或时长。",
				waitingSlot: { field: "detail", request: instruction, modelField: "调整后的要求" } satisfies WaitingSlot });
		if (!copy && engine === "local") return waitFor({ text: "请为拟稿或改写选择可用的 AI 服务。", businessState: "waiting" as const });
		bindModelLog(signal, { projectId: targetProjectId, runId: messageId });
		try { copy ??= (await semanticCall<{ copy: ManuscriptRecord["copy"] }>({
			input: {
				action: topicOnly ? "topic_manuscript" : "manuscript", projectId: targetProjectId, productId: scope.product?.id,
				skuId: scope.sku?.id, copyRevision: revision, criteriaRevision: 1,
				request: { ...request, range, priorVisualNeeds: chosenDraft?.copy.text === original ? chosenDraft?.copy.visualNeeds : undefined, targetSeconds, primarySellingPoint },
			}, signal,
		})).copy; }
		catch (error) {
			if (!(error instanceof Error) || !error.message.includes("核心主张的依据待补充")) throw error;
			return waitFor({ text: error.message, waitingSlot: { field: "detail", request: instruction, modelField: "补充依据" } satisfies WaitingSlot });
		}
		copy = { ...copy, revision };
		signal.throwIfAborted();
		const usedClips = new Set(copy.visualNeeds?.map(({ clipId }) => clipId));
		const stored = await saveManuscript({
			projectId: targetProjectId, chatId, messageId, revision, copy, request: instruction,
			productId: scope.product?.id, skuId: scope.sku?.id,
			parentRevision: editedDraft?.revision, taskId: copyTaskId,
			sources: { productName: scope.product?.name, skuName: scope.sku?.name,
				sellingPoints: scope.product?.sellingPoints, skuDescription: scope.sku?.description,
				clips: catalog.clips.filter((clip) => usedClips.has(clip.id) && clip.skuId === scope.sku?.id)
					.map((clip) => ({ id: clip.id, assetId: clip.sourceAssetId, publishRevision: clip.publishRevision, from: clip.sourceIn, to: clip.sourceOut })) },
		}, revision - 1);
		await recordCopy(stored);
		return { text: "文案 V" + revision + (targetSeconds ? " · 预计 " + Math.ceil(countSubtitleCharacters(stored.copy.text) / 6) + " 秒" : "") +
			(range ? " · 已调整原稿第 " + (range.start + 1) + " 至 " + range.end + " 个字符" : "") +
			"\n" + (range && /只(?:看|发|要).*改动/u.test(instruction) && request.mode === "optimize"
				? stored.copy.text.slice(range.start, stored.copy.text.length - (request.original.length - range.end)) : stored.copy.text) + (delegated === "draft-and-cut" ? "\n请确认采用这版文案后继续制作。" : ""),
			manuscriptRef: stored.messageId, semanticTaskId: copyTaskId, businessState: "succeeded" as const };
	}, { goal: instruction.slice(0, 500), sourceMessageId: turn.sourceTurn?.id ?? messageId });
	if (!scope.product || !scope.sku) throw new Error("缺少已核实的制作商品和规格。");
	if (chosenDraft && request.mode === "adopt" && request.copy.text === chosenDraft.copy.text) {
		if ((chosenDraft.productId && chosenDraft.productId !== scope.product.id) || (chosenDraft.skuId && chosenDraft.skuId !== scope.sku.id))
			return { text: "稿件关联的商品规格与本次制作不同，请确认采用范围。", businessState: "waiting" as const };
		if (!chosenReference) await adoptManuscript(chosenDraft, messageId);
	}
	if (request.mode === "adopt")
		await saveSemanticManuscript({ ...projectKey, manuscript: request.copy });
	const run = await reserveSemanticRun({
		...projectKey,
		taskId: semanticTaskIdentity(productionId ?? draftId, scope.sku.id),
		operationId: messageId,
		memoryRefs: pending?.memoryRefs,
		projectSlots,
		taskAssetScope: pending?.productionSlots?.assetScope,
		sceneId: crypto.randomUUID(),
		productId: scope.product.id,
		skuId: scope.sku.id,
		instruction,
		originalMessage: turn.sourceTurn?.text ?? message,
		...(upstream && { upstreamDelivery: pending?.upstreamDelivery }),
		...(turn.sourceTurn && { sourceUserMessageId: turn.sourceTurn.id }),
		...(chosenDraft && request.mode === "adopt" && request.copy.text === chosenDraft.copy.text && { manuscriptRef: chosenDraft.messageId, manuscriptSource: manuscriptSource(chosenDraft) }),
		request,
		durationConstraint: readDurationConstraint(instruction, grant?.manuscriptText),
	}, 0, turn.pendingBrief?.projectGenerationGrant);
	return { ...(await executeSemanticRun({ run, editor, signal, status })), semanticTaskId: run.taskId };
}
