import { Type } from "@earendil-works/pi-ai";

const location = Type.Object({
	query: Type.Optional(Type.String({ minLength: 1, maxLength: 250 })),
	atSec: Type.Optional(Type.Number({ minimum: 0 })),
	segmentNumber: Type.Optional(Type.Integer({ minimum: 1 })),
}, { minProperties: 1 });

export const piSemanticEditParameters = Type.Object({
	taskId: Type.Optional(Type.String({ minLength: 1 })),
	sceneId: Type.Optional(Type.String({ minLength: 1 })),
	version: Type.Optional(Type.Integer({ minimum: 1 })),
	revision: Type.Optional(Type.String({ minLength: 1 })),
	edit: Type.Union([
		Type.Object({
			kind: Type.Union([Type.Literal("replace"), Type.Literal("fill")]),
			target: location,
			visual: Type.Optional(Type.String({ maxLength: 200, description: "本次需要的新画面。" })),
			requestedSeconds: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
		}),
		Type.Object({
			kind: Type.Literal("reference"), target: location, source: location, sourceVersion: Type.Integer({ minimum: 1 }),
		}),
		Type.Object({ kind: Type.Literal("restore"), sourceVersion: Type.Integer({ minimum: 1 }) }),
		Type.Object({
			kind: Type.Literal("copy"),
			original: Type.String({ minLength: 1, maxLength: 500, description: "实际保存版本中的连续原文。" }),
			replacement: Type.String({ maxLength: 500, description: "替换文字，删除时为空。" }),
		}),
	]),
});


export const piUndoEditParameters = Type.Object({
	taskId: Type.Optional(Type.String({ minLength: 1 })), sceneId: Type.Optional(Type.String({ minLength: 1 })),
	version: Type.Optional(Type.Integer({ minimum: 1 })), expectedRevision: Type.Optional(Type.String({ minLength: 1 })),
	editId: Type.Optional(Type.String({ minLength: 1, description: "指定已保存操作的调整 ID。" })),
});
