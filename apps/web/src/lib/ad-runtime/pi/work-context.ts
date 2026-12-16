import { Type, getCurrentTools, type ImageContent, type Message } from "@earendil-works/pi-ai";
import {
	decisionNotes, selectHistory, type EvidenceFrame, type Query, type Selection, type WorkContext,
} from "../../../../../../rust/ad-script/working-context";
import { historyCost, type PiBusinessTool, type PiReceipt, type PiRunInput, type PiToolCall, type RequestMetrics } from "./session";
import { ToolArchive } from "./tool-archive";

const id = Type.String({ maxLength: 256, minLength: 1 });
const criteria = {
	assetId: Type.Optional(id), candidateId: Type.Optional(id),
	sourceIn: Type.Optional(Type.Number({ minimum: 0 })), sourceOut: Type.Optional(Type.Number({ minimum: 0 })),
	offset: Type.Optional(Type.Integer({ minimum: 0 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 })),
	observation: Type.Optional(Type.String({ maxLength: 1500 })), nextCheck: Type.Optional(Type.String({ maxLength: 1500 })),
};
const references = Type.Optional(Type.Array(id, { maxItems: 128 }));
const strict = { additionalProperties: false };

// Pi validates the tool declaration before invoking the host.
function readQuery(input: unknown): Query {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("工具回查需要对象参数。");
	return Object.fromEntries(Object.entries(input));
}

function estimate(messages: Message[]) {
	// Input estimate only. Include protocol framing and image cost, not base64 as text.
	let tokens = 0;
	for (const message of messages) {
		if (message.role === "system") continue;
		const body = typeof message.content === "string" ? message.content :
			JSON.stringify(message.content.filter(part => part.type !== "image"));
		tokens += Math.ceil(Buffer.byteLength(body) / 2) + 16;
	}
	return tokens + historyCost(messages).images * 1536;
}

function groups({ messages, store }: { messages: Message[]; store: ToolArchive }): Selection[] {
	const results: Selection[] = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i];
		if (message.role !== "assistant" || message.content.some(b => b.type === "text" && b.text.trim())) continue;
		const calls = message.content.filter(block => block.type === "toolCall");
		if (!calls.length) continue;
		const replies = messages.slice(i + 1, i + 1 + calls.length);
		const next = messages[i + 1 + calls.length];
		if (next?.role !== "assistant") continue;
		const notes = next.content.flatMap(b => b.type === "toolCall" ? [decisionNotes(b.arguments)] : []).filter(Boolean);
		const docs = calls.map(call => store.byCall.get(call.id));
		const group = [message, ...replies];
		results.push({
			callIds: calls.map(call => call.id),
			docIds: docs.flatMap(d => d ? [d.meta.index.docId] : []),
			facts: docs.flatMap(d => d ? [d.meta.index.summary] : []),
			decision: notes.join("；"),
			chars: historyCost(group).chars,
			tokens: estimate(group),
			saved: docs.every(d => d && !d.body && store.allowed(d) &&
				(!d.meta.recalled || !store.retained.has(d.meta.recalled))),
			paired: calls.every(call => replies.some(reply => reply.role === "toolResult" && reply.toolCallId === call.id)),
		});
	}
	return results;
}

function replaceHistory({ messages, covered, summaries }: { messages: Message[]; covered: Set<string>; summaries: string }) {
	const sequence = messages.filter(entry => {
		if (entry.role === "toolResult") return !covered.has(entry.toolCallId);
		if (entry.role !== "assistant") return true;
		return !entry.content.some(b => b.type === "toolCall" && covered.has(b.id));
	});
	const start = sequence.findIndex(m => m.role === "user");
	if (start === -1) throw new Error("缺少当前任务输入，无法使用历史摘要。");
	sequence.splice(start + 1, 0, { role: "user", content: "已查记录摘要，仅供回查，不能作为写入或质检依据。\n" + summaries, timestamp: Date.now() });
	messages.splice(0, messages.length, ...sequence);
}

