/** Accepted only on the original chat message in the editor. */
export function requestsCurrentCut(message: string): boolean {
	return /^(?:请|现在|帮我|确认|开始|立即|直接|重新)*(?:(?:按(?:此|当前|已确认)(?:这)?(?:一)?(?:版|脚本))?生成(?:本版|当前|这版)?初剪|按(?:当前这版|当前版本|当前版|这版)生成)[。！! ]*$/.test(message.trim());
}

export function requireReadyFootage(
	rows: ReadonlyArray<{ clip?: unknown; gapReason?: string }>,
) {
	if (rows.some((row) => row.clip)) return;
	const reasons = [...new Set(rows.map((row) => row.gapReason).filter(Boolean))];
	throw new Error(["整份分镜没有可用片段，已保留工作稿。", ...reasons].join(" "));
}
