import { Type } from "@earendil-works/pi-ai";

const location = Type.Object({
	query: Type.Optional(Type.String({ minLength: 1, maxLength: 250 })),
	atSec: Type.Optional(Type.Number({ minimum: 0 })),
	segmentNumber: Type.Optional(Type.Integer({ minimum: 1 })),
}, { additionalProperties: false, minProperties: 1 });

export const piSemanticEditParameters = Type.Object({
	taskId: Type.String({ minLength: 1 }),
	sceneId: Type.String({ minLength: 1 }),
	version: Type.Integer({ minimum: 1 }),
	revision: Type.String({ minLength: 1 }),
	edit: Type.Union([
		Type.Object({
			kind: Type.Union([Type.Literal("replace"), Type.Literal("fill")]),
			target: location,
			visual: Type.Optional(Type.String({ maxLength: 200, description: "原话中明确要求的新画面条件，逐字摘录。" })),
			requestedSeconds: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
		}, { additionalProperties: false }),
		Type.Object({
			kind: Type.Literal("reference"), target: location, source: location, sourceVersion: Type.Integer({ minimum: 1 }),
		}, { additionalProperties: false }),
		Type.Object({ kind: Type.Literal("restore"), sourceVersion: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
		Type.Object({
			kind: Type.Literal("copy"),
			original: Type.String({ minLength: 1, maxLength: 500, description: "实际保存版本中的连续原文。" }),
			replacement: Type.String({ maxLength: 500, description: "用户原话给定的替换文字，明确删除时为空。" }),
		}, { additionalProperties: false }),
	]),
}, { additionalProperties: false });


export const piUndoEditParameters = Type.Object({
	taskId: Type.String({ minLength: 1 }), sceneId: Type.String({ minLength: 1 }),
	version: Type.Integer({ minimum: 1 }), expectedRevision: Type.String({ minLength: 1 }),
	editId: Type.String({ minLength: 1, description: "本轮 timeline_edit_list 返回的原调整 ID。" }),
}, { additionalProperties: false });
