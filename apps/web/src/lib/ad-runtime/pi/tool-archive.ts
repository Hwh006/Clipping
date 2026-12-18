import { link, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	evidenceIndex, readEvidence, searchEvidence, type ContextBinding,
	type EvidenceIndex, type Query, type Summary, type WorkContext,
} from "../../../../../../rust/ad-script/working-context";
import type { PiReceipt, PiToolCall } from "./session";

// A lazy Turbopack chunk named "[externals]_node:crypto…" becomes an NTFS
// alternate stream and is omitted from standalone packages on Windows.
const { createHash, randomUUID } = process.getBuiltinModule("node:crypto");

type Metadata = {
	binding: ContextBinding; callId: string; index: EvidenceIndex; at: number; digest: string;
	retain: string[]; release: string[]; recalled?: string;
};
type Document = { meta: Metadata; body?: string };
const pending = new Map<string, Document>();
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const docIdentity = ({ binding: { projectId, runId, generation }, call }: { binding: ContextBinding; call: string }) =>
	"doc-" + digest(JSON.stringify([projectId, runId, generation, call]));
const docPattern = /^doc-[a-f0-9]{64}$/;
const code = (error: unknown) => error && typeof error === "object" && "code" in error ? error.code : undefined;
const conflict = "同一工具调用已有关联文档，回执内容不同，原证据已保留。";

// Publish immutable objects only after the file is complete. The metadata
// entry is both the search record and the link from call identity to body.
async function publish({ file, text }: { file: string; text: string }) {
	const temp = join(dirname(file), randomUUID());
	await writeFile(temp, text, { flag: "wx", mode: 0o600 });
	try {
		await link(temp, file);
	} catch (error) {
		if (code(error) !== "EEXIST") throw error;
		const previous = await readFile(file, "utf8");
		if (previous !== text && (!file.endsWith(".json") || JSON.parse(previous).digest !== JSON.parse(text).digest))
			throw new Error(conflict);
	} finally {
		await unlink(temp).catch(() => {});
	}
}

async function retry({ task, warn, count = 0 }: { task: () => Promise<void>; warn: WorkContext["onWarning"]; count?: number }): Promise<void> {
	try {
		await task();
	} catch (error) {
		if (error instanceof Error && error.message === conflict) {
			warn?.(conflict);
			return;
		}
		if (count === 2) warn?.("工具结果文档连续保存失败，仍在后台重试。中断后本次记录可能无法恢复。");
		setTimeout(() => void retry({ task, warn, count: count + 1 }), Math.min(30_000, 250 * 2 ** count)).unref();
	}
}

export class ToolArchive {
	readonly docs = new Map<string, Document>();
	readonly retained = new Set<string>();
	readonly binding: ContextBinding;
	readonly directory: string;
	readonly work: WorkContext;
	readonly byCall = new Map<string, Document>();
	readonly handoff: Set<string>;
	readonly summaryKey: string;
	previous: Summary[] = [];
	private lastSummary?: string;

	constructor({ work, message }: { work: WorkContext; message: string }) {
		this.work = work;
		const { projectId, taskId, runId, generation, role, planId, revision } = work;
		this.binding = { projectId, taskId, runId, generation, role, planId, revision, authorization: digest(work.authorization) };
		this.handoff = new Set(work.sharedRefs);
		const home = process.env.OPENCUT_AD_HOME || join(homedir(), "Library/Application Support/OpenCut/AdLibrary");
		this.directory = join(home + ".tool-results", digest(JSON.stringify([projectId, taskId, runId])));
		// A new SDK session may continue the same plan. Include every requirement,
		// proposal and feedback field, excluding only operational bookkeeping.
		let scope = message;
		try {
			const context = JSON.parse(message);
			for (const field of ["attempt", "sessionId", "budget", "documents", "searches", "lastError", "lastDecision"])
				delete context[field];
			scope = JSON.stringify(context);
		} catch { /* Non-JSON user turns use their entire original text. */ }
		this.summaryKey = "history-" + digest(JSON.stringify([role, planId, revision, this.binding.authorization, scope]));
	}

