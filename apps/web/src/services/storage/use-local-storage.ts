import { useCallback, useState, useSyncExternalStore } from "react";

type StoredPrimitive = string | boolean | number | null;
const changeEvent = "opencut-local-storage";
const subscribe = (update: () => void) => {
	window.addEventListener("storage", update);
	window.addEventListener(changeEvent, update);
	return () => {
		window.removeEventListener("storage", update);
		window.removeEventListener(changeEvent, update);
	};
};

function matchesType<T extends StoredPrimitive>(value: unknown, fallback: T): value is T {
	return fallback === null ? value === null : typeof value === typeof fallback;
}

export function useLocalStorage<T extends StoredPrimitive>({
	key,
	defaultValue,
}: {
	key: string;
	defaultValue: T;
}): [
	T,
	({ value }: { value: T | ((previousValue: T) => T) }) => void,
	boolean,
] {
	const [fallback, setFallback] = useState(defaultValue);
	const read = useCallback(() => {
		try {
			const stored = localStorage.getItem(key);
			if (stored === null) return fallback;
			const parsed: unknown = JSON.parse(stored);
			return matchesType(parsed, defaultValue) ? parsed : fallback;
		} catch {
			return fallback;
		}
	}, [defaultValue, fallback, key]);
	const value = useSyncExternalStore(subscribe, read, () => defaultValue);
	const ready = useSyncExternalStore(subscribe, () => true, () => false);
	const update = useCallback(({ value: next }: { value: T | ((previousValue: T) => T) }) => {
		const result = typeof next === "function" ? next(read()) : next;
		try {
			localStorage.setItem(key, JSON.stringify(result));
			window.dispatchEvent(new Event(changeEvent));
		} catch {
			setFallback(result);
		}
	}, [key, read]);

	return [value, update, ready];
}
