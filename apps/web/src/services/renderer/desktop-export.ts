import type { FrameRate } from "opencut-wasm";
import type { ExportQuality, ExportResult } from "@/export";
import { TICKS_PER_SECOND } from "@/wasm";
import { CanvasRenderer } from "./canvas-renderer";
import type { RootNode } from "./nodes/root-node";

type VideoInfo = {
	filename: string;
	encoder: string;
	bytes: number;
};

declare global {
	interface ClippingDesktop {
		encode(request: {
			action: "begin";
			name: string;
			width: number;
			height: number;
			numerator: number;
			denominator: number;
			quality: ExportQuality;
			frameCount: number;
			channels: number;
			sampleRate: number;
			samples: number;
		}): Promise<string | null>;
		encode(request: { action: "finish"; id: string }): Promise<VideoInfo>;
		encode(
			request:
				| { action: "audio" | "frame"; id: string; data: ArrayBuffer }
				| { action: "save" | "discard"; id: string },
		): Promise<void>;
	}
}

/** Keep one frame in flight. The desktop app verifies the staged MP4 and only
 * publishes it once the caller accepts the result for the current revision. */
export async function exportDesktopMp4({
	desktop,
	name,
	width,
	height,
	fps,
	quality,
	scene,
	audio,
	onCancel,
	onProgress,
}: {
	desktop: ClippingDesktop;
	name: string;
	width: number;
	height: number;
	fps: FrameRate;
	quality: ExportQuality;
	scene: RootNode;
	audio: AudioBuffer | null;
	onCancel?: () => boolean;
	onProgress?: (event: { progress: number }) => void;
}): Promise<ExportResult> {
	const cancelled = { success: false, cancelled: true };
	if (onCancel?.()) return cancelled;
	const { numerator, denominator } = fps;
	const ticksPerFrame = Math.round(
		(TICKS_PER_SECOND * denominator) / numerator,
	);
	const frameCount = Math.max(1, Math.floor(scene.duration / ticksPerFrame));
	const id = await desktop.encode({
		action: "begin",
		name,
		width,
		height,
		numerator,
		denominator,
		quality,
		frameCount,
		channels: audio?.numberOfChannels ?? 0,
		sampleRate: audio?.sampleRate ?? 0,
		samples: audio?.length ?? 0,
	});
	if (!id) return cancelled;
	let prepared = false;
	const discard = () =>
		desktop.encode({ action: "discard", id }).catch(() => {});
	try {
		if (audio) {
			const channels = Array.from(
				{ length: audio.numberOfChannels },
				(_, channel) => audio.getChannelData(channel),
			);
			for (let start = 0; start < audio.length; start += 32768) {
				if (onCancel?.()) return cancelled;
				const size = Math.min(32768, audio.length - start);
				const pcm = new Float32Array(size * channels.length);
				let offset = 0;
				for (let i = 0; i < size; i++) {
					for (const channel of channels) pcm[offset++] = channel[start + i];
				}
				await desktop.encode({ action: "audio", id, data: pcm.buffer });
			}
		}
		const renderer = new CanvasRenderer({ width, height, fps });
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext("2d", {
			alpha: false,
			willReadFrequently: true,
		});
		if (!context) throw new Error("无法创建视频导出画布");
		for (let frame = 0; frame < frameCount; frame++) {
			if (onCancel?.()) return cancelled;
			context.clearRect(0, 0, width, height);
			await renderer.renderToCanvas({
				node: scene,
				time: frame * ticksPerFrame,
				targetCanvas: canvas,
			});
			const { data } = context.getImageData(0, 0, width, height);
			await desktop.encode({ action: "frame", id, data: data.buffer });
			onProgress?.({ progress: 0.05 + (0.93 * (frame + 1)) / frameCount });
		}
		if (onCancel?.()) return cancelled;
		const info = await desktop.encode({ action: "finish", id });
		if (onCancel?.()) return cancelled;
		onProgress?.({ progress: 1 });
		prepared = true;
		return {
			success: true,
			desktopFile: {
				...info,
				save: () => desktop.encode({ action: "save", id }),
				discard,
			},
		};
	} finally {
		if (!prepared) await discard();
	}
}
