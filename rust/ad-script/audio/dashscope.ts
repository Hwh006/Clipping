import WebSocket from "ws";
import { QWEN_REALTIME_VOICES } from "./voices";
import type { SpeechWord } from "./alignment";

const ttsModel = "qwen3-tts-flash-realtime";
const asrModel = "qwen3-asr-flash-filetrans";
const sampleRate = 24_000;
const pcmBytesPerSecond = sampleRate * 2;
export const maxNarrationAudioBytes = 64 * 1024 * 1024;
export const maxNarrationTextLength = 20_000;

type ServiceConfig = {
	apiKey: string;
	region?: "beijing" | "singapore";
	signal?: AbortSignal;
};

export class SpeechServiceError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

function serviceHost(region: ServiceConfig["region"]) {
	return region === "singapore" ? "dashscope-intl.aliyuncs.com" : "dashscope.aliyuncs.com";
}

function providerError(stage: string, code: unknown, status?: number) {
	const reason = typeof code === "string" ? code : "";
	if (status === 401 || /(^401$|api.?key|unauth|authentication)/i.test(reason)) {
		return new SpeechServiceError("AUTHENTICATION", "百炼鉴权失败，请检查 API Key 和服务地域。", 401);
	}
	if (status === 402 || /(^402$|insufficient|balance|quota|arrears|payment)/i.test(reason)) {
		return new SpeechServiceError("QUOTA", "百炼额度不足或账户欠费。", 402);
	}
	if (status === 429 || /(^429$|throttl|ratelimit|too.?many)/i.test(reason)) {
		return new SpeechServiceError("RATE_LIMIT", "百炼调用频率达到限制，稍后可重试。", 429);
	}
	if (/voice|speaker/i.test(reason)) {
		return new SpeechServiceError("VOICE_UNAVAILABLE", "当前百炼模型无法使用该音色，请选择其他音色。", 422);
	}
	if (status === 403 || /(^403$|denied|forbidden|permission|model.?not.?found|unsupported.?model)/i.test(reason)) {
		return new SpeechServiceError("MODEL_PERMISSION", "百炼模型不可用，请检查服务地域和模型权限。", 403);
	}
	if (/text.*(length|too.?long)|input.*length/i.test(reason)) {
		return new SpeechServiceError("TEXT_LENGTH", "文案长度超出当前百炼服务限制。", 422);
	}
	return new SpeechServiceError("PROVIDER_FAILED", `百炼${stage}失败，请稍后重试。`, 502);
}

function aborted(signal: AbortSignal, stage: string) {
	return signal.reason?.name === "TimeoutError"
		? new SpeechServiceError("TIMEOUT", `百炼${stage}等待超时。`, 504)
		: new SpeechServiceError("CANCELLED", "音频请求已取消。", 499);
}

