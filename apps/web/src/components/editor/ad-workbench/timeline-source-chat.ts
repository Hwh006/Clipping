import type { EditorCore } from "@/core";
import { TICKS_PER_SECOND } from "@/wasm";
import type { SemanticEditRequest } from "../../../../../../rust/ad-script/semantic-edit-request";
import type { SemanticCard } from "./semantic-ledger";
import { readWorkbenchTimeline } from "./timeline-read";

type SourceRequest = Extract<SemanticEditRequest, { kind: "sources" }>;
const second = (value: number) => Number(value.toFixed(3));

export async function replyTimelineSources({ request, projectId, editor, cards, signal, allowedTaskId }: {
	request: SourceRequest;
	projectId: string;
	editor: EditorCore;
	cards: readonly SemanticCard[];
	signal: AbortSignal;
	allowedTaskId?: string;
}) {
	const mounted = editor.project.getActiveOrNull()?.metadata.id === projectId;
	const activeSceneId = mounted ? editor.scenes.getActiveSceneOrNull()?.id : undefined;
	const activeCard = cards.find((card) => card.sceneId === activeSceneId && (!allowedTaskId || allowedTaskId === card.taskId));
	const tasks = [...new Set(cards.map(({ taskId }) => taskId))];
	const taskId = allowedTaskId ?? activeCard?.taskId ?? (tasks.length === 1 ? tasks[0] : undefined);
	if (request.selector !== "live" && !taskId) {
		if (!tasks.length) return;
		return { text: "此对话有多个制作任务，请先打开要查询的视频版本卡片。" };
	}
	const selector = request.sourceVersion !== undefined ? "version"
		: request.selector ?? (activeCard ? "current" : "latest");
	const location = request.target;
	const playing = selector === "current" && mounted &&
		location.atSec === undefined && !location.query && !location.segmentNumber;
	const receipt = await readWorkbenchTimeline({
		projectId, editor, cards, allowedTaskId, signal,
		input: {
			projectId,
			...(selector !== "live" && { taskId }),
			selector,
			...(request.sourceVersion !== undefined && { version: request.sourceVersion }),
		},
		location: playing ? { atSec: editor.playback.getCurrentTime() / TICKS_PER_SECOND } : location,
	});
	return formatTimelineSourceReceipt(receipt, location);
}

export function formatTimelineSourceReceipt(
	receipt: Awaited<ReturnType<typeof readWorkbenchTimeline>>,
	location: SourceRequest["target"],
) {
	if (typeof receipt.value === "string") return { text: receipt.value };
	if (!("kind" in receipt.value)) return;
	if (receipt.value.kind === "saved-version") {
		const rows = receipt.value.segments.flatMap(({ pictures }) => pictures).slice(0, 30);
		return {
			text: rows.length
				? `V${receipt.value.version} 的保存来源` +
					(receipt.value.locatedByManuscript ? "（按原稿定位的文案段）" : "") + "\n" + rows.map((picture) =>
					`${picture.sourceName} 原片 ${second(picture.sourceIn)}–${second(picture.sourceOut)} 秒，成片 ${second(picture.timeline.startSec)}–${second(picture.timeline.endSec)} 秒。${picture.description}` +
						(picture.sourceAvailability === "unavailable" ? " 原片当前不可访问，以上为已保存的来源记录。"
							: picture.sourceAvailability === "unknown" ? " 原片可用性暂未核实。" : ""),
				).join("\n")
				: "该成片位置没有保存可用的原片区间。",
		};
	}
	if (receipt.value.kind !== "live-timeline") return;
	const rows = receipt.value.shots
		.filter((_, index) => location.segmentNumber === undefined || index + 1 === location.segmentNumber)
		.flatMap(({ segments }) => segments)
		.filter((row) => (location.atSec === undefined || (location.atSec >= row.start && location.atSec < row.start + row.duration)) &&
			(!location.query || [row.sourceName, ...row.tags].some((text) => text.includes(location.query!))))
		.slice(0, 30);
	return {
		text: rows.length
			? `当前工作轨道，修订 ${receipt.value.revision}\n` + rows.map((row) =>
				`${row.sourceName} 原片 ${second(row.sourceIn)}–${second(row.sourceOut)} 秒，成片 ${second(row.start)}–${second(row.start + row.duration)} 秒。`,
			).join("\n")
			: "当前工作轨道中没有找到符合条件的画面。",
	};
}
