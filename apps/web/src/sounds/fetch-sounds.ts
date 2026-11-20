import { z } from "zod";

const soundSearchResult = z.object({
	results: z.array(z.object({
		id: z.number(),
		name: z.string(),
		description: z.string(),
		url: z.string(),
		previewUrl: z.string().optional(),
		downloadUrl: z.string().optional(),
		duration: z.number(),
		filesize: z.number(),
		type: z.string(),
		channels: z.number(),
		bitrate: z.number(),
		bitdepth: z.number(),
		samplerate: z.number(),
		username: z.string(),
		tags: z.array(z.string()),
		license: z.string(),
		created: z.string(),
		downloads: z.number(),
		rating: z.number(),
		ratingCount: z.number(),
	})),
	count: z.number(),
	next: z.string().nullable(),
});

export async function fetchSounds(
{ params,signal }: { params: URLSearchParams; signal?: AbortSignal; },
) {
	const response = await fetch(`/api/sounds/search?${params}`, { signal });
	if (!response.ok) {
		const body = await response.json().catch(() => null);
		const message =
			typeof body?.error === "string" ? body.error : "音效加载失败，请重试。";
		throw new Error(message);
	}
	return soundSearchResult.parse(await response.json());
}

export function soundFetchError(error: unknown) {
	return error instanceof Error && !(error instanceof TypeError)
		? error.message
		: "无法连接音效服务，请重试。";
}
