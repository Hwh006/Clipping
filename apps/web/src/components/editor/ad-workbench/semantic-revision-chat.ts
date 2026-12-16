import type { EditorCore } from "@/core";
import { TICKS_PER_SECOND } from "@/wasm";
import {
	confirmsSemanticEdit,
	semanticEditRequest,
	type SemanticLocation,
} from "../../../../../../rust/ad-script/semantic-edit-request";
import {
	locateSemanticPictureEdit,
	type SemanticPictureEditTarget,
} from "../../../../../../rust/ad-script/semantic-picture-edit";
import { semanticSubtitleText } from "../../../../../../rust/ad-script/semantic-cut";
import type { WaitingSlot } from "../../../../../../rust/ad-script/conversation";
import { samePiEditVersion, type PiSemanticEditPlan } from "../../../../../../rust/ad-script/pi-edit";
import { readSemanticEdits, selectSemanticEdit } from "./semantic-edit-history";
import type { ChatTurn } from "./chat-sidebar";
import {
	displaySecond,
	executeSemanticRevision,
} from "./semantic-revision-run";
import {
	readLatestSemanticVersion,
	readSemanticRun,
	readSemanticVersion,
	readSemanticVersionRun,
	reserveSemanticRun,
	type SavedSemanticVersion,
	type SemanticRevisionCheckpoint,
} from "./semantic-ledger";
import { replyTimelineSources } from "./timeline-source-chat";

function lookupLocation({
	location: { query, atSec, segmentNumber },
	version,
}: {
	location: SemanticLocation;
	version: SavedSemanticVersion;
}) {
	const id = segmentNumber
		? version.arrangement.segments[segmentNumber - 1]?.id
		: undefined;
	return {
		query,
		atSec,
		segmentId: segmentNumber ? (id ?? "unavailable-segment") : undefined,
	};
}

function locatedLabel(target: SemanticPictureEditTarget) {
	return `${displaySecond(target.timeline.startSec)}–${displaySecond(target.timeline.endSec)} 秒 · ${target.description}`;
}

