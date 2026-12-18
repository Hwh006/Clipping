import { copyFileSync, cpSync, existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

function inside(parent, file) {
	const path = relative(parent, file);
	return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

// Next copies the module graph, which often omits each package's license.
function includeNotices(workspace, server) {
	for (const path of readdirSync(server, { recursive: true })) {
		if (basename(path) !== "package.json" || !path.split(sep).includes("node_modules")) continue;
		const folder = dirname(path);
		const source = join(workspace, folder);
		if (!existsSync(source)) continue;
		for (const file of readdirSync(source, { withFileTypes: true })) {
			if (file.isFile() && /^(license|licence|copying|notice)([.-].*)?$/i.test(file.name)) {
				copyFileSync(join(source, file.name), join(server, folder, file.name));
			}
		}
	}
}

export function prepareServer({ workspace, server }) {
	const web = join(workspace, "apps/web");
	const standalone = join(web, ".next/standalone");
	if (!existsSync(join(standalone, "apps/web/server.js"))) {
		throw new Error("Build apps/web with Next standalone output before staging Clipping.");
	}
	// Turbopack references external Pi modules via aliases that can be absolute
	// Windows junctions into the build checkout. Ship actual files, never links.
	const allowedModules = [join(workspace, "node_modules"), join(web, "node_modules"), standalone];
	function copy(from, to, include = () => true) {
		cpSync(from, join(server, to), {
			dereference: true,
			recursive: true,
			filter(file) {
				const name = basename(file);
				if (name === ".bin") return false;
				if (
					/^(\.env($|\.)|\.git$|\.npmrc$|\.cache$|\.DS_Store$)|\.(map|pem|key|p12|sqlite|log)$|\.ai-settings\.json|\.test\.mjs$/i.test(
						name,
					)
				)
					return false;
				const info = lstatSync(file);
				if (info.isSymbolicLink()) {
					const target = realpathSync(file);
					if (
						!file.includes(sep + "node_modules" + sep) ||
						!allowedModules.some((root) => inside(root, target))
					) {
						throw new Error("Unexpected link in desktop inputs: " + file);
					}
					return true;
				}
				return info.isDirectory() || include(name);
			},
		});
	}

	// The trace can contain unrelated sources or .env files. Select only the
	// production server and its modules, then add explicitly loaded resources.
	for (const path of ["apps/web/server.js", "apps/web/package.json", "apps/web/.next", "node_modules"])
		copy(join(standalone, path), path);
	if (existsSync(join(standalone, "apps/web/node_modules"))) {
		copy(join(standalone, "apps/web/node_modules"), "apps/web/node_modules");
	}
	includeNotices(workspace, server);
	for (const path of ["apps/web/public", "apps/web/.next/static"]) copy(join(workspace, path), path);
	for (const path of ["rust/ad-script", "rust/desktop", "skills", "script/ad-library"]) {
		copy(
			join(workspace, path),
			path,
			(name) => /\.(mjs|md)$/.test(name) || name === "LICENSE" || name === "rules.json",
		);
	}
	for (const path of ["script/ad-runtime/ai-settings.mjs", "script/ad-runtime/model-log.mjs", "LICENSE"]) {
		copy(join(workspace, path), path);
	}
	copy(join(web, "src/components/editor/ad-library/OPENFILM-LICENSE.txt"), "OPENFILM-LICENSE.txt");
}