	allowed(doc: Document) {
		const { binding, index } = doc.meta;
		return binding.projectId === this.binding.projectId && binding.taskId === this.binding.taskId &&
			binding.runId === this.binding.runId && binding.authorization === this.binding.authorization &&
			(binding.role === this.binding.role || this.handoff.has(index.docId)) &&
			index.sources.every(source => this.work.validateSource?.(source));
	}

	current() {
		const { generation, revision, role, planId, projectId, taskId, runId, authorization } = this.work;
		const bound = this.binding;
		return bound.projectId === projectId && bound.taskId === taskId && bound.runId === runId &&
			bound.generation === generation && bound.role === role && bound.planId === planId &&
			bound.revision === revision && bound.authorization === digest(authorization);
	}

	async load() {
		let summaryFile: string | undefined;
		try {
			const files = await readdir(this.directory);
			summaryFile = files.filter(f => f.startsWith(this.summaryKey + "-") && f.endsWith(".summary")).sort().at(-1);
			const results = await Promise.allSettled(files.filter(file => file.endsWith(".json") && docPattern.test(file.slice(0, -5))).map(async file => {
				const meta: Metadata = JSON.parse(await readFile(join(this.directory, file), "utf8"));
				const id = docIdentity({ binding: meta.binding, call: meta.callId });
				if (id !== meta.index.docId || file !== id + ".json" || !/^[a-f0-9]{64}$/.test(meta.digest))
					throw new Error("工具文档身份不匹配。");
				if (this.allowed({ meta })) this.docs.set(id, { meta });
			}));
			if (results.some(result => result.status === "rejected")) this.work.onWarning?.("部分历史文档无法核实，已排除异常记录。");
		} catch (error) {
			if (code(error) !== "ENOENT") this.work.onWarning?.("有工具文档无法读取，请按实际可回查范围继续。");
		}
		for (const [file, doc] of pending) {
			if (file === join(this.directory, doc.meta.index.docId) && this.allowed(doc)) this.docs.set(doc.meta.index.docId, doc);
		}
		const previous = [...this.docs.values()].sort((a, b) => a.meta.at - b.meta.at);
		for (const { meta: { binding, retain, release, index } } of previous) {
			if (binding.role !== this.binding.role || binding.planId !== this.binding.planId || binding.revision !== this.binding.revision) continue;
			for (const id of release) this.retained.delete(id);
			for (const id of retain) this.retained.add(id);
			// Recover a missed link without re-executing the original tool.
			if (!this.handoff.has(index.docId) && !this.docs.get(index.docId)?.body)
				this.work.onDocument?.(index.docId);
		}
		if (summaryFile) {
			try {
				const text = await readFile(join(this.directory, summaryFile), "utf8");
				if (summaryFile.endsWith("-" + digest(text) + ".summary")) {
					const summaries: Summary[] = JSON.parse(text);
					this.previous = summaries.filter(s => s.sources.every(id => {
						const doc = this.docs.get(id);
						return doc && !doc.body && this.allowed(doc) && !this.retained.has(id);
					}));
				}
			} catch { /* A stale summary never affects the session or the original documents. */ }
		}
	}

	saveSummary(text: string) {
		const hash = digest(text);
		if (hash === this.lastSummary) return;
		this.lastSummary = hash;
		const file = join(this.directory, this.summaryKey + "-" + Date.now() + "-" + hash + ".summary");
		void retry({ task: () => publish({ file, text }), warn: this.work.onWarning });
	}