function timeoutSignal(signal: AbortSignal | undefined, milliseconds: number) {
	const timeout = AbortSignal.timeout(milliseconds);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function pcmToWav(chunks: Buffer[], pcmLength: number) {
	const wav = new Uint8Array(44 + pcmLength);
	const view = new DataView(wav.buffer);
	wav.set([82, 73, 70, 70], 0);
	view.setUint32(4, 36 + pcmLength, true);
	wav.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, pcmBytesPerSecond, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	wav.set([100, 97, 116, 97], 36);
	view.setUint32(40, pcmLength, true);
	let offset = 44;
	for (const chunk of chunks) {
		wav.set(chunk, offset);
		offset += chunk.length;
	}
	return wav;
}

export async function synthesizeNarration({
	apiKey,
	region,
	text,
	voice,
	signal: requestSignal,
}: ServiceConfig & { text: string; voice: string },
connect = (url: string, headers: Record<string, string>) => new WebSocket(url, { headers }),
) {
	if (!text.trim() || text.length > maxNarrationTextLength) {
		throw new SpeechServiceError("TEXT_LENGTH", "请输入 1 至 20000 字的配音文案。", 422);
	}
	if (!QWEN_REALTIME_VOICES.some((item) => item.id === voice)) {
		throw new SpeechServiceError("VOICE_UNAVAILABLE", "该音色不在千问实时语音合成列表。", 422);
	}
	const signal = timeoutSignal(requestSignal, 180_000);
	if (signal.aborted) throw aborted(signal, "语音合成");

	const socket = connect(
		`wss://${serviceHost(region)}/api-ws/v1/realtime?model=${ttsModel}`,
		{ Authorization: `Bearer ${apiKey}` },
	);

	const wav = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let pcmLength = 0;
		let settled = false;
		let submitted = false;
		const cancel = () => finish(aborted(signal, "语音合成"));
		signal.addEventListener("abort", cancel, { once: true });

		function finish(error?: SpeechServiceError) {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", cancel);
			socket.close();
			if (error) reject(error);
			else if (!pcmLength || pcmLength % 2 !== 0) {
				reject(new SpeechServiceError("EMPTY_AUDIO", "百炼未返回完整的配音音频。", 502));
			} else resolve(pcmToWav(chunks, pcmLength));
		}

		function send(type: string, data?: Record<string, unknown>) {
			socket.send(JSON.stringify({ type, event_id: crypto.randomUUID(), ...data }));
		}

		socket.addEventListener("open", () => {
			try {
				send("session.update", {
					session: { voice, mode: "server_commit", language_type: "Chinese", response_format: "pcm", sample_rate: sampleRate },
				});
			} catch {
				finish(new SpeechServiceError("NETWORK", "百炼实时语音连接已断开。", 502));
			}
		});
		socket.addEventListener("message", (event) => {
			if (settled) return;
			try {
				const data = JSON.parse(String(event.data));
				switch (data.type) {
					case "session.updated": {
						if (submitted) break;
						submitted = true;
						// One session preserves context. Only WebSocket messages are chunked.
						const characters = Array.from(text);
						for (let start = 0; start < characters.length; start += 500) {
							send("input_text_buffer.append", { text: characters.slice(start, start + 500).join("") });
						}
						send("session.finish");
						break;
					}
					case "response.audio.delta": {
						if (typeof data.delta !== "string" || !/^[a-z\d+/]+={0,2}$/i.test(data.delta)) {
							finish(new SpeechServiceError("INVALID_AUDIO", "百炼返回了无效的音频数据。", 502));
							break;
						}
						const chunk = Buffer.from(data.delta, "base64");
						pcmLength += chunk.length;
						if (pcmLength + 44 > maxNarrationAudioBytes) {
							finish(new SpeechServiceError("AUDIO_TOO_LARGE", "配音音频超过工作台处理上限。", 422));
						} else chunks.push(chunk);
						break;
					}
					case "response.done":
						if (["failed", "incomplete", "cancelled"].includes(data.response?.status)) {
							finish(providerError("语音合成", data.response?.status_details?.error?.code));
						}
						break;
					case "session.finished":
						finish();
						break;
					case "error":
						finish(providerError("语音合成", data.error?.code ?? data.error?.type));
						break;
				}
			} catch {
				finish(new SpeechServiceError("INVALID_RESPONSE", "百炼实时语音响应无法读取。", 502));
			}
		});
		socket.on("unexpected-response", (_request, response) => {
			response.resume();
			finish(providerError("语音连接", undefined, response.statusCode));
		});
		socket.addEventListener("error", () => {
			finish(new SpeechServiceError("NETWORK", "无法连接百炼实时语音服务，请检查网络和地域配置。", 502));
		});
		socket.addEventListener("close", () => {
			finish(new SpeechServiceError("NETWORK", "百炼实时语音连接提前关闭，配音未完成。", 502));
		});
	});
	return { wav, durationSeconds: (wav.length - 44) / pcmBytesPerSecond };
}

type UploadPolicy = {
	oss_access_key_id: string;
	signature: string;
	policy: string;
	x_oss_object_acl: string;
	x_oss_forbid_overwrite: string;
	upload_dir: string;
	upload_host: string;
};
type TaskOutput = {
	task_id?: string;
	task_status?: string;
	code?: string;
	result?: { transcription_url?: string };
};

function ossAddress(value: string) {
	const url = new URL(value);
	if (!/^[\w-]+\.oss-[\w-]+\.aliyuncs\.com$/i.test(url.hostname) || url.port || url.username || url.password) {
		throw new SpeechServiceError("INVALID_RESPONSE", "百炼返回的音频文件服务地址无效。", 502);
	}
	// Older ASR responses may spell the signed URL with http.
	if (!["http:", "https:"].includes(url.protocol)) {
		throw new SpeechServiceError("INVALID_RESPONSE", "百炼返回的音频文件服务地址无效。", 502);
	}
	url.protocol = "https:";
	return url;
}

