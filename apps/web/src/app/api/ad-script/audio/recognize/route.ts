import { audioJson, audioResponse } from "../shared";
import {
	maxNarrationAudioBytes,
	SpeechServiceError,
	transcribeNarration,
} from "../../../../../../../../rust/ad-script/audio/dashscope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readWav(request: Request) {
	const tooLarge = () => new SpeechServiceError("AUDIO_TOO_LARGE", "配音音频超过工作台处理上限。", 413);
	const invalid = () => new SpeechServiceError("INVALID_AUDIO", "请发送完整的 WAV 配音文件。", 422);
	if (Number(request.headers.get("content-length")) > maxNarrationAudioBytes) throw tooLarge();
	const reader = request.body?.getReader();
	if (!reader) throw invalid();
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let size = 0;
	try {
		for (;;) {
			const result = await reader.read();
			if (result.done) break;
			size += result.value.byteLength;
			if (size > maxNarrationAudioBytes) {
				await reader.cancel();
				throw tooLarge();
			}
			chunks.push(new Uint8Array(result.value));
		}
	} finally {
		reader.releaseLock();
	}
	const wav = new Blob(chunks, { type: "audio/wav" });
	if (size <= 44) throw invalid();
	const header = new TextDecoder().decode(await wav.slice(0, 12).arrayBuffer());
	if (!header.startsWith("RIFF") || !header.endsWith("WAVE")) throw invalid();
	return wav;
}

export function POST(request: Request) {
	return audioResponse(request, async ({ key, region }) => {
		if (!request.headers.get("content-type")?.startsWith("audio/wav")) {
			return audioJson({ error: "请发送 WAV 配音文件。" }, 415);
		}
		const wav = await readWav(request);
		return audioJson({ words: await transcribeNarration({ wav, apiKey: key, region, signal: request.signal }) });
	});
}
