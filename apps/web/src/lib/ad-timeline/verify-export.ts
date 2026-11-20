/** Confirm a decoded video frame before recording the render as completed. */
export async function verifyRenderedVideo({
	buffer,
	mime,
}: {
	buffer: ArrayBuffer;
	mime: string;
}) {
	if (!buffer.byteLength) throw new Error("渲染未生成可读取的视频文件。");
	const url = URL.createObjectURL(new Blob([buffer], { type: mime }));
	const video = document.createElement("video");
	try {
		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(
				() => finish(new Error("读取导出视频超时。")),
				15000,
			);
			function finish(error?: Error) {
				clearTimeout(timeout);
				video.onloadeddata = null;
				video.onerror = null;
				if (error) reject(error);
				else resolve();
			}
			video.muted = true;
			video.preload = "auto";
			video.onloadeddata = () =>
				finish(
					video.videoWidth && video.videoHeight
						? undefined
						: new Error("导出文件没有可解码的画面。"),
				);
			video.onerror = () => finish(new Error("导出文件无法解码。"));
			video.src = url;
		});
	} finally {
		video.removeAttribute("src");
		video.load();
		URL.revokeObjectURL(url);
	}
}