async function providerJson<T>(url: string | URL, init: RequestInit, stage: string): Promise<T> {
	const response = await fetch(url, { ...init, redirect: "error", cache: "no-store" });
	const data = await response.json().catch(() => null);
	if (!response.ok || data?.code) throw providerError(stage, data?.code, response.status);
	if (!data) throw new SpeechServiceError("INVALID_RESPONSE", `百炼${stage}返回了无效响应。`, 502);
	return data as T;
}

export function parseSpeechWords(data: unknown): SpeechWord[] {
	const result = data as { transcripts?: { channel_id?: number; sentences?: { words?: {
		text?: string;
		begin_time?: number;
		end_time?: number;
	}[] }[] }[] } | null;
	if (!Array.isArray(result?.transcripts)) return [];
	const channel = result.transcripts.find((item) => item?.channel_id === 0) ?? result.transcripts[0];
	if (!Array.isArray(channel?.sentences)) return [];
	return channel.sentences.flatMap((sentence) => (Array.isArray(sentence?.words) ? sentence.words : []).flatMap((word) => {
		if (typeof word?.text !== "string") return [];
		return [{
			text: word.text,
			startSec: typeof word.begin_time === "number" ? word.begin_time / 1000 : -1,
			endSec: typeof word.end_time === "number" ? word.end_time / 1000 : -1,
		}];
	}));
}

export async function transcribeNarration({
	apiKey, region, wav, signal: requestSignal,
}: ServiceConfig & { wav: Blob }): Promise<SpeechWord[]> {
	const signal = timeoutSignal(requestSignal, 180_000);
	const baseUrl = `https://${serviceHost(region)}/api/v1`;
	const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
	try {
		const signed = await providerJson<{ data?: UploadPolicy }>(
			`${baseUrl}/uploads?action=getPolicy&model=${asrModel}`,
			{ headers, signal },
			"获取识别文件上传凭证",
		);
		const policy = signed.data;
		if (!policy?.upload_dir || !policy.upload_host || !policy.policy || !policy.signature) {
			throw new SpeechServiceError("INVALID_RESPONSE", "百炼没有返回可用的文件上传凭证。", 502);
		}
		const filename = `${crypto.randomUUID()}.wav`;
		const key = `${policy.upload_dir}/${filename}`;
		const form = new FormData();
		form.set("OSSAccessKeyId", policy.oss_access_key_id);
		form.set("Signature", policy.signature);
		form.set("policy", policy.policy);
		form.set("x-oss-object-acl", policy.x_oss_object_acl);
		form.set("x-oss-forbid-overwrite", policy.x_oss_forbid_overwrite);
		form.set("key", key);
		form.set("success_action_status", "200");
		form.set("file", wav, filename);
		const uploaded = await fetch(ossAddress(policy.upload_host), { method: "POST", body: form, signal, redirect: "error" });
		if (!uploaded.ok) {
			throw new SpeechServiceError("UPLOAD_FAILED", "百炼识别用音频上传失败。", 502);
		}

		const created = await providerJson<{ output?: TaskOutput }>(`${baseUrl}/services/audio/asr/transcription`, {
			method: "POST", signal,
			headers: { ...headers, "X-DashScope-Async": "enable", "X-DashScope-OssResourceResolve": "enable" },
			body: JSON.stringify({
				model: asrModel,
				input: { file_url: `oss://${key}` },
				parameters: { channel_id: [0], enable_itn: false, enable_words: true },
			}),
		}, "提交语音识别");
		let task = created.output;
		if (!task?.task_id) throw providerError("提交语音识别", task?.code);
		const taskUrl = `${baseUrl}/tasks/${encodeURIComponent(task.task_id)}`;
		while (task?.task_status === "PENDING" || task?.task_status === "RUNNING") {
			await new Promise<void>((resolve) => setTimeout(resolve, 1500));
			({ output: task } = await providerJson<{ output?: TaskOutput }>(
				taskUrl, { headers: { Authorization: headers.Authorization }, signal }, "查询语音识别",
			));
		}
		if (task?.task_status !== "SUCCEEDED" || !task.result?.transcription_url) {
			throw providerError("语音识别", task?.code);
		}
		const result = await providerJson<unknown>(ossAddress(task.result.transcription_url), { signal }, "读取识别结果");
		return parseSpeechWords(result);
	} catch (error) {
		if (error instanceof SpeechServiceError) throw error;
		if (signal.aborted) throw aborted(signal, "语音识别");
		throw new SpeechServiceError("NETWORK", "无法读取百炼语音识别服务，请检查网络。", 502);
	}
}
