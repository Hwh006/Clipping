/**
 * @typedef {{assetId: string, sourceFingerprint?: string, sourceIn: number, sourceOut: number}} SourceWindow
 */

const FRAME_TIMING_TOLERANCE_SEC = 0.2;

/**
 * @param {{requestedAtSec: number, frameAtSec: number}} frame
 * @param {Pick<SourceWindow, 'sourceIn' | 'sourceOut'>} source
 */
export function frameMatchesSourceWindow({ requestedAtSec, frameAtSec }, { sourceIn, sourceOut }) {
	if (!Number.isFinite(frameAtSec)) return false;
	if (frameAtSec >= sourceIn && frameAtSec < sourceOut) return true;
	const drift = Math.abs(frameAtSec - requestedAtSec);
	return (
		requestedAtSec >= sourceIn &&
		requestedAtSec <= sourceOut &&
		drift > 0 &&
		drift <= FRAME_TIMING_TOLERANCE_SEC + 1e-9
	);
}

/** Validate real source times before classifying boundary frames. */
export function framePlaybackRole(frame, source, durationSec) {
	if (!Number.isFinite(durationSec) || source.sourceIn < 0 || source.sourceOut > durationSec ||
		![frame.frameAtSec, frame.requestedAtSec].every((time) => Number.isFinite(time) && time >= 0 && time < durationSec))
		return undefined;
	return frame.frameAtSec >= source.sourceIn && frame.frameAtSec < source.sourceOut ? "playback" : "reference";
}

// The native timeline stores .round(seconds * 120000), see crates/time/src/media_time.rs.
export const playbackTick = (seconds) => Math.round(seconds * 120_000);

/** Same exclusive playback end as the native track after converting both timeline endpoints to ticks. */
export function frameFitsPlacement(frame, source, startSec, endSec) {
	if (frame.playbackRole === "reference") return true;
	const trim = playbackTick(source.sourceIn);
	const duration = playbackTick(endSec) - playbackTick(startSec);
	return frame.frameAtSec >= (trim - 1) / 120_000 && frame.frameAtSec < (trim + duration) / 120_000;
}

export function samePlaybackInterval(left, right) {
	return left.assetId === right.assetId && left.publishedRunId === right.publishedRunId &&
		left.sourceFingerprint === right.sourceFingerprint &&
		playbackTick(left.sourceIn) === playbackTick(right.sourceIn) &&
		playbackTick(left.sourceOut) === playbackTick(right.sourceOut);
}

/** @param {SourceWindow} left @param {SourceWindow} right */
export function sameOriginalSource(left, right) {
	return left.assetId === right.assetId ||
		(Boolean(left.sourceFingerprint) && left.sourceFingerprint === right.sourceFingerprint);
}

/** @param {SourceWindow} left @param {SourceWindow} right */
export function sourceWindowsOverlap(left, right) {
	return sameOriginalSource(left, right) &&
		Math.min(left.sourceOut, right.sourceOut) - Math.max(left.sourceIn, right.sourceIn) > 1e-8;
}

/** Editorial estimates accept one millisecond of rounding. Source and audio boundaries are independent.
 * @param {number} actualSec @param {number} limitSec
 */
export function exceedsEstimatedSeconds(actualSec, limitSec) {
	const floatingPointError = Number.EPSILON * Math.max(1, Math.abs(actualSec), Math.abs(limitSec)) * 8;
	return actualSec - limitSec > 0.001 + floatingPointError;
}

/** @param {number} durationSec @param {number} minSec */
export function roughCutDurationIssue(durationSec, minSec) {
	const maxSec = 2 * minSec;
	const underBySec = minSec - durationSec;
	const overBySec = durationSec - maxSec;
	if (!exceedsEstimatedSeconds(minSec, durationSec) && !exceedsEstimatedSeconds(durationSec, maxSec)) return;
	const detail = `采用画面合计 ${durationSec} 秒，允许 ${minSec}–${maxSec} 秒。` +
		(underBySec > 0 ? `还需至少 ${underBySec} 秒。` : `超出 ${overBySec} 秒。`) +
		"请按原片范围和实帧自行调整入出点或补充画面，重新提交区间。";
	return { durationSec, minSec, maxSec, underBySec: Math.max(0, underBySec), overBySec: Math.max(0, overBySec), detail };
}
