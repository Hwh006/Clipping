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
import type { WaitingSlot } from "../../../../../../rust/ad-script/conversation";
import type { ChatTurn } from "./chat-sidebar";
import {
	displaySecond,
	executeSemanticRevision,
} from "./semantic-revision-run";
import {
	describeSemanticVersion,
	readLatestSemanticVersion,
	readSemanticRun,
	readSemanticVersion,
	reserveSemanticRun,
	type SavedSemanticVersion,
	type SemanticRevisionCheckpoint,
} from "./semantic-ledger";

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
	>;
	editor: EditorCore;
	engine: "local" | "codex";
	status: (message: string) => void;
}) {
	const {
		message,
		messageId,
		chatId,
		targetProjectId: projectId,
		signal,
		selectedSlot,
		semanticCards = [],
		semanticProposal,
	} = turn;
	const request = semanticEditRequest(message);
	const confirming = confirmsSemanticEdit(message) && Boolean(semanticProposal);
	if (!request && !confirming) return;
	if (!semanticCards.length) return;
	if (editor.project.getActiveOrNull()?.metadata.id !== projectId)
		return { text: "请打开目标项目的时间线，再调整其中的视频版本。" };
	const mounted = editor.scenes.getActiveSceneOrNull();
	const activeCard = semanticCards.find(
		({ sceneId }) => sceneId === mounted?.id,
	);
	const choice =
		selectedSlot?.field === "semanticTarget"
			? selectedSlot.semanticChoice
			: undefined;
	const proposal = confirming
		? await readSemanticRun({ projectId, operationId: semanticProposal! })
		: undefined;
	if (
		confirming &&
		(!proposal?.edit?.request.preview ||
			!proposal.arrangement ||
			proposal.chatId !== chatId)
	)
		return { text: "找不到当前对话中可执行的方案，请重新查看方案。" };
	const distinctTasks = [...new Set(semanticCards.map(({ taskId }) => taskId))];
	if (!activeCard && !choice && !proposal && mounted?.tracks.main.adGeneration)
		return;
	const taskId =
		choice?.taskId ??
		proposal?.taskId ??
		activeCard?.taskId ??
		(distinctTasks.length === 1 ? distinctTasks[0] : undefined);
	if (!taskId || !distinctTasks.includes(taskId))
		return { text: "此对话有多个制作任务，请打开要调整的视频版本卡片。" };
	const baseline = await readLatestSemanticVersion({ projectId, taskId });
	if (!baseline) return { text: "当前制作任务尚无保存的视频版本。" };
	if (
		choice &&
		(choice.version !== baseline.number ||
			choice.revision !== baseline.revision)
	)
		return { text: "待选的版本已变化，请在最新视频中重新指出修改范围。" };
	const userRequest = proposal?.edit?.request ?? request!;
	if (userRequest.kind === "sources") {
		const explicit =
			userRequest.sourceVersion ?? activeCard?.number ?? baseline.number;
		const version =
			explicit === baseline.number
				? baseline
				: await readSemanticVersion({ projectId, taskId, number: explicit });
		if (!version) return { text: `该制作任务找不到 V${explicit}。` };
		const locator = lookupLocation({ location: userRequest.target, version });
		const selected =
			!userRequest.sourceVersion &&
			!locator.query &&
			locator.atSec === undefined &&
			!locator.segmentId &&
			activeCard
				? {
						...locator,
						atSec: editor.playback.getCurrentTime() / TICKS_PER_SECOND,
					}
				: locator;
		const found = locateSemanticPictureEdit({
			version,
			kind: "replace",
			...selected,
		});
		const ids = new Set(
			found.map((item) => (item.kind === "replace" ? item.elementId : "")),
		);
		const rows = describeSemanticVersion(version)
			.flatMap(({ pictures }) =>
				pictures.filter(({ elementId }) => ids.has(elementId)),
			)
			.slice(0, 30);
		return {
			text: rows.length
				? `V${version.number} 的保存来源\n` +
					rows
						.map(
							(picture) =>
								`${picture.sourceName} 原片 ${displaySecond(picture.sourceIn)}–${displaySecond(picture.sourceOut)} 秒，成片 ${displaySecond(picture.timeline.startSec)}–${displaySecond(picture.timeline.endSec)} 秒。${picture.description}`,
						)
						.join("\n")
				: "该成片位置没有保存可用的原片区间。",
		};
	}
	if (
		activeCard &&
		activeCard.number !== baseline.number &&
		userRequest.kind !== "restore"
	)
		return {
			text: `当前打开的是历史 V${activeCard.number}。请先打开该任务的最新 V${baseline.number}，再定位要调整的位置。`,
		};
	if (proposal && proposal.edit!.baselineVersion !== baseline.number)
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
			},
		};
		return {
			text:
				"有多处符合描述，请选定要处理的位置。\n" +
				options.map(({ label }, index) => `${index + 1}. ${label}`).join("\n"),
			waitingSlot,
			choices: options,
		};
	};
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
		const target = picked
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
	const baseRun = await readSemanticRun({
		projectId,
		operationId: baseline.operationId,
	});
	if (!baseRun) throw new Error("该版本的商品、制作任务或素材范围记录待核实。");
	const run = await reserveSemanticRun({
		projectId,
		taskId,
		chatId,
		productId: baseRun.productId,
		skuId: baseline.arrangement.copy.skuId,
		sceneId: crypto.randomUUID(),
		operationId: messageId,
		instruction: message,
		request: { mode: "adopt", copy: baseline.arrangement.copy },
		durationConstraint: baseRun.durationConstraint,
		edit: edition,
		arrangement: proposal?.arrangement,
	});
	return executeSemanticRevision({ run, editor, signal, status });
}
