import { useSyncExternalStore } from "react";

const MOBILE_BREAKPOINT = 768;

const mediaQuery = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

function listen(onChange: () => void) {
	const media = window.matchMedia(mediaQuery);
	media.addEventListener("change", onChange);
	return () => media.removeEventListener("change", onChange);
}

export function useIsMobile() {
	return useSyncExternalStore(listen, () => window.matchMedia(mediaQuery).matches, () => false);
}