/** Never collapse distinct source frames merely because they contain identical bytes. */
function checkAttachments({ messages, work }: { messages: Message[]; work: WorkContext }) {
	const visible = new Set<string>();
	const documents = new Set<string>();
	const recalled = new Set<string>();
	const reads = new Set<string>();
	const recalledFrames: EvidenceFrame[] = [];
	for (const [i, entry] of messages.entries()) {
		if ((entry.role !== "user" && entry.role !== "toolResult") || typeof entry.content === "string") continue;
		const first = entry.content[0];
		if (first?.type !== "text") continue;
		let record;
		// Pi appends image normalization and omission hints after the user JSON.
		// Validate against the original complete list even when the SDK omitted all pixels.
		try { record = JSON.parse(first.text.split("\n\n", 1)[0]); } catch {
			if (entry.content.some(p => p.type === "image") || first.text.includes('"newImageIds"'))
				throw new Error("无法核对实帧清单与附件。");
			continue;
		}
		if (record?.docId) documents.add(record.docId);
		const data = entry.role === "toolResult" || record?.retained ? record?.value : record;
		if (data?.sourceDocId && entry.role === "toolResult" && entry.toolName === "read_tool_result") {
			recalled.add(data.sourceDocId);
			const key = JSON.stringify([data.sourceDocId, data.result]);
			if (documents.has(data.sourceDocId) || reads.has(key)) {
				record.value = { sourceDocId: data.sourceDocId, alreadyVisible: true, originalStatus: data.originalStatus,
					...(data.newImageIds && { visibleImageIds: data.newImageIds }) };
				messages[i] = { ...entry, content: [{ type: "text", text: JSON.stringify(record) }] };
				continue;
			}
			reads.add(key);
		}
		const attachments = entry.content.filter((part): part is ImageContent => part.type === "image");
		const frames: EvidenceFrame[] = data?.frames ?? data?.result?.frames ?? [];
		const ids: number[] = data?.newImageIds ?? [];
		if (!attachments.length && !ids.length) continue;
		if (ids.length !== attachments.length || frames.length !== ids.length)
			throw new Error(`实帧清单与附件数量不符，要求 ${ids.length} 张，实际 ${attachments.length} 张。`);
		const kept: ImageContent[] = [];
		const newImageIds: number[] = [];
		const visibleImageIds: number[] = [];
		for (const [n, frame] of frames.entries()) {
			if (frame.id !== ids[n] || !work.validateFrame?.(frame)) throw new Error("实帧引用或版本已失效 #" + ids[n]);
			const key = JSON.stringify([frame.assetId, frame.publishedRunId, frame.id, frame.requestedAtSec, frame.frameAtSec, frame.frameRef]);
			if (visible.has(key)) visibleImageIds.push(frame.id);
			else {
				visible.add(key);
				kept.push(attachments[n]);
				newImageIds.push(frame.id);
				if (data?.sourceDocId) recalledFrames.push(frame);
			}
		}
		if (visibleImageIds.length) {
			data.newImageIds = newImageIds;
			data.visibleImageIds = visibleImageIds;
			if (data.result) delete data.result.newImageIds;
			messages[i] = { ...entry, content: [{ type: "text", text: JSON.stringify(record) }, ...kept] };
		}
	}
	return { documents: [...documents], recalled: [...recalled], recalledFrames };
}

class WorkingContext extends ToolArchive {
	readonly prompt = "\n回包 docId 可用于 search_tool_results 和 read_tool_result，回查不重跑原工具。用 observation、gap、nextCheck 说明最近判断、依据与下一步，仍需比较的回包用 retainRefs 指定 docId，用完可 releaseRefs。visibleImageIds 在本轮其他附件中。";
	readonly restored = new Map<string, Message[]>();
	private capacityOnly = false;
	private compressed = false;

	async restoreRetained() {
		for (const docId of this.retained) {
			const messages: Message[] = [];
			try {
				let offset: number | undefined = 0;
				while (offset !== undefined) {
					const { value, images } = await this.read({ docId, offset, limit: 16 });
					const text = JSON.stringify({ docId, retained: true, value });
					messages.push({ role: "user", content: [{ type: "text", text }, ...images], timestamp: Date.now() });
					offset = value.result?.nextOffset;
				}
			} catch {
				messages.push({ role: "user", content: "保留证据的来源、版本或权限已失效，请重新核实 " + docId, timestamp: Date.now() });
			}
			this.restored.set(docId, messages);
		}
	}

	parameters(schema: PiBusinessTool["parameters"]) {
		const props = "properties" in schema && typeof schema.properties === "object" ? schema.properties : undefined;
		return props ? { ...schema, properties: { ...props, retainRefs: references, releaseRefs: references } } : schema;
	}

	tools(stages: string[]): PiBusinessTool[] {
		return [{
			name: "search_tool_results", label: "查询历史工具文档", description: "按 Plan、目标、工具、原片、候选范围或关键词检索已授权摘要。",
			parameters: Type.Object({ ...criteria, planId: Type.Optional(id), targetId: Type.Optional(id),
				tool: Type.Optional(id), keyword: Type.Optional(id) }, strict), stages,
			execute: async ({ args }) => ({ status: "completed", value: this.search(readQuery(args)) }),
		}, {
			name: "read_tool_result", label: "回查原始工具文档", description: "读取原回包及可核对的原图，fields 选择顶层字段，candidateId 对应 rangeId，按 offset 翻页。",
			parameters: Type.Object({ ...criteria, docId: id, fields: Type.Optional(Type.Array(id, { maxItems: 32 })) }, strict), stages,
			execute: async ({ args, signal }) => {
				const { value, images } = await this.read(readQuery(args));
				signal.throwIfAborted();
				return { status: "completed", value, images };
			},
		}];
	}