	record({ call, result }: { call: Omit<PiToolCall, "signal">; result: PiReceipt }) {
		const { callId, name } = call;
		const args: Record<string, unknown> = call.args && typeof call.args === "object" ? Object.fromEntries(Object.entries(call.args)) : {};
		const { binding } = this;
		const docId = docIdentity({ binding, call: callId });
		const lookup = name === "read_tool_result" || name === "search_tool_results";
		const receipt = lookup && result.status === "completed" ?
			{ status: result.status, value: { sourceDocId: args.docId, scope: args } } : result;
		const body = JSON.stringify({ binding, name, args, receipt });
		const hash = digest(body);
		const index = evidenceIndex(docId, name, binding, args, receipt.status, receipt.value);
		const key = join(this.directory, docId);
		const existing = this.docs.get(docId) ?? pending.get(key);
		if (existing) {
			if (hash !== existing.meta.digest) throw new Error(conflict);
			return existing.meta.index.docId;
		}
		const references = (list: unknown) => Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && this.docs.has(id)) : [];
		const retain = references(args.retainRefs), release = references(args.releaseRefs);
		for (const id of release) this.retained.delete(id);
		for (const id of retain) this.retained.add(id);
		const meta: Metadata = { binding, index, digest: hash, callId, at: Date.now(), retain, release,
			...(lookup && typeof args.docId === "string" && { recalled: args.docId }) };
		const doc: Document = { meta, body };
		this.docs.set(docId, doc);
		this.byCall.set(callId, doc);
		pending.set(key, doc);
		void retry({ task: async () => {
			await mkdir(this.directory, { recursive: true, mode: 0o700 });
			await publish({ file: join(this.directory, hash + ".body"), text: body });
			try {
				await publish({ file: key + ".json", text: JSON.stringify(meta) });
			} catch (error) {
				if (error instanceof Error && error.message === conflict) {
					pending.delete(key);
					this.docs.delete(docId);
					this.byCall.delete(callId);
				}
				throw error;
			}
			pending.delete(key);
			delete doc.body;
			if (this.current()) {
				try { this.work.onDocument?.(docId); }
				catch { this.work.onWarning?.("工具结果已保存，调用关联待当前任务恢复时核对。"); }
			}
		}, warn: this.work.onWarning });
		return docId;
	}

	search(query: Query) {
		const docs = [...this.docs.values()].filter(doc => this.allowed(doc)).sort((a, b) => b.meta.at - a.meta.at);
		return searchEvidence(docs.map(doc => doc.meta.index), query);
	}

	async read(query: Query) {
		const doc = this.docs.get(query.docId ?? "");
		if (!doc || !this.allowed(doc)) throw new Error("当前任务范围内没有可核对的该版本文档。");
		const { meta } = doc;
		const body = doc.body ?? await readFile(join(this.directory, meta.digest + ".body"), "utf8")
			.catch(() => { throw new Error("无法读取原始文档，请核对来源。"); });
		if (digest(body) !== meta.digest || !this.allowed(doc) || !this.current()) throw new Error("文档内容或素材授权已变化。");
		const { receipt, binding }: { receipt: PiReceipt; binding: ContextBinding } = JSON.parse(body);
		if (JSON.stringify(binding) !== JSON.stringify(meta.binding)) throw new Error("原始文档与索引归属不符。");
		const value = readEvidence(receipt.value, query);
		const frames = value?.frames ?? [];
		const original = receipt.value && typeof receipt.value === "object" && "newImageIds" in receipt.value && Array.isArray(receipt.value.newImageIds) ? receipt.value.newImageIds : [];
		const images = frames.map(frame => {
			const i = original.indexOf(frame.id);
			const image = receipt.images?.[i];
			if (!image?.data || !this.work.validateFrame?.(frame)) throw new Error("原图或对应素材版本已无法核实。");
			return image;
		});
		return { value: { sourceDocId: meta.index.docId, revision: meta.binding.revision, originalStatus: receipt.status, result: value,
			...(frames.length && { newImageIds: frames.map(f => f.id) }) }, frames, images };
	}
}
