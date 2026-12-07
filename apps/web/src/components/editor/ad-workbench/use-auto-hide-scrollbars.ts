import { useEffect } from "react";

const scrollbarIdleDelay = 850;

export function useAutoHideScrollbars() {
	useEffect(() => {
		const root = document.documentElement;
		const timers = new Map<Element, number>();
		root.setAttribute("data-auto-hide-scrollbars", "");

		function showScrollbar(event: Event) {
			const target = event.target === document ? root : event.target;
			if (!(target instanceof Element)) return;
			const pending = timers.get(target);
			if (pending !== undefined) window.clearTimeout(pending);
			else target.setAttribute("data-scrollbar-visible", "");

			timers.set(target, window.setTimeout(() => {
				target.removeAttribute("data-scrollbar-visible");
				timers.delete(target);
			}, scrollbarIdleDelay));
		}

		// Listen at the document so nested panels and portaled dialogs use the same behavior.
		document.addEventListener("scroll", showScrollbar, { capture: true, passive: true });
		return () => {
			document.removeEventListener("scroll", showScrollbar, true);
			for (const [target, timer] of timers) {
				window.clearTimeout(timer);
				target.removeAttribute("data-scrollbar-visible");
			}
			root.removeAttribute("data-auto-hide-scrollbars");
		};
	}, []);
}
