import { targetIndex } from "./draft";
import type { AdCatalog, AdShot } from "./types";

type Field = "skuId" | "visual" | "tags" | "duration";
type Value = string | number | string[];
type Requirement = { value: Value; messageId: string };
type Fields = Partial<Record<Field, Requirement>>;
type Proposal = { field: Field; shotIds?: string[]; values: Value[]; source: string; alternatives: { value: Value; changedShotIds: string[] }[] };
export interface Conditions {
	defaults: Fields;
	overrides: Record<string, Fields>;
	comparison?: Proposal;
	missing?: Partial<Record<Field, { shotIds: string[]; defaultScope: boolean; messageId: string }>>;
}
interface WorkingDraft {
	shots: AdShot[];
	skuId: string;
	productId: string;
	conditions?: Conditions;
}
const names = { skuId: "规格", visual: "画面要求", tags: "标签", duration: "估时" };
const fields: Record<string, Field> = { 规格: "skuId", SKU: "skuId", 画面: "visual", 画面要求: "visual", 标签: "tags", 估时: "duration", 预计时长: "duration" };
function valueFor(field: Field, text: string, draft: WorkingDraft, catalog: AdCatalog) {
	const raw = text.trim().replace(/^[「“"]|[」”"。！!]+$/g, "").trim();
	if (field === "skuId") {
		const choices = catalog.products.find((p) => p.id === draft.productId)?.skus.filter((s) => s.id === raw || s.name === raw);
		if (choices?.length !== 1) throw Error("请从该商品目录指定唯一的规格。");
		return choices[0].id;
	}
	if (field === "duration") {
		const seconds = /^(\d+(?:\.\d+)?)\s*(?:秒|s)?$/.exec(raw);
		if (!seconds || +seconds[1] <= 0) throw Error("请指定大于零的预计秒数。");
		return +seconds[1];
	}
	return field === "tags" ? raw.split(/[、,，]/).map((tag) => tag.trim()).filter(Boolean) : raw;
}
function same(a: Value, b: Value) { return JSON.stringify(a) === JSON.stringify(b); }

/** Required fields explicitly cleared by the user block search and generation until supplied. */
export function conditionWait(draft: WorkingDraft): string | undefined {
	const notes = (Object.entries(draft.conditions?.missing ?? {}) as [Field, { shotIds: string[] }][]).flatMap(([field, gap]) => {
		const rows = draft.shots.flatMap((shot, index) => gap.shotIds.includes(shot.id) && !shot[field] ? [String(index + 1)] : []);
		return rows.length ? ["第 " + rows.join("、") + " 镜的" + names[field] + "待补充"] : [];
	});
	return notes.length ? notes.join("；") + "。" : undefined;
}

