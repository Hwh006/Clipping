import type { PiWorkbenchReply } from "@/lib/ad-runtime/pi-workbench-contract";
import { manuscriptSource, readManuscript } from "./manuscript-store";

/** Draft numbers are scoped to their producing chat and project, separately from a cut's version. */
export async function readProjectManuscript({ projectId, chatId, args }: {
	projectId: string; chatId: string; args: Record<string, unknown>;
}): Promise<PiWorkbenchReply> {
	const number = args.revision;
	const messageId = args.messageId;
	const offset = Number(args.offset ?? 0);
	const limit = Number(args.limit ?? 800);
	if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 4000 ||
		(number !== undefined && (!Number.isSafeInteger(number) || Number(number) < 1)) ||
		(offset > 0 && (typeof messageId !== "string" || number === undefined)))
		return { status: "unresolved", value: "续读需要稿件消息、修订和有效的字符范围。" };
	const selector = typeof messageId === "string" ? `operation/${messageId}` as const :
		typeof number === "number" ? number : args.selector === "adopted" ? "adopted" : "latest";
	const draft = await readManuscript({ projectId, chatId }, selector);
	if (!draft || draft.projectId !== projectId || draft.chatId !== chatId)
		return { status: "no-match", value: { projectId, chatId, reason: "当前会话未查到独立稿件。已剪成片的采用稿可用 currentVersion 或 project_locate(kind=versions) 返回的版本引用，随后 project_read(field=text) 读取。" } };
	if (number !== undefined && draft.revision !== number) return { status: "expired", value: "稿件消息和修订不匹配。" };
	const ref = { ...manuscriptSource(draft), chatId };
	const text = draft.copy.text;
	if (args.field === "text" && offset >= text.length && offset > 0)
		return { status: "no-match", value: { ref, length: text.length } };
	const end = Math.min(offset + limit, text.length);
	return { status: "completed", value: { basis: "manuscript", ref, adoptedBy: draft.adoptedBy, length: text.length,
		...(args.field === "text" && { text: text.slice(offset,end), offset,
			next: end < text.length ? { messageId: draft.messageId, revision: draft.revision, offset: end } : null }),
		...(args.field === "source" && { productId: draft.productId, skuId: draft.skuId, parentRevision: draft.parentRevision,
			source: draft.copy.source, request: draft.request }),
	} };
}
