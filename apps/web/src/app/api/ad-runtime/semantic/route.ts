import { z } from "zod";
import { localAiSettings } from "@/lib/ad-runtime/ai-settings-server";
import {
	readJson,
	rejectsRemoteRequest,
	runModel,
} from "@/lib/ad-runtime/model-server";
import { modelTraceForRequest } from "@/lib/ad-runtime/model-log-server";
import {
	analyzeAdoptedManuscript,
	prepareSemanticManuscript, generateSemanticManuscript,
	prepareSemanticCopy,
	prepareSemanticCopyRevision,
} from "@/lib/ad-runtime/semantic-copy-preparation";
import { skillRegistry } from "@/lib/ad-runtime/skills-server";
import { planSemanticCaptions } from "@/lib/ad-runtime/semantic-captions";
import { readPiSegmentSkill } from "@/lib/ad-runtime/pi/segment-skill";
import { productionVisualMemorySchema } from "@/lib/ad-runtime/production-visual-memory";
import {
	validateSegmentSelection,
	validateArrangementSegments,
	validateSemanticSegments,
	validateSemanticArrangement,
	type SemanticArrangement,
	type SegmentSelection,
	type SemanticSegment,
} from "../../../../../../../rust/ad-script/semantic-cut";
import type { AdCatalog } from "../../../../../../../rust/ad-script/types";
import { VisualNeedLocationError } from "../../../../../../../rust/ad-script/semantic-copy";
import { semanticCreationClosed } from "../../../../../../../rust/ad-script/semantic-availability";

export const runtime = "nodejs";

function newTasksEnabled() {
	return process.env.OPENCUT_AD_SEMANTIC_NEW_TASKS !== "0";
}

