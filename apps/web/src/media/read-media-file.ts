const MEDIA_CHUNK_SIZE = 8 * 1024 * 1024;

/** Keep the exact scoped URL for each request, including the original project and asset. */
export async function readMediaFile({ url, name, size, signal, fallbackType = "" }: {
	url: string;
	name: string;
	size?: number;
	signal?: AbortSignal;
	fallbackType?: string;
}) {
	try {
		if (size === undefined && url.startsWith("/api/ad-library/media?")) {
			const head = await fetch(url, { method: "HEAD", signal });
			const length = Number(head.headers.get("content-length"));
			if (head.ok && head.headers.get("accept-ranges") === "bytes" && Number.isSafeInteger(length) && length > 0)
				size = length;
		}
		if (size === undefined || size <= MEDIA_CHUNK_SIZE) {
			const response = await fetch(url, { signal });
			if (!response.ok) throw new Error(`读取原片失败（${response.status}）`);
			const blob = await response.blob();
			return new File([blob], name, { type: blob.type || fallbackType });
		}

		const parts: Blob[] = [];
		for (let start = 0; start < size; start += MEDIA_CHUNK_SIZE) {
			const end = Math.min(size, start + MEDIA_CHUNK_SIZE) - 1;
			const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
			if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${start}-${end}/${size}`) {
				void response.body?.cancel().catch(() => {});
				throw new Error("原片读取范围已变化，请刷新素材后重试。");
			}
			const part = await response.blob();
			if (part.size !== end - start + 1)
				throw new Error("原片传输不完整，请重试。");
			parts.push(part);
		}
		return new File(parts, name, { type: parts[0].type || fallbackType });
	} catch (error) {
		signal?.throwIfAborted();
		if (error instanceof TypeError) throw new Error(`无法读取「${name}」，请重试。`, { cause: error });
		throw error;
	}
}