export function changeConditions(draft: WorkingDraft, text: string, messageId: string, catalog: AdCatalog) {
	// A short unambiguous answer can fill the single outstanding SKU or duration question.
	const open = Object.entries(draft.conditions?.missing ?? {}) as [Field, { shotIds: string[]; defaultScope: boolean }][];
	if (open.length === 1 && !/[，,。！？!?\n]/.test(text.trim())) {
		const [field, gap] = open[0];
		const answer = text.trim();
		const direct = field === "skuId" ? catalog.products.find((p) => p.id === draft.productId)?.skus.some((s) => s.id === answer || s.name === answer)
			: field === "duration" && /^(?:\d+)(?:\.\d+)?\s*(?:秒|s)?$/.test(answer);
		if (direct) {
			const rows = draft.shots.flatMap((s, i) => gap.shotIds.includes(s.id) && !s[field] ? [i + 1] : []);
			if (rows.length) text = (gap.defaultScope ? "全片" : "第" + rows.join("、") + "镜") + names[field] + "改为" + answer;
		}
	}
	const fieldName = /画面要求|预计时长|规格|SKU|标签|估时|画面/i.exec(text)?.[0];
	const choose = /^(?:请)?(?:采用|选择|使用)(?:条件)?方案\s*([AB12一二])/i.exec(text.trim());
	const comparison = draft.conditions?.comparison;
	if ((!fieldName && !choose) || /^(?:为什么|如何|怎么|说明|介绍|查找|搜索)/.test(text)) return;
	const field = choose && comparison ? comparison.field : fields[fieldName?.toUpperCase() ?? ""];
	if (!field) return;
	const compare = /比较|对比/.test(text);
	const clear = /清除|清空/.test(text);
	const append = /追加|增加|添加/.test(text);
	const replace = /改成|改为|设为|设置为|替换为|换成/.test(text);
	if (!choose && !compare && !clear && !append && !replace) return;
	const general = /(?:任务|全片|全局|全部|所有|默认|整条|整片)/.test(text);
	const shotList = text.match(/第\s*([一二三四五六七八九十\d]+(?:\s*镜?\s*[、和及与，,]\s*第?\s*[一二三四五六七八九十\d]+)*)\s*镜/);
	let shotIds: string[] | undefined;
	if (choose && comparison) shotIds = comparison.shotIds;
	else if (shotList) {
		shotIds = [...new Set((shotList[1].match(/[一二三四五六七八九十\d]+/g) ?? []).map((n) => {
			const shot = draft.shots[targetIndex("第" + n + "镜", draft.shots)];
			if (!shot) throw Error("当前工作稿找不到指定的镜头，请核对镜号。");
			return shot.id;
		}))];
	} else if (!general && !choose) {
		if (draft.shots.length === 1) shotIds = [draft.shots[0].id];
		else return { message: "请指定这项" + names[field] + "适用于哪几镜，或说明作为整条视频的默认要求。" };
	}
	const conditions: Conditions = structuredClone(draft.conditions ?? { defaults: {}, overrides: {} });
	const afterField = fieldName ? text.slice(text.indexOf(fieldName) + fieldName.length) : "";
	const raw = afterField.split("\n补充镜头范围：", 1)[0].replace(/^[的\s]*(?:(?:请)?(?:改成|改为|设为|设置为|替换为|换成|追加|增加|添加|比较|对比|方案)|为|是|[:：])*/,"").trim();
	const ids = shotIds ?? draft.shots.map((shot) => shot.id);
	if (compare && !choose) {
		const options = raw.split(/\s*(?:和|与|还是|或者|或|以及|\s对比\s| vs )\s*/);
		if (options.length !== 2 || options.some((v) => !v)) return { message: "请给出需要比较的两项" + names[field] + "。" };
		const values = options.map((v) => valueFor(field, v, draft, catalog));
		const alternatives = values.map((value) => ({
			value, changedShotIds: draft.shots.filter((shot) => ids.includes(shot.id) &&
				(!!shotIds || !conditions.overrides[shot.id]?.[field]) && !same(shot[field], value)).map((shot) => shot.id),
		}));
		conditions.comparison = { field, shotIds, values, source: messageId, alternatives };
		return { conditions, shots: draft.shots, affected: [] as string[], message: "方案 A：" + options[0] + "，需重选 " + alternatives[0].changedShotIds.length + " 镜。方案 B：" + options[1] + "，需重选 " + alternatives[1].changedShotIds.length + " 镜。作用于 " + ids.length + " 镜。请回复采用方案 A 或采用方案 B。" };
	}
	if (choose && !comparison) return { message: "本次任务没有可采用的条件对比记录。" };
	if (choose && ids.some((id) => !draft.shots.some((s) => s.id === id))) return { message: "对比时的镜头已移除，请重新指定范围。" };
	if (!clear && !choose && !raw) return { message: "请补充要采用的" + names[field] + "。" };
	const proposed = choose ? comparison!.values[/[A1一]/i.test(choose[1]) ? 0 : 1] : clear ? undefined : valueFor(field, raw, draft, catalog);
	if (append && field !== "visual" && field !== "tags") return { message: names[field] + "只能有一个生效值，请选择替换或比较。" };
	const empty: Value = field === "duration" ? 0 : field === "tags" ? [] : "";
	function apply(prior: Value): Value {
		if (proposed === undefined) return empty;
		if (!append) return proposed;
		if (field === "tags") return [...new Set([...(prior as string[]), ...(proposed as string[])])];
		return [...new Set([prior, proposed].filter(Boolean))].join("；");
	}
	const oldDefault = conditions.defaults[field]?.value ?? (field === "skuId" ? draft.skuId : undefined);
	if (!shotIds) {
		conditions.defaults[field] = { value: clear ? empty : apply(oldDefault ?? empty), messageId };
	}
	const affected: string[] = [];
	const missing: string[] = [];
	const missingIds = new Set(conditions.missing?.[field]?.shotIds ?? []);
	const shots = draft.shots.map((shot, index) => {
		if (!ids.includes(shot.id)) return shot;
		const override = conditions.overrides[shot.id] ?? {};
		if (!shotIds && (override[field] || (field === "skuId" && oldDefault !== undefined && shot.skuId !== oldDefault))) return shot;
		const value = shotIds && clear ? oldDefault ?? empty : apply(shot[field]);
		// A subtitle may replace its derived picture later. Remember only the visual the user named.
		const explicit = field === "visual"
			? append
				? [...new Set([...(shot.explicitVisualRequirements ?? []), String(proposed)])]
				: value ? [String(value)] : []
			: shot.explicitVisualRequirements;
		if (shotIds) {
			if (clear) delete override[field];
			else override[field] = { value, messageId };
			conditions.overrides[shot.id] = override;
		}
		if (!value && field !== "tags") {
			missing.push("第 " + (index + 1) + " 镜");
			missingIds.add(shot.id);
		} else {
			missingIds.delete(shot.id);
		}
		if (same(shot[field], value)) return explicit === shot.explicitVisualRequirements
			? shot : { ...shot, explicitVisualRequirements: explicit };
		affected.push(shot.id);
		return {
			...shot, [field]: value, explicitVisualRequirements: explicit, selectedIds: null, candidateIds: [], candidateRanges: undefined,
			selection: undefined, chosenRange: undefined, stale: true,
			gap: !value ? names[field] + "待补充" : "画面条件已更新，待重新查片。",
		};
	});
	if (missingIds.size) {
		(conditions.missing ??= {})[field] = { shotIds: [...missingIds], defaultScope: !shotIds, messageId };
	} else if (conditions.missing) {
		delete conditions.missing[field];
	}
	if (choose) delete conditions.comparison;
	return { applied: true, conditions, shots, affected, missing: missing.length > 0,
		message: missing.length ? missing.join("、") + "的" + names[field] + "待补充。"
			: "已保存" + names[field] + "。涉及 " + affected.length + " 镜。" };
}


export function recordEditedConditions(draft: WorkingDraft, shots: AdShot[], source: string) {
	const conditions = structuredClone(draft.conditions ?? { defaults: {}, overrides: {} }) as Conditions;
	const prior = new Map(draft.shots.map((shot) => [shot.id, shot]));
	for (const row of shots) {
		const before = prior.get(row.id);
		if (!before) continue;
		for (const field of Object.keys(names) as Field[]) {
			if (same(before[field], row[field])) continue;
			if (field === "visual" && before.subtitle !== row.subtitle &&
				JSON.stringify(before.explicitVisualRequirements) === JSON.stringify(row.explicitVisualRequirements)) continue;
			const values = conditions.overrides[row.id] ??= {};
			values[field] = { messageId: source, value: row[field] };
			const gap = conditions.missing?.[field];
			if (gap && row[field]) {
				gap.shotIds = gap.shotIds.filter((id) => id !== row.id);
				if (!gap.shotIds.length) delete conditions.missing![field];
			}
		}
	}
	return conditions;
}