	async execute({ tool, call }: { tool: PiBusinessTool; call: PiToolCall }): Promise<{ receipt: PiReceipt; docId?: string }> {
		if (!this.current()) throw new Error("当前执行代次或计划版本已失效。");
		if (this.capacityOnly && tool.name !== "search_tool_results")
			throw new Error("输入容量不足，本轮仅能选择释放证据，不能作出业务判断。");
		let receipt: PiReceipt;
		try {
			this.work.onToolDispatch(tool.name, call.args);
			receipt = await tool.execute(call);
		} catch (error) {
			receipt = { status: call.signal.aborted ? "cancelled" : "retryable", value: { detail: error instanceof Error ? error.message : String(error) } };
		}
		if (!this.current()) throw new Error("回执所属的执行代次或计划版本已失效。");
		const docId = this.record({ call, result: receipt });
		call.signal.throwIfAborted();
		return { receipt, docId };
	}

	assemble({ messages, metrics, model }: { messages: Message[]; metrics: RequestMetrics; model: PiRunInput["model"] }) {
		if (!this.current()) throw new Error("当前执行代次或计划版本已失效。");
		this.capacityOnly = false;
		metrics.binding = { ...this.binding };
		const initial = messages.findIndex(m => m.role === "user");
		for (const [id, restored] of this.restored) {
			if (this.retained.has(id)) messages.splice(initial + 1, 0, ...restored);
		}
		const eligible = groups({ messages, store: this });
		const total = estimate(messages);
		const reserve = Math.min(model.maxTokens, 8192) + Math.ceil(model.contextWindow * 0.05);
		const window = Math.max(0, model.contextWindow - reserve);
		const fixed = Math.ceil((metrics.systemChars + metrics.toolChars) * 1.5) + 512;
		const selected = selectHistory({
			groups: eligible, retained: [...this.retained], window,
			required: fixed + total - eligible.reduce((n, g) => n + g.tokens, 0),
			historyLimit: this.work.historyTokenLimit ?? 12_000,
			boundary: this.compressed,
		});
		const prior = this.previous.filter(s => s.sources.every(id => {
			const doc = this.docs.get(id);
			return doc && this.allowed(doc) && !this.retained.has(id);
		}));
		if (selected.summaries.length || prior.length) {
			this.compressed = true;
			const all = [...prior, ...selected.summaries];
			const summaries = JSON.stringify(all);
			metrics.summaryChars = summaries.length;
			metrics.coveredEventIds = all.flatMap(item => item.coveredEventIds);
			replaceHistory({ messages, covered: new Set(selected.summaries.flatMap(item => item.coveredEventIds)), summaries });
			if (selected.summaries.length) this.saveSummary(summaries);
		}
		const { documents, recalled, recalledFrames } = checkAttachments({ messages, work: this.work });
		metrics.documentIds = documents;
		metrics.recalledDocIds = recalled;
		const { chars, images } = historyCost(messages);
		metrics.historyChars = chars;
		metrics.images = images;
		metrics.estimatedTokens = fixed + estimate(messages);
		metrics.estimateBasis = "UTF-8 bytes/2 + 16/message + 1536/image + 1.5×(system + tool chars) + 512";
		if (metrics.estimatedTokens <= window && images <= 128) {
			if (recalledFrames.length) this.work.onImages?.(recalledFrames.map(f => f.id), recalledFrames);
			return;
		}
		const shortfall = Math.max(0, metrics.estimatedTokens - window);
		const reason = `模型输入容量不足，估算差额 ${shortfall} tokens，实际 ${images} 张附件。请分批回查或释放已用证据。`;
		if (!this.retained.size) throw new Error(reason + "关联文档 " + metrics.documentIds.join("、"));
		const active = getCurrentTools(messages).filter(t => t.name === "search_tool_results");
		const prompt = reason + "本轮仅处理容量。调用 search_tool_results 并通过 releaseRefs 显式解除不再需要的保留，不能依据索引出具结论。";
		const list = [...this.retained].map(docId => ({ docId, summary: this.docs.get(docId)?.meta.index.summary }));
		const compact: Message[] = [
			{ role: "system", content: prompt, toolsAdded: active, timestamp: 0 },
			{ role: "user", content: JSON.stringify(list), timestamp: Date.now() },
		];
		const estimateOnly = estimate(compact) + Math.ceil(JSON.stringify(compact[0]).length * 1.5) + 512;
		if (!active.length || estimateOnly > window) throw new Error(reason + "保留文档 " + [...this.retained].join("、"));
		this.capacityOnly = true;
		messages.splice(0, messages.length, ...compact);
		metrics.systemChars = prompt.length;
		metrics.toolChars = JSON.stringify(active[0]).length;
		metrics.redeclaredToolChars = metrics.toolChars;
		metrics.historyChars = historyCost(compact).chars;
		metrics.images = 0;
		metrics.estimatedTokens = estimateOnly;
		metrics.capacityShortfall = shortfall;
		metrics.documentIds = [...this.retained];
		metrics.coveredEventIds = [];
		metrics.summaryChars = 0;
	}
}

export async function openWorkContext({ work, message = "" }: { work: WorkContext; message?: string }) {
	const archive = new WorkingContext({ work, message });
	await archive.load();
	await archive.restoreRetained();
	return archive;
}
