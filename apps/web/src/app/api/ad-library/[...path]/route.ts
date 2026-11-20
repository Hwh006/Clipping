import type { Module } from "node:module";
import { resolve } from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type LocalLibrary = {
	handle(request: Request, path: string[]): Promise<Response>;
};

// The local Node toolchain (SQLite, FFmpeg and the configured media provider)
// runs from disk. Keep native modules outside the browser/Turbopack bundle.
// eslint-disable-next-line opencut/prefer-object-params -- The Next.js route boundary supplies Request and context as separate arguments.
async function route(request: Request, context: { params: Promise<{ path: string[] }> }) {
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	const requireLocal = nodeModule.createRequire(resolve(process.cwd(), "package.json"));
	const library: LocalLibrary = requireLocal("../../script/ad-library/local-library.mjs");
	return library.handle(request, (await context.params).path);
}

export { route as GET, route as POST, route as HEAD };
