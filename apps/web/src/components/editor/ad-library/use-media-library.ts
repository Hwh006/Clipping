import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./client";
import { AI_SETTINGS_EVENT } from "@/lib/ad-runtime/ai-settings-client";
import type { Asset, Command, Product, Profile, Run } from "./types";

export function useMediaLibrary(projectId: string) {
	const [assets, setAssets] = useState<Asset[]>([]);
	const [products, setProducts] = useState<Product[]>([]);
	const [profile, setProfile] = useState<Profile | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const running = useRef(false);
	const serial = useRef(0);
	const command: Command = useCallback(
		(name, input) => api.command({ projectId, name, input }),
		[projectId],
	);
	const reload = useCallback(() => {
		const current = ++serial.current;
		return Promise.all([
			command<{ assets: Asset[] }>("listAssets"),
			command<Product[]>("listProducts", { includeInactive: true }),
			command<Profile>("getMediaProfile"),
		]).then(
			([media, catalog, settings]) => {
				if (serial.current !== current) return;
				setAssets(media.assets);
				setProducts(catalog);
				setProfile(settings);
				setError("");
			},
			(cause: unknown) => {
				if (serial.current === current)
					setError(cause instanceof Error ? cause.message : String(cause));
			},
		);
	}, [command]);
	useEffect(() => {
		void reload();
		window.addEventListener("opencut-ad-library-change", reload);
		window.addEventListener(AI_SETTINGS_EVENT, reload);
		return () => {
			serial.current++;
			window.removeEventListener("opencut-ad-library-change", reload);
			window.removeEventListener(AI_SETTINGS_EVENT, reload);
		};
	}, [reload]);
	const wasPending = useRef(false);
	const pending = assets.some(
		(a) =>
			a.status === "queued" ||
			a.status === "running" ||
			a.status === "cancel_requested",
	);
	useEffect(() => {
		if (wasPending.current && !pending)
			window.dispatchEvent(new Event("opencut-ad-library-change"));
		wasPending.current = pending;
		if (!pending) return;
		let active = true;
		let timer: number;
		const poll = async () => {
			await reload();
			if (active) timer = window.setTimeout(poll, 2000);
		};
		timer = window.setTimeout(poll, 2000);
		return () => {
			active = false;
			window.clearTimeout(timer);
		};
	}, [pending, reload]);
	const run: Run = async (action) => {
		if (running.current) return;
		running.current = true;
		setBusy(true);
		try {
			await action();
			window.dispatchEvent(new Event("opencut-ad-library-change"));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			running.current = false;
			setBusy(false);
		}
	};
	function forgetAssets(ids: string[]) {
		serial.current++;
		setAssets((items) => items.filter((asset) => !ids.includes(asset.assetId)));
	}
	return {
		assets,
		forgetAssets,
		products,
		profile,
		setProfile,
		error,
		command,
		reload,
		run,
		busy,
	};
}
