import type { SoundEffect } from "./types";

export async function fetchSounds(
	params: URLSearchParams,
	signal?: AbortSignal,
) {
	const response = await fetch(`/api/sounds/search?${params}`, { signal });
	if (!response.ok) {
		const body = await response.json().catch(() => null);
		const message =
			typeof body?.error === "string" ? body.error : "音效加载失败，请重试。";
		throw new Error(message);
	}
	return (await response.json()) as {
		results: SoundEffect[];
		count: number;
		next: string | null;
	};
}

export function soundFetchError(error: unknown) {
	return error instanceof Error && !(error instanceof TypeError)
		? error.message
		: "无法连接音效服务，请重试。";
}
