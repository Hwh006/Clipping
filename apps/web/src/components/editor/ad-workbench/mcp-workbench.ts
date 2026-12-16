import type { EditorCore } from "@/core";
import type { McpCall } from "@/lib/ad-runtime/use-mcp-bridge";
import { readChatContext, projectChats } from "./chat-store";
import type { Chat } from "./chat-sidebar";
import { readWorkbenchTimeline } from "./timeline-read";
import { readProjectFacts } from "./project-facts";
import { readProjectAssets } from "./project-assets";
import { readProjectManuscript } from "./project-manuscript";
import { readProjectMemory } from "./project-memory-store";
import { readProjectSlots } from "./project-slot-store";
import { readSemanticEdits } from "./semantic-edit-history";
import { loadTasks } from "./task-store";
import { workerExecutions } from "./worker-executions";
import { readMediaUsage } from "../ad-library/delete-copies";
import type { Product, FrameResult } from "../ad-library/types";
import { api } from "../ad-library/client";
import { mcpTurnStatus } from "../../../../../../rust/ad-script/mcp-turn";
import { uploadProjectFiles, exportProjectFromChat } from "./project-transfer";
import { z } from "zod";

const transferUrl = z.string().regex(/^http:\/\/127\.0\.0\.1:\d+\/media\/[a-f0-9-]+$/);
const incoming = z.array(z.object({ url: transferUrl, name: z.string() })).min(1).max(50);

async function frameImages({ result, signal }: { result: FrameResult; signal: AbortSignal }) {
	const images = [];
	for (const frame of result.frames) {
		if (!frame.frameRef) continue;
		const url = new URL(frame.frameRef, location.origin);
		if (url.origin !== location.origin || url.pathname !== "/api/ad-library/media")
			throw new Error("取帧来源不属于本机素材库。");
		const response = await fetch(url, { signal, redirect: "error" });
		if (!response.ok) throw new Error("无法读回原片索引帧。");
		const blob = await response.blob();
		if (!blob.type.startsWith("image/")) throw new Error("索引帧格式不正确。");
		const data = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result).split(",")[1]);
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(blob);
		});
		images.push({ type: "image", mimeType: blob.type, data });
	}
	return { ...result, images };
}

export async function workbenchTool({ editor, chat, call }: { editor: EditorCore; chat: Chat; call: McpCall }) {
	const { args, name, signal } = call;
	const projectId = String(args.projectId);
	const { projectId: _scope, ...input } = args;
	const chatId = chat.id;
	const cards = async () => {
		const chats = await projectChats(projectId);
		const list = chats.flatMap(c => c.messages.flatMap(m =>
			m.projectId === projectId && m.semanticCard ? [m.semanticCard] : []));
		return [...new Map(list.map(card => [JSON.stringify([card.taskId, card.number]), card])).values()];
	};
	switch (name) {
		case "asset_upload": {
			const files: File[] = [];
			for (const file of incoming.parse(args.files)) {
				const response = await fetch(file.url, { signal, redirect: "error" });
				if (!response.ok) throw new Error("未能读取指定素材。");
				const blob = await response.blob();
				files.push(new File([blob], file.name, { type: blob.type }));
			}
			signal.throwIfAborted();
			return uploadProjectFiles({ editor, projectId, files, signal,
				skuId: typeof args.skuId === "string" ? args.skuId : undefined,
				category: args.category === "操作演示" || args.category === "产品展示" ? args.category : undefined });
		}
		case "export_start": {
			const destination = transferUrl.parse(args.destination);
			return exportProjectFromChat({ editor, projectId, runId: call.id, signal,
				request: String(args.request), format: args.format, ref: args.ref,
				transfer: { expectedRevision: typeof args.expectedRevision === "string" ? args.expectedRevision : undefined,
					save: async buffer => {
						const response = await fetch(destination, { method: "POST", body: buffer, signal, redirect: "error" });
						if (!response.ok) throw new Error("成片写入失败。");
					} } });
		}
		case "task_status": {
			const stored = (await projectChats(projectId)).find(c => c.id === chatId);
			const messageId = "mcp-" + args.requestId;
			if (!stored?.messages.some(m => m.role === "user" && m.id === messageId))
				throw new Error("当前对话没有这次请求，请核对 requestId。");
			return { projectId, chatId, requestId: args.requestId, ...mcpTurnStatus(stored.messages, messageId) };
		}
		case "context_get":
			return { projectId, chatId, context: await readChatContext({ projectId, chatId,
				taskId: typeof args.taskId === "string" ? args.taskId : undefined,
				productionId: typeof args.productionId === "string" ? args.productionId : undefined }) ?? null };
		case "worker_executions": {
			const rows = await workerExecutions({ chatId });
			return { chatId, executions: rows.map(row => ({ executionId: row.id, projectId: row.projectId, taskId: row.taskId,
				operationId: row.operationId, kind: row.kind, state: row.state, detail: row.stateDetail, live: row.live,
				recoverable: row.recoverable, updatedAt: row.updatedAt, progress: row.progress?.slice(-5) })) };
		}
		case "project_slots_get": return { projectId, slots: await readProjectSlots(projectId) ?? null };
		case "project_memory_list": return readProjectMemory(projectId, {
			id: typeof args.memoryId === "string" ? args.memoryId : undefined, history: args.history === true, offset: Number(args.offset ?? 0),
		});
		case "manuscript_get": return readProjectManuscript({ projectId, chatId, args,
			recentMessageIds: chat.messages.filter(m => m.role === "user").slice(-5).map(m => m.id) });
		case "project_locate":
		case "project_read":
		case "project_compare":
			return readProjectFacts({ projectId, editor, args, name, signal, cards: await cards() });
		case "timeline_get": {
			const result = await readWorkbenchTimeline({ projectId, editor, input: args, signal, cards: await cards() });
			if (result.result === "error") throw new Error(String(result.value));
			return result.value;
		}
		case "timeline_edit_list": return { edits: await readSemanticEdits({ projectId, taskId: String(args.taskId) }) };
		case "storyboard_get": {
			const rows = await loadTasks(projectId);
			if (!args.storyboardId) return { drafts: rows.map(({ id, revision, query }) => ({ storyboardId: id, revision, query })) };
			const task = rows.find(t => t.id === args.storyboardId);
			if (!task) throw new Error("未找到此项目的分镜稿。");
			return task;
		}
		case "product_list":
		case "product_lookup": {
			const products = await api.command<Product[]>({ name: "listProducts", projectId, signal });
			return name === "product_list" ? { products } : { product: products.find(p => p.productId === args.productId) ?? null };
		}
		case "asset_list":
		case "asset_get":
			return readProjectAssets({ name, args, projectId, editor, signal, message: "", includeBinding: true });
		case "asset_usage_get": {
			const usage = await readMediaUsage({ projectId, editor, catalogIds: [String(args.assetId)], localIds: [], sourceUrls: [] });
			return { usage: usage.map(({ project, ids, removed }) => ({ projectId: project.metadata.id,
				mediaIds: [...ids], elementIds: removed })) };
		}
		case "get_frames":
			return frameImages({ result: await api.command<FrameResult>({ name, projectId, input, signal }), signal });
		case "clip_search":
		case "clip_inspect":
		case "job_get":
			return api.command({ name, projectId, input, signal });
		case "asset_bind":
		case "asset_process":
		case "job_cancel": {
			const result = await api.command({ name, projectId, input: { ...input, requestId: call.id }, signal });
			window.dispatchEvent(new Event("opencut-ad-library-change"));
			return result;
		}
		default: throw new Error("未登记的工作台操作。");
	}
}
