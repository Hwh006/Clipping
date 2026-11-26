/**
 * @typedef {{assetId: string, sourceFingerprint?: string, sourceIn: number, sourceOut: number}} SourceWindow
 */

/** @param {SourceWindow} left @param {SourceWindow} right */
export function sourceWindowsOverlap(left, right) {
	const sameOriginal =
		left.assetId === right.assetId ||
		(Boolean(left.sourceFingerprint) && left.sourceFingerprint === right.sourceFingerprint);
	return sameOriginal &&
		Math.min(left.sourceOut, right.sourceOut) - Math.max(left.sourceIn, right.sourceIn) > 1e-8;
}
