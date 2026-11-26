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

/** @param {SourceWindow} left @param {SourceWindow} right */
export function sourceWindowsOverlap(left, right) {
	const sameOriginal =
		left.assetId === right.assetId ||
		(Boolean(left.sourceFingerprint) && left.sourceFingerprint === right.sourceFingerprint);
	return sameOriginal &&
		Math.min(left.sourceOut, right.sourceOut) - Math.max(left.sourceIn, right.sourceIn) > 1e-8;
}
