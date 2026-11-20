// The published package targets browser bundlers. Load its actual WASM exports
// for Bun tests that import editor time and placement calculations.
import { plugin } from "bun";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

plugin({
	name: "opencut-wasm-tests",
	setup(build) {
		build.onLoad({ filter: /opencut_wasm_bg\.wasm$/ }, async ({ path }) => {
			const glueName = "./opencut_wasm_bg.js";
			const glue = await import(
				pathToFileURL(join(dirname(path), glueName)).href
			);
			const bytes = await Bun.file(path).arrayBuffer();
			const { instance } = await WebAssembly.instantiate(bytes, {
				[glueName]: glue,
			});
			return { exports: instance.exports, loader: "object" };
		});
	},
});
