/** Two-decimal source timecodes may round just past the estimated duration. */
export function estimatedPictureDurationLimit(seconds) {
	return Math.max(seconds, Math.round(seconds * 100) / 100);
}
