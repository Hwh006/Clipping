import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildPrompt,
	materializeModel,
	storyboardSchema,
} from "../../../../../../rust/ad-script/model";
import type { AdCatalog, AdShot, AmendInput } from "@/lib/ad-script";
import {
	buildChatPrompt,
	fixedChatPlan,
	guardChatPlan,
	parsePlan,
	planSchema,
} from "../../../../../../rust/ad-script/chat";
import { z } from "zod";

export const runtime = "nodejs";
const text = z.string().max(1500);
const savedShot = z.object({
	id: z.string().max(160),
	productId: z.string(),
	skuId: z.string(),
	section: text,
	duration: z.number().positive(),
	transition: z.number().nonnegative(),
	visual: text,
	subject: text,
	action: text,
	shotSize: text,
	camera: text,
	subtitle: text,
	voiceover: text,
	keywords: z.array(text).max(30),
	tags: z.array(text).max(80),
	catalogTags: z.boolean().optional(),
	tagRequirements: z.array(text).max(80).optional(),
	candidateIds: z.array(z.string()).max(10000),
	selectedIds: z.array(z.string()).max(10000).nullable(),
	gap: text,
	requiredView: text.optional(),
	evidenceVisual: text.optional(),
});
const bodyShape = z.object({
	action: z.enum(["draft", "amend"]),
	projectId: z.string().min(1).max(160).optional(),
	productId: z.string().min(1).max(160),
	skuId: z.string().min(1).max(160),
	query: z.string().max(20000),
	existingScript: z.string().max(20000).optional(),
	focus: z.enum(["使用演示", "外观展示"]).optional(),
	shots: z.array(savedShot).max(150).optional(),
});

