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
