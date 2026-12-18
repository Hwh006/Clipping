export {};

declare global {
	interface Window {
		clippingDesktop?: ClippingDesktop;
	}

	interface ClippingDesktop {
		storage<T = unknown>(request: unknown): Promise<T>;
	}
}