export async function handleSemanticRevisionChat({
	turn,
	editor,
	engine,
	status,
	piEdit,
	previewOnly,
	visualCondition,
	requestedVersion,
}: {
	turn: Pick<
		ChatTurn,
		| "message"
		| "messageId"
		| "chatId"
		| "targetProjectId"
		| "signal"
		| "selectedSlot"
		| "semanticCards"
		| "semanticProposal"
		| "productionId"
	>;
	editor: EditorCore;
	engine: "local" | "codex";
	status: (message: string) => void;
	piEdit?: PiSemanticEditPlan;
	previewOnly?: boolean;
	visualCondition?: ChatTurn["visualCondition"];
	requestedVersion?: number;
}) {
	const {
		message,
		messageId,
		chatId,
		productionId,
		targetProjectId: projectId,
		signal,
		selectedSlot,
		semanticCards = [],
		semanticProposal,
	} = turn;
	const choice = selectedSlot?.field === "semanticTarget" ? selectedSlot.semanticChoice : undefined;
	const plan = piEdit ?? choice?.piEdit;
	const parsed = plan?.request ?? semanticEditRequest(message);
	const request = visualCondition ? { kind: "replace" as const, target: {}, preview: false }
		: previewOnly && parsed && parsed.kind !== "sources" ? { ...parsed, preview: true } : parsed;
	if (request?.kind === "sources")
		return replyTimelineSources({ request, projectId, editor, cards: semanticCards, signal });
	if (plan && (plan.originalMessage !== message || plan.scope.projectId !== projectId ||
		plan.productionId !== productionId))
		return { text: "本次提案与实际会话或项目不符，请重新定位调整。" };
	const confirming = !previewOnly && !selectedSlot && confirmsSemanticEdit(message);
	if (!request && !confirming) return;
	if (!semanticCards.length) return confirming ? { text: "当前项目没有可执行的调整方案。" } : undefined;
	signal.throwIfAborted();
	if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
		return { text: "请打开目标项目的时间线，再调整其中的视频版本。" };
	const mounted = editor.scenes.getActiveSceneOrNull();
	const activeCard = semanticCards.find(
		({ sceneId }) => sceneId === mounted?.id,
	);
	const proposal = confirming && semanticProposal
		? await readSemanticRun({ projectId, operationId: semanticProposal })
		: undefined;
	if (
		confirming &&
		(!proposal?.edit?.request.preview ||
			proposal.edit.reviewOnly ||
			!proposal.arrangement ||
			proposal.chatId !== chatId ||
			(proposal.productionId !== undefined && proposal.productionId !== productionId))
	)
		return { text: "找不到当前对话中可执行的方案，请重新查看方案。" };
	const distinctTasks = [...new Set(semanticCards.map(({ taskId }) => taskId))];
	if (!activeCard && !choice && !proposal && !plan && mounted?.tracks.main.adGeneration)
		return;
	const taskId =
		choice?.taskId ??
		proposal?.taskId ??
		plan?.scope.taskId ??
		activeCard?.taskId ??
		(distinctTasks.length === 1 ? distinctTasks[0] : undefined);
	if (!taskId || !distinctTasks.includes(taskId))
		return { text: "此对话有多个制作任务，请打开要调整的视频版本卡片。" };
	const baseline = await readLatestSemanticVersion({ projectId, taskId });
	if (!baseline) return { text: "当前制作任务尚无保存的视频版本。" };
	if (plan && !samePiEditVersion(plan.scope, {
		projectId, taskId, sceneId: baseline.sceneId, version: baseline.number, revision: baseline.revision,
	})) return { text: "方案对应的视频或时间线修订已更新，请重新定位。" };
	if (
		choice &&
		(choice.version !== baseline.number ||
			choice.revision !== baseline.revision)
	)
		return { text: "待选的版本已变化，请在最新视频中重新指出修改范围。" };
	const userRequest = proposal?.edit?.request ?? request!;
	if (userRequest.kind === "music_volume" && userRequest.version && userRequest.version !== baseline.number)
		return { text: `当前可调整的版本是 V${baseline.number}，请核对背景音乐所属版本。` };
	if (requestedVersion && requestedVersion !== baseline.number && userRequest.kind !== "restore" && userRequest.kind !== "reference")
		return { text: `请求指定的是 V${requestedVersion}，当前可调整版本是 V${baseline.number}。请确认要调整的版本。` };
	if (
		activeCard &&
		activeCard.taskId === taskId &&
		activeCard.number !== baseline.number &&
		userRequest.kind !== "restore"
	)
		return {
			text: `当前打开的是历史 V${activeCard.number}。请先打开该任务的最新 V${baseline.number}，再定位要调整的位置。`,
		};
	if (proposal && (proposal.edit!.baselineVersion !== baseline.number ||
		proposal.edit!.baselineSceneId !== baseline.sceneId || proposal.edit!.baselineRevision !== baseline.revision))
		return { text: "这份方案对应的时间线已更新，请重新预览后再执行。" };
	if (
		!proposal &&
		engine === "local" &&
		(userRequest.kind === "replace" ||
			userRequest.kind === "fill" ||
			userRequest.kind === "copy")
	)
		return {
			text: "本次调整需要模型重新核对素材或原文，请在工作台选择 AI 服务后重试。",
		};
	const edition: SemanticRevisionCheckpoint = proposal
		? {
				...proposal.edit!,
				request: { ...userRequest, preview: false },
				proposalId: proposal.operationId,
			}
		: {
				request: userRequest,
				baselineVersion: baseline.number,
				baselineSceneId: baseline.sceneId,
				baselineRevision: baseline.revision,
				requestedVisual: plan?.visual ?? (userRequest.kind === "replace" ? userRequest.visual : undefined),
				...(visualCondition && { requestedVisual: visualCondition.visual }),
				...((previewOnly || plan?.reviewOnly || (userRequest.kind === "subtitle" && userRequest.preview)) && { reviewOnly: true }),
				...(plan && { piProposal: true as const }),
			};
	const wait = ({
		side,
		options,
		targetElementId,
	}: {
		side: "target" | "source" | "copy";
		options: { id: string; label: string }[];
		targetElementId?: string;
	}) => {
		const waitingSlot: WaitingSlot = {
			field: "semanticTarget",
			request: message,
			choices: options,
			semanticChoice: {
				taskId,
				revision: baseline.revision,
				version: baseline.number,
				side,
				targetElementId,
				...(plan && { piEdit: plan }),
			},
		};
		return {
			text:
				"有多处符合描述，请选定要处理的位置。\n" +
				options.map(({ label }, index) => `${index + 1}. ${label}`).join("\n"),
			waitingSlot,
			choices: options,
			...(plan && { semanticTaskId: taskId }),
		};
	};
	if (!proposal && userRequest.kind === "subtitle") {
		const { target } = userRequest;
		if ("segmentNumber" in target) {
			const segment = baseline.arrangement.segments[target.segmentNumber - 1];
			if (!segment?.subtitles.length) return { text: "当前视频找不到该段已入轨的字幕。" };
			edition.target = { segmentId: segment.id };
		} else {
			const options = baseline.arrangement.segments.flatMap((segment) => segment.subtitles.flatMap((card) => {
				const content = semanticSubtitleText(baseline.arrangement.copy, card);
				return content.includes(target.original) ? [{
					id: `${card.range.start}:${card.range.end}`, label: `${displaySecond(card.timeline.startSec)} 秒 · ${content}`,
					segmentId: segment.id, range: card.range, content,
				}] : [];
			}));
			const picked = choice?.side === "copy" ? options.find(({ id }) => selectedSlot?.id === id)
				: options.length === 1 ? options[0] : undefined;
			if (!options.length) return { text: "当前字幕里找不到这段文字，请引用画面上实际显示的字幕。" };
			if (!picked) return wait({ side: "copy", options });
			if (picked.content.indexOf(target.original) !== picked.content.lastIndexOf(target.original))
				return { text: "这张字幕中有多处相同文字，请引用更完整的内容定位。" };
			edition.target = { segmentId: picked.segmentId };
			edition.range = picked.range;
		}
	}
	if (!proposal && userRequest.kind === "copy") {
		const original = userRequest.original;
		const positions = baseline.arrangement.segments.flatMap((segment) => {
			const matches = [];
			for (
				let index = segment.text.indexOf(original);
				index >= 0;
				index = segment.text.indexOf(original, index + 1)
			) {
				const start = segment.range.start + index;
				const end = start + original.length;
				matches.push({
					start,
					end,
					id: `${start}:${end}`,
					label: `${displaySecond(segment.timeline.startSec)} 秒 · ${segment.text.trim()}（原文 ${start}–${end}）`,
				});
			}
			return matches;
		});
		const selected =
			choice?.side === "copy"
				? positions.find(({ id }) => id === selectedSlot?.id)
				: positions.length === 1
					? positions[0]
					: undefined;
		if (!positions.length)
			return {
				text: "该版里找不到这段连续原文。请引用实际文案段中要改的文字。",
			};
		if (!selected) return wait({ side: "copy", options: positions });
		edition.range = { start: selected.start, end: selected.end };
	}
	if (
		!proposal &&
		(userRequest.kind === "replace" ||
			userRequest.kind === "fill" ||
			userRequest.kind === "reference")
	) {
		const kind = userRequest.kind === "fill" ? "fill" : "replace";
		let locator = lookupLocation({
			location: userRequest.target,
			version: baseline,
		});
		if (
			kind === "replace" &&
			!visualCondition &&
			activeCard &&
			!locator.query &&
			locator.atSec === undefined &&
			!locator.segmentId
		)
			locator = {
				...locator,
				atSec: editor.playback.getCurrentTime() / TICKS_PER_SECOND,
			};
		const targets = locateSemanticPictureEdit({
			version: baseline,
			kind,
			...locator,
		});
		const key = (item: SemanticPictureEditTarget) =>
			item.kind === "replace"
				? item.elementId
				: `${item.segmentId}/${item.targetId}`;
		const picked =
			choice?.side === "target"
				? selectedSlot?.id
				: choice?.side === "source"
					? choice.targetElementId
					: undefined;
		const target = visualCondition ? [...targets].sort((a, b) => a.timeline.startSec - b.timeline.startSec)[visualCondition.shotNumber - 1]
			: picked
			? targets.find((item) => key(item) === picked)
			: targets.length === 1
				? targets[0]
				: undefined;
		if (!targets.length)
			return {
				text:
					userRequest.kind === "fill"
						? "当前版本没有匹配的待补项。"
						: "当前实际时间线没有匹配的可调整画面，请指出文案段或成片秒数。",
			};
		if (visualCondition && !target)
			return { text: "保存的视频中没有指定镜号，请核对目标。" };
		if (!target)
			return wait({
				side: "target",
				options: targets.map((item) => ({
					id: key(item),
					label: locatedLabel(item),
				})),
			});
		edition.target =
			target.kind === "replace"
				? { segmentId: target.segmentId, elementId: target.elementId }
				: { segmentId: target.segmentId, targetId: target.targetId };
		if (userRequest.kind === "reference") {
			const historical = await readSemanticVersion({
				projectId,
				taskId,
				number: userRequest.sourceVersion,
			});
			if (!historical)
				return { text: `该制作任务找不到 V${userRequest.sourceVersion}。` };
			const sources = locateSemanticPictureEdit({
				version: historical,
				kind: "replace",
				...lookupLocation({
					location: userRequest.source,
					version: historical,
				}),
			});
			const origin =
				choice?.side === "source"
					? sources.find((item) => key(item) === selectedSlot?.id)
					: sources.length === 1
						? sources[0]
						: undefined;
			if (!sources.length)
				return { text: `V${historical.number} 没有匹配的历史原片区间。` };
			if (!origin)
				return wait({
					side: "source",
					targetElementId: edition.target.elementId,
					options: sources.map((item) => ({
						id: key(item),
						label: `V${historical.number} · ${locatedLabel(item)}`,
					})),
				});
			edition.sourceElementId = key(origin);
		}
	}
	if (edition.request.kind === "undo") {
		const edits = await readSemanticEdits({ projectId, taskId });
		const original = selectSemanticEdit(edits, edition.request.ordinal, edition.request.filter);
		if (!original) return { text: "当前任务没有对应的已执行调整。可查看调整记录核对序号。" };
		if (original.undoneBy) return { text: `第 ${original.ordinal} 次调整已经撤销。` };
		if (edition.request.operationId && edition.request.operationId !== original.operationId)
			return { text: "本次撤销指向的调整记录已改变，请重新核对。" };
		edition.request = { ...edition.request, operationId: original.operationId };
	}
	const baseRun = await readSemanticVersionRun(baseline);
	if (!baseRun) throw new Error("该版本的商品、制作任务或素材范围记录待核实。");
	signal.throwIfAborted();
	const run = await reserveSemanticRun({
		projectId,
		mediaTaskId: baseline.arrangement.mediaTaskId ?? baseRun.mediaTaskId,
		projectSlots: baseRun.projectSlots,
		taskAssetScope: baseRun.taskAssetScope,
		narrationSource: baseRun.narrationSource,
		productionId: proposal?.productionId ?? plan?.productionId ?? productionId,
		taskId,
		chatId,
		productId: baseRun.productId,
		skuId: baseline.arrangement.copy.skuId,
		sceneId: crypto.randomUUID(),
		operationId: messageId,
		instruction: message,
		originalMessage: visualCondition?.source,
		request: { mode: "adopt", copy: baseline.arrangement.copy },
		durationConstraint: baseRun.durationConstraint,
		edit: edition,
		arrangement: proposal?.arrangement,
	}, baseline.arrangement.copy.revision);
	if (run.taskId !== taskId || run.chatId !== chatId || run.instruction !== message)
		throw new Error("同一操作的范围已改变，请重新发起调整。");
	return executeSemanticRevision({ run, editor, signal, status });
}