const maxImageBytes = 3 * 1024 * 1024;
async function readJson(request: Request) {
	const limit = 5 * 1024 * 1024;
	const reader = request.body?.getReader();
	if (!reader) throw new Error("请发送有效的工作台请求。");
	const parts: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			length += chunk.value.length;
			if (length > limit) {
				await reader.cancel();
				throw new Error("消息和附件过大，请缩小图片。");
			}
			parts.push(chunk.value);
		}
		return JSON.parse(Buffer.concat(parts, length).toString("utf8"));
	} finally {
		reader.releaseLock();
	}
}
function decodeImages(images: { dataUrl: string }[]) {
	let size = 0;
	return images.map(({ dataUrl }) => {
		const match = dataUrl.match(
			/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/,
		);
		if (!match) throw new Error("附件请使用有效的 JPEG 或 PNG 图片。");
		const bytes = Buffer.from(match[2], "base64");
		size += bytes.length;
		if (size > maxImageBytes) throw new Error("图片合计请控制在 3 MiB 以内。");
		const header = bytes.subarray(0, 8).toString("hex");
		const jpeg =
			match[1] === "jpeg" &&
			header.startsWith("ffd8ff") &&
			bytes.subarray(-2).toString("hex") === "ffd9";
		const png =
			match[1] === "png" &&
			header === "89504e470d0a1a0a" &&
			bytes.subarray(12, 16).toString() === "IHDR" &&
			bytes.subarray(-8, -4).toString() === "IEND";
		if (!jpeg && !png) throw new Error("图片内容与 JPEG/PNG 格式不符。");
		return { bytes, ext: jpeg ? "jpg" : "png" };
	});
}
async function runModel(
	prompt: string,
	signal: AbortSignal,
	outputSchema: object,
	images: { dataUrl: string }[] = [],
) {
	const dir = await mkdtemp(join(tmpdir(), "opencut-storyboard-"));
	try {
		const out = join(dir, "board.json");
		const schema = join(dir, "schema.json");
		await writeFile(schema, JSON.stringify(outputSchema));
		const args = [
			"exec",
			"--ignore-user-config",
			"--ignore-rules",
			"--ephemeral",
			"--skip-git-repo-check",
			"--sandbox",
			"read-only",
			"-c",
			'web_search="disabled"',
		];
		for (const feature of [
			"shell_tool",
			"unified_exec",
			"apps",
			"plugins",
			"hooks",
			"multi_agent",
			"in_app_browser",
			"memories",
		])
			args.push("--disable", feature);
		const model = process.env.OPENCUT_AD_SCRIPT_MODEL;
		if (model) args.push("--model", model);
		for (const [i, image] of decodeImages(images).entries()) {
			const path = join(dir, "frame-" + i + "." + image.ext);
			await writeFile(path, image.bytes);
			args.push("--image", path);
		}
		args.push("--output-schema", schema, "--output-last-message", out, "-");
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
		deadline.throwIfAborted();
		await new Promise<void>((resolve, reject) => {
			const proc = spawn("codex", args, {
				cwd: dir,
				stdio: ["pipe", "ignore", "ignore"],
				signal: deadline,
			});
			proc.once("error", () =>
				reject(
					new Error(
						deadline.aborted
							? "分镜 Agent 已超时或取消。"
							: "无法启动 Codex CLI，请检查安装和登录。",
					),
				),
			);
			proc.once("close", (code) =>
				code === 0
					? resolve()
					: reject(
							new Error("Codex 分镜调用失败，请检查登录状态与所选模型后重试。"),
						),
			);
			proc.stdin.on("error", () => {});
			proc.stdin.end(prompt);
		});
		return JSON.parse(await readFile(out, "utf8"));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
export async function POST(request: Request) {
	const url = new URL(request.url);
	const origin = request.headers.get("origin");
	const host = request.headers.get("host") || url.host;
	const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);
	if (
		!localHost ||
		!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
		(origin && origin !== url.protocol + "//" + host) ||
		request.headers.get("sec-fetch-site") === "cross-site"
	)
		return Response.json({ error: "仅支持本地工作台调用。" }, { status: 403 });
	try {
		const data = await readJson(request);
		if (data?.action === "chat") {
			const chat = z
				.object({
					message: z.string().trim().min(1).max(12000),
					history: z
						.array(
							z.object({
								role: z.enum(["user", "assistant"]),
								text: z.string().max(20000),
							}),
						)
						.max(16),
					context: z.record(z.string(), z.unknown()),
					images: z
						.array(
							z.object({
								dataUrl: z.string().max((maxImageBytes * 4) / 3 + 64),
							}),
						)
						.max(2)
						.optional(),
				})
				.parse(data);
			const fixed = fixedChatPlan(chat.message);
			if (fixed) return Response.json(fixed);
			const plan = parsePlan(
				await runModel(
					buildChatPrompt(chat),
					request.signal,
					planSchema,
					chat.images,
				),
			);
			return Response.json(guardChatPlan(chat.message, plan));
		}
		const body = bodyShape.parse(data);
		if (body.action === "amend" && !body.shots?.length)
			throw new Error("当前没有可修改的分镜。");
		if (!body.query.trim() && !body.existingScript?.trim())
			throw new Error("请输入广告需求。");
		const catalogUrl = new URL("/api/ad-library/catalog", url);
		if (body.projectId)
			catalogUrl.searchParams.set("projectId", body.projectId);
		const response = await fetch(catalogUrl, {
			cache: "no-store",
			signal: request.signal,
		});
		if (!response.ok) throw new Error("无法读取素材库，请先检查素材管理。");
		const catalog = (await response.json()) as AdCatalog;
		if (
			!catalog.products.some(
				(p) =>
					p.id === body.productId &&
					(!p.status || p.status === "active") &&
					p.skus.some((s) => s.id === body.skuId),
			)
		)
			throw new Error("商品或规格已不可用，请重新选择。");
		if (
			body.shots?.some(
				(s) =>
					s.productId !== body.productId ||
					!catalog.products.some(
						(p) =>
							p.id === s.productId && p.skus.some((sku) => sku.id === s.skuId),
					),
			)
		)
			throw new Error("分镜所属规格与本次任务不符。");
		const input: AmendInput = {
			...body,
			catalog,
			shots: (body.shots || []) as AdShot[],
		};
		const amend = body.action === "amend";
		const prompt = buildPrompt(input, amend);
		const raw = await runModel(prompt, request.signal, storyboardSchema);
		try {
			return Response.json(materializeModel(raw, input, amend));
		} catch (error) {
			// A schema-valid draft can still break a user-supplied constraint. Ask for one targeted repair.
			const reason = error instanceof Error ? error.message : "输出无效";
			const fixed = await runModel(
				prompt +
					"\n请修正上次输出中的问题：" +
					reason +
					"。返回完整且有效的分镜。",
				request.signal,
				storyboardSchema,
			);
			return Response.json(materializeModel(fixed, input, amend));
		}
	} catch (error) {
		const message =
			error instanceof z.ZodError
				? "分镜输入字段不完整，请重新打开后重试。"
				: error instanceof Error
					? error.message
					: "分镜 Agent 未能完成起草。";
		return Response.json({ error: message }, { status: 422 });
	}
}
