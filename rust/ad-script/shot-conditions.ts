import type { AdoptedCopy } from "./copy";
import type { AdCatalog, AdShot } from "./types";

const fields = {
	id: { type: "string" }, subtitle: { type: "string" }, voiceover: { type: "string" },
	subject: { type: "string" }, tags: { type: "array", items: { type: "string" } },
	catalogTags: { type: "boolean", enum: [true] }, duration: { type: "number" }, visual: { type: "string" },
};
export const conditionsSchema = {
	type: "object", additionalProperties: false, required: ["rows"],
	properties: { rows: { type: "array", items: {
		type: "object", additionalProperties: false, required: Object.keys(fields), properties: fields,
	} } },
};
export function manuscriptRows(copy: AdoptedCopy) {
	const lines = copy.text.split(/\r?\n/).filter((line) => line.trim());
	if (lines.length > 1 || copy.layout === "lines") return lines;
	// Keep punctuation, including quotation marks and spaces, in the original order.
	return Array.from(new Intl.Segmenter("zh", { granularity: "sentence" }).segment(copy.text), (s) => s.segment);
}
export function lockedConditions(shots: AdShot[], copy: AdoptedCopy, catalog: AdCatalog, request: string) {
	const script = shots.map((shot) => shot.voiceover);
	const joined = script.join("");
	if (joined !== manuscriptRows(copy).join("")) throw new Error("镜头字幕未能按顺序还原采用稿。");
	const demands: string[][] = shots.map(() => []);
	for (const { line, requirement } of copy.visualNeeds ?? []) {
		const needle = line.replace(/\r?\n/g, "");
		if (!needle) continue;
		const start = joined.indexOf(needle);
		if (start < 0) continue;
		if (joined.indexOf(needle, start + 1) >= 0)
			throw new Error("画面要求对应多处相同原句，请指出需要采用「" + requirement + "」的镜头。");
		let offset = 0;
		script.forEach((text, i) => {
			if (offset < start + needle.length && offset + text.length > start) demands[i].push(requirement);
			offset += text.length;
		});
	}
	return shots.map((shot, i) => {
		const labels = catalog.clips.filter((clip) => clip.productId === shot.productId && clip.skuId === shot.skuId)
			.flatMap((clip) => [...clip.tags, ...(clip.assetTags ?? [])]);
		const numbers = "零一二三四五六七八九十";
		const ordinal = (value: string) => {
			if (/^\d+$/.test(value)) return Number(value);
			const [tens, ones] = value.split("十");
			return value.includes("十") ? (tens ? numbers.indexOf(tens) : 1) * 10 + (ones ? numbers.indexOf(ones) : 0) : numbers.indexOf(value);
		};
		const named = Array.from(request.matchAll(/(?:第\s*([\d一二三四五六七八九十]+)\s*镜|镜头\s*([\d一二三四五六七八九十]+))\s*[：:，,]?\s*((?:要看|请拍|必须|要拍|画面|要能看|需看|展示|一定要)[^。；;\n]*)/g))
			.filter((match) => ordinal(match[1] ?? match[2]) === i + 1).map((match) => match[3]);
		if (shots.length === 1) {
			for (const match of request.matchAll(/(?:这(?:一镜|条)|画面里)(要看清|要看到|要能看出|必须看到|要看出)([^。；;\n]*)/g)) named.push(match[0]);
		}
		const explicit = [...new Set([...(shot.explicitVisualRequirements ?? []), ...named])];
		return { id: shot.id, subtitle: script[i], voiceover: script[i], duration: shot.duration,
			tags: [...new Set(labels)], explicit, requirements: [...new Set([...demands[i], ...explicit])] };
	});
}
type Locked = ReturnType<typeof lockedConditions>[number];
type Condition = Pick<AdShot, "id" | "subtitle" | "voiceover" | "duration" | "tags" | "visual" | "subject"> & { catalogTags: true };
export function includeVisualRequirements(visual: string, requirements: string[]) {
	let result = visual.trim();
	const ending = /[。！？；;!?]+$/u;
	for (const need of requirements) {
		if (result.includes(need)) continue;
		// The model may join verbatim requirements with semicolons instead of their original stops.
		const wording = need.trim().replace(ending, "");
		const clauses = result.split(/(?<=[。！？；;!?])/u);
		const index = clauses.findIndex((clause) => clause.trim().replace(ending, "") === wording);
		if (index >= 0 && wording && ending.test(need)) {
			clauses[index] = clauses[index].replace(clauses[index].trim(), () => need);
			const restored = clauses.join("");
			if (requirements.every((other) => !result.includes(other) || restored.includes(other))) {
				result = restored;
				continue;
			}
		}
		result += (result && !ending.test(result) ? "；" : "") + need;
	}
	return result;
}
export function readConditions(raw: unknown, locked: Locked[]): Condition[] {
	const rows = (raw as { rows?: unknown } | null)?.rows;
	if (!Array.isArray(rows) || rows.length !== locked.length) throw new Error("分镜数量与锁定稿不一致。");
	return rows.map((row, i) => {
		const lock = locked[i];
		if (Array.isArray(row?.tags) && row.tags.some((tag: unknown) => typeof tag !== "string" || !lock.tags.includes(tag))) {
			throw new Error("第 " + (i + 1) + " 镜使用了目录以外的标签。本镜仅可选 " + JSON.stringify(lock.tags) + "，没有对应标签时返回 []。");
		}
		if (!row || Object.keys(row).length !== 8 || Object.keys(fields).some((key) => !Object.hasOwn(row, key)) ||
			row.id !== lock.id || row.duration !== lock.duration || row.subtitle !== lock.subtitle || row.voiceover !== lock.voiceover ||
			row.catalogTags !== true || !Array.isArray(row.tags) || row.tags.length > 4 || new Set(row.tags).size !== row.tags.length ||
			typeof row.subject !== "string" || !row.subject.trim() || row.subject.length > 1500 ||
			typeof row.visual !== "string" || !row.visual.trim() || row.visual.length > 1500)
			throw new Error("第 " + (i + 1) + " 镜字段、锁定字幕、顺序、估时或目录标签无效。");
		return { ...row, visual: includeVisualRequirements(row.visual, lock.requirements) };
	});
}
