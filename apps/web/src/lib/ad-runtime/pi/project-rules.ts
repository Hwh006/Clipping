import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import type { PiBusinessTool, PiReceipt } from "./session";

// These instructions are used by the actual project session as well as the rule reader.
export const projectEditPolicy = [
	"段落引用绑定工程、任务、场景、保存版和修订。编辑前核对当前工作轨。",
	"按原话授权的范围变更，段落画面操作保留文案、字幕、段长和其他元素。展示方案、等待确认和执行分别处理。",
	"条件变更以主 Agent 已核实的条件交接为准。涉及版本差异时查全范围比较。证据不足或修订变化时，重新读取条件及目标。",
	"每项写操作指定稳定且独立的 stepId。保存回执未知时先核对原操作，保存版本读回后才能交付。",
	"撤销使用已保存的修改记录并核对受影响范围；后续重叠变化需要解决冲突。",
].join("\n");

// Only these package resources may be opened. IDs are never interpreted as paths.
const catalog = [
	["copy", "文稿拟写规则", "skills/ad-copy/SKILL.md"],
	["copy-guide", "文稿撰写细则", "skills/ad-copy/references/writing-guide.md"],
	["storyboard", "N3 分段与画面目标", "skills/storyboard/SKILL.md"],
	["storyboard-conditions", "N3 检索条件", "skills/storyboard/references/conditions.md"],
	["clip-selection", "N4 查片与选段", "skills/clip-selection/SKILL.md"],
	["selection-search", "N4 检索与核验", "skills/clip-selection/references/search.md"],
	["selection-boundaries", "N4 来源和区间", "skills/clip-selection/references/boundaries.md"],
	["project-edits", "工程编辑、提案与撤销规则", "OpenCut 工程回合编辑约定"],
] as const;
const maxResourceBytes = 192 * 1024;
const maxPageBytes = 16 * 1024;
const maxPageLines = 100;

export async function readRulePage(
	resource: { id: string; source: string; body: Buffer },
	args: { version?: string; offset?: number; limit?: number }, signal: AbortSignal,
): Promise<PiReceipt> {
	const { id, source, body } = resource;
	if (body.byteLength > maxResourceBytes) return { status: "unresolved", value: "规则资源超过单次读取限制。" };
	const offset = args.offset ?? 1;
	const limit = args.limit ?? 40;
	const version = createHash("sha256").update(body).digest("hex");
	const identity = { resourceId: id, source, version, scope: "current" };
	if (args.version !== undefined && args.version !== version)
		return { status: "expired", value: { ...identity, missing: "所请求的规则版本未登记。请重新核对适用版本。" } };
	if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > maxPageLines ||
		(offset > 1 && !args.version)) return { status: "unresolved", value: { ...identity, missing: "续页必须带原版本，行号及每页行数须为有效正整数。", maxPageLines } };
	const lines = body.toString("utf8").split("\n");
	if (offset > lines.length) return { status: "no-match", value: { ...identity, totalLines: lines.length } };
	const end = Math.min(offset + limit - 1, lines.length);
	let bytes = 0;
	let count = 0;
	for (let line = offset; line <= end; line++) {
		const length = Buffer.byteLength(lines[line - 1]) + (count ? 1 : 0);
		if (bytes + length > maxPageBytes) break;
		bytes += length;
		count++;
	}
	if (!count) return { status: "unresolved", value: { ...identity, missingLine: offset, reason: "该行超过字节上限。",
		next: offset < lines.length ? { resourceId: id, version, offset: offset + 1 } : null } };
	// Native read probes this constant pseudo-path before invoking the injected operations.
	const directory = "/opencut-rule-resources";
	const file = directory + "/text";
	const checkFile = (path: string) => { if (path !== file) throw new Error("未登记的规则资源。"); };
	const native = createReadTool(directory, { operations: {
		access: async (path) => checkFile(path),
		readFile: async (path) => { checkFile(path); return body; },
		detectImageMimeType: async () => undefined,
	} });
	signal.throwIfAborted();
	const result = await native.execute("rule-page", { path: "text", offset, limit: count }, signal);
	// The SDK appends a human-readable continuation note. The domain contract carries its own cursor.
	const block = result.content[0];
	const text = block?.type === "text" ? block.text.split("\n").slice(0, count).join("\n") : undefined;
	if (text === undefined) return { status: "unresolved", value: { ...identity, missing: "未取得规则正文。" } };
	const last = offset + count - 1;
	return { status: "completed", value: { ...identity, firstLine: offset, lastLine: last, totalLines: lines.length, text,
		next: last < lines.length ? { resourceId: id, version, offset: last + 1 } : null } };
}

export function projectRuleTools(): PiBusinessTool[] {
	return [{
		name: "rule_list", label: "列举现行规则", description: "列出已登记的现行规则和逻辑资源 ID。",
		stages: ["project"], parameters: Type.Object({}, { additionalProperties: false }),
		execute: async () => ({ status: "completed", value: catalog.map(([resourceId, title]) => ({ resourceId, title })) }),
	}, {
		name: "rule_read", label: "读取规则正文", description: "按目录中的资源 ID 及行范围读取当前规则。历史实际输入和证据从工程记录读取。续页传回游标中的版本。",
		stages: ["project"], parameters: Type.Object({
			resourceId: Type.String({ maxLength: 80 }), version: Type.Optional(Type.String({ maxLength: 100 })),
			offset: Type.Optional(Type.Integer({ minimum: 1 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxPageLines })),
		}, { additionalProperties: false }),
		async execute({ args, signal }) {
			const params = args as { resourceId: string; version?: string; offset?: number; limit?: number };
			const entry = catalog.find(([id]) => id === params.resourceId);
			if (!entry) return { status: "no-match", value: { missing: "未知规则标识。请从 rule_list 选择。" } };
			signal.throwIfAborted();
			try {
				if (entry[0] === "project-edits") return await readRulePage({
					id: entry[0], source: entry[2], body: Buffer.from(projectEditPolicy),
				}, params, signal);
				const file = await open(resolve(process.cwd(), "../..", entry[2]), "r");
				try {
					const stat = await file.stat();
					if (!stat.isFile() || stat.size > maxResourceBytes) return { status: "unresolved", value: "规则文本超出读取范围。" };
					const page = Buffer.alloc(stat.size + 1);
					const { bytesRead } = await file.read(page);
					if (bytesRead !== stat.size) return { status: "retryable", value: "规则文件读取不完整或已变化。" };
					return await readRulePage({ id: entry[0], source: entry[2], body: page.subarray(0, bytesRead) }, params, signal);
				} finally { await file.close(); }
			} catch {
				signal.throwIfAborted();
				return { status: "retryable", value: "当前规则暂时无法读取。" };
			}
		},
	}];
}
