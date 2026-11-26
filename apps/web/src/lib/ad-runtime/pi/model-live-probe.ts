import { Type, type ImageContent } from "@earendil-works/pi-ai";
import { localAiSettings, type AiRoute } from "../ai-settings-server";
import { runModel } from "../model-server";
import { createDeepSeekPiModel, resolvePiModel } from "./model-provider";
import { runOpenCutPi, type PiRunEvent } from "./session";

const nonce = "OCp8k1";
const image: ImageContent = {
	type: "image",
	mimeType: "image/png",
	// The synthetic 64 × 64 image distinguishes real visual input from echoed receipt text.
	data: "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeUlEQVR4nO3PQQkAMAzAwCqaf0XTURF7HINABFxmzv07L2hACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrTgrQUzLkEAfhx1OAAAAABJRU5ErkJggg==",
};
const resultSchema = Type.Object({ dominantColor: Type.String(), nonce: Type.String() }, { additionalProperties: false });

function succeeded(result: unknown) {
	return typeof result === "object" && result !== null &&
		"dominantColor" in result && typeof result.dominantColor === "string" && result.dominantColor.toLowerCase() === "blue" &&
		"nonce" in result && result.nonce === nonce && Object.keys(result).length === 2;
}

async function probeDeepSeek() {
	const settings = localAiSettings();
	const { key } = await settings.deepseekCredential();
	if (!key) throw new Error("DeepSeek credential unavailable");
	const requests: { status: number; tools: string[]; receipts: string[]; images: number }[] = [];
	const request: typeof fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const body: {
			tools?: { function: { name: string } }[];
			messages: { role: string; tool_call_id?: string; content: string | { type: string }[] }[];
		} = JSON.parse(String(init?.body));
		const response = await globalThis.fetch(input, init);
		requests.push({
			status: response.status,
			tools: body.tools?.map(({ function: tool }) => tool.name) ?? [],
			receipts: body.messages.flatMap((message) => message.tool_call_id ? [message.tool_call_id] : []),
			images: body.messages.flatMap(({ content }) => Array.isArray(content) ? content : [])
				.filter((part) => part.type === "image_url").length,
		});
		return response;
	}, { preconnect: () => {} });
	const { modelRuntime, model } = await createDeepSeekPiModel({ modelId: "deepseek-flash", key, request });
	const events: PiRunEvent[] = [];
	const result = await runOpenCutPi({
		modelRuntime,
		model,
		systemPrompt: "Call the probe_frame tool now. Then read the tool image independently, and provide only a JSON object with exactly dominantColor (English color name) and nonce (from the receipt).",
		message: "Read a frame via the tool and return my JSON result.",
		initialStage: "frame",
		tools: [{
			name: "probe_frame",
			label: "Frame probe",
			description: "Return a synthetic test frame and receipt nonce.",
			stages: ["frame"],
			parameters: Type.Object({}),
			execute: async () => ({ status: "completed", value: { nonce }, images: [image], nextStage: "answer" }),
		}],
		limits: { modelRounds: 2, toolCalls: 1, activeMs: 35_000 },
		onEvent: (event) => events.push(event),
	});
	let output: unknown;
	try { output = JSON.parse(result.text); } catch {}
	const verified = result.reason === "complete" && succeeded(output) &&
		requests.length === 2 && requests[1].images === 1 && requests[1].tools.length === 0 &&
		requests[1].receipts[0] === result.receipts[0]?.callId;
	console.log(JSON.stringify({ provider: result.provider, model: result.model, sdk: result.sdkVersion, reason: result.reason, requests, events, verified }));
	return verified;
}

async function probeCodex() {
	const route: AiRoute = {
		provider: "codex", revision: "model-probe", mediaModel: "gpt-5.6-luna", legacyMedia: false,
		chatModel: process.env.OPENCUT_AD_CODEX_MODEL?.trim() || undefined,
	};
	const fallback = await resolvePiModel(route);
	const output = await runModel({
		route,
		prompt: `Read the dominant color of the attached test image. Return its English name and the synthetic host receipt nonce ${nonce} exactly.`,
		systemPrompt: "Do not use tools. Return only the structured response.",
		images: [{ dataUrl: `data:${image.mimeType};base64,${image.data}` }],
		outputSchema: resultSchema,
		signal: AbortSignal.timeout(35_000),
	});
	const verified = succeeded(output) && fallback.status === "unavailable" && fallback.fallback === "semantic";
	console.log(JSON.stringify({ provider: route.provider, model: route.chatModel ?? "CLI default", executor: "semantic", verified }));
	return verified;
}

const provider = process.argv[2];
if (provider !== "deepseek" && provider !== "codex") throw new Error("Expected deepseek or codex");
try {
	if (!(await (provider === "deepseek" ? probeDeepSeek() : probeCodex()))) process.exitCode = 1;
} catch (error) {
	console.error(JSON.stringify({ provider, error: error instanceof Error ? error.message : "Model probe failed" }));
	process.exitCode = 1;
}