export function GET(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	return Response.json(
		{ newTasksEnabled: newTasksEnabled() },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

const id = z.string().min(1).max(160);
const range = z.object({
	start: z.number().int().nonnegative(),
	end: z.number().int().positive(),
});
const revision = z.number().int().nonnegative();
const text = z.string().max(20000);
const timeline = z.object({ startSec: z.number().nonnegative(), endSec: z.number().positive() });
const copyData = z.object({
	text: text.refine((value) => Boolean(value.trim())),
	source: z.enum(["user", "compose", "optimize"]),
	retain: z.array(text).max(100),
	visualNeeds: z
		.array(
			z.object({
				line: text,
				requirement: text,
				clipId: z.string().max(160),
				range: range.optional(),
			}),
		)
		.max(100)
		.optional(),
});
const prepare = z.object({
	action: z.literal("prepare"),
	projectId: id,
	taskId: id.optional(),
	productId: id,
	skuId: id,
	copyRevision: revision,
	criteriaRevision: revision,
	request: z.discriminatedUnion("mode", [
		z.object({ mode: z.literal("adopt"), copy: copyData }),
		z.object({
			mode: z.enum(["compose", "optimize"]),
			original: text,
			retain: z.array(text).max(100),
			goal: text,
			request: text.optional(),
			primarySellingPoint: text.optional(),
			targetSeconds: z.number().positive().optional(),
			range: range.optional(),
			priorVisualNeeds: copyData.shape.visualNeeds,
		}),
	]),
	productionRequest: z.object({ taskId: id, sourceMessageId: id, text: z.string().min(1).max(22000) }).optional(),
	shotRequests: z
		.array(z.object({ description: text, range: range.optional() }))
		.max(100)
		.optional(),
	excludedAssetIds: z.array(id).max(1000).optional(),
});
const topicManuscript = z.object({
	action: z.literal("topic_manuscript"), projectId: id.or(z.literal("")),
	request: z.object({ mode: z.enum(["compose", "optimize"]), original: text, retain: z.array(text).max(100),
		goal: text, request: text.optional(), targetSeconds: z.number().positive().optional(), range: range.optional(),
		priorVisualNeeds: copyData.shape.visualNeeds }),
});
const manuscript = prepare.extend({ action: z.literal("manuscript"), projectId: id.or(z.literal("")) });
const analyze = prepare.omit({ request: true }).extend({
	action: z.literal("analyze"),
	copy: copyData.extend({ skuId: id, revision }),
	visualMemory: productionVisualMemorySchema.optional(),
});
const captions = z.object({
	action: z.literal("captions"),
	projectId: id,
	taskId: id,
	revision,
	copy: copyData.extend({ skuId: id, revision }),
	segments: z.array(z.custom<SemanticSegment>()).min(1).max(150),
	sourceSegments: z.array(z.custom<SemanticSegment>()).min(1).max(150).optional(),
	selections: z.array(z.custom<SegmentSelection>()).min(1).max(150),
	captionSegmentIds: z.array(id).max(150).optional(),
	skillFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
	hasNarration: z.boolean().optional(),
	narrationEndSec: z.number().positive().optional(),
	audioAlignment: z.array(z.object({
		segmentId: id,
		timeline,
		subtitles: z.array(z.object({
			range,
			timeline,
		})).min(1).max(5000),
	})).min(1).max(150).optional(),
	durationConstraint: z
		.object({
			kind: z.enum(["minimum", "maximum", "exact"]),
			seconds: z.number().positive(),
		})
		.optional(),
});
const narrationCaptions = captions.pick({ projectId: true, taskId: true, revision: true, copy: true, segments: true })
	.extend({ action: z.literal("narration_captions") });
const reanalyze = prepare.omit({ action: true, request: true }).extend({
	action: z.literal("reanalyze"),
	baseline: z.custom<SemanticArrangement>(),
	range,
	replacement: text.optional(),
	instruction: text.optional(),
});

const revisePending = prepare.omit({ action: true, request: true }).extend({
	action: z.literal("revise_pending_segment"),
	baseline: z.object({
		copy: copyData.extend({ skuId: id, revision }),
		segments: z.array(z.custom<SemanticSegment>()).min(1).max(150),
	}),
	range,
	replacement: text.min(1),
});

export async function POST(request: Request) {
	if (rejectsRemoteRequest(request))
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const input = z
			.discriminatedUnion("action", [prepare, manuscript, topicManuscript, analyze, reanalyze, captions, narrationCaptions, revisePending])
			.parse(await readJson(request));
		if (["prepare", "analyze"].includes(input.action) && !newTasksEnabled())
			return Response.json({ error: semanticCreationClosed }, { status: 409 });
		const route = await localAiSettings().aiRouteForRequest(request);
		const signal = request.signal;
		if ("productionRequest" in input && input.productionRequest && input.taskId !== input.productionRequest.taskId)
			throw new Error("制作画面委托与当前任务不符。");
		if (input.action === "reanalyze") {
			validateSemanticArrangement(input.baseline);
			if (
				input.baseline.projectId !== input.projectId ||
				input.baseline.copy.skuId !== input.skuId
			)
				throw new Error("改稿基线不属于当前项目或商品规格。");
			if (input.taskId && input.baseline.taskId !== input.taskId)
				throw new Error("改稿基线不属于当前制作任务。");
		}
		const taskId = input.action === "reanalyze" ? input.baseline.taskId : "taskId" in input ? input.taskId : undefined;
		const segmentId = input.action === "captions" && input.captionSegmentIds?.length === 1
			? input.captionSegmentIds[0] : undefined;
		const model = (args: Parameters<typeof runModel>[0], node: string) =>
			runModel({ ...args, route, trace: modelTraceForRequest(request, {
				projectId: input.projectId || undefined, taskId, segmentId, node,
			}) });
		if (input.action === "topic_manuscript") {
			const registry = skillRegistry();
			const skill = registry.activateDialogueSkill("ad-copy", "v3.2");
			const copy = await generateSemanticManuscript({ request: input.request, model, signal,
				clips: [], prompt: registry.modelSkillPrompt(skill) });
			return Response.json({ copy, skills: [{ name: skill.name, version: skill.version }] });
		}
		if (input.action === "narration_captions") {
			const skill = readPiSegmentSkill(undefined, "v3.3");
			const result = await planSemanticCaptions({ input, skill: { ...skill, name: "clip-selection" }, signal,
				model: (args) => model(args, "N4 配音字幕分卡") });
			return Response.json({ captions: result, skillFingerprint: skill.fingerprint });
		}
		if (input.action !== "captions") {
			const url = new URL("/api/ad-library/catalog", request.url);
			url.searchParams.set("projectId", input.projectId);
			const response = await fetch(url, { cache: "no-store", signal });
			if (!response.ok) throw new Error("无法读取当前项目的商品与素材目录。");
			const catalog: AdCatalog = await response.json();
			const services = { catalog, signal, model };
			if (input.action === "revise_pending_segment") validateSemanticSegments(input.baseline.copy, input.baseline.segments);
			if (input.action === "reanalyze" || input.action === "revise_pending_segment")
				return Response.json(await prepareSemanticCopyRevision({ ...input, ...services }));
			if (input.action === "manuscript")
				return Response.json(await prepareSemanticManuscript({ ...input, ...services }));
			if (input.action === "analyze") {
				if (input.copy.revision !== input.copyRevision)
					throw new Error("N3 请求与采用稿修订不符。");
				if (input.visualMemory && input.visualMemory.taskId !== input.taskId)
					throw new Error("画面记忆与当前制作任务不符。");
				return Response.json(await analyzeAdoptedManuscript({ ...input, ...services, repairInvalidOutput: true }));
			}
			return Response.json(await prepareSemanticCopy({ ...input, ...services }));
		}
		validateArrangementSegments(input.copy, input.segments, input.sourceSegments);
		if (input.selections.length !== input.segments.length)
			throw new Error("缺少完整的查片回执。");
		input.selections.forEach((selection, index) =>
			validateSegmentSelection(selection, input, input.segments[index]),
		);
		// Pre-Pi selections carry no fingerprint. Their captions still use the v3.2 selection package.
		const workflow = input.selections.some(selection => selection.protocol === "v3.3") ? "v3.3" : "v3.2";
		const skill = readPiSegmentSkill(input.skillFingerprint, workflow);
		if (input.skillFingerprint && input.skillFingerprint !== skill.fingerprint)
			return Response.json({ error: "查片与字幕使用的 N4 规则正文或参考已改变，请重新核对证据。" }, { status: 409 });
		const result = await planSemanticCaptions({
			input,
			skill: { ...skill, name: "clip-selection" },
			signal,
			model: (args) => model(args, "N4 字幕编排"),
			captionSegmentIds: input.captionSegmentIds,
		});
		return Response.json({
			captions: result,
			skill: { name: skill.name, version: skill.version },
		});
	} catch (cause) {
		if (cause instanceof VisualNeedLocationError)
			return Response.json(
				{
					error: cause.message,
					visualNeedIndex: cause.index,
					candidates: cause.candidates,
				},
				{ status: 422 },
			);
		return Response.json(
			{ error: cause instanceof Error ? cause.message : "文案直剪请求失败。" },
			{ status: 422 },
		);
	}
}
