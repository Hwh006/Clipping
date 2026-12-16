import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { codexEffortArgs, deepseekResponseLimit, deepseekThinking } from "../../../../../rust/ad-script/codex-model.mjs";
import { codexModel, localAiSettings, type AiRoute } from "./ai-settings-server";
import type { ModelLogEvent, ModelTrace } from "./model-log";
const chatReply = z.object({
	choices: z.array(z.object({ message: z.object({ content: z.string().optional() }) })),
});
export const maxImageBytes = 3 * 1024 * 1024;
// The server marks SDK receipts. Request JSON cannot grant the tool evidence allowance.
export const toolEvidenceImage = Symbol("tool evidence image");
export type ModelImage = { dataUrl: string; [toolEvidenceImage]?: true | "rolling" };
const maxToolEvidenceBytes = 24 * 1024 * 1024;
const maxToolEvidenceFrames = 32;
export async function readJson(request: Request) {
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
function decodeImages(images: ModelImage[]) {
	let size = 0;
	let evidenceSize = 0;
	let evidenceFrames = 0;
	return images.map(({ dataUrl, [toolEvidenceImage]: evidence }) => {
		const match = dataUrl.match(
			/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/,
		);
		if (!match) throw new Error("附件请使用有效的 JPEG 或 PNG 图片。");
		const bytes = Buffer.from(match[2], "base64");
		if (evidence) {
			evidenceSize += bytes.length;
			evidenceFrames++;
			// A handoff can reference both agents' original and renewed allowances.
			const multiplier = evidence === "rolling" ? 4 : 1;
			if (evidenceSize > maxToolEvidenceBytes * multiplier || evidenceFrames > maxToolEvidenceFrames * multiplier)
				throw new Error(`查片证据超出 ${32 * multiplier} 张或 ${24 * multiplier} MiB 的上限。`);
		} else {
			size += bytes.length;
			if (size > maxImageBytes) throw new Error("图片合计请控制在 3 MiB 以内。");
		}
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
type TokenReporter = (counts: { input: number; output: number; cached: number }) => void;

export async function runModel({
	prompt,
	systemPrompt,
	signal,
	outputSchema,
	images = [],
	route,
	trace,
	onTokens,
}: {
	prompt: string;
	systemPrompt?: string;
	signal: AbortSignal;
	outputSchema: object;
	images?: ModelImage[];
	route?: AiRoute;
	trace?: ModelTrace;
	onTokens?: TokenReporter;
}) {
	const cliPrompt = systemPrompt ? systemPrompt + "\n\n" + prompt : prompt;
	if (route) {
		if (route.provider === "codex")
			return runCodex({ prompt: cliPrompt, signal, outputSchema, images, trace, onTokens, route });
		const settings = localAiSettings();
		const { key } = await settings.deepseekCredential(route.credentialRef);
		if (!key) throw new Error("请在全局设置中添加 DeepSeek 密钥。");
		return runChat({
			prompt, systemPrompt, signal, outputSchema, images, trace,
			config: { baseUrl: settings.deepseekBase, apiKey: key, model: route.chatModel! },
			reasoningEffort: route.reasoningEffort,
			serviceError: settings.deepseekError,
		});
	}
	const provider = modelProvider();
	if (provider === "chat" && !chatConfig())
		throw new Error(
			"已选择兼容端点通道，但缺少 OPENCUT_AD_SCRIPT_BASE_URL / OPENCUT_AD_SCRIPT_API_KEY / OPENCUT_AD_SCRIPT_MODEL。",
		);
	try {
		return provider === "chat"
			? await runChat({ prompt, systemPrompt, signal, outputSchema, images, trace })
			: await runCodex({ prompt: cliPrompt, signal, outputSchema, images, trace, onTokens });
	} catch (error) {
		// Codex 未登录或额度用尽时，只要配了兼容端点就自动接过去，不打断工作台。
		// 用户主动取消的情况不重试，否则会白跑一次请求。
		if (provider === "codex" && !signal.aborted && chatConfig()) {
			console.warn("[ad] Codex 调用失败，改用兼容端点重试", error);
			return runChat({ prompt, systemPrompt, signal, outputSchema, images, trace });
		}
		throw error;
	}
}

function beginModelTrace(trace: ModelTrace | undefined, provider: string, model: string, input: () => object) {
	if (!trace) return;
	const callId = crypto.randomUUID();
	const emit = (phase: ModelLogEvent["phase"], text: string, partial?: boolean) => trace({ callId, phase, text, provider, model, partial });
	emit("input", JSON.stringify(input()));
	return emit;
}

function attachmentMetadata(images: ModelImage[]) {
	return images.map(({ dataUrl, [toolEvidenceImage]: evidence }, index) => ({
		number: index + 1, mimeType: dataUrl.slice(5, dataUrl.indexOf(";")), ...(evidence && { toolEvidence: true }),
	}));
}
/** `codex` 走本地 CLI（默认），`chat` 走任意 OpenAI 兼容的 chat/completions 端点。 */
export function modelProvider(): "codex" | "chat" {
	const value = (process.env.OPENCUT_AD_SCRIPT_PROVIDER || "").trim().toLowerCase();
	return value === "chat" || value === "openai" ? "chat" : "codex";
}
function chatConfig() {
	const baseUrl = (process.env.OPENCUT_AD_SCRIPT_BASE_URL || "").trim();
	const apiKey = (process.env.OPENCUT_AD_SCRIPT_API_KEY || "").trim();
	const model = (process.env.OPENCUT_AD_SCRIPT_MODEL || "").trim();
	if (!baseUrl || !apiKey || !model) return undefined;
	return { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey, model };
}
/** 已知支持图像输入的模型名特征；拿不准时由 `OPENCUT_AD_SCRIPT_VISION=1` 显式开启。 */
const VISION_MODEL = /(vl|vision|gpt-4o|gpt-4\.1|claude|gemini|deepseek-(flash|chat|reasoner))/i;
function supportsImages(model: string) {
	if (process.env.OPENCUT_AD_SCRIPT_VISION === "1") return true;
	return VISION_MODEL.test(model);
}

/**
 * 兼容端点没有 `--output-schema` 那种硬约束，所以把 schema 写进系统提示，
 * 再由调用方的 `materializeModel` 逐字段校验；不合法就整体报错，不做猜测性修补。
 */
async function runChat({
	prompt,
	systemPrompt = "你是广告分镜规划器。",
	signal,
	outputSchema,
	images,
	config = chatConfig(),
	reasoningEffort,
	serviceError,
	trace,
}: {
	prompt: string;
	systemPrompt?: string;
	signal: AbortSignal;
	outputSchema: object;
	images: { dataUrl: string }[];
	config?: ReturnType<typeof chatConfig>;
	reasoningEffort?: AiRoute["reasoningEffort"];
	serviceError?: (status: number) => string;
	trace?: ModelTrace;
}) {
	if (!config) throw new Error("兼容端点配置不完整。");
	// 纯文本模型收到 image_url 会被端点直接拒绝，先给出能照着做的提示。
	if (images.length && !supportsImages(config.model))
		throw new Error(
			"当前模型通道（" +
				config.model +
				"）不支持参考图。请改用支持视觉的模型，或先切回本地规则。",
		);
	const content: (
		| { type: "text"; text: string }
		| { type: "image_url"; image_url: { url: string } }
	)[] = [{ type: "text", text: prompt }];
	for (const image of images)
		content.push({ type: "image_url", image_url: { url: image.dataUrl } });
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
	deadline.throwIfAborted();
	const system = systemPrompt + "\n只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。输出的 JSON 必须严格符合以下 JSON Schema：\n" +
		JSON.stringify(outputSchema);
	const thinking = config.model.startsWith("deepseek") ? deepseekThinking(reasoningEffort) : undefined;
	const emit = beginModelTrace(trace, serviceError ? "deepseek" : "chat", config.model,
		() => ({ system, prompt, reasoningEffort, attachments: attachmentMetadata(images) }));
	const response = await fetch(config.baseUrl + "/chat/completions", {
		method: "POST",
		signal: deadline,
		...(serviceError && { redirect: "error" }),
		headers: {
			"Content-Type": "application/json",
			Authorization: "Bearer " + config.apiKey,
		},
		body: JSON.stringify({
			model: config.model,
			response_format: { type: "json_object" },
			...(thinking && { ...thinking, max_tokens: deepseekResponseLimit(thinking) }),
			messages: [
				{
					role: "system",
					content: system,
				},
				{ role: "user", content },
			],
		}),
	}).catch((error: unknown) => {
		emit?.("error", signal.aborted ? "模型调用已取消。" : "模型连接失败或超时。");
		if (serviceError && !signal.aborted) throw new Error("DeepSeek 连接失败或超时，请检查网络后重试。");
		throw error;
	});
	if (!response.ok && serviceError) {
		await response.body?.cancel().catch(() => {});
		emit?.("error", serviceError(response.status));
		throw new Error(serviceError(response.status));
	}
	const text = await response.text();
	if (!response.ok) {
		emit?.("error", "兼容端点返回 " + response.status + "。");
		throw new Error(
			"模型端点返回 " + response.status + "：" + text.slice(0, 300),
		);
	}
	let answer: unknown;
	try {
		answer = JSON.parse(text);
	} catch {
		emit?.("error", "模型端点返回了非 JSON 响应。");
		throw new Error("模型端点返回了非 JSON 响应。");
	}
	const reply = chatReply.safeParse(answer);
	if (!reply.success) {
		emit?.("error", "模型端点返回的结构不可用。");
		throw new Error("模型端点返回的结构不可用。");
	}
	const message = reply.data.choices[0]?.message.content;
	if (!message?.trim()) {
		emit?.("error", "模型没有返回内容。");
		throw new Error("模型没有返回内容。");
	}
	emit?.("output", message);
	const body = message.replace(/^\s*```(?:json)?\s*/, "").replace(/```\s*$/, "");
	try {
		return JSON.parse(body);
	} catch {
		emit?.("error", "模型返回的内容不是有效 JSON。");
		throw new Error("模型返回的内容不是有效 JSON。");
	}
}
async function runCodex({
	onTokens,
	route,
	prompt,
	signal,
	outputSchema,
	images = [],
	trace,
}: {
	prompt: string;
	signal: AbortSignal;
	outputSchema: object;
	images?: ModelImage[];
	trace?: ModelTrace;
	onTokens?: TokenReporter;
	route?: AiRoute;
}) {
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
		const model = route?.chatModel ?? codexModel;
		args.push("--model", model, ...codexEffortArgs(route?.reasoningEffort));
		if (trace || onTokens) args.push("--json", "-c", 'model_reasoning_summary="concise"');
		for (const [i, image] of decodeImages(images).entries()) {
			const path = join(dir, "frame-" + i + "." + image.ext);
			await writeFile(path, image.bytes);
			args.push("--image", path);
		}
		args.push("--output-schema", schema, "--output-last-message", out, "-");
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
		deadline.throwIfAborted();
		const emit = beginModelTrace(trace, "codex", model,
			() => ({ prompt, outputSchema, reasoningEffort: route?.reasoningEffort, attachments: attachmentMetadata(images) }));
		let streamedOutput = "";
		const turn: { state: "pending" | "completed" | "failed" } = { state: "pending" };
		try {
			await new Promise<void>((resolve, reject) => {
				const proc = spawn("codex", args, {
					cwd: dir,
					stdio: ["pipe", emit || onTokens ? "pipe" : "ignore", "ignore"],
					signal: deadline,
					env: codexEnv(),
				});
				if ((emit || onTokens) && proc.stdout) {
					const snapshots = new Map<string, string>();
					createInterface({ input: proc.stdout }).on("line", (line) => {
						try {
							const { type, item, usage } = JSON.parse(line);
							if (type === "turn.completed") turn.state = "completed";
							if (type === "turn.failed") turn.state = "failed";
							if (type === "turn.completed" && Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(usage.output_tokens))
								onTokens?.({ input: usage.input_tokens, output: usage.output_tokens, cached: usage.cached_input_tokens ?? 0 });
							if (!["item.updated", "item.completed"].includes(type) || typeof item?.text !== "string" || !item.text.trim() || typeof item.id !== "string") return;
							if (item.type !== "reasoning" && item.type !== "agent_message") return;
							const partial = item.type === "agent_message" && type === "item.updated";
							const key = partial ? item.id + ":partial" : item.id;
							if (snapshots.get(key) === item.text) return;
							snapshots.set(key, item.text);
							if (item.type === "agent_message" && type === "item.completed") streamedOutput = item.text;
							emit?.(item.type === "reasoning" ? "reasoning" : "output", item.text, partial || undefined);
						} catch {
							// CLI diagnostics do not affect the structured output file.
						}
					});
				}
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
								new Error(
									"Codex 分镜调用失败，请检查登录状态、网络代理与所选模型后重试。",
								),
							),
				);
				proc.stdin?.on("error", () => {});
				proc.stdin?.end(prompt);
			});
			if (turn.state === "failed") throw new Error("Codex CLI 未完成本轮请求。");
			let output: string;
			try {
				output = await readFile(out, "utf8");
			} catch (error) {
				// A completed JSON event can recover the final message when the CLI did not create its output file.
				if ((error as NodeJS.ErrnoException).code !== "ENOENT" || turn.state !== "completed" || !streamedOutput.trim()) throw error;
				output = streamedOutput;
			}
			if (streamedOutput.trim() !== output.trim()) emit?.("output", output);
			return JSON.parse(output);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException)?.code;
			const detail = deadline.aborted ? "Codex CLI 调用已取消或超时。" :
				code === "ENOSPC" ? "本机磁盘空间不足，未取得完整的模型结果。" :
				error instanceof SyntaxError ? "Codex CLI 的最终回执不是有效 JSON。" :
				code === "ENOENT" ? "未收到 Codex CLI 的最终输出文件。" : "Codex CLI 进程未成功结束。";
			emit?.("error", detail);
			throw error;
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
/**
 * Codex 要访问 chatgpt.com；开发机常靠本地代理出网，而子进程不会自动继承，
 * 不显式注入就会一直挂着直到超时。`OPENCUT_AD_SCRIPT_PROXY` 用于补这一环。
 */
function codexEnv() {
	const proxy = (process.env.OPENCUT_AD_SCRIPT_PROXY || "").trim();
	if (!proxy) return process.env;
	return {
		...process.env,
		HTTP_PROXY: proxy,
		HTTPS_PROXY: proxy,
		ALL_PROXY: proxy,
		NO_PROXY: process.env.NO_PROXY ?? "localhost,127.0.0.1",
	};
}
export function rejectsRemoteRequest(request: Request) {
	const url = new URL(request.url);
	const origin = request.headers.get("origin");
	const host = request.headers.get("host") || url.host;
	const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);
	return (
		!localHost ||
		!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
		(origin && origin !== url.protocol + "//" + host) ||
		request.headers.get("sec-fetch-site") === "cross-site"
	);
}
