/** The player can show the recorded footage description alongside an original or a cut preview. */
export function previewCaptionUrl({
	text,
	start = 0,
	end,
}: {
	text: string;
	start?: number;
	end?: number;
}) {
	function timestamp(seconds: number) {
		const ms = Math.max(0, Math.round(seconds * 1000));
		return (
			[
				Math.floor(ms / 3_600_000),
				Math.floor(ms / 60_000) % 60,
				Math.floor(ms / 1_000) % 60,
			]
				.map((part) => String(part).padStart(2, "0"))
				.join(":") +
			"." +
			String(ms % 1000).padStart(3, "0")
		);
	}
	const plain = text
		.replace(/\s+/g, " ")
		.trim()
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
	const stop = end && end > start ? end : start + 5;
	const vtt =
		"WEBVTT\n\n" +
		timestamp(start) +
		" --> " +
		timestamp(stop) +
		"\n" +
		plain +
		"\n";
	return "data:text/vtt;charset=utf-8," + encodeURIComponent(vtt);
}
