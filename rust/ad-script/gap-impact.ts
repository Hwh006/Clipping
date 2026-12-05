import type { DurationConstraint } from "./duration-constraint";
import type { TimelineWindow } from "./semantic-cut";

export interface GapImpact {
	narration?: TimelineWindow;
	retainSubtitles?: true;
	duration?: DurationConstraint;
}

export function gapImpact(
	instruction: string,
	duration?: DurationConstraint,
	narration?: TimelineWindow,
): GapImpact | undefined {
	const retainSubtitles = instruction
		.split(/[，。；,;\n]/u)
		.some(
			(clause) =>
				/保留.{0,6}字幕|字幕.{0,5}(?:不能删|不得删|不要删|必须保留|需要保留)|(?:不能删|不得删|不要删).{0,6}字幕/u.test(
					clause,
				) && !/(?:不|不要|无需|不用)保留.{0,6}字幕/u.test(clause),
		);
	return retainSubtitles || duration || narration
		? {
				...(narration && { narration }),
				...(retainSubtitles && { retainSubtitles: true }),
				...(duration && { duration }),
			}
		: undefined;
}

export function sameGapImpact(expected?: GapImpact, answer?: GapImpact) {
	return (
		!!expected === !!answer &&
		expected?.retainSubtitles === answer?.retainSubtitles &&
		expected?.duration?.kind === answer?.duration?.kind &&
		expected?.duration?.seconds === answer?.duration?.seconds &&
		expected?.narration?.startSec === answer?.narration?.startSec &&
		expected?.narration?.endSec === answer?.narration?.endSec
	);
}

export function skipGapLabel(impact?: GapImpact) {
	const effects = ["跳过该段画面和字幕"];
	if (impact?.retainSubtitles) effects.push("仅本段取消保留字幕");
	if (impact?.narration)
		effects.push(
			"剪掉成片所用配音在原场景 " +
				impact.narration.startSec +
				" 至 " +
				impact.narration.endSec +
				" 秒的对应内容",
		);
	if (impact?.duration)
		effects.push(
			"取消本次" +
				{ exact: "固定", maximum: "最多", minimum: "至少" }[
					impact.duration.kind
				] +
				impact.duration.seconds +
				" 秒的时长限制",
		);
	return [...effects, "后续段前移"].join("，");
}

export function explicitlyRelaxesGap(text: string, impact: GapImpact) {
	const answer = text.trim().replace(/[。！!]$/, "").replace(/^(?:请|(?:我)?(?:同意|确认|允许|接受))\s*/u, "");
	if (answer === skipGapLabel(impact)) return true;
	const clauses = answer
		.replace(
			/((?:省略|去掉|删除)(?:该|这|本)一?段的?)(配音|字幕)(?:和|及)(字幕|配音)/gu,
			"$1$2，$1$3",
		)
		.split(/[,，、；;]|并且|并|然后|同时/u)
		.map((c) => c.trim())
		.filter(Boolean);
	const skip = /^跳过(?:当前|这个|该|本|这)段(?:画面和字幕)?$/u;
	const duration =
		/^(?:取消|放弃)(?:本次|成片|视频|原来|原有|原定|原|的|总|硬性|硬)*(?:时长要求|时长限制|时长)$/u;
	const subtitles =
		/^(?:省略|去掉|删除|不保留)(?:该|这|本)(?:一)?段(?:的)?字幕$/u;
	const audio = /^(?:剪掉|省略|去掉|删除)(?:该|这|本)(?:一)?段(?:的)?配音$/u;
	const required = [
		skip,
		...(impact.duration ? [duration] : []),
		...(impact.retainSubtitles ? [subtitles] : []),
		...(impact.narration ? [audio] : []),
	];
	return (
		clauses.every((c) => required.some((rule) => rule.test(c))) &&
		required.every((rule) => clauses.some((c) => rule.test(c)))
	);
}
