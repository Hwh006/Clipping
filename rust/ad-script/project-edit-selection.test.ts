import { expect, test } from "bun:test";
import { bindPictureEditSelection } from "./project-edit-selection";

test("a replacement reuses the most recent full search for the current shot or a specified matching receipt", () => {
	const ref = { projectId: "p", taskId: "t", version: 3, sceneId: "s3", revision: "r3", segmentId: "seg-1" };
	const edit = { ref, elementId: "first-picture", visual: "清晰展示剪刀" };
	const confirmed = { ...edit, callId: "checked", status: "completed", sourceScope: {}, proof: {} };
	const searches = [
		confirmed,
		{ ...confirmed, callId: "old", ref: { ...ref, revision: "old" } },
		{ ...confirmed, callId: "segment", elementId: undefined },
		{ ...confirmed, callId: "other-shot", elementId: "second-picture" },
		{ ...confirmed, callId: "other-condition", visual: "剪鸡肉" },
		{ ...confirmed, callId: "provisional", proof: undefined },
	];
	expect(bindPictureEditSelection(searches, edit).selection?.callId).toBe("checked");
	expect(bindPictureEditSelection(searches, { ...edit, selectionRef: "old" }).selection).toBeUndefined();
	const two = [...searches, { ...confirmed, callId: "other-checked" }];
	expect(bindPictureEditSelection(two, edit)).toMatchObject({
		selection: { callId: "other-checked" }, matching: [{ callId: "checked" }, { callId: "other-checked" }],
	});
	expect(bindPictureEditSelection(two, { ...edit, selectionRef: "checked" }).selection?.callId).toBe("checked");
});

test("an unscoped search cannot bypass an unavailable named asset, and a later scoped result can continue", () => {
	const ref = { projectId: "p", taskId: "t", version: 3, sceneId: "s3", revision: "r3", segmentId: "seg-1" };
	const edit = { ref, elementId: "first-picture", visual: "清晰展示剪刀", actionText: "第一段换 IMG5079" };
	const old = { ...edit, callId: "old-search", status: "completed", sourceScope: {}, proof: {} };
	const unavailable = { ...edit, callId: "named-missing", status: "no-match",
		sourceScope: { explicit: true, allowedAssetIds: ["img5079"] } };
	const broad = { ...old, callId: "unscoped-retry" };
	const blocked = [old, unavailable, broad];
	expect(bindPictureEditSelection(blocked, edit)).toMatchObject({
		selection: undefined, matching: [], scopedSearch: { callId: "named-missing" },
	});
	expect(bindPictureEditSelection(blocked, { ...edit, selectionRef: broad.callId }).selection).toBeUndefined();
	const recovered = { ...old, callId: "named-ready", sourceScope: unavailable.sourceScope };
	expect(bindPictureEditSelection([...blocked, recovered], edit).selection?.callId).toBe("named-ready");
	const nextSegment = { ...edit, ref: { ...ref, segmentId: "seg-2" }, elementId: "second-picture", actionText: "第二段换 IMG9126" };
	const nextSearch = { ...old, ...nextSegment, callId: "second-segment" };
	expect(bindPictureEditSelection([...blocked, nextSearch], nextSegment).selection?.callId).toBe("second-segment");
});

test("an exclusion-only search can bind without including a specific asset", () => {
	const ref = { projectId: "p", taskId: "t", version: 3, sceneId: "s3", revision: "r3", segmentId: "seg-1" };
	const edit = { ref, elementId: "first-shot", visual: "清晰展示剪刀" };
	const broad = { ...edit, callId: "wide", status: "completed", proof: {}, sourceScope: {} };
	const excluded = { ...broad, callId: "scoped", sourceScope: { restricted: true, excludedAssetIds: ["img5079"] } };
	expect(bindPictureEditSelection([broad, excluded], edit).selection?.callId).toBe("scoped");
	expect(bindPictureEditSelection([broad, { ...excluded, status: "no-match" }], edit).selection).toBeUndefined();
});
